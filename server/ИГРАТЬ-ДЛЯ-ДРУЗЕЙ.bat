@echo off
title RETROPOLIA - PLAY FOR FRIENDS
cd /d "%~dp0"
echo.
echo ================================================
echo   RETROPOLIA - PLAY FOR FRIENDS (internet link)
echo ================================================
echo.
where node >nul 2>nul
if errorlevel 1 goto PORTABLE_NODE
echo [OK] Node.js found in system
goto CHECK_CF

:PORTABLE_NODE
if exist node-portable\node.exe goto USE_PORTABLE
echo [..] Node.js not installed - downloading a portable copy - one time, about 30 MB ...
powershell -NoProfile -Command "[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -Uri 'https://nodejs.org/dist/v20.18.0/node-v20.18.0-win-x64.zip' -OutFile 'node.zip'"
if not exist node.zip goto NODE_FAIL
echo [..] Unpacking Node.js ...
powershell -NoProfile -Command "Expand-Archive -Path 'node.zip' -DestinationPath '.' -Force"
if exist "node-v20.18.0-win-x64" ren "node-v20.18.0-win-x64" node-portable
del node.zip >nul 2>nul
if not exist node-portable\node.exe goto NODE_FAIL

:USE_PORTABLE
set "PATH=%~dp0node-portable;%PATH%"
echo [OK] Using portable Node.js from this folder
goto CHECK_CF

:NODE_FAIL
echo [X] Could not get Node.js automatically.
echo     Install it from https://nodejs.org
echo     or unpack the Node zip next to this file as a folder named "node-portable".
echo.
pause
exit /b 1

:CHECK_CF
if exist cloudflared.exe goto CF_OK
echo [..] Downloading cloudflared.exe - one time, about 30 MB ...
powershell -NoProfile -Command "[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -Uri 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe' -OutFile 'cloudflared.exe'"
if exist cloudflared.exe goto CF_OK
echo [X] Could not download cloudflared.exe automatically.
echo     Download it manually from https://github.com/cloudflare/cloudflared/releases
echo     (file cloudflared-windows-amd64.exe - put it in this folder).
echo.
pause
exit /b 1

:CF_OK
echo [OK] cloudflared.exe ready
echo [..] Starting the game and the Cloudflare tunnel ...
echo      (the public link will be copied to the clipboard - send it to friends)
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0host.ps1"
echo.
echo ================================================
echo   Server stopped.
echo ================================================
pause
