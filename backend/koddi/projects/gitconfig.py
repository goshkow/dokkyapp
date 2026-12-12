"""Команды, которые git берёт из настроек самого репозитория.

Папку с готовым .git можно получить архивом, и в её .git/config бывают программы: фильтры файлов, внешний diff,
проверка подписи, транспорт, хуки. Обычный git status или git diff их выполняет. Поэтому git, который Докки
зовёт сама для чтения, такие команды не запускает, а действия (commit, pull, push) идут после решения человека
или проверки и работают как обычный git. Общие настройки человека (~/.gitconfig) не трогаем: это его выбор.
"""

from __future__ import annotations

import hashlib
import os
import re
import subprocess
from pathlib import Path

# core.fsmonitor - команда, которую git запускает даже на status; голый репозиторий внутри обычного клона
# может принести свой config, явный режим не даёт git его подхватить
SAFE_CONFIG = ("-c", "core.fsmonitor=false", "-c", "safe.bareRepository=explicit", "-c", "log.showSignature=false",
               "-c", "status.submoduleSummary=false")
_READ_CONFIG = ("-c", f"core.hooksPath={os.devnull}")
_READS = frozenset({"status", "diff", "log", "show", "rev-parse", "rev-list", "for-each-ref", "symbolic-ref", "ls-files", "config"})
# только эти чтения доходят до фильтров и могут докачать недостающие объекты
_SCANNED = frozenset({"status", "diff", "log", "show", "rev-list"})
_DIFF_COMMANDS = re.compile(r"diff\.external|diff\..+\.(?:command|textconv)", re.DOTALL)
_SIGNER = re.compile(r"gpg\.(?:.+\.)?program", re.DOTALL)
# git-lfs и git-crypt сами прописывают себя в репозиторий, это известные программы с постоянными аргументами
_KNOWN_COMMAND = re.compile(
    r'(?:git-lfs|git lfs) (?:clean -- %f|smudge (?:--skip )?-- %f|filter-process(?: --skip)?)'
    r'|"?git-crypt"? (?:clean|smudge|diff)(?: --key-name=[\w-]+)?')
# свой ключ или порт ssh для одного репозитория - обычная настройка, чужого кода в ней нет
_PLAIN_SSH = re.compile(
    r'(?:"?(?:/usr/bin/|/opt/homebrew/bin/|C:[/\\]+Windows[/\\]+System32[/\\]+OpenSSH[/\\]+)?ssh(?:\.exe)?"?)(?: (?:-F ~/\.ssh/config|-i (?:"[\w ./~@%+:\\-]+"|[\w./~@%+:\\-]+)|-p ?\d+|-l [\w.-]+|-[46vqCaT]+'
    r'|-o ?(?:IdentitiesOnly|IdentityAgent|StrictHostKeyChecking|UserKnownHostsFile|ConnectTimeout|ServerAliveInterval'
    r'|AddKeysToAgent|UseKeychain|BatchMode|LogLevel)=[\w./~-]+))*')
# вход через gh и glab: их команды настройки сами пишут эту строку
_KNOWN_HELPER = re.compile(r"!(?:/(?:opt/homebrew|usr/local|usr)/bin/)?(?:gh|glab) auth git-credential")
_FILTER = re.compile(r"filter\.(.+)\.(?:clean|smudge|process)", re.DOTALL)
_HOOK = re.compile(r"hook\.(.+)\.(?:command|event)", re.DOTALL)
_READ_KEYS = re.compile(r"diff\.external|diff\..+\.(?:command|textconv)|gpg\.(?:.+\.)?program", re.DOTALL)
_TRANSPORT_KEYS = re.compile(
    r"core\.(?:sshcommand|gitproxy|askpass|alternaterefscommand)|remote\..+\.(?:uploadpack|vcs)|protocol\.(?:ext\.)?allow"
    r"|gc\.recentobjectshook", re.DOTALL)
_ADDRESS_KEYS = re.compile(r"remote\..+\.(?:url|pushurl)|url\..+\.(?:insteadof|pushinsteadof)", re.DOTALL)
MAX_SUBMODULES = 500
# без этих слов в файле настроек запускать нечего: обычный репозиторий проверяется чтением файла, без процессов git
_READ_WORDS = re.compile(rb"include|filter|diff|hook|fsmonitor|gpg|promisor|partialclone|worktreeconfig", re.IGNORECASE)
_FETCH_WORDS = re.compile(rb"include|hook|sshcommand|gitproxy|askpass|alternaterefs|uploadpack|vcs|protocol|helper|::|promisor"
                          rb"|partialclone|worktreeconfig", re.IGNORECASE)
