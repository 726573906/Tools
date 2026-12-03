@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo ============================================
echo   打包 UnrealTool 壳子（仅 UnrealTool 文件夹内容）
echo ============================================
echo.

set "ROOT_DIR=%~dp0"
set "SHELL_DIR=%~dp0UnrealTool"
set "LOCAL_NODE=%~dp0.tools\node22"
set "NODE_PATH=%ROOT_DIR%node_modules"
set "FORGE_CLI=%ROOT_DIR%node_modules\.bin\electron-forge.cmd"
set "ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/"

if not exist "%SHELL_DIR%" (
    echo 未找到 UnrealTool 文件夹：%SHELL_DIR%
    pause
    exit /b 1
)

rem 优先使用项目自带的 Node 22
if exist "%LOCAL_NODE%\node.exe" (
    set "PATH=%LOCAL_NODE%;%PATH%"
    echo 使用内置 Node:
    call node -v
) else (
    echo 未找到内置 Node 22，使用系统 Node:
    call node -v
)
echo.

rem 检查外层依赖
if not exist "%ROOT_DIR%node_modules" (
    echo 未找到外层 node_modules，请先在项目根目录执行 npm install。
    pause
    exit /b 1
)
if not exist "%ROOT_DIR%node_modules\electron\dist\electron.exe" (
    echo 外层 Electron 二进制缺失，正在下载...
    set "ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/"
    call node "%ROOT_DIR%node_modules\electron\install.js"
    if errorlevel 1 (
        echo Electron 下载失败。
        pause
        exit /b 1
    )
)

rem 直接调用外层 electron-forge CLI，不在 UnrealTool 下创建 node_modules
if not exist "%FORGE_CLI%" (
    echo 未找到外层 electron-forge CLI：%FORGE_CLI%
    echo 请先在项目根目录执行 npm install。
    pause
    exit /b 1
)
echo 使用外层依赖：%ROOT_DIR%node_modules
echo.

cd /d "%SHELL_DIR%"

echo 开始打包 UnrealTool，请稍候...
echo.
call "%FORGE_CLI%" make
set "MAKE_EXIT=%errorlevel%"

cd /d "%ROOT_DIR%"

if not "%MAKE_EXIT%"=="0" (
    echo.
    echo 打包失败，请查看上方错误信息。
) else (
    echo.
    echo ============================================
    echo   UnrealTool 打包成功
    echo ============================================
    echo 免安装版: UnrealTool\release\UnrealTool-win32-x64\UnrealTool.exe
    echo 安装程序: UnrealTool\release\make\squirrel.windows\x64\
    echo 配置文件: UnrealTool\release\UnrealTool-win32-x64\resources\config.json
    echo 提示: 打包后修改 resources\config.json 的 remoteUrl 即可更换远程 Web 应用地址。
)
echo.
pause
