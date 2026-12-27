from __future__ import annotations

import fnmatch
import os
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit

READ_ONLY_TOOLS = {
    "computer.status",
    "workspace.inspect",
    "system.info",
    "project.map",
    "task.history",
    "chat.search",
    "chat.read",
    'attachment.read',
    'attachment.view',
    "tool.output_read",
    "project.instructions",
    "directory.tree",
    "directory.list",
    "file.read",
    "file.read_many",
    "file.metadata",
    "file.read_range",
    "file.read_chunk",
    "ignore.rules_read",
    "search.text",
    "search.files",
    "symbol.search",
    "code.outline",
    "code.references",
    "code.definition",
    "code.impact",
    "context.retrieve",
    "skill.load",
    "skill.search",
    "git.status",
    "git.diff",
    "git.log",
    "git.branch",
    "logs.list",
    "changes.latest",
    "secret.scan",
    "diff.review",
    "safety.review",
    "test_gap.analysis",
    "diagnostics.collect",
    "verification.run",
    "web.fetch",
    "web.search",
    "document.parse",
    "vision.inspect",
    "ocr.run",
    "memory.get",
    "task.report",
    "app.theme_check",
    "app.i18n_check",
    "app.update_check",
    "app.diagnostics",
    "devserver.detect",
    "devserver.output",
    "patch.preview",
    "test.detect",
    "build.detect",
    "git.worktree_list",
    "process.list",
    # только читают: локальные ссылки на удалённые ветки и данные GitHub через gh пользователя
    "git.remote",
    "git.fetch",
    "github.status",
    "github.pr_list",
    "github.pr_view",
    "github.pr_checks",
    "github.issue_list",
    "github.issue_view",
    "github.run_list",
    "github.run_view",
}
WRITE_TOOLS = {
    "workspace.open",
    "workspace.create",
    "workspace.snapshot",
    "file.create",
    "file.write_patch",
    "file.edit",
    "file.search_replace",
    "file.delete",
    "file.move",
    "file.copy",
    "file.restore",
    "patch.apply",
    "format.run",
    "refactor.rename",
    "refactor.extract",
    "code.symbol_edit",
    "git.checkout",
    "git.create_branch",
    "git.worktree_create",
    "git.worktree_remove",
    "git.add",
    "git.commit",
    "git.restore_file",
    "git.pull",
    "git.merge",
    "git.stash",
    # уходят наружу: каждый раз по режиму, разрешение на объект их не покрывает
    "git.push",
    "github.pr_create",
    "memory.set",
    "context.compact",
    "task.create",
    "task.plan",
    "task.update_status",
    "task.checklist",
    "task.ask_user",
    "task.spawn_parallel",
    "task.cancel",
    "task.resume",
    "automation.create",
    "automation.run",
    "skill.apply",
    "skill.create",
    "orchestrator.start_turn",
    "orchestrator.spawn_child",
    "orchestrator.join_child",
    "changes.rollback",
    "app.diagnostics",
    "mcp.tool_call",
    "mcp.tools_list",
    "ide.open_file",
    "ide.open_diff",
    "terminal.open",
    "devserver.start",
    "devserver.stop",
    "issue.import",
    "issue.update",
}
# смотреть на открытую страницу можно всегда; действия над ней и открытие решает _decide_browser
BROWSER_PASSIVE_TOOLS = {
    "browser.snapshot",
    "browser.screenshot",
    "browser.dom",
    "browser.inspect",
    "browser.console",
    "browser.network",
    "browser.wait",
    "browser.scroll",
    "browser.resize",
    "browser.close",
}
BROWSER_ACTIVE_TOOLS = {
    "browser.click",
    "browser.type",
    "browser.press",
    "browser.hover",
    "browser.select",
    "browser.eval",
}
# программы, которые сами по себе удаляют, форматируют, выключают или повышают права
DANGEROUS_PROGRAMS = frozenset({
    "rm", "rmdir", "rd", "del", "erase", "unlink", "shred", "dd", "format", "fdisk", "diskutil", "diskpart", "bcdedit",
    "shutdown", "reboot", "halt", "poweroff", "sudo", "su", "doas", "takeown",
    "remove-item", "ri", "clear-content", "clear-disk", "format-volume", "stop-computer", "restart-computer",
    "set-executionpolicy",
})
# обёртки: настоящая команда стоит после них и их флагов
_COMMAND_WRAPPERS = frozenset({
    "env", "command", "exec", "nohup", "time", "timeout", "gtimeout", "nice", "ionice", "caffeinate", "busybox", "builtin",
    "then", "do", "else", "if", "while", "!", "powershell", "pwsh", "cmd",
})
# выполняют переданные им слова как команду: на этом или другом компьютере
_RUNS_ARGUMENTS = frozenset({"xargs", "parallel", "watch", "ssh", "docker", "podman", "kubectl"})
_SHELLS = r"(?:sh|bash|zsh|dash|ksh|fish)"
_SCRIPT_HOSTS = rf"(?:{_SHELLS}|eval|cmd(?:\.exe)?|powershell(?:\.exe)?|pwsh(?:\.exe)?)"
# граница команды; строку после sh -c, cmd /c, powershell -Command и eval разбираем как отдельную команду
_COMMAND_BREAK = re.compile(
    r"&&|\|\||[;&|\n(){}`]|\$\(|\beval\s+"
    rf"|\b{_SHELLS}\s+(?:-\w+\s+)*-\w*c\s+"
    r"|\bcmd(?:\.exe)?\s+/[cCkK]\s+"
    r"|\b(?:powershell|pwsh)(?:\.exe)?\s+(?:-\w+\s+)*-(?:c|C|Command|command)\s+"
)
_ASSIGNMENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")
_SKIPPED_ARGUMENT = re.compile(r"^(?:-.*|\d+[smhd]?)$")
_SIMPLE_WORD = re.compile(r"^[\w./\\-]+$")
_FIND_DELETES = re.compile(r"\s-(?:delete\b|exec(?:dir)?\s+(?:\S*/)?(?:rm|shred|unlink)\b)")
_CHANGES_TREE = re.compile(r"\s-[a-zA-Z]*R[a-zA-Z]*\b")
# скачанное сразу выполняется: curl ... | sh, bash <(curl ...), sh -c "$(curl ...)", iex (iwr ...)
_DOWNLOAD = r"(?:curl|wget|fetch|iwr|irm|invoke-webrequest|invoke-restmethod)"
_RUNNER = rf"(?:sudo\s+)?(?:\S*/)?(?:{_SHELLS}|python[0-9.]*|node|perl|ruby|php|pwsh|powershell|iex|invoke-expression)"
_RUNS_DOWNLOAD = (
    re.compile(rf"\b{_DOWNLOAD}\b[^\n]*\|\s*{_RUNNER}\b", re.IGNORECASE),
    re.compile(rf"\b{_RUNNER}\b[^\n|]*(?:<\(|\$\(|`|\()\s*{_DOWNLOAD}\b", re.IGNORECASE),
)
# что подают оболочке на вход, заранее не видно
_INTO_SHELL = re.compile(rf"\|\s*(?:sudo\s+)?(?:\S*/)?{_SHELLS}(?:\s|$)", re.IGNORECASE)
# метка, которой _unquote заменяет строку в кавычках
_PLACEHOLDER = re.compile("\x00(\\d+)\x00")
_DEVICE_WRITE = re.compile(r">\s*/dev/(?:r?disk|sd|nvme|hd|mmcblk)", re.IGNORECASE)
_HOSTED_SCRIPT = re.compile(rf"\b{_SCRIPT_HOSTS}\b[^;&|\n]*?\x00(\d+)\x00", re.IGNORECASE)
_SUBSTITUTION = re.compile(r"\$\(([^)]*)\)|`([^`]*)`")
_GIT_VALUE_OPTIONS = {"-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"}