_HOOK_NAMES = ("post-index-change", "reference-transaction")
_BOOLEAN = frozenset({"", "true", "false", "yes", "no", "on", "off", "1", "0"})


class UnsafeRepository(OSError):
    """Настройки репозитория нельзя ни прочитать, ни обезвредить: git в нём не запускаем."""


def _hidden() -> int:
    return subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0


def _git_folders(folder: Path) -> tuple[Path, Path] | None:
    """Папка .git и общая папка репозитория (у worktree и подмодулей они в другом месте)."""
    place = folder / ".git"
    if place.is_file():
        # как git: убираем только перевод строки, иначе проверим одну папку, а он откроет другую
        text = place.read_text(encoding="utf-8").rstrip("\r\n")
        if not text.startswith("gitdir: "):
            return None
        place = folder / text[8:]
    common = place / "commondir"
    return (place, place / common.read_text(encoding="utf-8").rstrip("\r\n")) if common.is_file() else (place, place)


def _plain(root: Path, words: re.Pattern[bytes]) -> bool:
    """Точно ли настройки ничего не запускают. Сомнение - False: тогда разбирает сам git."""
    found = False
    try:
        for folder in (root, *root.parents):
            # git идёт вверх мимо негодной .git, поэтому чистыми должны быть все
            if (folder / "HEAD").is_file() and (folder / "objects").is_dir():
                return False
            if not (folder / ".git").exists():
                continue
            found = True
            places = _git_folders(folder)
            if places is None or words.search((places[1] / "config").read_bytes()):
                return False
            if any((places[1] / "hooks" / name).exists() for name in _HOOK_NAMES):
                return False
    except (OSError, ValueError):
        return False
    return found


def own_settings(root: Path) -> list[tuple[str, str]]:
    """(ключ, значение) из .git/config, config.worktree и подключённых ими файлов; вне репозитория - пусто."""
    for scoped in (True, False):
        # --show-scope есть с git 2.26; старому хватит --local, config.worktree он почти не использует
        flags = ("--show-scope",) if scoped else ("--local", "--includes")
        proc = subprocess.run(["git", *SAFE_CONFIG, "config", "--null", *flags, "--list"], cwd=root, capture_output=True,
                              stdin=subprocess.DEVNULL, timeout=15, check=False, creationflags=_hidden())
        if proc.returncode == 0:
            break
    else:
        error = proc.stderr.decode("utf-8", errors="replace")
        if "git" in error and ("not a git repository" in error or "inside a git" in error or "--local" in error):
            return []
        raise UnsafeRepository("не удалось прочитать настройки репозитория git")
    fields = proc.stdout.decode("utf-8", errors="surrogateescape").split("\0")
    if scoped:
        pairs = [entry for scope, entry in zip(fields[::2], fields[1::2]) if scope in {"local", "worktree"}]
    else:
        pairs = [entry for entry in fields if entry]
    return [(key, value) for key, _, value in (entry.partition("\n") for entry in pairs)]


def _lazy_fetch(settings: list[tuple[str, str]]) -> bool:
    return any(key == "extensions.partialclone" or key.endswith((".promisor", ".partialclonefilter")) for key, _ in settings)


def _transport(settings: list[tuple[str, str]]) -> list[str]:
    found = []
    for key, value in settings:
        if key == "core.sshcommand" and _PLAIN_SSH.fullmatch(value.strip()):
            continue
        if _TRANSPORT_KEYS.fullmatch(key):
            found.append(key)
        elif _ADDRESS_KEYS.fullmatch(key) and ("::" in value or "::" in key):
            found.append(key)
        elif re.fullmatch(r"credential\.(?:.+\.)?helper", key, re.DOTALL) and re.match(r"!|/|~|[A-Za-z]:", value.strip()) \
                and not _KNOWN_HELPER.fullmatch(value.strip()):
            # короткое имя (store, osxkeychain, manager) - обычная программа git из PATH
            found.append(key)
    return found


