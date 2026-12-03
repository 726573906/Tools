(function () {
    'use strict';

    var STORAGE_KEY = 'UnrealTool.debugger.breakpoints.v1';
    var currentFile = '';
    var breakpoints = loadBreakpoints();

    var elFileList = document.getElementById('fileList');
    var elCodeView = document.getElementById('codeView');
    var elCurrentFile = document.getElementById('currentFile');
    var elBreakpointList = document.getElementById('breakpointList');
    var btnBackHome = document.getElementById('btnBackHome');
    var btnClear = document.getElementById('btnClearBreakpoints');

    function loadBreakpoints() {
        try {
            var raw = localStorage.getItem(STORAGE_KEY);
            var data = raw ? JSON.parse(raw) : {};
            return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
        } catch (e) {
            return {};
        }
    }

    function saveBreakpoints() {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(breakpoints));
    }

    function breakpointKey(file, line) {
        return file + ':' + line;
    }

    function renderBreakpoints() {
        elBreakpointList.innerHTML = '';
        var files = Object.keys(breakpoints);
        if (files.length === 0) {
            elBreakpointList.innerHTML = '<div class="empty-tip">暂无断点。点击代码行号添加断点。</div>';
            return;
        }
        files.forEach(function (file) {
            var lines = breakpoints[file] || [];
            lines.slice().sort(function (a, b) { return a - b; }).forEach(function (line) {
                var item = document.createElement('div');
                item.className = 'breakpoint-item';
                item.textContent = file + ' : ' + line;
                item.addEventListener('click', function () {
                    if (file !== currentFile) {
                        openFile(file, line);
                    } else {
                        var target = elCodeView.querySelector('[data-line="' + line + '"]');
                        if (target) target.scrollIntoView({ block: 'center' });
                    }
                });
                elBreakpointList.appendChild(item);
            });
        });
    }

    function renderFiles(files) {
        elFileList.innerHTML = '';
        files.forEach(function (file) {
            var item = document.createElement('div');
            item.className = 'file-item';
            item.textContent = file;
            item.title = file;
            item.addEventListener('click', function () { openFile(file); });
            elFileList.appendChild(item);
        });
    }

    function highlightActiveFile() {
        Array.prototype.forEach.call(elFileList.children, function (item) {
            item.classList.toggle('active', item.textContent === currentFile);
        });
    }

    async function openFile(file, focusLine) {
        if (!window.debuggerApi) {
            elCodeView.textContent = '当前环境不支持读取源码。';
            return;
        }
        try {
            var source = await window.debuggerApi.readFile(file);
            currentFile = file;
            elCurrentFile.textContent = file;
            highlightActiveFile();
            renderCode(source || '');
            renderBreakpoints();
            if (focusLine) {
                var target = elCodeView.querySelector('[data-line="' + focusLine + '"]');
                if (target) target.scrollIntoView({ block: 'center' });
            }
        } catch (e) {
            elCodeView.textContent = '读取失败：' + ((e && e.message) || e);
        }
    }

    function renderCode(source) {
        elCodeView.innerHTML = '';
        var lines = String(source).split(/\r?\n/);
        var fragment = document.createDocumentFragment();

        lines.forEach(function (text, index) {
            var lineNo = index + 1;
            var row = document.createElement('div');
            row.className = 'code-line';

            var number = document.createElement('div');
            number.className = 'line-number';
            if ((breakpoints[currentFile] || []).indexOf(lineNo) !== -1) {
                number.classList.add('breakpoint');
            }
            number.textContent = lineNo;
            number.setAttribute('data-line', String(lineNo));
            number.addEventListener('click', function () { toggleBreakpoint(lineNo); });

            var code = document.createElement('div');
            code.className = 'line-code';
            code.textContent = text;

            row.appendChild(number);
            row.appendChild(code);
            fragment.appendChild(row);
        });

        elCodeView.appendChild(fragment);
    }

    function toggleBreakpoint(line) {
        if (!currentFile) return;
        var list = breakpoints[currentFile] || [];
        var idx = list.indexOf(line);
        if (idx === -1) {
            list.push(line);
        } else {
            list.splice(idx, 1);
        }
        if (list.length === 0) delete breakpoints[currentFile];
        else breakpoints[currentFile] = list;
        saveBreakpoints();
        renderCode(elCodeView.textContent);
        renderBreakpoints();
    }

    btnBackHome.addEventListener('click', function () {
        if (window.close) {
            window.close();
            return;
        }
        if (window.nav && window.nav.openHome) window.nav.openHome();
    });

    btnClear.addEventListener('click', function () {
        breakpoints = {};
        saveBreakpoints();
        if (currentFile) {
            var target = elCodeView.querySelectorAll('.line-number.breakpoint');
            Array.prototype.forEach.call(target, function (el) { el.classList.remove('breakpoint'); });
        }
        renderBreakpoints();
    });

    if (!window.debuggerApi) {
        elFileList.innerHTML = '<div class="empty-tip">当前环境不支持源码浏览。</div>';
        elCodeView.textContent = '请通过 Electron 启动本工具。';
        renderBreakpoints();
        return;
    }

    window.debuggerApi.listFiles().then(function (files) {
        renderFiles(files || []);
        renderBreakpoints();
        if (files && files.length) openFile(files[0]);
    }).catch(function (e) {
        elFileList.innerHTML = '<div class="empty-tip">读取文件列表失败。</div>';
        elCodeView.textContent = (e && e.message) || String(e);
        renderBreakpoints();
    });
})();
