# Аудит безопасности: «Консольный режим, только portable» (задача S1)

**Дата:** 2026-12-21
**Аудитор:** security-auditor (только чтение, код не менялся)
**Основание:** `docs/plan/console-mode.md` (S1), спека `docs/specs/console-mode.md`, ADR `docs/adr/0002-console-mode-portable.md`.
**Объём:** незакоммиченные изменения main-части: `main.js`, `preload.js`, `src/**` (`actions.js`, `autostart.js`, `portable.js`, `window-policy.js`, `library.js`, `scanners/gog.js`, `util/registry.js`), `package.json`, `.github/workflows/build.yml`, `scripts/check-portable.js`, `docs/signpath-artifact-configuration.xml`. `renderer/**` не оценивался (дорабатывается), кроме использования новых IPC через `preload.js`.

## Проверки

| Команда | Результат |
|---|---|
| `npm ci --ignore-scripts` | OK |
| `npm test` | OK: 62 + 56 + 35 + 26 + 11 + 30 + 18 + 7 + docs + 13 тестов, 0 падений |
| `npm audit --omit=dev` | **0 уязвимостей** |
| `npm audit` (полный) | 13 (12 moderate, 1 high `tar`) — только цепочка electron-builder, как в аудите 2026-12-19 (N2/U9), в приложение не попадает |
| Поиск `electron-updater`/`autoUpdater`/`app-update`/`latest.yml` в коде | Нет (только тест-проверка отсутствия и `check-portable`) |
| Поиск `runas`/`requireAdministrator`/`highestAvailable`/`shell: true` | Нет; `requestedExecutionLevel: asInvoker`, `portable.requestExecutionLevel: user` |

`node_modules` после проверки удалён, `package-lock.json` не изменялся.

## Находки

| # | Находка | Серьёзность | Где | Как исправить |
|---|---|---|---|---|
| M1 | **Окно может остаться «поверх всех» без фокуса.** Команда `bringToFront` ставит `setAlwaysOnTop(true, 'screen-saver')`, а если Windows не отдала фокус — только `flashFrame(true)`. Событие `blur` в этом случае не придёт (фокуса не было), и автомат не снимет topmost. Итог: полноэкранное окно лаунчера перекрывает все окна пользователя (включая Диспетчер задач без «Поверх остальных»), при этом не принимает ввод геймпада/клавиатуры. Выход есть (клик мышью по окну, затем Alt+Tab; Ctrl+Alt+Del), но пользователь только с геймпадом фактически заперт. Срабатывает в `gameExit` (игра жила ≥ 30 с), `refocus` при `--autostart`, `resume`/`unlockScreen`. В тестах ветка не покрыта: в харнессе `isFocused: () => true`. | **Medium** 🟡 | `main.js:125-129`; `src/window-policy.js` (`timer`/`gameExit`/`refresh`); `test/helpers/main-harness.js:38` | После `win.focus()`: если `!win.isFocused()` — сразу `setAlwaysOnTop(false)` и `flashFrame(true)` (topmost выставит обработчик `focus`, когда фокус реально придёт). Либо таймер 1-2 с: нет фокуса — снять topmost. Добавить тест с `isFocused: () => false`: после `bringToFront` окно не остаётся topmost. |
| M2 | **Внутренний `Game Launcher.exe` не подписан и при каждом запуске распаковывается в `%TEMP%`.** SignPath подписывает только внешнюю NSIS-заглушку (`GameLauncher-Portable-*.exe`). Неподписанный exe в `%TEMP%` — типичный триггер эвристик Defender/сторонних AV, что противоречит цели фичи «без предупреждений». Уязвимостью не является, но риск для приёмки. Также релиз без подписи разрешён, если `SIGNPATH_REQUIRED` не задан. | **Medium** 🟡 | `docs/signpath-artifact-configuration.xml`; `.github/workflows/build.yml` (`signing-check`, `release`) | Перед первым релизом: выставить `vars.SIGNPATH_REQUIRED=true`; изучить подпись внутреннего exe до упаковки (электрон-билдер `win.sign`/хук `afterSign` с SignPath, или двухпроходная сборка: подписать `win-unpacked`, затем `--prepackaged`). Проверить на чистой Windows с Defender по умолчанию. |
| L1 | **Уборка `%TEMP%`: ветка `*.gl-old` удаляется рекурсивно без проверки содержимого**, а `statSync` следует по ссылкам. Любая папка `<27 символов [0-9A-Za-z]>.gl-old` старше 10 минут будет удалена целиком. `fs.promises.rm` для symlink/junction удаляет саму ссылку (lstat), поэтому выхода за `%TEMP%` нет; гонка с работающим экземпляром закрыта переименованием (занятая папка не переименуется) и проверкой `execPath`. Чужие portable-приложения electron-builder отсекаются проверкой `Game Launcher.exe` + `resources/app.asar`. Риск низкий (писать в `%TEMP%` может только тот же пользователь). | Low 🟢 | `src/portable.js:92-108` | Использовать `lstatSync` и пропускать `isSymbolicLink()` (защита в глубину для junction); для `.gl-old` тоже требовать хотя бы `resources/` или `Game Launcher.exe` (или пропускать пустые/непохожие). |
| L2 | **Миграция автозапуска удаляет значение Run по имени без учёта scope.** В `planAutostart` записи с путём нашего файла, но чужим именем, превращаются в `remove` по имени; `isOurItem` scope проверяет, а ветка `remove` — нет. Если запись найдена в HKLM (scope `machine`), `setLoginItemSettings({ openAtLogin:false, name })` удалит одноимённое значение в HKCU\...\Run, которое может принадлежать другой программе. Практически маловероятно (нужна HKLM-запись, указывающая на наш exe). | Low 🟢 | `src/autostart.js:134`; `main.js:222` | В условие `remove` добавить `(i.scope === undefined \|\| i.scope === 'user')`; тест на machine-scope. |
| L3 | **`spawnChecked`: по таймауту 10 с результат «ошибка», но процесс может стартовать позже**, а `inflightLaunch` уже очищен — возможен повторный запуск той же игры; у «опоздавшего» child не вызывается `unref`. | Low 🟢 | `main.js:520-531` | По таймауту оставлять ключ в `recentLaunch` (как дубль) и в `once('spawn')` после таймаута делать `child.unref()`. |
| I1 | Устаревшие комментарии про `electron-updater`/«виден апдейтеру» в шагах публикации. Кода обновления нет. | Info | `.github/workflows/build.yml:275`, `:286` | Поправить комментарии. |
| I2 | `PORTABLE_EXECUTABLE_FILE` (путь для снятия Zone.Identifier и записи Run) берётся из env, которое задаёт заглушка. Подделать его может только процесс того же пользователя, запускающий внутренний exe, — граница доверия не пересекается. Проверки `detectPortable` (абсолютный, `*.exe`, существует, `execPath` в `%TEMP%`, `app.isPackaged`) достаточны. | Info | `src/portable.js:33-41`, `main.js:24-25` | Не требуется. |
| I3 | `library-cache.json` (в т.ч. `galaxyClient` и действия запуска) читается из `%APPDATA%` при старте; подмена требует прав того же пользователя. Модель доверия прежняя. | Info | `main.js:658` | Не требуется. |

