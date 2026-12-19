# Как выпустить версию

1. Поднять `version` в `package.json` (SemVer, напр. `0.2.0`) и обновить `package-lock.json`:
   `npm version 0.2.0 --no-git-tag-version`. Закоммитить в `main`.
2. Создать и отправить тег (**push только с подтверждения владельца**):
   `git tag v0.2.0 && git push origin v0.2.0`. Версия тега должна совпадать с `version` в `package.json`.
3. CI (`.github/workflows/build.yml`):
   - job `build` (windows-latest): `npm ci` → `npm test` → `electron-builder --win --publish never` → проверка `latest.yml`/blockmap (`scripts/update-info.js check`, если в `package.json` есть `build.publish`) → артефакты `GameLauncher-windows` (`.exe`, `latest.yml`, `*.blockmap`) и `GameLauncher-windows-exe` (только `.exe`, вход для SignPath);
   - job `signing-check` (только теги `v*`): проверяет переменные `SIGNPATH_ORGANIZATION_ID`, `SIGNPATH_PROJECT_SLUG`, `SIGNPATH_SIGNING_POLICY_SLUG`, `SIGNPATH_ARTIFACT_CONFIGURATION_SLUG` (токен в этот job не передаётся): заданы все четыре - подпись включена; задана часть - ошибка; ни одной - неподписанный релиз, если не стоит `SIGNPATH_REQUIRED=true` (тогда ошибка);
   - job `sign` (только теги `v*` и только если подпись настроена): отправляет артефакт в SignPath, публикует `GameLauncher-windows-signed` (ожидание до 30 минут);
   - job `verify-signature` (windows-latest, если была подпись): `Get-AuthenticodeSignature` обоих `.exe`, статус должен быть `Valid`, издатель - SignPath Foundation;
   - job `update-info` (ubuntu, только после успешной подписи и проверки): пересчитывает `latest.yml` и `.blockmap` для подписанного установщика, сверяет хэш, публикует артефакт `GameLauncher-windows-final` (см. «Автообновление»);
   - job `release` (только для тегов `v*`, единственный с `contents: write`, работает в environment `release` и ждёт подтверждения владельца): перед публикацией независимо проверяет файлы (при подписи - `cmp` каждого `.exe` с подписанным оригиналом из `GameLauncher-windows-signed`; всегда - sha512 каждого `GameLauncher-Setup-*.exe` против `latest.yml`), затем публикует GitHub Release в два шага: черновик (`draft: true`) со всеми файлами, потом `gh release edit --draft=false`. В релизе `.exe`, `latest.yml` и `*.blockmap` (подписанные и пересчитанные, если была подпись) и тело со ссылкой на `CODE_SIGNING.md` и фразой атрибуции SignPath, а если подпись не настроена - неподписанные и ссылка без этой фразы. Если подпись настроена, но `signing-check`, `sign` или `verify-signature` не прошли, релиз не публикуется.
   После сборки `build` проверяет `dist/win-unpacked/resources/app-update.yml` (provider `github`, owner `MiyakoK1m`, repo `game-launcher`; если в `package.json` `build.publish.publisherName` задан - он обязан попасть в этот файл, иначе ошибка).
   На тегах `build` также проверяет, что тег совпадает с `version` в `package.json`, и не использует кэш npm.
   На push в `main` и ручном запуске (`workflow_dispatch`) собирается только артефакт, релиз не создаётся.
4. Где взять exe: страница релиза на GitHub (Releases) или вкладка Actions → запуск → Artifacts.
   - `GameLauncher-Setup-<версия>.exe` — установщик (NSIS);
   - `GameLauncher-Portable-<версия>.exe` — портативная версия;
   - `latest.yml` и `GameLauncher-Setup-<версия>.exe.blockmap` — служебные файлы автообновления (скачивать не нужно).
5. SmartScreen: сборка не подписана (`CSC_IDENTITY_AUTO_DISCOVERY: false`), поэтому Windows покажет
   «Windows защитил ваш компьютер» → «Подробнее» → «Выполнить в любом случае». Подпись появится после настройки SignPath (раздел ниже).

## Защита репозитория (обязательно до первого релиза с автообновлением)

