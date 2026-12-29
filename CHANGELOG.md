# История изменений

Формат основан на [Keep a Changelog](https://keepachangelog.com/ru/1.1.0/),
версии — по [SemVer](https://semver.org/lang/ru/).

## [Не выпущено]

### Добавлено

- Проектная документация: видение, требования к MVP, архитектура, дорожная карта, процесс разработки, ADR.
- Лицензия MIT, README, `.gitignore`, CHANGELOG.
- Каркас приложения: Tauri 2 + React 19 + TypeScript + Vite + Tailwind CSS v4, стартовый экран со светлой и тёмной темой.
- Rust-ядро `crates/treenote-core` (отдельный крейт) и команда `core_version` для проверки IPC.
- Линтеры и форматирование (ESLint, Prettier, rustfmt, clippy), тесты (Vitest, cargo test).
- CI GitHub Actions: фронтенд и Rust на Ubuntu и Windows; шаблоны Issues и Pull Request.
