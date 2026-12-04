!include MUI2.nsh
!include nsDialogs.nsh
!include FileFunc.nsh
!include Sections.nsh

RequestExecutionLevel user
CRCCheck force
AutoCloseWindow true

!define PRODUCT_PUBLISHER "huawei"

Var AutoUpdateMode
Var UpdateParentPid
Var UpdateCommitFile
Var UpdateFailureCode
Var UpdateLocation
Var UpdateScope
Var InstallMutex
Var ManualRecordActive
Var IsAdminUser
Var ExplicitScope
Var CustomInstDir

; Configure single-installer dual-mode scope:
; - Elevated Admin (or /SCOPE=machine): HKLM + Program Files + Global\ mutex
; - Standard enterprise user (or /SCOPE=user): HKCU + %LOCALAPPDATA%\Programs + Local\ mutex (Zero UAC)
!macro InitInstallScope
  StrCpy $IsAdminUser "0"
  StrCpy $ExplicitScope "0"
  UserInfo::GetAccountType
  Pop $0
  ${If} $0 == "Admin"
    StrCpy $IsAdminUser "1"
  ${EndIf}
  StrCpy $UpdateScope "user"
  ${If} $IsAdminUser == "1"
    StrCpy $UpdateScope "machine"
  ${EndIf}
  ClearErrors
  ${GetOptions} $CMDLINE "/SCOPE=" $R9
  ${IfNot} ${Errors}
    ${If} $R9 == "user"
      StrCpy $UpdateScope "user"
      StrCpy $ExplicitScope "1"
    ${ElseIf} $R9 == "machine"
      StrCpy $UpdateScope "machine"
      StrCpy $ExplicitScope "1"
    ${EndIf}
  ${EndIf}
  ${If} $UpdateScope == "machine"
    SetShellVarContext all
  ${Else}
    SetShellVarContext current
  ${EndIf}
!macroend

; Serialize our install/uninstall executors. A precreated object blocks an update,
; never grants permission to install and is not used as a business-startup signal.
!macro AcquireInstallerMutex
  ${If} $UpdateScope == "machine"
    System::Call 'advapi32::ConvertStringSecurityDescriptorToSecurityDescriptorW(w "O:BAG:BAD:P(A;;GA;;;SY)(A;;GA;;;BA)", i 1, *p .r0, p 0) i.r3'
    ${If} $3 == 0
      Abort
    ${EndIf}
    System::Call '*(i 12, p r0, i 0) p.r1'
    System::Call 'kernel32::CreateMutexW(p r1, i 1, w "Global\msinsight-desktop-installer") p.r2 ?e'
    Pop $3
    System::Free $1
    System::Call 'kernel32::LocalFree(p r0)'
  ${Else}
    System::Call 'kernel32::CreateMutexW(p 0, i 1, w "Local\msinsight-desktop-installer") p.r2 ?e'
    Pop $3
  ${EndIf}
  ${If} $2 == 0
    Abort
  ${EndIf}
  ${If} $3 == 183
    System::Call 'kernel32::CloseHandle(p r2)'
    MessageBox MB_OK|MB_ICONINFORMATION "Another MindStudio Insight installer is active. Close it normally and retry." /SD IDOK
    Abort
  ${EndIf}
  StrCpy $InstallMutex $2
!macroend

!macro SetUpdateEnvironment Name Value
  System::Call 'kernel32::SetEnvironmentVariableW(w "${Name}", w "${Value}") i.r9'
  ${If} $9 == 0
    StrCpy $0 "100"
    SetErrorLevel 100
    Quit
  ${EndIf}
!macroend

Outfile "MindStudio-Insight_{plugins_version}_win.exe"
InstallDir "$PROGRAMFILES\MindStudio Insight"
Caption "MindStudio Insight Setup"
Name "MindStudio Insight"

!define CURRENT_VERSION "{plugins_version}"
!define PE_NUMERIC_VERSION "{plugins_numeric_version}"

