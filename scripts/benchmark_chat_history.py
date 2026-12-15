"""Замер API истории без внешних сервисов. Фиксированный журнал в одноразовой SQLite."""

import argparse
import json
import os
import statistics
import sys
import tempfile
import time
from pathlib import Path


def run(root, compact):
    with tempfile.TemporaryDirectory(prefix="dokky-chat-history-") as directory:
        os.environ.update(KODDI_INTERNAL_TEST="1", KODDI_DATA_DIR=directory)
        sys.path.insert(0, str(root / "backend"))
        from fastapi.testclient import TestClient
        from koddi import __version__
        from koddi.api import create_app
        from koddi.storage.db import DB_PATH, db, init_db, set_setting

        if DB_PATH.resolve().parent != Path(directory).resolve():
            raise RuntimeError("Нужна отдельная база")
        init_db()
        set_setting("dokky_user", {"id": "test-history"})
        with db() as conn:
            chat = conn.execute("INSERT INTO chats(title,owner_id) VALUES ('Тест','test-history')").lastrowid
            for index in range(20):
                running = index == 19
                status = "running" if running else "completed"
                tid = conn.execute("INSERT INTO turns(chat_id,status) VALUES (?,?)", (chat,status)).lastrowid
                for role in ("user", "assistant"):
                    meta = {"turn_id": tid, "status": status, "channel": "commentary" if running else "final"}
                    conn.execute("INSERT INTO messages(chat_id,role,content,metadata_json) VALUES (?,?,?,?)",
                                 (chat,role,f"Задача {index} " * 25,json.dumps(meta)))
                conn.executemany("INSERT INTO turn_events(turn_id,sequence,kind,payload_json) VALUES (?,?,?,?)",
                                 [(tid,n,"agent.status",json.dumps({"text":str(n) + " Проверка журнала" * 24},
                                                                  ensure_ascii=False))
                                  for n in range(1, (300 if running else 120)+1)])
        client = TestClient(create_app())
        base = f"/api/chats/{chat}"
        samples = []
        for _ in range(8):
            start = time.perf_counter()
            response = client.get(base + "/messages", params={"limit": 40, "compact": compact})
            state = client.get(base + "/turn", params={"compact": compact})
            response.raise_for_status()
            state.raise_for_status()
            messages = response.json()
            turn = state.json()["turn"]
            samples.append(round((time.perf_counter()-start)*1000, 1))
            if len(messages) != 40 or messages[-1]["metadata"]["turn"]["id"] != turn["id"]:
                raise RuntimeError("Потерян ход")
            if len(messages[-1]["metadata"]["turn"]["timeline"]) != 300:
                raise RuntimeError("Потерян журнал текущего хода")
        if compact:
            first = messages[1]["metadata"]["turn"]
            events = client.get(f"{base}/turns/{first['id']}/timeline").json()
            if not first["timeline_pending"] or len(events) != 120 or len(first["timeline"]):
                raise RuntimeError("Историю нельзя раскрыть")
        client.close()
        return {"version": __version__, "compact": compact, "messages": 40, "events": 2580,
                "bytes": len(response.content) + len(state.content),
                "median_ms": statistics.median(samples[1:]), "first_ms": samples[0], "samples_ms": samples[1:]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repository", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--compact", action="store_true")
    args = parser.parse_args()
    print(json.dumps(run(args.repository.resolve(strict=True), args.compact)))
