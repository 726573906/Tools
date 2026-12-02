/**
 * NetProtoGen 核心逻辑（纯函数，无 IO）
 * 解析 proto 文本并生成 UE C++ 代码字符串。
 * 同时支持 CommonJS（主进程）与 window.NetProtoCore（渲染进程）。
 */
'use strict';

(function (root, factory) {
    var api = factory();
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
    if (root) {
        root.NetProtoCore = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    // ===== 基础类型映射 =====
    // proto 类型 -> { cpp: UE 类型, def: 默认初始化片段 }
    var PRIMITIVE_TYPES = {
        int32: { cpp: 'int32', def: ' = 0' },
        int64: { cpp: 'int64', def: ' = 0' },
        uint32: { cpp: 'uint32', def: ' = 0' },
        uint64: { cpp: 'uint64', def: ' = 0' },
        float: { cpp: 'float', def: ' = 0.0f' },
        double: { cpp: 'double', def: ' = 0.0' },
        bool: { cpp: 'bool', def: ' = false' },
        string: { cpp: 'FString', def: '' }
    };

    // ===== 工具 =====
    function pad(n) { return String(n).padStart(2, '0'); }

    function nowString(date) {
        var d = date || new Date();
        return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
            ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
    }

    function normalizePath(p) {
        return String(p || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').trim();
    }

    function isServiceMessage(message) {
        var name = typeof message === 'string' ? message : (message && message.name);
        return !!name && /_(C|S)$/.test(name);
    }

    // 只有带 icmd 的 _C/_S 消息才能注册到 service 和 NetCMDs
    function isRegisteredMessage(message) {
        return !!message && typeof message.icmd === 'number' && isServiceMessage(message);
    }

    // ===== 剥离注释（保留字符串内的 //，如 URL） =====
    function stripComments(content) {
        var text = String(content || '');
        var out = [];
        var i = 0;
        var inString = false;
        var quote = '';
        while (i < text.length) {
            var ch = text.charAt(i);
            var next = text.charAt(i + 1);

            if (inString) {
                out.push(ch);
                if (ch === '\\' && i + 1 < text.length) {
                    out.push(next);
                    i += 2;
                    continue;
                }
                if (ch === quote) inString = false;
                i++;
                continue;
            }

            if (ch === '"' || ch === "'") {
                inString = true;
                quote = ch;
                out.push(ch);
                i++;
                continue;
            }

            if (ch === '/' && next === '/') {
                i += 2;
                while (i < text.length && text.charAt(i) !== '\n') i++;
                continue;
            }

            if (ch === '/' && next === '*') {
                i += 2;
                while (i < text.length) {
                    if (text.charAt(i) === '*' && text.charAt(i + 1) === '/') {
                        i += 2;
                        break;
                    }
                    if (text.charAt(i) === '\n') out.push('\n');
                    i++;
                }
                continue;
            }

            out.push(ch);
            i++;
        }
        return out.join('');
    }

    // ===== 从 wiki markdown 中提取 protobuf 代码块 =====
    function extractProtoContent(content) {
        var text = String(content || '');
        var re = /```(?:protobuf|proto)\s*\r?\n([\s\S]*?)```/gi;
        var parts = [];
        var m;
        while ((m = re.exec(text)) !== null) {
            parts.push(m[1]);
        }
        return parts.length > 0 ? parts.join('\n\n') : text;
    }

    // ===== 提取 message 块（支持嵌套花括号） =====
    function extractMessageBlocks(content) {
        var blocks = [];
        var re = /message\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/g;
        var m;
        while ((m = re.exec(content)) !== null) {
            var start = m.index + m[0].length;
            var depth = 1;
            var i = start;
            while (i < content.length && depth > 0) {
                var ch = content.charAt(i);
                if (ch === '{') depth++;
                else if (ch === '}') depth--;
                i++;
            }
            if (depth === 0) {
                blocks.push({ name: m[1], body: content.substring(start, i - 1) });
                re.lastIndex = i;
            }
        }
        return blocks;
    }

    // ===== 提取字段行尾注释（须在剥离注释前调用） =====
    // 返回 { "MessageName.FieldName": "注释内容" }
    function extractFieldComments(content) {
        var map = {};
        var blocks = extractMessageBlocks(String(content || ''));
        for (var i = 0; i < blocks.length; i++) {
            var block = blocks[i];
            var lines = block.body.split(/\r?\n/);
            for (var j = 0; j < lines.length; j++) {
                var line = lines[j];
                if (line.trim().indexOf('//') === 0) continue; // 整行注释不算
                var commentIdx = line.indexOf('//');
                if (commentIdx === -1) continue;
                var before = line.substring(0, commentIdx);
                if (!/;\s*$/.test(before)) continue; // // 前须为字段声明结束
                var comment = line.substring(commentIdx + 2).trim();
                var fm = before.match(/(?:optional|required|repeated)?\s*[A-Za-z_][\w.]*\s+([A-Za-z_]\w*)\s*=\s*\d+\s*;/);
                if (fm && comment) map[block.name + '.' + fm[1]] = comment;
            }
        }
        return map;
    }

    // ===== 解析 proto =====
    // 返回 { cpath, service, messages: [{name, icmd, fields:[{rule,type,name,index}]}] }
    function parseProto(content) {
        var original = String(content || '');
        var fieldComments = extractFieldComments(original);
        var full = stripComments(original);
        var proto = extractProtoContent(full);

        // cpath / service 可能写在 protobuf 代码块外，因此从全文提取
        var cpathMatch = full.match(/option\s*\(cpath\)\s*=\s*"([^"]+)"\s*;/i);
        var serviceMatch = full.match(/option\s*\(service\)\s*=\s*"([^"]+)"\s*;/i);

        if (!cpathMatch) throw new Error('未找到 option (cpath) = "..." 定义');
        if (!serviceMatch) throw new Error('未找到 option (service) = "..." 定义');

        var blocks = extractMessageBlocks(proto);
        if (blocks.length === 0) blocks = extractMessageBlocks(full);
        if (blocks.length === 0) throw new Error('未找到任何 message {} 定义');

        var messages = [];
        for (var i = 0; i < blocks.length; i++) {
            var block = blocks[i];
            var icmdMatch = block.body.match(/option\s*\(icmd\)\s*=\s*(-?\d+)\s*;/i);
            var icmd = icmdMatch ? parseInt(icmdMatch[1], 10) : null;

            var fields = [];
            var seenIndexes = {};
            var fieldRe = /(?:(optional|required|repeated)\s+)?([A-Za-z_][\w.]*)\s+([A-Za-z_][\w]*)\s*=\s*(\d+)\s*;/g;
            var fm;
            while ((fm = fieldRe.exec(block.body)) !== null) {
                var index = parseInt(fm[4], 10);
                if (seenIndexes[index]) {
                    throw new Error('message ' + block.name + ' 中数值索引 ' + index + ' 重复（字段 ' +
                        seenIndexes[index] + ' 与 ' + fm[3] + '）');
                }
                seenIndexes[index] = fm[3];
                fields.push({
                    rule: (fm[1] || 'optional').toLowerCase(),
                    type: fm[2],
                    name: fm[3],
                    index: index,
                    description: fieldComments[block.name + '.' + fm[3]] || ''
                });
            }

            messages.push({ name: block.name, icmd: icmd, fields: fields });
        }

        return {
            cpath: normalizePath(cpathMatch[1]),
            service: serviceMatch[1].trim(),
            messages: messages
        };
    }

    // ===== 手写区域保留 =====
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
        while (contentEnd > beginLineEnd && content.charAt(contentEnd - 1) !== '\n') {
            contentEnd--;
        }
        return content.substring(beginLineEnd + 1, contentEnd).replace(/\s+$/, '');
    }

    function preservedOrDefault(existing, areaName, defaultText) {
        if (!existing) return defaultText;
        var area = extractPreservedArea(existing, areaName);
        return area !== null ? area : defaultText;
    }

    function wrapArea(areaName, body) {
        return '/*-*begin $' + areaName + '*-*/\n' + body + '\n/*-*end $' + areaName + '*-*/';
    }

    // ===== 类型解析 =====
    // 返回 { cpp, def, include|null, isCustom }
    function resolveType(field, includeMap) {
        var baseType = field.type;
        var primitive = PRIMITIVE_TYPES[baseType];
        var cpp;
        var def;

        if (primitive) {
            cpp = primitive.cpp;
            def = primitive.def;
        } else {
            cpp = 'F' + baseType.split('.').pop();
            def = '';
        }

        if (field.rule === 'repeated') {
            var repeatedInclude = primitive ? null : ((includeMap || {})[baseType.split('.').pop()] || null);
            return { cpp: 'TArray<' + cpp + '>', def: '', include: repeatedInclude, isCustom: !primitive };
        }

        if (primitive) {
            return { cpp: cpp, def: def, include: null, isCustom: false };
        }

        var include = (includeMap || {})[baseType.split('.').pop()] || null;
        return { cpp: cpp, def: '', include: include, isCustom: true };
    }

    // ===== 生成 message 头文件 =====
    function generateMessageHeader(namespace, message, options) {
        var opts = options || {};
        var existing = opts.existing || null;
        var includeMap = opts.includeMap || {};
        var name = message.name;

        var headerArea = preservedOrDefault(existing, 'header', '//这里填写头文件的手写内容');
        var area1 = preservedOrDefault(existing, 'area1', '//这里填写类上方的手写内容');
        var area2 = preservedOrDefault(existing, 'area2', '\t//这里填写类里面的手写内容');

        var out = [];
        out.push('#pragma once');
        out.push('');
        out.push('#include "CoreMinimal.h"');
        out.push('#include "MeowNet/Protobuf/PBUtils.h"');

        // 自定义结构体头文件（去重）
        var includes = [];
        var incSeen = {};
        for (var i = 0; i < message.fields.length; i++) {
            var r = resolveType(message.fields[i], includeMap);
            if (r.include && !incSeen[r.include]) {
                incSeen[r.include] = 1;
                includes.push(r.include);
            }
        }
        for (var j = 0; j < includes.length; j++) {
            out.push('#include "' + includes[j] + '"');
        }

        out.push('');
        out.push(wrapArea('header', headerArea));
        out.push('#include "' + name + '.generated.h"');
        out.push('');
        out.push(wrapArea('area1', area1));
        out.push('');
        out.push('');
        out.push('/**');
        out.push(' * 生成时间 ' + (opts.time || nowString()) + ' ');
        out.push(' **/');
        out.push('USTRUCT(BlueprintType)');
        out.push('struct ' + (namespace ? namespace + ' ' : '') + 'F' + name);
        out.push('{');
        out.push('\tGENERATED_BODY()');
        out.push('');
        out.push('\tF' + name + '()');
        out.push('\t{');
        out.push('');
        out.push('\t\tREG_PB_FIELD({');
        for (var k = 0; k < message.fields.length; k++) {
            var f = message.fields[k];
            var comma = k < message.fields.length - 1 ? ',' : '';
            out.push('\t\t\t{"' + f.name + '", ' + f.index + '}' + comma);
        }
        out.push('\t\t})');
        out.push('\t}');
        out.push('');
        out.push(wrapArea('area2', area2));
        out.push('');

        for (var n = 0; n < message.fields.length; n++) {
            var field = message.fields[n];
            var resolved = resolveType(field, includeMap);
            // optional 结构体变量：上方生成 Has_XXX 位标记
            if (field.rule === 'optional' && resolved.isCustom && !/^TArray</.test(resolved.cpp)) {
                out.push('\tUPROPERTY(BlueprintReadOnly, Transient)');
                out.push('\tuint8 Has_' + field.name + ':1 = false;');
            }
            out.push('\t/**');
            out.push('\t * ' + (field.description || '') + ' ');
            out.push('\t */');
            out.push('\tUPROPERTY(BlueprintReadWrite)');
            out.push('\t' + resolved.cpp + ' ' + field.name + resolved.def + ';');
            if (n < message.fields.length - 1) out.push('');
        }
        out.push('};');
        out.push('');
        return out.join('\n');
    }

    // ===== 生成 Service 头文件 =====
    function generateServiceHeader(namespace, service, messages, options) {
        var opts = options || {};
        var existing = opts.existing || null;
        var className = 'U' + service;

        var headerArea = preservedOrDefault(existing, 'header', '//这里填写头文件的手写内容');
        var area1 = preservedOrDefault(existing, 'area1', '//这里填写类上方的手写内容');
        var area2 = preservedOrDefault(existing, 'area2', '\t//这里填写类里面的手写内容');

        var out = [];
        out.push('#pragma once');
        out.push('');
        out.push('#include "CoreMinimal.h"');
        out.push('#include "BaseNetProxy.h"');
        out.push('#include "' + (opts.netCmdsInclude || '../NetCMDs.h') + '"');

        var serviceMessages = messages.filter(isRegisteredMessage);
        var incSeen = {};
        for (var i = 0; i < serviceMessages.length; i++) {
            var n = serviceMessages[i].name;
            if (!incSeen[n]) {
                incSeen[n] = 1;
                out.push('#include "msgs/' + n + '.h"');
            }
        }

        out.push('');
        out.push(wrapArea('header', headerArea));
        out.push('#include "' + service + '.generated.h"');
        out.push('');
        out.push(wrapArea('area1', area1));
        out.push('');

        // 所有 _S 消息的委托声明
        for (var s = 0; s < serviceMessages.length; s++) {
            var sm = serviceMessages[s];
            if (/_S$/.test(sm.name)) {
                out.push('DECLARE_DYNAMIC_MULTICAST_DELEGATE_OneParam(F' + sm.name + '_Handler, const F' + sm.name + '&, Data);');
            }
        }
        out.push('UCLASS()');
        out.push('class ' + (namespace ? namespace + ' ' : '') + className + ' : public UBaseNetProxy');
        out.push('{');
        out.push('\tGENERATED_BODY()');
        out.push('');
        out.push('public:');
        out.push('\tvirtual void RegReceiveHandlers() const override;');
        out.push('');
        out.push(wrapArea('area2', area2));
        out.push('');

        // UFUNCTION 放一起
        for (var c = 0; c < serviceMessages.length; c++) {
            var cm = serviceMessages[c];
            if (/_C$/.test(cm.name)) {
                out.push('\tUFUNCTION(BlueprintCallable)');
                out.push('\tvoid ' + cm.name + '(F' + cm.name + ' _' + cm.name +
                    ', ENetChannel Channel = ENetChannel::Default) const;');
            }
        }
        // UPROPERTY 放一起
        for (var p = 0; p < serviceMessages.length; p++) {
            var pm = serviceMessages[p];
            if (/_S$/.test(pm.name)) {
                out.push('\tUPROPERTY(BlueprintAssignable)');
                out.push('\tF' + pm.name + '_Handler ' + pm.name + '_Handler;');
            }
        }
        out.push('};');
        out.push('');
        return out.join('\n');
    }

    // ===== 生成 Service cpp =====
    function generateServiceCpp(namespace, service, messages, options) {
        var opts = options || {};
        var existing = opts.existing || null;
        var className = 'U' + service;
        var area1 = preservedOrDefault(existing, 'area1', '//这里填写 cpp 的手写内容');

        var serviceMessages = messages.filter(isRegisteredMessage);
        var out = [];
        out.push('#include "' + service + '.h"');
        out.push('');
        out.push(wrapArea('area1', area1));
        out.push('');
        out.push('void ' + className + '::RegReceiveHandlers() const');
        out.push('{');

        var sMsgs = serviceMessages.filter(function (m) { return /_S$/.test(m.name); });
        var cMsgs = serviceMessages.filter(function (m) { return /_C$/.test(m.name); });

        for (var i = 0; i < sMsgs.length; i++) {
            out.push('\tNetReg(' + sMsgs[i].name + ', NetCMDs::' + sMsgs[i].name + ');');
        }
        if (sMsgs.length && cMsgs.length) out.push('');
        for (var j = 0; j < cMsgs.length; j++) {
            out.push('\tRegSend(NetCMDs::' + cMsgs[j].name + ', F' + cMsgs[j].name +
                '::StaticStruct(), ENetChannel::Default);');
        }
        out.push('}');

        for (var k = 0; k < cMsgs.length; k++) {
            out.push('NetSend(' + className + ', ' + cMsgs[k].name + ', NetCMDs::' + cMsgs[k].name + ')');
        }
        out.push('');
        return out.join('\n');
    }

    // ===== 更新 NetCMDs.h =====
    // commands: [{name, icmd}]
    function updateNetCmds(namespace, commands, existing, options) {
        var opts = options || {};
        var re = /inline\s+static\s+constexpr\s+NetCMD\s+([A-Za-z_]\w*)\s*=\s*(-?\d+)\s*;/g;
        var map = {};
        var order = [];
        var m;
        var content = existing || '';
        while ((m = re.exec(content)) !== null) {
            map[m[1]] = parseInt(m[2], 10);
            order.push(m[1]);
        }
        var existingCount = order.length;

        var added = 0;
        for (var i = 0; i < commands.length; i++) {
            var cmd = commands[i];
            if (!Object.prototype.hasOwnProperty.call(map, cmd.name)) {
                order.push(cmd.name);
                added++;
            }
            map[cmd.name] = cmd.icmd;
        }

        var out = [];
        out.push('#pragma once');
        out.push('#include "NetCore.h"');
        out.push('');
        out.push('/**');
        out.push(' * 网络指令号表：指令在协议里就是一个 4 字节整型，没有名称形态。');
        out.push(' * 客户端发往服务端的指令以 _C 结尾，服务端下发的消息以 _S 结尾。');
        out.push(' * 本文件由 PBTools 生成，请勿手工修改。');
        out.push(' * 本次生成：既有 ' + existingCount + ' 条，本页新增 ' + added +
            ' 条，共 ' + order.length + ' 条。');
        out.push(' */');
        out.push('class ' + (namespace ? namespace + ' ' : '') + 'NetCMDs');
        out.push('{');
        out.push('public:');
        for (var j = 0; j < order.length; j++) {
            out.push('\tinline static constexpr NetCMD ' + order[j] + ' = ' + map[order[j]] + ';');
        }
        out.push('};');
        out.push('');
        return out.join('\n');
    }

    return {
        PRIMITIVE_TYPES: PRIMITIVE_TYPES,
        pad: pad,
        nowString: nowString,
        normalizePath: normalizePath,
        isServiceMessage: isServiceMessage,
        isRegisteredMessage: isRegisteredMessage,
        stripComments: stripComments,
        extractFieldComments: extractFieldComments,
        extractProtoContent: extractProtoContent,
        extractMessageBlocks: extractMessageBlocks,
        parseProto: parseProto,
        extractPreservedArea: extractPreservedArea,
        resolveType: resolveType,
        generateMessageHeader: generateMessageHeader,
        generateServiceHeader: generateServiceHeader,
        generateServiceCpp: generateServiceCpp,
        updateNetCmds: updateNetCmds
    };
});
