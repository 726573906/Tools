/**
 * Electron preload
 * 在隔离的上下文里把白名单 IPC 包成 window.uefs.* 异步方法
 * 不暴露 require / process / fs
 */
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('uefs', {
    // path
    basename: function (p) { return ipcRenderer.invoke('path:basename', p); },
    dirname: function (p) { return ipcRenderer.invoke('path:dirname', p); },
    joinPath: function () {
        var args = Array.prototype.slice.call(arguments);
        return ipcRenderer.invoke('path:join', ...args);
    },
    relative: function (from, to) { return ipcRenderer.invoke('path:relative', from, to); },

    // fs
    exists: function (p) { return ipcRenderer.invoke('fs:exists', p); },
    readText: function (p) { return ipcRenderer.invoke('fs:readText', p); },
    readBuffer: function (p) { return ipcRenderer.invoke('fs:readBuffer', p); },
    writeText: function (p, content) { return ipcRenderer.invoke('fs:writeText', p, content); },
    ensureDir: function (p) { return ipcRenderer.invoke('fs:ensureDir', p); },
    walkDir: function (rootPath) { return ipcRenderer.invoke('fs:walkDir', rootPath); },

    // dialog
    pickDirectory: function () { return ipcRenderer.invoke('dialog:pickDirectory'); },
    pickFiles: function () { return ipcRenderer.invoke('dialog:pickFiles'); },
    showOpenDialog: function (options) { return ipcRenderer.invoke('dialog:showOpenDialog', options); }
});

// NetProtoGen 通讯协议生成模块
contextBridge.exposeInMainWorld('netproto', {
    generate: function (options) { return ipcRenderer.invoke('netproto:generate', options); },
    getConfig: function () { return ipcRenderer.invoke('netproto:getConfig'); },
    openNetProtoGen: function () { return ipcRenderer.invoke('module:openNetProtoGen'); },
    openMain: function () { return ipcRenderer.invoke('module:openMain'); },
    onNetProtoLog: function (callback) {
        ipcRenderer.on('netproto:log', function (event, message) { callback(message); });
    }
});

// 统一导航
contextBridge.exposeInMainWorld('nav', {
    openHome: function () { return ipcRenderer.invoke('module:openHome'); },
    openConfigGenerator: function () { return ipcRenderer.invoke('module:openConfigGenerator'); },
    openNetProtoGen: function () { return ipcRenderer.invoke('module:openNetProtoGen'); },
    openModuleTemplate: function () { return ipcRenderer.invoke('module:openModuleTemplate'); },
    openDebugger: function () { return ipcRenderer.invoke('module:openDebugger'); },
    openOverlay: function () { return ipcRenderer.invoke('module:openOverlay'); }
});

// 图片叠加模块
contextBridge.exposeInMainWorld('overlayApi', {
    grantDir: function (dir) { return ipcRenderer.invoke('overlay:grantDir', dir); },
    listImages: function (options) { return ipcRenderer.invoke('overlay:listImages', options); },
    savePng: function (outDir, filename, dataUrl) {
        return ipcRenderer.invoke('overlay:savePng', outDir, filename, dataUrl);
    },
    onLog: function (callback) {
        ipcRenderer.on('overlay:log', function (event, message) { callback(message); });
    }
});

// 调试模块
contextBridge.exposeInMainWorld('debuggerApi', {
    listFiles: function () { return ipcRenderer.invoke('debugger:listFiles'); },
    readFile: function (relative) { return ipcRenderer.invoke('debugger:readFile', relative); }
});

// ModuleTemplate 功能模块代码生成模块
contextBridge.exposeInMainWorld('moduleTemplate', {
    generate: function (options) { return ipcRenderer.invoke('moduletemplate:generate', options); },
    openModuleTemplate: function () { return ipcRenderer.invoke('module:openModuleTemplate'); },
    openMain: function () { return ipcRenderer.invoke('module:openMain'); },
    onLog: function (callback) {
        ipcRenderer.on('moduletemplate:log', function (event, message) { callback(message); });
    }
});
