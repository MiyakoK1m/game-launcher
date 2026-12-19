---
description: Спроектировать и создать каркас нового приложения для ПК и/или Android
argument-hint: <идея приложения>
---

Новый проект: $ARGUMENTS

1. `product-analyst`: спецификация MVP (только самое необходимое для первой версии).
2. `architect`: выбор стека для ПК и Android, нужен ли общий код (KMP) и сервер; ADR и план. Покажи мне решение по стеку и дождись подтверждения.
3. После подтверждения:
   - создай каркас проектов (исполнители: `shared-core-developer`, `desktop-developer`, `android-developer`, при необходимости `backend-developer`);
   - `devops-engineer`: CI на GitHub Actions (сборка + тесты на PR);
   - `ui-ux-designer`: дизайн-токены и базовая тема;
   - `tech-writer`: README и CONTRIBUTING.
4. Убедись, что всё собирается и пустые тесты проходят. Заполни раздел «Проект» в CLAUDE.md.
5. Дай итог и список следующих задач.
