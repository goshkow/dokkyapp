"""Разрешение на объект, а не на каждый вызов.

Человек отвечает «да» один раз на файл, приложение, сайт, сервер MCP или узкую команду, и дальше все такие же
действия с этим объектом в этом чате идут без вопросов. Удаление, опасные команды и вызовы без понятного объекта
сюда не попадают: их спрашивают каждый раз.
Разрешения живут в памяти до перезапуска приложения и привязаны к владельцу и чату человека (вложенные агенты
пользуются разрешениями родительского чата).
"""

from __future__ import annotations

import json
import re
import threading
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit

# правки файла: одно «да» на файл покрывает все эти инструменты
FILE_EDIT_TOOLS = frozenset({
    "file.create", "file.write_patch", "file.edit", "file.search_replace", "patch.apply", "code.symbol_edit",
})
# прогоны проекта: «да» на вид прогона (тесты, сборка, проверки) в этом проекте
RUN_TOOLS = {
    "test.run": "тесты проекта",
    "build.run": "сборку проекта",
    "lint.run": "проверку стиля",
    "format.run": "форматирование кода",
    "qa.run": "проверки проекта",
    "quality.run": "мутационные тесты и покрытие",
    "devserver.start": "запуск dev-сервера",
    "devserver.stop": "остановку dev-сервера",
    "verification.run": "проверку проекта",
}
# локальные git-действия, которые не уходят наружу и откатываются: одно «да» на репозиторий
GIT_LOCAL_TOOLS = frozenset({
    "git.add", "git.commit", "git.checkout", "git.create_branch", "git.restore_file", "git.worktree_create",
    "git.stash", "git.pull", "git.merge",
})
# программы, которым узкое разрешение не выдаётся: через них можно выполнить что угодно
_OPEN_PROGRAMS = frozenset({
    "sh", "bash", "zsh", "dash", "ksh", "fish", "cmd", "powershell", "pwsh", "eval", "exec", "env", "sudo", "su",
    "doas", "xargs", "parallel", "watch", "ssh", "scp", "sftp", "rsync", "curl", "wget", "nc", "ncat", "telnet",
    "osascript", "open", "start", "invoke-expression", "iex", "python", "python3", "node", "ruby", "perl", "php",
    "lua",
})
# запускают другую программу или сценарий из своих аргументов: «да» действует на ту же команду целиком
_EXACT_PROGRAMS = frozenset({
    "setsid", "script", "expect", "command", "builtin", "source", ".", "busybox", "awk", "gawk", "mawk", "sed", "gsed",
    "vi", "vim", "nvim", "ex", "ed", "emacs", "tclsh", "osacompile", "launchctl", "crontab", "at", "systemctl",
    "tsx", "ts-node", "irb", "jshell", "wscript", "cscript", "mshta", "rundll32", "regsvr32", "wmic", "schtasks",
    "msbuild", "certutil", "bitsadmin", "bunx", "pnpx", "uvx", "pipx", "java", "jrunscript", "gem",
})
# обёртки ничего не меняют: разрешение - на команду под ними (timeout 60 npm test = npm test)
_WRAPPERS = frozenset({"nohup", "time", "timeout", "gtimeout", "nice", "caffeinate", "stdbuf"})
# переменные, которые не подставляют программе чужой код
_PLAIN_VARIABLES = frozenset({
    "CI", "NODE_ENV", "DEBUG", "FORCE_COLOR", "NO_COLOR", "LANG", "LC_ALL", "TZ", "PORT", "VERBOSE", "RUST_BACKTRACE",
    "PYTHONUNBUFFERED", "PYTHONDONTWRITEBYTECODE", "GOOS", "GOARCH", "CGO_ENABLED", "APP_ENV", "RAILS_ENV",
})
# запуск программы из окружения проекта: в разрешение входит её собственный шаблон (uv run pytest)
_RUNNERS = {"uv": {"run"}, "poetry": {"run"}, "bundle": {"exec"}, "npm": {"exec", "x"}, "pnpm": {"exec"}, "yarn": {"exec"}}
# поиск и архивы опасны только с флагами, которые запускают программу
_RUNNING_FLAGS = {
    "find": ("-exec", "-ok", "-delete", "-fprint", "-fls"), "fd": ("-x", "-X", "--exec"),
    "tar": ("-I", "--checkpoint-action", "--to-command", "--use-compress-program", "--rsh-command", "--info-script", "-F"),
}
_RUNNING_FLAGS["bsdtar"] = _RUNNING_FLAGS["tar"]
# подкоманды «выполни что угодно»: у docker run и uv run действие задаёт остаток строки
_RUN_ANYTHING = {
    **dict.fromkeys(("uv", "poetry", "deno", "docker", "podman", "kubectl", "bundle", "go", "mix"),
                    frozenset({"run", "exec", "eval", "apply", "x"})),
    **dict.fromkeys(("npm", "pnpm", "yarn", "bun"), frozenset({"exec", "x", "dlx", "node", "create", "init"})),
}
# остальные подкоманды git (config, bisect, submodule, rebase, псевдонимы) запускают чужую команду или меняют настройки
_GIT_SUBCOMMANDS = frozenset({
    "add", "commit", "status", "diff", "log", "show", "branch", "checkout", "switch", "restore", "stash", "merge", "pull",
    "fetch", "tag", "reset", "rev-parse", "ls-files", "blame", "cherry-pick", "revert", "mv", "rm",
})
# флаги, которыми программе подставляют другую программу, настройки или файл задания
_OPEN_FLAGS = frozenset({
    "--exec", "--exec-path", "--upload-pack", "--receive-pack", "--script-shell", "--shell", "--config", "--config-file",
    "--userconfig", "--globalconfig", "--config-env", "--git-dir", "--work-tree", "--prefix", "--cwd", "--dir",
    "--directory", "--file", "--makefile", "--eval", "--call", "--package", "--node-options", "--init-script",
    "--build-file", "--settings-file", "--project-dir", "--manifest-path", "--registry", "--index-url",
    "--extra-index-url", "--index", "--kubeconfig", "--context", "--host", "--volume", "--mount", "--privileged",
    "--require", "--import", "--loader", "--plugin", "--toolexec", "--gpg-sign",
})
_OPEN_SHORT_FLAGS = {
    "git": ("-c", "-C"), "make": ("-f", "-C", "-I", "-E"), "mvn": ("-f", "-s", "-gs"), "mvnw": ("-f", "-s", "-gs"),
    "gradle": ("-b", "-c", "-I", "-p", "-g"), "gradlew": ("-b", "-c", "-I", "-p", "-g"),
    "docker": ("-v", "-H", "-c", "-f"), "podman": ("-v", "-H", "-c", "-f"), "kubectl": ("-f", "-s", "-k"),
    "pip": ("-i", "-f"), "pip3": ("-i", "-f"), "npm": ("-C",), "pnpm": ("-C",), "npx": ("-c", "-p"), "rake": ("-f", "-r", "-e"),
}
# у этих программ подкоманда задаёт действие: npm test и npm publish - разные разрешения
_SUBCOMMAND_PROGRAMS = frozenset({
    "npm", "pnpm", "yarn", "bun", "npx", "pip", "pip3", "uv", "poetry", "cargo", "go", "git", "gh", "docker",
    "podman", "kubectl", "make", "gradle", "gradlew", "mvn", "mvnw", "dotnet", "swift", "xcodebuild", "flutter",
    "dart", "brew", "composer", "bundle", "rake", "mix", "deno", "ruff", "vite", "next", "expo",
})
# подкоманды, которые публикуют или уходят наружу: только каждый раз
_OUTWARD_SUBCOMMANDS = frozenset({
    "publish", "push", "deploy", "release", "login", "logout", "adduser", "token", "unpublish", "owner", "upload",
})
_SHELL_SYNTAX = re.compile(r"[;&|<>`\n]|\$\(|\$\{")
_SAFE_WORD = re.compile(r"^[\w.:@/+=,-]+$")