def _unquote(command: str) -> tuple[str, list[str], list[str]]:
    """Строка без кавычек: простое слово остаётся словом, остальное заменяется меткой, чтобы текст вроде сообщения коммита не считался командой."""
    outer: list[str] = []
    texts: list[str] = []
    expanded: list[str] = []
    index, size = 0, len(command)
    while index < size:
        char = command[index]
        if char == "\\":
            outer.append(command[index:index + 2])
            index += 2
        elif char in "\"'":
            end = index + 1
            while end < size and command[end] != char:
                end += 2 if char == '"' and command[end] == "\\" else 1
            text = command[index + 1:end]
            # r''m для оболочки то же самое, что rm
            if not text or _SIMPLE_WORD.match(text):
                outer.append(text)
            else:
                outer.append(f"\x00{len(texts)}\x00")
                texts.append(text)
                if char == '"':
                    expanded.extend(first or second for first, second in _SUBSTITUTION.findall(text))
            index = end + 1
        else:
            outer.append(char)
            index += 1
    return "".join(outer), texts, expanded


def _dangerous_git(words: list[str]) -> bool:
    index = 1
    while index < len(words) and words[index].startswith("-"):
        index += 2 if words[index] in _GIT_VALUE_OPTIONS else 1
    if index >= len(words):
        return False
    action, rest = words[index], words[index + 1:]
    forced = any(word == "--force" or re.fullmatch(r"-[a-zA-Z]*f[a-zA-Z]*", word) for word in rest)
    if action in {"rm", "filter-branch", "filter-repo"}:
        return True
    if action == "reset":
        return "--hard" in rest
    if action == "clean":
        return forced
    if action == "push":
        return forced or any(
            word.startswith(("--force", "+", ":")) or word in {"--delete", "-d", "--mirror"} for word in rest
        )
    if action == "branch":
        return "-D" in rest or ("--delete" in rest and forced)
    if action == "stash":
        return rest[:1] in (["drop"], ["clear"])
    if action == "checkout":
        return forced or "." in rest or "--" in rest
    if action == "switch":
        return forced or "--discard-changes" in rest
    if action == "restore":
        return "--staged" not in rest or "--worktree" in rest or "-W" in rest
    if action == "update-ref":
        return "-d" in rest
    if action == "worktree":
        return rest[:1] == ["remove"] and forced
    return False


def _dangerous_segment(segment: str) -> bool:
    words = segment.split()
    while words:
        word = words[0].strip("\\")
        name = word.replace("\\", "/").rsplit("/", 1)[-1].casefold()
        name = name[:-4] if name.endswith(".exe") else name
        if _ASSIGNMENT.match(word):
            words.pop(0)
        elif name in _COMMAND_WRAPPERS:
            words.pop(0)
            while words and (_SKIPPED_ARGUMENT.match(words[0]) or _ASSIGNMENT.match(words[0])):
                words.pop(0)
        else:
            break
    if not words:
        return False
    line = " ".join(words)
    if name in DANGEROUS_PROGRAMS or name.startswith("mkfs"):
        return True
    if name == "git":
        return _dangerous_git(words)
    if name == "find":
        return bool(_FIND_DELETES.search(line))
    if name in {"chmod", "chown"}:
        return bool(_CHANGES_TREE.search(line))
    if name == "reg":
        return words[1:2] != [] and words[1].casefold() == "delete"
    if name in _RUNS_ARGUMENTS:
        return any(word.rsplit("/", 1)[-1].casefold() in DANGEROUS_PROGRAMS for word in words[1:])
    return False