VIProductVersion "${PE_NUMERIC_VERSION}"
VIAddVersionKey /LANG=1033 "ProductName" "MindStudio Insight"
VIAddVersionKey /LANG=1033 "CompanyName" "Huawei Technologies CO.,Ltd."
VIAddVersionKey /LANG=1033 "FileDescription" "MindStudio Insight Setup"
VIAddVersionKey /LANG=1033 "FileVersion" "${PE_NUMERIC_VERSION}"
VIAddVersionKey /LANG=1033 "LegalCopyright" "Copyright (c) 2026 Huawei Technologies Co.,Ltd."
VIAddVersionKey /LANG=1033 "ProductVersion" "${CURRENT_VERSION}"
VIAddVersionKey /LANG=1033 "OnlineUpdateProtocol" "2"

!define REGKEY "Software\huawei\MindStudio Insight"

!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Run MindStudio Insight"
!define MUI_FINISHPAGE_RUN_FUNCTION LaunchAsDesktopUser

; Modern UI settings
; MUI2 owns .onUserAbort; extend its callback instead of redefining it.
!define MUI_CUSTOMFUNCTION_ABORT UpdateUserAbort
!define MUI_ICON "resources\images\icons\mindstudio.ico"
; Set the uninstaller icon
!define MUI_UNICON "resources\images\icons\mindstudio.ico"

!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_BITMAP "${NSISDIR}\Contrib\Graphics\Header\nsis.bmp"
!define MUI_HEADERIMAGE_RIGHT

; Pages
!define MUI_UNPAGE_CUSTOMFUNCTION_PRE un.onCustomUninstallPage
!define MUI_UNPAGE_CUSTOMFUNCTION_LEAVE un.onCustomUninstallPageLeave

!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipUpdatePage
!insertmacro MUI_PAGE_WELCOME

!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipUpdatePage
!insertmacro MUI_PAGE_LICENSE "resources\license\hwEulaCommunity.txt"

!define MUI_PAGE_HEADER_TEXT "Choose Install Location"
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipUpdatePage
!insertmacro MUI_PAGE_DIRECTORY

!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipUpdatePage
!insertmacro MUI_PAGE_COMPONENTS

!insertmacro MUI_PAGE_INSTFILES

!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipUpdatePage
!insertmacro MUI_PAGE_FINISH

Function SkipUpdatePage
  StrCmp $AutoUpdateMode 1 0 show_normal_page
    Abort
  show_normal_page:
FunctionEnd

Function LaunchAsDesktopUser
  ; Delegate launch through Windows Explorer so an elevated installer never starts
  ; MindStudio-Insight.exe with an Administrator token (preserving WebView2 drag-and-drop
  ; and ordinary-user cache ownership), while still auto-launching on Finish.
  System::Call 'shell32::ShellExecuteW(p 0, w "open", w "$WINDIR\explorer.exe", w `"$INSTDIR\MindStudio-Insight.exe"`, w "$INSTDIR", i 1)'
FunctionEnd

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

; Merge custom uninstall page with confirm uninstall page
UninstPage custom un.onCustomUninstallPage un.onCustomUninstallPageLeave
!define MUI_UNPAGE_CONFIRM_TEXT "Your MindStudio Insight uninstall text here"
!insertmacro MUI_UNPAGE_INSTFILES

; Language
!insertmacro MUI_LANGUAGE "English"

Var RemoveCacheData
Function un.onCustomUninstallPage
    !insertmacro MUI_HEADER_TEXT "Remove User Data" "Deletes logs, settings and What's New display records."

    nsDialogs::Create 1018
    Pop $0

    ${NSD_CreateCheckbox} 0 30u 100% 10u "Remove cache data"
    Pop $1

    nsDialogs::Show
FunctionEnd

Function un.onCustomUninstallPageLeave
    ${NSD_GetState} $1 $0
    StrCpy $RemoveCacheData $0
FunctionEnd


