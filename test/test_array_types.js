var XLSX = require('xlsx');
var fs = require('fs');
var path = require('path');

var data = [
    ['', '1', '1', '1', '1', '1'],
    [], [],
    ['', 'int32', 'FString', 'ArrayString', 'ArrayDouble', 'FVector'],
    ['', '物品ID', '物品名称', '标签列表', '数值列表', '位置'],
    ['', 'ItemID', 'ItemName', 'Tags', 'Values', 'Position'],
    ['', 1, '武器', '攻击|暴击|穿透', '10.5|20.3|15.0', '1,2,3'],
    ['', 2, '防具', '防御|耐久', '5.0|8.0', '4,5,6'],
    ['', 3, '消耗品', '', '', '7,8,9'],
];

var ws = XLSX.utils.aoa_to_sheet(data);
var wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, ws, 'Item');

var outDir = path.join(__dirname, '..', 'sample');
if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
XLSX.writeFile(wb, path.join(outDir, 'ItemArray.xlsx'));

var wb2 = XLSX.readFile(path.join(outDir, 'ItemArray.xlsx'));
var aoa = XLSX.utils.sheet_to_json(wb2.Sheets[wb2.SheetNames[0]], { header: 1, defval: '' });

var fields = [];
var row1 = aoa[0] || [], row4 = aoa[3] || [], row5 = aoa[4] || [], row6 = aoa[5] || [];
for (var col = 1; col < row1.length; col++) {
    var flag = String(row1[col]||'').trim();
    if (flag !== '1') continue;
    fields.push({ colIdx: col, type: String(row4[col]||'').trim(), description: String(row5[col]||'').trim(), name: String(row6[col]||'').trim() });
}

var CUSTOM_TYPE_MAP = { 'ArrayString': 'TArray<FString>', 'ArrayDouble': 'TArray<double>' };
var BASIC_TYPE_DEFAULTS = {
    'int8':'0','int16':'0','int32':'0','int64':'0','uint8':'0','uint16':'0','uint32':'0','uint64':'0',
    'float':'0.0f','double':'0.0','bool':'false',
    'FString':'TEXT("")','FName':'NAME_None','FText':'FText::GetEmpty()'
};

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
    if (type === 'ArrayString') {
        var parts = String(value).split('|'), arr = [];
        for (var k = 0; k < parts.length; k++) { var p = parts[k].trim(); if (p !== '') arr.push(p); }
        return arr.length > 0 ? arr : null;
    }
    if (type === 'ArrayDouble') {
        var dparts = String(value).split('|'), darr = [];
        for (var d = 0; d < dparts.length; d++) {
            var dp = dparts[d].trim();
            if (dp !== '') { var dv = parseFloat(dp); if (!isNaN(dv)) darr.push(dv); }
        }
        return darr.length > 0 ? darr : null;
    }
    return String(value);
}

// C++ header
var fieldsCode = '';
for (var i = 0; i < fields.length; i++) {
    var f = fields[i];
    var cppType = CUSTOM_TYPE_MAP[f.type] || f.type;
    var dv = BASIC_TYPE_DEFAULTS[f.type];
    var decl = dv !== undefined ? cppType + ' ' + f.name + ' = ' + dv + ';' : cppType + ' ' + f.name + ';';
    fieldsCode += '\n\t/**\n\t * ' + f.description + '  \n\t */\n\tUPROPERTY(EditDefaultsOnly, BlueprintReadWrite)\n\t' + decl + '\n';
}

console.log('=== C++ Header (fields) ===');
console.log(fieldsCode);

// JSON
var dataRows = [];
for (var i = 6; i < aoa.length; i++) {
    var row = aoa[i];
    if (!row) continue;
    var hasData = false;
    for (var j = 0; j < row.length; j++) { if (row[j] !== '' && row[j] !== undefined) { hasData = true; break; } }
    if (hasData) dataRows.push(row);
}

var jsonArray = [];
for (var i = 0; i < dataRows.length; i++) {
    var row = dataRows[i];
    var obj = {};
    for (var j = 0; j < fields.length; j++) {
        var f = fields[j];
        var val = convertJsonValue(row[f.colIdx], f.type);
        if (val !== null) obj[f.name] = val;
    }
    jsonArray.push(obj);
}
console.log('\n=== JSON ===');
console.log(JSON.stringify(jsonArray, null, '\t'));

console.log('\n=== Verification ===');
// Row 3 (消耗品) has empty Tags and Values - should be skipped
var row3 = jsonArray[2];
console.log('Row 3 keys: ' + Object.keys(row3).join(', '));
console.log('Tags present: ' + ('Tags' in row3));
console.log('Values present: ' + ('Values' in row3));
console.log(row3.Tags === undefined && row3.Values === undefined ? 'PASS: null arrays skipped' : 'FAIL');
