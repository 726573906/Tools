/**
 * NetProtoGen 主进程模块
 * 负责：git 拉取、文件定位、调用 core 生成并落盘、注册 IPC。
 */
'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { execFile } = require('child_process');
const core = require('./core');
const config = require('./config');

const MODULE_DIR = __dirname;
const PRUNE_DIRS = {
    '.git': 1, '.svn': 1, '.vs': 1, '.idea': 1, 'node_modules': 1,
    'binaries': 1, 'intermediate': 1, 'saved': 1, 'deriveddatacache': 1,
    'build': 1, '__pycache__': 1
};
const MAX_SCAN_ENTRIES = 30000;

function log(sender, message) {
    if (sender && typeof sender.send === 'function') {
        sender.send('netproto:log', String(message));
    }
}

function exists(p) {
    return fsp.access(p).then(function () { return true; }, function () { return false; });
}

async function readIfExists(p) {
    try {
        return await fsp.readFile(p, 'utf8');
    } catch (e) {
        if (e && e.code === 'ENOENT') return null;
        throw e;
    }
}

function runGit(args, cwd) {
    return new Promise(function (resolve, reject) {
        execFile('git', args, { cwd: cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 10 * 1024 * 1024 },
            function (err, stdout, stderr) {
                if (err) {
                    reject(new Error('git ' + args.join(' ') + ' 失败：' + (stderr || err.message).trim()));
                } else {
                    resolve(stdout);
                }
            });
    });
}

function deriveGitUrl(wikiUrl) {
    var marker = config.wikiPathMarker;
    var idx = String(wikiUrl).indexOf(marker);
    if (idx === -1) return null;
    return String(wikiUrl).substring(0, idx) + '.wiki.git';
}

