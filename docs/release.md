# Как выпустить версию

1. Поднять `version` в `package.json` (SemVer, напр. `0.2.0`) и обновить `package-lock.json`:
   `npm version 0.2.0 --no-git-tag-version`. Закоммитить в `main`.
2. Создать и отправить тег (**push только с подтверждения владельца**):
   `git tag v0.2.0 && git push origin v0.2.0`. Версия тега должна совпадать с `version` в `package.json`.
3. CI (`.github/workflows/build.yml`):
   - job `build` (windows-latest): `npm ci` → `npm test` → `electron-builder --win` → артефакт `GameLauncher-windows`;
   - job `signing-check` (только теги `v*`): проверяет переменные `SIGNPATH_ORGANIZATION_ID`, `SIGNPATH_PROJECT_SLUG`, `SIGNPATH_SIGNING_POLICY_SLUG`, `SIGNPATH_ARTIFACT_CONFIGURATION_SLUG` (токен в этот job не передаётся): заданы все четыре - подпись включена; задана часть - ошибка; ни одной - неподписанный релиз, если не стоит `SIGNPATH_REQUIRED=true` (тогда ошибка);
   - job `sign` (только теги `v*` и только если подпись настроена): отправляет артефакт в SignPath, публикует `GameLauncher-windows-signed` (ожидание до 30 минут);
   - job `verify-signature` (windows-latest, если была подпись): `Get-AuthenticodeSignature` обоих `.exe`, статус должен быть `Valid`, издатель - SignPath Foundation;
   - job `release` (только для тегов `v*`, единственный с `contents: write`): публикует GitHub Release с подписанными `.exe` и телом со ссылкой на `CODE_SIGNING.md` и фразой атрибуции SignPath, а если подпись не настроена - с неподписанными и ссылкой без этой фразы. Если подпись настроена, но `signing-check`, `sign` или `verify-signature` не прошли, релиз не публикуется.
   На тегах `build` также проверяет, что тег совпадает с `version` в `package.json`, и не использует кэш npm.
   На push в `main` и ручном запуске (`workflow_dispatch`) собирается только артефакт, релиз не создаётся.
4. Где взять exe: страница релиза на GitHub (Releases) или вкладка Actions → запуск → Artifacts.
   - `GameLauncher-Setup-<версия>.exe` — установщик (NSIS);
   - `GameLauncher-Portable-<версия>.exe` — портативная версия.
5. SmartScreen: сборка не подписана (`CSC_IDENTITY_AUTO_DISCOVERY: false`), поэтому Windows покажет
   «Windows защитил ваш компьютер» → «Подробнее» → «Выполнить в любом случае». Подпись появится после настройки SignPath (раздел ниже).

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
2. job `sign` создаст запрос в SignPath и будет ждать (до 30 минут). Если политика требует ручного одобрения, открыть ссылку на запрос (приходит письмом / в портале) и нажать Approve. Если не успеть за таймаут, job упадёт и релиз не опубликуется; перезапустить workflow (Re-run) и одобрить быстрее.
3. После одобрения подписанные файлы попадут в артефакт `GameLauncher-windows-signed` и в GitHub Release.

### Ограничения

- SmartScreen-репутация копится постепенно: первое время предупреждение может сохраняться и у подписанных файлов, пока набирается число скачиваний.
- Подписываются только установщик и portable `.exe`; внутренние файлы (приложение внутри установщика, `Game Launcher.exe`) остаются неподписанными. Если SignPath при рассмотрении потребует подписи и внутреннего бинарника, понадобится двухэтапная сборка: `electron-builder --dir` -> подпись `win-unpacked` -> упаковка prepackaged-каталога в установщик и portable (задача на будущее).
- Реальная подпись проверена не была: она возможна только после одобрения заявки.

Требования: Node 22+ (локальная сборка: `npm ci && npm run dist`). Обновление actions — по полному SHA с комментарием версии; Dependabot для `github-actions` желателен.
