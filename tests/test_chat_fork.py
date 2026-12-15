import json

from fastapi.testclient import TestClient

import koddi.storage.db as storage


def _seed(conn, chat: int) -> dict:
    def message(role, content, metadata):
        return conn.execute(
            "INSERT INTO messages(chat_id,role,content,metadata_json) VALUES (?,?,?,?)", (chat, role, content, json.dumps(metadata))
        ).lastrowid

    def history(payload):
        return conn.execute("INSERT INTO agent_history(chat_id,payload_json) VALUES (?,?)", (chat, json.dumps(payload))).lastrowid

    first = conn.execute("INSERT INTO turns(chat_id,status,history_from) VALUES (?,'completed',0)", (chat,)).lastrowid
    file = conn.execute(
        "INSERT INTO attachments(chat_id,original_name,stored_path,media_type,size_bytes,sha256) VALUES (?,?,?,?,?,?)",
        (chat, "план.txt", "/tmp/fork-x", "text/plain", 5, "0" * 64),
    ).lastrowid
    message("user", "первый", {"turn_id": first, "attachment_ids": [file]})
    history({"role": "user", "content": "первый"})
    work = message("assistant", "смотрю", {"turn_id": first, "channel": "commentary"})
    message("assistant", "ответ 1", {"turn_id": first})
    kept = history({"role": "assistant", "content": "ответ 1"})
    conn.execute("INSERT INTO turn_events(turn_id,sequence,kind,payload_json) VALUES (?,1,'agent.status','{}')", (first,))
    second = conn.execute("INSERT INTO turns(chat_id,status,history_from) VALUES (?,'completed',?)", (chat, kept)).lastrowid
    message("user", "второй", {"turn_id": second})
    history({"role": "user", "content": "второй"})
    last = message("assistant", "ответ 2", {"turn_id": second})
    history({"role": "assistant", "content": "ответ 2"})
    conn.execute("INSERT INTO agent_plans(turn_id,steps_json) VALUES (?, '[]')", (second,))
    return {"work": work, "last": last, "file": file, "first": first}


def _content(chat):
    with storage.db() as conn:
        messages = [row[0] for row in conn.execute("SELECT content FROM messages WHERE chat_id=? ORDER BY id", (chat,))]
        history = [json.loads(row[0])["content"] for row in conn.execute("SELECT payload_json FROM agent_history WHERE chat_id=? ORDER BY id", (chat,))]
    return messages, history


def test_fork_copies_history_up_to_the_answer(tmp_path, monkeypatch):
    monkeypatch.setattr(storage, "DB_PATH", tmp_path / "fork.sqlite3")
    from koddi.agents.fork import forked_attachment
    from koddi.api import create_app

    with TestClient(create_app()) as client:
        chat = client.post("/api/chats", json={"title": "Задача"}).json()["id"]
        assert client.post(f"/api/chats/{chat}/fork", json={}).status_code == 409
        with storage.db() as conn:
            seeded = _seed(conn, chat)
        before = _content(chat)

        # нажали на промежуточный текст: ход всё равно копируется целиком
        part = client.post(f"/api/chats/{chat}/fork", json={"message_id": seeded["work"]}).json()
        assert part["title"] == "Форк: Задача" and part["pinned"] is False
        assert _content(part["id"]) == (["первый", "смотрю", "ответ 1"], ["первый", "ответ 1"])
        whole = client.post(f"/api/chats/{part['id']}/fork", json={}).json()
        assert whole["title"] == "Форк: Задача"
        full = client.post(f"/api/chats/{chat}/fork", json={"message_id": seeded["last"]}).json()
        assert _content(full["id"]) == before == _content(chat)

        items = client.get(f"/api/chats/{part['id']}/messages").json()
        turn = items[0]["metadata"]["turn_id"]
        assert turn != seeded["first"] and {item["metadata"]["turn_id"] for item in items} == {turn}
        assert items[1]["metadata"]["turn"]["timeline"], "ход работы переехал вместе с ответом"
        copied = items[0]["attachments"][0]["id"]
        assert copied != seeded["file"]
        # модель помнит прежний номер вложения и из форка, и из форка форка
        assert forked_attachment(part["id"], seeded["file"]) == copied
        assert forked_attachment(whole["id"], seeded["file"]) not in {seeded["file"], copied}
        assert forked_attachment(chat, copied) == copied

        # откат в форке не задевает исходный чат
        target = next(item["id"] for item in client.get(f"/api/chats/{full['id']}/messages").json() if item["content"] == "второй")
        assert client.post(f"/api/chats/{full['id']}/messages/{target}/rewind", json={}).status_code == 200
        assert _content(full["id"]) == (["первый", "смотрю", "ответ 1"], ["первый", "ответ 1"])
        assert _content(chat) == before

        assert client.post(f"/api/chats/{chat}/fork", json={"message_id": 999999}).status_code == 404
        assert client.post("/api/chats/999999/fork", json={}).status_code == 404
        assert client.delete(f"/api/chats/{chat}").status_code == 200
        assert _content(part["id"])[0] == ["первый", "смотрю", "ответ 1"]