Function .onInit
  StrCpy $CustomInstDir "0"
  ${If} $INSTDIR != "$PROGRAMFILES\MindStudio Insight"
  ${AndIf} $INSTDIR != ""
    StrCpy $CustomInstDir "1"
  ${EndIf}
  !insertmacro InitInstallScope
  StrCpy $AutoUpdateMode 0
  StrCpy $UpdateFailureCode 100
  ClearErrors
  ${GetOptions} $CMDLINE "/AU" $R0
  ${IfNot} ${Errors}
    StrCpy $AutoUpdateMode 1
  ${EndIf}
  ${If} $UpdateScope == "machine"
  ${AndIf} $IsAdminUser == "0"
  ${AndIf} $AutoUpdateMode == 0
    ${If} ${Silent}
      SetErrorLevel 105
      Abort
    ${Else}
      ExecShell "runas" "$EXEPATH" "/SCOPE=machine"
      Quit
    ${EndIf}
  ${EndIf}
  !insertmacro AcquireInstallerMutex
  ${If} $CustomInstDir == "0"
    ${If} $UpdateScope == "user"
      StrCpy $INSTDIR "$LOCALAPPDATA\Programs\MindStudio Insight"
    ${Else}
      StrCpy $INSTDIR "$PROGRAMFILES\MindStudio Insight"
    ${EndIf}
  ${EndIf}

  Call ConfigureUpdateSections
  ${If} $AutoUpdateMode == 1
    Return
  ${EndIf}

  ; Manual install: if unelevated and an existing HKLM install is found (and no HKCU install),
  ; offer to elevate so existing system-wide installations are upgraded in-place rather than duplicated.
  ${If} $IsAdminUser == "0"
  ${AndIf} $ExplicitScope == "0"
  ${AndIfNot} ${Silent}
    ReadRegStr $R0 HKCU "Software\Microsoft\Windows\CurrentVersion\Install\MindStudio Insight" "InstallPath"
    ReadRegStr $R1 HKLM "Software\Microsoft\Windows\CurrentVersion\Install\MindStudio Insight" "InstallPath"
    ${If} $R0 == ""
    ${AndIf} $R1 != ""
      MessageBox MB_YESNO|MB_ICONQUESTION "An existing system-wide MindStudio Insight installation was found at $R1. Click Yes to run as Administrator and upgrade it, or No to install for the current user only." /SD IDNO IDYES elevate_manual_install
      Goto manual_scope_ready
    elevate_manual_install:
      ${If} $InstallMutex != ""
        System::Call 'kernel32::CloseHandle(p $InstallMutex)'
        StrCpy $InstallMutex ""
      ${EndIf}
      ExecShell "runas" "$EXEPATH" "/SCOPE=machine"
      Quit
    ${EndIf}
  ${EndIf}
  manual_scope_ready:

  nsProcessW::_FindProcess "ascend_insight.exe" $R0
  Pop $0
  ${If} $0 = "0"
    MessageBox MB_OK "ascend_insight.exe is running. Please close it first." /SD IDOK
    Abort
  ${EndIf}

  nsProcessW::_FindProcess "MindStudio-Insight.exe" $R0
  Pop $0
  ${If} $0 = "0"
    MessageBox MB_OK "MindStudio-Insight.exe is running. Please close it first." /SD IDOK
    Abort
  ${EndIf}

  nsProcessW::_FindProcess "profiler_server.exe" $R0
  Pop $0
  ${If} $0 = "0"
    MessageBox MB_OK "profiler_server.exe is running. Please close it first." /SD IDOK
    Abort
  ${EndIf}

  ReadRegStr $0 SHCTX "${REGKEY}" "Version"
  StrCmp $0 "" NoPreviousInstallation
    MessageBox MB_YESNO|MB_ICONQUESTION "A previous version of MindStudio Insight ($0) is already installed. Do you want to update to version ${CURRENT_VERSION}?" /SD IDYES IDYES NoPreviousInstallation
    Abort

  NoPreviousInstallation:

  ${If} $CustomInstDir == "0"
    ReadRegStr $0 SHCTX "Software\Microsoft\Windows\CurrentVersion\Install\MindStudio Insight" "InstallPath"
    StrCmp $0 "" +2 0
    StrCpy $INSTDIR $0
  ${EndIf}
FunctionEnd


; Online execution is isolated from the unchanged manual installer section
; and runs through the bundled native msinsight-updater.exe worker.
!define UPDATE_PAYLOAD_SIZE "{update_payload_size}"

