# План: консольный режим, только portable

Спецификация: `docs/specs/console-mode.md` (AC-1…AC-72, решения владельца в конце). Архитектура: `docs/adr/0002-console-mode-portable.md` (дальше «ADR», разделы указаны как ADR 5.2 и т.п.).

Исполнители: `desktop-developer` (два параллельных потока A и B), `devops-engineer`, `tech-writer`, `qa-engineer`, `code-reviewer`, `security-auditor`. Отдельный дизайн не нужен: новые экраны маленькие, тексты заданы ниже и в ADR 4.2/9; если тимлид захочет макет оверлея запуска - короткая задача `ui-ux-designer` до B3.

## Правила владения файлами

| Файлы | Владелец | Примечание |
|---|---|---|
| `main.js`, `preload.js`, `src/**` (в т.ч. новые `src/window-policy.js`, `src/portable.js`), `package.json`, `package-lock.json`, `build/**`, `test/run.js`, `test/helpers/main-harness.js`, `test/main.genres.test.js`, новые `test/*.test.js` потока A | поток A (A1 → A7 строго по очереди, один исполнитель) | Контракт `window.api` - ADR 10, менять только через тимлида |
| `renderer/**`, `test/ui_bigpicture.py`, `test/ui_settings.py`, `test/ui_search*.py` (только заглушка `window.api`) | поток B (B1 → B3 по очереди, второй исполнитель) | Работает против заглушки по ADR 10, не ждёт A |
| `.github/workflows/build.yml`, `docs/signpath-artifact-configuration.xml`, `docs/release.md`, новый `scripts/check-portable.js` | devops (D1, D2) | |
| `README.md`, `CODE_SIGNING.md`, `CHANGELOG.md` | tech-writer (T1) | `CLAUDE.md` только для чтения: строки «Сборка» и «Модули» правит тимлид с согласия владельца |
| `docs/qa/console-mode.md` (новый), новые UI-сценарии | qa-engineer | |

## Удаляемые файлы (удаление одобрено владельцем вместе с решением убрать установщик и автообновление)

| Файл | Задача |
|---|---|
| `src/updater.js` | A1 |
| `test/updater.edge.test.js` | A1 |
| `test/update-info.test.js` | A1 |
| `scripts/update-info.js` | A1 |
| `build/installer.nsh` | A1 |
| `docs/qa/auto-update.md` | T1 (или оставить с пометкой «устарело» - решает тимлид) |
| Частично: секция «Автообновление» в `test/run.js`, job `update-info` и шаг «Verify auto-update metadata» в `build.yml`, `<pe-file GameLauncher-Setup-*>` в SignPath-конфигурации | A1, D1 |

## Задачи