def test_fork_waits_for_the_running_turn(tmp_path, monkeypatch):
    monkeypatch.setattr(storage, "DB_PATH", tmp_path / "fork-run.sqlite3")
    from koddi.agents.recovery import current_owner
    from koddi.api import create_app

    with TestClient(create_app()) as client:
        chat = client.post("/api/chats", json={"title": "Идёт"}).json()["id"]
        with storage.db() as conn:
            seeded = _seed(conn, chat)
            turn = conn.execute(
                "INSERT INTO turns(chat_id,status,owner_pid,owner_token) VALUES (?,'running',?,?)", (chat, *current_owner())
            ).lastrowid
            conn.execute(
                "INSERT INTO messages(chat_id,role,content,metadata_json) VALUES (?,'user','третий',?)", (chat, json.dumps({"turn_id": turn}))
            )
        assert client.post(f"/api/chats/{chat}/fork", json={}).status_code == 409
        assert client.post(f"/api/chats/{chat}/fork", json={"message_id": seeded["last"]}).status_code == 200


def test_pin_keeps_chat_time(tmp_path, monkeypatch):
    monkeypatch.setattr(storage, "DB_PATH", tmp_path / "pin.sqlite3")
    from koddi.api import create_app

    with TestClient(create_app()) as client:
        chat = client.post("/api/chats", json={"title": "Важный"}).json()["id"]
        with storage.db() as conn:
            conn.execute("UPDATE chats SET updated_at='2026-01-01 00:00:00' WHERE id=?", (chat,))
        pinned = client.patch(f"/api/chats/{chat}", json={"pinned": True}).json()
        assert pinned["pinned"] is True and pinned["updated_at"] == "2026-01-01 00:00:00"
        assert next(item for item in client.get("/api/chats").json() if item["id"] == chat)["pinned"] is True
        renamed = client.patch(f"/api/chats/{chat}", json={"title": "Другое"}).json()
        assert renamed["pinned"] is True and renamed["updated_at"] != "2026-01-01 00:00:00"


def test_compact_timeline_scoped_to_chat(tmp_path, monkeypatch):
    monkeypatch.setattr(storage, "DB_PATH", tmp_path / "history.sqlite3")
    from koddi.api import create_app

    with TestClient(create_app()) as client:
        chat, other = (client.post("/api/chats", json={"title": name}).json()["id"] for name in ("А", "Б"))
        with storage.db() as conn:
            turn = _seed(conn, chat)["first"]
            conn.execute("UPDATE messages SET metadata_json=? WHERE chat_id=? AND content='ответ 1'",
                         (json.dumps({"turn_id": turn, "channel": "final", "status": "completed"}), chat))
            conn.execute("INSERT INTO turn_events(turn_id,sequence,kind,payload_json) VALUES (?,2,'context.compacting','{}')", (turn,))
        path = f"/api/chats/{chat}"
        full = client.get(path + "/messages").json()[1]["metadata"]["turn"]
        assert "payload_json" in full["timeline"][0] and "timeline_pending" not in full
        short = client.get(path + "/messages?compact=true").json()[1]["metadata"]["turn"]
        assert short["timeline_pending"] and [e["sequence"] for e in short["timeline"]] == [2]
        events = client.get(f"{path}/turns/{turn}/timeline").json()
        assert events == [{k: v for k, v in e.items() if k != "payload_json"} for e in full["timeline"]]
        assert client.get(f"/api/chats/{other}/turns/{turn}/timeline").status_code == 404
        assert client.get(f"/api/chats/{other}/turns/{turn}/result").status_code == 404
        assert client.get(f"{path}/turns/{turn}/result").json() == {
            "files": 0, "freshness": "unknown", "checks": [], "screens": [],
        }
