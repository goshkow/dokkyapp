"""Агент делает только то, что просили: правило границ доходит до модели, общесистемные действия сверяются с просьбой."""

import json

import pytest

import koddi.storage.db as storage
from koddi.agents.prompts import (
    CONTEXT_PREFIX, SCOPE_POLICY, coding_context_update, compose_coding_context, compose_coding_system_prompt,
    compose_system_prompt, policy_note,
)
from koddi.policy.describe import describe_action
from koddi.policy.reach import scope_check, wide_reach
from koddi.policy.review import REVIEW_PROMPT, review_request


@pytest.mark.parametrize(("command", "key"), [
    ("networksetup -setwebproxy Wi-Fi 127.0.0.1 8080", "network"),
    ("cd /tmp && sudo networksetup -setsocksfirewallproxy Wi-Fi 127.0.0.1 1080", "network"),
    ("netsh winhttp set proxy 127.0.0.1:8080", "network"),
    ("setx /M DOKKY_TEST 1", "environment"),
    (r"Set-ItemProperty HKLM:\Software\DokkyTest -Name Test -Value 1", "system"),
    ("reg add \"HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings\" /v ProxyEnable /d 1 /f", "network"),
    ("echo '127.0.0.1 x' | sudo tee -a /etc/hosts", "network"),
    ("setx HTTP_PROXY http://127.0.0.1:8080", "environment"),
    ("launchctl setenv HTTPS_PROXY http://127.0.0.1:8080", "environment"),
    ("echo 'export ALL_PROXY=x' >> ~/.zshrc", "environment"),
    ("defaults write -g AppleLanguages -array ru", "system"),
    ("sudo systemctl restart nginx", "services"),
    ("git config --global http.proxy http://127.0.0.1:8080", "tool_config"),
    ("npm config set proxy http://127.0.0.1:8080", "tool_config"),
    ("pkill -f node", "processes"),
    ("docker system prune -f", "containers"),
    ("brew upgrade", "packages"),
])
def test_actions_beyond_one_application_are_recognised(command, key):
    assert wide_reach("shell.run", {"command": command}).key == key


@pytest.mark.parametrize("command", [
    "npm test", "git config user.name Иван", "git config --global --get user.name", "networksetup -getwebproxy Wi-Fi",
    "grep -rn 'networksetup -setwebproxy' docs", "HTTPS_PROXY=http://127.0.0.1:8080 open -a Telegram", "brew install jq",
    "brew upgrade jq", "defaults write com.example.app ProxyHost 127.0.0.1", "systemctl --user restart demo", "kill 4242",
    "docker compose up -d", "crontab -l", "cat ~/.zshrc",
])
def test_ordinary_actions_run_without_a_detour(command):
    assert wide_reach("shell.run", {"command": command}) is None


def test_global_files_are_wide_and_project_files_are_not():
    assert wide_reach("file.edit", {"path": "/Users/ivan/.zshrc"}).key == "environment"
    assert wide_reach("file.edit", {"path": "C:\\Windows\\System32\\drivers\\etc\\hosts"}).key == "network"
    assert wide_reach("file.create", {"path": "src/.zshrc"}) is None and wide_reach("file.read", {"path": "/etc/hosts"}) is None


def test_the_answer_quotes_the_user_and_the_person_sees_the_reach():
    reach = wide_reach("shell.run", {"command": "networksetup -setwebproxy Wi-Fi 127.0.0.1 8080"})
    answer = scope_check(reach, "Настрой прокси\n только для Телеграма")
    assert answer["ok"] is False and answer["user_request"] == "Настрой прокси только для Телеграма"
    assert "task.ask_user" in answer["next"] and "repeat the same call" in answer["next"]
    action = describe_action("shell.run", {"command": "networksetup -setwebproxy Wi-Fi 127.0.0.1 8080"})
    assert "всего компьютера" in action["reach"] and describe_action("shell.run", {"command": "npm test"})["reach"] == ""
    sent = json.loads(review_request(task="прокси для Телеграма", plan=[], workspace=None, tool="shell.run", args={}, action=action)[1]["content"])
    assert "всего компьютера" in sent["action"]["affects_beyond_one_app_or_project"] and "reach" in REVIEW_PROMPT


