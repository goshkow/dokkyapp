"""Двусторонний Live в Code на синтетическом микрофоне и локальной ленте."""
import json
from pathlib import Path

from smoke_next import browser_page, development_api, sse


def run(output: Path):
    api = development_api()
    sent, reports = [], []
    api.extra["/api/chats"] = lambda m, p, b, q: ({"id": 50, "title": "Проверка", "mode": "development", "model": "dokky-code", "project_id": None} if m == "POST" else api.local_chats)
    api.extra["/api/chats/50/messages"] = lambda *a: []
    api.extra["/api/chats/50/turn"] = lambda *a: {"active": False}
    api.extra["/api/chats/50/plan"] = lambda *a: {"steps": [], "document": "", "turn_id": None}
    api.extra["/api/chats/50/changes"] = lambda *a: []

    def messages(route):
        if route.request.method != "POST":
            return route.fallback()
        sent.append(route.request.post_data_json["content"])
        route.fulfill(status=200, content_type="text/event-stream", body=sse([
            ("turn.started", {"turn_id": 9}),
            ("tool.call", {"name": "file.read", "arguments": {"path": "hidden.py"}}),
            ("turn.completed", {"turn_id": 9}),
        ]))

    sockets = []
    def connect(ws):
        sockets.append(ws)
        def receive(msg):
            if isinstance(msg, bytes):
                assert len(msg) == 1280
            else:
                reports.append(json.loads(msg))
                if reports[-1]["type"] == "end":
                    ws.send('{"type":"closed"}')
        ws.on_message(receive)
        ws.send('{"type":"ready"}')

    with browser_page(api, args=["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
                      init_script="localStorage.setItem('dokky-code-live-consent','1')") as page:
        page.set_default_timeout(6500)
        page.route("**/api/chats/50/messages", messages)
        page.route_web_socket("**/api/dokky/coding/live", connect)
        page.on("pageerror", lambda e: print("pageerror", e))
        page.on("console", lambda m: print("browser", m.text[:100]) if m.type == 'error' else None)
        page.wait_for_timeout(1450)
        page.click(".code-live-start")
        page.wait_for_timeout(1200)
        output.mkdir(exist_ok=True)
        page.screenshot(path=str(output / "live.png"))
        assert sockets and page.locator(".code-live").is_visible(), page.errors
        page.click(".code-live [data-mic]")
        page.wait_for_selector('.code-live [data-mic][aria-pressed=true]')
        page.click(".code-live [data-mic]")
        ws = sockets[0]
        task = {"type": "code", "action": "task", "id": "test1", "question": "Проверь проект"}
        ws.send(json.dumps(task))
        ws.send(json.dumps(task))
        page.wait_for_timeout(1800)
        page.screenshot(path=str(output / "task.png"))
        print("Отправки", sent, "этапы", reports[:8], "ошибки", page.errors)
        assert sent == ["Проверь проект"]
        assert [x.get("stage") for x in reports if x["type"] == "code_progress"] == ["reading", "finished"]
        assert "hidden.py" not in str(reports)
        page.fill("#prompt", "Мой текст")
        ws.send(json.dumps(dict(task, id="test2")))
        page.wait_for_timeout(300)
        assert page.input_value("#prompt") == "Мой текст" and len(sent) == 1
        page.click(".code-live [data-finish]")
        page.wait_for_timeout(300)
        assert not page.locator(".code-live").count() and not page.errors
        assert reports[-1]["type"] == "end"


if __name__ == "__main__":
    import sys
    run(Path(sys.argv[1]))