def _hooks(root: Path, *names: str) -> list[str]:
    proc = subprocess.run(["git", *SAFE_CONFIG, "rev-parse", "--git-path", "hooks"], cwd=root, capture_output=True, text=True,
                          encoding="utf-8", errors="replace", stdin=subprocess.DEVNULL, timeout=15, check=False, creationflags=_hidden())
    if proc.returncode != 0:
        return []
    folder = root / proc.stdout.strip()
    return [f"hooks/{name}" for name in names if (folder / name).is_file()]


def fetch_commands(root: Path) -> list[str]:
    """Что из настроек репозитория выполнит git fetch. Фильтры и diff он не трогает, за них не спрашиваем."""
    if _plain(root, _FETCH_WORDS):
        return []
    try:
        settings = own_settings(root)
        return _transport(settings) + [key for key, _ in settings if _HOOK.fullmatch(key)] + _hooks(root, "reference-transaction")
    except (OSError, subprocess.SubprocessError) as exc:
        return [] if isinstance(exc, FileNotFoundError) else ["config"]


def repository_commands(root: Path) -> list[str]:
    """Что из настроек репозитория выполнится при обычном чтении: имена ключей, без значений."""
    if _plain(root, _READ_WORDS):
        return []
    try:
        settings = own_settings(root)
        found = [key for key, value in settings
                 if (_FILTER.fullmatch(key) or _READ_KEYS.fullmatch(key)) and not _KNOWN_COMMAND.fullmatch(value.strip())
                 or _HOOK.fullmatch(key) or key == "core.fsmonitor" and value.strip().casefold() not in _BOOLEAN]
        if _lazy_fetch(settings):
            found += _transport(settings)
        return found + _hooks(root, *_HOOK_NAMES)
    except (OSError, subprocess.SubprocessError) as exc:
        # нет самого git - выполнять нечему; всё остальное считаем опасным
        return [] if isinstance(exc, FileNotFoundError) else ["config"]


def fingerprint(root: Path) -> str:
    """Отпечаток всего, что репозиторий заставит git выполнить при fetch: меняется вместе с настройками и хуками."""
    total = hashlib.sha256(str(root.resolve()).encode())
    try:
        for key, value in sorted(own_settings(root)):
            total.update(f"{key}\0{value}\0".encode("utf-8", errors="surrogateescape"))
        proc = subprocess.run(["git", *SAFE_CONFIG, "rev-parse", "--git-path", "hooks"], cwd=root, capture_output=True, text=True,
                              encoding="utf-8", errors="replace", stdin=subprocess.DEVNULL, timeout=15, check=False, creationflags=_hidden())
        folder = root / proc.stdout.strip()
        for name in _HOOK_NAMES:
            if proc.returncode == 0 and (folder / name).is_file():
                total.update(name.encode() + (folder / name).read_bytes())
    except (OSError, subprocess.SubprocessError):
        # не прочитали - разрешение ни с чем не совпадёт
        total.update(os.urandom(16))
    return total.hexdigest()


_listed: dict[Path, tuple[tuple[int, int], list[Path]]] = {}


def _submodules(root: Path) -> list[Path]:
    """Подмодули по индексу: в .gitmodules их может и не быть. Список помним, пока индекс не изменился."""
    try:
        places = _git_folders(root)
        info = (places[0] / "index").stat() if places else None
    except (OSError, ValueError):
        info = None
    stamp = (info.st_mtime_ns, info.st_size) if info else None
    known = _listed.get(root)
    if stamp and known and known[0] == stamp:
        return known[1]
    output = read_text(root, "ls-files", "-z", "--stage")
    found = [root / entry.partition("\t")[2] for entry in (output or "").split("\0") if entry.startswith("160000 ")]
    if stamp and output is not None:
        if len(_listed) > 2000:
            _listed.clear()
        _listed[root] = (stamp, found)
    return found


def _top(root: Path) -> Path:
    return next((path for path in (root, *root.parents) if (path / ".git").exists()), root)


def submodule_commands(root: Path, *, network: bool = False) -> list[str]:
    """Команды из настроек подмодулей, включая вложенные."""
    queue, found, seen = [_top(root)], [], 0
    while queue:
        for path in _submodules(queue.pop()):
            if not (path / ".git").exists():
                continue
            seen += 1
            if seen > MAX_SUBMODULES:
                return ["submodules"]
            found += [f"{path.name}: {key}" for key in (fetch_commands if network else repository_commands)(path)]
            queue.append(path)
    return found


