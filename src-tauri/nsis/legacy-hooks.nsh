; Thread Link Legacy Windows (< Windows 10) NSIS Hooks
; Embeds WebView2 v109.0.1518.140 (final Windows 7/8/8.1 runtime) and VC++ x64 Redistributable
; directly inside the setup executable so zero internet connection is needed.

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

  ; 2. Install Microsoft Edge WebView2 v109.0.1518.140 (Win7/8/8.1) silently if not installed
  ${If} $Webview2Version == ""
    ${If} $UpdateMode <> 1
      Delete "$TEMP\MicrosoftEdgeWebView2_109_x64.exe"
      File "/oname=$TEMP\MicrosoftEdgeWebView2_109_x64.exe" "${TAURIDIR}\legacy-deps\MicrosoftEdgeWebView2_109_x64.exe"
      DetailPrint "Installing WebView2 Runtime v109 (Windows 7/8/8.1 Legacy Support)..."
      ExecWait '"$TEMP\MicrosoftEdgeWebView2_109_x64.exe" /silent /install' $Webview2InstallExitCode
      Delete "$TEMP\MicrosoftEdgeWebView2_109_x64.exe"
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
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