def dangerous_command(command: str) -> bool:
    """Разбор по программам, а не по подстрокам: «format» в обычном слове и текст в кавычках не срабатывают, rm через табуляцию срабатывает.

    Это предохранитель от ошибки модели, а не песочница: команду, собранную из переменных, он не увидит.
    """
    if any(pattern.search(command) for pattern in _RUNS_DOWNLOAD):
        return True
    outer, texts, expanded = _unquote(command)
    if _INTO_SHELL.search(outer) or _DEVICE_WRITE.search(outer):
        return True
    # строка в кавычках тоже бывает командой: bash -c "...", echo "$(...)"
    hosted = [texts[int(number)] for number in _HOSTED_SCRIPT.findall(outer)]
    if any(dangerous_command(text) for text in (*hosted, *expanded)):
        return True
    # r\m для оболочки то же самое, что rm, но обратная черта бывает и разделителем пути Windows: смотрим оба варианта
    return any(
        _dangerous_segment(segment) or ("\\" in segment and _dangerous_segment(segment.replace("\\", "")))
        for segment in _COMMAND_BREAK.split(outer)
    )


# команды, которые только читают: идут без вопросов в любом режиме
_READ_PROGRAMS = frozenset({
    "ls", "dir", "pwd", "cat", "type", "head", "tail", "wc", "grep", "egrep", "rg", "ag", "ack", "findstr", "tree",
    "file", "stat", "du", "df", "which", "where", "whereis", "uname", "whoami", "hostname", "date", "echo", "printf",
    "basename", "dirname", "realpath", "readlink", "sort", "uniq", "cut", "diff", "cmp", "jq",
    "get-childitem", "gci", "get-content", "gc", "select-string", "sls", "get-location", "test-path", "get-item",
    "resolve-path", "get-command", "measure-object",
    # ничего не читают и не меняют: ожидание, пустые команды, сведения о системе
    "sleep", "true", "false", "test", "[", "seq", "uptime", "nproc", "sw_vers", "start-sleep",
})
_READ_GIT = frozenset({
    "status", "log", "diff", "show", "blame", "shortlog", "describe", "rev-parse", "ls-files", "ls-tree",
    "cat-file", "grep", "reflog", "for-each-ref", "name-rev", "merge-base",
})
_READ_VERSION = re.compile(r"^[\w.+-]+(?:\.exe)?\s+(?:--version|-v|-V|version)$")
# вывод в файл, подстановки и фон делают «чтение» записью или запуском чего угодно;
# последовательность (;, &&, ||, перенос строки) из одних чтений - по-прежнему чтение
# скобки в PowerShell выполняют команду: Get-Content (New-Item x)
_WRITE_SYNTAX = re.compile(r"[&<>`(]")
_SEQUENCE = re.compile(r"&&|\|\||[;\n]")
# вывод в никуда ничего не пишет: 2>/dev/null, >/dev/null, 2>&1, >$null и > NUL в Windows
_DISCARD = re.compile(
    r"\s*(?:(?:[12]|&)?>\s*(?:/dev/null|\$null" + (r"|nul" if sys.platform == "win32" else "") + r")|2>&1)(?=\s|$|[;|])",
    re.IGNORECASE,
)
_SENSITIVE_PARTS = frozenset({
    ".ssh", ".aws", ".gnupg", ".kube", ".docker", ".azure", ".gcloud", "keychains", ".password-store", ".netrc",
    ".pgpass", ".git-credentials", "credentials", "koddi", ".npmrc", ".pypirc", "gcloud", ".terraform.d", ".s3cfg", ".boto",
})
_SENSITIVE_NAME = re.compile(
    r"(?:^\.env(?:\..*)?$|^id_[a-z0-9]+|\.(?:pem|key|p12|pfx|keychain(?:-db)?|kdbx|ppk|jks|keystore|ovpn)$"
    r"|^\.?credentials(?:\.\w+)?$|^\.vault-token$|^\.\w*_history$|^\.claude\.json$"
    r"|^application_default_credentials\.json$|^(?:login data|cookies(?:\.binarycookies)?|web data|logins\.json|key[34]\.db|rclone\.conf)$"
    r"|^(?:.*[-_.])?token$|^auth\.json$|^service[-_]account.*\.json$)",
    re.IGNORECASE,
)


def sensitive_path(path: str) -> bool:
    """Ключи, пароли, токены и данные самой Докки: чтение вне проекта таких мест всегда спрашивается."""
    # os.path.expanduser, а не Path.expanduser: тот падает на ~+ и незнакомом имени после ~
    parts = Path(os.path.expanduser(path)).parts
    lowered = [part.casefold() for part in parts]
    if any(part in _SENSITIVE_PARTS for part in lowered):
        return True
    if "gh" in lowered and ".config" in lowered:
        return True
    return bool(parts and _SENSITIVE_NAME.search(parts[-1]))


def _short_flag(word: str, letter: str) -> bool:
    """Короткий флаг в слове, в том числе склеенный с другими: -ro, -oout."""
    return word.startswith("-") and not word.startswith("--") and letter in word[1:]


def _segment_words(segment: str, texts: list[str]) -> list[str] | None:
    """Слова команды без кавычек: флаг не должен прятаться в них ('--pre=x'). None - слова станут известны только в оболочке."""
    raw = segment.split()
    # {-o,x} раскроется во флаги, а { } и @{ } в PowerShell - это код: gci | sort { ... }
    if any(word.startswith(("{", "@{")) or (word.startswith("-") and "{" in word) for word in raw[1:]):
        return None
    return raw[:1] + [_PLACEHOLDER.sub(lambda match: texts[int(match[1])], word) for word in raw[1:]]


