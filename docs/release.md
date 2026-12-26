# Как выпустить версию

Поставка: только portable, один файл `GameLauncher-Portable-<версия>.exe`. Установщика и автообновления нет: новую версию пользователь скачивает со страницы релизов вручную (пункт «Страница релизов» в приложении).

1. Поднять `version` в `package.json` (SemVer, напр. `1.1.0`) и обновить `package-lock.json`:
   `npm version 1.1.0 --no-git-tag-version`. Обновить `product-version` в `docs/signpath-artifact-configuration.xml` (CI при выпуске сверяет). Закоммитить в `main`.
2. Запустить выпуск (**только с подтверждения владельца**) одним из двух способов:
   - из веб-интерфейса, без git: Actions -> «Build Windows app» -> Run workflow -> ветка `main`, галочка `release`. Тег `v<version из package.json>` и релиз создаст этот же запуск;
   - тегом: `git tag v1.1.0 && git push origin v1.1.0`. Версия тега должна совпадать с `version` в `package.json`.
   Оба способа принимают только стабильные версии вида `X.Y.Z` (`1.2.3-beta.1` CI отвергает). Дальше под «выпуском» понимается любой из двух.
3. CI (`.github/workflows/build.yml`):
   - job `build` (windows-latest): шаг `Plan release` решает, будет ли релиз; при выпуске сверяет тег, `version` и `product-version`, при выпуске из веба также проверяет, что это `main`, запуск сделал владелец репозитория, `variant` равен `default` и тега ещё нет; кэш npm не используется; `npm ci` -> `npm test` -> `electron-builder --win --publish never` -> `node scripts/check-portable.js dist <версия>` -> артефакт `GameLauncher-windows` (ровно один `.exe`, он же вход для SignPath). Размер файла пишется в сводку запуска.
     `check-portable.js` падает, если: в `dist/` не один `.exe` или имя не `GameLauncher-Portable-<версия>.exe`; есть `latest.yml`, `*.blockmap`, файлы `Setup`; имя содержит `setup|install|update|patch`; в манифесте заглушки или `dist/win-unpacked/Game Launcher.exe` нет `asInvoker` либо есть `requireAdministrator`, `highestAvailable`, `uiAccess="true"` (лаунчер не должен вызывать окно UAC); в `win-unpacked` есть `app-update.yml`; нет `resources/app.asar.unpacked/node_modules/@koromix/koffi-win32-x64/win32_x64/koffi.node` или это не PE x64; в `win-unpacked/resources` есть любой другой `.node` или пакет `@koromix/koffi-*` другой платформы.
   - job `signing-check` (только при выпуске): проверяет переменные `SIGNPATH_ORGANIZATION_ID`, `SIGNPATH_PROJECT_SLUG`, `SIGNPATH_SIGNING_POLICY_SLUG`, `SIGNPATH_ARTIFACT_CONFIGURATION_SLUG` (токен в этот job не передаётся): заданы все четыре - подпись включена; задана часть - ошибка; ни одной - неподписанный релиз, если не стоит `SIGNPATH_REQUIRED=true` (тогда ошибка);
   - job `sign` (только при выпуске и только если подпись настроена): отправляет артефакт в SignPath, публикует `GameLauncher-windows-signed` (ожидание до 30 минут);
   - job `verify-signature` (windows-latest, если была подпись): `Get-AuthenticodeSignature` единственного `.exe` (имя `GameLauncher-Portable-*.exe`), статус `Valid`, издатель - SignPath Foundation;
   - job `release` (только при выпуске, с `contents: write`, environment `release`, ждёт подтверждения владельца): проверяет, что в `dist` ровно один файл `GameLauncher-Portable-<версия>.exe` и что релиза или черновика с этим тегом нет (при выпуске из веба нет и тега), затем публикует GitHub Release в два шага: черновик (`gh release create --draft`), потом `gh release edit --draft=false`. При выпуске из веба тег появляется только в момент публикации, на коммите запуска; он создан `GITHUB_TOKEN` и новый запуск workflow не вызывает. В конце сверяется, что тег указывает на собранный коммит. В теле релиза: подсказка «Если Windows блокирует запуск» (ссылка на README), ссылка на `CODE_SIGNING.md` и, при подписи, фраза атрибуции SignPath. Если подпись настроена, но `signing-check`, `sign` или `verify-signature` не прошли, релиз не публикуется.
   На push в `main` после сборки job `test-release` публикует тестовую сборку: предварительный релиз `test-<номер запуска>` с файлом `GameLauncher-Portable-<версия>-test-<номер>.exe`, без подписи и подтверждения, не Latest. При ручном запуске без `release` (на любой ветке или теге) собирается только артефакт. Ручной запуск на теге `v*` с `release` разрешён только владельцу. В группе `release` может ждать подтверждения только один запуск: если запустить ещё один, ожидающий отменится.