def _skips_submodules(root: Path) -> bool:
    """Внутрь подмодулей заходим, как обычный git, если их настройки ничего не запускают."""
    return not (_top(root) / ".gitmodules").is_file() or bool(submodule_commands(root))


def shell_read_commands(root: Path) -> list[str]:
    """То же для git, который человек или агент запускает в оболочке: он заходит и в подмодули со своим config."""
    return repository_commands(root) or submodule_commands(root)


def _neutral(settings: list[tuple[str, str]]) -> list[str]:
    changed: dict[str, None] = {}
    for key, value in settings:
        if _SIGNER.fullmatch(key):
            # формат с %G? и tag --verify зовут программу проверки подписи
            changed[f"{key}=false"] = None
            continue
        if (match := _FILTER.fullmatch(key)) and not _KNOWN_COMMAND.fullmatch(value.strip()):
            names = [f"filter.{match[1]}.{item}=" for item in ("clean", "smudge", "process")] + [f"filter.{match[1]}.required=false"]
        elif match := _HOOK.fullmatch(key):
            names = [f"hook.{match[1]}.enabled=false"]
        else:
            continue
        if "=" in match[1]:
            # git делит -c по первому «=»: такое имя не перекрыть, а в жизни оно не встречается
            raise UnsafeRepository("в настройках репозитория недопустимое имя фильтра или хука")
        changed.update(dict.fromkeys(names))
    return [part for item in changed for part in ("-c", item)]


def is_read(args: tuple[str, ...] | list[str]) -> bool:
    return bool(args) and (args[0] in _READS or tuple(args[:2]) in {("worktree", "list"), ("stash", "list")}
                           or args[0] == "remote" and tuple(args[1:2]) in {(), ("-v",), ("get-url",)})


def command(root: Path, args: tuple[str, ...] | list[str]) -> tuple[list[str], dict[str, str]]:
    """Полная команда git и добавка к окружению. Чтение не выполняет ничего из настроек репозитория."""
    if not is_read(args):
        return ["git", *SAFE_CONFIG, *args], {}
    extra: list[str] = []
    env: dict[str, str] = {"GIT_OPTIONAL_LOCKS": "0"}
    flags: tuple[str, ...] = ()
    if args[0] in _SCANNED and not _plain(root, _READ_WORDS):
        settings = own_settings(root)
        extra = _neutral(settings)
        if args[0] in {"diff", "log", "show"} and any(_DIFF_COMMANDS.fullmatch(key) for key, _ in settings):
            # программы для diff из ~/.gitconfig человек выбрал сам, они работают; эти пришли вместе с репозиторием
            flags = ("--no-ext-diff", "--no-textconv")
        if _lazy_fetch(settings) and _transport(settings):
            # недостающий объект git скачал бы командой из config: остаёмся без него
            env |= {"GIT_NO_LAZY_FETCH": "1", "GIT_ALLOW_PROTOCOL": ""}
    if args[0] in {"status", "diff"} and _skips_submodules(root):
        # в подмодуле свой config, и git status внутри него выполнил бы его команды
        flags += ("--ignore-submodules=dirty",)
    return ["git", *SAFE_CONFIG, *_READ_CONFIG, *extra, args[0], *flags, *args[1:]], env


def read(root: Path, *args: str, timeout: int = 15) -> subprocess.CompletedProcess:
    """Чтение из репозитория для самой Докки: вывод байтами, без вопросов в терминале."""
    if not is_read(args):
        raise ValueError(f"git {args[0] if args else ''} - не чтение")
    argv, env = command(root, args)
    return subprocess.run(argv, cwd=root, capture_output=True, stdin=subprocess.DEVNULL, timeout=timeout, check=False,
                          creationflags=_hidden(), env={**os.environ, "GIT_TERMINAL_PROMPT": "0", **env})


def read_text(root: Path, *args: str, timeout: int = 15) -> str | None:
    """Вывод чтения или None, если git не ответил, не установлен или папка не репозиторий."""
    try:
        proc = read(root, *args, timeout=timeout)
    except (OSError, subprocess.SubprocessError):
        return None
    return proc.stdout.decode("utf-8", errors="replace") if proc.returncode == 0 else None