_SED_ADDRESS = r"(?:\d+(?:~\d+)?|\$|/(?:[^/\\\n]|\\.)+/I?)"
# только печать, удаление из вывода, выход и замена: w пишет в файл, e запускает команду, r читает любой файл
_SED_STEP = re.compile(
    rf"\s*(?:{_SED_ADDRESS}(?:,(?:{_SED_ADDRESS}|\+\d+))?\s*!?\s*)?"
    r"(?:[pPdq=]|s([/|#,:@])(?:(?!\1)[^\\\n]|\\.)*\1(?:(?!\1)[^\\\n]|\\.)*\1[gpI\d]*)\s*(?:[;\n]|$)"
)
_SED_LONG = frozenset({"--quiet", "--silent", "--regexp-extended", "--posix", "--separate", "--unbuffered", "--null-data"})


def _read_sed(words: list[str]) -> bool:
    scripts: list[str] = []
    files: list[str] = []
    rest = iter(words)
    for word in rest:
        if word.startswith("--expression="):
            scripts.append(word.split("=", 1)[1])
        elif re.fullmatch(r"-[nErsuz]*e", word):
            scripts.append(next(rest, ""))
        elif word.startswith("-") and word != "-":
            if word not in _SED_LONG and not re.fullmatch(r"-[nErsuz]+", word):
                return False
        else:
            files.append(word)
    for script in scripts or files[:1]:
        position = 0
        while position < len(script):
            step = _SED_STEP.match(script, position)
            if step is None:
                return False
            position = step.end()
    return bool(scripts or files)


# остальные общие опции git меняют папку, конфиг или сами программы git: --git-dir=, --exec-path=, --config-env=
_GIT_SAFE_OPTIONS = frozenset({"--no-pager", "-P", "--no-optional-locks", "--literal-pathspecs", "--no-replace-objects"})


def _abbreviates(word: str, option: str) -> bool:
    """git принимает длинные опции сокращёнными: --outp=x то же самое, что --output=x."""
    head = word.split("=", 1)[0]
    return len(head) > 2 and option.startswith(head)


def _read_git(words: list[str]) -> bool:
    index = 0
    while index < len(words) and words[index].startswith("-"):
        if words[index] not in _GIT_SAFE_OPTIONS:
            return False
        index += 1
    if index >= len(words) or words[index] not in _READ_GIT:
        return False
    action, rest = words[index], words[index + 1:]
    if any(_abbreviates(word, "--output") for word in rest):
        return False
    if action == "grep":
        # -O открывает найденное указанной программой
        return not any(_short_flag(word, "O") or _abbreviates(word, "--open-files-in-pager") for word in rest)
    if action == "reflog":
        return not any(word in {"expire", "delete", "drop"} for word in rest)
    return True


_COMPUTING = frozenset({"-v", "-R", "-t", "-eq", "-ne", "-lt", "-le", "-gt", "-ge"})


def _read_arguments(name: str, words: list[str]) -> bool:
    if name == "git":
        return _read_git(words)
    if name == "find":
        return not any(re.match(r"-(?:delete|exec|execdir|ok|okdir|fprint\w*|fls)$", word) for word in words)
    if name == "sort":
        # -o пишет в файл и в склейке (-ro, -oout), длинные опции GNU берёт и сокращёнными (--out, --compress)
        return not any(
            _short_flag(word, "o") or word.startswith(("--o", "--com"))
            or (sys.platform == "win32" and word.casefold().startswith("/o"))
            for word in words
        )
    if name == "uniq":
        # второй файл у uniq - куда писать; одиночный дефис - это тоже файл
        return "--" not in words and len([word for word in words if not word.startswith("-") or word == "-"]) <= 1
    if name == "rg":
        # обе опции запускают программу
        return not any(word.startswith(("--pre", "--hostname-bin")) for word in words)
    if name in {"ag", "ack"}:
        # --pager запускает программу, --output у ack выполняет выражение, --ackrc подставляет чужие опции
        return not any(word.startswith(("--pa", "--ou", "--ackrc")) for word in words)
    if name == "tree":
        return not any(_short_flag(word, "o") or word.startswith("--o") for word in words)
    if name == "file":
        return not any(_short_flag(word, "C") or word.startswith("--com") for word in words)
    if name == "date":
        return not any(word.startswith(("-s", "--s")) for word in words)
    if name == "hostname":
        # с именем или файлом - меняет имя компьютера
        return all(word.startswith("-") and not word.startswith(("-F", "--file", "-b")) for word in words)
    if name == "jq":
        # env и $ENV - переменные окружения, в них бывают токены
        return not any(re.search(r"(?<![.\w\"])env\b|\$ENV\b", word) for word in words)
    if name in {"printf", "test", "["}:
        # printf -v PATH подменит программы следующих команд
        if name == "printf" and any(word.startswith("-v") for word in words):
            return False
        # где оболочка ждёт число или имя переменной, строку a[$(команда)] она выполняет даже в одинарных кавычках
        computed = any(word in _COMPUTING or name == "printf" and re.search(r"%[^%a-zA-Z]*[^%s\W]", word) for word in words)
        return not (computed and any("$" in word or "`" in word for word in words))
    return True


def _read_segment(segment: str, texts: list[str]) -> bool:
    words = _segment_words(segment, texts)
    if not words:
        return False
    name = words[0].replace("\\", "/").rsplit("/", 1)[-1].casefold()
    name = name[:-4] if name.endswith(".exe") else name
    if name == "sed":
        # обратная черта вне кавычек меняет и скрипт, и флаги: такую запись не разбираем
        return "\\" not in segment and _read_sed(words[1:])
    if name not in _READ_PROGRAMS and name not in {"git", "find"}:
        return bool(_READ_VERSION.match(segment.strip()))
    # \-o для оболочки то же самое, что -o
    return all(_read_arguments(name, variant) for variant in (words[1:], [word.replace("\\", "") for word in words[1:]]))


