!macro NSIS_HOOK_POSTINSTALL
  ; Remove only old default shortcuts that resolve to the installation being upgraded.
  !insertmacro IsShortcutTarget "$SMPROGRAMS\FRAYO Personal Preview 01 QA.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  Pop $ShortcutTargetMatches
  ${If} $ShortcutTargetMatches = 1
    Delete "$SMPROGRAMS\FRAYO Personal Preview 01 QA.lnk"
  ${EndIf}

  !insertmacro IsShortcutTarget "$DESKTOP\FRAYO Personal Preview 01 QA.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  Pop $ShortcutTargetMatches
  ${If} $ShortcutTargetMatches = 1
    ; Keep an existing desktop launch entry across an in-place upgrade.
    Call CreateOrUpdateDesktopShortcut
    Delete "$DESKTOP\FRAYO Personal Preview 01 QA.lnk"
  ${EndIf}
!macroend
