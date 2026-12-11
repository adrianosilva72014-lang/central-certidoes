Unicode true
!include "MUI2.nsh"
Name "Central de Certidões"
OutFile "Instalar Central de Certidoes.exe"
InstallDir "$LOCALAPPDATA\Programs\CentralCertidoes"
RequestExecutionLevel user
SetCompressor /SOLID lzma
!define MUI_ICON "stage\icone.ico"
!define MUI_UNICON "stage\icone.ico"
!define MUI_WELCOMEPAGE_TITLE "Central Inteligente de Certidões"
!define MUI_WELCOMEPAGE_TEXT "Escola Brasil · Ultra Controle Pro$\r$\n$\r$\nEste assistente vai instalar a Central de Certidões neste computador. Não é preciso ser administrador.$\r$\n$\r$\nRequisito: Google Chrome instalado."
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_FUNCTION AbrirAgora
!define MUI_FINISHPAGE_RUN_TEXT "Abrir a Central de Certidões agora"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "PortugueseBR"
VIProductVersion "1.1.0.0"
VIAddVersionKey /LANG=${LANG_PORTUGUESEBR} "ProductName" "Central de Certidões"
VIAddVersionKey /LANG=${LANG_PORTUGUESEBR} "CompanyName" "Ultra Controle Pro"
VIAddVersionKey /LANG=${LANG_PORTUGUESEBR} "FileDescription" "Instalador da Central de Certidões"
VIAddVersionKey /LANG=${LANG_PORTUGUESEBR} "FileVersion" "1.1.0"

Function AbrirAgora
  Exec '"$INSTDIR\node.exe" "$INSTDIR\app\src\desktop.js"'
FunctionEnd

Section "Instalar"
  ; encerra versão anterior, se estiver rodando
  IfFileExists "$INSTDIR\node.exe" 0 +2
    ExecWait '"$INSTDIR\node.exe" "$INSTDIR\app\src\desktop.js" --parar'
  RMDir /r "$INSTDIR\app"
  Delete "$INSTDIR\*.vbs"
  SetOutPath "$INSTDIR"
  File /r "stage\*.*"
  CreateShortcut "$DESKTOP\Central de Certidões.lnk" "$INSTDIR\node.exe" '"$INSTDIR\app\src\desktop.js"' "$INSTDIR\icone.ico" 0 SW_SHOWMINIMIZED
  CreateDirectory "$SMPROGRAMS\Central de Certidões"
  CreateShortcut "$SMPROGRAMS\Central de Certidões\Central de Certidões.lnk" "$INSTDIR\node.exe" '"$INSTDIR\app\src\desktop.js"' "$INSTDIR\icone.ico" 0 SW_SHOWMINIMIZED
  CreateShortcut "$SMPROGRAMS\Central de Certidões\Encerrar Central de Certidões.lnk" "$INSTDIR\node.exe" '"$INSTDIR\app\src\desktop.js" --parar' "$INSTDIR\icone.ico" 0 SW_SHOWMINIMIZED
  CreateShortcut "$SMPROGRAMS\Central de Certidões\Configurações.lnk" "$WINDIR\notepad.exe" '"$LOCALAPPDATA\CentralCertidoes\config.env"'
  CreateShortcut "$SMPROGRAMS\Central de Certidões\Pasta de dados (backup).lnk" "$LOCALAPPDATA\CentralCertidoes"
  WriteUninstaller "$INSTDIR\Desinstalar.exe"
  CreateShortcut "$SMPROGRAMS\Central de Certidões\Desinstalar.lnk" "$INSTDIR\Desinstalar.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\CentralCertidoes" "DisplayName" "Central de Certidões"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\CentralCertidoes" "Publisher" "Ultra Controle Pro"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\CentralCertidoes" "DisplayIcon" "$INSTDIR\icone.ico"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\CentralCertidoes" "UninstallString" '"$INSTDIR\Desinstalar.exe"'
SectionEnd

Section "Uninstall"
  ExecWait '"$INSTDIR\node.exe" "$INSTDIR\app\src\desktop.js" --parar'
  Delete "$DESKTOP\Central de Certidões.lnk"
  RMDir /r "$SMPROGRAMS\Central de Certidões"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\CentralCertidoes"
  ; os dados (cadastros, PDFs e chave) ficam em %LOCALAPPDATA%\CentralCertidoes e NÃO são apagados
SectionEnd