Зачем. Пока сборки не подписаны, приложение доверяет обновлению только потому, что оно лежит в вашем релизе на GitHub. Кто получит доступ к вашему аккаунту (или токену, или сможет выпустить релиз), выпустит свой установщик, и все установленные копии сами скачают его в течение примерно 6 часов и тихо поставят при выходе из приложения. Поэтому аккаунт и релизы нужно защитить до того, как первая версия с автообновлением попадёт к пользователям. Всё делается в веб-интерфейсе GitHub, один раз.

1. **Двухфакторная аутентификация с passkey.** Settings (профиль) -> Password and authentication -> Two-factor authentication: включить, добавить passkey или аппаратный ключ (он не позволяет войти по фишинговой ссылке). Сохранить recovery codes в надёжном месте.
2. **Отозвать лишнее.** Settings (профиль) -> Developer settings -> Personal access tokens: удалить все старые и ненужные токены (и classic, и fine-grained). Там же -> OAuth Apps / Settings -> Applications (Authorized OAuth Apps, Authorized GitHub Apps): отозвать то, чем не пользуетесь. Settings -> SSH and GPG keys: убрать чужие и старые ключи. Никому не давать права записи в репозиторий (Settings репозитория -> Collaborators).
3. **Ruleset на теги релизов.** Репозиторий -> Settings -> Rules -> Rulesets -> New ruleset -> New tag ruleset: Name `release-tags`, Enforcement Active, Target tags -> Add target -> Include by pattern `refs/tags/v*` (или `v*`). Включить правила: Restrict creations (создавать теги `v*` смогут только в Bypass list), Restrict updates (запрет перезаписи тега), Restrict deletions (запрет удаления). Bypass list: только вы (Repository admin). Тег запускает релиз и подпись, поэтому никто другой не должен уметь его создать или передвинуть.
4. **Ruleset на `main`.** New ruleset -> New branch ruleset: Name `main-protect`, Enforcement Active, Target -> Include default branch. Включить: Restrict deletions, Block force pushes. Пункт Require a pull request before merging - по желанию: он защищает от случайной или злоумышленной правки workflow в `main` (workflow из `main` - то, что собирает и публикует релиз). Компромисс: вы работаете один, поэтому PR придётся открывать и одобрять самому (с Required approvals = 0), это неудобно, но даёт паузу и след в истории. Без PR вы пушите в `main` напрямую, и украденная сессия может изменить workflow и сразу выпустить релиз - в этом случае опираться нужно на пункты 3, 5, 6.
5. **Immutable releases** (если пункт есть в интерфейсе: функция новая и может быть недоступна). Settings -> General -> Releases -> Enable release immutability. После публикации релиза его файлы и тег нельзя подменить или удалить. CI уже публикует в два шага (черновик, затем публикация), как это требует функция. Важное следствие: ошибочный релиз не исправить, выпускайте новую версию (patch).
6. **Environment `release` с подтверждением.** Settings -> Environments -> New environment `release` -> Required reviewers: добавить себя (по желанию Prevent self-review выключить, раз вы один). Deployment branches and tags -> Selected branches and tags -> Add rule, тип Tag, паттерн `v*`. Теперь job `release` не стартует, пока вы не нажмёте Approve на странице запуска workflow: даже если кто-то запушит тег, он ничего не опубликует без вашего подтверждения. Подтверждайте только запуски, которые сами инициировали. Environment должен существовать до первого тега, иначе GitHub создаст его пустым, без защиты.
7. **Права Actions по умолчанию.** Settings -> Actions -> General -> Workflow permissions: Read repository contents and packages permissions. Галочку Allow GitHub Actions to create and approve pull requests - снять. (Workflow сам запрашивает `contents: write` только в job `release`.)

Проверка: перед первым релизом убедиться, что в Settings -> Rules видны оба ruleset со статусом Active, в Environments есть `release` с Required reviewers, а в списке токенов нет лишнего.

### Известный риск: выключение Windows во время установки

