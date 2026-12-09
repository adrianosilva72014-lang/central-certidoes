@echo off
chcp 65001 >nul
title Central de Certidoes - Instalacao
cd /d "%~dp0"
echo ============================================
echo   CENTRAL DE CERTIDOES - Ultra Controle Pro
echo ============================================
echo.
where node >nul 2>nul
if errorlevel 1 (
  echo [1/4] Instalando o Node.js ^(clique SIM se o Windows pedir^)...
  winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
  echo.
  echo Node.js instalado. FECHE esta janela e de dois cliques em INSTALAR.bat de novo.
  pause
  exit /b
)
echo [1/4] Node.js OK
echo [2/4] Instalando dependencias (pode levar alguns minutos)...
set PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
call npm install --omit=dev
if errorlevel 1 ( echo ERRO na instalacao. Tire um print e mande para o suporte. & pause & exit /b )
if not exist .env (
  echo [3/4] Criando configuracao e chave de seguranca...
  for /f %%k in ('node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"') do set CHAVE=%%k
  (
    echo PORT=3000
    echo MASTER_KEY=%CHAVE%
    echo NODE_ENV=production
    echo HEADLESS=true
    echo CHROME_PATH=C:\Program Files\Google\Chrome\Application\chrome.exe
    echo ROBOS_SIMULTANEOS=3
    echo INTERVENCAO_TIMEOUT_MIN=15
    echo MAX_TENTATIVAS=3
    echo RETENCAO_DIAS=365
    echo RETENCAO_AUTOMATICA=false
    echo SESSAO_HORAS=8
    echo COOKIE_SECURE=false
    echo TJMG_SOLICITANTE_NOME=
    echo TJMG_SOLICITANTE_CPF=
    echo TJMG_SOLICITANTE_EMAIL=
  ) > .env
  echo.
  echo  GUARDE ESTA CHAVE EM LOCAL SEGURO: %CHAVE%
  echo.
)
echo [4/4] Criando seu login de administrador:
call npm run criar-admin
echo.
echo Instalacao concluida! Agora de dois cliques em INICIAR.bat
pause
