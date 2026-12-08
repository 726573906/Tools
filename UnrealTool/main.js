/**
 * UnrealTool 壳子主进程
 * 从外部 config.json 读取 remoteUrl，通过 loadURL 动态加载 Nginx 上的远程 Web 应用
 * 通过 preload + contextBridge + ipcMain 提供受控的本地能力桥
 */
'use strict';

const { app, BrowserWindow, ipcMain, shell, dialog, nativeImage } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const fsp = fs.promises;

// 桥接核心内联在 UnrealTool 内，不依赖外部生成模块目录
const core = require('./bridge-core');

let mainWindow = null;
let debugWindow = null;
let lastLoadError = '';
let remoteAppUrl = '';

// 远程页面只能访问通过对话框显式授权过的路径
const grantedPaths = new Set();

// 允许启动的程序白名单：远程页面只能传动作名，不能传任意命令
const LAUNCH_PROGRAMS = {
    notepad: { command: 'notepad.exe', allowArgsAsPaths: true },
    explorer: { command: 'explorer.exe', allowArgsAsPaths: true },
    calc: { command: 'calc.exe', allowArgsAsPaths: false }
};

const GLOBAL_CONFIG_NAME = 'globalConfig.json';
const MAX_ENTRIES = 20000;
const PRUNE_DIRS = {
    '.git': 1, '.svn': 1, '.vs': 1, '.idea': 1, 'node_modules': 1,
    'binaries': 1, 'intermediate': 1, 'saved': 1, 'deriveddatacache': 1,
    'build': 1, '__pycache__': 1, '.trae': 1
};

// 客户端调试页只能查看 UnrealTool 自身源码，不暴露外部模块目录
const DEBUG_SOURCE_FILES = [
    'index.html', 'main.js', 'preload.js', 'bridge-core.js',
    'config.json', 'forge.config.js', 'package.json',
    'Debugger/index.html', 'Debugger/app.js', 'Debugger/style.css',
    'OverlayStamp/index.html', 'OverlayStamp/app.js', 'OverlayStamp/style.css'
];

function getConfigPath() {
    if (app.isPackaged) {
        return path.join(process.resourcesPath, 'config.json');
    }
    return path.join(__dirname, 'config.json');
}

function readConfig() {
    var cfg = {};
    try {
        var raw = fs.readFileSync(getConfigPath(), 'utf8');
        cfg = JSON.parse(raw) || {};
    } catch (e) {
        console.error('UnrealTool 读取配置失败：', e);
    }
    // 只使用 remoteUrl 作为远程地址
    var address = cfg.remoteUrl || '';
    return {
        remoteUrl: String(address).trim(),
        lastError: lastLoadError,
        raw: cfg
    };
}

