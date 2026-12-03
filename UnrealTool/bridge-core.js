/**
 * ModuleTemplate 核心逻辑（纯函数，无 IO）
 * 解析 UE Service.h / Cfgs 配置头文件，生成 Subsystem 与 DataAsset 代码。
 * 同时支持 CommonJS（主进程）与 window.ModuleTemplateCore（渲染进程）。
 */
'use strict';

(function (root, factory) {
    var api = factory();
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
    if (root) {
        root.ModuleTemplateCore = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    // ===== 工具 =====
    function pad(n) { return String(n).padStart(2, '0'); }

    function nowString(date) {
        var d = date || new Date();
        return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
            ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
    }

    function normalizePath(p) {
        return String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').trim();
    }

    // 从源码路径推断 UE 模块名：Source/<ModuleName>/...
    function inferModuleName(featurePath) {
        var parts = normalizePath(featurePath).split('/').filter(Boolean);
        for (var i = 0; i < parts.length - 1; i++) {
            if (parts[i].toLowerCase() === 'source') return parts[i + 1];
        }
        return parts.length > 0 ? parts[parts.length - 1] : '';
    }

    // ===== 剥离注释 =====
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

    // ===== 解析 Service.h =====
    // 返回 {
    //   methods: [{ name, firstParamType, firstParamName }],
    //   events:  [{ handlerType, varName, paramType, eventCore }],
    //   found: true
    // }
    function parseServiceHeader(content, featureName) {
        var clean = stripComments(content);
        var methods = [];
        var events = [];

        // UFUNCTION(BlueprintCallable) 方法
        var funcRe = /UFUNCTION\s*\([^)]*BlueprintCallable[^)]*\)([\s\S]*?);/g;
        var fm;
        while ((fm = funcRe.exec(clean)) !== null) {
            var decl = fm[1];
            var sig = decl.match(/([A-Za-z_][\w:<>,\s*&]*?)\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*const\s*$/);
            if (!sig) sig = decl.match(/([A-Za-z_][\w:<>,\s*&]*?)\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/);
            if (!sig) continue;
            var params = sig[3].split(',').map(function (p) { return p.trim(); }).filter(Boolean);
            var first = params.length > 0 ? params[0] : '';
            var firstMatch = first.match(/([A-Za-z_][\w:<>]*)\s+([A-Za-z_]\w*)/);
            methods.push({
                name: sig[2],
                firstParamType: firstMatch ? firstMatch[1] : '',
                firstParamName: firstMatch ? firstMatch[2] : ''
            });
        }

        // 委托声明 -> 参数类型映射
        var delegateParamTypes = {};
        var delegateRe = /DECLARE_DYNAMIC_MULTICAST_DELEGATE_OneParam\s*\(\s*(?:F)?([\w]+)\s*,\s*([^,]+?)\s*,\s*\w+\s*\)/g;
        var dm;
        while ((dm = delegateRe.exec(clean)) !== null) {
            var t = dm[2].trim();
            // const FXXX& -> FXXX
            var plain = t.replace(/^const\s+/, '').replace(/[&*]$/, '').trim();
            delegateParamTypes[dm[1]] = plain;
        }

        // UPROPERTY(BlueprintAssignable) 事件
        var propRe = /UPROPERTY\s*\([^)]*BlueprintAssignable[^)]*\)([\s\S]*?);/g;
        var pm;
        while ((pm = propRe.exec(clean)) !== null) {
            var field = pm[1].match(/(F[A-Za-z_]\w*)\s+([A-Za-z_]\w*)\s*$/);
            if (!field) continue;
            var handlerType = field[1];
            var typeName = handlerType.replace(/^F/, '');
            var varName = field[2];
            var paramType = delegateParamTypes[typeName] || delegateParamTypes[handlerType] || '';

            // 提取核心名：去掉功能名前缀和 _S_Handler 后缀
            var core = varName;
            var suffix = '_S_Handler';
            if (core.endsWith(suffix)) core = core.substring(0, core.length - suffix.length);
            if (featureName && core.indexOf(featureName) === 0) core = core.substring(featureName.length);

            events.push({
                handlerType: handlerType,
                varName: varName,
                paramType: paramType,
                eventCore: core
            });
        }

        return { methods: methods, events: events, found: true };
    }

    // ===== 解析 Cfgs 配置头文件 =====
    // files: [{ name: 'ItemConfig.h', content: '...' }]
    // 返回 { configs: [{ varName, configName }], skipped: [{ name, reason }] }
    function parseConfigFiles(files, logger) {
        var configs = [];
        var skipped = [];
        for (var i = 0; i < files.length; i++) {
            var file = files[i];
            var name = file.name || '';
            if (!/\.h$/i.test(name)) continue;
            var base = name.replace(/\.h$/i, '');
            if (!/Config$/.test(base)) {
                skipped.push({ name: name, reason: '文件名不以 Config 结尾' });
                if (logger) logger('跳过 ' + name + '：文件名不以 Config 结尾');
                continue;
            }
            var clean = stripComments(file.content || '');
            if (!/FTableRowBase/.test(clean) || !/struct\s+F?\w*\s*:\s*(?:public\s+)?FTableRowBase/.test(clean)) {
                skipped.push({ name: name, reason: '未继承 FTableRowBase' });
                if (logger) logger('跳过 ' + name + '：未继承 FTableRowBase');
                continue;
            }
            configs.push({
                varName: base.replace(/Config$/, ''),
                configName: base
            });
        }
        return { configs: configs, skipped: skipped };
    }

    // ===== 生成 Subsystem.h =====
    function generateSubsystemHeader(featureName, moduleName, service, existing, options) {
        var opts = options || {};
        var className = 'U' + featureName + 'Subsystem';
        var serviceClass = 'U' + featureName + 'Service';
        var apiMacro = opts.apiMacro || (moduleName ? moduleName + '_API' : '');

        var headerArea = preservedOrDefault(existing, 'header', '//这里填写头文件的手写内容');
        var delegatesArea = preservedOrDefault(existing, 'delegates', '//这里填写类外委托的手写内容');
        var area1 = preservedOrDefault(existing, 'area1', '\t//这里填写 public 区域的手写内容');
        var area2 = preservedOrDefault(existing, 'area2', '\t//这里填写 private 区域的手写内容');

        var out = [];
        out.push('#pragma once');
        out.push('');
        out.push('#include "CoreMinimal.h"');
        out.push('#include "Subsystems/GameInstanceSubsystem.h"');
        out.push('#include "' + featureName + 'Service.h"');
        out.push('');
        out.push(wrapArea('header', headerArea));
        out.push('#include "' + featureName + 'Subsystem.generated.h"');
        out.push('');
        out.push(wrapArea('delegates', delegatesArea));
        out.push('');

        var events = service && service.found ? service.events : [];
        for (var d = 0; d < events.length; d++) {
            var ev = events[d];
            var delegateType = 'FOn' + featureName + ev.eventCore + 'Success';
            out.push('DECLARE_DYNAMIC_MULTICAST_DELEGATE(' + delegateType + ');');
        }
        if (events.length > 0) out.push('');

        out.push('UCLASS()');
        out.push('class ' + (apiMacro ? apiMacro + ' ' : '') + className + ' : public UGameInstanceSubsystem');
        out.push('{');
        out.push('\tGENERATED_BODY()');
        out.push('');
        out.push('public:');
        out.push('\tvirtual void Initialize(FSubsystemCollectionBase& Collection) override;');
        out.push('\tvirtual void Deinitialize() override;');
        out.push('');
        out.push(wrapArea('area1', area1));
        out.push('');

        var methods = service && service.found ? service.methods : [];
        for (var m = 0; m < methods.length; m++) {
            var method = methods[m];
            var paramType = method.firstParamType;
            out.push('\tvoid Req' + method.name + '(' + (paramType ? paramType + ' Msg' : '') + ');');
        }
        if (methods.length > 0) out.push('');

        for (var e = 0; e < events.length; e++) {
            var eev = events[e];
            out.push('\tUPROPERTY(BlueprintAssignable)');
            out.push('\tFOn' + featureName + eev.eventCore + 'Success On' + featureName + eev.eventCore + 'Success;');
        }
        if (events.length > 0) out.push('');

        out.push('private:');
        out.push(wrapArea('area2', area2));
        out.push('');

        for (var c = 0; c < events.length; c++) {
            var cev = events[c];
            var cbName = 'On' + featureName + cev.eventCore + 'Success_S';
            var cbParam = cev.paramType || ('F' + featureName + cev.eventCore + '_S');
            out.push('\tUFUNCTION()');
            out.push('\tvoid ' + cbName + '(' + cbParam + ' Msg);');
        }
        out.push('};');
        out.push('');
        return out.join('\n');
    }

    // ===== 生成 Subsystem.cpp =====
    function generateSubsystemCpp(featureName, service, existing) {
        var className = 'U' + featureName + 'Subsystem';
        var serviceClass = 'U' + featureName + 'Service';
        var area1 = preservedOrDefault(existing, 'area1', '//这里填写 cpp 的手写内容');
        var events = service && service.found ? service.events : [];
        var methods = service && service.found ? service.methods : [];

        var out = [];
        out.push('#include "' + featureName + 'Subsystem.h"');
        out.push('');
        out.push(wrapArea('area1', area1));
        out.push('');

        out.push('void ' + className + '::Initialize(FSubsystemCollectionBase& Collection)');
        out.push('{');
        out.push('\tSuper::Initialize(Collection);');
        if (events.length > 0) {
            out.push('\tconst auto Service = Collection.InitializeDependency<' + serviceClass + '>();');
            out.push('\t//通讯监听');
            for (var i = 0; i < events.length; i++) {
                var ev = events[i];
                var cbName = 'On' + featureName + ev.eventCore + 'Success_S';
                out.push('\tService->' + ev.varName + '.AddDynamic(this, &' + className + '::' + cbName + ');');
            }
        }
        out.push('}');
        out.push('');

        out.push('void ' + className + '::Deinitialize()');
        out.push('{');
        out.push('\tSuper::Deinitialize();');
        if (events.length > 0) {
            out.push('\tif (const auto Service = GetGameInstance()->GetSubsystem<' + serviceClass + '>())');
            out.push('\t{');
            for (var j = 0; j < events.length; j++) {
                var dev = events[j];
                var dcbName = 'On' + featureName + dev.eventCore + 'Success_S';
                out.push('\t\tService->' + dev.varName + '.RemoveDynamic(this, &' + className + '::' + dcbName + ');');
            }
            out.push('\t}');
        }
        out.push('}');
        out.push('');

        for (var m = 0; m < methods.length; m++) {
            var method = methods[m];
            var paramType = method.firstParamType;
            out.push('void ' + className + '::Req' + method.name + '(' + (paramType ? paramType + ' Msg' : '') + ')');
            out.push('{');
            out.push('\tif (const auto Service = GetGameInstance()->GetSubsystem<' + serviceClass + '>())');
            out.push('\t{');
            out.push('\t\tService->' + method.name + '(Msg);');
            out.push('\t}');
            out.push('}');
            out.push('');
        }

        for (var c = 0; c < events.length; c++) {
            var cev = events[c];
            var cbEvent = 'On' + featureName + cev.eventCore + 'Success';
            var cbParam = cev.paramType || ('F' + featureName + cev.eventCore + '_S');
            out.push('void ' + className + '::On' + featureName + cev.eventCore + 'Success_S(' + cbParam + ' Msg)');
            out.push('{');
            out.push('\t' + cbEvent + '.Broadcast();');
            out.push('}');
            out.push('');
        }
        return out.join('\n');
    }

    // ===== 生成 DataAsset.h =====
    function generateDataAssetHeader(featureName, moduleName, configs, existing, options) {
        var opts = options || {};
        var className = 'U' + featureName + 'DataAsset';
        var apiMacro = opts.apiMacro || (moduleName ? moduleName + '_API' : '');
        var area1 = preservedOrDefault(existing, 'area1', '\t//这里填写 public 区域的手写内容');

        var out = [];
        out.push('#pragma once');
        out.push('');
        out.push('#include "CoreMinimal.h"');
        out.push('#include "Engine/DataAsset.h"');
        out.push('#include "' + featureName + 'DataAsset.generated.h"');
        out.push('');
        out.push('UCLASS()');
        out.push('class ' + (apiMacro ? apiMacro + ' ' : '') + className + ' : public UDataAsset');
        out.push('{');
        out.push('\tGENERATED_BODY()');
        out.push('');
        out.push('public:');
        out.push(wrapArea('area1', area1));
        out.push('');

        for (var i = 0; i < configs.length; i++) {
            var cfg = configs[i];
            out.push('\tUPROPERTY(EditDefaultsOnly, meta=(RequiredAssetDataTags = "RowStructure=/Script/' +
                moduleName + '.' + cfg.configName + '"))');
            out.push('\tUDataTable* ' + cfg.varName + ';');
        }
        out.push('};');
        out.push('');
        return out.join('\n');
    }

    // ===== 生成 DataAsset.cpp =====
    function generateDataAssetCpp(featureName, existing) {
        var area1 = preservedOrDefault(existing, 'area1', '//这里填写 cpp 的手写内容');
        var out = [];
        out.push('#include "' + featureName + 'DataAsset.h"');
        out.push('');
        out.push(wrapArea('area1', area1));
        out.push('');
        return out.join('\n');
    }

    return {
        nowString: nowString,
        normalizePath: normalizePath,
        inferModuleName: inferModuleName,
        stripComments: stripComments,
        extractPreservedArea: extractPreservedArea,
        parseServiceHeader: parseServiceHeader,
        parseConfigFiles: parseConfigFiles,
        generateSubsystemHeader: generateSubsystemHeader,
        generateSubsystemCpp: generateSubsystemCpp,
        generateDataAssetHeader: generateDataAssetHeader,
        generateDataAssetCpp: generateDataAssetCpp
    };
});