| ID | Исполнитель | Задача | Файлы | Зависит от | Критерий готовности |
|---|---|---|---|---|---|
| A1 | desktop-developer (A) | Удалить установщик и автообновление по ADR 3.1: файлы из таблицы выше; `package.json` по ADR 3.2 (portable x64 только, `win.requestedExecutionLevel: "asInvoker"`, `portable.requestExecutionLevel: "user"`, `electronLanguages: ["ru","en-US"]`, без `publish`/`nsis`/`overrides`); `npm uninstall electron-updater js-yaml`; из `main.js`/`preload.js` всё про апдейтер, `autoUpdate`; трей: «Открыть», «Выход»; IPC `get-app-info`, `open-releases` (ADR 10). Тест в `test/run.js`: в `package.json` нет `nsis`/`publish`/`electron-updater`, есть оба уровня прав | см. слева | - | `npm test` зелёный; `grep -ri "updater\|latest.yml\|installer.nsh" main.js preload.js src package.json` пусто; `npx electron-builder --win --dir` (или CI) даёт `win-unpacked` без `app-update.yml`. AC-32, AC-33 (main-часть) |
| A2 | desktop-developer (A) | Автозапуск по ADR 5: `PORTABLE_FILE` читается один раз и `PORTABLE_EXECUTABLE_*` удаляются из `process.env`; аргумент `--autostart` вместо `--hidden`; `settings.autostart {enabled,path,version}`; миграция (кандидаты: текущий файл и `%LOCALAPPDATA%\Programs\Game Launcher\Game Launcher.exe`, удаление записей под AppUserModelId); тихое перенацеливание с проверкой версии (SemVer, не ниже) и сохранением отключения из Диспетчера задач (`enabled` прежней записи); в dev (`process.defaultApp`) перенацеливания нет; `get-autostart` → `retargeted`; `set-autostart({enabled})`. Логика решений - чистые функции в `src/autostart.js` | `src/autostart.js`, `main.js`, `preload.js`, `test/run.js`, `test/helpers/main-harness.js` | A1 | Тесты чистой логики: миграция, перенацеливание, старая версия не перехватывает, удалённый файл → перенацеливание, отключено в Диспетчере → остаётся отключено, dev → без записи. AC-46, AC-47 (тост), AC-49, AC-50, AC-60, AC-67 |
| A3 | desktop-developer (A) | Окно по ADR 7: модуль `src/window-policy.js` (автомат `home/launching/away/normal`, команды для main), применение в `main.js`: старт fullscreen на основном мониторе, topmost по `focus`/`blur`, удержание фокуса 60 с при `--autostart` (3 попытки), `second-instance` с правилом AC-29, `powerMonitor` `resume`/`unlock-screen`, `screen` события; IPC `minimize-window`; удалить `--hidden`, `pendingFullScreen` для скрытого старта | `src/window-policy.js`, `main.js`, `preload.js`, `test/window-policy.test.js` (новый), `test/helpers/main-harness.js` (заглушки `setAlwaysOnTop`, `minimize`, `isFocused`, `flashFrame`, `screen`, `powerMonitor`), `package.json` (`scripts.test`) | A2 | Таблица ADR 7.1 покрыта тестами автомата (каждая строка - тест). AC-1, AC-2, AC-12, AC-24, AC-28, AC-29, AC-38, AC-39, AC-41, AC-43 (ручная часть - QA на Windows) |
| A4 | desktop-developer (A) | Запуск игр по ADR 4.2: `run` возвращает `{ok,…}`/`{ok:false,code,message}`; `spawn` с `env` без `PORTABLE_EXECUTABLE_*`, ожидание `spawn`/`error` (10 с); `describeLaunchError` в `src/actions.js`; `getApplicationNameForProtocol` до `openExternal` (`NO_CLIENT`); защита от повтора 60 с; события `game-state` (`started/away/returned/exited`); для внешних действий - команды автомата (снять topmost, свернуть через 3 с для store/folder/releases/help); возврат при `exit` ≥ 30 с; запрет `shell.openPath` для `.exe` (тест) | `main.js`, `preload.js`, `src/actions.js`, `src/window-policy.js`, `test/run.js`, `test/window-policy.test.js` | A3 | Тесты: каждая строка таблицы ошибок ADR 4.2 (подделанный `spawn`, который эмитит `error` с `EACCES`, `ENOENT`, `EPERM`, `UNKNOWN`+`errno 740`); main не падает и не показывает диалог; повтор < 60 с → `duplicate`; `env` ребёнка без `PORTABLE_*`. AC-10 (main-часть), AC-11, AC-15, AC-16, AC-17, AC-72 |
| A5 | desktop-developer (A) | GOG через Galaxy по ADR 8: путь клиента из реестра (`src/util/registry.js`), действие `client` с проверками в `validateAction`, `launchExeFallback` для GOG, `pickAction` разрешает `launchExe` для GOG; `sql-wasm.wasm` читается один раз и передаётся `wasmBinary` (ADR 6.2) | `src/scanners/gog.js`, `src/util/registry.js`, `src/actions.js`, `test/run.js` | A4 | Тесты: Galaxy есть → `client` c `args` `['/command=runGame','/gameId=<id>','/path=<dir>']`; нет → exe; `validateAction` отвергает чужой exe, не-цифровой id, несуществующую папку; скан GOG проходит, если wasm-файл удалён после старта. AC-68 |
| A6 | desktop-developer (A) | Portable-сервис: `src/portable.js` - признак portable (ADR 5.1), `Zone.Identifier` (чтение/снятие, ADR 9), IPC `get-unblock-state`, `unblock-self`; уборка старых папок распаковки (ADR 6.2: KSUID-имя, состав, не текущая, старше 10 мин, переименование как проверка занятости, ≤ 5 за запуск, через 60 с после старта) | `src/portable.js`, `main.js`, `preload.js`, `test/portable.test.js` (новый), `package.json` (`scripts.test`) | A5 | Тесты на временной папке: удаляется только подходящая папка, текущая и «молодая» не трогаются, неудачное переименование → не удаляем; путь из renderer не принимается; на не-Windows `supported:false`. AC-53, AC-56 (main-часть) |
| A7 | desktop-developer (A) | По итогам замеров D2/Q2: выбрать вариант скорости (ADR 6.1) в `package.json`; опционально `portable.splashImage` (`build/splash.bmp`, тёмный фон, логотип по центру, 1920x1080) | `package.json`, `build/splash.bmp` | D2 + замеры QA | Владелец/QA подтвердили AC-51 (≤ 15 с на SSD) и AC-52; если splash выглядит плохо на 4K - не включаем |
| B1 | desktop-developer (B) | Настройки обычного режима: убрать блок «Обновления», кнопку-бейдж обновления, «Запускать свёрнутым»; автозапуск - один переключатель + подсказка portable + `blockedBySystem` (AC-67) + тост при `retargeted` («Автозапуск перенастроен на этот файл»); блок «О программе»: версия (`getAppInfo`), кнопка «Страница релизов» (`openReleases`); блок «Пометка Windows»: состояние (`getUnblockState`: «Файл помечен как скачанный из интернета» / «Пометки нет»), кнопка «Снять пометку» (`unblockSelf`), результат одной строкой; блок скрыт, если `supported:false` | `renderer/app.js`, `renderer/index.html` (`#settings`, бейдж в topbar), `renderer/styles.css`, заглушки в `test/ui_settings.py` | - (контракт ADR 10) | Playwright с заглушкой: нет элементов обновления; версия видна; кнопки вызывают нужные методы; тексты ошибок `unblockSelf` показываются. AC-33, AC-34, AC-56, AC-67 |
| B2 | desktop-developer (B) | Big Picture всегда: вход в BP при загрузке без условий (удалить `bpOnStart`, `startHidden`, `startInBigPicture`); B/Esc на экране библиотеки ничего не делают, Back не выходит (выход: меню «Обычный режим», F11, кнопка мышью; AC-20, AC-22); меню BP: «Обновить библиотеку», «Обычный режим», «Запуск с Windows» (только `enabled`), «Страница релизов», «Свернуть лаунчер», «Закрыть лаунчер» (без «Обновить до», «Big Picture при запуске»); подсказка «Нажмите любую кнопку геймпада» до первого нажатия, значок геймпада, «Геймпад не поддерживается: подключите Xbox-совместимый (XInput) или включите Steam Input» для `mapping !== 'standard'`, подсказки клавиатуры без геймпада; фокус на последней запущенной игре во вкладке «Недавние»; скан в фоне не сбрасывает вкладку и фокус | `renderer/bigpicture.js`, `renderer/bigpicture.css`, `renderer/index.html` (`#bp`), `test/ui_bigpicture.py` | B1 | Playwright: старт сразу в BP при любом старом `bpOnStart`; B/Esc/Back на библиотеке не выходят; пункты меню по списку; подсказки и сообщение о раскладке. AC-3, AC-5, AC-7, AC-8, AC-9, AC-20…AC-23, AC-35…AC-37 |
| B3 | desktop-developer (B) | Запуск из BP: оверлей «Запускается… <игра>» не позже 1 с после нажатия; повторное A/X по той же игре до ответа не шлёт второй `run`; при `ok:false` - окно ошибки 1-2 строки (`message`), закрывается A или B; через 15 с без `away` - строка «Игра не появилась? A - свернуть лаунчер» (`minimizeWindow`); `game-state`: `away` - скрыть оверлей; `returned` - обновить «Недавние» (игра первой), фокус на ней, зажатые кнопки не считаются нажатием (уже есть `bp.blurred`); обычный режим: тост с `message` вместо текста исключения | `renderer/bigpicture.js`, `renderer/app.js` (`run`), `renderer/bigpicture.css`, `test/ui_bigpicture.py` | B2 | Playwright с заглушкой `run`/`onGameState`: оверлей, повтор, ошибка с `ELEVATION` и `NO_CLIENT`, закрытие A/B, возврат с обновлением «Недавних». AC-10, AC-11, AC-15, AC-18, AC-19, AC-72 (UI) |
| D1 | devops-engineer | CI по ADR 3.3: шаг «Verify portable» (`scripts/check-portable.js`: один exe с правильным именем, нет `latest.yml`/blockmap/Setup, `asInvoker` в обоих манифестах, нет `requireAdministrator`/`highestAvailable`/`uiAccess="true"`, имя без setup/install/update/patch); один артефакт `GameLauncher-windows` (только exe, его id - в SignPath); удалить job `update-info` и проверку `publisherName`; `verify-signature` на 1 файл; `release` - 1 exe, имя по тегу, тело релиза с подсказкой про «Если Windows блокирует запуск»; SignPath-конфигурация на один файл; `docs/release.md` переписать | `.github/workflows/build.yml`, `scripts/check-portable.js`, `docs/signpath-artifact-configuration.xml`, `docs/release.md` | A1 (`package.json`) | Запуск workflow на ветке/`workflow_dispatch` зелёный; в артефакте ровно `GameLauncher-Portable-<v>.exe`; `check-portable.js` падает на подложенном манифесте с `requireAdministrator` (локальный тест скрипта); actionlint/yaml без ошибок. AC-64 |
| D2 | devops-engineer | Сборки для замера скорости: вход `variant` у `workflow_dispatch` (`default`/`zip`/`store`), передаётся в electron-builder через `-c.portable.useZip=true` или `-c.compression=store`; артефакт `GameLauncher-windows-<variant>`; на тегах всегда `default` (или выбранный в A7) | `.github/workflows/build.yml` | D1 | Три артефакта собираются; размер каждого записан в `docs/release.md` (раздел «Варианты сборки») |
| T1 | tech-writer | README: убрать установщик и автообновление; новые разделы «Куда положить файл» (своя папка, не «Загрузки», не Program Files), «Запуск с Windows и консольный режим» (Big Picture всегда, поверх всего, как выйти, автозапуск сам перенастраивается на новый файл, Диспетчер задач), «Как обновить вручную» (страница релизов, закрыть, заменить файл, запустить новый; старый удалить), «Если Windows блокирует запуск» (SmartScreen «Подробнее → Выполнить в любом случае», «Снять пометку» в настройках или «Свойства → Разблокировать», Smart App Control, карантин Defender и заявка в Microsoft, почему не нужны права администратора, что делать, если игре нужны права), «Как перейти с установленной версии», «Автовход в Windows» (настройка ОС, Q7), задержка автозагрузки Windows; `CODE_SIGNING.md`: нет обращений к GitHub за обновлениями, подписывается один файл, удаление = удалить файл и `%APPDATA%\Game Launcher`, снятие Zone.Identifier только с собственного файла по кнопке; `CHANGELOG.md`; удалить `docs/qa/auto-update.md` (по решению тимлида) | `README.md`, `CODE_SIGNING.md`, `CHANGELOG.md` | A6, B3, D1 (финальные тексты UI и имена пунктов) | Названия пунктов совпадают с UI; нет упоминаний Setup, `latest.yml`, «Проверять обновления», «Запускать свёрнутым», `--hidden`. AC-48 (инструкция), AC-54, AC-57, AC-61, AC-71 |
| Q1 | qa-engineer | Автотесты: `npm test`, Playwright BP и настройки по AC из B1-B3; отчёт | `docs/qa/console-mode.md`, `test/ui_*.py` | A6, B3 | Все автоматизируемые AC зелёные; список того, что проверено только на Windows |
| Q2 | qa-engineer + владелец (Windows) | Ручная проверка на Windows по чек-листу ниже, замеры AC-51 для вариантов D2 | `docs/qa/console-mode.md` | D2, Q1 | Чек-лист пройден; замеры записаны; решение по A7 |
| S1 | security-auditor | Аудит: `spawn` (env, аргументы Galaxy), снятие `Zone.Identifier` (только свой файл), уборка `%TEMP%` (не удалить чужое), `open-releases` (фиксированный URL), отсутствие `runas`/`openPath(.exe)` | `docs/security/<дата>-console-mode.md` | A6 | Нет 🔴; замечания закрыты до релиза |

