!macro customInstall
  WriteRegStr SHCTX "Software\Classes\Nabsun.Url" "" "Nabsun web link"
  WriteRegStr SHCTX "Software\Classes\Nabsun.Url" "URL Protocol" ""
  WriteRegStr SHCTX "Software\Classes\Nabsun.Url\DefaultIcon" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}",0'
  WriteRegStr SHCTX "Software\Classes\Nabsun.Url\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  WriteRegStr SHCTX "Software\Nabsun\Capabilities" "ApplicationName" "Nabsun"
  WriteRegStr SHCTX "Software\Nabsun\Capabilities" "ApplicationDescription" "Browse the web with Nabsun."
  WriteRegStr SHCTX "Software\Nabsun\Capabilities\URLAssociations" "http" "Nabsun.Url"
  WriteRegStr SHCTX "Software\Nabsun\Capabilities\URLAssociations" "https" "Nabsun.Url"
  WriteRegStr SHCTX "Software\RegisteredApplications" "Nabsun" "Software\Nabsun\Capabilities"
!macroend

!macro customUnInstall
  DeleteRegValue SHCTX "Software\RegisteredApplications" "Nabsun"
  DeleteRegKey SHCTX "Software\Nabsun\Capabilities"
  DeleteRegKey SHCTX "Software\Classes\Nabsun.Url"
!macroend
