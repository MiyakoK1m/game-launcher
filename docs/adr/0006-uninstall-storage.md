# ADR 0006: удаление игр и место на дисках

Дата: 2026-12-26. Спека: `docs/specs/uninstall-storage.md`.

## Решение
Два новых модуля без Electron, зависимости передаются параметрами; в `main.js` только подключение и IPC. `src/actions.js` и сканеры не меняются (их параллельно правит задача об установке игр).

### `src/uninstall.js`
- `planUninstall(game, ctx)` -> `{ method, title, text, confirm, ... }`. `method`: `steam | ubisoft | epic | installer | settings | trash | unavailable`. Решение принимается заново при каждом вызове.
- Выполняется только подтверждённое. `getPlan` запоминает отпечаток плана (`method`, `dir` и его раскрытый путь, `url`, `file`, `args`) и отдаёт одноразовый случайный `token` (не больше 20 в памяти). `uninstallGame({key, token})` строит план заново; нет токена или отпечаток другой: `{ ok:false, code:'PLAN_CHANGED' }`, ничего не делается, renderer показывает новый план. Перед `trashItem` папка ещё раз сверяется с подтверждённой.
- Склеенная запись может нести id неустановленной копии: для Steam и Ubisoft номер берётся из `launch.url`; для GOG папка из реестра должна совпасть с `game.installPath`; для EA и Battle.net `DisplayName` и `Publisher` записи должны совпасть с названием и платформой (правило `src/scanners/others.js`).
- Ссылки собираются из id, проверенного `^\d+$`; постоянные: `com.epicgames.launcher://store/library`, `ms-settings:appsfeatures`.
- Команда деинсталлятора не хранится в кеше библиотеки (его может изменить любая программа пользователя): в момент удаления она читается из HKLM. HKCU не используется, потому что туда пишут без прав администратора.
  - GOG: `HKLM\SOFTWARE\(WOW6432Node\)GOG.com\Games\<id>\path` + `unins000.exe`, обычный файл строго внутри папки, на локальном диске; запускается раскрытый путь.
  - EA, Battle.net: `UninstallString` записи `Uninstall\<key>`, разобранный на exe и аргументы. Только абсолютный путь на локальном диске, `.exe`, существующий файл; интерпретаторы (`cmd`, `powershell`, `wscript`, `cscript`, `mshta`, `rundll32`, `msiexec` и т. п.) отклоняются -> `settings`.
- Запуск деинсталлятора: PowerShell `Start-Process` (ShellExecute, поэтому UAC работает; `spawn` вернул бы ошибку 740). Имя и аргументы передаются как base64 UTF-8 внутри `-EncodedCommand`, текст команды из них не собирается. ERROR_CANCELLED (1223) -> `CANCELLED`.
- Защищённые папки, игры магазинов, незавершённые загрузки и записи Windows сравниваются с папкой игры как записаны и после раскрытия ссылок. Если защищённый путь проверить не удалось, удаление запрещено.
- Корзина: `shell.trashItem`. Electron прерывает операцию, если объект нельзя поместить в Корзину. Проверки AC-4 делаются по `lstat` и `realpath` прямо перед вызовом. Выбранные папки, `extraDirs`, папки лаунчера и личные папки (`app.getPath` documents, downloads, desktop, pictures, music, videos и `%OneDrive%`) сравниваются и в раскрытом виде. Если путь другой игры проверить не удалось (кроме `ENOENT`/`ENOTDIR`), удаление запрещено.
- Epic без лаунчера: манифест из `.egstore` читается с диска, `appName` должен совпасть с id, exe - обычный файл.
- ПК: игра числится в Windows, если внутри её папки лежит `InstallLocation`, exe из `UninstallString` или `DisplayIcon`. Не прочитаны ветки HKLM: `unavailable`.

### `src/storage.js`
- Диски: один вызов PowerShell `Win32_LogicalDisk` (DriveType=3): DeviceID, VolumeName, Size, FreeSpace; таймаут 15 с.
- Размер: `game.size`, иначе обход папки через `createDiskGuard` (`src/pc/disk.js`): без ссылок, с таймаутами, с отменой, с лимитом записей (при превышении размер помечается «не меньше»). Итоги хранятся в памяти процесса; ключ - нормализованный путь. Неполный размер считается заново после `stopStorage`; посчитанное для игры, переставшей быть установленной, забывается. Одновременные `getStorage` делят один запрос дисков.
- Одинаковые пути считаются один раз; вложенная папка другой игры не прибавляется к диску дважды.

### IPC
| Метод `window.api` | Канал | Ответ |
|---|---|---|
| `getUninstallPlan({key})` | `get-uninstall-plan` | `{ ok, method, title, text, confirm, token }` (`token` только при `confirm`) или `{ ok:false, code, message }`; `confirm: null` у `unavailable` |
| `uninstallGame({key, token})` | `uninstall-game` | `{ ok, method, message }` или `{ ok:false, code, message }` |
| `getStorage()` | `get-storage` | `{ drives:[{ id, label, total, free, games, other }], drivesError, games:[{ key, title, platform, drive, size, state }], total, scanning }`, `state`: `known | counting | unknown | partial` |
| `stopStorage()` | `stop-storage` | `true` |
| `onStorage(cb)` | событие `storage-updated` | тот же объект, что у `getStorage`, не чаще 2 раз в секунду |

### Обновление библиотеки
После Корзины: `pc.rescanAll()` / фоновый скан сразу. После магазина или деинсталлятора ключ попадает в ожидающие; при фокусе окна запускается фоновый скан, не чаще раза в 15 с, ещё один через 15 с после фокуса, не дольше 30 минут, до исчезновения признака «установлена».

## Отклонено
- Удалять папки игр магазинов самим: ломает учёт магазина.
- `fs.rm`: безвозвратно.
- Команда удаления в Epic: официально не описана; Playnite тоже открывает библиотеку Epic.