Скачанное обновление ставится тихо при выходе из приложения: `main.js` в `before-quit` вызывает `updater.installOnQuit()` (перехэш sha512 и проверка подписи, затем `quitAndInstall(true, false)`; встроенный `autoInstallOnAppQuit` выключен). При завершении сеанса Windows (`session-end`) установка не запускается. Если пользователь выключает Windows уже во время работы установщика, установка может прерваться. Это не ломает установленную версию надолго: скачанный установщик остаётся в кэше, установка повторится при следующем выходе из приложения (при необходимости можно переустановить вручную со страницы релиза). Принято как известный риск.

Установка идёт только для текущего пользователя (`build/installer.nsh`, `nsis.allowElevation: false`): без UAC и прав администратора, в `%LOCALAPPDATA%\Programs\Game Launcher`. Теги-пререлизы (`v1.2.3-beta.1`) CI отвергает: апдейтер пререлизы не берёт.

### План перехода на подпись

1. Одновременно с подключением SignPath завести переменную `SIGNPATH_REQUIRED=true`, чтобы ни один следующий релиз не вышел неподписанным.
2. Первая подписанная версия vN сразу содержит `build.publish.publisherName: ["SignPath Foundation"]` в `package.json` и собственную проверку подписи в приложении (аудит U4). CI проверит, что `publisherName` попал в `app-update.yml`. Клиенты на неподписанных версиях подпись не проверяют и примут vN по `sha512`: это последний переход на старой модели доверия, поэтому защита репозитория выше должна быть включена к этому моменту.
3. Начиная с vN, клиенты отвергают неподписанные и подписанные не через SignPath Foundation установщики (остаются на текущей версии, лечится ручной переустановкой). Полный DN в проверку не закреплять (он может меняться при перевыпуске сертификата).

## Подпись кода (SignPath)

Бесплатная подпись для open source: SignPath Foundation. Издатель в SmartScreen/свойствах файла будет «SignPath Foundation», не «MiyakoK1m». Пока секреты не заведены, сборка и релиз работают как раньше (без подписи). Политика проекта: `CODE_SIGNING.md`.

### Один раз, владельцу

1. **MFA.** Включить двухфакторную аутентификацию на GitHub (Settings -> Password and authentication) и в SignPath (обязательно для всех ролей).
2. **Заявка** на https://signpath.org (раздел Open Source / Apply). Указать: название Game Launcher; репозиторий https://github.com/MiyakoK1m/game-launcher (публичный); лицензия MIT (файл `LICENSE`); краткое описание (единая библиотека игр Steam/Epic/GOG/Ubisoft/EA/Battle.net для Windows); ссылку на `CODE_SIGNING.md` как политику подписи и приватности; что сборка идёт в GitHub Actions; что владелец единственный автор, ревьюер и одобряющий. Сверить актуальные требования на https://signpath.org/terms: проект должен быть уже выпущен и поддерживаться, без вредоносного и проприетарного кода.
3. **После одобрения** в портале SignPath (app.signpath.io):
   1. создать проект (Project), запомнить его slug;
   2. подключить GitHub как trusted build system (Trusted build systems -> GitHub.com) и привязать к проекту;
   3. создать Artifact configuration, загрузив `docs/signpath-artifact-configuration.xml` (slug запомнить; сверить с актуальной схемой в документации SignPath);
   4. создать Signing policy для релизов (например `release-signing`): сертификат SignPath Foundation, trusted build system обязателен, ручное одобрение (approval) от владельца, если политика его требует;
   5. создать пользователя CI и сгенерировать для него API-токен с правом отправлять запросы на эту политику.
4. **GitHub** -> Settings -> Secrets and variables -> Actions:
   - Secret `SIGNPATH_API_TOKEN` — API-токен CI-пользователя;
   - Variables `SIGNPATH_ORGANIZATION_ID` (ID организации из портала), `SIGNPATH_PROJECT_SLUG`, `SIGNPATH_SIGNING_POLICY_SLUG`, `SIGNPATH_ARTIFACT_CONFIGURATION_SLUG` (нужны все четыре);
   - Variable `SIGNPATH_REQUIRED` = `true` - после подключения подписи: тогда отсутствие настроек остановит релиз, а не выпустит его неподписанным.

### Чек-лист перед подачей заявки