4. Где взять exe: страница релиза на GitHub (Releases) или Actions -> запуск -> Artifacts. В релизе один файл: `GameLauncher-Portable-<версия>.exe`.
5. Имя файла содержит версию, поэтому автозапуск Windows привязан к конкретному файлу. Приложение само перенацеливает запись автозапуска на новую версию при первом запуске (ADR 0002, раздел 5); пользователю нужно положить файл в постоянную папку (не «Загрузки») и запустить.
6. Предупреждения Windows: пока сборка не подписана, SmartScreen может показать «Windows защитил ваш компьютер» -> «Подробнее» -> «Выполнить в любом случае»; в приложении есть кнопка снятия пометки «из интернета». Лаунчер не запрашивает права администратора (окна UAC быть не должно). Внутренний `Game Launcher.exe` после распаковки не подписан (см. «Ограничения»).

## Выпуск 1.0.0 (первая публичная версия)

Пошагово для владельца. Всё делается в веб-интерфейсе GitHub, git не нужен.

### До запуска (один раз)

1. **Изменения в `main`.** Всё, что должно войти в 1.0.0, закоммичено в `main`, и последний запуск «Build Windows app» на `main` зелёный. Версия `1.0.0` уже стоит в `package.json`, `package-lock.json` и `product-version` конфигурации SignPath.
2. **Environment `release`.** Settings -> Environments -> `release` (если нет, создайте): Required reviewers -> вы; Prevent self-review выключен; Deployment branches and tags -> Selected: Branch `main` и Tag `v*`. Без правила `main` job `release` будет отклонён. Без Required reviewers релиз опубликуется сразу после сборки, без паузы на проверки.
3. **Ruleset на теги.** Если на `v*` уже включён Restrict creations, снимите эту галочку: иначе workflow не сможет создать тег (см. «Защита релизов», пункт 3).

### Выпуск

1. Actions -> «Build Windows app» (слева) -> кнопка **Run workflow**.
2. Branch: `main`; variant: `default`; отметьте **release**; нажмите зелёную **Run workflow**.
3. Откройте появившийся запуск и дождитесь jobs `build` и `signing-check`. Job `release` остановится с пометкой «Waiting». **Пока не одобряйте.**
4. **Проверки на Windows** на том самом файле, который будет опубликован: внизу страницы запуска Artifacts -> `GameLauncher-windows` (zip, внутри `GameLauncher-Portable-1.0.0.exe`; при подключённой подписи берите `GameLauncher-windows-signed`):
   - Defender: проверка скачанного файла и папки распаковки в `%TEMP%` при запущенном лаунчере, 0 срабатываний (см. «Перед релизом вручную»);
   - вход в Epic Games (логин, пароль через Ctrl+V, капча, 2FA) проходит; выход и повторный вход работают; обложки Steam, Epic и GOG видны;
   - геймпад после входа в Windows с автозапуском: `docs/qa/gamepad-at-login.md`, минимум W2 и W8;
   - удержание Start 1,5 с поверх других окон: `docs/qa/global-gamepad-hotkey.md`;
   - окно UAC не появляется.
5. Всё в порядке: на странице запуска **Review deployments** -> отметьте `release` -> **Approve and deploy**. Есть проблема: **Reject**; ни тега, ни релиза не появится. После исправления запустите Run workflow заново.

Ожидать одобрения запуск может до 30 дней.

### После выпуска

1. Releases: `v1.0.0` помечен **Latest**, не Draft и не Pre-release.
2. В нём один приложенный файл `GameLauncher-Portable-1.0.0.exe` (архивы «Source code» GitHub добавляет сам).
3. В описании есть текст про постоянную папку, ссылка на раздел README «Если Windows блокирует запуск», ссылка на `CODE_SIGNING.md` (для неподписанной сборки с пометкой «не подписана») и список изменений от GitHub.
4. Скачайте файл со страницы релиза и запустите.

