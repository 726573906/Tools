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

contextBridge.exposeInMainWorld('unrealToolApi', {
    getConfig: function () { return invoke('unrealtool:getConfig'); },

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