## Порядок запуска

1. Параллельно: **A1** (поток A) и **B1** (поток B, против заглушки по ADR 10).
2. После A1: **D1** (параллельно с A2…A6).
3. Поток A: A2 → A3 → A4 → A5 → A6. Поток B: B1 → B2 → B3.
4. После A6 и B3: **Q1**, **S1**, затем code-reviewer по каждой задаче (по правилам CLAUDE.md коммит после APPROVE).
5. **D2** → сборки вариантов → **Q2** на Windows → **A7**.
6. **T1** после A6, B3, D1 (тексты финальные).
7. Релиз - только с подтверждения владельца.

Объём: A1 в основном удаления (~1200 строк удаляется, добавляется < 100); остальные задачи до ~300 строк изменений каждая.

## Ручная проверка на Windows (Q2)

Среды: чистые Windows 10 и 11 (VM), Defender, брандмауэр и UAC по умолчанию; отдельный прогон Windows 11 с Smart App Control «Вкл»; реальный ПК владельца с геймпадом Xbox (проводной и Bluetooth), ТВ + монитор.

| # | Проверка | AC |
|---|---|---|
| 1 | Манифест: `sigcheck -m` (или Resource Hacker) у `GameLauncher-Portable-<v>.exe` и `%TEMP%\<KSUID>\Game Launcher.exe` - `asInvoker` | AC-64 |
| 2 | Скачать файл браузером, запустить: окон UAC 0; SmartScreen - ожидаемо; «Подробнее → Выполнить в любом случае» | AC-54, AC-65 |
| 3 | Настройки → «Снять пометку»: статус «Пометки нет»; `Get-Item <файл> -Stream *` без `Zone.Identifier`; файл на месте и запускается | AC-56 |
| 4 | Включить автозапуск; `HKCU\...\Run\GameLauncher` = `"<путь к portable>" --autostart`; 10 перезагрузок: каждый раз BP на весь экран, панель задач перекрыта, 0 UAC/SmartScreen/Defender/брандмауэр | AC-1, AC-46, AC-66, AC-69 |
| 5 | То же с файлом с пометкой (без п.3): появляется ли SmartScreen/«Предупреждение системы безопасности» при входе - записать | AC-55 |
| 6 | В автозапуске Steam, Discord, OneDrive: через 60 с BP в фокусе, геймпад работает без клика | AC-2, AC-6 |
| 7 | Замер от появления рабочего стола до управляемого BP: холодный/тёплый, SSD/HDD, варианты default/zip/store; размер файлов | AC-4, AC-51, M2 |
| 8 | Нет белой вспышки; при splash (если A7) - вид на 1080p и 4K | AC-52 |
| 9 | Переименовать файл в новую версию (`…-0.2.1.exe`), запустить: тост «Автозапуск перенастроен», в Run новый путь, дубля нет; запустить старый файл рядом - автозапуск не перехвачен | AC-47, AC-49, AC-50 |
| 10 | Отключить в Диспетчере задач, запустить новый файл: запись перенацелена, но осталась отключённой; в BP/настройках сообщение | AC-67 |
| 11 | Удалить файл при включённом автозапуске, перезайти: есть ли системный диалог | AC-48 |
| 12 | 20 запусков/выходов + 3 принудительных выключения + обновление версии: в `%TEMP%` не больше одной лишней папки через минуту после старта | AC-53 |
| 13 | Повторный запуск того же файла при работающем лаунчере (окно, трей, под игрой): один процесс, окно в BP с фокусом; после этого «Обновить библиотеку» со сканом GOG работает; ошибок NSIS нет | AC-28, R10 |
| 14 | Запуск игры Steam, Epic, Ubisoft, GOG (через Galaxy и «напрямую»), EA/Battle.net (exe): игра поверх лаунчера, лаунчер не реагирует на кнопки в игре; после выхода - лаунчер в фокусе в BP (если клиент не остался сверху), игра первая в «Недавних» | AC-10, AC-12, AC-13, AC-16, AC-17, AC-19, AC-68 |
| 15 | Игра с манифестом `requireAdministrator` (или тестовый exe с таким манифестом в «Свои папки»): сообщение про права, окна UAC нет, лаунчер работает; фактический `err.code` записать | AC-15, AC-72 |
| 16 | Steam удалён/не установлен: «Не найден клиент Steam», системного окна «Выберите приложение» нет | AC-15 |
| 17 | «Страница релизов» из BP: браузер поверх, лаунчер не остаётся сверху | AC-34 |
| 18 | Сон/гибернация/блокировка → пробуждение: BP на весь экран, фокус, часы верны, Bluetooth-геймпад после первого нажатия | AC-24…AC-27 |
| 19 | ТВ выключить/включить, сменить разрешение, отключить второй монитор; масштаб 100/150/200%, 1080p/4K | AC-38…AC-40 |
| 20 | Установленная 0.1.x + portable: данные и ключи на месте, автозапуск перенацелен, второй экземпляр не создаётся | AC-59, AC-60, AC-62 |
| 21 | Кнопка Guide на Windows 11: открывает Game Bar? конфликт с Home в BP | R5 |
| 22 | Smart App Control «Вкл»: запускается ли неподписанный portable и распакованный exe; записать | AC-70, S2 |
| 23 | Defender: нет срабатываний на скан библиотеки (PowerShell `-EncodedCommand`) в журнале защиты | S4, R12 |

## Открытые вопросы (не блокируют старт)

- Q1/Q2/Q6/Q7 из спецификации - ждут владельца.
- Спецификация AC-56 упоминает пункт снятия пометки в меню BP, решение владельца - «по кнопке в настройках». План делает только настройки; если владелец хочет и в BP - пункт меню в B2 (одна строка, контракт тот же).
- `docs/qa/auto-update.md`: удалить или пометить устаревшим - решает тимлид.
