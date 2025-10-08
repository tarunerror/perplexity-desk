!macro customInstall
  ; כתיבת context-menu עבור כל הקבצים (*)
  WriteRegStr HKCR "*\shell\PerplexityApp" "" "Open with PerplexityApp"
  WriteRegStr HKCR "*\shell\PerplexityApp" "Icon" "$INSTDIR\\PerplexityApp.exe,0"
  WriteRegStr HKCR "*\shell\PerplexityApp\\command" "" '"$INSTDIR\\PerplexityApp.exe" "%1"'
!macroend

!macro customUninstall
  ; הסרה נייה בעת uninstall
  DeleteRegKey HKCR "*\shell\PerplexityApp"
!macroend