- [ ] MFA включена на GitHub и в SignPath.
- [ ] **Сначала опубликовать первый релиз** (тег `v0.1.0`, неподписанный): SignPath Foundation требует, чтобы проект уже был выпущен в том виде, который будет подписываться.
- [ ] Страница загрузки (Releases / README) описывает функциональность; в README есть раздел «Code signing policy» со ссылкой на `CODE_SIGNING.md` и фразой атрибуции.
- [ ] `CODE_SIGNING.md`: роли со ссылками, политика приватности, изменение конфигурации системы (автозапуск), инструкции по удалению.
- [ ] Ruleset на теги `v*` (GitHub -> Settings -> Rules -> Rulesets -> New tag ruleset, паттерн `v*`): создавать, обновлять и удалять теги может только владелец. Тег является триггером подписи.
- [ ] В signing policy SignPath включено ручное одобрение каждого запроса на подпись.
- [ ] Конфигурация артефакта (`docs/signpath-artifact-configuration.xml`) сверена в портале (атрибуты `product-name`, `product-version`).

### Метаданные и версия

В конфигурации артефакта заданы ограничения метаданных: `product-name="Game Launcher"` и `product-version`. Версия там фиксированной строкой, поэтому **при каждом релизе** обновляйте `product-version` в `docs/signpath-artifact-configuration.xml` (и в портале SignPath) вместе с `version` в `package.json`, иначе подпись будет отклонена. Либо используйте механизм пользовательских параметров SignPath и входа `parameters` действия, если портал это поддерживает. Формат документации недоступен из среды подготовки: сверьте в портале. ProductName берётся из `productName` в `package.json`; `legalTrademarks`, `fileVersion` не переопределяются, поэтому версия во всех файлах одна. После первой сборки проверьте свойства обоих `.exe` («Подробно»): при расхождении формата версии (например `0.1.0` и `0.1.0.0`) поправьте значение в ограничении.

### Выпуск подписанной версии

1. Выпустить версию тегом `vX.Y.Z` (шаги 1-2 выше).
2. job `sign` создаст запрос в SignPath и будет ждать (до 30 минут). Если политика требует ручного одобрения, открыть ссылку на запрос (приходит письмом / в портале) и нажать Approve. Если не успеть за таймаут, job `sign` упадёт и релиз не опубликуется (черновик на этом этапе ещё не создан, он создаётся только в job `release`): перезапустить workflow (Re-run failed jobs) и одобрить быстрее.
   При подключении подписи рекомендуется вынести job `sign` в отдельный environment (например `signing`, Settings -> Environments): положить `SIGNPATH_API_TOKEN` в secrets этого environment (а не репозитория), ограничить его тегами `v*` (Deployment branches and tags) и включить Required reviewers. Тогда токен SignPath недоступен другим job и запускам, а подпись не стартует без вашего подтверждения; в job `sign` добавить `environment: signing`. Переменные `SIGNPATH_*` и `SIGNPATH_REQUIRED` можно оставить на уровне репозитория (их читает `signing-check`). Когда подпись обязательна (`SIGNPATH_REQUIRED=true`), CI на теге также требует `build.publish.publisherName` в `package.json` и иначе останавливает сборку.
3. После одобрения подписанные файлы попадут в артефакт `GameLauncher-windows-signed` и в GitHub Release.

### Ограничения

- SmartScreen-репутация копится постепенно: первое время предупреждение может сохраняться и у подписанных файлов, пока набирается число скачиваний.
- Подписываются только установщик и portable `.exe`; внутренние файлы (приложение внутри установщика, `Game Launcher.exe`) остаются неподписанными. Если SignPath при рассмотрении потребует подписи и внутреннего бинарника, понадобится двухэтапная сборка: `electron-builder --dir` -> подпись `win-unpacked` -> упаковка prepackaged-каталога в установщик и portable (задача на будущее).
- Реальная подпись проверена не была: она возможна только после одобрения заявки.

## Автообновление

Установленная (NSIS) версия обновляется через `electron-updater` с GitHub Releases. Portable-версия не обновляется автоматически: её `.exe` в `latest.yml` не входит.

### Файлы релиза

В релизе `vX.Y.Z` обязательны (CI прикладывает их сам, `fail_on_unmatched_files: true`):