Не создавайте релиз через «Releases -> Draft a new release»: тег появится только при публикации, релиз станет публичным без файлов, а занятый тег не даст выпустить эту версию из workflow.

### Если что-то пошло не так

- Упал `build`, `signing-check` или `sign` из-за временного сбоя: **Re-run failed jobs**. Если нужна правка кода или workflow: закоммитьте её и запустите **Run workflow** заново (повторный запуск берёт старый коммит).
- Упал `release` на черновике или на проверке «релиз или черновик уже есть»: удалите черновик `v1.0.0` в Releases, затем **Re-run failed jobs**. Тега при этом ещё нет.
- Ошибка прав при создании тега: проверьте, что у ruleset на `v*` снят Restrict creations; если пока запуск ждал одобрения, в `main` изменился workflow, запустите **Run workflow** заново.
- Релиз уже опубликован, а что-то не так (в том числе упала последняя сверка тега): тег не переносите. Исправление выпускается версией `1.0.1`.

## Варианты сборки (замер скорости запуска)

Portable при каждом запуске распаковывается во временную папку, поэтому скорость старта зависит от упаковки. Для замера у `workflow_dispatch` есть вход `variant` (Actions -> Build Windows app -> Run workflow):

| variant | Что меняется | Артефакт | Размер |
|---|---|---|---|
| `default` | 7z (LZMA2), как в `package.json` | `GameLauncher-windows` | не замерен: заполнить после первого запуска |
| `zip` | `-c.portable.useZip=true` (файлы кладёт NSIS, zlib) | `GameLauncher-windows-zip` | не замерен |
| `store` | `-c.compression=store` (без сжатия) | `GameLauncher-windows-store` | не замерен |

Запуск проводят вручную на ветке; размер каждого варианта выводится в сводку запуска (Summary) и в лог шага «Record artifact size». Скорость запуска (время до первого кадра) замеряет QA на Windows; результат и выбранный вариант записать в эту таблицу. При выпуске и при push в `main` всегда собирается `default`: если выбран другой вариант, поменяйте настройку в `package.json` (задача A7), а не workflow. Вход `variant` проверяется по белому списку (`default`, `zip`, `store`).

## Защита релизов (обязательно до первого релиза)

Зачем. Угроза: подменённый релиз. Кто получит доступ к вашему аккаунту (или токену, или сможет выпустить релиз), выложит свой `.exe` под именем вашего, и пользователи скачают его вручную и запустят (автообновления нет, но доверие к странице релизов то же). Поэтому аккаунт и релизы нужно защитить до того, как первая версия попадёт к пользователям. Всё делается в веб-интерфейсе GitHub, один раз.