Function RunOnlineUpdate
  SetErrorLevel 100
  ClearErrors
  ${GetOptions} $CMDLINE "/WAITPID=" $UpdateParentPid
  IfErrors online_update_invalid
  ${GetOptions} $CMDLINE "/COMMITFILE=" $UpdateCommitFile
  IfErrors online_update_invalid
  ${GetOptions} $CMDLINE "/UPDATELOCATION=" $UpdateLocation
  IfErrors online_update_invalid
  ${GetOptions} $CMDLINE "/UPDATETASK=" $R6
  IfErrors online_update_invalid
  ${GetOptions} $CMDLINE "/TARGETVERSION=" $R7
  IfErrors online_update_invalid
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File /oname=msinsight-updater.exe "msinsight-updater.exe"
  !insertmacro SetUpdateEnvironment "MSI_PAYLOAD_SIZE" "${UPDATE_PAYLOAD_SIZE}"
  !insertmacro SetUpdateEnvironment "MSI_TARGET" "$UpdateLocation"
  !insertmacro SetUpdateEnvironment "MSI_PARENT" "$UpdateParentPid"
  !insertmacro SetUpdateEnvironment "MSI_COMMIT" "$UpdateCommitFile"
  !insertmacro SetUpdateEnvironment "MSI_TASK" "$R6"
  !insertmacro SetUpdateEnvironment "MSI_VERSION" "$R7"
  !insertmacro SetUpdateEnvironment "MSI_SCOPE" "$UpdateScope"
  !insertmacro SetUpdateEnvironment "MSI_INSTALLER" "$EXEPATH"
  !insertmacro SetUpdateEnvironment "MSI_PAYLOAD" "$PLUGINSDIR\online-stage\payload"
  !insertmacro SetUpdateEnvironment "MSI_MODE" "check-space"
  DetailPrint "Checking target installation and available disk space..."
  nsExec::ExecToStack `"$PLUGINSDIR\msinsight-updater.exe" worker --from-env`
  Pop $0
  Pop $1
  StrCmp $0 "0" 0 online_update_failed
  Return
  online_update_failed:
    ${If} $0 == "100"
    ${OrIf} $0 == "101"
    ${OrIf} $0 == "102"
    ${OrIf} $0 == "103"
    ${OrIf} $0 == "104"
    ${OrIf} $0 == "105"
    ${OrIf} $0 == "106"
    ${OrIf} $0 == "107"
    ${OrIf} $0 == "108"
    ${OrIf} $0 == "109"
    ${OrIf} $0 == "110"
    ${OrIf} $0 == "111"
    ${OrIf} $0 == "210"
    ${OrIf} $0 == "1602"
      SetErrorLevel $0
    ${Else}
      ; An unknown child failure does not prove that no files were changed.
      SetErrorLevel 230
    ${EndIf}
    Quit
  online_update_invalid:
    SetErrorLevel 100
    Quit
FunctionEnd

Function FinishOnlineUpdate
  !insertmacro SetUpdateEnvironment "MSI_MODE" "install"
  DetailPrint "Backing up existing files and applying update..."
  nsExec::ExecToStack `"$PLUGINSDIR\msinsight-updater.exe" worker --from-env`
  Pop $0
  Pop $1
  StrCmp $0 "0" 0 finish_update_failed
  DetailPrint "Update completed. Restarting MindStudio Insight..."
  SetErrorLevel 0
  Return
  finish_update_failed:
    ${If} $0 == "100"
    ${OrIf} $0 == "101"
    ${OrIf} $0 == "102"
    ${OrIf} $0 == "103"
    ${OrIf} $0 == "104"
    ${OrIf} $0 == "105"
    ${OrIf} $0 == "106"
    ${OrIf} $0 == "107"
    ${OrIf} $0 == "108"
    ${OrIf} $0 == "109"
    ${OrIf} $0 == "210"
    ${OrIf} $0 == "1602"
      SetErrorLevel $0
    ${Else}
      SetErrorLevel 230
    ${EndIf}
    Quit
FunctionEnd

Function RecordManualInstallPhase
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File /oname=msinsight-updater.exe "msinsight-updater.exe"
  !insertmacro SetUpdateEnvironment "MSI_PAYLOAD_SIZE" "${UPDATE_PAYLOAD_SIZE}"
  !insertmacro SetUpdateEnvironment "MSI_TARGET" "$INSTDIR"
  !insertmacro SetUpdateEnvironment "MSI_TASK" "manual-repair"
  !insertmacro SetUpdateEnvironment "MSI_VERSION" "${CURRENT_VERSION}"
  !insertmacro SetUpdateEnvironment "MSI_SCOPE" "$UpdateScope"
  !insertmacro SetUpdateEnvironment "MSI_MODE" "$R8"
  System::Call 'kernel32::GetCurrentProcessId() i.r9'
  !insertmacro SetUpdateEnvironment "MSI_EXECUTOR" "$9"
  !insertmacro SetUpdateEnvironment "MSI_ERROR" "$UpdateFailureCode"
  nsExec::ExecToStack `"$PLUGINSDIR\msinsight-updater.exe" worker --from-env`
  Pop $0
  Pop $1
