/**
 * Electron 主进程
 * 提供 fs/path/dialog 的 IPC 处理器，渲染进程通过 preload.js 暴露的 uefs.* 调用
 */
'use strict';

const { app, BrowserWindow, dialog, ipcMain, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = require('fs').promises;

// NetProtoGen 通讯协议生成模块（独立文件夹）
const netProtoGen = require('./NetProtoGen/ipc');
netProtoGen.register(ipcMain);

// ModuleTemplate 功能模块代码生成模块（独立文件夹）
const moduleTemplate = require('./ModuleTemplate/ipc');
moduleTemplate.register(ipcMain);

// 索引目录树时跳过的重型/无关目录
const PRUNE_DIRS = {
    '.git': 1, '.svn': 1, '.vs': 1, '.idea': 1, 'node_modules': 1,
    'binaries': 1, 'intermediate': 1, 'saved': 1, 'deriveddatacache': 1,
    'build': 1, '__pycache__': 1, '.trae': 1
};
const MAX_ENTRIES = 20000;
const GLOBAL_CONFIG_NAME = 'globalConfig.json';

let mainWindow = null;
let debugWindow = null;

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1100,
        height: 780,
        backgroundColor: '#1e1e2e',
        title: 'UE Config Generator',
        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            preload: path.join(__dirname, 'preload.js')
        }
    });

    mainWindow.setMenuBarVisibility(false);
    mainWindow.loadFile('index.html');
    // 调试时按 Ctrl+Shift+I 打开 DevTools

    mainWindow.on('closed', function () {
        mainWindow = null;
    });
}

function openDebugWindow() {
    if (debugWindow && !debugWindow.isDestroyed()) {
        debugWindow.focus();
        return;
    }

    debugWindow = new BrowserWindow({
        width: 1200,
        height: 820,
        backgroundColor: '#1e1e2e',
        title: '调试',
        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            preload: path.join(__dirname, 'preload.js')
        }
    });
    debugWindow.setMenuBarVisibility(false);
    debugWindow.loadFile(path.join(__dirname, 'Debugger', 'index.html'));
    debugWindow.on('closed', function () {
        debugWindow = null;
    });
}

