@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo ============================================
echo   打包 Unreal脚本 应用程序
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
    echo 未找到 node_modules，正在安装依赖...
    call npm install
    if errorlevel 1 (
        echo.
        echo 依赖安装失败，请先安装依赖再打包。
        pause
        exit /b 1
    )
)

if not exist "node_modules\electron\dist\electron.exe" (
    echo 正在下载 Electron 运行环境...
    set "ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/"
    call node node_modules\electron\install.js
    if errorlevel 1 (
        echo.
        echo Electron 下载失败，请检查网络。
        pause
        exit /b 1
    )
)

echo 开始打包，产物输出到 release 目录，请稍候...
echo.
set "ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/"
call npm run make

if errorlevel 1 (
    echo.
    echo 打包失败，请查看上方错误信息。
) else (
    echo.
    echo ============================================
    echo   打包成功
    echo ============================================
    echo 免安装版: release\ue-config-generator-win32-x64\ue-config-generator.exe
    echo 安装程序: release\make\squirrel.windows\x64\
)
echo.
pause
