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
    pickFiles: function () { return ipcRenderer.invoke('dialog:pickFiles'); }
});