FunctionEnd

Function RecordManualFailure
  ${If} $AutoUpdateMode == 0
  ${AndIf} $ManualRecordActive == 1
    IfFileExists "$INSTDIR\.msinsight-update\state.json" 0 manual_failure_done
      Call RecordManualInstallPhase
      ${If} $0 != "0"
        DetailPrint "Failed to record the installation result. Keep the repair record and rerun this trusted full installer."
      ${EndIf}
    manual_failure_done:
  ${EndIf}
FunctionEnd

; Hidden section exclusively for /AU online updates (ensures 0%->100% progress bar)
Section "-OnlineUpdate" SecOnlineUpdate
  GetDlgItem $0 $HWNDPARENT 2
  EnableWindow $0 0
  DetailPrint "Updating MindStudio Insight to ${CURRENT_VERSION}..."
  Call RunOnlineUpdate
  ; Extract payload directly inside Section so NSIS drives the native green progress bar from 0% to 100%.
  DetailPrint "Extracting update files..."
  ClearErrors
  SetOutPath "$PLUGINSDIR\online-stage\payload"
  File "MindStudio-Insight.exe"
  File /nonfatal "msinsight-updater.exe"
  SetOutPath "$PLUGINSDIR\online-stage\payload\resources"
  File /r "resources\*"
  SetOutPath "$PLUGINSDIR\online-stage\payload\config"
  File /r "config\*"
  SetOutPath "$PLUGINSDIR\online-stage\payload\.mindstudio_insight\agent-workspace\.agents\skills"
  File /r ".mindstudio_insight\agent-workspace\.agents\skills\*.*"
  ${If} ${Errors}
    SetErrorLevel 100
    Quit
  ${EndIf}
  ClearErrors
  WriteUninstaller "$PLUGINSDIR\online-stage\Uninstall.exe"
  ${If} ${Errors}
    SetErrorLevel 103
    Quit
  ${EndIf}
  Call FinishOnlineUpdate
SectionEnd

