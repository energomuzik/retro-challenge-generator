@echo off
title RETROPOLIA - PLAY
cd /d "%~dp0"
echo.
echo ================================================
echo   RETROPOLIA - PLAY  (local, works offline)
echo ================================================
echo.
where node >nul 2>nul
if errorlevel 1 goto PORTABLE_NODE
echo [OK] Node.js found in system
goto RUN_HUB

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
goto RUN_HUB

:NODE_FAIL
echo [X] Could not get Node.js automatically.
echo     Install it from https://nodejs.org
echo     or unpack the Node zip next to this file as a folder named "node-portable".
echo.
pause
exit /b 1

:RUN_HUB
if not exist site\index.html goto NO_SITE
echo [..] Starting RETROPOLIA (site + game hub on port 9001) ...
start "RETROPOLIA hub" /min node relay-hub.js
powershell -NoProfile -Command "$ok=$false; for($i=0;$i -lt 20 -and -not $ok;$i++){try{Invoke-WebRequest -UseBasicParsing -Uri 'http://localhost:9001/health' -TimeoutSec 1 | Out-Null; $ok=$true}catch{Start-Sleep -Milliseconds 400}}; if($ok){Start-Process 'http://localhost:9001'}"
echo.
echo ==================================================
echo   GAME:  http://localhost:9001  (browser opened)
echo.
echo   ONLINE over your Wi-Fi: a friend opens
echo   http://YOUR-IP:9001   - your IPs:
ipconfig | findstr /i "IPv4"
echo.
echo   Keep THIS window open while you play.
echo   To stop: press any key here.
echo ==================================================
pause >nul
taskkill /fi "WINDOWTITLE eq RETROPOLIA hub*" /f >nul 2>nul
exit /b 0

:NO_SITE
echo [X] Folder "site" with the game is missing next to this .bat.
echo     Unpack the whole archive first, then run this .bat again.
echo.
pause
exit /b 1
