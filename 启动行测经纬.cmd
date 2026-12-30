@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title 行测经纬 · 电脑刷题工作台

set "NODE_EXE="
where node >nul 2>nul
if not errorlevel 1 set "NODE_EXE=node"
if not defined NODE_EXE if exist "D:\node.js\node.exe" set "NODE_EXE=D:\node.js\node.exe"
if not defined NODE_EXE (
  echo.
  echo 未找到 Node.js。电脑工作台需要 Node.js 18 或更高版本。
  echo 请先安装 Node.js LTS：https://nodejs.org/
  echo 安装后重新双击本脚本即可，题库和学习记录不会被改动。
  echo.
  pause
  exit /b 1
)

powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8787/api/health' -TimeoutSec 1; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }"
if not errorlevel 1 (
  echo 工作台已经在运行，正在打开浏览器……
  start "" "http://127.0.0.1:8787/"
  exit /b 0
)

echo 正在启动「行测经纬」，浏览器会自动打开……
echo 做题期间请保留这个窗口；关闭窗口或按 Ctrl+C 会停止工作台。
echo.
"%NODE_EXE%" server.js --open
if errorlevel 1 (
  echo.
  echo 工作台未能启动，请查看上方提示。学习记录没有被删除。
  pause
)