@dataclass(frozen=True)
class Scope:
    kind: str
    key: str
    label: str


# флаги ssh со значением: значение идёт следующим словом
_SSH_VALUE_FLAGS = frozenset({"-p", "-i", "-l", "-o", "-J", "-F", "-L", "-R", "-D", "-W", "-b", "-c", "-E", "-m", "-S"})
_SSH_HOST = re.compile(r"^(?:[\w.-]+@)?[\w.-]+$")


def _ssh_scope(words: list[str]) -> Scope | None:
    """ssh [флаги] [user@]host команда: разрешение на сервер, а не на каждую команду на нём."""
    index = 1
    while index < len(words) and words[index].startswith("-"):
        if words[index] in {"-o", "-F", "-J"} or words[index].startswith(("-o", "-F", "-J")):
            # свои настройки и прокси-команда меняют, куда и как идёт подключение
            return None
        index += 2 if words[index] in _SSH_VALUE_FLAGS else 1
    if index >= len(words) or not _SSH_HOST.match(words[index]):
        return None
    host = words[index].casefold()
    return Scope("host", host, f"команды на сервере {host} по SSH")


def _command_scope(command: str, *, narrow: bool = True) -> Scope | None:
    """На что распространится «да». Автопроверка (narrow) разрешает узко: лишняя проверка человеку не видна.
    Человек разрешает программу с подкомандой, как написано в вопросе, и второй раз его не спрашивают."""
    text = command.strip()
    if not text or _SHELL_SYNTAX.search(text):
        return None
    words = text.split()
    if any(not _SAFE_WORD.match(word) for word in words):
        return None
    return _words_scope(words) if narrow else _program_scope(words)