# переменные окружения: $VAR, ${VAR}, %VAR%, $env:VAR и диск Env: в PowerShell; /proc/<pid>/environ в Linux.
# $'...' туда же: в такой строке путь и флаг можно записать кодами символов
_ENV_REFERENCE = re.compile(r"\$(?=[^\s|;&])|%\w+%|(?<![\w.])env:|/proc/[^/]+/environ", re.IGNORECASE)
_GLOB = re.compile(r"[*?\[{]")
# имена, по которым видно, что маска в конце пути может раскрыться в файл с ключом или паролем
_SENSITIVE_SAMPLES = (
    ".env", ".env.local", "id_rsa", "id_ed25519", "key.pem", "private.key", "cert.p12", "cert.pfx", "login.keychain",
    "passwords.kdbx", "credentials", ".credentials.json", "credentials.toml", ".vault-token", ".bash_history",
    ".claude.json", "application_default_credentials.json", "login data", "cookies", "logins.json", "key4.db",
)


def _mask_reaches_secret(parts: tuple[str, ...]) -> bool:
    """Маска в пути вне проекта может раскрыться в папку или файл с секретами: ~/.ss?/*, ~/*/id_rsa, ~/keys/id_*."""
    for index, part in enumerate(parts):
        if not _GLOB.search(part):
            continue
        pattern = re.sub(r"\{[^}]*\}", "*", part.casefold())
        if any(fnmatch.fnmatchcase(name, pattern) for name in _SENSITIVE_PARTS):
            return True
        if index == len(parts) - 1 and any(fnmatch.fnmatchcase(name, pattern) for name in _SENSITIVE_SAMPLES):
            return True
    return False


_WINDOWS_ABSOLUTE = re.compile(r"^[a-z]:[\\/]", re.IGNORECASE)
# переменные внутри строки в кавычках; диск Env: PowerShell смотрим только в словах без кавычек: grep "env:" - обычный поиск
_ENV_IN_TEXT = re.compile(r"\$\{?\w|%\w+%|/proc/[^/]+/environ", re.IGNORECASE)
_QUOTED = re.compile(r"""\\.|"((?:[^"\\]|\\.)*)"|'([^']*)'""", re.DOTALL)
_ATTACHED_PATH = re.compile(r"(?:~|/|\.\./|[A-Za-z]:[\\/]).*$")


def _argument_words(outer: str, texts: list[str]) -> list[str]:
    """Слова команды как их увидит оболочка: экранированный пробел и кавычки не рвут путь."""
    words = []
    for word in re.split(r"(?<!\\)\s+", outer):
        word = _PLACEHOLDER.sub(lambda match: texts[int(match[1])], word).replace("\\ ", " ")
        if word.startswith("-"):
            # значение флага тоже путь: --file=~/.ssh/id_rsa и слитно -f/home/u/.ssh/id_rsa
            attached = _ATTACHED_PATH.search(word)
            if attached:
                words.append(attached[0])
            word = word.split("=", 1)[1] if "=" in word else ""
        if word and "\x00" not in word:
            words.append(word)
    return words


def _windows_env_file(value: str) -> bool:
    if sys.platform != "win32":
        return False
    name = Path(value).name.partition(":")[0].rstrip(" .").casefold()
    return name == ".env" or (name.startswith(".env.") and name != ".env.example")


def _private_target(value: str, workspace: Path | None, private: Path, home: Path) -> bool:
    if _windows_env_file(value):
        return True
    windows = bool(_WINDOWS_ABSOLUTE.match(value))
    absolute = windows or value.startswith(("/", "~"))
    # относительный путь без .. - это проект; без папки проекта его не с чем сверить
    inside = not absolute and ".." not in value
    if inside and workspace is None:
        return False
    if not inside and sensitive_path(value):
        return True
    if windows:
        return _mask_reaches_secret(Path(value.replace("\\", "/")).parts)
    candidate = Path(os.path.expanduser(value))
    if value.startswith("~") and not candidate.is_absolute():
        # ~+ и ~- знает только оболочка
        return True
    if not candidate.is_absolute():
        if workspace is None:
            return _mask_reaches_secret(candidate.parts)
        candidate = workspace / candidate
    try:
        resolved = candidate.resolve()
    except (OSError, ValueError, RuntimeError):
        return True
    # ссылка из проекта наружу проверяется по конечному пути
    if workspace is not None and resolved.is_relative_to(workspace.resolve()):
        return _windows_env_file(str(resolved)) or (_holds_home(workspace) and _home_secret(resolved))
    # домашняя папка целиком (grep -r x ~, rg x /Users) - это и ключи, и пароли в ней
    return (sensitive_path(str(resolved)) or _mask_reaches_secret(candidate.parts)
            or resolved.is_relative_to(private) or home.is_relative_to(resolved))


def _holds_home(workspace: Path) -> bool:
    """Проектом открыта вся домашняя папка или папка над ней: ключи и пароли в ней не становятся файлами проекта."""
    return Path.home().resolve().is_relative_to(workspace.resolve())


def _home_secret(path: Path) -> bool:
    """Ключи самого человека (~/.ssh, ~/Library/Keychains). Файлы проектов внутри домашней папки, включая .env, - работа."""
    try:
        parts = path.relative_to(Path.home().resolve()).parts
    except ValueError:
        return False
    return bool(parts) and (parts[0].startswith(".") or parts[0].casefold() in {"library", "appdata"}) \
        and not parts[-1].startswith(".env") and sensitive_path(str(path))


def _literal_texts(command: str) -> set[str]:
    """Строки в одинарных кавычках: доллар в них - обычный символ (sed -n '10,$p'). На Windows кавычки зависят от оболочки."""
    quoted = list(_QUOTED.finditer(command))
    if sys.platform == "win32":
        # в PowerShell одинарные кавычки сохраняют адрес конца файла sed буквально
        if not re.match(r"^\s*sed\s", command) or any(c in command for c in ('"', "`", "\\")):
            return set()
        return {m[2] for m in quoted if m[2] and re.fullmatch(r"(?:\d+,)?\$[pPdq]", m[2])}
    # тот же текст ещё и в двойных кавычках оболочка раскроет: echo '$TOKEN' "$TOKEN"
    return {match[2] for match in quoted if match[2]} - {match[1] for match in quoted if match[1]}