; Components
Section "MindStudio Insight" Secascend_insight

  ; No control namespace means an ordinary install; a missing managed record still needs repair.
  IfFileExists "$INSTDIR\.msinsight-update\*.*" 0 manual_state_recorded
    StrCpy $R8 "manual-start"
    Call RecordManualInstallPhase
    ${If} $0 != "0"
      SetErrorLevel 100
      Abort
    ${EndIf}
    StrCpy $ManualRecordActive 1
  manual_state_recorded:

  ; Only the fixed installed RAG root is replaced; NSIS owns payload integrity and extraction errors.
  IfFileExists "$INSTDIR\.msinsight-update\state.json" 0 manual_mutation_recorded
    StrCpy $R8 "manual-mutate"
    Call RecordManualInstallPhase
    ${If} $0 != "0"
      SetErrorLevel 100
      Abort
    ${EndIf}
  manual_mutation_recorded:
  StrCpy $UpdateFailureCode 201
  SetErrorLevel 201
  ClearErrors
  RMDir /r "$INSTDIR\resources\profiler\server\insight_web_agent\rag-data"
  ${If} ${Errors}
    Abort
  ${EndIf}

  ; Restore the baseline replacement of bundled Skills while preserving workspace user skills.
  StrCpy $UpdateFailureCode 202
  SetErrorLevel 202
  ClearErrors
  RMDir /r "$INSTDIR\resources\profiler\server\insight_web_agent\skills"
  ${If} ${Errors}
    Abort
  ${EndIf}

  ; Remove Start Menu shortcut
  Delete "$DESKTOP\MindStudio Insight.lnk"
  Delete "$DESKTOP\Ascend Insight.lnk"
  RMDir /r "$SMPROGRAMS\MindStudio Insight"

  SetOutPath $INSTDIR
  StrCpy $UpdateFailureCode 210
  SetErrorLevel 210
  ClearErrors
  File /r "MindStudio-Insight.exe"
  File /nonfatal "msinsight-updater.exe"
  ${If} ${Errors}
    Abort
  ${EndIf}
  SetOutPath $INSTDIR\resources
  StrCpy $UpdateFailureCode 211
  SetErrorLevel 211
  ClearErrors
  File /r "resources\*"
  ${If} ${Errors}
    Abort
  ${EndIf}
  SetOutPath $INSTDIR\.mindstudio_insight\agent-workspace\.agents\skills
  ClearErrors
  File /r ".mindstudio_insight\agent-workspace\.agents\skills\*.*"
  ${If} ${Errors}
    Abort
  ${EndIf}
  SetOutPath $INSTDIR\config
  StrCpy $UpdateFailureCode 212
  SetErrorLevel 212
  ClearErrors
  File /r "config\*"
  ${If} ${Errors}
    Abort
  ${EndIf}

  SetOutPath $INSTDIR
  StrCpy $UpdateFailureCode 220
  SetErrorLevel 220
  ClearErrors

  ; Create Start Menu shortcut
  CreateDirectory "$SMPROGRAMS\MindStudio Insight"
  CreateShortCut "$SMPROGRAMS\MindStudio Insight\MindStudio Insight.lnk" "$INSTDIR\MindStudio-Insight.exe"
  ; Create Desktop shortcut
  CreateShortCut "$DESKTOP\MindStudio Insight.lnk" "$INSTDIR\MindStudio-Insight.exe"
  ${If} ${Errors}
    Abort
  ${EndIf}

  ; Add to control panel
  ; 如果旧版本已安装，则删除旧版本的启动菜单文件以及注册表项
  ReadRegStr $R0 SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\ascend_insight" "UninstallString"
  ; A missing legacy product is expected, not a failure of this installation.
  ClearErrors
  ${If} $R0 != ""
    ; Remove ascend_insight Start Menu shortcut
    Delete $SMPROGRAMS\ascend_insight\ascend_insight.lnk
    RMDir /r "$SMPROGRAMS\ascend_insight"
    DeleteRegKey SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\ascend_insight"
    DeleteRegKey SHCTX "Software\huawei\ascend_insight"
  ${EndIf}
  WriteRegStr SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\MindStudio Insight" "DisplayName" "MindStudio Insight"
  WriteRegStr SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\MindStudio Insight" "UninstallString" "$INSTDIR\Uninstall.exe"
  WriteRegStr SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\MindStudio Insight" "DisplayVersion" "${CURRENT_VERSION}"
  WriteRegStr SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\MindStudio Insight" "DisplayIcon" "$INSTDIR\MindStudio-Insight.exe"
  WriteRegStr SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\MindStudio Insight" "Publisher" "Huawei Technologies CO.,Ltd."

  WriteRegDWORD SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\MindStudio Insight" "NoModify" 1
  WriteRegDWORD SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\MindStudio Insight" "NoRepair" 1
  WriteUninstaller "Uninstall.exe"

  StrCpy $1 $INSTDIR
  WriteRegStr SHCTX "Software\Microsoft\Windows\CurrentVersion\Install\MindStudio Insight" "InstallPath" $1

  ;
  WriteRegStr SHCTX "${REGKEY}" "Version" "${CURRENT_VERSION}"

  ${If} ${Errors}
    Abort
  ${EndIf}
  SetErrorLevel 0

SectionEnd

Function ConfigureUpdateSections
  ${If} $AutoUpdateMode == 1
    SectionSetFlags ${SecOnlineUpdate} ${SF_SELECTED}
    SectionSetFlags ${Secascend_insight} 0
  ${Else}
    SectionSetFlags ${SecOnlineUpdate} 0
    SectionSetFlags ${Secascend_insight} ${SF_SELECTED}
  ${EndIf}
FunctionEnd

Function .onInstSuccess
  ${If} $AutoUpdateMode == 0
    IfFileExists "$INSTDIR\.msinsight-update\state.json" 0 manual_repair_finished
      StrCpy $R8 "repair-complete"
      Call RecordManualInstallPhase
      ${If} $0 != "0"
        StrCpy $UpdateFailureCode 230
        StrCpy $R8 "manual-failed"
        Call RecordManualFailure
        SetErrorLevel 230
        MessageBox MB_OK|MB_ICONEXCLAMATION "Repair verification did not pass. Rerun this trusted full installer (or a newer compatible one) and let it finish. Keep saved user data and the repair record." /SD IDOK
      ${EndIf}
    manual_repair_finished:
  ${EndIf}
