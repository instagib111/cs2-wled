@echo off
title CS2-WLED Server
cd /d "%~dp0"
echo Demarrage du serveur CS2-WLED...
echo.
node src/server.js
pause