| Файл | Зачем |
|---|---|
| `GameLauncher-Setup-X.Y.Z.exe` | установщик, который скачивает апдейтер |
| `latest.yml` | описание последней версии: `version`, имя файла, `sha512`, `size`; апдейтер читает его из релиза «Latest» |
| `GameLauncher-Setup-X.Y.Z.exe.blockmap` | карта блоков для дифференциального обновления (скачивается только изменившаяся часть); без него обновление всё равно работает, но качается целиком |
| `GameLauncher-Portable-X.Y.Z.exe` | portable, апдейтером не используется |

Имена в `latest.yml` должны совпадать с именами файлов релиза. Поэтому **нельзя вручную переименовывать, удалять или заменять файлы релиза** (в том числе подменять `.exe` своей сборкой): хэш в `latest.yml` перестанет совпадать, и апдейтер отклонит обновление. Нужна правка - выпускайте новую версию (новый тег). Не перезапускайте workflow целиком (Re-run all jobs) для уже созданного релиза: при существующем черновике или при включённых Immutable releases job `release` не сможет перезаписать файлы и упадёт или оставит смесь файлов. Если сбой случился после создания черновика (шаг `Create draft release` или `Publish release`): откройте Releases, проверьте черновик; если файлы полные и верные, опубликуйте его вручную (Edit -> Publish release, галочка pre-release снята); иначе удалите черновик вручную и только потом перезапустите workflow (Re-run failed jobs). Опубликованный релиз при Immutable releases исправить нельзя: выпускайте новую patch-версию.

### Порядок выпуска

1. Поднять `version` в `package.json` (SemVer) - апдейтер сравнивает версии, новая должна быть строго больше установленной.
2. Если включена подпись - обновить `product-version` в `docs/signpath-artifact-configuration.xml` (см. выше).
3. Тег `vX.Y.Z` строго равен `version` (CI это проверяет). Push тега - только с подтверждения владельца.
4. Дождаться job `release`; убедиться, что на странице релиза есть все файлы из таблицы.
5. Релиз должен быть опубликован как **Latest** и не быть **pre-release** и не быть черновиком (draft): апдейтер (`releaseType: release`) игнорирует pre-release и draft. CI сначала создаёт черновик, затем сам публикует его (`gh release edit --draft=false`) и проверяет, что он не остался черновиком. Если второй шаг упал, черновик остаётся и клиенты его не видят: проверьте логи и опубликуйте его вручную либо удалите черновик и затем перезапустите workflow (см. выше про Re-run). Не отмечайте релиз как pre-release вручную.

### Что происходит с подписью

Подпись меняет `.exe` (добавляется сертификат), значит `sha512` и `size` из `latest.yml` и содержимое `.blockmap`, посчитанные при сборке, становятся неверными. Поэтому для подписанных релизов job `update-info` после `verify-signature`:

1. запускает `node scripts/update-info.js refresh` - строит `.blockmap` для подписанного установщика (тот же код `app-builder-lib`, что использует electron-builder), переписывает `sha512` и `size` в `latest.yml`, проверяет согласованность;
2. сверяет хэш независимо (`openssl dgst -sha512`) и требует ровно 2 `.exe`;
3. публикует артефакт `GameLauncher-windows-final`, из которого `release` берёт файлы.

Если пересчёт или проверка не прошли, релиз не публикуется. Для неподписанных релизов файлы electron-builder публикуются как есть.

Дифференциальный blockmap подписанного файла строится без «областей» (regions), которые electron-builder использует для неподписанного файла: корректность не страдает, но доля переиспользуемых блоков при обновлении может быть чуть меньше.

SignPath получает отдельный артефакт `GameLauncher-windows-exe` только с двумя `.exe`: `latest.yml` и `.blockmap` не подписываются и в конфигурации артефакта не описаны.

### Если автообновление не находит версию

- Проверьте, что релиз не pre-release/draft и что `latest.yml` скачивается из релиза.
- Проверьте, что `version` в `latest.yml` больше установленной.
- Локально проверить сборку: `npm run dist`, затем `node scripts/update-info.js check dist <версия>`.

Требования: Node 22+ (локальная сборка: `npm ci && npm run dist`). Обновление actions — по полному SHA с комментарием версии; Dependabot для `github-actions` желателен.