def _program_scope(words: list[str]) -> Scope | None:
    count = next((index for index, word in enumerate(words) if "=" not in word), len(words))
    given, rest = words[:count], words[count:]
    if not rest:
        return None
    scope = _pattern_scope(rest)
    if not given:
        return scope
    if scope is None or scope.kind != "cmd":
        # «CI=1 …» разрешило бы любую команду с этой переменной
        return _exact(words)
    if all(word.partition("=")[0] in _PLAIN_VARIABLES for word in given):
        return scope
    key = " ".join([*given, scope.key])
    return Scope("cmd", key, f"команды «{key} …»")


def _pattern_scope(words: list[str]) -> Scope | None:
    place = words[0].replace("\\", "/")
    program = place.rsplit("/", 1)[-1].casefold()
    if program in {"ssh", "ssh.exe"}:
        return _ssh_scope(words)
    program = program[:-4] if program.endswith((".exe", ".cmd", ".bat")) else program
    if program in _OPEN_PROGRAMS or program.startswith(("python", "pip")) and program not in _SUBCOMMAND_PROGRAMS:
        return None
    pattern = [_program_name(place, program)]
    if program in _SUBCOMMAND_PROGRAMS:
        rest = [word for word in words[1:] if not word.startswith("-")]
        if program in {"npm", "pnpm", "yarn", "bun"} and rest[:1] == ["run"] and len(rest) > 1:
            pattern += rest[:2]
        elif rest:
            # npx скачивает и запускает чужой пакет: разрешение только на точное имя пакета
            pattern.append(rest[0] if program == "npx" else rest[0].casefold())
        if program != "npx" and any(word in _OUTWARD_SUBCOMMANDS for word in pattern[1:]):
            return None
    key = " ".join(pattern)
    return Scope("cmd", key, f"команды «{key} …»")


def _program_name(place: str, program: str) -> str:
    """./npm из папки проекта - не тот npm, который разрешили: путь входит в разрешение."""
    return program if "/" not in place or place.casefold() in {"./gradlew", "./mvnw"} else place


def _exact(words: list[str]) -> Scope:
    text = " ".join(words)
    return Scope("cmd", "=" + text, f"эту же команду «{text}»")


def _unwrap(words: list[str]) -> tuple[list[str], bool]:
    """Команда без переменных и обёрток впереди; False - переменная может подменить то, что запустится."""
    plain = True
    while words:
        name, equals, _ = words[0].partition("=")
        if equals:
            plain = plain and name in _PLAIN_VARIABLES
            words = words[1:]
        elif words[0].casefold() in _WRAPPERS:
            wrapper, words = words[0].casefold(), words[1:]
            while words and words[0].startswith("-"):
                words = words[1:]
            if wrapper in {"timeout", "gtimeout", "nice"} and words and re.fullmatch(r"[\d.]+[smhd]?", words[0]):
                words = words[1:]
        else:
            break
    return words, plain


def _options(program: str, words: list[str]) -> tuple[list[str], list[str]]:
    """Флаги, которыми программе подставляют файл, папку или другую программу (со значением), и остальные слова."""
    short = _OPEN_SHORT_FLAGS.get(program, ())
    chosen, rest, index = [], [], 0
    while index < len(words):
        word = words[index]
        index += 1
        if word.split("=", 1)[0] in _OPEN_FLAGS or (short and word.startswith(short)):
            chosen.append(word)
            if "=" not in word and (word in _OPEN_FLAGS or word in short) and index < len(words) and not words[index].startswith("-"):
                chosen.append(words[index])
                index += 1
        elif not word.startswith("-"):
            rest.append(word)
    return chosen, rest