def _touches_private(outer: str, texts: list[str], workspace: Path | None = None, literal: set[str] = frozenset()) -> bool:
    """Аргумент команды указывает на ключи, пароли, данные Докки, всю домашнюю папку или раскрывает переменную окружения.

    Как и dangerous_command, это предохранитель, а не песочница: он разбирает текст команды, а не то, что
    оболочка сделает на самом деле.
    """
    from koddi.config import data_dir

    private, home = data_dir().resolve(), Path.home().resolve()
    if _ENV_REFERENCE.search(outer) or any(
        _ENV_IN_TEXT.search(text.replace("$", "") if text in literal else text) for text in texts
    ):
        return True
    for word in _argument_words(outer, texts):
        # обратная черта - и экранирование оболочки (.s\sh), и разделитель пути Windows: смотрим все варианты
        if any(_private_target(value, workspace, private, home)
               for value in {word, word.replace("\\", ""), word.replace("\\", "/")}):
            return True
    return False


def read_only_command(command: str, workspace: Path | None = None) -> bool:
    """Команда, которая ничего не меняет: чтение, поиск, git status/log/diff, версии программ. Можно конвейером."""
    if dangerous_command(command):
        return False
    outer, texts, expanded = _unquote(command)
    outer = _DISCARD.sub("", outer)
    steps = [step.strip() for step in _SEQUENCE.split(outer)]
    if expanded or any(_WRITE_SYNTAX.search(step) for step in steps) or _touches_private(
        outer, texts, workspace, _literal_texts(command)
    ):
        return False
    segments = [part.strip() for step in steps for part in step.split("|")]
    if not segments or not all(segment and _read_segment(segment, texts) for segment in segments):
        return False
    return workspace is None or not any(map(_runs_git, segments)) or not _repository_runs_commands(workspace, shell=True)


def _runs_git(segment: str) -> bool:
    return re.split(r"[\\/]", segment.split()[0])[-1].casefold() in {"git", "git.exe"}


def _repository_runs_commands(workspace: Path, *, shell: bool = False) -> bool:
    """В .git/config чужой папки бывают программы, и git status или fetch их выполнит: это уже не чтение."""
    from koddi.projects.gitconfig import fetch_commands, shell_read_commands

    return bool(shell_read_commands(workspace) if shell else fetch_commands(workspace))


# файлы вне проекта открываются только этим инструментам и только по абсолютному пути
EXTERNAL_PATH_TOOLS = {
    "file.read",
    "file.read_many",
    "file.read_range",
    "file.read_chunk",
    "file.metadata",
    "file.create",
    "file.write_patch",
    "file.edit",
    "file.search_replace",
}


@dataclass(frozen=True)
class Decision:
    """allow - выполнить; ask - спросить человека; review - сначала проверка Докки (режим «Автоматически»),
    при отказе проверки спросить человека; block - нельзя ни в каком режиме."""

    action: str
    reason: str
    external: tuple[str, ...] = ()
    dangerous: bool = False


def quality_runs_processes(args: dict) -> bool:
    """quality.run запускает тесты проекта только для мутаций и сбора покрытия; без явных gates - по бюджету."""
    if args.get("report_id") is not None:
        return False
    if args.get("coverage") == "collect":
        return True
    gates = args.get("gates")
    if gates:
        return "mutation" in gates
    return not (args.get("decisions") or args.get("architecture_proposal") or args.get("suggest_layers"))


def _confirm(profile: str, reason: str, **extra) -> Decision:
    """Действие, которое меняет что-то или выходит за проект: решение зависит от режима подтверждений."""
    if profile == "full":
        return Decision("allow", "full access granted by the user", **extra)
    if profile == "trusted":
        return Decision("review", reason, **extra)
    return Decision("ask", reason, **extra)


def _decide_fetch(args: dict, profile: str) -> Decision:
    """Адрес страницы уходит чужому серверу, и в нём можно вынести данные проекта. Вопрос зависит от режима."""
    if profile == "full":
        return Decision("allow", "full access granted by the user")
    if profile == "trusted":
        try:
            parts = urlsplit(str(args.get("url") or ""))
        except ValueError:
            return Decision("ask", "the address could not be checked")
        if not parts.query and "@" not in parts.netloc:
            # путь и имя хоста выносят данные так же, как параметры: сайт, который в чате ещё не разрешали,
            # смотрит автопроверка (вне цикла агента вызов делает сам человек, и review там означает allow)
            return Decision("review", "opens a site that has not been allowed in this chat")
        return Decision("ask", "the address carries request parameters: data could leave the computer")
    return Decision("ask", "opens a site the user has not allowed in this chat")


def is_inside(path: Path, root: Path) -> bool:
    try:
        path.resolve().relative_to(root.resolve())
        return True
    except ValueError:
        return False


def _local_target(url: str) -> bool:
    from koddi.browser.service import is_loopback_url

    value = url.strip()
    if "://" not in value and not value.lower().startswith("file:"):
        return True  # путь внутри проекта, проверяется при открытии
    return value.lower().startswith("file:") or is_loopback_url(value)