1. **Двухфакторная аутентификация с passkey.** Settings (профиль) -> Password and authentication -> Two-factor authentication: включить, добавить passkey или аппаратный ключ (он не позволяет войти по фишинговой ссылке). Сохранить recovery codes в надёжном месте.
2. **Отозвать лишнее.** Settings (профиль) -> Developer settings -> Personal access tokens: удалить все старые и ненужные токены (и classic, и fine-grained). Там же -> OAuth Apps / Settings -> Applications (Authorized OAuth Apps, Authorized GitHub Apps): отозвать то, чем не пользуетесь. Settings -> SSH and GPG keys: убрать чужие и старые ключи. Никому не давать права записи в репозиторий (Settings репозитория -> Collaborators).
3. **Ruleset на теги релизов.** Репозиторий -> Settings -> Rules -> Rulesets -> New ruleset -> New tag ruleset: Name `release-tags`, Enforcement Active, Target tags -> Add target -> Include by pattern `v*`. Включить правила: Restrict updates (запрет перезаписи тега), Restrict deletions (запрет удаления). Restrict creations **не включать**, если выпускаете из веб-интерфейса: тег создаёт `GITHUB_TOKEN` workflow, которого нельзя добавить в Bypass list, и публикация упадёт. Компромисс: тег `v*` сможет создать любой с правом записи, поэтому таких людей, кроме вас, быть не должно, а публикацию защищает подтверждение в environment `release` (пункт 6). Если выпускаете только тегом через git, Restrict creations можно включить (Bypass list: только вы).
4. **Ruleset на `main`.** New ruleset -> New branch ruleset: Name `main-protect`, Enforcement Active, Target -> Include default branch. Включить: Restrict deletions, Block force pushes. Пункт Require a pull request before merging - по желанию: он защищает от случайной или злоумышленной правки workflow в `main` (workflow из `main` - то, что собирает и публикует релиз). Компромисс: вы работаете один, поэтому PR придётся открывать и одобрять самому (с Required approvals = 0), это неудобно, но даёт паузу и след в истории. Без PR вы пушите в `main` напрямую, и украденная сессия может изменить workflow и сразу выпустить релиз - в этом случае опираться нужно на пункты 3, 5, 6.
5. **Immutable releases** (если пункт есть в интерфейсе: функция новая и может быть недоступна). Settings -> General -> Releases -> Enable release immutability. После публикации релиза его файлы и тег нельзя подменить или удалить. CI уже публикует в два шага (черновик, затем публикация), как это требует функция. Важное следствие: ошибочный релиз не исправить, выпускайте новую версию (patch).
6. **Environment `release` с подтверждением.** Settings -> Environments -> New environment `release` -> Required reviewers: добавить себя (по желанию Prevent self-review выключить, раз вы один). Deployment branches and tags -> Selected branches and tags -> Add rule, тип Tag, паттерн `v*`, и второе правило типа Branch, `main` (нужно для выпуска из веба). Теперь job `release` не стартует, пока вы не нажмёте Approve на странице запуска workflow: даже если кто-то запушит тег или запустит выпуск, он ничего не опубликует без вашего подтверждения. Подтверждайте только запуски, которые сами инициировали. Environment должен существовать до первого выпуска, иначе GitHub создаст его пустым, без защиты.
7. **Права Actions по умолчанию.** Settings -> Actions -> General -> Workflow permissions: Read repository contents and packages permissions. Галочку Allow GitHub Actions to create and approve pull requests - снять. (Workflow сам запрашивает `contents: write` только в jobs `release` и `test-release`.)

Проверка: перед первым релизом убедиться, что в Settings -> Rules видны оба ruleset со статусом Active, в Environments есть `release` с Required reviewers, а в списке токенов нет лишнего.

## Нативный модуль koffi

Зависимость `koffi` (MIT) нужна, чтобы при автозапуске лаунчер стал активным окном и получал ввод геймпада (ADR 0003). Новых секретов и настроек CI она не требует.

- `npm ci` на `windows-latest` ставит из optional-пакетов только `@koromix/koffi-win32-x64` (готовый `koffi.node`). Если готовый файл не загрузится, install-скрипт koffi попробует собрать модуль из исходников; такую сборку отвергнет `check-portable.js`.
- `.node` не грузится из `app.asar`, поэтому в `package.json` (`build`) koffi указан в `asarUnpack`, а `npmRebuild` равен `false`.
- Если в проекте появится другая нативная зависимость, `check-portable.js` упадёт на лишнем `.node`: добавьте её в проверку осознанно.
- `check-portable.js` проверяет наличие и архитектуру файла, но не загружает его. Что модуль работает, проверяется на Windows по журналу `%APPDATA%\Game Launcher\logs\startup-focus.log` после перезагрузки.

### Обновление koffi

1. Обновить версию: `npm install koffi@<версия> --save-exact` (меняются `package.json` и `package-lock.json`; версия остаётся точной, без `^`).
2. Посчитать SHA-256 готового файла из опубликованного optional-пакета: в пустой папке выполнить `npm pack @koromix/koffi-win32-x64@<версия>`, распаковать архив и взять `package/win32_x64/koffi.node`. Хэш: `Get-FileHash -Algorithm SHA256` (Windows) или `sha256sum`.
3. В `scripts/check-portable.js` обновить `KOFFI_VERSION` и `KOFFI_SHA256`. Версия должна совпадать с `package.json`.
4. Выполнить `npm test` (в нём `check-portable.test.js`).
5. Релиз не выпускать (не одобрять job `release`), пока не пройдена ручная проверка ниже.

Если CI падает на koffi:

- шаг `Verify portable` (`scripts/check-portable.js`) с сообщением `SHA-256 koffi.node ... не совпадает с koffi <версия>`: константа в `check-portable.js` не обновлена или в сборку попал другой файл. Сверьте версию и хэш по шагам 1-3;
- шаг `Verify koffi is prebuilt` (`.github/workflows/build.yml`) с сообщением `koffi собран из исходников` или `нет готового ... koffi.node`: готовый optional-пакет `@koromix/koffi-win32-x64` не установился, и install-скрипт попытался собрать модуль сам. Такой бинарник в релиз не берём: проверьте, что для этой версии опубликован пакет под win32-x64.

### Перед релизом вручную (Windows)

`koffi.node` не подписан, поэтому перед выпуском проверьте артефакт CI (ADR 0003, разделы 6 и 10):

1. Defender: «Проверка выбранных объектов» для скачанного `.exe` и полная проверка папки распаковки в `%TEMP%` при запущенном лаунчере. Ожидается 0 срабатываний, в журнале защиты нет записей.
2. VirusTotal для `.exe` из артефакта (загрузка туда делает файл доступным третьим лицам; решает владелец).
3. На Windows 11 с включённым Smart App Control неподписанные файлы могут блокироваться; это относится и к самому лаунчеру (ADR 0002, риск R1) и к `koffi.node` (ADR 0003, риск R16).
4. Фокус при входе (ADR 0003, раздел 10): выполнить чек-лист `docs/qa/gamepad-at-login.md`, как минимум W2 (10 перезагрузок с автозапуском, геймпад работает не позже второго нажатия) и W8 (Defender). Исправление считается проверенным только после W2. После перезагрузки сверяться с журналом `%APPDATA%\Game Launcher\logs\startup-focus.log`: при успехе есть `force ok=true step=done`.

## Подпись кода (SignPath)

Бесплатная подпись для open source: SignPath Foundation. Издатель в SmartScreen/свойствах файла будет «SignPath Foundation», не «MiyakoK1m». Пока секреты не заведены, сборка и релиз работают без подписи. Политика проекта: `CODE_SIGNING.md`.

### Один раз, владельцу

1. **MFA.** Включить двухфакторную аутентификацию на GitHub (Settings -> Password and authentication) и в SignPath (обязательно для всех ролей).
2. **Заявка** на https://signpath.org (раздел Open Source / Apply). Указать: название Game Launcher; репозиторий https://github.com/MiyakoK1m/game-launcher (публичный); лицензия MIT (файл `LICENSE`); краткое описание (единая библиотека игр Steam/Epic/GOG/Ubisoft/EA/Battle.net для Windows); ссылку на `CODE_SIGNING.md` как политику подписи и приватности; что сборка идёт в GitHub Actions; что владелец единственный автор, ревьюер и одобряющий. Сверить актуальные требования на https://signpath.org/terms: проект должен быть уже выпущен и поддерживаться, без вредоносного и проприетарного кода.
3. **После одобрения** в портале SignPath (app.signpath.io):
   1. создать проект (Project), запомнить его slug;
   2. подключить GitHub как trusted build system (Trusted build systems -> GitHub.com) и привязать к проекту;
   3. создать Artifact configuration (один `pe-file` `GameLauncher-Portable-*.exe`), загрузив `docs/signpath-artifact-configuration.xml` (slug запомнить; сверить с актуальной схемой в документации SignPath);
   4. создать Signing policy для релизов (например `release-signing`): сертификат SignPath Foundation, trusted build system обязателен, ручное одобрение (approval) от владельца, если политика его требует;
   5. создать пользователя CI и сгенерировать для него API-токен с правом отправлять запросы на эту политику.
4. **GitHub** -> Settings -> Secrets and variables -> Actions:
   - Secret `SIGNPATH_API_TOKEN` — API-токен CI-пользователя;
   - Variables `SIGNPATH_ORGANIZATION_ID` (ID организации из портала), `SIGNPATH_PROJECT_SLUG`, `SIGNPATH_SIGNING_POLICY_SLUG`, `SIGNPATH_ARTIFACT_CONFIGURATION_SLUG` (нужны все четыре);
   - Variable `SIGNPATH_REQUIRED` = `true` - после подключения подписи: тогда отсутствие настроек остановит релиз, а не выпустит его неподписанным.

