/**
 * ModuleTemplate 渲染进程逻辑
 */
(function () {
    'use strict';

    var STORAGE_KEY = 'ModuleTemplate.params.v1';

    var elFeatureName = document.getElementById('inputFeatureName');
    var elNamespace = document.getElementById('inputNamespace');
    var elFeaturePath = document.getElementById('inputFeaturePath');
    var elBtnPick = document.getElementById('btnPickPath');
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
            if (p.featureName) elFeatureName.value = p.featureName;
            if (p.namespace) elNamespace.value = p.namespace;
            if (p.featurePath) elFeaturePath.value = p.featurePath;
        } catch (e) {
            console.warn('读取本地参数失败：', e);
        }
    }

    function saveParams() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify({
                featureName: elFeatureName.value.trim(),
                namespace: elNamespace.value.trim(),
                featurePath: elFeaturePath.value.trim()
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

    if (window.moduleTemplate && window.moduleTemplate.onLog) {
        window.moduleTemplate.onLog(function (message) { log(message); });
    }

    elBtnPick.addEventListener('click', async function () {
        if (!window.uefs || !window.uefs.pickDirectory) {
            log('当前环境不支持目录选择', 'error');
            return;
        }
        var dir = await window.uefs.pickDirectory();
        if (dir) {
            elFeaturePath.value = dir;
            saveParams();
        }
    });

    [elFeatureName, elNamespace, elFeaturePath].forEach(function (input) {
        input.addEventListener('change', saveParams);
        input.addEventListener('blur', saveParams);
    });

    elBtnBack.addEventListener('click', function () {
        if (window.nav && window.nav.openHome) {
            window.nav.openHome();
        }
    });

    elBtnClearLog.addEventListener('click', function () {
        elLog.innerHTML = '';
    });

    elBtnGenerate.addEventListener('click', async function () {
        if (!window.moduleTemplate || !window.moduleTemplate.generate) {
            log('当前环境不支持模块生成', 'error');
            return;
        }
        saveParams();
        elBtnGenerate.disabled = true;
        elStatus.textContent = '正在生成...';
        log('开始执行模块生成任务');
        try {
            var result = await window.moduleTemplate.generate({
                featureName: elFeatureName.value.trim(),
                namespace: elNamespace.value.trim(),
                featurePath: elFeaturePath.value.trim()
            });
            if (result && result.success) {
                elStatus.textContent = '生成成功：' + result.files.length + ' 个文件';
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

    if (!window.uefs || !window.moduleTemplate || !window.moduleTemplate.generate) {
        elBtnGenerate.disabled = true;
        elStatus.textContent = '环境不支持';
        log('未检测到 Electron 环境（window.uefs / window.moduleTemplate 不存在）。', 'error');
        log('请通过 npm start 启动本工具，不要直接用浏览器打开 HTML 文件。', 'error');
    } else {
        log('模块已就绪，请填写参数后点击「生成模块代码」');
    }
})();
