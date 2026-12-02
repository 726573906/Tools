/**
 * NetProtoGen 渲染进程逻辑
 */
(function () {
    'use strict';

    var STORAGE_KEY = 'NetProtoGen.params.v1';

    var elClientPath = document.getElementById('inputClientPath');
    var elNamespace = document.getElementById('inputNamespace');
    var elWikiUrl = document.getElementById('inputWikiUrl');
    var elBtnPick = document.getElementById('btnPickClient');
    var elBtnGenerate = document.getElementById('btnGenerate');
    var elBtnBack = document.getElementById('btnBack');
    var elBtnClearLog = document.getElementById('btnClearLog');
    var elLog = document.getElementById('logConsole');
    var elStatus = document.getElementById('statusText');

    function loadParams() {
        try {
            var raw = localStorage.getItem(STORAGE_KEY);
            if (!raw) return;
            var p = JSON.parse(raw);
            if (p.clientPath) elClientPath.value = p.clientPath;
            if (p.namespace) elNamespace.value = p.namespace;
            if (p.wikiUrl) elWikiUrl.value = p.wikiUrl;
        } catch (e) {
            console.warn('读取本地参数失败：', e);
        }
    }

    function saveParams() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify({
                clientPath: elClientPath.value.trim(),
                namespace: elNamespace.value.trim(),
                wikiUrl: elWikiUrl.value.trim()
            }));
        } catch (e) {
            console.warn('保存本地参数失败：', e);
        }
    }

    function log(message, cls) {
        var line = document.createElement('div');
        line.className = 'log-line' + (cls ? ' ' + cls : '');
        var time = new Date().toTimeString().slice(0, 8);
        line.textContent = '[' + time + '] ' + message;
        elLog.appendChild(line);
        elLog.scrollTop = elLog.scrollHeight;
    }

    if (window.uefs) {
        window.uefs.onNetProtoLog && window.uefs.onNetProtoLog(function (message) {
            log(message);
        });
    }

    elBtnPick.addEventListener('click', async function () {
        if (!window.uefs || !window.uefs.pickDirectory) {
            log('当前环境不支持目录选择', 'error');
            return;
        }
        var dir = await window.uefs.pickDirectory();
        if (dir) {
            elClientPath.value = dir;
            saveParams();
        }
    });

    [elClientPath, elNamespace, elWikiUrl].forEach(function (input) {
        input.addEventListener('change', saveParams);
        input.addEventListener('blur', saveParams);
    });

    elBtnBack.addEventListener('click', function () {
        if (window.netproto && window.netproto.openMain) {
            window.netproto.openMain();
        }
    });

    elBtnClearLog.addEventListener('click', function () {
        elLog.innerHTML = '';
    });

    elBtnGenerate.addEventListener('click', async function () {
        if (!window.netproto || !window.netproto.generate) {
            log('当前环境不支持协议生成', 'error');
            return;
        }
        saveParams();
        elBtnGenerate.disabled = true;
        elStatus.textContent = '正在拉取并生成...';
        log('开始执行生成任务');
        try {
            var result = await window.netproto.generate({
                clientPath: elClientPath.value.trim(),
                namespace: elNamespace.value.trim(),
                wikiUrl: elWikiUrl.value.trim()
            });
            if (result && result.success) {
                elStatus.textContent = '生成成功：' + result.messageCount + ' 个消息 / ' + result.files.length + ' 个文件';
                log('生成成功：' + result.files.join('、'), 'success');
            } else {
                elStatus.textContent = '生成失败';
                log((result && result.error) || '未知错误', 'error');
            }
        } catch (e) {
            elStatus.textContent = '生成失败';
            log('异常：' + ((e && e.message) || e), 'error');
        } finally {
            elBtnGenerate.disabled = false;
        }
    });

    loadParams();

    if (!window.uefs || !window.netproto || !window.netproto.generate) {
        elBtnGenerate.disabled = true;
        elStatus.textContent = '环境不支持';
        log('未检测到 Electron 环境（window.uefs / window.netproto 不存在）。', 'error');
        log('请通过 npm start 启动本工具，不要直接用浏览器打开 HTML 文件。', 'error');
    } else {
        log('模块已就绪，请填写参数后点击「拉取并生成」');
    }
})();
