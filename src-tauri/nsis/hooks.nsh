; Thread Link Universal Windows NSIS Installer Hooks (Windows 7 / 8 / 8.1 / 10 / 11)
; - On Windows 10/11 where WebView2 is already installed, skips runtime install immediately.
; - On Windows 7/8/8.1 (or Windows 10 without WebView2), installs WebView2 Runtime v109 &
;   VC++ x64 Redistributable offline with zero internet required.

Var VcInstalled

!macro NSIS_HOOK_PREINSTALL
  ; 1. Install Visual C++ Redistributable (x64) silently if not already present
  ReadRegDWORD $VcInstalled HKLM "SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64" "Installed"
  ${If} $VcInstalled != 1
    Delete "$TEMP\vc_redist.x64.exe"
    File "/oname=$TEMP\vc_redist.x64.exe" "${TAURIDIR}\legacy-deps\vc_redist.x64.exe"
    DetailPrint "Installing Microsoft Visual C++ Redistributable (x64)..."
    ExecWait '"$TEMP\vc_redist.x64.exe" /install /quiet /norestart'
    Delete "$TEMP\vc_redist.x64.exe"
  ${EndIf}

  ; 2. Install Microsoft Edge WebView2 Runtime silently if not already installed
  ${If} $Webview2Version == ""
    ${If} $UpdateMode <> 1
      Delete "$TEMP\MicrosoftEdgeWebView2_109_x64.exe"
      File "/oname=$TEMP\MicrosoftEdgeWebView2_109_x64.exe" "${TAURIDIR}\legacy-deps\MicrosoftEdgeWebView2_109_x64.exe"
      DetailPrint "Installing Microsoft Edge WebView2 Runtime..."
      ExecWait '"$TEMP\MicrosoftEdgeWebView2_109_x64.exe" /silent /install' $Webview2InstallExitCode
      Delete "$TEMP\MicrosoftEdgeWebView2_109_x64.exe"
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Ensure default ThreadLink download subfolders exist for the current user
  CreateDirectory "$PROFILE\Downloads\ThreadLink"
  CreateDirectory "$PROFILE\Downloads\ThreadLink\Programs"
  CreateDirectory "$PROFILE\Downloads\ThreadLink\Archive"
  CreateDirectory "$PROFILE\Downloads\ThreadLink\Documents"
  CreateDirectory "$PROFILE\Downloads\ThreadLink\Videos"
  CreateDirectory "$PROFILE\Downloads\ThreadLink\Pictures"
  CreateDirectory "$PROFILE\Downloads\ThreadLink\Rhythm"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
!macroend
