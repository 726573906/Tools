/**
 * UE Config Generator (Electron 版)
 * XLSX -> UE C++ Config.h + JSON
 *
 * 数据模型基于"磁盘路径字符串"，不再使用浏览器 File System Access API。
 * 所有 fs/path 操作通过 preload.js 暴露的 window.uefs.* 调用主进程。
 *
 * globalConfig.json 查找：从 xlsx 所在目录用 path.dirname 逐级向上遍历真实磁盘。
 * JSON 输出目录 = origin/project/lan/<globalConfig 到 xlsx 的相对路径>，目录不存在自动创建。
 */
(function () {
    'use strict';

    // ===== State =====
    let headerDirPath = null;        // string，Config.h 输出目录
    let pendingFiles = [];            // {key, name, path, dirPath, relPath, status, message, fieldCount, dataRowCount}
    let isProcessing = false;

    const GLOBAL_CONFIG_NAME = 'globalConfig.json';

    // 兼容性检查（理论上 Electron 永远有 uefs）
    const hasUefs = typeof window !== 'undefined' && !!window.uefs;

    // ===== Type System =====
    var BASIC_TYPE_DEFAULTS = {
        'int8': '0', 'int16': '0', 'int32': '0', 'int64': '0',
        'uint8': '0', 'uint16': '0', 'uint32': '0', 'uint64': '0',
        'float': '0.0f', 'double': '0.0',
        'bool': 'false'
    };

    var CUSTOM_TYPE_MAP = {
        'ArrayString': 'TArray<FString>',
        'ArrayDouble': 'TArray<double>'
    };

    var ARRAY_TYPES = ['ArrayString', 'ArrayDouble'];
    var NUMERIC_INT_TYPES = ['int8', 'int16', 'int32', 'int64', 'uint8', 'uint16', 'uint32', 'uint64'];
    var FLOAT_TYPES = ['float', 'double'];
    var STRING_TYPES = ['FString', 'FName', 'FText'];

    function getDefaultValue(type) { return BASIC_TYPE_DEFAULTS[type] || null; }
    function isNumericIntType(type) { return NUMERIC_INT_TYPES.indexOf(type) !== -1; }
    function isFloatType(type) { return FLOAT_TYPES.indexOf(type) !== -1; }
    function isBoolType(type) { return type === 'bool'; }
    function isStringType(type) { return STRING_TYPES.indexOf(type) !== -1; }
    function isArrayType(type) { return ARRAY_TYPES.indexOf(type) !== -1; }

    function convertJsonValue(value, type) {
        if (value === undefined || value === null || value === '') {
            if (isNumericIntType(type) || isFloatType(type)) return 0;
            if (isBoolType(type)) return false;
            if (isStringType(type)) return '';
            return null;
        }
        if (isNumericIntType(type)) {
            var n = parseInt(value, 10);
            return isNaN(n) ? 0 : n;
        }
        if (isFloatType(type)) {
            var f = parseFloat(value);
            return isNaN(f) ? 0 : f;
        }
        if (isBoolType(type)) {
            if (typeof value === 'boolean') return value;
            var s = String(value).toLowerCase().trim();
            return s === 'true' || s === '1' || s === 'yes' || s === '是';
        }
        if (type === 'ArrayString') {
            var parts = String(value).split('|');
            var arr = [];
            for (var k = 0; k < parts.length; k++) {
                var p = parts[k].trim();
                if (p !== '') arr.push(p);
            }
            return arr.length > 0 ? arr : null;
        }
        if (type === 'ArrayDouble') {
            var dparts = String(value).split('|');
            var darr = [];
            for (var d = 0; d < dparts.length; d++) {
                var dp = dparts[d].trim();
                if (dp !== '') {
                    var dv = parseFloat(dp);
                    if (!isNaN(dv)) darr.push(dv);
                }
            }
            return darr.length > 0 ? darr : null;
        }
        return String(value);
    }

    // ===== Name Extraction =====
    function getNamesFromFilename(filename) {
        var tableName = filename.replace(/\.(xlsx|xls)$/i, '');
        var configName;
        if (tableName.endsWith('Config')) {
            configName = tableName;
        } else {
            configName = tableName + 'Config';
        }
        return {
            tableName: tableName,
            configName: configName,
            headerFile: configName + '.h',
            jsonFile: tableName + '.json',
            structName: 'F' + configName,
            includeName: configName + '.generated.h'
        };
    }

    // ===== Area Preservation =====
    function extractPreservedArea(content, areaName) {
        var beginMarker = '/*-*begin $' + areaName + '*-*/';
        var endMarker = '/*-*end $' + areaName + '*-*/';
        var beginIdx = content.indexOf(beginMarker);
        if (beginIdx === -1) return null;
        var beginLineEnd = content.indexOf('\n', beginIdx + beginMarker.length);
        if (beginLineEnd === -1) return null;
        var endIdx = content.indexOf(endMarker, beginLineEnd);
        if (endIdx === -1) return null;
        var contentEnd = endIdx;
        while (contentEnd > beginLineEnd && content[contentEnd - 1] !== '\n') {
            contentEnd--;
        }
        var areaContent = content.substring(beginLineEnd + 1, contentEnd);
        areaContent = areaContent.replace(/\s+$/, '');
        return areaContent;
    }

    // ===== C++ Header Generation =====
    function generateCppHeader(names, fields, xlsxPath, existingContent) {
        var now = new Date();
        var pad = function (n) { return String(n).padStart(2, '0'); };
        var timeStr = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()) +
            ' ' + pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds());

        var area1Content = '//这里填写类上方的手写内容';
        var area2Content = '\t//这里填写类里面的手写内容';

        if (existingContent) {
            var a1 = extractPreservedArea(existingContent, 'area1');
            if (a1 !== null) area1Content = a1;
            var a2 = extractPreservedArea(existingContent, 'area2');
            if (a2 !== null) area2Content = a2;
        }

        var fieldsCode = '';
        for (var i = 0; i < fields.length; i++) {
            var field = fields[i];
            var cppType = CUSTOM_TYPE_MAP[field.type] || field.type;
            var defaultValue = getDefaultValue(field.type);
            var decl;
            if (defaultValue !== null) {
                decl = cppType + ' ' + field.name + ' = ' + defaultValue + ';';
            } else {
                decl = cppType + ' ' + field.name + ';';
            }
            fieldsCode += '\n\t/**\n\t * ' + field.description + '  \n\t */\n';
            fieldsCode += '\tUPROPERTY(EditDefaultsOnly, BlueprintReadWrite)\n';
            fieldsCode += '\t' + decl + '\n';
        }

        return '#pragma once\n' +
            '/*-*begin $area1*-*/\n' +
            area1Content + '\n' +
            '/*-*end $area1*-*/\n' +
            '\n' +
            '#include "CoreMinimal.h"\n' +
            '#include "Engine/DataTable.h"\n' +
            '#include "' + names.includeName + '"\n' +
            '\n' +
            '\n' +
            '\n' +
            '/**\n' +
            ' * 给出生成的' + names.tableName + '.xlsx文件的路径 ' + xlsxPath + '\n' +
            ' * 创建时间：' + timeStr + '\n' +
            ' */\n' +
            'USTRUCT(BlueprintType)\n' +
            'struct ' + names.structName + ' : public FTableRowBase\n' +
            '{\n' +
            '\tGENERATED_BODY()\n' +
            '\n' +
            '\t/*-*begin $area2*-*/\n' +
            area2Content + '\n' +
            '\t/*-*end $area2*-*/\n' +
            fieldsCode +
            '};\n';
    }

    // ===== JSON Generation =====
    function generateJson(fields, dataRows) {
        var jsonArray = [];
        for (var i = 0; i < dataRows.length; i++) {
            var row = dataRows[i];
            var obj = {};
            for (var j = 0; j < fields.length; j++) {
                var field = fields[j];
                var cellValue = row[field.colIdx];
                var val = convertJsonValue(cellValue, field.type);
                if (val !== null) {
                    obj[field.name] = val;
                }
            }
            jsonArray.push(obj);
        }
        return JSON.stringify(jsonArray, null, '\t');
    }

    // ===== XLSX Parsing =====
    // 接收磁盘路径，通过 IPC 读取为 ArrayBuffer，再用 SheetJS 解析
    async function parseXlsxFile(xlsxPath) {
        var buffer = await window.uefs.readBuffer(xlsxPath);
        var data = new Uint8Array(buffer);
        var workbook = XLSX.read(data, { type: 'array' });
        var firstSheetName = workbook.SheetNames[0];
        var worksheet = workbook.Sheets[firstSheetName];
        return XLSX.utils.sheet_to_json(worksheet, { header: 1, defval: '' });
    }

    function extractFields(aoa) {
        var fields = [];
        var row1 = aoa[0] || [];
        var row4 = aoa[3] || [];
        var row5 = aoa[4] || [];
        var row6 = aoa[5] || [];

        for (var col = 1; col < row1.length; col++) {
            var flag = String(row1[col] || '').trim();
            if (flag !== '1') continue;

            var type = String(row4[col] || '').trim();
            var description = String(row5[col] || '').trim();
            var name = String(row6[col] || '').trim();

            if (!type || !name) continue;

            fields.push({
                colIdx: col,
                type: type,
                description: description || name,
                name: name
            });
        }
        return fields;
    }

    function extractDataRows(aoa) {
        var dataRows = [];
        for (var i = 6; i < aoa.length; i++) {
            var row = aoa[i];
            if (!row) continue;
            var hasData = false;
            for (var j = 0; j < row.length; j++) {
                if (row[j] !== '' && row[j] !== undefined && row[j] !== null) {
                    hasData = true;
                    break;
                }
            }
            if (hasData) {
                dataRows.push(row);
            }
        }
        return dataRows;
    }

    // ===== File I/O (通过 uefs IPC) =====
    async function writeToFile(dirPath, filename, content) {
        var fullPath = await window.uefs.joinPath(dirPath, filename);
        await window.uefs.ensureDir(dirPath);
        await window.uefs.writeText(fullPath, content);
    }

    async function readExistingFile(dirPath, filename) {
        try {
            var fullPath = await window.uefs.joinPath(dirPath, filename);
            if (!(await window.uefs.exists(fullPath))) return null;
            return await window.uefs.readText(fullPath);
        } catch (e) {
            return null;
        }
    }

    // ===== 容错 JSON 解析（允许尾随逗号）=====
    function lenientJsonParse(text) {
        try {
            return JSON.parse(text);
        } catch (e) {
            var cleaned = text.replace(/,\s*([}\]])/g, '$1');
            return JSON.parse(cleaned);
        }
    }

    // ===== 路径显示规范化（反斜杠 -> 正斜杠，便于阅读）=====
    function normalizeDisplayPath(p) {
        return String(p || '').replace(/\\/g, '/');
    }

    // ===== globalConfig.json 向上递归查找 =====
    // 从 xlsx 所在目录用 path.dirname 逐级向上遍历真实磁盘
    async function resolveGlobalConfig(xlsxPath) {
        var xlsxDir = await window.uefs.dirname(xlsxPath);
        var dir = xlsxDir;
        var visited = [];

        while (true) {
            visited.push(dir);
            var cfgPath = await window.uefs.joinPath(dir, GLOBAL_CONFIG_NAME);
            if (await window.uefs.exists(cfgPath)) {
                var text = await window.uefs.readText(cfgPath);
                var cfg;
                try {
                    cfg = lenientJsonParse(text);
                } catch (parseErr) {
                    throw new Error('全局配置解析失败: ' + normalizeDisplayPath(cfgPath) + '\n' + parseErr.message);
                }
                var missing = [];
                if (!cfg.project) missing.push('project');
                if (!cfg.origin) missing.push('origin');
                if (!cfg.lan) missing.push('lan');
                if (missing.length > 0) {
                    throw new Error('全局配置缺少字段: ' + missing.join(', ') + '\n位置: ' + normalizeDisplayPath(cfgPath));
                }
                var rel = await window.uefs.relative(dir, xlsxDir);
                rel = String(rel).replace(/\\/g, '/');  // 规范化 Windows 反斜杠
                return {
                    config: cfg,
                    configPath: cfgPath,
                    configDir: dir,
                    relativePath: rel
                };
            }
            var parent = await window.uefs.dirname(dir);
            if (parent === dir) break;  // 到达磁盘根
            dir = parent;
        }

        throw new Error('无法找到全局配置的路径：' + GLOBAL_CONFIG_NAME +
            '\n已从 xlsx 所在文件夹逐级向上遍历以下路径：\n  ' +
            visited.map(normalizeDisplayPath).join('\n  ') +
            '\n请确认 globalConfig.json 位于以上某个目录中。');
    }

    // ===== JSON 输出目录解析/创建 =====
    // 返回 {dirPath, fullPath}：origin/project/lan/<relativePath>，目录不存在自动创建
    async function resolveJsonOutputDir(cfg, relativePath) {
        var origin = String(cfg.origin).replace(/[\\/]+$/, '');
        var project = String(cfg.project).replace(/^[\\/]+|[\\/]+$/g, '');
        var lan = String(cfg.lan).replace(/^[\\/]+|[\\/]+$/g, '');

        var segs = [];
        if (relativePath) {
            var parts = relativePath.split('/');
            for (var i = 0; i < parts.length; i++) {
                var s = parts[i].trim();
                if (s === '' || s === '.' || s === '..') continue;
                segs.push(s);
            }
        }

        var fullPath = await window.uefs.joinPath(origin, project, lan);
        for (var k = 0; k < segs.length; k++) {
            fullPath = await window.uefs.joinPath(fullPath, segs[k]);
        }

        await window.uefs.ensureDir(fullPath);
        var displayPath = normalizeDisplayPath(fullPath);
        return { dirPath: fullPath, fullPath: displayPath };
    }

    // ===== File Processing =====
    async function processFile(fileEntry) {
        log('开始处理 ' + normalizeDisplayPath(fileEntry.relPath || fileEntry.name) + '...');

        try {
            // 1. 向上递归查找 globalConfig.json（找不到则禁止该文件生成）
            var resolved = await resolveGlobalConfig(fileEntry.path);
            var cfg = resolved.config;
            var relPath = resolved.relativePath || '';
            var jsonTarget = cfg.origin.replace(/[\\/]+$/, '') + '/' +
                cfg.project + '/' + cfg.lan + (relPath ? '/' + relPath : '');
            log('  全局配置: ' + normalizeDisplayPath(resolved.configPath), 'info');
            log('  JSON 输出目录: ' + normalizeDisplayPath(jsonTarget), 'info');

            // 2. Config.h 输出目录必须已选择
            if (!headerDirPath) {
                throw new Error('请先选择 Config.h 路径');
            }

            // 3. 解析 xlsx
            var aoa = await parseXlsxFile(fileEntry.path);
            var fields = extractFields(aoa);
            if (fields.length === 0) {
                throw new Error('未找到标记为"1"的字段，请检查xlsx第1行');
            }
            log('  解析到 ' + fields.length + ' 个字段');

            var dataRows = extractDataRows(aoa);
            log('  解析到 ' + dataRows.length + ' 行数据');

            fileEntry.fieldCount = fields.length;
            fileEntry.dataRowCount = dataRows.length;

            // 4. 读取已有 .h（保留手写区域）
            var names = getNamesFromFilename(fileEntry.name);
            var existingContent = await readExistingFile(headerDirPath, names.headerFile);
            if (existingContent) {
                log('  发现已有 ' + names.headerFile + '，保留手写内容');
            }

            // 5. 生成内容
            var cppContent = generateCppHeader(names, fields, fileEntry.path, existingContent);
            var jsonContent = generateJson(fields, dataRows);

            // 6. 解析/创建 JSON 输出目录 origin/project/lan/<相对路径> 并写入
            var output = await resolveJsonOutputDir(cfg, relPath);
            await writeToFile(output.dirPath, names.jsonFile, jsonContent);
            log('  生成 ' + names.jsonFile + ' -> ' + output.fullPath, 'success');

            // 7. 写入 Config.h
            await writeToFile(headerDirPath, names.headerFile, cppContent);
            log('  生成 ' + names.headerFile + ' -> ' + normalizeDisplayPath(headerDirPath) + '/' + names.headerFile, 'success');

            fileEntry.status = 'done';
            fileEntry.message = '成功';
        } catch (e) {
            fileEntry.status = 'error';
            fileEntry.message = e.message;
            log('  错误: ' + e.message, 'error');
        }
    }

    // ===== UI: Logging =====
    function log(message, level) {
        var consoleEl = document.getElementById('logConsole');
        var now = new Date();
        var pad = function (n) { return String(n).padStart(2, '0'); };
        var timeStr = pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds());

        var entry = document.createElement('div');
        entry.className = 'log-entry' + (level ? ' log-' + level : '');
        entry.innerHTML = '<span class="log-time">[' + timeStr + ']</span>' + escapeHtml(message);
        consoleEl.appendChild(entry);
        consoleEl.scrollTop = consoleEl.scrollHeight;
    }

    function escapeHtml(text) {
        var div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    // ===== UI: File List =====
    function renderFileList() {
        var tbody = document.getElementById('filelistBody');
        var section = document.getElementById('filelistSection');
        tbody.innerHTML = '';

        if (pendingFiles.length === 0) {
            section.style.display = 'none';
            return;
        }
        section.style.display = 'block';

        for (var i = 0; i < pendingFiles.length; i++) {
            var f = pendingFiles[i];
            var tr = document.createElement('tr');

            var statusText = '';
            var statusClass = 'status-pending';
            if (f.status === 'done') { statusText = '✓ ' + f.message; statusClass = 'status-done'; }
            else if (f.status === 'error') { statusText = '✗ ' + f.message; statusClass = 'status-error'; }
            else if (f.status === 'processing') { statusText = '处理中...'; statusClass = 'status-processing'; }
            else { statusText = '待处理'; statusClass = 'status-pending'; }

            var display = normalizeDisplayPath(f.relPath || f.name);
            tr.innerHTML =
                '<td>' + (i + 1) + '</td>' +
                '<td class="col-name" title="' + escapeHtml(display) + '">' + escapeHtml(display) + '</td>' +
                '<td>' + (f.fieldCount !== undefined ? f.fieldCount : '-') + '</td>' +
                '<td>' + (f.dataRowCount !== undefined ? f.dataRowCount : '-') + '</td>' +
                '<td class="' + statusClass + ' status-cell">' + escapeHtml(statusText) + '</td>' +
                '<td><button class="btn-remove" data-idx="' + i + '">删除</button></td>';

            tbody.appendChild(tr);
        }

        var removeBtns = tbody.querySelectorAll('.btn-remove');
        for (var k = 0; k < removeBtns.length; k++) {
            removeBtns[k].addEventListener('click', function (e) {
                var idx = parseInt(e.target.getAttribute('data-idx'), 10);
                pendingFiles.splice(idx, 1);
                renderFileList();
            });
        }
    }

    // ===== 文件/文件夹收集 =====
    function isXlsxName(name) {
        var lower = name.toLowerCase();
        return lower.endsWith('.xlsx') || lower.endsWith('.xls');
    }

    function addPendingEntry(entry) {
        var key = entry.key;
        for (var i = 0; i < pendingFiles.length; i++) {
            if (pendingFiles[i].key === key) return false;
        }
        pendingFiles.push({
            key: key,
            name: entry.name,
            path: entry.path,
            dirPath: entry.dirPath !== undefined ? entry.dirPath : null,
            relPath: entry.relPath || null,
            status: 'pending',
            message: '',
            fieldCount: undefined,
            dataRowCount: undefined
        });
        return true;
    }

    // 拖入/选择一个文件夹：调用主进程 walkDir 一次性扫描整棵树
    async function addDirectoryRoot(folderPath) {
        var folderName = await window.uefs.basename(folderPath);
        log('正在索引文件夹: ' + normalizeDisplayPath(folderPath) + ' ...', 'info');

        var result;
        try {
            result = await window.uefs.walkDir(folderPath);
        } catch (e) {
            log('索引文件夹失败: ' + e.message, 'error');
            return;
        }

        var added = 0;
        for (var i = 0; i < result.xlsxFiles.length; i++) {
            var x = result.xlsxFiles[i];
            var ok = addPendingEntry({
                key: folderPath + '|' + x.relPath,
                name: x.name,
                path: x.path,
                dirPath: x.dirPath,
                relPath: x.relPath
            });
            if (ok) added++;
        }

        log('文件夹 ' + folderName + ' 索引完成：发现 ' + result.xlsxFiles.length + ' 个 xlsx（新增 ' + added +
            ' 个），' + result.configs.length + ' 个 ' + GLOBAL_CONFIG_NAME, 'success');
        if (result.truncated) {
            log('文件数量超过上限，索引被截断，请从更具体的子文件夹开始', 'warning');
        }
        renderFileList();
    }

    // 添加单个 xlsx 文件（直接用磁盘路径，无需句柄）
    async function addStandaloneFile(filePath) {
        var name = await window.uefs.basename(filePath);
        if (!isXlsxName(name)) {
            log('跳过非xlsx文件: ' + name, 'warning');
            return;
        }
        var ok = addPendingEntry({
            key: 'standalone|' + filePath,
            name: name,
            path: filePath,
            dirPath: null,
            relPath: name
        });
        if (ok) {
            log('已添加文件: ' + name, 'info');
        } else {
            log('文件已存在，跳过: ' + name, 'warning');
        }
        renderFileList();
    }

    // ===== UI: Generate All =====
    async function generateAll() {
        if (isProcessing) return;
        if (pendingFiles.length === 0) {
            log('没有待处理的文件', 'warning');
            return;
        }

        isProcessing = true;
        var btnGenerate = document.getElementById('btnGenerate');
        btnGenerate.disabled = true;
        btnGenerate.textContent = '生成中...';

        for (var i = 0; i < pendingFiles.length; i++) {
            pendingFiles[i].status = 'processing';
            pendingFiles[i].message = '';
            renderFileList();
            await processFile(pendingFiles[i]);
            renderFileList();
        }

        var successCount = pendingFiles.filter(function (f) { return f.status === 'done'; }).length;
        var errorCount = pendingFiles.filter(function (f) { return f.status === 'error'; }).length;
        log('全部完成！成功 ' + successCount + ' 个，失败 ' + errorCount + ' 个', 'success');

        isProcessing = false;
        btnGenerate.disabled = false;
        btnGenerate.textContent = '全部生成';
    }

    // ===== UI: Header Directory Selection =====
    var HEADER_DIR_STORAGE_KEY = 'UEConfigGenerator.headerDir.v1';

    function setHeaderDir(value, save) {
        headerDirPath = String(value || '').trim() || null;
        document.getElementById('headerDirDisplay').value = headerDirPath || '';
        if (save !== false) {
            try {
                if (headerDirPath) localStorage.setItem(HEADER_DIR_STORAGE_KEY, headerDirPath);
                else localStorage.removeItem(HEADER_DIR_STORAGE_KEY);
            } catch (e) {
                console.warn('保存 Config.h 路径失败：', e);
            }
        }
    }

    function loadHeaderDir() {
        try {
            var saved = localStorage.getItem(HEADER_DIR_STORAGE_KEY);
            if (saved) setHeaderDir(saved, false);
        } catch (e) {
            console.warn('读取 Config.h 路径失败：', e);
        }
    }

    async function selectHeaderDirectory() {
        try {
            var dirPath = await window.uefs.pickDirectory();
            if (!dirPath) return;  // 用户取消
            setHeaderDir(dirPath);
            log('已选择Config.h输出目录: ' + normalizeDisplayPath(dirPath), 'info');
        } catch (e) {
            log('选择目录失败: ' + e.message, 'error');
        }
    }

    async function pickFiles() {
        try {
            var filePaths = await window.uefs.pickFiles();
            if (!filePaths || filePaths.length === 0) return;
            for (var i = 0; i < filePaths.length; i++) {
                await addStandaloneFile(filePaths[i]);
            }
        } catch (e) {
            log('选择文件失败: ' + e.message, 'error');
        }
    }

    async function pickFolder() {
        try {
            var dirPath = await window.uefs.pickDirectory();
            if (!dirPath) return;
            await addDirectoryRoot(dirPath);
        } catch (e) {
            log('选择文件夹失败: ' + e.message, 'error');
        }
    }

    // ===== UI: Drag and Drop =====
    // Electron 的 drop 事件里 e.dataTransfer.files[i].path 是真实磁盘路径
    function setupDragDrop() {
        var dropzone = document.getElementById('dropzone');
        var btnPickFiles = document.getElementById('btnPickFiles');
        var btnPickFolder = document.getElementById('btnPickFolder');

        btnPickFiles.addEventListener('click', function (e) {
            e.stopPropagation();
            pickFiles();
        });
        btnPickFolder.addEventListener('click', function (e) {
            e.stopPropagation();
            pickFolder();
        });
        dropzone.addEventListener('click', function () {
            pickFiles();
        });

        ['dragenter', 'dragover', 'dragleave', 'drop'].forEach(function (eventName) {
            dropzone.addEventListener(eventName, function (e) {
                e.preventDefault();
                e.stopPropagation();
            });
            document.body.addEventListener(eventName, function (e) {
                e.preventDefault();
                e.stopPropagation();
            });
        });

        dropzone.addEventListener('dragenter', function () { dropzone.classList.add('dragover'); });
        dropzone.addEventListener('dragover', function () { dropzone.classList.add('dragover'); });
        dropzone.addEventListener('dragleave', function (e) {
            if (e.target === dropzone) dropzone.classList.remove('dragover');
        });

        dropzone.addEventListener('drop', async function (e) {
            dropzone.classList.remove('dragover');
            var files = e.dataTransfer.files;
            if (!files || files.length === 0) {
                log('拖入内容为空', 'warning');
                return;
            }

            for (var i = 0; i < files.length; i++) {
                var f = files[i];
                var p = f.path;
                if (!p) {
                    log('跳过无路径项（可能来自网络或剪贴板）: ' + (f.name || '(unknown)'), 'warning');
                    continue;
                }
                // 用 walkDir 试探：返回 xlsx 或 config 就当文件夹处理；否则按文件处理
                var walked;
                try {
                    walked = await window.uefs.walkDir(p);
                } catch (err) {
                    walked = { xlsxFiles: [], configs: [] };
                }
                if (walked.xlsxFiles.length > 0 || walked.configs.length > 0) {
                    await addDirectoryRoot(p);
                } else if (isXlsxName(f.name)) {
                    await addStandaloneFile(p);
                } else {
                    log('跳过非 xlsx 文件: ' + f.name, 'warning');
                }
            }
        });
    }

    // ===== UI: Format Help Toggle =====
    function setupFormatHelp() {
        var btn = document.getElementById('btnFormatHelp');
        var help = document.getElementById('formatHelp');
        btn.addEventListener('click', function () {
            help.style.display = (help.style.display === 'none') ? 'block' : 'none';
        });
    }

    // ===== Initialization =====
    function init() {
        setupDragDrop();
        setupFormatHelp();

        document.getElementById('btnBackHome').addEventListener('click', function () {
            if (window.nav && window.nav.openHome) {
                window.nav.openHome();
            } else {
                log('当前环境不支持返回主界面', 'error');
            }
        });
        document.getElementById('btnSelectHeaderDir').addEventListener('click', selectHeaderDirectory);
        document.getElementById('headerDirDisplay').addEventListener('input', function (e) {
            setHeaderDir(e.target.value);
        });
        loadHeaderDir();
        document.getElementById('btnGenerate').addEventListener('click', generateAll);
        document.getElementById('btnClearList').addEventListener('click', function () {
            pendingFiles = [];
            renderFileList();
            log('已清空文件列表', 'info');
        });
        document.getElementById('btnClearLog').addEventListener('click', function () {
            document.getElementById('logConsole').innerHTML = '';
        });

        if (!hasUefs) {
            document.getElementById('headerDirDisplay').value = '请在 Electron 中运行';
            log('未检测到 window.uefs，请使用 npm start 通过 Electron 启动本工具', 'error');
            return;
        }

        log('配置生成 (Unreal脚本) 已就绪', 'info');
        log('使用方式：1) 选择 Config.h 路径；2) 拖入 xlsx 或包含 xlsx 的文件夹（工具会从 xlsx 所在目录逐级向上遍历磁盘查找 globalConfig.json）；3) 全部生成', 'info');
    }

    // 调试/自动化测试钩子
    window.__uecfg = {
        resolveGlobalConfig: resolveGlobalConfig,
        processFile: processFile,
        addPendingEntry: addPendingEntry,
        addStandaloneFile: addStandaloneFile,
        addDirectoryRoot: addDirectoryRoot,
        writeToFile: writeToFile,
        readExistingFile: readExistingFile,
        lenientJsonParse: lenientJsonParse,
        getNamesFromFilename: getNamesFromFilename,
        setHeaderDirPath: function (p) { headerDirPath = p; },
        getState: function () { return { pendingFiles: pendingFiles, headerDirPath: headerDirPath }; }
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
