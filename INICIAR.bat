@echo off
chcp 65001 >nul
title Central de Certidoes - rodando (nao feche esta janela)
cd /d "%~dp0"
start "" http://localhost:3000
node src/server.js
pause
