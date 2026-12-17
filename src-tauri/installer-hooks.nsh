!macro NSIS_HOOK_PREINSTALL
  ; On an explicitly approved rollback, create a recoverable snapshot of
  ; accounts.json without moving/deleting cookies or Google Flow sessions.
  ; Refuse to alter the installed app if the metadata backup cannot be made.
  ${If} $FlowpilotRollbackConfirmed = 1
    IfFileExists "$LOCALAPPDATA\com.flowpilot.desktop\accounts.json" 0 flowpilot_rollback_backup_done
    ClearErrors
    CopyFiles /SILENT /FILESONLY "$LOCALAPPDATA\com.flowpilot.desktop\accounts.json" "$LOCALAPPDATA\com.flowpilot.desktop\accounts.rollback-backup.json"
    IfErrors 0 flowpilot_rollback_backup_done
    ; If CopyFiles failed (e.g. because destination is a filename rather than directory on some Windows shells), fallback to kernel32::CopyFile
    System::Call 'kernel32::CopyFile(t "$LOCALAPPDATA\com.flowpilot.desktop\accounts.json", t "$LOCALAPPDATA\com.flowpilot.desktop\accounts.rollback-backup.json", i 0) i .r0'
    ${If} $0 != 0
      Goto flowpilot_rollback_backup_done
    ${EndIf}
    MessageBox MB_OK|MB_ICONSTOP "Flowpilot could not back up the account index before rollback. No app files were changed."
    Abort
    flowpilot_rollback_backup_done:
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  CreateShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe" "" "$INSTDIR\${MAINBINARYNAME}.exe" 0
  !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\${PRODUCTNAME}.lnk"
  CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe" "" "$INSTDIR\${MAINBINARYNAME}.exe" 0
  !insertmacro SetLnkAppUserModelId "$DESKTOP\${PRODUCTNAME}.lnk"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Normal uninstall (including /P) preserves all profiles, cookies and
  ; browser sessions. Tauri's own "Delete application data" checkbox is the
  ; ONLY way to request deletion, and it needs a second explicit confirmation.
  ; In-place upgrades never call the uninstaller.
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Flowpilot"
    ClearErrors
    ${If} $DeleteAppDataCheckboxState = 1
      MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "PERMANENT DATA DELETION: This will remove ALL Flowpilot accounts, Google Flow sessions, Claude/ChatGPT logins and local settings. This cannot be undone. Delete all application data?" IDYES flowpilot_delete_data_confirmed
      StrCpy $DeleteAppDataCheckboxState 0
      flowpilot_delete_data_confirmed:
    ${EndIf}
  ${EndIf}
!macroend
