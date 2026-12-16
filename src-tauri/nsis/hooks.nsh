; Thread Link NSIS Installer Hooks
; Handles clean post-install integration without requiring internet access.

!macro NSIS_HOOK_PREINSTALL
  ; Nothing blocking required - all runtime assets (WebView2, VCRuntime, ffmpeg, yt-dlp)
  ; are embedded directly inside the offline and legacy setup packages.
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
