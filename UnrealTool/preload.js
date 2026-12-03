/**
 * UnrealTool 壳子 preload
 * 暴露配置与加载状态读取接口给渲染进程
 */
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('unrealToolApi', {
    getConfig: function () {
        return ipcRenderer.invoke('unrealtool:getConfig');
    }
});
