"""Охват действия: меняет ли оно больше, чем одно приложение или проект.

Промпт модель может и не послушать, поэтому перед первым таким действием хода Докки сама сверяет его с просьбой:
инструмент не выполняется, а модели возвращаются слова человека и выбор - просили ровно это, есть путь уже или спросить.
Это не запрет: повтор того же вызова идёт дальше по обычным правилам разрешений.
"""

from __future__ import annotations

import re
from typing import Any, NamedTuple


_READ_ONLY = re.compile(
    r"(?:(?:пожалуйста|пока|просто|please|сейчас|тут|вообще)\s+)*"
    r"(?:(?:только|лишь) (?:анализ|исследование|рекомендации|посмотри|проанализируй|объясни)"
    r"|(?:ничего не (?:меняй|изменяй|правь|трогай)|не (?:меняй|изменяй|правь|трогай) (?:ничего|код|файлы))"
    r"(?: в (?:коде|проекте|файлах|репозитории))?"
    r"|без (?:изменений|правок)(?: (?:кода|файлов|в коде|в проекте))?"
    r"|read[- ]only|(?:analysis|research|review) only|only (?:analy[sz]e|review|research)"
    r"|(?:do not|don't|don’t) (?:edit|modify|change|touch) (?:any files|files|anything|the code|code)"
    r"|no (?:code )?(?:edits|changes))",
    re.I,
)


_NO_COMMANDS = re.compile(
    r"(?:(?:пожалуйста|пока|вообще|please) )*"
    r"(?:(?:никаких )?команды? не (?:запускай|выполняй)(?:те)?"
    r"|не (?:запускай|выполняй)(?:те)? (?:никаких )?команды?"
    r"|не (?:надо|нужно) (?:запускать|выполнять) (?:никаких )?команды?"
    r"|(?:никаких|без(?: запуска| выполнения)?) команд"
    r"|(?:do not|don't|don’t|never) (?:run|execute) (?:any )?(?:shell |terminal )?commands"
    r"|no (?:shell |terminal )?commands|without (?:running|executing) (?:any )?commands)",
    re.I,
)


def _explicit_clause(request: str, pattern: re.Pattern) -> bool:
    """Сужаем права только по отдельному явному указанию, без цитат и локальных ограничений."""
    plain = re.sub(r'\x60{3}.*?(?:\x60{3}|\Z)|\x60[^\x60\n]*\x60|«[^»]*»|"[^"\n]*"|“[^”]*”', "…", request, flags=re.S)
    return any(pattern.fullmatch(" ".join(part.split())) for part in re.split(r"[\n,;.!:—]", plain))


def explicit_read_only(request: str) -> bool:
    return _explicit_clause(request, _READ_ONLY)


def explicit_no_commands(request: str) -> bool:
    return _explicit_clause(request, _NO_COMMANDS)


class Reach(NamedTuple):
    key: str
    label: str  # человеку, в карточке подтверждения
    note: str  # модели


_AT = r"(?:^|[;&|(\n\"'`]|\bsudo(?:\s+-\S+)*\s|\bthen\s|\bdo\s)\s*(?:\S*/)?"
_PROFILE = r"(?:~|\$\{?HOME\}?|/Users/[^/\s]+|/home/[^/\s]+)/\.(?:zshrc|zprofile|zshenv|bashrc|bash_profile|profile|config/fish/\S+)"
_PROXY = Reach("network", "сеть всего компьютера: прокси, DNS или сетевые настройки для всех программ",
               "network settings of the whole computer (proxy, DNS, interfaces) for every application")
_ENV = Reach("environment", "переменные окружения для всех программ", "environment variables of every program the user starts")
_SYSTEM = Reach("system", "системные настройки компьютера", "system settings of the whole computer")
_SERVICES = Reach("services", "системные службы и автозапуск", "system services or autostart on this computer")
_TOOLS = Reach("tool_config", "общие настройки инструмента для всех проектов", "the user's global tool configuration, used by every project")
_PROCESSES = Reach("processes", "все процессы с этим именем, а не только запущенные агентом",
                   "every process with that name, including ones the user started")
_CONTAINERS = Reach("containers", "данные Docker всех проектов", "Docker data of every project on this computer")
_PACKAGES = Reach("packages", "обновление всех установленных программ", "every installed package on this computer")

