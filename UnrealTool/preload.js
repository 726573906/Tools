/**
 * UnrealTool 壳子 preload
 * 通过 contextBridge 暴露受控 API，远程页面无法直接访问 Node / fs / child_process
 */
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function invoke(channel, ...args) {
    return ipcRenderer.invoke(channel, ...args);
}

function openExternal(url) { return invoke('unrealtool:openExternal', url); }
function openPath(filePath) { return invoke('unrealtool:openPath', filePath); }
function pickFile(options) { return invoke('unrealtool:pickFile', options); }
function pickDirectory(options) { return invoke('unrealtool:pickDirectory', options); }
function saveFile(options) { return invoke('unrealtool:saveFile', options); }
function readFile(filePath) { return invoke('unrealtool:readFile', filePath); }
function writeFile(filePath, content) { return invoke('unrealtool:writeFile', filePath, content); }
function launch(action, args) { return invoke('unrealtool:launch', action, args); }
function navigate(target) { return invoke('unrealtool:navigate', target); }

function uefsExists(filePath) { return invoke('unrealtool:fsExists', filePath); }
function uefsReadBuffer(filePath) { return invoke('unrealtool:fsReadBuffer', filePath); }
function uefsEnsureDir(filePath) { return invoke('unrealtool:fsEnsureDir', filePath); }
function uefsWalkDir(rootPath) { return invoke('unrealtool:fsWalkDir', rootPath); }
function showOpenDialog(options) { return invoke('unrealtool:showOpenDialog', options); }

function uefsPickDirectory() {
    return pickDirectory().then(function (list) {
        return list && list.length ? list[0] : '';
    });
}
function uefsPickFiles() {
    return pickFile({ multiple: true });
}

function generateModuleTemplate(options) { return invoke('moduletemplate:generate', options); }
function getNetProtoConfig() { return invoke('netproto:getConfig'); }
function generateNetProto(options) { return invoke('netproto:generate', options); }

function onNetProtoLog(callback) {
    ipcRenderer.on('netproto:log', function (event, message) { callback(message); });
}
function onModuleLog(callback) {
    ipcRenderer.on('moduletemplate:log', function (event, message) { callback(message); });
}

contextBridge.exposeInMainWorld('unrealToolApi', {
    getConfig: function () { return invoke('unrealtool:getConfig'); },
    navigate: navigate,
    openDebugger: function () { return invoke('unrealtool:openDebugger'); },

    // 打开链接
    openExternal: openExternal,
    openLink: openExternal,

    // 打开本地文件 / 文件夹
    openPath: openPath,
    openFile: openPath,

    // 选择路径（读 / 写前必须先授权）
    pickFile: pickFile,
    selectFile: pickFile,
    pickDirectory: pickDirectory,
    selectDirectory: pickDirectory,
    saveFile: saveFile,

    // 读写文件
    readFile: readFile,
    writeFile: writeFile,

    // 启动白名单程序
    launch: launch,
    launchProgram: launch
});

// 原 Electron 页面使用的 uefs 能力
contextBridge.exposeInMainWorld('uefs', {
    basename: function (p) { return invoke('unrealtool:pathBasename', p); },
    dirname: function (p) { return invoke('unrealtool:pathDirname', p); },
    joinPath: function () { return invoke('unrealtool:pathJoin', ...arguments); },
    relative: function (from, to) { return invoke('unrealtool:pathRelative', from, to); },

    exists: uefsExists,
    readText: readFile,
    readBuffer: uefsReadBuffer,
    writeText: writeFile,
    ensureDir: uefsEnsureDir,
    walkDir: uefsWalkDir,

    pickDirectory: uefsPickDirectory,
    pickFiles: uefsPickFiles,
    showOpenDialog: showOpenDialog,

    onNetProtoLog: onNetProtoLog
});

// 统一导航
contextBridge.exposeInMainWorld('nav', {
    openHome: function () { return navigate('home'); },
    openConfigGenerator: function () { return navigate('configGenerator'); },
    openNetProtoGen: function () { return navigate('netProtoGen'); },
    openModuleTemplate: function () { return navigate('moduleTemplate'); },
    openDebugger: function () { return invoke('unrealtool:openDebugger'); },
    openOverlay: function () { return invoke('unrealtool:openOverlay'); }
});

// 图片叠加模块
contextBridge.exposeInMainWorld('overlayApi', {
    grantDir: function (dir) { return invoke('unrealtool:overlayGrantDir', dir); },
    listImages: function (options) { return invoke('unrealtool:overlayListImages', options); },
    savePng: function (outDir, filename, dataUrl) {
        return invoke('unrealtool:overlaySavePng', outDir, filename, dataUrl);
    },
    onLog: function (callback) {
        ipcRenderer.on('overlay:log', function (event, message) { callback(message); });
    }
});

// 调试模块
contextBridge.exposeInMainWorld('debuggerApi', {
    listFiles: function () { return invoke('debugger:listFiles'); },
    readFile: function (relative) { return invoke('debugger:readFile', relative); }
});

// NetProtoGen 通讯协议生成模块
contextBridge.exposeInMainWorld('netproto', {
    generate: generateNetProto,
    getConfig: getNetProtoConfig,
    openNetProtoGen: function () { return navigate('netProtoGen'); },
    openMain: function () { return navigate('home'); },
    onNetProtoLog: onNetProtoLog
});

// ModuleTemplate 功能模块代码生成模块
contextBridge.exposeInMainWorld('moduleTemplate', {
    generate: generateModuleTemplate,
    openModuleTemplate: function () { return navigate('moduleTemplate'); },
    openMain: function () { return navigate('home'); },
    onLog: onModuleLog
});
