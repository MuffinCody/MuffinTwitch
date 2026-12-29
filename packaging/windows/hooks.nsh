; Umstieg von MuffinTwitch (bis 0.4.16) auf Peekaro.
;
; Neuer Name = neuer Installationsordner und neuer Eintrag unter "Apps". Ohne das hier läge
; Peekaro neben der alten Version. Läuft erst nach erfolgreicher Installation: Geht vorher etwas
; schief, bleibt die alte App benutzbar.
;
; - App-Daten bleiben: Das alte Deinstallationsprogramm löscht sie nur, wenn man dort das Häkchen
;   setzt. Still (/S) ist es nie gesetzt. Beide Versionen benutzen dieselbe App-Kennung.
; - Beim Auto-Update (/UPDATE) legt der Installer keine Verknüpfungen an. Darum hier: Gab es eine
;   alte im Startmenü oder auf dem Desktop, entsteht dort eine neue.
!macro NSIS_HOOK_POSTINSTALL
  Push $R5
  Push $R6
  Push $R7
  ReadRegStr $R5 HKCU "Software\MuffinCody\MuffinTwitch" ""
  ReadRegStr $R6 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MuffinTwitch" "UninstallString"
  ${If} $R5 != ""
  ${AndIf} $R6 != ""
  ${AndIf} $R5 != $INSTDIR
  ${AndIf} ${FileExists} "$R5\MuffinTwitch.exe"
  ${AndIf} ${FileExists} "$R5\uninstall.exe"
    ${If} ${FileExists} "$SMPROGRAMS\MuffinTwitch.lnk"
    ${AndIfNot} ${FileExists} "$SMPROGRAMS\${PRODUCTNAME}.lnk"
      CreateShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    ${EndIf}
    ${If} ${FileExists} "$DESKTOP\MuffinTwitch.lnk"
    ${AndIfNot} ${FileExists} "$DESKTOP\${PRODUCTNAME}.lnk"
      CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      !insertmacro SetLnkAppUserModelId "$DESKTOP\${PRODUCTNAME}.lnk"
    ${EndIf}
    DetailPrint "MuffinTwitch wird durch ${PRODUCTNAME} ersetzt"
    ; _?= lässt ExecWait wirklich warten; dafür kann es sich nicht selbst löschen
    ExecWait '"$R5\uninstall.exe" /S _?=$R5' $R7
    ${If} $R7 = 0
      Delete "$R5\uninstall.exe"
      RMDir "$R5"
      DeleteRegKey HKCU "Software\MuffinCody\MuffinTwitch"
    ${EndIf}
  ${EndIf}
  Pop $R7
  Pop $R6
  Pop $R5
!macroend