function extractRawSlug(wikiUrl) {
    var marker = config.wikiPathMarker;
    var idx = String(wikiUrl).indexOf(marker);
    if (idx === -1) throw new Error('Wiki 地址中未找到 "' + marker + '"');
    return String(wikiUrl).substring(idx + marker.length).split(/[?#]/)[0].replace(/\/+$/, '');
}

function extractSlug(wikiUrl) {
    var raw = extractRawSlug(wikiUrl);
    try {
        return decodeURIComponent(raw);
    } catch (e) {
        return raw;
    }
}

async function ensureRepo(wikiUrl, sender) {
    var workspaceDir = path.isAbsolute(config.workspaceDir)
        ? config.workspaceDir
        : path.join(MODULE_DIR, config.workspaceDir);
    var repoDir = path.join(workspaceDir, 'wiki-repo');
    var gitUrl = config.gitRepoUrl || deriveGitUrl(wikiUrl);

    if (!gitUrl) {
        throw new Error('无法从 Wiki 地址推导 git 仓库地址，请在 NetProtoGen/config.js 中配置 gitRepoUrl');
    }

    await fsp.mkdir(workspaceDir, { recursive: true });
    var hasGit = await exists(path.join(repoDir, '.git'));

    if (hasGit) {
        log(sender, '更新仓库：' + gitUrl);
        try {
            await runGit(['pull', '--ff-only'], repoDir);
        } catch (e) {
            log(sender, '快进拉取失败，尝试强制同步远端：' + e.message);
            await runGit(['fetch', '--all'], repoDir);
            await runGit(['reset', '--hard', 'origin/HEAD'], repoDir);
        }
    } else {
        log(sender, '克隆仓库：' + gitUrl);
        await fsp.mkdir(repoDir, { recursive: true });
        await runGit(['clone', gitUrl, '.'], repoDir);
    }
    return repoDir;
}

function stripExt(name) {
    return name.replace(/\.(md|markdown|proto|txt)$/i, '');
}

async function findProtoFile(repoDir, slug, sender) {
    var candidates = (Array.isArray(slug) ? slug : [slug]).map(function (s) {
        return stripExt(s).replace(/\\/g, '/').toLowerCase();
    });
    var count = 0;

    async function walk(dir) {
        if (count > MAX_SCAN_ENTRIES) return null;
        var entries;
        try {
            entries = await fsp.readdir(dir, { withFileTypes: true });
        } catch (e) {
            return null;
        }
        for (var i = 0; i < entries.length; i++) {
            if (count++ > MAX_SCAN_ENTRIES) return null;
            var entry = entries[i];
            var full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                if (PRUNE_DIRS[entry.name.toLowerCase()]) continue;
                var hit = await walk(full);
                if (hit) return hit;
            } else if (entry.isFile()) {
                if (!/\.(md|markdown|proto|txt)$/i.test(entry.name)) continue;
                var rel = path.relative(repoDir, full).replace(/\\/g, '/').toLowerCase();
                var relNoExt = stripExt(rel);
                var relSegments = relNoExt.split('/').filter(Boolean);
                // 匹配完整路径或末尾路径段（兼容 wiki 导出多一层目录的情况）
                var match = candidates.some(function (wanted) {
                    var wantedSegments = wanted.split('/').filter(Boolean);
                    return relNoExt === wanted ||
                        (wantedSegments.length > 0 &&
                            relSegments.slice(-wantedSegments.length).join('/') === wantedSegments.join('/'));
                });
                if (match) return full;
            }
        }
        return null;
    }

    var found = await walk(repoDir);
    if (!found) {
        throw new Error('在拉取的仓库中未找到与 "' + slug + '" 同名的文件');
    }
    log(sender, '找到协议文件：' + path.relative(repoDir, found));
    return found;
}

async function findMsgsDirs(root, results, depth) {
    if (!results || depth > 12 || results.count > MAX_SCAN_ENTRIES) return;
    var entries;
    try {
        entries = await fsp.readdir(root, { withFileTypes: true });
    } catch (e) {
        return;
    }
    for (var i = 0; i < entries.length; i++) {
        if (results.count++ > MAX_SCAN_ENTRIES) return;
        var entry = entries[i];
        if (!entry.isDirectory()) continue;
        var full = path.join(root, entry.name);
        if (entry.name.toLowerCase() === 'msgs') {
            results.dirs.push(full);
        }
        if (PRUNE_DIRS[entry.name.toLowerCase()]) continue;
        await findMsgsDirs(full, results, depth + 1);
    }
}

async function buildIncludeMap(messages, msgsDir, projectRoot, sender) {
    var needed = {};
    messages.forEach(function (m) {
        m.fields.forEach(function (f) {
            var p = core.PRIMITIVE_TYPES[f.type];
            if (!p) needed[f.type.split('.').pop()] = true;
        });
    });
    var types = Object.keys(needed);
    if (types.length === 0) return {};

    // 本次生成的 message 直接建立映射，不依赖文件是否已落盘
    var localFiles = {};
    messages.forEach(function (m) { localFiles[m.name] = true; });
    var map = {};
    var remaining = [];

    types.forEach(function (type) {
        if (localFiles[type]) {
            map[type] = type + '.h';
        } else if (localFiles['F' + type]) {
            map[type] = 'F' + type + '.h';
        } else if (type.indexOf('F') === 0 && localFiles[type.substring(1)]) {
            map[type] = type.substring(1) + '.h';
        } else {
            remaining.push(type);
        }
    });

    if (remaining.length === 0) return map;

    // 其余类型从项目 msgs 目录扫描
    var scan = { dirs: [msgsDir], count: 0 };
    await findMsgsDirs(projectRoot, scan, 0);

    for (var i = 0; i < remaining.length; i++) {
        var type = remaining[i];
        var candidates = [type + '.h', 'F' + type + '.h'];
        var found = null;
        for (var d = 0; d < scan.dirs.length && !found; d++) {
            for (var c = 0; c < candidates.length; c++) {
                var p = path.join(scan.dirs[d], candidates[c]);
                if (await exists(p)) {
                    found = p;
                    break;
                }
            }
        }
        if (found) {
            var inc = path.relative(msgsDir, found).replace(/\\/g, '/');
            map[type] = inc;
            log(sender, '自定义类型 ' + type + ' -> ' + inc);
        } else {
            log(sender, '警告：未找到自定义类型 ' + type + ' 的头文件，生成结构体声明但不包含头文件');
        }
    }
    return map;
}

function relativeInclude(fromDir, toFile) {
    var inc = path.relative(fromDir, toFile).replace(/\\/g, '/');
    if (!inc.startsWith('.')) inc = './' + inc;
    return inc;
}

async function generate(options, sender) {
    var clientPath = String(options.clientPath || '').trim();
    var namespace = String(options.namespace || '').trim();
    var wikiUrl = String(options.wikiUrl || '').trim();

    if (!clientPath) throw new Error('请设置客户端项目路径');
    if (!namespace) throw new Error('请填写命名空间（如 XXX_API）');
    if (!wikiUrl) throw new Error('请填写 Wiki 地址');
    if (!(await exists(clientPath))) throw new Error('客户端项目路径不存在：' + clientPath);

    log(sender, '开始拉取协议：' + wikiUrl);
    var repoDir = await ensureRepo(wikiUrl, sender);

    var slug = extractSlug(wikiUrl);
    var protoPath = await findProtoFile(repoDir, [slug, extractRawSlug(wikiUrl)], sender);
    var raw = await fsp.readFile(protoPath, 'utf8');

    var parsed = core.parseProto(raw);
    log(sender, '解析完成：cpath=' + parsed.cpath + ', service=' + parsed.service +
        ', messages=' + parsed.messages.length);

    var noIcmdMessages = parsed.messages.filter(function (m) { return typeof m.icmd !== 'number'; });
    for (var s = 0; s < noIcmdMessages.length; s++) {
        log(sender, '提示：message ' + noIcmdMessages[s].name +
            ' 缺少 option (icmd)，只生成 msgs 文件，不注册到 service');
    }

    var targetDir = path.join(clientPath, parsed.cpath);
    var msgsDir = path.join(targetDir, 'msgs');
    await fsp.mkdir(msgsDir, { recursive: true });

    var time = core.nowString();
    var written = [];
    var msgsFiles = parsed.messages.map(function (m) {
        return path.join(msgsDir, m.name + '.h');
    });

    // 第一遍：先落盘所有 msgs 文件，使本次新生成的头文件存在（保留已有手写区域）
    var includeMap = await buildIncludeMap(parsed.messages, msgsDir, clientPath, null);
    for (var i = 0; i < parsed.messages.length; i++) {
        var existingFirst = await readIfExists(msgsFiles[i]);
        await fsp.writeFile(msgsFiles[i], core.generateMessageHeader(namespace, parsed.messages[i], {
            existing: existingFirst, includeMap: includeMap, time: time
        }), 'utf8');
    }

    // 第二遍：新文件已创建，重新检测头文件并补齐 include 后覆盖生成
    includeMap = await buildIncludeMap(parsed.messages, msgsDir, clientPath, sender);
    for (var j = 0; j < parsed.messages.length; j++) {
        var existing = await readIfExists(msgsFiles[j]);
        await fsp.writeFile(msgsFiles[j], core.generateMessageHeader(namespace, parsed.messages[j], {
            existing: existing, includeMap: includeMap, time: time
        }), 'utf8');
        written.push(msgsFiles[j]);
        log(sender, '生成 ' + path.relative(clientPath, msgsFiles[j]));
    }

    var serviceH = path.join(targetDir, parsed.service + '.h');
    var serviceCpp = path.join(targetDir, parsed.service + '.cpp');
    var netCmdsPath = path.join(clientPath, 'NetCMDs.h');

    var existingSH = await readIfExists(serviceH);
    var existingSC = await readIfExists(serviceCpp);
    var netCmdsInclude = relativeInclude(targetDir, netCmdsPath);

    await fsp.writeFile(serviceH, core.generateServiceHeader(namespace, parsed.service, parsed.messages, {
        existing: existingSH, netCmdsInclude: netCmdsInclude
    }), 'utf8');
    written.push(serviceH);
    log(sender, '生成 ' + path.relative(clientPath, serviceH));

    await fsp.writeFile(serviceCpp, core.generateServiceCpp(namespace, parsed.service, parsed.messages, {
        existing: existingSC
    }), 'utf8');
    written.push(serviceCpp);
    log(sender, '生成 ' + path.relative(clientPath, serviceCpp));

    var existingNC = await readIfExists(netCmdsPath);
    var commands = parsed.messages.filter(core.isRegisteredMessage).map(function (m) {
        return { name: m.name, icmd: m.icmd };
    });
    await fsp.writeFile(netCmdsPath, core.updateNetCmds(namespace, commands, existingNC), 'utf8');
    written.push(netCmdsPath);
    log(sender, '更新 ' + netCmdsPath);

    log(sender, '完成，共写出 ' + written.length + ' 个文件');
    return {
        success: true,
        cpath: parsed.cpath,
        service: parsed.service,
        messageCount: parsed.messages.length,
        files: written.map(function (f) { return path.relative(clientPath, f).replace(/\\/g, '/'); })
    };
}

function register(ipcMain) {
    ipcMain.handle('netproto:getConfig', function () {
        return {
            gitRepoUrl: config.gitRepoUrl,
            workspaceDir: config.workspaceDir
        };
    });

    ipcMain.handle('netproto:generate', async function (event, options) {
        try {
            return await generate(options, event.sender);
        } catch (e) {
            var message = (e && e.message) || String(e);
            log(event.sender, '错误：' + message);
            return { success: false, error: message };
        }
    });
}

module.exports = {
    register: register,
    generate: generate,
    deriveGitUrl: deriveGitUrl,
    extractSlug: extractSlug,
    findProtoFile: findProtoFile,
    buildIncludeMap: buildIncludeMap
};
