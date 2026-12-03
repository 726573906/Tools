/**
 * ModuleTemplate 主进程模块
 * 负责：目录创建、文件读取与写入、调用 core 生成、注册 IPC。
 */
'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const core = require('./core');

function log(sender, message) {
    if (sender && typeof sender.send === 'function') {
        sender.send('moduletemplate:log', String(message));
    }
}

function exists(p) {
    return fsp.access(p).then(function () { return true; }, function () { return false; });
}

async function readIfExists(p) {
    try {
        return await fsp.readFile(p, 'utf8');
    } catch (e) {
        if (e && e.code === 'ENOENT') return null;
        throw e;
    }
}

async function readHeaderFiles(dir, logger) {
    if (!(await exists(dir))) return [];
    var entries;
    try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (e) {
        return [];
    }
    var files = [];
    for (var i = 0; i < entries.length; i++) {
        var entry = entries[i];
        if (!entry.isFile() || !/\.h$/i.test(entry.name)) continue;
        try {
            var content = await fsp.readFile(path.join(dir, entry.name), 'utf8');
            files.push({ name: entry.name, content: content });
        } catch (e) {
            logger('读取失败 ' + entry.name + '：' + e.message);
        }
    }
    return files;
}

async function generate(options, sender) {
    var featureName = String(options.featureName || '').trim();
    var namespace = String(options.namespace || '').trim();
    var featurePath = String(options.featurePath || '').trim();

    if (!featureName) throw new Error('请填写功能名称');
    if (!featurePath) throw new Error('请填写功能路径');
    if (!(await exists(featurePath))) throw new Error('功能路径不存在：' + featurePath);

    var logger = function (msg) { log(sender, msg); };
    var moduleName = core.inferModuleName(featurePath);
    var apiMacro = namespace || (moduleName ? moduleName + '_API' : '');
    logger('开始生成：功能名称=' + featureName + '，模块名=' + moduleName +
        '，命名空间=' + (apiMacro || '(无)'));
    var genOptions = { apiMacro: apiMacro };

    var featureDir = featurePath;
    var cfgsDir = path.join(featureDir, 'Cfgs');
    var datasDir = path.join(featureDir, 'Datas');
    var msgsDir = path.join(featureDir, 'msgs');

    // 创建目录（存在则跳过）
    var dirs = [featureDir, cfgsDir, datasDir, msgsDir];
    for (var d = 0; d < dirs.length; d++) {
        if (!(await exists(dirs[d]))) {
            await fsp.mkdir(dirs[d], { recursive: true });
            logger('创建目录 ' + dirs[d]);
        }
    }

    // 读取 Service.h
    var servicePath = path.join(featureDir, featureName + 'Service.h');
    var serviceContent = await readIfExists(servicePath);
    var service;
    if (serviceContent === null) {
        logger('未找到 ' + featureName + 'Service.h，已跳过 Req 方法、事件绑定、回调和委托生成。');
        service = { found: false, methods: [], events: [] };
    } else {
        service = core.parseServiceHeader(serviceContent, featureName);
        logger('Service 解析：' + service.methods.length + ' 个 BlueprintCallable 方法，' +
            service.events.length + ' 个 BlueprintAssignable 事件');
        if (service.methods.length === 0) {
            logger(featureName + 'Service.h 中没有 BlueprintCallable 方法，未生成 Req 方法。');
        }
        if (service.events.length === 0) {
            logger(featureName + 'Service.h 中没有 BlueprintAssignable 事件，未生成绑定、回调和委托。');
        }
    }

    // 读取 Cfgs 配置头文件
    var cfgFiles = await readHeaderFiles(cfgsDir, logger);
    var parsedCfgs = core.parseConfigFiles(cfgFiles, logger);
    var configs = parsedCfgs.configs;
    if (configs.length === 0) {
        logger('未找到 Cfgs 文件夹或其中没有继承 FTableRowBase 的 Config 头文件，' +
            featureName + 'DataAsset 未添加任何配置变量。');
    } else {
        logger('配置解析：' + configs.length + ' 个有效配置（' +
            configs.map(function (c) { return c.varName; }).join('、') + '）');
    }

    // 生成文件
    var written = [];
    var time = core.nowString();

    var subH = path.join(featureDir, featureName + 'Subsystem.h');
    var subCpp = path.join(featureDir, featureName + 'Subsystem.cpp');
    var dataH = path.join(datasDir, featureName + 'DataAsset.h');
    var dataCpp = path.join(datasDir, featureName + 'DataAsset.cpp');

    await fsp.writeFile(subH, core.generateSubsystemHeader(featureName, moduleName, service,
        await readIfExists(subH), { time: time, apiMacro: apiMacro }), 'utf8');
    written.push(subH);
    logger('生成 ' + path.relative(featurePath, subH));

    await fsp.writeFile(subCpp, core.generateSubsystemCpp(featureName, service,
        await readIfExists(subCpp)), 'utf8');
    written.push(subCpp);
    logger('生成 ' + path.relative(featurePath, subCpp));

    await fsp.writeFile(dataH, core.generateDataAssetHeader(featureName, moduleName, configs,
        await readIfExists(dataH), genOptions), 'utf8');
    written.push(dataH);
    logger('生成 ' + path.relative(featurePath, dataH));

    await fsp.writeFile(dataCpp, core.generateDataAssetCpp(featureName,
        await readIfExists(dataCpp)), 'utf8');
    written.push(dataCpp);
    logger('生成 ' + path.relative(featurePath, dataCpp));

    logger('完成，共写出 ' + written.length + ' 个文件');

    return {
        success: true,
        featureName: featureName,
        moduleName: moduleName,
        serviceFound: service.found,
        methodCount: service.methods.length,
        eventCount: service.events.length,
        configCount: configs.length,
        files: written.map(function (f) { return path.relative(featurePath, f).replace(/\\/g, '/'); })
    };
}

function register(ipcMain) {
    ipcMain.handle('moduletemplate:generate', async function (event, options) {
        try {
            return await generate(options, event.sender);
        } catch (e) {
            var message = (e && e.message) || String(e);
            log(event.sender, '错误：' + message);
            return { success: false, error: message };
        }
    });
}

module.exports = {
    register: register,
    generate: generate
};