def _words_scope(original: list[str]) -> Scope | None:
    words, plain = _unwrap(original)
    if not words:
        return None
    place = words[0].replace("\\", "/")
    program = place.rsplit("/", 1)[-1].casefold()
    if program in {"ssh", "ssh.exe"}:
        return _ssh_scope(words) if plain else None
    program = program[:-4] if program.endswith((".exe", ".cmd", ".bat")) else program
    if program in _OPEN_PROGRAMS or program.startswith(("python", "pip")) and program not in _SUBCOMMAND_PROGRAMS | {"pipx"}:
        return None
    options, rest = _options(program, words[1:])
    if program in _SUBCOMMAND_PROGRAMS and any(word.casefold() in _OUTWARD_SUBCOMMANDS for word in rest[:2]):
        return None
    if not plain or program in _EXACT_PROGRAMS or any(word.startswith(_RUNNING_FLAGS.get(program, ("\0",))) for word in words[1:]):
        return _exact(original)
    pattern = [_program_name(place, program), *options]
    if program in _SUBCOMMAND_PROGRAMS:
        action = rest[0].casefold() if rest else ""
        if action and program in _RUNNERS and action in _RUNNERS[program]:
            inner = _words_scope(words[words.index(rest[0]) + 1:])
            # uv run --with пакет ...: флаги самого запуска меняют, что выполнится
            if inner is None or inner.kind != "cmd" or inner.key.startswith(("=", "-")) or options:
                return _exact(original)
            key = f"{pattern[0]} {action} {inner.key}"
            return Scope("cmd", key, f"команды «{key} …»")
        if action in _RUN_ANYTHING.get(program, ()) or program == "git" and action and action not in _GIT_SUBCOMMANDS:
            return _exact(original)
        if program in {"npm", "pnpm", "yarn", "bun"} and action == "run" and len(rest) > 1:
            pattern += rest[:2]
        elif program == "npx":
            # npx скачивает и запускает чужой пакет: разрешение только на точное имя пакета
            pattern += rest[:1]
        elif action:
            pattern.append(action)
    text_pattern = " ".join(pattern)
    return Scope("cmd", text_pattern, f"команды «{text_pattern} …»")


def _site(url: str) -> str:
    try:
        return (urlsplit(url).hostname or "").casefold()
    except ValueError:
        return ""


def _relative(path: str, workspace: Path | None) -> str:
    if workspace is None:
        return path
    try:
        return Path(path).resolve().relative_to(workspace.resolve()).as_posix()
    except (ValueError, OSError):
        return path


def _file_keys(tool: str, args: dict, workspace: Path | None) -> list[str]:
    """Пути, которые меняет вызов, в нормальном виде (абсолютные, без учёта регистра на Windows и macOS)."""
    values: list[str] = []
    for key in ("path", "source", "destination"):
        if isinstance(args.get(key), str):
            values.append(args[key])
    values.extend(item for item in args.get("paths") or [] if isinstance(item, str))
    if tool == "patch.apply" and isinstance(args.get("patch"), str):
        from koddi.tools.patches import parse_patch

        try:
            for patch in parse_patch(args["patch"]):
                # удаление файла патчем - не правка, разрешение на файл его не покрывает
                if patch.destination is None:
                    return []
                values.extend(item for item in (patch.source, patch.destination) if item)
        except (ValueError, TypeError):
            return []
    keys = []
    for value in values:
        candidate = Path(value).expanduser()
        if not candidate.is_absolute():
            if workspace is None:
                return []
            candidate = workspace / candidate
        try:
            resolved = candidate.resolve()
        except OSError:
            return []
        keys.append(resolved.as_posix().casefold())
    return keys


