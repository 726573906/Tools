@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo ============================================
echo   UE 通讯协议生成工具
echo ============================================
echo.

rem 优先使用项目自带的 Node 22（系统 Node 17 不兼容 Electron 44）
set "LOCAL_NODE=%~dp0.tools\node22"
if exist "%LOCAL_NODE%\node.exe" (
    set "PATH=%LOCAL_NODE%;%PATH%"
    echo 使用内置 Node: 
    call node -v
) else (
    echo 未找到内置 Node 22，使用系统 Node:
    call node -v
)
echo.

if not exist "node_modules" (
    echo 首次运行，正在安装依赖，请稍候...
    call npm install
    if errorlevel 1 (
        echo.
        echo 依赖安装失败，请检查网络或 Node.js 环境。
        pause
        exit /b 1
    )
    echo.
)

if not exist "node_modules\electron\dist\electron.exe" (
    echo 正在下载 Electron 运行环境，请稍候...
    set "ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/"
    call node node_modules\electron\install.js
    if errorlevel 1 (
        echo.
        echo Electron 下载失败，请检查网络。
        pause
        exit /b 1
    )
    echo.
)

echo 正在启动 Electron 应用...
echo 启动后请在主界面点击「通讯协议生成」按钮。
echo.
call npm start

if errorlevel 1 (
    echo.
    echo 启动失败，请查看上方错误信息。
)

echo.
pause
