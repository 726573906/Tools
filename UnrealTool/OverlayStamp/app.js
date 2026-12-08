(function () {
    'use strict';

    var elBaseAddress = document.getElementById('baseAddress');
    var elMark = document.getElementById('markPath');
    var elBase = document.getElementById('baseDir');
    var elOut = document.getElementById('outDir');
    var elPosition = document.getElementById('position');
    var elCustomXY = document.getElementById('customXY');
    var elCustomPosition = document.getElementById('customPosition');
    var elLog = document.getElementById('logConsole');
    var btnMark = document.getElementById('btnPickMark');
    var btnBase = document.getElementById('btnPickBase');
    var btnOut = document.getElementById('btnPickOut');
    var btnRun = document.getElementById('btnRun');
    var btnClear = document.getElementById('btnClearLog');
    var btnBack = document.getElementById('btnBackHome');
    var btnSaveConfig = document.getElementById('btnSaveConfig');
    var btnLoadConfig = document.getElementById('btnLoadConfig');
    var btnClearConfig = document.getElementById('btnClearConfig');

    var CONFIG_KEY = 'overlayStampConfig';
    var PATH_FIELDS = ['baseAddress', 'markPath', 'baseDir', 'outDir'];
    var CONFIG_FIELDS = PATH_FIELDS.concat([
        'position', 'customPosition', 'margin', 'scale', 'rotation',
        'width', 'height', 'opacity'
    ]);

    function log(message, cls) {
        var line = document.createElement('div');
        line.className = 'log-line' + (cls ? ' ' + cls : '');
        var time = new Date().toTimeString().slice(0, 8);
        line.textContent = '[' + time + '] ' + message;
        elLog.appendChild(line);
        elLog.scrollTop = elLog.scrollHeight;
    }

    function num(id) {
        var v = document.getElementById(id).value.trim();
        return v === '' ? 0 : Number(v);
    }

    function numOrNull(id) {
        var v = document.getElementById(id).value.trim();
        return v === '' ? null : Number(v);
    }

    // 地址配置：绝对路径原样使用；相对地址按「基础地址」拼接
    function isAbsolutePath(p) {
        return /^[A-Za-z]:[\\/]/.test(p) || /^\\\\/.test(p) || /^\//.test(p);
    }

    function joinWithBase(base, p) {
        var sep = base.indexOf('\\') !== -1 ? '\\' : '/';
        return base.replace(/[\\/]+$/, '') + sep + String(p).replace(/^[\\/]+/, '');
    }

    function resolvePath(value) {
        var p = String(value || '').trim();
        if (!p) return '';
        var base = elBaseAddress.value.trim();
        if (isAbsolutePath(p) || !base || !isAbsolutePath(base)) return p;
        return joinWithBase(base, p);
    }

    function collectConfig() {
        var cfg = {};
        CONFIG_FIELDS.forEach(function (id) {
            var el = document.getElementById(id);
            if (el) cfg[id] = el.value;
        });
        return cfg;
    }

    function applyConfig(cfg) {
        if (!cfg || typeof cfg !== 'object') return false;
        CONFIG_FIELDS.forEach(function (id) {
            var el = document.getElementById(id);
            if (el && typeof cfg[id] === 'string') el.value = cfg[id];
        });
        toggleCustom();
        return true;
    }

    function saveConfig() {
        try {
            localStorage.setItem(CONFIG_KEY, JSON.stringify(collectConfig()));
            log('路径 / 地址配置与叠加参数已保存到本地。', 'success');
        } catch (e) {
            log('保存配置失败：' + ((e && e.message) || e), 'error');
        }
    }

    function loadConfig(announce) {
        try {
            var raw = localStorage.getItem(CONFIG_KEY);
            if (!raw) {
                if (announce) log('本地还没有保存的配置。', 'error');
                return false;
            }
            var ok = applyConfig(JSON.parse(raw));
            if (announce) log(ok ? '已载入本地保存的配置。' : '配置内容无效。', ok ? 'success' : 'error');
            return ok;
        } catch (e) {
            if (announce) log('载入配置失败：' + ((e && e.message) || e), 'error');
            return false;
        }
    }

    function clearConfig() {
        try { localStorage.removeItem(CONFIG_KEY); } catch (e) {}
        PATH_FIELDS.forEach(function (id) {
            var el = document.getElementById(id);
            if (el) el.value = '';
        });
        log('已清空本地保存的路径 / 地址配置。', 'success');
    }

    function options() {
        var position = elPosition.value === 'custom' ? elCustomPosition.value.trim() : elPosition.value;
        return {
            mark: resolvePath(elMark.value),
            base_dir: resolvePath(elBase.value),
            out_dir: resolvePath(elOut.value),
            position: position || 'center',
            margin: num('margin'),
            scale: num('scale'),
            rotation: num('rotation'),
            width: numOrNull('width'),
            height: numOrNull('height'),
            opacity: num('opacity')
        };
    }

    function toggleCustom() {
        elCustomXY.style.display = elPosition.value === 'custom' ? 'flex' : 'none';
    }

    function loadImage(dataUrl) {
        return new Promise(function (resolve, reject) {
            var img = new Image();
            img.onload = function () { resolve(img); };
            img.onerror = function () { reject(new Error('图片解码失败')); };
            img.src = dataUrl;
        });
    }

    function measureMark(img, opts) {
        if (opts.width !== null || opts.height !== null) {
            if (opts.width !== null && opts.height !== null) {
                return { w: opts.width, h: opts.height };
            }
            if (opts.width !== null) {
                return { w: opts.width, h: Math.max(1, Math.round(img.height * opts.width / img.width)) };
            }
            return { w: Math.max(1, Math.round(img.width * opts.height / img.height)), h: opts.height };
        }
        var scale = opts.scale > 0 ? opts.scale : 1;
        return {
            w: Math.max(1, Math.round(img.width * scale)),
            h: Math.max(1, Math.round(img.height * scale))
        };
    }

    function anchor(position, bw, bh, mw, mh, margin) {
        switch (position) {
            case 'top-left': return { x: margin, y: margin };
            case 'top-right': return { x: bw - mw - margin, y: margin };
            case 'bottom-left': return { x: margin, y: bh - mh - margin };
            case 'bottom-right': return { x: bw - mw - margin, y: bh - mh - margin };
            case 'center': return { x: Math.round((bw - mw) / 2), y: Math.round((bh - mh) / 2) };
            default:
                var parts = String(position).split(',');
                if (parts.length !== 2) throw new Error('position 必须是预设名称或 x,y');
                return { x: parseInt(parts[0].trim(), 10) || 0, y: parseInt(parts[1].trim(), 10) || 0 };
        }
    }

    async function pickMark() {
        if (!window.uefs || !window.uefs.showOpenDialog) {
            log('当前环境不支持文件选择。', 'error');
            return;
        }
        var result = await window.uefs.showOpenDialog({
            title: '选择覆盖图',
            properties: ['openFile'],
            filters: [{ name: '图片', extensions: ['png', 'bmp'] }]
        });
        if (result && !result.canceled && result.filePaths.length) {
            elMark.value = result.filePaths[0];
        }
    }

    async function pickDirectory(input) {
        if (!window.uefs || !window.uefs.pickDirectory) {
            log('当前环境不支持目录选择。', 'error');
            return;
        }
        var dir = await window.uefs.pickDirectory();
        if (!dir) return;
        input.value = dir;
        if (window.overlayApi && window.overlayApi.grantDir) {
            await window.overlayApi.grantDir(dir);
        }
    }

    async function run() {
        if (!window.overlayApi) {
            log('当前客户端缺少图片叠加桥接，请重新打包或重新安装客户端后重试。', 'error');
            return;
        }

        var opts = options();
        if (!opts.mark) { log('请填写或选择覆盖图地址。', 'error'); return; }
        if (!opts.base_dir) { log('请填写或选择底图文件夹地址。', 'error'); return; }
        if (!opts.out_dir) { log('请填写或选择输出文件夹地址。', 'error'); return; }

        var addr = elBaseAddress.value.trim();
        if (addr && !isAbsolutePath(addr)) {
            log('基础地址不是完整路径，相对地址将按原样使用：' + addr, 'error');
        }
        log('覆盖图：' + opts.mark);
        log('底图文件夹：' + opts.base_dir);
        log('输出文件夹：' + opts.out_dir);

        btnRun.disabled = true;
        log('开始叠加，请稍候...');
        try {
            await window.overlayApi.grantDir(opts.out_dir);

            var data = await window.overlayApi.listImages({
                mark: opts.mark,
                base_dir: opts.base_dir
            });
            if (!data.bases || data.bases.length === 0) {
                throw new Error('底图文件夹里没有可处理的 PNG/BMP 图片');
            }

            var markImg = await loadImage(data.mark.dataUrl);
            var size = measureMark(markImg, opts);
            var opacity = Math.max(0, Math.min(1, opts.opacity));
            var rad = opts.rotation * Math.PI / 180;
            var done = 0;

            for (var i = 0; i < data.bases.length; i++) {
                var base = data.bases[i];
                var baseImg = await loadImage(base.dataUrl);
                var canvas = document.createElement('canvas');
                canvas.width = baseImg.width;
                canvas.height = baseImg.height;
                var ctx = canvas.getContext('2d');
                ctx.drawImage(baseImg, 0, 0);

                var pos = anchor(opts.position, canvas.width, canvas.height,
                                 size.w, size.h, opts.margin);
                ctx.save();
                ctx.globalAlpha = opacity;
                ctx.translate(pos.x + size.w / 2, pos.y + size.h / 2);
                ctx.rotate(rad);
                ctx.drawImage(markImg, -size.w / 2, -size.h / 2, size.w, size.h);
                ctx.restore();

                var filename = base.name.replace(/\.[^.]+$/, '') + '_stamped.png';
                await window.overlayApi.savePng(opts.out_dir, filename, canvas.toDataURL('image/png'));
                done++;
                log('[' + done + '/' + data.bases.length + '] ' + base.name + ' -> ' + filename);
            }

            log('完成，共处理 ' + done + ' 张，输出目录：' + opts.out_dir, 'success');
        } catch (e) {
            log('失败：' + ((e && e.message) || e), 'error');
        } finally {
            btnRun.disabled = false;
        }
    }

    btnMark.addEventListener('click', pickMark);
    btnBase.addEventListener('click', function () { pickDirectory(elBase); });
    btnOut.addEventListener('click', function () { pickDirectory(elOut); });
    elPosition.addEventListener('change', toggleCustom);
    btnClear.addEventListener('click', function () { elLog.innerHTML = ''; });
    btnBack.addEventListener('click', function () {
        if (window.nav && window.nav.openHome) window.nav.openHome();
    });
    btnRun.addEventListener('click', run);
    btnSaveConfig.addEventListener('click', saveConfig);
    btnLoadConfig.addEventListener('click', function () { loadConfig(true); });
    btnClearConfig.addEventListener('click', clearConfig);

    toggleCustom();
    if (loadConfig(false)) {
        log('已自动恢复上次保存的路径 / 地址配置。');
    }

    if (!window.overlayApi) {
        log('当前客户端版本过旧，缺少图片叠加桥接（window.overlayApi）。请重新打包或重新安装客户端后重试。', 'error');
        return;
    }

    if (window.overlayApi.onLog) {
        window.overlayApi.onLog(function (message) { log(message); });
    }
    log('图片叠加模块已就绪（纯 Electron / Canvas 实现）。');
})();
