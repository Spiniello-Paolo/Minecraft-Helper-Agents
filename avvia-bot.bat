@echo off
title Bot Minecraft
chcp 65001 >nul
cd /d "%~dp0"
node agente\centrale.js
pause
