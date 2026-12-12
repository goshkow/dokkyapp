"""Поиск агента по переписке: этот чат целиком и другие чаты только своего владельца."""

import pytest

import koddi.storage.db as storage
from koddi.tools import ToolRunner, tool_schemas_for_mode


@pytest.fixture
def chats(tmp_path, monkeypatch):
    monkeypatch.setattr(storage, "DB_PATH", tmp_path / "chats.sqlite3")
    storage.init_db()
    storage.set_setting("dokky_user", {"id": "owner"})

    def chat(title, owner="owner", parent=None):
        with storage.db() as conn:
            return conn.execute(
                "INSERT INTO chats(title,owner_id,parent_chat_id) VALUES (?,?,?)", (title, owner, parent)).lastrowid

    def say(chat_id, role, text):
        with storage.db() as conn:
            return conn.execute("INSERT INTO messages(chat_id,role,content) VALUES (?,?,?)", (chat_id, role, text)).lastrowid

    def runner(chat_id):
        with storage.db() as conn:
            turn = conn.execute("INSERT INTO turns(chat_id,status) VALUES (?,'running')", (chat_id,)).lastrowid
        return ToolRunner(None, turn_id=turn)

    return chat, say, runner


def test_search_finds_words_of_this_chat_in_any_case(chats):
    chat, say, runner = chats
    here = chat("Сборка")
    wanted = say(here, "user", "Порт для стенда берём 8123, а не 8080")
    say(here, "assistant", "Записано, порт поменяю")
    found = runner(here).run("chat.search", {"query": "ПОРТ стенда"})
    assert found["ok"] and [item["message_id"] for item in found["matches"]] == [wanted]
    assert "8123" in found["matches"][0]["snippet"] and "chat" not in found["matches"][0]


def test_other_chats_are_searched_only_on_request_and_only_own(chats):
    chat, say, runner = chats
    here, mine, foreign = chat("Новый"), chat("Договорённости"), chat("Чужой", owner="other")
    service = chat("Служебный", parent=mine)
    wanted = say(mine, "assistant", "Решили: релиз в пятницу")
    for other in (foreign, service):
        say(other, "assistant", "релиз в пятницу, но это видеть нельзя")
    assert runner(here).run("chat.search", {"query": "релиз"})["matches"] == []
    found = runner(here).run("chat.search", {"query": "релиз пятницу", "scope": "all"})
    assert [item["message_id"] for item in found["matches"]] == [wanted]
    assert found["matches"][0]["chat"] == "Договорённости"
    page = runner(here).run("chat.read", {"chat_id": mine, "message_id": wanted})
    assert page["messages"][0]["text"] == "Решили: релиз в пятницу"
    for closed in (foreign, service):
        assert runner(here).run("chat.read", {"chat_id": closed})["ok"] is False


def test_subagent_searches_the_chat_of_the_person(chats):
    chat, say, runner = chats
    here = chat("Основной")
    wanted = say(here, "user", "логотип оставляем синим")
    child = chat("Подзадача", parent=here)
    assert runner(child).run("chat.search", {"query": "логотип"})["matches"][0]["message_id"] == wanted


# собрано из частей, чтобы проверка репозитория не приняла тестовый ключ за настоящий
FAKE_KEY = "sk-" + "abcdefghijklmnopqrstuvwxyz0123456789"


def test_read_pages_long_history_and_hides_secrets(chats):
    chat, say, runner = chats
    here = chat("Длинный")
    ids = [say(here, "user", f"сообщение {index} " + "я" * 4000) for index in range(8)]
    say(here, "user", "ключ " + FAKE_KEY)
    page = runner(here).run("chat.read", {"message_id": ids[0], "limit": 4})
    assert [item["message_id"] for item in page["messages"]] == ids[:4] and page["next_message_id"] == ids[3] + 1
    assert all(item["truncated"] for item in page["messages"])
    assert "abcdefghijklmnop" not in str(runner(here).run("chat.read", {"limit": 1}))


def test_tools_are_offered_with_and_without_a_project():
    from koddi.agents.orchestrator import WITHOUT_PROJECT

    names = {tool["function"]["name"] for tool in tool_schemas_for_mode("development")}
    assert {"chat.search", "chat.read"} <= names and {"chat.search", "chat.read"} <= WITHOUT_PROJECT