FunctionEnd

Function un.onInit
  StrCpy $UpdateScope "user"
  ReadRegStr $R1 HKLM "Software\Microsoft\Windows\CurrentVersion\Install\MindStudio Insight" "InstallPath"
  ReadRegStr $R2 HKCU "Software\Microsoft\Windows\CurrentVersion\Install\MindStudio Insight" "InstallPath"
  GetFullPathName $R3 "$INSTDIR"
  ${If} $R1 != ""
    GetFullPathName $R4 "$R1"
    ${If} $R3 == $R4
      StrCpy $UpdateScope "machine"
    ${EndIf}
  ${EndIf}
  ${If} $UpdateScope == "user"
  ${AndIf} $R2 == ""
  ${AndIf} $R1 != ""
    StrCpy $UpdateScope "machine"
  ${EndIf}
  ${If} $UpdateScope == "machine"
    UserInfo::GetAccountType
    Pop $0
    ${If} $0 != "Admin"
      ${If} ${Silent}
        SetErrorLevel 105
        Abort
      ${EndIf}
      ExecShell "runas" "$EXEPATH"
      Quit
    ${EndIf}
    SetShellVarContext all
  ${Else}
    SetShellVarContext current
  ${EndIf}
  !insertmacro AcquireInstallerMutex
FunctionEnd

Function .onInstFailed
  StrCpy $R8 "manual-failed"
  Call RecordManualFailure
  ${If} $AutoUpdateMode == 1
    SetErrorLevel $UpdateFailureCode
  ${EndIf}
FunctionEnd

Function UpdateUserAbort
  StrCpy $UpdateFailureCode 1602
  StrCpy $R8 "manual-cancelled"
  Call RecordManualFailure
  ${If} $AutoUpdateMode == 1
    SetErrorLevel 1602
  ${EndIf}
FunctionEnd

; Uninstaller
Section "Uninstall"
  nsProcessW::_FindProcess "MindStudio-Insight.exe" $R0
  Pop $0
  ${If} $0 = "0"
    MessageBox MB_OK "MindStudio-Insight.exe is running. Please close it first." /SD IDOK
    Abort
  ${EndIf}

  nsProcessW::_FindProcess "profiler_server.exe" $R0
    Pop $0
    ${If} $0 = "0"
      MessageBox MB_OK "profiler_server.exe is running. Please close it first." /SD IDOK
      Abort
    ${EndIf}

  ; Remove files
  Delete "$INSTDIR\MindStudio-Insight.exe"
  Delete "$INSTDIR\msinsight-updater.exe"
  RMDir /r $INSTDIR\config
  ; remove all except logs
  RMDir /r $INSTDIR\.mindstudio_insight\admin
  RMDir /r $INSTDIR\.mindstudio_insight\EBWebView
  RMDir /r $INSTDIR\resources
    ${If} $RemoveCacheData == 1
        StrCpy $1 $APPDATA
        ; remove all logs and install dir
        RMDir /r $INSTDIR\.mindstudio_insight
        RMDir /r $PROFILE\.mindstudio_insight
        RMDir /r $INSTDIR
    ${EndIf}

  ; Remove Start Menu shortcut
  Delete "$SMPROGRAMS\MindStudio Insight\MindStudio Insight.lnk"
  RMDir /r "$SMPROGRAMS\MindStudio Insight"

  ; Remove Desktop shortcut
  Delete "$DESKTOP\Ascend Insight.lnk"
  Delete "$DESKTOP\MindStudio Insight.lnk"

  ; Remove control panel entry
  DeleteRegKey SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\MindStudio Insight"
  DeleteRegKey SHCTX "Software\Microsoft\Windows\CurrentVersion\Install\MindStudio Insight"

  ; Remove registry key
  DeleteRegKey SHCTX "${REGKEY}"

  ; Remove installation directory
  Delete "$INSTDIR\uninstall.exe"
  StrCpy $2 $INSTDIR 3
  StrCmp $2 "C:\" 0 +4
  RMDir /r $INSTDIR
  RMDir /r $PROFILE\.mindstudio_insight\admin
  RMDir /r $PROFILE\.mindstudio_insight\EBWebView
SectionEnd
