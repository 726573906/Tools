# 改造为 Electron 桌面应用

## Context（为什么做这件事）

当前 H5 版本依赖浏览器 File System Access API，存在三个根本性限制：

1. **浏览器不暴露磁盘路径**——拖入 xlsx 只能拿到文件对象，拿不到 `D:\CatWorld\Tables\Item.xlsx` 这种绝对路径。
2. **没有 `getParent()` API**（Chrome 142 仍未实现）——无法从 xlsx 所在目录向上访问父目录。
3. **每个授权目录是独立沙箱**——无法"递归遍历整个磁盘"找 globalConfig.json。

用户的核心诉求是：拖入 xlsx → 拿到真实磁盘路径 → 向上递归遍历磁盘找 globalConfig.json。这在浏览器里物理上不可能。Electron 同时拥有 Node.js `fs` 模块和浏览器 UI，能直接拿到 dropped file 的真实路径（Electron 扩展了 `file.path`），通过 `path.dirname` 向上递归即可。

顺带把上次新加的 "origin/project/lan/<globalConfig 到 xlsx 的相对路径>" 输出路径规则一起用 Node `path.relative` 实现——比浏览器版本简单得多。

## 目标架构

主进程（Node.js）负责所有 fs/path 操作，渲染进程（HTML/JS）保留现有 UI 与解析逻辑，通过 contextBridge 暴露的安全 API 调用主进程。

```
┌─────────────────────────────────────┐
│ Renderer (index.html + app.js)      │  ← UI、SheetJS 解析、C++/JSON 生成
│   window.uefs.* (来自 preload.js)   │
└─────────────┬───────────────────────┘
              │ ipcRenderer.invoke
┌─────────────▼───────────────────────┐
│ Preload (preload.js)                │  ← contextBridge 暴露白名单 API
└─────────────┬───────────────────────┘
              │ ipcMain.handle
┌─────────────▼───────────────────────┐
│ Main (main.js)                      │  ← Node fs/path/fs-extra
│   BrowserWindow + dialog + IPC      │
└─────────────────────────────────────┘
```

## 数据模型简化

旧模型（浏览器沙箱）：`pendingFiles[].handle / root.handle / indexedRoots / configCache / idb`

新模型（磁盘路径）：
```js
let headerDirPath = null;          // string，Config.h 输出目录
let pendingFiles = [];              // {key, name, path, dirPath, status, ...}
let isProcessing = false;
// indexedRoots / configCache / idbGet / idbSet 全部删除
```

## 文件清单

### 新建文件

**`main.js`**（Electron 主进程 + IPC 处理器）
- `app.whenReady()` → 创建 `BrowserWindow`，加载 `index.html`
- webPreferences: `contextIsolation: true`, `nodeIntegration: false`, `preload: 'preload.js'`
- 注册 IPC handlers（channel 名一致）：
  - `path:basename` / `path:dirname` / `path:join` / `path:relative` — 直接调 Node `path`
  - `fs:exists` — `fs.promises.access(p).then(()=>true).catch(()=>false)`
  - `fs:readText` — `fs.promises.readFile(p, 'utf8')`
  - `fs:readBuffer` — `fs.promises.readFile(p)`（返回 ArrayBuffer 给 SheetJS）
  - `fs:writeText` — `fs.promises.writeFile(p, content, 'utf8')`
  - `fs:ensureDir` — `fs.promises.mkdir(p, {recursive:true})`（吞掉 EEXIST）
  - `fs:walkDir` — 递归扫描，返回 `{xlsxFiles:[{name, path, dirPath, relPath}], configs:[{path, dirPath}]}`，复用现有 PRUNE_DIRS 名单与 MAX_ENTRIES 上限
  - `dialog:pickDirectory` — `dialog.showOpenDialog({properties:['openDirectory']})`
  - `dialog:pickFiles` — `dialog.showOpenDialog({properties:['openFile','multiSelections'], filters:[{name:'Excel', extensions:['xlsx','xls']}]})`

**`preload.js`**（contextBridge 白名单）
- `contextBridge.exposeInMainWorld('uefs', {...})`，把上面的 IPC channel 包成异步方法
- 不暴露 `require` / `process` / `fs`

### 修改文件

**`package.json`**
- `main` 改为 `"main.js"`
- `scripts.start` = `"electron ."`
- `devDependencies`: `electron`、`fs-extra`（如需）
- 保留 `dependencies.xlsx`

**`app.js`**（核心重写——保留类型系统、名称提取、区域保留、C++ 生成、JSON 生成，替换所有 I/O 层）

