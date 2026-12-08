/**
 * Unreal脚本 主导航界面逻辑
 */
(function () {
    'use strict';

    function bind(id, handler) {
        var el = document.getElementById(id);
        if (el) el.addEventListener('click', handler);
    }

    function open(fn, name, fallbackUrl) {
        if (window.nav && window.nav[fn]) {
            window.nav[fn]();
        } else if (fallbackUrl) {
            // 旧版壳子没有新增的导航通道时，走同源跳转，保证页面仍可打开
            window.location.assign(fallbackUrl);
        } else {
            console.error('当前环境不支持打开' + name);
        }
    }

    bind('btnConfig', function () { open('openConfigGenerator', '配置生成'); });
    bind('btnNetProto', function () { open('openNetProtoGen', '通讯协议生成'); });
    bind('btnModuleTemplate', function () { open('openModuleTemplate', '功能模块生成'); });
    bind('btnDebugger', function () { open('openDebugger', '调试'); });
    bind('btnOverlay', function () { open('openOverlay', '图片叠加', 'OverlayStamp/index.html'); });
})();