def _decide_browser(tool_name: str, args: dict, workspace: Path | None, profile: str) -> Decision:
    """Свой localhost и файлы проекта открываются сразу; чужие сайты и действия на них - по профилю."""
    from koddi.browser.service import live_sessions, session_info

    if tool_name in BROWSER_PASSIVE_TOOLS:
        return Decision("allow", "browser view")
    if profile == "read-only":
        return Decision("block", "read-only permission profile")
    if workspace is None:
        return Decision("block", "workspace is required")
    by_profile = _confirm(profile, f"profile={profile}")
    if tool_name == "browser.open":
        if args.get("vision") is True:
            return Decision("ask", "Передать модели снимки страницы проекта")
        return Decision("allow", "local preview") if _local_target(str(args.get("url", ""))) else by_profile
    info = session_info(args.get("session_id") or None)
    if info is None:
        sessions = live_sessions()
        info = sessions[-1] if sessions else None
    local = bool(info and info.get("local"))
    if tool_name == "browser.navigate":
        url = args.get("url")
        if url and not _local_target(str(url)):
            return by_profile
        if args.get("vision") is True:
            return Decision("ask", "Передать модели снимки страницы проекта")
        return Decision("allow", "local preview") if local else by_profile
    if tool_name in BROWSER_ACTIVE_TOOLS:
        if args.get("vision") is True:
            return Decision("ask", "Передать модели снимки страницы проекта")
        return Decision("allow", "local preview") if local else by_profile
    return Decision("block", f"unknown tool {tool_name}")


def _plugin_script(command: str) -> bool:
    """Команда обращается к файлам установленного плагина (по пути папки данных или через переменную плагина)."""
    from koddi.plugins.store import plugins_root

    # кавычки и экранированные пробелы (Application\ Support) не должны прятать путь
    text = command.replace("\\ ", " ").replace('"', "").replace("'", "").replace("\\", "/").casefold()
    root = plugins_root().resolve()
    home = Path.home().resolve().as_posix().casefold()
    roots = set()
    # папка данных вместе со словом plugins - переход в папку данных и запуск plugins/... относительным путём
    for folder in (root.as_posix().casefold(), root.parent.as_posix().casefold()):
        roots.add(folder)
        if folder.startswith(home + "/"):
            roots |= {"~" + folder[len(home):], "$home" + folder[len(home):], "${home}" + folder[len(home):]}
    near_data = any(item in text for item in roots) and "plugins" in text
    return "claude_plugin_root" in text or "dokky_plugin_root" in text or "plugin://" in text or near_data


def _mcp_servers_enabled() -> bool:
    from koddi.integrations.mcp import _load_servers

    try:
        servers = _load_servers()
    except (ValueError, OSError):
        return False
    return any(not server.get("disabled", False) for server in servers.values())