## Проверено, замечаний нет

- **spawn** (`main.js:568`): `env: portableLib.cleanEnv()` (без `PORTABLE_EXECUTABLE_*`; в своём `process.env` они удаляются при старте, `main.js:24`), `detached: true`, `stdio: 'ignore'`, `shell` не используется. Ошибки `spawn` перехватываются до `unref`, наружу уходит только код/сообщение без путей.
- **GalaxyClient** (`src/actions.js:120-136`): renderer присылает только `{ key, kind }`; `exe` должен совпадать с `galaxyClient` из последнего скана (HKLM) и называться `GalaxyClient.exe`; `/gameId` только цифры и равен id игры; `/path` равен `installPath` этой игры, без `"`, `\0`, `\r\n`, папка существует; аргументы собираются заново, присланные не используются. Инъекции в командную строку нет (без shell, кавычки запрещены).
- **`shell.openPath`** только для `folder` после `statSync().isDirectory()` (`src/actions.js`, `main.js:579`); для `.exe` не используется. `runas`, `requireAdministrator`, `highestAvailable`, `uiAccess` отсутствуют; `check-portable` проверяет манифесты заглушки и `win-unpacked`.
- **Zone.Identifier** (`main.js:596-597`, `src/portable.js:59-68`): путь только `PORTABLE_FILE`, renderer аргументов не передаёт (`preload.js`: `unblockSelf()` без параметров); удаляется только поток `:Zone.Identifier`, не файл.
- **`open-releases`**: фиксированный `RELEASES_URL` (`main.js:30`), без аргументов из renderer.
- **Автозапуск**: путь в Run — всегда текущий `PORTABLE_FILE` (или `execPath`), никогда не из `settings.json` (`autostart.path` только сравнивается); аргумент фиксированный `--autostart`; кавычки ставит Electron, `"` в имени файла Windows невозможен — инъекции аргументов нет. Старая версия не перехватывает автозапуск у новой (`compareSemver`). `set-autostart` принимает только `{ enabled: boolean }`.
- **Удержание фокуса**: только при `--autostart`, не более 3 попыток за 60 с, прекращается при любом действии пользователя; topmost снимается при `blur`, сворачивании, скрытии в трей, выходе из Big Picture. `quit-app`, трей «Выход», `session-end` закрывают приложение. Исключение — M1.
- **Автообновление удалено**: `electron-updater`, `src/updater.js`, `scripts/update-info.js`, IPC `*-update*` удалены; в рабочем коде нет сетевых обращений к GitHub (только `openExternal` страницы релизов по кнопке). `check-portable` падает при `latest.yml`/`.blockmap`/`app-update.yml`.
- **CI**: все actions закреплены по SHA; `permissions: contents: read` по умолчанию, запись только у job `release`; `environment: release` (ручное подтверждение) сохранён; публикация через черновик и проверку `isDraft/isPrerelease`; проверка тега и `product-version`; кэш npm на тегах отключён; вход `variant` передаётся через env и проверяется по белому списку, на тегах всегда `default`; перед публикацией проверяется ровно один файл с ожидаемым именем; `verify-signature` проверяет издателя `SignPath Foundation`.
- **IPC**: все новые каналы (`get-app-info`, `open-releases`, `get-unblock-state`, `unblock-self`, `minimize-window`, `quit-app`, `set-fullscreen`) идут через `handle()` с проверкой `sender === win.webContents` и `file://`.

## Готово ли к мержу / релизу

**Мерж: да.** Блокирующих (Critical/High) находок нет, условие плана S1 «нет 🔴» выполнено, тесты проходят, runtime-зависимости без уязвимостей.

**Релиз: нет, пока не закрыты M1 и M2.** M1 — состояние «окно поверх всего без фокуса» запирает пользователя только с геймпадом (исправление в 2-3 строки + тест). M2 — без подписи внутреннего exe и с разрешённым неподписанным релизом цель «без предупреждений Defender» не гарантирована; нужна проверка на чистой Windows. L1-L3 желательно закрыть в той же итерации, не блокеры.