### Чек-лист перед подачей заявки

- [ ] MFA включена на GitHub и в SignPath.
- [ ] **Сначала опубликовать первый релиз** (`v1.0.0`, неподписанный): SignPath Foundation требует, чтобы проект уже был выпущен в том виде, который будет подписываться.
- [ ] Страница загрузки (Releases / README) описывает функциональность; в README есть раздел «Code signing policy» со ссылкой на `CODE_SIGNING.md` и фразой атрибуции.
- [ ] `CODE_SIGNING.md`: роли со ссылками, политика приватности, изменение конфигурации системы (автозапуск), инструкции по удалению.
- [ ] Ruleset на теги `v*` (GitHub -> Settings -> Rules -> Rulesets -> New tag ruleset, паттерн `v*`): запрещены изменение и удаление тегов (про создание см. «Защита релизов», пункт 3). Тег и ручной выпуск запускают подпись.
- [ ] В signing policy SignPath включено ручное одобрение каждого запроса на подпись.
- [ ] Конфигурация артефакта (`docs/signpath-artifact-configuration.xml`) сверена в портале (атрибуты `product-name`, `product-version`).

### Метаданные и версия

В конфигурации артефакта заданы ограничения метаданных: `product-name="Game Launcher"` и `product-version`. Версия там фиксированной строкой, поэтому **при каждом релизе** обновляйте `product-version` в `docs/signpath-artifact-configuration.xml` (и в портале SignPath) вместе с `version` в `package.json`, иначе подпись будет отклонена. Либо используйте механизм пользовательских параметров SignPath и входа `parameters` действия, если портал это поддерживает. Формат документации недоступен из среды подготовки: сверьте в портале. ProductName берётся из `productName` в `package.json`; `legalTrademarks`, `fileVersion` не переопределяются, поэтому версия во всех файлах одна. После первой сборки проверьте свойства `.exe` («Подробно»): при расхождении формата версии (например `0.1.0` и `0.1.0.0`) поправьте значение в ограничении.

### Выпуск подписанной версии

1. Выпустить версию `X.Y.Z` (шаги 1-2 в начале документа).
2. job `sign` создаст запрос в SignPath и будет ждать (до 30 минут). Если политика требует ручного одобрения, открыть ссылку на запрос (приходит письмом / в портале) и нажать Approve. Если не успеть за таймаут, job `sign` упадёт и релиз не опубликуется (черновик на этом этапе ещё не создан, он создаётся только в job `release`): перезапустить workflow (Re-run failed jobs) и одобрить быстрее.
   При подключении подписи рекомендуется вынести job `sign` в отдельный environment (например `signing`, Settings -> Environments): положить `SIGNPATH_API_TOKEN` в secrets этого environment (а не репозитория), ограничить его веткой `main` и тегами `v*` (Deployment branches and tags) и включить Required reviewers. Тогда токен SignPath недоступен другим job и запускам, а подпись не стартует без вашего подтверждения; в job `sign` добавить `environment: signing`. Переменные `SIGNPATH_*` и `SIGNPATH_REQUIRED` можно оставить на уровне репозитория (их читает `signing-check`).
3. После одобрения подписанный файл попадёт в артефакт `GameLauncher-windows-signed` и в GitHub Release.

### Ограничения

- SmartScreen-репутация копится постепенно: первое время предупреждение может сохраняться и у подписанных файлов, пока набирается число скачиваний.
- Подписывается только внешний portable `.exe`; внутренние файлы (`Game Launcher.exe` после распаковки, dll) остаются неподписанными: SmartScreen их не проверяет (нет пометки «из интернета»), но Smart App Control на Windows 11 может проверять каждый запускаемый файл (риск R1/S2 в ADR 0002). Если потребуется подпись и внутренних файлов, понадобится двухэтапная сборка: `electron-builder --dir` -> подпись `win-unpacked` -> упаковка prepackaged-каталога в portable (задача на будущее).
- Реальная подпись проверена не была: она возможна только после одобрения заявки.

## План перехода на подпись

Одновременно с подключением SignPath завести переменную `SIGNPATH_REQUIRED=true`, чтобы ни один следующий релиз не вышел неподписанным. Проверка подписи на стороне приложения не нужна (автообновления нет).
