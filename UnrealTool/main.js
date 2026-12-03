/**
 * UnrealTool 壳子主进程
 * 从外部 config.json 读取 remoteUrl，通过 loadURL 动态加载 Nginx 上的远程 Web 应用
 */
'use strict';

const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');

let mainWindow = null;
let lastLoadError = '';

// 配置文件路径：打包后放在 exe 同级 resources/config.json（asar 外，可修改）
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
    // remoteUrl 优先，homeHtml 仅作为旧配置兼容
    var address = cfg.remoteUrl || cfg.homeHtml || '';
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

ipcMain.handle('unrealtool:getConfig', function () {
    return readConfig();
});