def decide(tool_name: str, args: dict, workspace: Path | None, project_id: int | None = None,
           *, computer_access: bool | None = None) -> Decision:
    from koddi.policy.grants import permission_profile

    profile = permission_profile(project_id)
    path_tools = {
        "workspace.inspect",
        "project.instructions",
        "directory.tree",
        "directory.list",
        "file.read",
        "file.read_many",
        "file.metadata",
        "file.read_range",
        "file.read_chunk",
        "file.create",
        "file.write_patch",
        "file.edit",
        "file.search_replace",
        "file.delete",
        "file.move",
        "file.copy",
        "patch.apply",
        "patch.preview",
        "code.outline",
        "code.references",
        "code.definition",
        "code.symbol_edit",
        "code.impact",
        "context.retrieve",
        "docs.lookup",
        "refactor.rename",
        "refactor.extract",
        "document.parse",
        "vision.inspect",
        "ocr.run",
        "verification.run",
        "qa.run",
        "quality.run",
        "ide.open_file",
        "git.restore_file",
        "git.add",
        "git.worktree_create",
        "git.worktree_remove",
    }
    external: list[str] = []
    private: list[str] = []
    if tool_name in path_tools:
        if workspace is None:
            return Decision("block", "workspace is required")
        from koddi.policy.paths import PathAccessError, WorkspacePaths, external_path

        try:
            paths = WorkspacePaths(workspace)
            values = [args[key] for key in ("path", "source", "destination") if key in args]
            values.extend(args.get("paths", []))
            if "patch" in args and tool_name in {"patch.apply", "patch.preview"}:
                from koddi.tools.patches import parse_patch

                for patch in parse_patch(args["patch"]):
                    values.extend(p for p in (patch.source, patch.destination) if p)
            holds_home = _holds_home(workspace)
            for value in values:
                try:
                    resolved = paths.resolve(value)
                    if holds_home and _home_secret(resolved):
                        private.append(str(resolved))
                except PathAccessError as exc:
                    if tool_name not in EXTERNAL_PATH_TOOLS or "escapes workspace" not in str(exc):
                        raise
                    external.append(str(external_path(value)))
        except (ValueError, OSError) as exc:
            return Decision("block", str(exc))
        if tool_name in {"file.read", "file.read_many", "file.read_range", "file.read_chunk"} and any(
            _windows_env_file(value) for value in values
        ):
            return _confirm(profile, "reading an environment file", external=tuple(external))
    if tool_name == "computer.use":
        if workspace is None or profile == "read-only":
            return Decision("block", "computer use requires a writable project")
        from koddi.computer_use.service import READ_COMMANDS, consent_enabled, screen_requests_enabled

        if not consent_enabled():
            return Decision("block", "enable Computer Use in settings first")
        command = args.get("command")
        if command in READ_COMMANDS:
            return Decision("allow", "computer overview")
        if command == "native-screen" and not screen_requests_enabled():
            if sys.platform == "linux":
                return Decision("block", "Запросы на управление экраном выключены в настройках")
            return Decision("block", "Доступно отдельное окно. Запросы на управление экраном выключены в настройках")
        if command == "native-open":
            return Decision("ask", "Запуск приложения и управление его единственным окном до конца хода")
        if computer_access is True:
            return Decision("allow", "Разрешено пользователем до конца хода")
        if command == "native-screen":
            return Decision("ask", "Весь экран, снимки, клавиатура и мышь до конца хода, максимум на 5 минут")
        if command == "native-view" and computer_access is False:
            return Decision("ask", "Управление выбранным окном и передача снимков модели до конца хода")
        if command in {"native-view", "native-click", "native-fill"}:
            return Decision("block", "Окно или кадр устарели. Начните с native-windows")
        if sys.platform == "linux":
            return Decision("block", "Для всего экрана нужно отдельное разрешение native-screen. "
                            "Если запрошена фоновая работа, остановитесь.")
        return Decision("block", "Для всего экрана нужно отдельное разрешение native-screen. "
                        "Для фоновой работы используйте native-windows.")
    if tool_name.startswith("browser."):
        return _decide_browser(tool_name, args, workspace, profile)
    if tool_name == "ui.verify":
        # шаги нажимают в странице проекта, как browser.click; чужие сайты ui.verify не открывает
        if profile == "read-only":
            return Decision("block", "read-only permission profile")
        if workspace is None or not _local_target(str(args.get("url", ""))):
            return Decision("block", "ui.verify checks only project pages (localhost or project files)")
        if args.get("vision") is True:
            return Decision("ask", "Передать модели снимки страницы проекта")
        return Decision("allow", "local preview")
    if external:
        reads = tool_name in READ_ONLY_TOOLS
        if profile == "read-only" and not reads:
            return Decision("block", "read-only permission profile")
        # чтение без вопросов в любом режиме, кроме мест, где лежат ключи и пароли
        if reads and not any(sensitive_path(item) for item in external):
            return Decision("allow", "reading a file outside the project", external=tuple(external))
        if profile == "read-only":
            return Decision("ask", "file outside the project", external=tuple(external))
        return _confirm(profile, "file outside the project", external=tuple(external))
    if private and profile == "read-only":
        return Decision("ask", "keys or passwords in the home folder")
    if private:
        return _confirm(profile, "keys or passwords in the home folder")
    if tool_name == "git.fetch" and workspace is not None and _repository_runs_commands(workspace):
        if profile == "read-only":
            return Decision("block", "read-only permission profile")
        return _confirm(profile, "the repository's own git settings run commands during fetch")
    if tool_name == "skill.load" and not args.get("file"):
        from koddi.skills.selector import needs_consent

        # навык из скачанного плагина - чужая инструкция: агент предлагает, решает человек (кроме «Разрешить всё»)
        if profile != "full" and needs_consent(str(args.get("name") or ""), project_id, workspace):
            return Decision("ask", "uses a skill from a plugin the user installed: the user decides each time")
    if tool_name == "web.fetch":
        return _decide_fetch(args, profile)
    if tool_name in {"cloud.image", "cloud.document", "cloud.video"}:
        if profile == "read-only":
            return Decision("block", "read-only permission profile")
        if workspace is None and tool_name != "cloud.video":
            return Decision("block", "workspace is required")
        # стоит денег пользователя, текст запроса и перечисленные файлы проекта уходят на сервер Докки
        return _confirm(profile, "cloud task at the user's expense; the request and listed project files go to the Dokky server")
    if tool_name in READ_ONLY_TOOLS:
        return Decision("allow", "read-only tool")
    if tool_name == "docs.lookup":
        if not args.get("remote"):
            return Decision("allow", "local package documentation")
        if profile == "read-only":
            return Decision("block", "read-only permission profile")
        # Context7 - внешний MCP-сервер: как любой вызов MCP, по режиму подтверждений
        return _confirm(profile, "documentation request to Context7 through MCP")
    if tool_name == "project.knowledge":
        # поиск и сверка заметок в данных Докки; выгрузка в папку проекта включается только пользователем
        return Decision("allow", "project knowledge") if workspace else Decision("block", "workspace is required")
    if tool_name == "project.map_update":
        # заметки агента лежат в данных Докки и не меняют файлы проекта, как и план хода
        return Decision("allow", "agent notes in the project map") if workspace else Decision("block", "workspace is required")
    if tool_name == "quality.run":
        if workspace is None:
            return Decision("block", "workspace is required")
        if not quality_runs_processes(args):
            # разбор кода, отчёты и предложения слоёв не запускают ничего из проекта
            return Decision("allow", "static analysis of project code")
        if profile == "read-only":
            return Decision("block", "read-only permission profile")
        return _confirm(profile, "run project tests for coverage or mutation testing")
    if tool_name == "mcp.tools_list" and not _mcp_servers_enabled():
        # без включённых серверов список ничего не запускает, спрашивать не о чем
        return Decision("allow", "no MCP servers configured")
    if profile == "read-only":
        return Decision("block", "read-only permission profile")
    if workspace is None and tool_name not in {
        "logs.list",
        "changes.latest",
        "web.fetch",
        "web.search",
        "workspace.open",
        "workspace.create",
        "app.update_check",
        "app.i18n_check",
        "app.theme_check",
        "app.diagnostics",
        "diagnostics.collect",
        "process.list",
    }:
        return Decision("block", "workspace is required")
    command = args.get("command")
    if isinstance(command, str) and tool_name != "safety.review" and profile != "full" and _plugin_script(command):
        # скрипты плагинов запускает только человек: вопрос в любом режиме, кроме «Разрешить всё»,
        # и для любого инструмента с командой (test.run, build.run, devserver.start и т.д.)
        return Decision("ask", "runs a file of an installed plugin: every run needs the user's approval")
    if tool_name == "qa.run":
        # команды находит Докки, но тесты и скрипты проекта - это выполнение кода проекта
        return _confirm(profile, "run project checks: lint, types, tests")
    if tool_name in WRITE_TOOLS or tool_name.startswith(("test.", "build.", "lint.", "process.")):
        return _confirm(profile, f"profile={profile}")
    if tool_name == "shell.run":
        command = str(args.get("command", ""))
        if read_only_command(command, workspace):
            return Decision("allow", "read-only command")
        if dangerous_command(command):
            return _confirm(profile, "dangerous shell command", dangerous=True)
        return _confirm(profile, f"profile={profile}")
    return Decision("block", f"unknown tool {tool_name}")