def action_scopes(tool: str, args: dict, workspace: Path | None, *, dangerous: bool = False,
                  chat_id: int | None = None, narrow: bool = True) -> list[Scope]:
    """Объекты, на которые человек может выдать разрешение одним ответом. Пусто - спрашивать каждый раз."""
    if dangerous:
        return []
    if tool == "computer.use":
        from koddi.computer_use.service import app_key, runs_commands, sensitive_app, target_app

        if args.get("command") == "screen-view" or str(args.get("command", "")).startswith("native-"):
            return []
        app = target_app(args, chat_id)
        # терминалы, пароли, настройки системы и сама Докки - только по одному действию
        if not app or sensitive_app(app):
            return []
        options = args.get("options") if isinstance(args.get("options"), dict) else {}
        # с аргументами запуска приложение может открыть чужой профиль или сценарий: автопроверка смотрит каждый такой запуск
        if narrow and args.get("command") == "launch" and (options.get("arg") or options.get("cwd")):
            start = json.dumps([options.get("arg"), options.get("cwd")], ensure_ascii=False)
            return [Scope("app-start", f"{app_key(app, chat_id)}:{start}", f"запуск {app} с этими же аргументами")]
        warning = " (в нём можно запускать команды и сценарии)" if runs_commands(app) else ""
        return [Scope("app", app_key(app, chat_id), f"приложение {app}{warning}")]
    if tool in FILE_EDIT_TOOLS:
        keys = _file_keys(tool, args, workspace)
        return [Scope("file", key, f"правки файла {_relative(key, workspace)}") for key in keys]
    if tool in RUN_TOOLS and workspace is not None:
        return [Scope("run", f"{tool}:{workspace.resolve().as_posix().casefold()}", RUN_TOOLS[tool])]
    if tool in GIT_LOCAL_TOOLS and workspace is not None:
        return [Scope("repo", workspace.resolve().as_posix().casefold(), "локальные действия git в этом проекте")]
    if tool == "git.fetch" and workspace is not None:
        from koddi.projects.gitconfig import fingerprint

        # «да» - на эти самые команды: если настройки репозитория изменятся, вопрос появится снова
        return [Scope("fetch", fingerprint(workspace), "git fetch с текущими настройками этого репозитория")]
    if tool == "shell.run":
        scope = _command_scope(str(args.get("command") or ""), narrow=narrow)
        return [scope] if scope else []
    if tool == "web.fetch" or tool.startswith("browser."):
        host = _site(str(args.get("url") or ""))
        return [Scope("site", host, f"сайт {host}")] if host else []
    if tool == "mcp.tool_call":
        server = str(args.get("server") or "")
        return [Scope("mcp", server, f"сервер MCP {server}")] if server else []
    if tool == "docs.lookup":
        return [Scope("mcp", "context7", "документацию Context7")]
    if tool == "cloud.video":
        return [Scope("cloud", tool, "разбор видео в облаке Докки")]
    if tool in {"cloud.image", "cloud.document"}:
        # файлы проекта уходят на сервер: разрешение не распространяется на другие наборы файлов
        sent = args.get("references") if tool == "cloud.image" else args.get("inputs")
        if sent:
            return []
        folder = str(args.get("save_to") or "dokky-cloud").strip().strip("/\\").casefold() or "dokky-cloud"
        label = "создание картинок в облаке Докки" if tool == "cloud.image" else "наброски документов в облаке Докки"
        # одно «да» - на одну папку результата: в другие папки проекта без вопроса не пишем
        return [Scope("cloud", f"{tool}:{folder}", f"{label} в папку {folder}")]
    return []


def project_edits(tool: str, args: dict, workspace: Path | None) -> str | None:
    """Ключ разрешения «все правки файлов проекта»: только если вызов правит файлы внутри папки проекта."""
    if tool not in FILE_EDIT_TOOLS or workspace is None:
        return None
    root = workspace.resolve().as_posix().casefold()
    keys = _file_keys(tool, args, workspace)
    if not keys or any(key != root and not key.startswith(root + "/") for key in keys):
        return None
    # .git/config и .git/hooks исполняются git-ом: правка там - это запуск команд, а не правка проекта
    if any(".git" in key[len(root):].split("/") for key in keys):
        return None
    return root


_lock = threading.Lock()
_granted: dict[tuple[str, int], set[tuple[str, str]]] = {}


def covered(owner: str, chat_id: int | None, scopes: list[Scope]) -> bool:
    if chat_id is None or not scopes:
        return False
    with _lock:
        granted = _granted.get((owner, chat_id), set())
        return all((scope.kind, scope.key) in granted for scope in scopes)


def grant(owner: str, chat_id: int | None, scopes: list[Scope]) -> None:
    if chat_id is None or not scopes:
        return
    with _lock:
        _granted.setdefault((owner, chat_id), set()).update((scope.kind, scope.key) for scope in scopes)


def grant_kind(owner: str, chat_id: int | None, kind: str, key: str) -> None:
    grant(owner, chat_id, [Scope(kind, key, "")])


def granted(owner: str, chat_id: int | None, kind: str, key: str) -> bool:
    return covered(owner, chat_id, [Scope(kind, key, "")])


def forget_chat(owner: str, chat_id: int) -> None:
    with _lock:
        _granted.pop((owner, chat_id), None)


def describe(scopes: list[Scope]) -> str:
    """Подпись для вопроса человеку: на что распространится «Разрешить»."""
    labels = list(dict.fromkeys(scope.label for scope in scopes if scope.label))
    if not labels:
        return ""
    if len(labels) > 3:
        return ", ".join(labels[:3]) + f" и ещё {len(labels) - 3}"
    return ", ".join(labels)
