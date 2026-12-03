/**
 * Electron 主进程
 * 提供 fs/path/dialog 的 IPC 处理器，渲染进程通过 preload.js 暴露的 uefs.* 调用
 */
'use strict';

const { app, BrowserWindow, dialog, ipcMain } = require('electron');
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
ipcMain.handle('module:openMain', function () {
    if (mainWindow) mainWindow.loadFile(path.join(__dirname, 'index.html'));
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