替换点（行号参考原文件，最终以实际为准）：

| 原代码位置 | 替换前 | 替换后 |
|---|---|---|
| `parseXlsxFile` (L236-256) | `FileReader.readAsArrayBuffer(file)` + `XLSX.read` | `uefs.readBuffer(path)` → `XLSX.read(new Uint8Array(buf), {type:'array'})` |
| `writeToFile` (L305-310) | `dirHandle.getFileHandle().createWritable()` | `uefs.ensureDir(dirPath); uefs.writeText(path.join(dirPath, filename), content)` |
| `readExistingFile` (L312-320) | `dirHandle.getFileHandle().getFile().text()` | `uefs.readText(path.join(dirPath, filename))`（catch 返回 null） |
| `idbGet/idbSet/idbRequest` (L322-363) | 浏览器 IndexedDB 缓存 origin 句柄 | 整体删除——Electron 直接写真实路径无需授权 |
| `indexRoot` (L367-411) | `dirHandle.values()` 异步迭代 + `handle.resolve` | `uefs.walkDir(rootPath)` 一次性返回树结构 |
| `parentDirPaths` (L414-426) | 字符串 `/` 切分生成链 | 不再需要——直接用 `path.dirname` 循环向上 |
| `relativePathFromConfig` (L430-439) | 字符串前缀切分 | 改用 `uefs.relative(configDir, xlsxDir)` 然后 `replace(/\\\\/g,'/')` 规范化 |
| `resolveGlobalConfig` (L455-538) | 在 indexedRoot 内向上找 configs.get(dp) | 直接 `path.dirname` 循环向上，`uefs.exists(cfgPath)` 检查，`uefs.readText` 读 |
| `resolveJsonOutputDir` (L540-599) | `queryPermission` / `requestPermission` / `showDirectoryPicker` / 逐级 `getDirectoryHandle` | `uefs.joinPath(origin, project, lan, relPath)` → `uefs.ensureDir(fullPath)` |
| `processFile` (L601-664) | 用 `fileEntry.file` / handle 读 | `uefs.readBuffer(fileEntry.path)`；其余生成逻辑不变 |
| `addDirectoryRoot` (L723-754) | `indexRoot(handle)` 后逐个 `addPendingEntry` | `uefs.walkDir(folderPath)` 返回结果后批量加入 |
| `addStandaloneFile` (L757-775) | `handle` / `file` 对象 | `path`：通过 `uefs.basename` 取 name；不再警告"无目录句柄" |
| `selectHeaderDirectory` (L842-850) | `window.showDirectoryPicker` | `uefs.pickDirectory()` 返回路径字符串 |
| `pickFiles` (L852-867) | `window.showOpenFilePicker` | `uefs.pickFiles()` 返回路径数组 |
| `pickFolder` (L869-876) | `window.showDirectoryPicker` | `uefs.pickDirectory()` |
| `setupDragDrop` drop handler (L929-960) | `item.getAsFileSystemHandle()` | `e.dataTransfer.files[i].path`（Electron 直接给真实路径），文件夹判断用 `uefs.walkDir` |
| 状态声明 (L13-27) | `headerDirHandle` / `indexedRoots` / `rootSeq` / `hasFsApi` / `PRUNE_DIRS` / `MAX_ENTRIES` | 简化：`headerDirPath` + `pendingFiles`；`PRUNE_DIRS`/`MAX_ENTRIES` 移到主进程 `main.js` 内 |
| `window.__uecfg` 调试钩子 (L1004-1018) | 暴露内部函数 | 保留，新增 `resolveGlobalConfig` 已签名变更 |

**`index.html`**
- 删除 `<script src="https://cdn.sheetjs.com/...">` CDN 引用——改为本地 `<script src="node_modules/xlsx/dist/xlsx.full.min.js">`（或主进程通过 IPC 暴露 SheetJS，二选一；优先本地 script，最简单）
- 删除 `<script src="app.js?v=3">` 的 `?v=3` 缓存戳——Electron 本地加载不需要
- 配置区文字改为："JSON 路径无需配置：工具会从 xlsx 所在文件夹**向上递归遍历真实磁盘**查找 globalConfig.json"
- 格式说明里把"浏览器授权"相关文字删除，改为"工具直接读取磁盘"

**`style.css`** — 不动

## 新的 globalConfig.json 向上查找（核心逻辑）