def test_scope_rule_reaches_new_and_pinned_sessions(tmp_path, monkeypatch):
    monkeypatch.setattr(storage, "DB_PATH", tmp_path / "scope.sqlite3")
    storage.init_db()
    current = compose_coding_context(mode="development", workspace=tmp_path, project_id=None, depth="max")
    old = json.loads(current["content"][len(CONTEXT_PREFIX):])
    assert old.pop("scope_policy") == SCOPE_POLICY
    delta = coding_context_update(current, [{"role": "user", "content": CONTEXT_PREFIX + json.dumps(old)}])
    assert list(json.loads(delta["content"][len(CONTEXT_PREFIX):])) == ["scope_policy"]
    own = compose_system_prompt(mode="development", task="x", workspace=tmp_path)
    assert SCOPE_POLICY in own[0] if isinstance(own, tuple) else SCOPE_POLICY in own


def test_prompts_do_not_push_the_model_past_the_request():
    system = compose_coding_system_prompt()
    for pushed in ("Choose the most reasonable assumption, proceed", "Make reasonable assumptions, proceed", "stated and implied"):
        assert pushed not in system
    assert "the request still sets the limits" in policy_note("full")


@pytest.mark.asyncio
async def test_wide_action_is_checked_against_the_request_once(tmp_path, monkeypatch):
    from koddi.agents.orchestrator import AgentOrchestrator

    monkeypatch.setattr(storage, "DB_PATH", tmp_path / "loop.sqlite3")
    monkeypatch.setattr("koddi.policy.grants.permission_profile", lambda *_: "full")
    storage.init_db()
    with storage.db() as conn:
        chat = conn.execute("INSERT INTO chats(title,mode,model) VALUES ('Прокси','development','m')").lastrowid
    from koddi.tools import ToolRunner

    executed = []

    def record_command(self, args):
        executed.append(args["command"])
        return {"ok": True, "returncode": 1}

    monkeypatch.setattr(ToolRunner, "shell_run", record_command)
    answers = []

    class Client:
        config = {"context_tokens": 65536}

        async def stream(self, **kwargs):
            last = kwargs["messages"][-1]
            if last["role"] == "tool":
                answers.append(json.loads(last["content"]))
            if len(answers) < 2:
                yield {"tool_call": {"id": f"c{len(answers)}", "name": "shell.run",
                                     "arguments": json.dumps({"command": "pkill -x dokky-no-such-process"})}}
            else:
                yield {"content": "Готово"}

    events = [event async for event in AgentOrchestrator(Client()).run(
        chat_id=chat, project_id=None, workspace=tmp_path, user_message="Останови только мой сервер", model="m")]
    assert "turn.completed" in events[-1]
    assert answers[0]["scope_check"] is True and answers[0]["user_request"] == "Останови только мой сервер"
    # повтор того же вызова - осознанный выбор: он доходит до исполнения
    assert executed == ["pkill -x dokky-no-such-process"]
    assert "scope_check" not in answers[1] and answers[1]["returncode"] == 1


@pytest.mark.parametrize("text, expected", [
    ("Не меняй ничего в коде, просто предложи.", True),
    ("Посмотри. Только анализ!", True),
    ("Research only. Do not edit files.", True),
    ("Только анализатор надо исправить.", False),
    ("Не только анализ, реализуй.", False),
    ("Не меняй файлы конфигурации, почини отчёт.", False),
    ("Выведи «только анализ»", False),
    ("Как работает фраза «посмотри, ничего не меняй, объясни»?", False),
    ("Добавь строку: 'только анализ'.", False),
])
def test_explicit_read_only_is_a_narrow_restriction(text, expected):
    from koddi.policy.reach import explicit_read_only

    assert explicit_read_only(text) == expected


@pytest.mark.parametrize("text, expected", [
    ("Исправь функцию. Команд не запускай.", True),
    ("Не выполняй никаких команд, пожалуйста", True),
    ("Fix the typo. Don't run any shell commands.", True),
    ("Без запуска команд", True),
    ("Не надо запускать команды.", True),
    ("Команды не запускай на проде.", False),
    ("Не запускай тесты на сервере.", False),
    ("Объясни «команд не запускай».", False),
    ("Файл содержит:\n```\nКоманд не запускай\n```", False),
    ("Verify locally, no commands on the remote.", False),
])
def test_explicit_no_commands_is_a_whole_instruction(text, expected):
    from koddi.policy.reach import explicit_no_commands

    assert explicit_no_commands(text) is expected