app.whenReady().then(function () {
    createWindow();
    app.on('activate', function () {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
});

app.on('window-all-closed', function () {
    if (process.platform !== 'darwin') app.quit();
});

// ===== 模块页面切换 =====
ipcMain.handle('module:openNetProtoGen', function () {
    if (mainWindow) mainWindow.loadFile(path.join(__dirname, 'NetProtoGen', 'index.html'));
});
ipcMain.handle('module:openModuleTemplate', function () {
    if (mainWindow) mainWindow.loadFile(path.join(__dirname, 'ModuleTemplate', 'index.html'));
});
ipcMain.handle('module:openHome', function () {
    if (mainWindow) mainWindow.loadFile(path.join(__dirname, 'index.html'));
});
ipcMain.handle('module:openConfigGenerator', function () {
    if (mainWindow) mainWindow.loadFile(path.join(__dirname, 'ConfigParser', 'index.html'));
});
ipcMain.handle('module:openDebugger', function () {
    openDebugWindow();
});
ipcMain.handle('module:openMain', function () {
    if (mainWindow) mainWindow.loadFile(path.join(__dirname, 'index.html'));
});
ipcMain.handle('module:openOverlay', function () {
    if (mainWindow) mainWindow.loadFile(path.join(__dirname, 'OverlayStamp', 'index.html'));
});

// ===== 图片叠加模块：纯 Electron / Canvas 实现 =====
const overlayGrantedDirs = new Set();

function overlayDirKey(value) {
    var resolved = path.resolve(value);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function grantOverlayDir(value) {
    if (typeof value === 'string' && value.trim()) {
        overlayGrantedDirs.add(overlayDirKey(value));
    }
}

function isOverlayDirGranted(value) {
    var key = overlayDirKey(value);
    return overlayGrantedDirs.has(key);
}

function readImageAsDataUrl(filePath) {
    var img = nativeImage.createFromBuffer(fs.readFileSync(filePath));
    if (img.isEmpty()) throw new Error('无法识别图片：' + filePath);
    var size = img.getSize();
    return {
        dataUrl: 'data:image/png;base64,' + img.toPNG().toString('base64'),
        width: size.width,
        height: size.height
    };
}

function listOverlayImages(markPath, baseDir) {
    var markAbs = path.resolve(markPath);
    var baseAbs = path.resolve(baseDir);
    if (!fs.existsSync(markAbs) || !fs.statSync(markAbs).isFile()) {
        throw new Error('覆盖图不存在：' + markPath);
    }
    if (!fs.existsSync(baseAbs) || !fs.statSync(baseAbs).isDirectory()) {
        throw new Error('底图文件夹不存在：' + baseDir);
    }

    grantOverlayDir(baseAbs);
    grantOverlayDir(path.dirname(markAbs));

    var files = fs.readdirSync(baseAbs).filter(function (name) {
        var ext = path.extname(name).toLowerCase();
        if (ext !== '.png' && ext !== '.bmp') return false;
        var full = path.join(baseAbs, name);
        if (!fs.statSync(full).isFile()) return false;
        if (path.resolve(full) === markAbs) return false;
        return true;
    }).sort();

    return {
        mark: readImageAsDataUrl(markAbs),
        bases: files.map(function (name) {
            var full = path.join(baseAbs, name);
            var info = readImageAsDataUrl(full);
            return { name: name, path: full, dataUrl: info.dataUrl, width: info.width, height: info.height };
        })
    };
}

ipcMain.handle('overlay:grantDir', function (event, dir) {
    grantOverlayDir(dir);
    return true;
});

ipcMain.handle('overlay:listImages', async function (event, options) {
    if (!options || !options.mark || !options.base_dir) {
        throw new Error('请指定覆盖图和底图文件夹');
    }
    return listOverlayImages(options.mark, options.base_dir);
});

ipcMain.handle('overlay:savePng', async function (event, outDir, filename, dataUrl) {
    var outAbs = path.resolve(outDir);
    if (!isOverlayDirGranted(outAbs)) {
        throw new Error('输出目录未授权，请重新选择输出文件夹');
    }
    var name = String(filename || '');
    if (!name || name !== path.basename(name) || /[\\/:*?"<>|]/.test(name)) {
        throw new Error('非法输出文件名');
    }
    if (typeof dataUrl !== 'string' || dataUrl.indexOf('data:image/png;base64,') !== 0) {
        throw new Error('无效的 PNG 数据');
    }
    var buffer = Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64');
    await fsp.mkdir(outAbs, { recursive: true });
    await fsp.writeFile(path.join(outAbs, name), buffer);
    return true;
});

// ===== 调试模块：源码白名单，禁止任意路径读取 =====
const DEBUG_SOURCE_FILES = [
    'main.js', 'preload.js', 'index.html', 'index.js', 'home.css',
    'globalConfig.json',
    'ConfigParser/index.html', 'ConfigParser/ConfigParser.js', 'ConfigParser/ConfigParser.css',
    'ModuleTemplate/index.html', 'ModuleTemplate/app.js', 'ModuleTemplate/core.js', 'ModuleTemplate/ipc.js', 'ModuleTemplate/style.css',
    'NetProtoGen/index.html', 'NetProtoGen/app.js', 'NetProtoGen/core.js', 'NetProtoGen/ipc.js', 'NetProtoGen/config.js', 'NetProtoGen/style.css',
    'Debugger/index.html', 'Debugger/app.js', 'Debugger/style.css',
    'OverlayStamp/index.html', 'OverlayStamp/app.js', 'OverlayStamp/style.css'
];

function isDebugSourceFile(relative) {
    return DEBUG_SOURCE_FILES.indexOf(String(relative || '').replace(/\\/g, '/')) !== -1;
}

ipcMain.handle('debugger:listFiles', function () {
    return DEBUG_SOURCE_FILES.slice();
});

ipcMain.handle('debugger:readFile', async function (event, relative) {
    if (!isDebugSourceFile(relative)) throw new Error('不允许读取该文件：' + relative);
    return await fsp.readFile(path.join(__dirname, relative), 'utf8');
});

// ===== path 操作 =====
ipcMain.handle('path:basename', function (event, p) {
    return path.basename(p);
});

ipcMain.handle('path:dirname', function (event, p) {
    return path.dirname(p);
});

ipcMain.handle('path:join', function (event) {
    var args = Array.prototype.slice.call(arguments, 1);
    return path.join.apply(path, args);
});

ipcMain.handle('path:relative', function (event, from, to) {
    return path.relative(from, to);
});

// ===== fs 操作 =====
ipcMain.handle('fs:exists', async function (event, p) {
    try {
        await fsp.access(p);
        return true;
    } catch (e) {
        return false;
    }
});

ipcMain.handle('fs:readText', async function (event, p) {
    return await fsp.readFile(p, 'utf8');
});

ipcMain.handle('fs:readBuffer', async function (event, p) {
    var buf = await fsp.readFile(p);
    // 转 ArrayBuffer 跨进程传输（Electron 自动序列化 Buffer）
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
});

ipcMain.handle('fs:writeText', async function (event, p, content) {
    await fsp.writeFile(p, content, 'utf8');
    return true;
});

ipcMain.handle('fs:ensureDir', async function (event, p) {
    try {
        await fsp.mkdir(p, { recursive: true });
    } catch (e) {
        if (e && e.code !== 'EEXIST') throw e;
    }
    return true;
});

// 递归扫描目录树，收集 xlsx 与 globalConfig.json
// 返回 {xlsxFiles: [{name, path, dirPath, relPath}], configs: [{path, dirPath}], truncated}
ipcMain.handle('fs:walkDir', async function (event, rootPath) {
    var result = { xlsxFiles: [], configs: [], truncated: false };
    var entryCount = 0;
    var normRoot = rootPath.replace(/[\\/]+$/, '');

    async function walk(dirPath) {
        if (result.truncated) return;
        var entries;
        try {
            entries = await fsp.readdir(dirPath, { withFileTypes: true });
        } catch (e) {
            return; // 无权限或不存在，跳过
        }
        for (var i = 0; i < entries.length; i++) {
            if (result.truncated) return;
            var entry = entries[i];
            entryCount++;
            if (entryCount > MAX_ENTRIES) {
                result.truncated = true;
                return;
            }
            var entryPath = path.join(dirPath, entry.name);
            var relPath = path.relative(normRoot, entryPath).replace(/\\/g, '/');

            if (entry.isFile()) {
                var lowerName = entry.name.toLowerCase();
                if (lowerName === GLOBAL_CONFIG_NAME.toLowerCase()) {
                    var cfgRel = path.relative(normRoot, dirPath).replace(/\\/g, '/');
                    if (cfgRel === '.') cfgRel = '';
                    result.configs.push({ path: entryPath, dirPath: cfgRel });
                } else if (/\.(xlsx|xls)$/i.test(entry.name)) {
                    var fileRelDir = path.relative(normRoot, dirPath).replace(/\\/g, '/');
                    if (fileRelDir === '.') fileRelDir = '';
                    result.xlsxFiles.push({
                        name: entry.name,
                        path: entryPath,
                        dirPath: fileRelDir,
                        relPath: relPath
                    });
                }
            } else if (entry.isDirectory()) {
                if (PRUNE_DIRS[entry.name.toLowerCase()]) continue;
                await walk(entryPath);
            }
        }
    }

    await walk(normRoot);
    return result;
});

// ===== dialog =====
ipcMain.handle('dialog:showOpenDialog', async function (event, options) {
    options = options || {};
    var allowed = ['openFile', 'openDirectory', 'multiSelections', 'showHiddenFiles',
        'createDirectory', 'promptToCreate', 'noResolveAliases',
        'treatPackageAsDirectory', 'dontAddToRecent'];
    var properties = Array.isArray(options.properties)
        ? options.properties.filter(function (p) { return allowed.indexOf(p) !== -1; })
        : [];
    if (properties.indexOf('openFile') === -1 && properties.indexOf('openDirectory') === -1) {
        properties.push('openFile');
    }
    var filters = Array.isArray(options.filters)
        ? options.filters.filter(function (f) {
            return f && typeof f.name === 'string' && Array.isArray(f.extensions);
        }).map(function (f) {
            return { name: f.name, extensions: f.extensions.filter(function (e) { return typeof e === 'string'; }) };
        })
        : undefined;
    return await dialog.showOpenDialog(mainWindow, {
        title: typeof options.title === 'string' ? options.title : undefined,
        defaultPath: typeof options.defaultPath === 'string' ? options.defaultPath : undefined,
        buttonLabel: typeof options.buttonLabel === 'string' ? options.buttonLabel : undefined,
        properties: properties,
        filters: filters
    });
});

ipcMain.handle('dialog:pickDirectory', async function (event) {
    var result = await dialog.showOpenDialog(mainWindow, {
        title: '选择目录',
        properties: ['openDirectory']
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
});

ipcMain.handle('dialog:pickFiles', async function (event) {
    var result = await dialog.showOpenDialog(mainWindow, {
        title: '选择 XLSX 文件',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Excel 文件', extensions: ['xlsx', 'xls'] }]
    });
    if (result.canceled) return [];
    return result.filePaths;
});