```js
async function resolveGlobalConfig(xlsxPath) {
    var xlsxDir = await uefs.dirname(xlsxPath);
    var dir = xlsxDir;
    var visited = [];
    while (true) {
        visited.push(dir);
        var cfgPath = await uefs.joinPath(dir, GLOBAL_CONFIG_NAME);
        if (await uefs.exists(cfgPath)) {
            var text = await uefs.readText(cfgPath);
            var cfg = lenientJsonParse(text);
            var missing = [];
            if (!cfg.project) missing.push('project');
            if (!cfg.origin) missing.push('origin');
            if (!cfg.lan) missing.push('lan');
            if (missing.length) throw new Error('全局配置缺少字段: ' + missing.join(', ') + '\n位置: ' + cfgPath);
            var rel = await uefs.relative(dir, xlsxDir);
            rel = rel.replace(/\\/g, '/');  // 规范化 Windows 反斜杠
            return { config: cfg, configPath: cfgPath, configDir: dir, relativePath: rel };
        }
        var parent = await uefs.dirname(dir);
        if (parent === dir) break;  // 到达磁盘根
        dir = parent;
    }
    throw new Error('无法找到全局配置的路径：' + GLOBAL_CONFIG_NAME +
        '\n已从 xlsx 所在文件夹逐级向上遍历以下路径：\n  ' + visited.join('\n  ') +
        '\n请确认 globalConfig.json 位于以上某个目录中。');
}
```

## 输出路径规则（与上次实现保持一致）

- `origin`（如 `//192.168.9.26`）+ `/` + `project` + `/` + `lan` + `/` + `relativePath`（globalConfig 到 xlsx 的相对路径）
- Windows 网络路径 `\\192.168.9.26\CatWorld\cn\Tables\Items` 通过 `path.join` + `fs.mkdir({recursive:true})` 直接创建
- 不再需要 IndexedDB 缓存 origin 句柄——磁盘路径任意写入

## 验证步骤

1. **安装依赖**：`npm install`（会拉 electron）
2. **启动**：`npm start`（或 `npx electron .`），应弹出窗口加载 index.html
3. **选择 Config.h 输出目录**：点"选择目录"，dialog 弹出，选一个空文件夹
4. **拖入包含 globalConfig.json 的项目文件夹**：
   - 应自动扫描出所有 xlsx 加入列表
   - 日志显示"已索引 X 个 xlsx，Y 个 globalConfig.json"
5. **点"全部生成"**：
   - 每个文件日志显示：全局配置路径、JSON 输出目录、生成成功
   - 输出目录结构：`origin/project/lan/<相对路径>/XXX.json`
   - Config.h 写入选定目录，手写区域内容保留
6. **拖入单个 xlsx**（不在任何已索引文件夹内）：
   - 应能向上递归找 globalConfig.json（这是 H5 版做不到的，Electron 版必须能）
   - 找到则生成成功；找不到则报错并列出已遍历路径
7. **手动测试用例**：
   - 把 globalConfig.json 放在 `D:\TestProject\globalConfig.json`
   - 把 Item.xlsx 放在 `D:\TestProject\Sub\Deep\Item.xlsx`
   - 拖入 Item.xlsx，应找到 globalConfig，Item.json 输出到 `D:\TestProject\cn\Sub\Deep\Item.json`（假设 cfg.origin=项目根的 disk 形式 / project=TestProject / lan=cn）

## 注意事项

- Electron 安全：必须 `contextIsolation: true` + `nodeIntegration: false` + preload 白名单，不允许渲染进程直接 require
- `webPreferences` 还需 `sandbox: false`（contextIsolation 与 sandbox 是两回事；保持 sandbox 默认 true 即可，contextBridge 仍可用）
- SheetJS 在渲染进程加载：把 `node_modules/xlsx/dist/xlsx.full.min.js` 复制到项目根或用 `<script src="../node_modules/xlsx/dist/xlsx.full.min.js">`——Electron 文件协议可读
- Windows 网络路径：Node `fs` 直接支持 `\\server\share\path`，无需特殊处理
- 路径分隔符：日志显示时统一用正斜杠替换反斜杠，便于阅读

## 风险

- **首次启动慢**：electron 包约 90MB，`npm install` 较慢
- **路径权限**：Electron 默认无沙箱，磁盘任意位置可读写，注意 UX 上明确提示写入位置
- **SheetJS 加载方式**：本地 script 标签最稳；如不行退回 require 在主进程解析后传 ArrayBuffer 给渲染进程

## 不做的事

- 不打包 .exe（用户未要求，npm start 即可）
- 不重写 CSS
- 不改 test/ 下的 Node 测试脚本（除非路径引用有破坏）
- 不删除旧 H5 的 FS API 注释，只在 main.js 里启用 Electron 路径