_COMMANDS: tuple[tuple[str, Reach], ...] = tuple((pattern, reach) for pattern, reach in (
    (_AT + r"networksetup\s+-(?:set|add|remove|create|delete)", _PROXY),
    (_AT + r"netsh\s+(?:winhttp\s+(?:set|import|reset)|interface\b.*\bset\b|advfirewall\b.*\b(?:set|add|delete|reset)\b)", _PROXY),
    (_AT + r"gsettings\s+set\s+org\.gnome\.system\.proxy", _PROXY),
    (r"\\Internet Settings\b", _PROXY),
    (r"(?:>|\btee\b|\bsed\b[^;&|\n]*\s-i|\bcp\b|\bmv\b)[^;&|\n]*(?:/etc/(?:hosts|resolv\.conf)\b|drivers\\etc\\hosts)", _PROXY),
    (_AT + r"launchctl\s+setenv\b", _ENV),
    (_AT + r"setx(?:\.exe)?\s", _ENV),
    (r"SetEnvironmentVariable\([^)]*['\"](?:User|Machine)['\"]", _ENV),
    (rf"(?:>|\btee\b|\bsed\b[^;&|\n]*\s-i)[^;&|\n]*{_PROFILE}", _ENV),
    (r"(?:>|\btee\b|\bsed\b[^;&|\n]*\s-i)[^;&|\n]*\s/etc/", _SYSTEM),
    (_AT + r"defaults\s+(?:-currentHost\s+)?(?:write|delete)\s+(?:-g\b|-globalDomain\b|NSGlobalDomain\b|com\.apple\.)", _SYSTEM),
    (_AT + r"(?:pmset\s+-[abcu]\b|spctl\s+--(?:master|global)-disable|csrutil\s+(?:dis|en)able|nvram\s+\S+=|scutil\s+--set|systemsetup\s+-set|sysctl\s+-w)", _SYSTEM),
    (_AT + r"(?:ufw\s+(?:allow|deny|enable|disable|delete|reset)|iptables\s+-[ADIFPX]|pfctl\s+-[defF])", _SYSTEM),
    (r"\b(?:reg(?:\.exe)?\s+(?:add|delete)|(?:Set|New|Remove)-Item(?:Property)?\b[^;|\n]*)[^;|\n]*\b(?:HKLM|HKEY_LOCAL_MACHINE)\b", _SYSTEM),
    (_AT + r"systemctl\s+(?!--user\b)(?:\S+\s+)*?(?:enable|disable|mask|unmask|stop|restart)\b", _SERVICES),
    (_AT + r"launchctl\s+(?:load|unload|bootstrap|bootout|enable|disable|kickstart)\b", _SERVICES),
    (_AT + r"crontab\s+(?!-l\b)\S", _SERVICES),
    (_AT + r"schtasks(?:\.exe)?\s+/(?:create|delete|change)", _SERVICES),
    (_AT + r"git\s+config\s+(?=[^;&|\n]*--(?:global|system)\b)(?![^;&|\n]*(?:--get|--list|\s-l\b))", _TOOLS),
    (_AT + r"(?:npm|pnpm|yarn)\s+config\s+(?:set|delete)\b", _TOOLS),
    (_AT + r"pip3?\s+config\s+(?:--(?:global|user)\s+)?(?:set|unset)\b", _TOOLS),
    (_AT + r"(?:killall|pkill)\s", _PROCESSES),
    (_AT + r"taskkill(?:\.exe)?\s+(?=[^;&|\n]*/im\b)", _PROCESSES),
    (_AT + r"(?:docker|podman)\s+(?:system|volume|image|container|builder|network)\s+prune\b", _CONTAINERS),
    (_AT + r"brew\s+upgrade\s*(?:$|[;&|\n]|--?\w[\w-]*\s*(?:$|[;&|\n]))", _PACKAGES),
    (_AT + r"(?:apt|apt-get|dnf|yum)\s+(?:-\S+\s+)*(?:upgrade|dist-upgrade|full-upgrade)\b", _PACKAGES),
    (_AT + r"(?:winget|choco)\s+upgrade\s+(?:--)?all\b", _PACKAGES),
))
_COMPILED = tuple((re.compile(pattern, re.IGNORECASE | re.MULTILINE), reach) for pattern, reach in _COMMANDS)
_FILES = (
    (re.compile(r"(?:^|/)etc/hosts$|drivers/etc/hosts$", re.IGNORECASE), _PROXY),
    (re.compile(r"^(?:~|/Users/[^/]+|/home/[^/]+|/root)/\.(?:zshrc|zprofile|zshenv|bashrc|bash_profile|profile|config/fish/.+)$"), _ENV),
    (re.compile(r"^(?:~|/Users/[^/]+|/home/[^/]+|/root|[A-Za-z]:/Users/[^/]+)/\.(?:gitconfig|npmrc|config/git/config|config/pip/.+)$"), _TOOLS),
    (re.compile(r"/Library/LaunchAgents/|/Library/LaunchDaemons/|^/etc/systemd/"), _SERVICES),
    (re.compile(r"^(?:/private)?/etc/"), _SYSTEM),
)
_COMMAND_TOOLS = frozenset({"shell.run", "devserver.start", "test.run", "build.run"})
_FILE_TOOLS = frozenset({"file.create", "file.edit", "file.search_replace", "file.write_patch"})
MAX_WORDS = 600


def wide_reach(tool: str, args: dict[str, Any] | None) -> Reach | None:
    """Чего касается действие сверх одного приложения или проекта; None - обычное действие."""
    args = args if isinstance(args, dict) else {}
    if tool in _COMMAND_TOOLS and isinstance(command := args.get("command"), str):
        from koddi.policy.engine import read_only_command

        found = next((reach for pattern, reach in _COMPILED if pattern.search(command)), None)
        # «grep networksetup README» ничего не меняет
        return found if found and not read_only_command(command) else None
    if tool in _FILE_TOOLS and isinstance(path := args.get("path"), str):
        path = path.replace("\\", "/")
        return next((reach for pattern, reach in _FILES if pattern.search(path)), None)
    return None


def scope_check(reach: Reach, request: str) -> dict[str, Any]:
    """Ответ вместо первого выполнения: слова человека и три честных выхода."""
    words = " ".join((request or "").split())
    return {
        "ok": False,
        "scope_check": True,
        "not_executed": f"This action changes {reach.note}. Nothing has been changed yet.",
        "user_request": words[:MAX_WORDS] + ("…" if len(words) > MAX_WORDS else ""),
        "next": (
            "Compare the reach with what the user asked for in this conversation. "
            "1) They asked for exactly this reach: repeat the same call, it will run. "
            "2) They named something narrower (one application, site, project, process): use a way that affects only that. "
            "3) No narrower way exists, or it is unclear: do not do it; call task.ask_user, say plainly what is not possible "
            "and offer the options with their side effects."
        ),
    }
