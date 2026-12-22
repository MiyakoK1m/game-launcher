# ADR 0002: Консольный режим и поставка только portable

Статус: принято (архитектор), 2026-12-21. Спецификация: `docs/specs/console-mode.md` (решения владельца в конце файла). План: `docs/plan/console-mode.md`.

## 1. Контекст

- Владелец: Big Picture всегда; при включении ПК лаунчер на весь экран поверх всего; без окон UAC и предупреждений Windows; поставляется только portable, установщик NSIS и автообновление удаляются; имя файла с версией (`GameLauncher-Portable-<версия>.exe`); вместо автообновления пункт «Страница релизов»; снятие пометки «из интернета» с собственного `.exe` только по кнопке в настройках; «Запускать свёрнутым» убирается.
- Стек не меняется: Electron 45.8.2, electron-builder 26.18.0, Node 22, чистый HTML/CSS/JS.
- Релизов на GitHub пока нет (проверено `gh api repos/MiyakoK1m/game-launcher/releases`: пусто). Установленные копии с автообновлением могли быть только из артефактов CI у владельца. Поэтому миграция нужна, но массовой аудитории старых версий нет.
- Что сейчас в коде (на 2026-12-21):
  - `src/updater.js` (413 строк) + `electron-updater` 6.8.11, `build/installer.nsh`, `scripts/update-info.js`, тесты `test/updater.edge.test.js`, `test/update-info.test.js`, секция автообновления в `test/run.js` (строки ~415-772);
  - `main.js`: апдейтер в трее, `before-quit` (установка при выходе), IPC `get-update-state`, `check-for-updates`, `install-update`, `set-auto-update`; `--hidden` и `autostartHidden`;
  - `run`: `spawn(...).unref()` без обработчика `error` (необработанная ошибка `spawn` в main процессе Electron покажет системный диалог ошибки JavaScript);
  - автозапуск: значение `GameLauncher` в `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, путь portable из `PORTABLE_EXECUTABLE_FILE`, состояние по `app.getLoginItemSettings().launchItems`;
  - реестр для сканеров читается одним вызовом `powershell.exe -EncodedCommand` (`src/util/registry.js`).

## 2. Что проверено в electron-builder 26.18.0 (по `node_modules`, `npm ci --ignore-scripts`)

| Факт | Где | Следствие |
|---|---|---|
| Portable-заглушка: `RequestExecutionLevel ${REQUEST_EXECUTION_LEVEL}`, по умолчанию `"user"` (опция `portable.requestExecutionLevel`: `user`/`highest`/`admin`) | `app-builder-lib/out/targets/nsis/NsisTarget.js:349-351`, `templates/nsis/portable.nsi` | NSIS при `user` пишет в манифест заглушки `requestedExecutionLevel level="asInvoker"`. UAC заглушка не вызывает. Задаём явно `"requestExecutionLevel": "user"`, чтобы значение не зависело от умолчаний |
| Внутренний `Game Launcher.exe`: опция `win.requestedExecutionLevel`, по умолчанию `asInvoker`; resedit меняет манифест, только если значение не `asInvoker` | `out/util/resEdit.js:28-43`, `out/winPackager.js:247` | Манифест Electron уже `asInvoker`. Задаём явно `"requestedExecutionLevel": "asInvoker"` и проверяем в CI оба exe (раздел 4.2) |
| Заглушка при каждом запуске: `RMDir /r $INSTDIR`, затем полная распаковка, затем `ExecWait` приложения, после выхода снова `RMDir /r` | `templates/nsis/portable.nsi` | **Кеша распаковки нет ни при каких опциях.** Ускорить можно только саму распаковку (раздел 6) |
| `unpackDirName`: строка - папка `%TEMP%\<строка>`; не задано - `%TEMP%\<KSUID>`, KSUID генерируется **при сборке** (одна папка на версию); `true` - `$PLUGINSDIR\app` (своя папка на каждый запуск). Значение `false`, вопреки описанию в `.d.ts`, даёт KSUID (условие `typeof === "string" \|\| !unpackDirName`) | `NsisTarget.js:352-355`, `out/targets/nsis/nsisOptions.d.ts:254-261` | См. раздел 6.2 |
| Переменные окружения для приложения: `PORTABLE_EXECUTABLE_DIR` (`$EXEDIR`), `PORTABLE_EXECUTABLE_FILE` (`$EXEPATH`), `PORTABLE_EXECUTABLE_APP_FILENAME` | `portable.nsi` | Путь к реальному файлу берём из `PORTABLE_EXECUTABLE_FILE` (раздел 5) |
| `portable.splashImage` (`.bmp`): без него заглушка тихая (`SetSilent silent`), с ним показывает картинку через `BgImage` на время распаковки | `portable.nsi`, `nsisOptions.d.ts:262-265` | Вариант против «мёртвой» паузы до первого кадра (AC-52), раздел 6 |
| Portable: payload по умолчанию 7z (LZMA2, распаковка плагином Nsis7z); `portable.useZip: true` - файлы кладёт сам NSIS (zlib, не solid); `compression: "store"` - без сжатия (`SetCompress off`) | `NsisTarget.js:76-103, 309-317, 367-376` | Три варианта скорости/размера, раздел 6 |
| `electronLanguages` удаляет лишние `locales/*.pak` (на Windows) | `out/electron/ElectronFramework.js:60-100` | Меньше распаковывать при каждом запуске |
| Для portable `latest.yml` не пишется (`isWriteUpdateInfo: !this.isPortable`) | `NsisTarget.js:431` | После удаления `nsis` и `publish` в `dist/` останутся только `GameLauncher-Portable-<v>.exe` и `win-unpacked/` |

Electron 45 (`shell/browser/browser_win.cc`): `getLoginItemSettings().launchItems` содержит только значения `Run`, у которых путь exe совпадает с `options.path` (или с текущим exe); `setLoginItemSettings({openAtLogin:true, enabled:true})` пишет значение `Run` и **удаляет** значение `StartupApproved\Run` (то есть снимает отключение из Диспетчера задач), `enabled:false` пишет «отключено» (первый байт `0x03`); `openAtLogin:false` удаляет оба значения по имени.

## 3. Решение: только portable, без установщика и автообновления

### 3.1 Что удаляется (владелец одобрил вместе с решением D5/D6)

| Путь | Почему |
|---|---|
| `src/updater.js` | Автообновление удаляется (D6) |
| `test/updater.edge.test.js` | Тесты апдейтера |
| `test/update-info.test.js` | Тесты `scripts/update-info.js` |
| `scripts/update-info.js` | Пересчёт `latest.yml`/blockmap после подписи, больше не нужен |
| `build/installer.nsh` | Макрос установщика NSIS |
| `docs/qa/auto-update.md` | Отчёт QA по удаляемой функции. Предлагается удалить; если владелец хочет историю, оставить с пометкой «устарело» (решает тимлид) |
| Секция «Автообновление» в `test/run.js` (от `// --- Автообновление (src/updater.js)` до `// ---- Жанры (D1/D2)`), `const upd = require('../src/updater')` | Тесты удаляемого модуля и `installer.nsh` |
| В `package.json`: `dependencies.electron-updater`, `overrides`, `devDependencies.js-yaml` (нужен только удаляемым скрипту и тестам), `build.publish`, `build.nsis`, цель `nsis` в `build.win.target`; в `scripts.test` вызовы `updater.edge.test.js` и `update-info.test.js` | |
| В `main.js`: всё про `updater`, `trayShowsUpdate`, `sessionEnding`/`quitInstallTried`/установка в `before-quit`, IPC `get-update-state`, `check-for-updates`, `install-update`, `set-auto-update`, ключ `autoUpdate` в `settings.json` (при чтении игнорировать, при записи не писать) | |
| В `preload.js`: `getUpdateState`, `checkForUpdates`, `installUpdate`, `setAutoUpdate`, `onUpdateStatus`, `startHidden`, `startInBigPicture` | |
| В `.github/workflows/build.yml`: job `update-info`, шаг «Verify auto-update metadata», проверка `publisherName` для `SIGNPATH_REQUIRED`, `latest.yml`/`*.blockmap` в артефактах и релизе | |

`package-lock.json` обновляет исполнитель через `npm uninstall electron-updater js-yaml` (без ручной правки).

### 3.2 Что остаётся и добавляется

- `package.json` `build`:
  ```json
  "electronLanguages": ["ru", "en-US"],
  "win": { "icon": "build/icon.ico", "requestedExecutionLevel": "asInvoker",
           "target": [{ "target": "portable", "arch": ["x64"] }] },
  "portable": { "artifactName": "GameLauncher-Portable-${version}.${ext}", "requestExecutionLevel": "user" }
  ```
  `unpackDirName`, `useZip`, `compression`, `splashImage` не задаём до замеров (раздел 6).
- Пункт «Страница релизов»: IPC `open-releases` открывает фиксированный `https://github.com/MiyakoK1m/game-launcher/releases` через `shell.openExternal` (URL в main, renderer его не передаёт). Фоновых обращений к GitHub нет (AC-32).
- Версия приложения: IPC `get-app-info` (раздел 8).

### 3.3 Последствия для CI, подписи и документов

| Файл | Изменение |
|---|---|
| `.github/workflows/build.yml`, job `build` | Шаг сборки: `npx electron-builder --win --publish never` (как сейчас). Вместо «Verify auto-update metadata» новый шаг «Verify portable»: `node scripts/check-portable.js dist <version>`: в `dist/` ровно один `*.exe` = `GameLauncher-Portable-<version>.exe`, нет `latest.yml`, `*.blockmap`, `*Setup*`; в манифесте заглушки и `dist/win-unpacked/Game Launcher.exe` есть `requestedExecutionLevel level="asInvoker"` и нет `requireAdministrator`/`highestAvailable`/`uiAccess="true"` (поиск по байтам ресурса манифеста: он хранится открытым текстом в `.rsrc`); имя файла без `setup|install|update|patch` (AC-64). Артефакт один: `GameLauncher-windows` = только этот `.exe`; его `artifact-id` идёт в SignPath (отдельный `GameLauncher-windows-exe` больше не нужен) |
| job `build`, проверка тега | Убрать проверку `publisherName` (нет апдейтера). Отказ от тегов с `-` оставить (политика «только стабильные релизы»), поправить комментарий |
| job `signing-check`, `sign` | Без изменений, кроме источника `artifact-id` |
| job `verify-signature` | Ожидается ровно 1 `.exe`, имя по шаблону `GameLauncher-Portable-*.exe` |
| job `update-info` | Удалить |
| job `release` | `needs: [build, signing-check, sign, verify-signature]`; при подписи скачивает `GameLauncher-windows-signed`, иначе `GameLauncher-windows`; проверка: ровно 1 `.exe`, имя `GameLauncher-Portable-${GITHUB_REF_NAME#v}.exe`; `files: dist/*.exe`. Тело релиза дополнить: «Скачайте файл, положите в постоянную папку (не «Загрузки»), запустите; если Windows предупреждает - см. README «Если Windows блокирует запуск»» |
| `docs/signpath-artifact-configuration.xml` | Один `<pe-file path="GameLauncher-Portable-*.exe" ...>`; комментарий про `latest.yml`/`update-info` убрать |
| `docs/release.md` | Убрать шаги установщика, `latest.yml`, «Защита репозитория... с автообновлением» переписать как «защита релизов» (угроза теперь: подменённый релиз, который пользователь скачает руками), «Известный риск: выключение Windows во время установки» и «План перехода на подпись» (часть про `publisherName`) удалить |
| `README.md`, `CODE_SIGNING.md`, `CHANGELOG.md` | tech-writer (план, T1). `CLAUDE.md` (строки «Сборка», «Модули») - только для чтения, правит тимлид с согласия владельца |

Внутренний `Game Launcher.exe` внутри portable SignPath не подписывает (подписывается только внешний файл). После распаковки он без Mark-of-the-Web, поэтому SmartScreen его не проверяет, но Smart App Control (Windows 11) проверяет каждый запускаемый exe/dll: риск R1/S2 остаётся до отдельного решения о подписи внутренних файлов.

## 4. Решение: лаунчер никогда не просит прав администратора

### 4.1 Правила

1. Оба манифеста `asInvoker` (раздел 2), проверка в CI.
2. В коде нет `runas`, `ShellExecute` exe-файлов игр через `shell.openPath`, `Start-Process -Verb RunAs`. Exe игр запускаются только `child_process.spawn` (CreateProcess): если exe требует администратора, CreateProcess возвращает `ERROR_ELEVATION_REQUIRED` (740) **без окна UAC**, и мы показываем сообщение (AC-72). `shell.openPath` для `.exe` запрещён (он вызвал бы UAC).
3. Имя файла релиза без «setup/install/update/patch» (эвристика Installer Detection; при наличии манифеста она и так не срабатывает).
4. Лаунчер не открывает сетевые порты (брандмауэр, U8/AC-69): проверено по коду - серверов нет; правило для ревью.

### 4.2 Обработка ошибок запуска (`run`)

- `spawn` вызывается с `windowsHide: false`, `detached: true`, `stdio: 'ignore'`, `env` = копия `process.env` **без** `PORTABLE_EXECUTABLE_*` (иначе Electron-игры/клиенты с electron-updater решат, что они portable).
- Main ждёт событие `'spawn'` или `'error'` (таймаут 10 с) и только потом отвечает renderer. Обработчик `'error'` вешается до `unref()`, необработанной ошибки быть не может.
- Сопоставление ошибок (чистая функция в `src/actions.js`, `describeLaunchError(err, action)`):

| Ошибка | Код результата | Текст (1-2 строки) |
|---|---|---|
| `err.code === 'EACCES'` или `err.errno === -4092` или `'UNKNOWN'` с `errno 740` (libuv переводит `ERROR_ELEVATION_REQUIRED` в `EACCES`; проверить на Windows фактический код) | `ELEVATION` | «Для этой игры нужны права администратора. Запустите её из клиента платформы или от имени администратора.» |
| `ENOENT`, файла нет (`validateAction`) | `NOT_FOUND` | «Файл игры не найден. Обновите библиотеку (Start → «Обновить библиотеку»).» |
| `EPERM`, `EBUSY` | `BLOCKED` | «Windows не дал запустить игру (файл занят или заблокирован антивирусом).» |
| URL-действие, у схемы нет обработчика: `app.getApplicationNameForProtocol(url) === ''` (проверяем до `openExternal`, иначе Windows покажет системное окно «Выберите приложение») | `NO_CLIENT` | «Не найден клиент <Steam/Epic/Ubisoft/GOG Galaxy>. Установите его и попробуйте снова.» |
| `openExternal` отклонён | `OPEN_FAILED` | «Не удалось открыть клиент платформы.» |
| Прочее | `FAILED` | «Не удалось запустить игру.» + `err.code` в журнал (`console.error`), не в UI |

- Повторный запуск той же игры в течение 60 с после успешного старта игнорируется в main (AC-11): ответ `{ ok: true, duplicate: true }`.

## 5. Решение: автозапуск привязан к реальному portable-файлу и сам перенацеливается

### 5.1 Путь

- Путь к реальному файлу: `process.env.PORTABLE_EXECUTABLE_FILE`, читается **один раз при старте** в константу `PORTABLE_FILE`, затем `PORTABLE_EXECUTABLE_FILE/_DIR/_APP_FILENAME` удаляются из `process.env` (наследование детьми, раздел 4.2).
- Признак «мы в portable»: `PORTABLE_FILE` - абсолютный путь `*.exe`, файл существует, `app.isPackaged`, `process.execPath` лежит внутри `os.tmpdir()`. Иначе (`npm start`, `win-unpacked`) portable-функции (перенацеливание, снятие пометки) выключены; ручное включение автозапуска в dev работает как сейчас (`electron.exe` + путь проекта), без тихого перенацеливания.
- Запись `Run`: имя `GameLauncher` (как сейчас), путь `PORTABLE_FILE`, аргумент `--autostart` (по нему main понимает, что это старт при входе в Windows). `--hidden` больше не пишется и при разборе игнорируется.

### 5.2 Намерение пользователя и тихое перенацеливание (Q8, AC-46…AC-50, AC-60)

Значение `Run` с кириллическим путём нельзя надёжно прочитать `reg.exe` (вывод в OEM-кодировке, см. комментарий в `src/util/registry.js`), а PowerShell для этого не используем (S4). Поэтому состояние хранится в `settings.json` (без расшифровки секретов, как `genreFetch`):

```json
"autostart": { "enabled": true, "path": "D:\\Games\\GameLauncher-Portable-0.2.0.exe", "version": "0.2.0" }
```

Алгоритм при старте (только portable, только Windows, после `whenReady`, до показа окна не блокирует - синхронные вызовы Electron быстрые):

1. Нет `autostart` в настройках (миграция с 0.1.x): ищем наши записи через `getLoginItemSettings({ path })` для кандидатов `PORTABLE_FILE` и `%LOCALAPPDATA%\Programs\Game Launcher\Game Launcher.exe` (установленная версия). Нашли запись с `name === 'GameLauncher'` - намерение `enabled: true`; иначе `enabled: false`. Записи с другим `name` для этих путей (старые под AppUserModelId) удаляем `setLoginItemSettings({ openAtLogin: false, name })`.
2. `enabled: false` - ничего не делаем.
3a. `enabled: true`, но своей записи `GameLauncher` для `PORTABLE_FILE` нет, а файл и версия те же, что в `autostart` - это выключение пользователем (реестр, настройки Windows): записываем `autostart.enabled = false`, `Run` не восстанавливаем.
3. `enabled: true`, запись `GameLauncher` для `PORTABLE_FILE` уже есть и `autostart.version === app.getVersion()` - ничего не делаем.
4. Иначе перенацеливаем, если выполнено одно из: версия текущего файла **не ниже** `autostart.version` (сравнение SemVer); файл `autostart.path` не существует. Запуск старой версии рядом с новой автозапуск не перехватывает.
5. Перенацеливание: узнать отключение в Диспетчере задач у прежней записи (`launchItems[].enabled` для `autostart.path`; не нашли - считать включённой) и записать `setLoginItemSettings({ openAtLogin: true, path: PORTABLE_FILE, args: ['--autostart'], name: 'GameLauncher', enabled: <прежнее> })`. Имя одно, значение перезаписывается: дубля не бывает (AC-50, AC-60). Отключение пользователем в Диспетчере задач сохраняется (не снимаем его молча). Затем `autostart = { enabled: true, path: PORTABLE_FILE, version }`, в состоянии для UI `retargeted: true` (renderer показывает тост «Автозапуск перенастроен на этот файл»).
5а. Ошибка чтения `getLoginItemSettings` (исключение) - не то же самое, что «записи нет»: `planAutostart` возвращает состояние без изменений (`next` = прежнее, `ops` пуст), чтобы разовый сбой не записал `enabled: false`; повторим при следующем старте.
6. Ручное включение/выключение (IPC `set-autostart`) пишет и `Run`, и `settings.autostart`. Включение пользователем передаёт `enabled: true` (явное действие снимает отключение в Диспетчере, как сейчас).

AC-47 (файл перенесён, «не молча вкл»): по решению Q8 перенацеливание тихое; видимость обеспечивает тост `retargeted`. AC-48 (файл удалён): Windows при входе не находит файл; по нашей оценке Run-элементы с отсутствующим файлом пропускаются без диалога (проверить на Windows); в README описано, как убрать запись (Диспетчер задач → Автозагрузка).

## 6. Решение: скорость старта portable

### 6.1 Варианты (оценки, не замеры; Electron 45 без лишних локалей распаковывает около 240 МБ, из них ~190 МБ - `Game Launcher.exe`)

| Вариант | Как задать | Размер файла (оценка) | Распаковка на SSD (оценка) | Минусы |
|---|---|---|---|---|
| A. 7z LZMA2 (по умолчанию) + `electronLanguages` | ничего | ~80-90 МБ | 3-6 с (LZMA2 в один поток) + 1-3 с проверка Defender новых exe/dll | Самый медленный старт |
| B. `portable.useZip: true` (NSIS zlib, по файлам) | `"portable": { "useZip": true }` | ~100-115 МБ | 1.5-3 с + Defender | Файл больше на ~25% |
| C. `compression: "store"` | `"compression": "store"` | ~240 МБ | 0.5-1.5 с на SSD, на HDD 4-8 с (чтение + запись) + Defender | Файл в 3 раза больше; Defender дольше сканирует при скачивании |

`electronLanguages: ["ru", "en-US"]` - во всех вариантах (минус ~40 МБ распаковки, ~15%).

Решение: в первой сборке вариант A; devops делает сборку трёх вариантов по ручному запуску workflow (план, D2); владелец/QA замеряет AC-51 на Windows; если A не укладывается в 15 с на SSD, переходим на B, затем C (правка `package.json` - отдельная задача). Время старта также увеличивает задержка автозагрузки Windows (Explorer откладывает элементы `Run` примерно на 10 с после входа; проверить на Windows); менять системные настройки задержки лаунчер не будет (только описание в README).

### 6.2 Папка распаковки

Оставляем умолчание (`%TEMP%\<KSUID версии>`):
- одна папка на версию, путь exe стабилен между запусками (не сбрасываются настройки Windows, привязанные к пути: графический процессор, Game Bar, уведомления);
- принудительное выключение ПК (заглушка убита до `RMDir`) не плодит копии: следующий запуск той же версии очищает и переиспользует ту же папку.

Цена: повторный запуск того же файла при работающем лаунчере (AC-28) - вторая заглушка делает `RMDir /r` и распаковку в ту же папку, где работает первый экземпляр. Занятые файлы (exe, dll, `.pak`, `app.asar`) не удаляются и не перезаписываются (в тихом режиме NSIS, по нашей оценке, пропускает ошибку записи - проверить на Windows), а незанятые удаляются. Из незанятых приложению нужен только `app.asar.unpacked/node_modules/sql.js/dist/sql-wasm.wasm` (читается при каждом скане GOG). Защита: wasm читается в память один раз при старте и передаётся в `initSqlJs({ wasmBinary })` (план, A5). `unpackDirName: true` (своя папка на запуск) отвергнут: при каждом выключении ПК с работающим лаунчером в `%TEMP%` оставалась бы копия ~240 МБ.

Уборка старых версий (AC-53): при старте (через 60 с, в фоне) main удаляет в `os.tmpdir()` папки, которые: имя - 27 символов `[0-9A-Za-z]` (KSUID); внутри есть `Game Launcher.exe` и `resources\app.asar`; не равны папке текущего `process.execPath`; изменены больше 10 минут назад. Перед удалением папка переименовывается (`<имя>.gl-old`): если переименование не удалось (файлы заняты работающим экземпляром), папку не трогаем. Не больше 5 папок за запуск, ошибки только в журнал. В собранном приложении `fs` Electron «видит» `app.asar` как каталог, поэтому уборка выполняется через `original-fs` (параметр `fsApi`, запасной вариант - обычный `fs` вне Electron); все операции (readdir/lstat/stat/rename/rm) идут через него.

### 6.3 Без «мёртвого» экрана (AC-52)

- Окно создаётся сразу полноэкранным на основном мониторе с `backgroundColor: '#0f1115'` и показывается по `ready-to-show` (как сейчас): белой вспышки нет.
- Пауза распаковки (до запуска Electron) закрывается только `portable.splashImage` (BMP). `BgImage` показывает картинку в фоновом окне заглушки; растягивание на весь экран и вид на 4K не проверены. Это опциональная задача (план, A7) после замеров; если картинка выглядит плохо, splash не включаем.

## 7. Решение: окно «поверх всего» и уступка играм

### 7.1 Политика окна (чистый модуль `src/window-policy.js` - автомат состояний, тестируется без Electron; main только применяет команды)

Состояния: `home` (Big Picture открыт, лаунчер на переднем плане), `launching` (запрошен запуск/установка/открытие внешнего), `away` (на переднем плане другое окно), `normal` (обычный режим).

| Событие | Действие |
|---|---|
| Старт (любой способ) | Bounds основного монитора (`screen.getPrimaryDisplay().bounds`, Q5) → `setFullScreen(true)` → `show()` → `focus()`; renderer открывает Big Picture (D1) |
| Окно получило фокус в Big Picture | Если состояние было не `home` или окно было свёрнуто нами: `fullscreen` (компенсирует пропущенные `displayChange`/`leaveFullscreen`/`resume`, пока шла игра или окно было свёрнуто; `goFullscreen` в main идемпотентен: окно уже в fullscreen на основном мониторе с теми же bounds - ничего не делает, мерцания нет) → `setAlwaysOnTop(true, 'screen-saver')` → `home` |
| Окно потеряло фокус (`blur`) | `setAlwaysOnTop(false)` сразу → `away`. Видимое окно, забравшее фокус, никогда не остаётся под нами |
| Любое внешнее действие из лаунчера (`run`: launch/install/store/folder, `open-releases`, `open-help`, вход Epic) | До действия `setAlwaysOnTop(false)` → `launching`. Окно **не** сворачиваем: когда игра закроется, Windows активирует следующее окно по Z-порядку - это будем мы, если сверху не осталось клиента платформы (AC-16, AC-17) |
| Внешнее действие не игровое (store, folder, releases, help) и за 3 с окно не потеряло фокус | `minimize()` (браузер/проводник открылся под нами без фокуса) |
| Запуск игры: за 15 с окно не потеряло фокус | Renderer показывает в оверлее «Игра не появилась? A - свернуть лаунчер» (IPC `minimize-window`) |
| Прямой exe игры завершился (`'exit'` ребёнка), процесс жил ≥ 30 с, окно не в фокусе | Вернуть на передний план: `restore()` → `setAlwaysOnTop(true,'screen-saver')` → `show()` → `focus()`; если фокус не получен - `flashFrame(true)`. Жил < 30 с - считаем загрузчиком (или клиентом GOG Galaxy) и ничего не делаем |
| Старт с `--autostart`: первые 60 с после показа или до первого внешнего действия, окно потеряло фокус не по нашей команде | Вернуть фокус (как строкой выше), правило повторов заменено в ADR 0003, 5.2.1 (до 6 попыток). Защита от окон автозагрузки Steam/Discord/OneDrive (R2, AC-2) |
| `second-instance` | Если аргументы содержат `--autostart` и окно не в фокусе в состоянии `away`/`launching` - ничего (AC-29). Иначе показать, вернуть fullscreen, фокус, Big Picture (AC-28). Chromium в процессе второго экземпляра разрешает первому взять передний план (`AllowSetForegroundWindow`), поэтому здесь фокус надёжен |
| Окно вышло из fullscreen, а Big Picture ещё включён (`leave-full-screen` при выключении ТВ или смене дисплея) | Не выход пользователя: `fullscreen` сразу и ещё раз через 1,5 с; renderer не уведомляем, Big Picture остаётся. Осознанный выход (меню «Обычный режим», F11, ✕) идёт через `set-fullscreen(false)`: событие `mode{bigPicture:false}` применяется раньше самого `leave-full-screen`, поэтому в обычном режиме fullscreen не возвращается |
| Запуск игры (`game`): за 20 с окно не потеряло фокус и осталось в `launching` (например, оверлей закрыт кнопкой B) | `topmost(true)`, `home`; renderer получает `gameState` `timeout` для этой игры и сразу показывает подсказку «Игра не появилась? A - свернуть лаунчер»; main освобождает ключ повтора (`onGameReturned`) |
| Прямой exe завершился с кодом != 0 или по сигналу, пока оверлей ждёт эту игру | `game-state` `exited` несёт `code` и `signal`; renderer показывает «Игра завершилась с ошибкой (код N).» |
| `powerMonitor` `resume` / `unlock-screen`, `screen` `display-added/removed/metrics-changed` | Если окно видимо и в Big Picture: вернуть bounds основного монитора и fullscreen; фокус только если окно было в `home` (AC-24, AC-39). Исключения: игра, запущенная из лаунчера, на экране (`away` после `launching`) и окно свёрнуто - тогда окно не трогаем (то же для повторного входа в fullscreen); в main `goFullscreen` ничего не делает для свёрнутого окна |
| Переход в обычный режим / из трея | `setAlwaysOnTop(false)`, `normal` |

Уровень `screen-saver`: на Windows любой уровень, кроме `normal`, даёт `HWND_TOPMOST`; уровень выбираем для единообразия. Topmost нужен против окон, которые чужие программы показывают без активации (поверх Z-порядка, но без фокуса); от окон, забирающих фокус, защищает только правило `blur` + «вернуть фокус при автозапуске». Уведомления Windows и Xbox Game Bar остаются выше нас (системные).

Ввод с геймпада вне фокуса не обрабатывается (как сейчас, `document.hasFocus()`, AC-13). Опрос геймпада при свёрнутом окне останавливается (`requestAnimationFrame` не идёт): возврат кнопкой Guide/Home из игры не обещаем; способы возврата - закрыть игру, Alt+Tab, повторный запуск файла/ярлыка, трей.

### 7.2 Закрытие и трей

Без изменений по смыслу (AC-42…AC-45): крестик/Alt+F4 при работающем автозапуске - в трей. Меню трея: «Открыть» (= Big Picture на весь экран), «Выход». Пункты «Big Picture» и обновления удаляются.

## 8. Решение: GOG Galaxy (Q12, AC-68)

- `goggalaxy://openGameView/gog_<id>` только открывает страницу игры, запустить игру им нельзя. Запуск через клиент: `GalaxyClient.exe /command=runGame /gameId=<id> /path="<папка игры>"` (так ярлыки запускают игры через Galaxy, см. форум GOG; так же делают сторонние лаунчеры).
- Путь клиента: сканер читает `HKLM\SOFTWARE\WOW6432Node\GOG.com\GalaxyClient\paths` значение `client` + `GalaxyClient.exe` (добавить в общий скрипт `src/util/registry.js`; проверить имя значения на Windows).
- Новый тип действия `{ type: 'client', exe, args, cwd }`, только для GOG: `validateAction` требует, чтобы `exe` имел имя `GalaxyClient.exe` и совпадал с путём клиента из последнего скана, `gameId` - только цифры, `path` - существующая папка игры из библиотеки; `args` собирает main, не renderer.
- GOG: если Galaxy установлен и папка игры известна - `launch` = `client`, `launchExeFallback` = прямой exe (кнопка «Запустить напрямую (exe)» на экране игры, как у Epic: `pickAction` разрешает `launchExe` для GOG); Galaxy не найден - прямой exe, как сейчас.
- Процесс `GalaxyClient.exe` передаёт команду уже запущенному клиенту и завершается: правило «exit < 30 с - ничего не делаем» (7.1) обязательно. Риск: холодный старт Galaxy 5-15 с и окно клиента/вход в аккаунт поверх игры; если владельцу не понравится, вернуть прямой exe по умолчанию одной строкой в сканере.

## 9. Решение: снятие пометки «из интернета» (Q9, AC-54…AC-57)

- Только по кнопке в настройках обычного режима (решение владельца; в меню Big Picture пункта нет). Только файл `PORTABLE_FILE` (раздел 5.1); путь из renderer не принимается.
- Состояние: чтение потока `<PORTABLE_FILE>:Zone.Identifier` через `fs.readFileSync` (NTFS ADS); нет потока - «Пометки нет»; есть - `ZoneId` (3 = интернет).
- Снятие: `fs.unlinkSync('<PORTABLE_FILE>:Zone.Identifier')` (удаляет только поток, не файл; проверить на Windows). Без PowerShell (`Unblock-File` не используем, S4). Без прав администратора: файл пользователя. Ошибки: `ENOENT` → «Пометки уже нет», `EACCES/EPERM` → «Нет доступа к файлу: переместите его в свою папку (например, Документы\\Games)», прочее → «Не удалось снять пометку. Свойства файла → Разблокировать».
- Ошибка чтения потока, кроме `ENOENT`/`ENOTDIR` (например, `EACCES`), трактуется как «помечен» (`marked: true`), чтобы кнопку «Снять» можно было нажать и увидеть причину.
- Что это даёт: при следующих запусках (в том числе из автозапуска) нет SmartScreen и окна «Предупреждение системы безопасности» для неподписанного файла. Не даёт: обход Smart App Control и эвристик Defender (только подпись, R1).

## 10. Контракт `window.api` (main ↔ renderer; поток A реализует, поток B использует против заглушки)

Удаляются: `getUpdateState`, `checkForUpdates`, `installUpdate`, `setAutoUpdate`, `onUpdateStatus`, `startHidden`, `startInBigPicture`. Без изменений: `getState`, `scan`, `saveSettings`, `epicLogin`, `epicLogout`, `openHelp`, `setFullScreen`, `getGenresState`, `setGenreFetch`, `clearGenreCache`, `onGenresProgress`, `onGenresUpdated`, `isWindowVisible`, `onWindowShown`, `quitApp`, `onEnterBigPicture`, `onLeaveFullScreen`, `onProgress`.

```js
// Изменённые
run({ key, kind })            // kind: 'launch'|'launchExe'|'install'|'folder'|'store'
  // -> { ok: true, duplicate?: true }
  // -> { ok: false, code: 'ELEVATION'|'NOT_FOUND'|'BLOCKED'|'NO_CLIENT'|'OPEN_FAILED'|'FAILED'|'INVALID', message: string }
  // Отказ (throw) только на невалидный запрос от чужого отправителя. Ожидаемые ошибки - объектом.
getAutostart()                // -> { supported, portable, enabled, blockedBySystem, retargeted }
setAutostart({ enabled })     // -> то же; поле hidden, если пришло, игнорируется (валидатор требует только boolean enabled)

// Новые
getAppInfo()                  // -> { version: '0.2.0', portable: boolean }
openReleases()                // -> true; открывает фиксированный URL релизов
getUnblockState()             // -> { supported: boolean, marked: boolean, zoneId: number|null }
unblockSelf()                 // -> { ok: true } | { ok: false, message }
minimizeWindow()              // -> true
onGameState(cb)               // cb({ key, state: 'launching'|'started'|'away'|'returned'|'exited', code?, message? })
                              //  started: действие выполнено; away: окно потеряло фокус после запуска; returned: окно снова в фокусе;
                              //  exited: прямой exe завершился (с exitCode), только для kind launch/launchExe
```

`install` игрой не считается: main не шлёт для него `game-state`, не ведёт «Недавние» и не блокирует повтор на 60 с (только защита от двойного нажатия, пока идёт запрос); для автомата это внешнее действие вида `install` (как `store`: через 3 с без смены фокуса окно сворачивается).

`duplicate`: ключ игры освобождается при `exit` прямого exe и по `returned` для запусков через URL/клиент (`steam://`, Galaxy); живой прямой exe по `returned` не освобождается. Renderer на `duplicate` скрывает оверлей и показывает тост «Игра уже запускается». Кнопка Guide/Home при открытом оверлее запуска или ошибки игнорируется. После `returned` поиск в Big Picture закрывается (запрос и фильтры не сохраняются), открываются «Недавние» с фокусом на вернувшейся игре (AC-19 приоритетнее AC-16 для поиска; карточка игры и меню сохраняются).

Переход в Big Picture при старте делает renderer безусловно (D1). Main при показе из трея/второго экземпляра шлёт `enter-big-picture` (как сейчас).

## 11. Миграция с установленной версии (AC-59…AC-63)

- Данные: оба варианта используют `app.getPath('userData')` = `%APPDATA%\Game Launcher` (`productName` не меняется) - настройки, кеши и секреты `safeStorage` (DPAPI того же пользователя) читаются без повторного ввода (AC-59).
- Один экземпляр: блокировка `requestSingleInstanceLock` у Electron привязана к каталогу userData, поэтому установленная и portable, а также две версии portable, не работают одновременно (AC-30, AC-62; проверить на Windows).
- Автозапуск: раздел 5.2, шаг 1 (запись установленной версии перенацеливается на portable, старые значения под AppUserModelId удаляются).
- Ключ `autoUpdate` и `autostartHidden` в `settings.json` игнорируются и не переписываются (при следующем сохранении исчезают).
- Ярлыки и деинсталлятор установленной версии лаунчер не трогает (вне нашей папки): в README «Как перейти с установленной версии»: удалить через «Параметры → Приложения» (данные в `%APPDATA%` не удаляются деинсталлятором electron-builder по умолчанию - проверить на Windows), затем включить автозапуск в portable.
- Старая установленная версия, проверяя GitHub после выхода релиза без `latest.yml`, получит `ERR_UPDATER_CHANNEL_FILE_NOT_FOUND`; её `src/updater.js` уже показывает это мягко («В последнем релизе нет файла обновления», без тоста в фоне). Пугающей ошибки нет (AC-63).

## 12. Последствия

Плюсы: один артефакт, проще CI и подпись (1 файл); нет фоновых запросов к GitHub и самоустановки; права администратора не запрашиваются нигде; ошибки запуска понятны и не роняют main.

Минусы и риски:

| ID | Риск | Что делаем |
|---|---|---|
| R1 | Без подписи SmartScreen/Smart App Control/эвристики Defender полностью не убрать; при каждой новой версии новый хэш, а внутренний exe не подписан даже после SignPath | Снятие пометки (раздел 9), README, подпись SignPath (Q6) |
| R2 | Foreground lock при входе: окно может не получить фокус | Правило «вернуть фокус» при `--autostart` (7.1), замер AC-2/AC-6 |
| R7 | Старт portable медленнее установленной версии | Варианты A/B/C (раздел 6), замер AC-51 |
| R10 | Повторный запуск файла при работающем лаунчере распаковывает в ту же папку | wasm в памяти, проверка AC-28 на Windows; если ломается - `unpackDirName: true` + уборка `ns*.tmp` |
| R11 | Galaxy запускается медленно и может показать своё окно поверх игры | Прямой exe как запасной вариант; переключение по умолчанию одной строкой |
| R12 | Чтение реестра сканерами через `powershell.exe -EncodedCommand` - типичный признак для эвристик Defender/EDR (S4) | Не меняем в этой фиче; если QA увидит срабатывания на чистой Windows - отдельная задача (переход на `reg.exe export` в UTF-16) |
| R13 | Приложение `getApplicationNameForProtocol` может вернуть имя даже для «сломанного» обработчика | Ошибка `openExternal` всё равно ловится (`OPEN_FAILED`) |
| R14 | Тихое перенацеливание автозапуска при запуске другой копии той же версии из другой папки | Последний запущенный файл становится автозапуском; описано в README |
