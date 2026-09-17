/**
 * Test script - creates a sample xlsx and verifies the generation logic
 * Run: node test/generate_test_xlsx.js
 */
var XLSX = require('xlsx');
var fs = require('fs');
var path = require('path');

// ===== Create sample xlsx =====
// Structure:
// Row 1: flags (B=1, C=1, D=1)
// Row 2: empty
// Row 3: empty
// Row 4: types (B=int32, C=FString, D=bool, E=FVector)
// Row 5: descriptions
// Row 6: field names
// Row 7+: data rows

var data = [
    // Row 1 - flags (col A is empty, B-D have "1")
    ['', '1', '1', '1', '1'],
    // Row 2 - empty
    [],
    // Row 3 - empty
    [],
    // Row 4 - types
    ['', 'int32', 'FString', 'bool', 'FVector'],
    // Row 5 - descriptions
    ['', '物品ID', '物品名称', '是否装备', '初始位置'],
    // Row 6 - field names
    ['', 'ItemID', 'ItemName', 'IsEquippable', 'InitialPosition'],
    // Row 7 - data row 1
    ['', 1001, '铁剑', 'true', '100,200,0'],
    // Row 8 - data row 2
    ['', 1002, '铜盾', 'false', '300,400,0'],
    // Row 9 - data row 3
    ['', 1003, '金盔', 'true', '500,600,100'],
];

var ws = XLSX.utils.aoa_to_sheet(data);
var wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, ws, 'Item');

var outDir = path.join(__dirname, '..', 'sample');
if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

var xlsxPath = path.join(outDir, 'Item.xlsx');
XLSX.writeFile(wb, xlsxPath);
console.log('Created sample xlsx: ' + xlsxPath);

// ===== Verify parsing =====
var wb2 = XLSX.readFile(xlsxPath);
var ws2 = wb2.Sheets[wb2.SheetNames[0]];
var aoa = XLSX.utils.sheet_to_json(ws2, { header: 1, defval: '' });

console.log('\n=== Parsed AOA (first 7 rows) ===');
for (var i = 0; i < Math.min(7, aoa.length); i++) {
    console.log('Row ' + (i+1) + ': ' + JSON.stringify(aoa[i]));
}

// ===== Extract fields (same logic as app.js) =====
var fields = [];
var row1 = aoa[0] || [];
var row4 = aoa[3] || [];
var row5 = aoa[4] || [];
var row6 = aoa[5] || [];

for (var col = 1; col < row1.length; col++) {
    var flag = String(row1[col] || '').trim();
    if (flag !== '1') continue;
    var type = String(row4[col] || '').trim();
    var desc = String(row5[col] || '').trim();
    var name = String(row6[col] || '').trim();
    if (!type || !name) continue;
    fields.push({ colIdx: col, type: type, description: desc || name, name: name });
}

console.log('\n=== Extracted Fields ===');
fields.forEach(function(f) {
    console.log('  Col ' + f.colIdx + ': ' + f.type + ' ' + f.name + ' // ' + f.description);
});

// ===== Extract data rows =====
var dataRows = [];
for (var i = 6; i < aoa.length; i++) {
    var row = aoa[i];
    if (!row) continue;
    var hasData = false;
    for (var j = 0; j < row.length; j++) {
        if (row[j] !== '' && row[j] !== undefined && row[j] !== null) { hasData = true; break; }
    }
    if (hasData) dataRows.push(row);
}

console.log('\n=== Data Rows (' + dataRows.length + ') ===');
dataRows.forEach(function(r, idx) {
    console.log('  Row ' + (idx+1) + ': ' + JSON.stringify(r));
});

// ===== Type system (same as app.js) =====
var BASIC_TYPE_DEFAULTS = {
    'int8': '0', 'int16': '0', 'int32': '0', 'int64': '0',
    'uint8': '0', 'uint16': '0', 'uint32': '0', 'uint64': '0',
    'float': '0.0f', 'double': '0.0',
    'bool': 'false',
    'FString': 'TEXT("")', 'FName': 'NAME_None', 'FText': 'FText::GetEmpty()'
};

function getDefaultValue(type) { return BASIC_TYPE_DEFAULTS[type] || null; }

function convertJsonValue(value, type) {
    if (value === undefined || value === null || value === '') {
        if (['int8','int16','int32','int64','uint8','uint16','uint32','uint64'].indexOf(type) !== -1) return 0;
        if (type === 'float' || type === 'double') return 0;
        if (type === 'bool') return false;
        if (['FString','FName','FText'].indexOf(type) !== -1) return '';
        return null;
    }
    if (['int8','int16','int32','int64','uint8','uint16','uint32','uint64'].indexOf(type) !== -1) {
        var n = parseInt(value, 10); return isNaN(n) ? 0 : n;
    }
    if (type === 'float' || type === 'double') {
        var f = parseFloat(value); return isNaN(f) ? 0 : f;
    }
    if (type === 'bool') {
        if (typeof value === 'boolean') return value;
        var s = String(value).toLowerCase().trim();
        return s === 'true' || s === '1' || s === 'yes';
    }
    return String(value);
}

// ===== Generate C++ header =====
var tableName = 'Item';
var configName = 'ItemConfig';
var now = new Date();
var pad = function(n) { return String(n).padStart(2, '0'); };
var timeStr = now.getFullYear() + '-' + pad(now.getMonth()+1) + '-' + pad(now.getDate()) +
    ' ' + pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds());

var area1Content = '//这里填写类上方的手写内容';
var area2Content = '\t//这里填写类里面的手写内容';

var fieldsCode = '';
for (var i = 0; i < fields.length; i++) {
    var field = fields[i];
    var dv = getDefaultValue(field.type);
    var decl = dv !== null ? field.type + ' ' + field.name + ' = ' + dv + ';' : field.type + ' ' + field.name + ';';
    fieldsCode += '\n\t/**\n\t * ' + field.description + '  \n\t */\n';
    fieldsCode += '\tUPROPERTY(EditDefaultsOnly, BlueprintReadWrite)\n';
    fieldsCode += '\t' + decl + '\n';
}

var cppContent = '#pragma once\n' +
    '/*-*begin $area1*-*/\n' +
    area1Content + '\n' +
    '/*-*end $area1*-*/\n' +
    '\n' +
    '#include "CoreMinimal.h"\n' +
    '#include "Engine/DataTable.h"\n' +
    '#include "' + configName + '.generated.h"\n' +
    '\n\n\n' +
    '/**\n' +
    ' * 给出生成的' + tableName + '.xlsx文件的路径 ' + tableName + '.xlsx\n' +
    ' * 创建时间：' + timeStr + '\n' +
    ' */\n' +
    'USTRUCT(BlueprintType)\n' +
    'struct F' + configName + ' : public FTableRowBase\n' +
    '{\n' +
    '\tGENERATED_BODY()\n' +
    '\n' +
    '\t/*-*begin $area2*-*/\n' +
    area2Content + '\n' +
    '\t/*-*end $area2*-*/\n' +
    fieldsCode +
    '};\n';

// Write header file
var headerPath = path.join(outDir, 'ItemConfig.h');
fs.writeFileSync(headerPath, cppContent, 'utf-8');
console.log('\n=== Generated C++ Header ===');
console.log(cppContent);

// ===== Generate JSON =====
var jsonArray = [];
for (var i = 0; i < dataRows.length; i++) {
    var row = dataRows[i];
    var obj = {};
    for (var j = 0; j < fields.length; j++) {
        var f = fields[j];
        obj[f.name] = convertJsonValue(row[f.colIdx], f.type);
    }
    jsonArray.push(obj);
}
var jsonContent = JSON.stringify(jsonArray, null, '\t');

var jsonPath = path.join(outDir, 'Item.json');
fs.writeFileSync(jsonPath, jsonContent, 'utf-8');
console.log('\n=== Generated JSON ===');
console.log(jsonContent);

// ===== Test area preservation =====
console.log('\n=== Test Area Preservation ===');

// Simulate user edits
var editedContent = cppContent.replace(
    '//这里填写类上方的手写内容',
    '// My custom include\n#include "MyCustomHeader.h"'
).replace(
    '\t//这里填写类里面的手写内容',
    '\t// My custom member\n\tint32 CustomField = 0;'
);

console.log('Edited content (relevant sections):');
var lines = editedContent.split('\n');
for (var i = 0; i < lines.length; i++) {
    if (lines[i].indexOf('My') !== -1 || lines[i].indexOf('Custom') !== -1) {
        console.log('  Line ' + (i+1) + ': ' + lines[i]);
    }
}

// Extract preserved areas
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
    while (contentEnd > beginLineEnd && content[contentEnd - 1] !== '\n') contentEnd--;
    var areaContent = content.substring(beginLineEnd + 1, contentEnd);
    areaContent = areaContent.replace(/\s+$/, '');
    return areaContent;
}

var preserved1 = extractPreservedArea(editedContent, 'area1');
var preserved2 = extractPreservedArea(editedContent, 'area2');
console.log('\nPreserved area1: [' + preserved1 + ']');
console.log('Preserved area2: [' + preserved2 + ']');

if (preserved1 === '// My custom include\n#include "MyCustomHeader.h"' &&
    preserved2 === '\t// My custom member\n\tint32 CustomField = 0;') {
    console.log('\n*** Area preservation test PASSED ***');
} else {
    console.log('\n*** Area preservation test FAILED ***');
    console.log('Expected area1: // My custom include\\n#include "MyCustomHeader.h"');
    console.log('Got area1:      ' + JSON.stringify(preserved1));
    console.log('Expected area2: \\t// My custom member\\n\\tint32 CustomField = 0;');
    console.log('Got area2:      ' + JSON.stringify(preserved2));
}

console.log('\n=== All tests complete ===');
console.log('Sample files written to: ' + outDir);
