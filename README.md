# Unreal脚本

基于 Electron 的 UE 开发辅助桌面工具，包含三个功能：

- **配置生成**：XLSX 表格 → UE C++ `Config.h` + JSON
- **通讯协议生成**：从 GitLab Wiki 拉取 proto，生成 UE C++ 网络协议文件
- **功能模块生成**：根据 Service.h / Cfgs 配置，生成 Subsystem + DataAsset 代码

## 环境要求

- **Node.js 22 或更高版本**（Electron 44 依赖的 `@electron/get` 是 ESM 模块，Node 17 等旧版本无法加载）
- **npm**（随 Node.js 一起安装）
- **Git**（通讯协议生成模块需要用它拉取 Wiki 仓库）

## 安装依赖

项目根目录已提供 `.npmrc`，配置了国内镜像（npm 源、Electron 二进制源、electron-builder 工具源），正常情况下直接执行：

```bash
npm install
```

安装完成后，Electron 二进制会被下载到 `node_modules/electron/dist/`。

### 验证安装

```bash
node -p "require('electron')"
```

若输出 `node_modules/electron/dist/electron.exe` 的路径，说明安装成功。

### 常见问题：Electron 二进制下载失败

如果安装后启动报 `Electron failed to install correctly`，说明 `node_modules/electron/dist/` 未生成。手动重新下载：

```bash
node node_modules/electron/install.js
```

如果仍失败（多为网络问题），确认使用 Node 22+ 后重试。

### 项目自带 Node 22

仓库中不包含但本地可存在 `.tools/node22/`（便携版 Node 22），用于系统 Node 版本过低时启动工具。`启动通讯协议生成.bat` 会自动检测并优先使用它，无需手动配置。

## 启动

双击 `启动通讯协议生成.bat`，或在项目根目录执行：

```bash
npm start
```

启动后进入主界面，顶部从左到右三个导航按钮：

- **配置生成**
- **通讯协议生成**
- **功能模块生成**

进入任意功能后，点击左上角「返回」回到主界面。

## 打包

```bash
npx electron-forge import
npm run make
```

## 配置生成

主功能文件为 `index.html` / `app.js` / `style.css`。

使用步骤：

1. 填写或选择 Config.h 路径（路径会自动保存到本地）
2. 拖入 `.xlsx` 文件或包含 xlsx 的文件夹
3. 点击「全部生成」

工具会从 xlsx 所在目录逐级向上查找 `globalConfig.json`，按其 `origin/project/lan` 与相对路径生成 JSON；Config.h 写入所选目录（已有文件的手写区域保留）。

## 通讯协议生成模块

模块代码位于 `NetProtoGen/`，配置集中在 `NetProtoGen/config.js`（git 仓库地址等，不在界面显示）。

使用步骤：

1. 选择客户端项目路径（自动保存到本地）
2. 填写命名空间（如 `XXX_API`）
3. 填写 Wiki 地址，例如：
   ```
   http://gitlab.tpulse.cn/catworld/cat/-/wikis/%E5%BF%83%E6%84%BF%E5%8D%95
   ```
4. 点击「拉取并生成」

生成结果：

- `<项目路径>/<cpath>/msgs/XXX.h` — 每个 message 一个结构体
- `<项目路径>/<cpath>/<service>.h/.cpp` — 网络代理类
- `<项目路径>/NetCMDs.h` — 指令号表（已存在则增量更新）

已有文件中的 `/*-*begin $area*-*/ ... /*-*end $area*-*/` 手写区域会被保留。

## 功能模块生成模块

模块代码位于 `ModuleTemplate/`。

使用步骤：

1. 填写功能名称（如 `NPCWishItem`）
2. 填写命名空间（如 `XXX_API`，留空则从功能路径推断模块名）
3. 填写功能路径，即直接指向功能目录（如 `E:/wallan2023/cat/catworld2/Source/CatWorld/Modules/NPCWishItem`）
4. 点击「生成模块代码」

工具会：

- 创建 `Cfgs/`、`Datas/`、`msgs/` 目录（已存在则跳过）
- 读取 `<功能名称>Service.h` 中的 `UFUNCTION(BlueprintCallable)` 方法，生成 `Req` 方法
- 读取 `UPROPERTY(BlueprintAssignable)` 事件，生成 `Initialize`/`Deinitialize` 绑定、回调与委托
- 读取 `Cfgs/*.h` 中继承 `FTableRowBase` 且以 `Config` 结尾的文件，生成 `UDataTable*` 配置变量
- 生成 `<功能名称>Subsystem.h/.cpp` 与 `Datas/<功能名称>DataAsset.h/.cpp`

已有文件中的 `/*-*begin $area*-*/ ... /*-*end $area*-*/` 手写区域会被保留。

## 不纳入版本管理的内容

- `node_modules/` — npm 依赖
- `.tools/` — 便携版 Node 22
- `NetProtoGen/workspace/` — 拉取的 Wiki 仓库缓存
