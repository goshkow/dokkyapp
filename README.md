# Докки

Настольный клиент Докки и локальная среда разработки с серверным AI. Бэкенд на
Python/FastAPI крутит агентный цикл и локальные инструменты, интерфейс на
React/TypeScript открывается в новой оболочке Rust + Tauri 2 или в прежнем окне PySide6.
Код Tauri общий для Windows, macOS и Linux, всё платформенное
(окно, хранение токена, оболочка агента, автозапуск) лежит в отдельных модулях.

Лицензия: [PolyForm Noncommercial 1.0.0](LICENSE) - исходники открыты для чтения, личного
и некоммерческого использования и правок, коммерческое использование без разрешения автора
не допускается.

Сторонние компоненты и их лицензии: [THIRD_PARTY.md](THIRD_PARTY.md), в самом приложении -
Настройки -> О приложении -> Open Source Licenses.

## Linux для Ubuntu 24.04 amd64

Для компьютеров с процессором Intel или AMD x86-64 предусмотрен пакет `.deb`.
Для установки из [релиза 1.3.0](https://github.com/goshkow/dokkyapp/releases/tag/v1.3.0)
понадобятся `Dokky-1.3.0-Linux-amd64.deb` и `SHA256SUMS-linux.txt`.
Сохраните оба файла в одну папку, откройте в ней терминал и проверьте контрольную сумму перед установкой.

```sh
sha256sum --check SHA256SUMS-linux.txt &&
  sudo apt install ./Dokky-1.3.0-Linux-amd64.deb
```

Запускайте Докки из меню приложений или командой `dokky` от обычного пользователя.
APT установит системный WebKitGTK. Для входа разблокируйте хранилище паролей Secret Service.
Обновляйте вручную той же командой с файлами новой версии. Профиль хранится в
`${XDG_DATA_HOME:-$HOME/.local/share}/dokky` отдельно от программы.

## Локальная сборка Tauri

[Инструкция для Windows, macOS и Linux](docs/TAURI.md) описывает отдельную сборку,
проверку переноса профиля и замеры производительности. В Windows для проверки
на отдельном профиле используйте `dist_tauri\Dokky-Tauri.cmd`. Этот файл запускает
последнюю сборку, прошедшую обязательную проверку окна.
Релизные сценарии собирают Tauri. На Windows и macOS старую оболочку Qt можно запустить отдельно для сравнения.

## Запуск на Qt

Нужны Windows или macOS 14.4+, Python 3.11+ и аккаунт Докки.

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -e ".[dev]"
python -m playwright install chromium
koddi
```

Если в Windows подвисает окно, полностью выйдите из Докки через меню в трее.
Запустите [Dokky-local.cmd](Dokky-local.cmd) из корня проекта. Он открывает локальную
версию со штатным профилем и использует Python из `.venv` или
`%LOCALAPPDATA%\DokkyDev\dokkyapp\venv`. Если уже запущена другая копия с тем же
профилем, откроется её окно.

Флаг `--prefer-software` этого запуска выбирает **Процессор (WARP)**, пока вы
не выбрали режим вручную. В разделе **Настройки → Система → Отрисовка** доступны
видеокарта, WARP и аварийный режим без Direct3D. WARP может сильнее нагружать
процессор. Режим без Direct3D предназначен для сбоев самого WARP и может
замедлить прокрутку. После смены режима полностью перезапустите Докки.
При аварийном выходе программа попробует следующий режим при запуске.

На macOS запустите приложение из виртуального окружения.

```bash
python3.11 -m venv .venv
source .venv/bin/activate
python -m pip install -e ".[dev]"
python -m playwright install chromium
koddi
```

В приложении нажмите **Войти с помощью Докки** и закончите вход в браузере. Свои серверы
моделей, ручной ввод ключа и локальные LLM не поддерживаются.

Настройки, история разработки и токен лежат вне исходников: `%LOCALAPPDATA%\Koddi` на
Windows (токен под DPAPI) и `~/Library/Application Support/Koddi` на macOS (ключ шифрования
токена - файл `dokky-session.key` с правами 0600).

Чтобы посмотреть интерфейс в браузере, без окна:

```bash
koddi-backend
```

Дальше откройте `http://127.0.0.1:8765/ui/`. Бэкенд слушайте только на loopback: у его
инструментов есть доступ к выбранным рабочим папкам.

## Что умеет

- Серверные чаты Докки: поиск, потоковые ответы, источники, вложения, библиотека.
- Отдельные локальные проекты и чаты разработки.
- Свой агентный цикл с native tool calls, без жёсткого лимита шагов.
- Чтение, поиск и правка файлов, команды, проверки, Git, браузер, веб-поиск.
- Планирование без записи файлов и запуск сохранённого плана.
- Разрешения, остановка задачи, журнал действий, просмотр изменений и откат.
- Правила `AGENTS.md`, MCP, навыки, память проекта, сжатие длинной истории.
- Computer Use включается отдельно в «Настройки → Разработка».
  Работает через agent-desktop (Apache-2.0, `python scripts/fetch_agent_desktop.py`
  скачивает его для этой платформы). На macOS нужны разрешения Accessibility и Screen Recording.
  В Linux управление возможно только с отдельным разрешением на весь экран на один ход, максимум на пять минут.
  В Wayland ввод и снимки экрана могут быть ограничены. Для этих функций можно попробовать сеанс X11.

Ограничения контекста и генерации задаёт сервер Докки.

## Проверки

```bash
python -m pytest -q
python -m ruff check backend tests scripts
cd frontend && npm ci --ignore-scripts && npm run typecheck && npm test && npm run build
python scripts/smoke_next.py
python scripts/smoke_web.py
```

В Windows `python scripts/benchmark_windows_ui.py --software` запускает локальный
код на временном профиле с тестовыми чатами и встроенной страницей. Оставьте
окно видимым. Скрипт выводит интервалы между вызовами `requestAnimationFrame`
в миллисекундах и число пауз дольше 50 мс. Флаг `--rate 4` замедляет выполнение
кода в Chromium для проверки под нагрузкой.

`smoke_web.py` поднимает отдельный бэкенд с временным профилем и тестовым AI.
`smoke_dokky.py` гоняет облачный интерфейс на `http://127.0.0.1:8878/ui/` с подменёнными
ответами API, платных запросов не шлёт. `smoke_live_plan.py` запускается только вручную: он
ходит в настоящий AI под вашим аккаунтом и тратит лимиты.

## Сборка

Подготовьте окружение по [инструкции Tauri](docs/TAURI.md#подготовка). В Windows нужны WebView2, Rust, компилятор и .NET SDK 8. Сценарий ниже берёт путь последней успешно проверенной сборки.

```powershell
$exe = python scripts/build_tauri_windows.py | Select-Object -Last 1
if ($LASTEXITCODE) { throw 'Ошибка сборки' }
python scripts/build_installer.py --dist (Split-Path $exe) --out dist_release
python scripts/smoke_installer.py (Get-Item dist_release/*-Setup.exe).FullName
python scripts/smoke_tauri_upgrade.py (Get-Item dist_release/*-portable.zip).FullName
```

Оба пакета содержат `Dokky.exe`, который запускает окно и сервер из папки `app-<версия>`. Это позволяет обновлять приложение в каталоге пользователя без прав администратора.

macOS:

```bash
python -m playwright install chromium-headless-shell
PYTHON="$(command -v python)" bash scripts/build_macos.sh dist_macos
python scripts/smoke_tauri_upgrade.py "dist_macos/Докки.app"
```

Получится `dist_macos/Докки.app` с оболочкой Tauri и сервером Nuitka. Если нет настроенного сертификата, подпись ad-hoc и скачанное
приложение придётся разрешать вручную в настройках macOS. Для нормальной раздачи нужен
Developer ID и нотаризация, подробности в [docs/MACOS_DISTRIBUTION.md](docs/MACOS_DISTRIBUTION.md).

DMG из готового `.app`:

```bash
python3 -m venv build_dmg_tools/venv
build_dmg_tools/venv/bin/python -m pip install -r requirements-dmg.txt
build_dmg_tools/venv/bin/python scripts/build_macos_dmg.py \
  'dist_macos/Докки.app' --output dist_dmg/Dokky-1.3.0-macOS-arm64.dmg
```

Макет и перерисовка фона - в [assets/dmg](assets/dmg/README.md). Приложение в образ кладётся
как есть, без повторной подписи и нотаризации.

## Релиз

Перед сборкой согласуйте версии в `pyproject.toml`, `backend/koddi/__init__.py`, `src-tauri/Cargo.toml` и записи `dokky` в Cargo.lock. Обновите [CHANGELOG.md](CHANGELOG.md).

В GitHub Actions откройте «Сборка Докки», нажмите **Run workflow** и выберите `all`, `windows`, `macos` или `linux`. Для отдельной сборки на Apple Silicon выберите `macos-arm64`, на Intel — `macos-intel`. Сборка выполняет проверки и прикрепляет к запуску артефакты выбранных платформ. Сценарий не создаёт тег или релиз.

Для добавления Linux в существующий релиз используйте отдельный сценарий «Release Linux» с `run_id` [успешной сборки из main](docs/TAURI.md#артефакты-github-actions).

Для отдельной публикации доступны «Release Windows» и «Release macOS». По умолчанию они также только собирают файлы. Параметр `publish` включает публикацию, `draft` оставляет новый релиз черновиком. Для готового релиза проверьте совпадение версии, тега и коммита. Отправка тега сама по себе сборку не запускает.

```bash
git tag v1.3.0
git push origin v1.3.0
```

Файлы релиза называются строго `Dokky-<версия>-macOS-arm64.dmg`, `Dokky-<версия>-Windows-x64-Setup.exe`
и так далее: зеркало обновлений берёт их по шаблону. Релиз публикуется не черновиком и не пре-релизом.

Если в секретах репозитория есть `WINDOWS_SIGNING_CERT` (PFX в base64) и
`WINDOWS_SIGNING_PASSWORD`, exe подписываются. Без них всё собирается без подписи.

## Репозиторий

В Git лежат исходники, тесты, ресурсы интерфейса и скрипты сборки. Кэши, зависимости,
локальные профили, базы, токены, логи и сборки в него не попадают. Перед пушем:

```bash
python scripts/check_repository.py
```

Он смотрит версии файлов из индекса Git и ищет узнаваемые форматы секретов. Это не замена
ручной проверке `git diff --cached`.

Перед сборкой обновите каталог лицензий зависимостей: `python scripts/build_license_catalog.py`.
Про безопасность и разрешения агента: [SECURITY.md](SECURITY.md).