function normalizeUrl(value) {
    if (!value) return '';
    var url = String(value).trim();
    if (/^https?:\/\//i.test(url) || /^file:\/\//i.test(url)) return url;
    return 'http://' + url;
}

function resolveRemotePage(target) {
    if (!remoteAppUrl) return '';
    var base = remoteAppUrl.replace(/[^/]*$/, '');
    var pages = {
        home: 'index.html',
        configGenerator: 'ConfigParser/index.html',
        netProtoGen: 'NetProtoGen/index.html',
        moduleTemplate: 'ModuleTemplate/index.html',
        debugger: 'Debugger/index.html',
        overlayStamp: 'OverlayStamp/index.html'
    };
    var relative = pages[target];
    return relative ? base + relative : '';
}

function getOrigin(value) {
    try {
        return new URL(value).origin;
    } catch (e) {
        return '';
    }
}

function isSafeExternalUrl(value) {
    if (typeof value !== 'string' || !value.trim()) return false;
    try {
        var url = new URL(value);
        return ['http:', 'https:', 'mailto:'].indexOf(url.protocol) !== -1;
    } catch (e) {
        return false;
    }
}

function toPathKey(value) {
    var resolved = path.resolve(value);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function grantPath(value) {
    grantedPaths.add(toPathKey(value));
}

// 授权一个路径及其所有父目录：ConfigParser 会沿目录向上查找 globalConfig.json
function grantPathTree(value) {
    var current = toPathKey(value);
    for (;;) {
        grantedPaths.add(current);
        var parent = path.dirname(current);
        if (!parent || parent === current) break;
        current = parent;
    }
    saveGrantedPaths();
}

function getGrantedPathFile() {
    return path.join(app.getPath('userData'), 'UnrealTool', 'granted-paths.json');
}

function loadGrantedPaths() {
    try {
        var list = JSON.parse(fs.readFileSync(getGrantedPathFile(), 'utf8'));
        if (Array.isArray(list)) list.forEach(function (p) { grantedPaths.add(String(p)); });
    } catch (e) {
        // 首次运行时文件不存在，忽略
    }
}

function saveGrantedPaths() {
    try {
        var file = getGrantedPathFile();
        fsp.mkdir(path.dirname(file), { recursive: true })
            .then(function () { return fsp.writeFile(file, JSON.stringify(Array.from(grantedPaths)), 'utf8'); })
            .catch(function () {});
    } catch (e) {
        // 持久化失败不影响本次会话
    }
}

function isGranted(value) {
    var key = toPathKey(value);
    var sep = process.platform === 'win32' ? '\\' : '/';
    for (var granted of grantedPaths) {
        if (key === granted || key.indexOf(granted + sep) === 0) return true;
    }
    return false;
}

async function assertGrantedPath(value) {
    if (typeof value !== 'string' || !value.trim()) {
        throw new Error('缺少文件路径');
    }
    if (value.indexOf('\0') !== -1) {
        throw new Error('非法文件路径');
    }
    var resolved = path.resolve(value);
    if (isGranted(resolved)) return resolved;

    if (!mainWindow || mainWindow.isDestroyed()) {
        throw new Error('路径未授权：请先通过 pickFile / pickDirectory / saveFile 选择');
    }

    var answer = await dialog.showMessageBox(mainWindow, {
        type: 'question',
        buttons: ['允许访问', '取消'],
        defaultId: 0,
        cancelId: 1,
        title: '路径访问授权',
        message: '远程应用请求访问本地路径：\n' + resolved + '\n\n是否允许？'
    });
    if (answer.response === 0) {
        grantPathTree(resolved);
        return resolved;
    }
    throw new Error('路径未授权：用户拒绝了访问请求');
}

const ALLOWED_DIALOG_PROPERTIES = [
    'openFile', 'openDirectory', 'multiSelections', 'showHiddenFiles',
    'createDirectory', 'promptToCreate', 'noResolveAliases',
    'treatPackageAsDirectory', 'dontAddToRecent'
];

function sanitizeFilters(filters) {
    if (!Array.isArray(filters)) return undefined;
    return filters.filter(function (f) {
        return f && typeof f.name === 'string' && Array.isArray(f.extensions);
    }).map(function (f) {
        return {
            name: f.name,
            extensions: f.extensions.filter(function (e) { return typeof e === 'string'; })
        };
    });
}

function sanitizeOpenDialogOptions(options) {
    options = options || {};
    var properties = Array.isArray(options.properties)
        ? options.properties.filter(function (p) { return ALLOWED_DIALOG_PROPERTIES.indexOf(p) !== -1; })
        : [];
    if (properties.indexOf('openFile') === -1 && properties.indexOf('openDirectory') === -1) {
        properties.push('openFile');
    }
    return {
        title: typeof options.title === 'string' ? options.title : undefined,
        defaultPath: typeof options.defaultPath === 'string' ? options.defaultPath : undefined,
        buttonLabel: typeof options.buttonLabel === 'string' ? options.buttonLabel : undefined,
        message: typeof options.message === 'string' ? options.message : undefined,
        properties: properties,
        filters: sanitizeFilters(options.filters)
    };
}

function log(sender, message) {
    if (sender && typeof sender.send === 'function') {
        sender.send('moduletemplate:log', String(message));
    }
}

async function exists(p) {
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

async function readHeaderFiles(dir, logger) {
    if (!(await exists(dir))) return [];
    var entries;
    try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (e) {
        return [];
    }
    var files = [];
    for (var i = 0; i < entries.length; i++) {
        var entry = entries[i];
        if (!entry.isFile() || !/\.h$/i.test(entry.name)) continue;
        try {
            var content = await fsp.readFile(path.join(dir, entry.name), 'utf8');
            files.push({ name: entry.name, content: content });
        } catch (e) {
            logger('读取失败 ' + entry.name + '：' + e.message);
        }
    }
    return files;
}

async function generateModuleTemplate(options, sender) {
    var featureName = String(options.featureName || '').trim();
    var namespace = String(options.namespace || '').trim();
    var featurePath = String(options.featurePath || '').trim();

    if (!featureName) throw new Error('请填写功能名称');
    if (!featurePath) throw new Error('请填写功能路径');
    featurePath = await assertGrantedPath(featurePath);

    var logger = function (msg) { log(sender, msg); };
    var moduleName = core.inferModuleName(featurePath);
    var apiMacro = namespace || (moduleName ? moduleName + '_API' : '');
    logger('开始生成：功能名称=' + featureName + '，模块名=' + moduleName +
        '，命名空间=' + (apiMacro || '(无)'));
    var genOptions = { apiMacro: apiMacro };

    var featureDir = featurePath;
    var cfgsDir = path.join(featureDir, 'Cfgs');
    var datasDir = path.join(featureDir, 'Datas');
    var msgsDir = path.join(featureDir, 'msgs');

    var dirs = [featureDir, cfgsDir, datasDir, msgsDir];
    for (var d = 0; d < dirs.length; d++) {
        if (!(await exists(dirs[d]))) {
            await fsp.mkdir(dirs[d], { recursive: true });
            logger('创建目录 ' + dirs[d]);
        }
    }

    var servicePath = path.join(featureDir, featureName + 'Service.h');
    var serviceContent = await readIfExists(servicePath);
    var service;
    if (serviceContent === null) {
        logger('未找到 ' + featureName + 'Service.h，已跳过 Req 方法、事件绑定、回调和委托生成。');
        service = { found: false, methods: [], events: [] };
    } else {
        service = core.parseServiceHeader(serviceContent, featureName);
        logger('Service 解析：' + service.methods.length + ' 个 BlueprintCallable 方法，' +
            service.events.length + ' 个 BlueprintAssignable 事件');
    }

    var cfgFiles = await readHeaderFiles(cfgsDir, logger);
    var parsedCfgs = core.parseConfigFiles(cfgFiles, logger);
    var configs = parsedCfgs.configs;
    if (configs.length === 0) {
        logger('未找到 Cfgs 文件夹或其中没有继承 FTableRowBase 的 Config 头文件，' +
            featureName + 'DataAsset 未添加任何配置变量。');
    } else {
        logger('配置解析：' + configs.length + ' 个有效配置（' +
            configs.map(function (c) { return c.varName; }).join('、') + '）');
    }

    var written = [];
    var time = core.nowString();

    var subH = path.join(featureDir, featureName + 'Subsystem.h');
    var subCpp = path.join(featureDir, featureName + 'Subsystem.cpp');
    var dataH = path.join(datasDir, featureName + 'DataAsset.h');
    var dataCpp = path.join(datasDir, featureName + 'DataAsset.cpp');

    await fsp.writeFile(subH, core.generateSubsystemHeader(featureName, moduleName, service,
        await readIfExists(subH), { time: time, apiMacro: apiMacro }), 'utf8');
    written.push(subH);
    logger('生成 ' + path.relative(featurePath, subH));

    await fsp.writeFile(subCpp, core.generateSubsystemCpp(featureName, service,
        await readIfExists(subCpp)), 'utf8');
    written.push(subCpp);
    logger('生成 ' + path.relative(featurePath, subCpp));

    await fsp.writeFile(dataH, core.generateDataAssetHeader(featureName, moduleName, configs,
        await readIfExists(dataH), genOptions), 'utf8');
    written.push(dataH);
    logger('生成 ' + path.relative(featurePath, dataH));

    await fsp.writeFile(dataCpp, core.generateDataAssetCpp(featureName,
        await readIfExists(dataCpp)), 'utf8');
    written.push(dataCpp);
    logger('生成 ' + path.relative(featurePath, dataCpp));

    logger('完成，共写出 ' + written.length + ' 个文件');

    return {
        success: true,
        featureName: featureName,
        moduleName: moduleName,
        serviceFound: service.found,
        methodCount: service.methods.length,
        eventCount: service.events.length,
        configCount: configs.length,
        files: written.map(function (f) { return path.relative(featurePath, f).replace(/\\/g, '/'); })
    };
}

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
    return overlayGrantedDirs.has(overlayDirKey(value));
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

ipcMain.handle('unrealtool:overlayGrantDir', function (event, dir) {
    grantOverlayDir(dir);
    return true;
});

ipcMain.handle('unrealtool:overlayListImages', async function (event, options) {
    if (!options || !options.mark || !options.base_dir) {
        throw new Error('请指定覆盖图和底图文件夹');
    }
    return listOverlayImages(options.mark, options.base_dir);
});

ipcMain.handle('unrealtool:overlaySavePng', async function (event, outDir, filename, dataUrl) {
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

ipcMain.handle('unrealtool:openOverlay', function () {
    var localPage = path.join(__dirname, 'OverlayStamp', 'index.html');
    if (fs.existsSync(localPage)) {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.loadFile(localPage);
        return true;
    }
    var url = resolveRemotePage('overlayStamp');
    if (!url) throw new Error('未配置远程地址或未知页面：overlayStamp');
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.loadURL(url);
    return url;
});

function bindExternalLinkInterception(remoteUrl) {
    var origin = getOrigin(remoteUrl);
    if (!origin || !mainWindow) return;

    mainWindow.webContents.setWindowOpenHandler(function (details) {
        if (getOrigin(details.url) !== origin && isSafeExternalUrl(details.url)) {
            console.log('[UnrealTool] 拦截外部链接，转系统浏览器：', details.url);
            shell.openExternal(details.url);
            return { action: 'deny' };
        }
        return { action: 'allow' };
    });

    mainWindow.webContents.on('will-navigate', function (event, url) {
        if (getOrigin(url) !== origin && isSafeExternalUrl(url)) {
            event.preventDefault();
            console.log('[UnrealTool] 拦截跨域跳转，转系统浏览器：', url);
            shell.openExternal(url);
        }
    });
}

function createWindow() {
    var config = readConfig();
    var remoteUrl = normalizeUrl(config.remoteUrl);
    remoteAppUrl = remoteUrl;
    lastLoadError = '';

    mainWindow = new BrowserWindow({
        width: 1100,
        height: 780,
        backgroundColor: '#1e1e2e',
        title: 'UnrealTool',
        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            preload: path.join(__dirname, 'preload.js')
        }
    });
    mainWindow.setMenuBarVisibility(false);
    bindExternalLinkInterception(remoteUrl);

    // 先显示本地加载页，再由主进程通过 loadURL 跳转到远程 Web 应用
    mainWindow.loadFile(path.join(__dirname, 'index.html'));

    if (remoteUrl) {
        mainWindow.webContents.once('did-finish-load', function () {
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.loadURL(remoteUrl);
            }
        });
    }

    mainWindow.webContents.on('did-fail-load', function (event, errorCode, errorDescription, validatedURL) {
        if (remoteUrl && validatedURL === remoteUrl && mainWindow && !mainWindow.isDestroyed()) {
            lastLoadError = errorDescription || ('错误码 ' + errorCode);
            console.error('UnrealTool 加载远程应用失败：', lastLoadError, validatedURL);
            mainWindow.loadFile(path.join(__dirname, 'index.html'));
        }
    });

    mainWindow.webContents.on('did-finish-load', function () {
        if (remoteUrl && mainWindow && mainWindow.webContents.getURL() === remoteUrl) {
            lastLoadError = '';
        }
    });

    mainWindow.on('closed', function () { mainWindow = null; });
}

function openDebugWindow() {
    if (debugWindow && !debugWindow.isDestroyed()) {
        debugWindow.focus();
        return;
    }

    var localDebugger = path.join(__dirname, 'Debugger', 'index.html');
    var url = fs.existsSync(localDebugger) ? localDebugger : (resolveRemotePage('debugger') || localDebugger);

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

    if (/^https?:\/\//i.test(url) || /^file:\/\//i.test(url)) {
        debugWindow.loadURL(url);
    } else {
        debugWindow.loadFile(url);
    }

    debugWindow.on('closed', function () { debugWindow = null; });
}

app.whenReady().then(function () {
    loadGrantedPaths();
    createWindow();
    app.on('activate', function () {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
});

app.on('window-all-closed', function () {
    if (process.platform !== 'darwin') app.quit();
});

// ===== 受控 IPC：远程页面只能调用下面白名单能力 =====
ipcMain.handle('unrealtool:getConfig', function () {
    return readConfig();
});

// 调试模块：仅允许查看客户端自身源码
ipcMain.handle('debugger:listFiles', function () {
    return DEBUG_SOURCE_FILES.slice();
});

ipcMain.handle('debugger:readFile', async function (event, relative) {
    var key = String(relative || '').replace(/\\/g, '/');
    if (DEBUG_SOURCE_FILES.indexOf(key) === -1) {
        throw new Error('不允许读取该文件：' + relative);
    }
    return await fsp.readFile(path.join(__dirname, key), 'utf8');
});

// uefs 的 path 方法也统一走 IPC，执行端只在主进程
ipcMain.handle('unrealtool:pathBasename', function (event, p) {
    return path.basename(String(p || ''));
});

ipcMain.handle('unrealtool:pathDirname', function (event, p) {
    return path.dirname(String(p || ''));
});

ipcMain.handle('unrealtool:pathJoin', function (event) {
    var args = Array.prototype.slice.call(arguments, 1);
    return path.join.apply(path, args);
});

ipcMain.handle('unrealtool:pathRelative', function (event, from, to) {
    return path.relative(String(from || ''), String(to || ''));
});

// ModuleTemplate 生成能力：由桥接核心在本地执行，不依赖外部模块目录
ipcMain.handle('moduletemplate:generate', async function (event, options) {
    try {
        return await generateModuleTemplate(options, event.sender);
    } catch (e) {
        var message = (e && e.message) || String(e);
        log(event.sender, '错误：' + message);
        return { success: false, error: message };
    }
});

// NetProtoGen 不在客户端包内，保留通道并返回明确提示，避免页面调用时报错
ipcMain.handle('netproto:getConfig', function () {
    return { gitRepoUrl: '', workspaceDir: 'workspace', wikiPathMarker: '/-/wikis/' };
});

ipcMain.handle('netproto:generate', async function (event, options) {
    var message = '客户端桥接未内置 NetProtoGen 生成模块，请在完整应用中执行通讯协议生成。';
    log(event.sender, '错误：' + message);
    return { success: false, error: message };
});

ipcMain.handle('unrealtool:navigate', function (event, target) {
    var url = resolveRemotePage(target);
    if (!url) throw new Error('未配置远程地址或未知页面：' + target);
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.loadURL(url);
    return url;
});

ipcMain.handle('unrealtool:openDebugger', function () {
    openDebugWindow();
    return true;
});

ipcMain.handle('unrealtool:openExternal', async function (event, url) {
    if (!isSafeExternalUrl(url)) {
        throw new Error('仅允许打开 http / https / mailto 链接');
    }
    await shell.openExternal(url);
    return true;
});

ipcMain.handle('unrealtool:openPath', async function (event, filePath) {
    var resolved = await assertGrantedPath(filePath);
    var error = await shell.openPath(resolved);
    if (error) throw new Error(error);
    return true;
});

ipcMain.handle('unrealtool:showOpenDialog', async function (event, options) {
    var result = await dialog.showOpenDialog(mainWindow, sanitizeOpenDialogOptions(options));
    if (!result.canceled && Array.isArray(result.filePaths)) {
        result.filePaths.forEach(grantPathTree);
    }
    return result;
});

ipcMain.handle('unrealtool:pickFile', async function (event, options) {
    options = options || {};
    var properties = ['openFile'];
    if (options.multiple) properties.push('multiSelections');
    var result = await dialog.showOpenDialog(mainWindow, {
        title: options.title || '选择文件',
        properties: properties,
        filters: sanitizeFilters(options.filters)
    });
    if (result.canceled) return [];
    result.filePaths.forEach(grantPathTree);
    return result.filePaths;
});

ipcMain.handle('unrealtool:pickDirectory', async function (event, options) {
    options = options || {};
    var properties = ['openDirectory'];
    if (options.multiple) properties.push('multiSelections');
    var result = await dialog.showOpenDialog(mainWindow, {
        title: options.title || '选择文件夹',
        properties: properties
    });
    if (result.canceled) return [];
    result.filePaths.forEach(grantPathTree);
    return result.filePaths;
});

ipcMain.handle('unrealtool:saveFile', async function (event, options) {
    options = options || {};
    var result = await dialog.showSaveDialog(mainWindow, {
        title: options.title || '保存文件',
        defaultPath: typeof options.defaultPath === 'string' ? options.defaultPath : undefined,
        filters: sanitizeFilters(options.filters)
    });
    if (result.canceled || !result.filePath) return '';
    grantPathTree(result.filePath);
    return result.filePath;
});

ipcMain.handle('unrealtool:readFile', async function (event, filePath) {
    var resolved = await assertGrantedPath(filePath);
    return await fsp.readFile(resolved, 'utf8');
});

ipcMain.handle('unrealtool:writeFile', async function (event, filePath, content) {
    var resolved = await assertGrantedPath(filePath);
    if (typeof content !== 'string') {
        throw new Error('写入内容必须是字符串');
    }
    await fsp.writeFile(resolved, content, 'utf8');
    return true;
});

ipcMain.handle('unrealtool:launch', async function (event, action, args) {
    var key = String(action || '').toLowerCase();
    var program = LAUNCH_PROGRAMS[key];
    if (!program) {
        throw new Error('未允许启动该程序：' + key);
    }

    var safeArgs = [];
    if (program.allowArgsAsPaths) {
        var rawArgs = Array.isArray(args) ? args : [];
        safeArgs = [];
        for (var i = 0; i < rawArgs.length; i++) {
            safeArgs.push(await assertGrantedPath(rawArgs[i]));
        }
    }

    return new Promise(function (resolve, reject) {
        var child = spawn(program.command, safeArgs, { windowsHide: true, stdio: 'ignore' });
        var settled = false;
        child.once('error', function (e) {
            if (!settled) { settled = true; reject(e); }
        });
        child.once('spawn', function () {
            if (!settled) { settled = true; resolve(true); }
        });
    });
});

// ===== uefs 兼容能力：远程页面通过 window.uefs 调用 =====
ipcMain.handle('unrealtool:fsExists', async function (event, filePath) {
    var resolved = await assertGrantedPath(filePath);
    try {
        await fsp.access(resolved);
        return true;
    } catch (e) {
        return false;
    }
});

ipcMain.handle('unrealtool:fsReadBuffer', async function (event, filePath) {
    var resolved = await assertGrantedPath(filePath);
    var buf = await fsp.readFile(resolved);
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
});

ipcMain.handle('unrealtool:fsEnsureDir', async function (event, filePath) {
    var resolved = await assertGrantedPath(filePath);
    await fsp.mkdir(resolved, { recursive: true });
    return true;
});

ipcMain.handle('unrealtool:fsWalkDir', async function (event, rootPath) {
    var root = await assertGrantedPath(rootPath);
    var result = { xlsxFiles: [], configs: [], truncated: false };
    var entryCount = 0;
    var normRoot = root.replace(/[\\/]+$/, '');

    async function walk(dirPath) {
        if (result.truncated) return;
        var entries;
        try {
            entries = await fsp.readdir(dirPath, { withFileTypes: true });
        } catch (e) {
            return;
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
