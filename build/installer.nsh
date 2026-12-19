; Подключается electron-builder на этапе сборки установщика (package.json: build.nsis.include).
; Установка только для текущего пользователя: без выбора «для всех пользователей», без UAC и прав администратора.
; Макрос вызывается шаблоном multiUserUi.nsh (app-builder-lib) перед показом страницы выбора режима установки.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend
