/**
 * UnrealTool 壳子主进程
 * 从外部 config.json 读取 remoteUrl，通过 loadURL 动态加载 Nginx 上的远程 Web 应用
 * 通过 preload + contextBridge + ipcMain 提供受控的本地能力桥
 */
'use strict';

const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const fsp = fs.promises;

let mainWindow = null;
let lastLoadError = '';

// 远程页面只能访问通过对话框显式授权过的路径
const grantedPaths = new Set();

// 允许启动的程序白名单：远程页面只能传动作名，不能传任意命令
const LAUNCH_PROGRAMS = {
    notepad: { command: 'notepad.exe', allowArgsAsPaths: true },
    explorer: { command: 'explorer.exe', allowArgsAsPaths: true },
    calc: { command: 'calc.exe', allowArgsAsPaths: false }
};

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

function isGranted(value) {
    var key = toPathKey(value);
    var sep = process.platform === 'win32' ? '\\' : '/';
    for (var granted of grantedPaths) {
        if (key === granted || key.indexOf(granted + sep) === 0) return true;
    }
    return false;
}

function assertGrantedPath(value) {
    if (typeof value !== 'string' || !value.trim()) {
        throw new Error('缺少文件路径');
    }
    if (value.indexOf('\0') !== -1) {
        throw new Error('非法文件路径');
    }
    var resolved = path.resolve(value);
    if (!isGranted(resolved)) {
        throw new Error('路径未授权：请先通过 pickFile / pickDirectory / saveFile 选择');
    }
    return resolved;
}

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

app.whenReady().then(function () {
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

ipcMain.handle('unrealtool:openExternal', async function (event, url) {
    if (!isSafeExternalUrl(url)) {
        throw new Error('仅允许打开 http / https / mailto 链接');
    }
    await shell.openExternal(url);
    return true;
});

ipcMain.handle('unrealtool:openPath', async function (event, filePath) {
    var resolved = assertGrantedPath(filePath);
    var error = await shell.openPath(resolved);
    if (error) throw new Error(error);
    return true;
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
    result.filePaths.forEach(grantPath);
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
    result.filePaths.forEach(grantPath);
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
    grantPath(result.filePath);
    return result.filePath;
});

ipcMain.handle('unrealtool:readFile', async function (event, filePath) {
    var resolved = assertGrantedPath(filePath);
    return await fsp.readFile(resolved, 'utf8');
});

ipcMain.handle('unrealtool:writeFile', async function (event, filePath, content) {
    var resolved = assertGrantedPath(filePath);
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
        safeArgs = rawArgs.map(assertGrantedPath);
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
