; Chaff uninstaller: offer to delete the linked-account browser profile (it holds signed-in
; sessions for the accounts the person linked). Everything else in the data folder is kept.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    IfFileExists "$APPDATA\Chaff\linked\profile\*.*" 0 chaff_linked_done
      MessageBox MB_YESNO|MB_ICONQUESTION "Also delete Chaff's linked-account browser profile?$\r$\n$\r$\nIt holds the signed-in sessions of the accounts you linked. Your accounts themselves are not changed." /SD IDNO IDNO chaff_linked_done
      RMDir /r "$APPDATA\Chaff\linked\profile"
    chaff_linked_done:
  ${endIf}
!macroend
