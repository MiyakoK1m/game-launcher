# Как выпустить версию

1. Поднять `version` в `package.json` (SemVer, напр. `0.2.0`) и обновить `package-lock.json`:
   `npm version 0.2.0 --no-git-tag-version`. Закоммитить в `main`.
2. Создать и отправить тег (**push только с подтверждения владельца**):
   `git tag v0.2.0 && git push origin v0.2.0`. Версия тега должна совпадать с `version` в `package.json`.
3. CI (`.github/workflows/build.yml`):
   - job `build` (windows-latest): `npm ci` → `npm test` → `electron-builder --win` → артефакт `GameLauncher-windows`;
   - job `release` (только для тегов `v*`, единственный с `contents: write`): скачивает артефакт и публикует GitHub Release с файлами `.exe`.
   На push в `main` и ручном запуске (`workflow_dispatch`) собирается только артефакт, релиз не создаётся.
4. Где взять exe: страница релиза на GitHub (Releases) или вкладка Actions → запуск → Artifacts.
   - `GameLauncher-Setup-<версия>.exe` — установщик (NSIS);
   - `GameLauncher-Portable-<версия>.exe` — портативная версия.
5. SmartScreen: сборка не подписана (`CSC_IDENTITY_AUTO_DISCOVERY: false`), поэтому Windows покажет
   «Windows защитил ваш компьютер» → «Подробнее» → «Выполнить в любом случае». Подпись Authenticode появится,
   когда будет сертификат (секреты `CSC_LINK`, `CSC_KEY_PASSWORD` в GitHub Secrets; убрать `CSC_IDENTITY_AUTO_DISCOVERY: false`).

Требования: Node 22+ (локальная сборка: `npm ci && npm run dist`). Обновление actions — по полному SHA с комментарием версии; Dependabot для `github-actions` желателен.
