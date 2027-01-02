"""Проверки нового интерфейса (React) в браузере: разработка, облачный чат, поиск, настройки, страницы, правая панель.

Запуск: python scripts/smoke_next.py (сначала `npm run build` в frontend/). Ответы сервера подставные, ИИ не вызывается.
"""

from __future__ import annotations

import base64
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from billing_mock import Billing  # noqa: E402
from ui_testkit import WINDOWS_INIT, Api, browser_page  # noqa: E402
from koddi.skills.catalog import BUILTIN as BUILTIN_SKILLS  # noqa: E402

TURN = {"id": 7, "status": "completed", "created_at": "2026-10-17T10:00:00+00:00", "completed_at": "2026-10-17T10:02:13+00:00", "timeline": []}
DIFF = "--- a/app.py\n+++ b/app.py\n@@ -1,3 +1,4 @@\n import os\n-print('a')\n+print('b')\n+print('c')\n x = 1\n"


def sse(events):
    out = ""
    for index, (kind, data) in enumerate(events):
        out += f"id: {index}\nevent: {kind}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"
    return out


def development_api():
    api = Api()
    events = [
        {"event": "tool.call", "data": {"id": "a1", "name": "file.read", "arguments": {"path": "app.py"}}, "sequence": 3, "created_at": "2026-10-17T10:00:10+00:00"},
        {"event": "tool.result", "data": {"id": "a1", "name": "file.read", "arguments": {"path": "app.py"}, "result": {"ok": True}}, "sequence": 4, "created_at": "2026-10-17T10:00:11+00:00"},
        {"event": "tool.call", "data": {"id": "a2", "name": "file.write_patch", "arguments": {"path": "app.py"}}, "sequence": 5, "created_at": "2026-10-17T10:01:10+00:00"},
        {"event": "tool.result", "data": {"id": "a2", "name": "file.write_patch", "arguments": {"path": "app.py"}, "result": {"ok": True, "added_lines": 4, "removed_lines": 1}}, "sequence": 6, "created_at": "2026-10-17T10:01:11+00:00"},
    ]
    messages = [
        {"id": 1, "role": "user", "content": "Почему приложение фризится?", "metadata": {"turn_id": 7}, "created_at": "2026-10-17T10:00:00+00:00"},
        {"id": 2, "role": "assistant", "content": "Сначала посмотрю код.", "metadata": {"kind": "activity", "channel": "commentary", "status": "completed", "sequence": 2, "turn": TURN, "turn_id": 7, "events": events}, "created_at": "2026-10-17T10:00:05+00:00"},
        {"id": 3, "role": "assistant", "content": "## Итог\n\nПричина в **таймере**:\n\n```python\nprint('hello')\n```\n\n- первый\n- второй", "metadata": {"channel": "final", "status": "completed", "turn_id": 7, "sequence": 9, "turn": TURN}, "created_at": "2026-10-17T10:02:13+00:00"},
    ]
    change = {"id": 5, "description": "Правка app.py", "status": "applied", "diff": DIFF, "files": [{"path": "app.py", "before_hash": "a", "after_hash": "b"}]}
    api.extra["/api/chats/1/messages"] = lambda m, p, b, q: messages
    api.extra["/api/chats/1/turn"] = lambda m, p, b, q: {"active": False}
    # открытый чат окно отмечает прочитанным, чтобы он стал прочитанным и на сайте
    api.extra["/api/chats/1/seen"] = lambda m, p, b, q: {"ok": True}
    api.extra["/api/chats/1/changes"] = lambda m, p, b, q: [change]
    api.extra["/api/chats/1/plan"] = lambda m, p, b, q: {"turn_id": 7, "steps": [{"title": "Прочитать код", "status": "completed"}, {"title": "Исправить таймер", "status": "running"}], "document": "# План\n\n1. Прочитать\n2. Исправить", "ready": True}
    api.extra["/api/projects/1/files"] = lambda m, p, b, q: {"items": [{"path": "app.py"}, {"path": "README.md"}]}
    api.extra["/api/projects/1/file"] = lambda m, p, b, q: {"content": "print(1)\n", "hash": "h1", "read_only": False}
    api.extra["/api/changes"] = lambda m, p, b, q: [change]
    api.extra["/api/chats/1/context-breakdown"] = lambda m, p, b, q: {
        "window": 200000, "used": 3000, "compact_at": 150000, "exact": None, "estimate": 3000,
        "rows": [{"key": "system", "name": "Системные инструкции", "tokens": 3000, "items": []}, {"key": "free", "name": "Свободно", "tokens": 147000, "items": []}],
    }
    api.extra["/api/browser/live"] = lambda m, p, b, q: []
    return api


def open_project(page, name="demo-app"):
    """Строка проекта раскрывает и сворачивает список: раскрытый не трогаем."""
    row = page.locator(f".project-toggle:has-text('{name}')").first
    if row.get_attribute("aria-expanded") != "true":
        row.click()
    page.wait_for_timeout(400)


def open_chat(page, title="Фризы при возврате из фона"):
    open_project(page)
    page.click(f"text={title}")
    page.wait_for_timeout(900)


def check(condition, message):
    if not condition:
        raise AssertionError(message)


def scenario_boot_and_open():
    api = development_api()
    with browser_page(api) as page:
        page.wait_for_timeout(1200)
        page.wait_for_timeout(1400)
        check(page.locator("#main[data-home] .home-word").inner_text() == "Докки", "новый экран разработки")
        check(page.locator(".home-stage svg.dokky-mascot").count() == 1, "маскот на новом экране")
        check(page.locator(".home-row:has-text('Открыть проект')").count() == 1, "открыть проект с нового экрана")
        check(page.locator("#title").inner_text() == "", "у нового чата нет названия")
        open_chat(page)
        check(page.locator("#title").inner_text() == "Фризы при возврате из фона", "название чата")
        check(page.locator(".journal-completed .journal-summary-copy").inner_text() == "Работал 2 мин. 13 сек.", "итог журнала")
        check(page.locator("article.message.user").count() == 1, "одно сообщение пользователя")
        check(page.locator(".code-block").count() == 1, "блок кода")
        # журнал раскрывается плавно и показывает этапы
        page.click(".journal-completed > summary")
        page.wait_for_timeout(500)
        check(page.locator(".journal-segment").count() == 1, "этап журнала")
        page.click(".journal-segment > summary")
        page.wait_for_timeout(500)
        check(page.locator(".journal-segment .activity-line").count() == 2, "действия этапа")
        check("Правка" in page.locator(".journal-segment .journal-badge").inner_text() or "+4" in page.locator(".journal-segment .journal-badge").inner_text(), "счётчик правок")
        check(not page.errors, f"ошибки страницы: {page.errors}")
        check(not api.unexpected, f"лишние запросы: {api.unexpected}")


def scenario_send_stream():
    api = development_api()
    state = {"sent": False}
    answer = "Всё **отлично**, спасибо!\n\n1. один\n2. два"
    user = {"id": 21, "role": "user", "content": "Привет", "metadata": {"turn_id": 9}, "created_at": "2026-10-17T11:00:00+00:00"}
    final = {"id": 22, "role": "assistant", "content": answer, "metadata": {"channel": "final", "status": "completed", "turn_id": 9, "sequence": 5, "turn": {**TURN, "id": 9}}, "created_at": "2026-10-17T11:00:19+00:00"}
    api.extra["/api/chats"] = lambda m, p, b, q: ({"id": 50, "title": "Новый чат", "mode": "chat", "model": "dokky-code", "project_id": None, "updated_at": "2026-10-17T11:00:00+00:00"} if m == "POST" else api.local_chats)
    api.extra["/api/chats/50/messages"] = lambda m, p, b, q: [user, final] if state["sent"] else []
    api.extra["/api/chats/50/turn"] = lambda m, p, b, q: {"active": False}
    api.extra["/api/chats/50/plan"] = lambda m, p, b, q: {"steps": [], "document": "", "turn_id": None}
    api.extra["/api/chats/50/changes"] = lambda m, p, b, q: []

    def send_route(route):
        if route.request.method != "POST":
            return route.fallback()
        state["sent"] = True
        body = sse([
            ("turn.started", {"turn_id": 9, "chat_title": "Приветствие"}),
            ("message.delta", {"message_id": 22, "content": "Всё **отлично**, ", "offset": 0}),
            ("message.delta", {"message_id": 22, "content": "спасибо!\n\n1. один\n2. два", "offset": 16}),
            ("turn.completed", {"turn_id": 9}),
        ])
        return route.fulfill(status=200, content_type="text/event-stream", body=body)

    with browser_page(api) as page:
        page.wait_for_timeout(1200)
        page.route("**/api/chats/50/messages", send_route)
        page.fill("#prompt", "Привет")
        page.click("#send")
        page.wait_for_timeout(300)
        page.wait_for_timeout(2500)
        check(page.locator("#title").inner_text() == "Приветствие", "название чата пришло с сервера")
        check(page.locator("article.message.user").count() == 1, "ровно одно сообщение пользователя")
        check(page.locator("article.message.assistant").count() == 1, "ровно один ответ")
        check("отлично" in page.locator("article.message.assistant").inner_text(), "текст ответа")
        check(page.locator("article.message.assistant .message-actions").count() == 1, "кнопки готового ответа")
        check(page.locator("#send").get_attribute("data-icon") == "send", "кнопка снова отправляет")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_repeated_sends_do_not_leak():
    """Одинаковые сообщения подряд (с картинкой и без) не остаются в ленте нового чата и на других страницах."""
    api = development_api()
    state = {"messages": [], "turn": 30}
    api.extra["/api/chats"] = lambda m, p, b, q: ({"id": 50, "title": "Новый чат", "mode": "chat", "model": "dokky-code", "project_id": None, "updated_at": "2026-10-17T11:00:00+00:00"} if m == "POST" else api.local_chats)
    api.extra["/api/chats/50/messages"] = lambda m, p, b, q: state["messages"]
    api.extra["/api/chats/50/turn"] = lambda m, p, b, q: {"active": False}
    api.extra["/api/chats/50/plan"] = lambda m, p, b, q: {"steps": [], "document": "", "turn_id": None}
    api.extra["/api/chats/50/changes"] = lambda m, p, b, q: []

    def send_route(route):
        if route.request.method != "POST":
            return route.fallback()
        state["turn"] += 1
        turn = state["turn"]
        user = {"id": turn * 10, "role": "user", "content": "Странно", "metadata": {"turn_id": turn}}
        reply = {"id": turn * 10 + 1, "role": "assistant", "content": f"Ответ {turn}", "metadata": {"channel": "final", "status": "completed", "turn_id": turn}}
        state["messages"] = [*state["messages"], user, reply]
        body = sse([("turn.started", {"turn_id": turn}), ("message.delta", {"message_id": reply["id"], "content": reply["content"], "offset": 0}), ("turn.completed", {"turn_id": turn})])
        return route.fulfill(status=200, content_type="text/event-stream", body=body)

    with browser_page(api) as page:
        page.wait_for_timeout(1200)
        page.route("**/api/chats/50/messages", send_route)
        for _ in range(3):
            page.fill("#prompt", "Странно")
            page.click("#send")
            page.wait_for_timeout(1600)
        check(page.locator("#feed article.message.user").count() == 3, f"сообщений пользователя: {page.locator('#feed article.message.user').count()}")
        check(page.locator("#feed article.message.assistant").count() == 3, "ответов")
        keys = page.evaluate("[...document.querySelectorAll('#feed [data-message-id]')].map((n) => n.dataset.messageId)")
        check(len(keys) == len(set(keys)), f"повтор узлов в ленте: {keys}")
        page.click("#new-chat")
        page.wait_for_timeout(900)
        check(page.locator("#feed article.message").count() == 0, "в новом чате остались старые сообщения")
        page.click("#side-more")
        page.wait_for_timeout(400)
        page.click("[aria-label='Навыки']")
        page.wait_for_timeout(900)
        check(page.locator("#feed article.message").count() == 0, "на странице навыков остались сообщения чата")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_fast_correction():
    api = development_api()
    with browser_page(api) as page:
        page.wait_for_timeout(1200)
        open_chat(page)
        pending = []
        page.route("**/api/chats/1/messages", lambda route: pending.append(route) if route.request.method == "POST" else route.fallback())
        page.route("**/api/chats/1/queue?immediate=true", lambda route: pending.append(route))
        field = page.locator("#prompt")
        field.fill("Первая задача")
        field.press("Enter")
        page.wait_for_timeout(200)
        check(len(pending) == 1 and not field.input_value(), "поле не очистилось до начала потока")
        field.fill("Уточнение")
        field.press("Enter")
        page.wait_for_timeout(200)
        check(len(pending) == 2 and not field.input_value(), "уточнение ждёт ответа сервера в поле")
        payload = pending[1].request.post_data_json
        check(payload["content"] == "Уточнение", "потерялся текст уточнения")
        field.fill("Следующий черновик")
        pending[1].fulfill(json={"paused": False, "items": [{"id": payload["request_id"], "version": 1, "content": "Уточнение", "status": "queued"}]})
        page.wait_for_timeout(200)
        check(field.input_value() == "Следующий черновик", "сбросился новый черновик")
        pending[0].fulfill(content_type="text/event-stream", body=sse([("turn.completed", {"turn_id": 9})]))
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_requests_queue_plan():
    api = development_api()
    pending = [{"id": 3, "kind": "approval", "chat_id": 1, "payload": {"name": "shell.run", "arguments": {"command": "ls"}}}]
    api.extra["/api/agent/requests"] = lambda m, p, b, q: pending
    api.extra["/api/agent/requests/3/respond"] = lambda m, p, b, q: pending.clear() or {"ok": True}
    api.extra["/api/chats/1/queue"] = lambda m, p, b, q: {"paused": False, "items": [{"id": 1, "version": 1, "status": "queued", "content": "Потом сделай тесты"}]}
    queued = {"paused": False, "items": [{"id": 1, "version": 1, "status": "queued", "content": "Потом сделай тесты"}]}
    api.extra["/api/chats/1/queue/1/promote"] = lambda m, p, b, q: queued
    api.extra["/api/chats/1/queue/resume"] = lambda m, p, b, q: queued
    with browser_page(api) as page:
        page.wait_for_timeout(1200)
        open_chat(page)
        check(page.locator(".approval-panel").count() == 1, "запрос подтверждения")
        question = pending.pop()
        page.evaluate("window.dispatchEvent(new Event('focus'))")
        page.locator(".approval-panel").wait_for(state="detached", timeout=2500)
        pending.append(question)
        page.evaluate("window.dispatchEvent(new CustomEvent('koddi:window-active', {detail:true}))")
        page.locator(".approval-panel").wait_for(timeout=2500)
        check(page.locator("#local-queue .queue-row").count() == 1, "очередь запросов")
        check("1 в очереди" in page.locator("#local-queue .queue-header").inner_text(), "заголовок очереди считает запросы")
        page.screenshot(path=str(Path(__file__).resolve().parents[1] / "_screens" / "queue-and-approval.png"))
        # «отправить сейчас»: запрос встаёт первым и очередь продолжается
        page.click("#local-queue .queue-row button[aria-label='Отправить сейчас']")
        page.wait_for_timeout(500)
        check(any(c[0] == "POST" and c[1] == "/api/chats/1/queue/1/promote" for c in api.calls) and any(c[0] == "POST" and c[1] == "/api/chats/1/queue/resume" for c in api.calls), "запрос из очереди не запущен сейчас")
        check(page.locator("#live-plan .live-plan-count").inner_text().endswith("из 2"), "план в ленте")
        check(page.locator("#plan-approval").count() == 1, "документ плана")
        page.click(".approval-panel .primary")
        page.wait_for_timeout(500)
        check(page.locator(".approval-panel").count() == 0, "подтверждение закрыто")
        check(any(call[1] == "/api/agent/requests/3/respond" and call[2] == {"approved": True} for call in api.calls), "ответ отправлен")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_agent_questions_and_diff_layout():
    """Несколько вопросов агента с вариантами и свой ответ; длинные строки diff не раздвигают карточку «Изменения»."""
    api = development_api()
    questions = [
        {"question": "Что именно происходит?", "header": "Симптом", "options": [{"label": "Лента не очищается", "description": "в новом чате видны старые сообщения"}, {"label": "Агент помнит старое"}]},
        {"question": "Где это видно?", "options": [{"label": "Разработка"}, {"label": "Чат"}], "multi_select": True},
        {"question": "Опишите подробнее, если хотите", "options": []},
    ]
    pending = [{"id": 4, "kind": "question", "chat_id": 1, "payload": {"question": "...", "questions": questions}}]
    api.extra["/api/agent/requests"] = lambda m, p, b, q: pending
    api.extra["/api/agent/requests/4/respond"] = lambda m, p, b, q: pending.clear() or {"ok": True}
    long_line = "f\"& ([scriptblock]::Create(" + "x" * 240 + "))\""
    diff = f"--- a/runner.py\n+++ b/runner.py\n@@ -1,2 +1,2 @@\n import os\n-{long_line}\n+{long_line}2\n"
    change = {"id": 5, "description": "Правка runner.py", "status": "applied", "diff": diff, "turn_id": 7, "files": [{"path": "backend/koddi/tools/runner.py", "before_hash": "a", "after_hash": "b"}]}
    api.extra["/api/chats/1/changes"] = lambda m, p, b, q: [change]
    with browser_page(api, viewport=(1300, 900)) as page:
        page.wait_for_timeout(1200)
        open_chat(page)
        # вопросы идут по одному: вкладки, «1 из 3», «Далее»
        check(page.locator(".question-panel .question-tab").count() == 3, "три вкладки вопросов")
        check("1 из 3" in page.locator(".question-panel .question-count").inner_text(), "номер вопроса")
        check(page.locator(".question-panel .question-item").count() == 1, "на экране один вопрос")
        submit = page.locator(".question-panel button[type=submit]")
        check(submit.is_disabled(), "дальше без ответа")
        # один вариант - сразу следующий вопрос
        page.get_by_role("radio", name="Лента не очищается").click()
        page.wait_for_timeout(500)
        check("2 из 3" in page.locator(".question-panel .question-count").inner_text(), "переход ко второму вопросу")
        page.get_by_role("checkbox", name="Разработка", exact=True).click()
        page.get_by_role("checkbox", name="Чат", exact=True).click()
        submit.click()
        page.wait_for_timeout(500)
        check("3 из 3" in page.locator(".question-panel .question-count").inner_text(), "третий вопрос")
        field = page.locator(".question-panel textarea").first
        field.fill("Строка один\nСтрока два\nСтрока три\nСтрока четыре")
        check(field.evaluate("(n) => n.clientHeight > 70 && n.scrollWidth <= n.clientWidth + 1"), "поле не растёт или текст уходит вправо")
        page.screenshot(path=str(Path(__file__).resolve().parents[1] / "_screens" / "agent-questions.png"))
        submit.click()
        page.wait_for_timeout(500)
        sent = [c[2] for c in api.calls if c[1] == "/api/agent/requests/4/respond"]
        check(sent and sent[-1] == {"answers": [
            {"selected": ["Лента не очищается"], "text": ""},
            {"selected": ["Разработка", "Чат"], "text": ""},
            {"selected": [], "text": "Строка один\nСтрока два\nСтрока три\nСтрока четыре"},
        ]}, f"ответ: {sent}")
        page.click("#inspector-diff .card-head")
        page.wait_for_timeout(700)
        page.click(".change-file")
        page.wait_for_timeout(500)
        box = page.evaluate("""(() => {
          const card = document.querySelector('#inspector-diff').getBoundingClientRect();
          const buttons = [...document.querySelectorAll('#turn .actions button')].map((b) => b.getBoundingClientRect());
          const diff = document.querySelector('#turn .code-diff');
          return {cardRight: card.right, cardBottom: card.bottom, buttonsRight: Math.max(...buttons.map((b) => b.right)),
            scrolls: diff.scrollWidth > diff.clientWidth, contentBottom: document.querySelector('#turn').getBoundingClientRect().bottom,
            panelBottom: document.querySelector('#inspector-content').getBoundingClientRect().bottom};
        })()""")
        check(box["buttonsRight"] <= box["cardRight"] and box["scrolls"], f"кнопки или diff выходят за карточку: {box}")
        # карточка по высоте содержимого: под кнопками нет пустого места до низа панели
        check(box["cardBottom"] - box["contentBottom"] < 40 and box["cardBottom"] < box["panelBottom"] - 100, f"пустое место в карточке: {box}")
        page.screenshot(path=str(Path(__file__).resolve().parents[1] / "_screens" / "inspector-diff.png"))
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_compact_permissions():
    """Проверяем переносы списка файлов, область выдачи и доступность кнопок."""
    from koddi.policy.describe import describe_action

    api = development_api()
    files = ["app.py", "ui.py", "test.py", "src/" + "a" * 155 + ".py"]
    patch = "*** Begin Patch\n" + "".join(f"*** Update File: {path}\n@@\n-old\n+new\n" for path in files) + "*** End Patch"
    args = {"patch": patch}
    action = describe_action("patch.apply", args)
    action.update(project_edits=True, scope="правки файла app.py, правки файла ui.py, правки файла test.py и ещё 1")
    pending = [{"id": 14, "kind": "approval", "chat_id": 1,
                "payload": {"name": "patch.apply", "arguments": args, "action": action}}]
    api.extra["/api/agent/requests"] = lambda *_: pending
    with browser_page(api, viewport=(1320, 900)) as page:
        page.wait_for_selector("#prompt")
        open_chat(page)
        card = page.locator(".approval-panel")
        row = card.locator(".approval-body > .approval-scope")
        row.wait_for()
        check(row.inner_text() == "app.py, ui.py, test.py и ещё 1", "пути без дублей")
        check(row.evaluate("e => e.offsetHeight <= Math.ceil(parseFloat(getComputedStyle(e).lineHeight))"), "короткие пути в строку")
        check("этих файлов без запросов до конца чата" in card.locator(".approval-grant").inner_text(), "область следующих правок")
        card.locator("summary").click()
        check(files[-1] in card.locator("details .approval-scope").inner_text(), "длинный путь доступен целиком")
        # минимум десктопного окна 960, для более узкого чата сворачиваем обе боковые панели
        for width in (960, 410, 320):
            if width == 410:
                for side in ("left", "right"):
                    button = page.locator(f"#toggle-{side}")
                    if button.get_attribute("aria-expanded") == "true":
                        button.click()
                page.wait_for_selector("#shell.left-collapsed.right-collapsed")
            page.set_viewport_size({"width": width, "height": 720})
            page.wait_for_timeout(350)
            check(card.evaluate("e => e.scrollWidth <= e.clientWidth + 1"), f"карточка при ширине {width}")
            check(card.locator(".approval-body").evaluate("e => e.scrollWidth <= e.clientWidth + 1"), "перенос длинного пути")
            check(card.locator(".actions button").count() == 3, "все варианты ответа")
            check(card.locator(".primary").is_visible(), "кнопка подтверждения")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_permission_modes():
    """Три режима подтверждений; «Разрешить всё» только через предупреждение; карточка разрешения без JSON."""
    api = development_api()
    action = {"title": "Выполнить команду", "target": "", "detail": "Remove-Item build -Recurse", "kind": "command", "outside_project": [], "dangerous": True}
    review = {"available": True, "allowed": False, "necessity": 7, "safety": 3, "reason": "Команда удаляет папку сборки, решите сами."}
    api.extra["/api/agent/requests"] = lambda m, p, b, q: [{"id": 4, "kind": "approval", "chat_id": 1, "payload": {"name": "shell.run", "arguments": {"command": "Remove-Item build -Recurse"}, "action": action, "review": review}}]
    with browser_page(api, viewport=(1300, 900)) as page:
        page.wait_for_timeout(1200)
        open_chat(page)
        card = page.locator(".approval-panel")
        text = card.inner_text()
        check("Докки хочет выполнить команду" in text and "Remove-Item build -Recurse" in text, f"краткая карточка действия: {text!r}")
        check("{" not in text and "Докки: Команда удаляет папку сборки" in text, f"в карточке JSON или нет вердикта: {text!r}")
        card.locator('.approval-details > summary').click()
        check('Remove-Item build -Recurse' in card.inner_text(), 'команда остаётся видна')
        check(card.locator("pre.approval-command").count() == 1 and card.locator(".approval-note.warn").count() == 1, "команда и предупреждение")
        page.click("button[aria-label='Разрешения действий']")
        page.wait_for_selector("[role=option]:has-text('Разрешить всё')", timeout=3000)
        labels = [item.inner_text().strip() for item in page.locator("[role=option]").all()]
        check(labels == ["Вручную", "Автоматически", "Разрешить всё"], f"режимы: {labels}")
        page.click("[role=option]:has-text('Разрешить всё')")
        page.wait_for_selector("dialog.dialog[open]", timeout=3000)
        dialog = page.locator("dialog.dialog[open]")
        body = dialog.inner_text()
        check("любые действия без подтверждений" in body and "Рекомендуем вместо этого автоматический режим" in body, f"текст предупреждения: {body!r}")
        check(dialog.locator("button.btn-primary").inner_text().strip() == "Включить автоматический режим", "рекомендованная кнопка")
        page.wait_for_timeout(700)
        page.screenshot(path=str(Path(__file__).resolve().parents[1] / "_screens" / "permission-full-dialog.png"))
        # Enter выбирает безопасный рекомендованный вариант
        page.keyboard.press("Enter")
        page.wait_for_timeout(500)
        puts = [call[2] for call in api.calls if call[0] == "PUT" and call[1] == "/api/settings" and isinstance(call[2], dict) and "permission_profile" in call[2]]
        check(puts and puts[-1]["permission_profile"] == "trusted" and "confirm_full_access" not in puts[-1], f"выбран автоматический: {puts}")
        page.click("button[aria-label='Разрешения действий']")
        page.click("[role=option]:has-text('Разрешить всё')")
        page.wait_for_selector("dialog.dialog[open]", timeout=3000)
        page.locator("dialog.dialog[open] .actions.choice button:has-text('Разрешить всё')").click()
        page.wait_for_timeout(500)
        puts = [call[2] for call in api.calls if call[0] == "PUT" and call[1] == "/api/settings" and isinstance(call[2], dict) and "permission_profile" in call[2]]
        check(puts[-1] == {"permission_profile": "full", "confirm_full_access": True, "project_id": 1}, f"полный доступ с подтверждением: {puts[-1]}")
        check(not page.errors, f"ошибки страницы: {page.errors}")

def scenario_turn_result():
    """Сводка использует карточку панели, не участвует в перестановке блоков и не обрезает проверки."""
    api = development_api()
    result = {"files": 1, "checks": [{"name": "pytest", "status": "passed"}], "screens": [], "freshness": "current"}
    api.extra["/api/chats/1/turns/7/result"] = lambda *_: result
    with browser_page(api, viewport=(1280, 660)) as page:
        page.wait_for_timeout(1200)
        open_chat(page)
        card = page.locator("#card-result")
        card.wait_for()
        head = card.locator(".card-head")
        check(card.get_attribute("data-card") is None, "сводка попала в порядок блоков")
        check(card.locator(".turn-check .positive").inner_text() == "Пройдена", "успешная проверка")
        check(card.evaluate("""n => {
          const other = document.querySelector('#card-environment');
          const [a,b] = [...n.querySelectorAll('.turn-action')].map(el => el.getBoundingClientRect());
          return n.offsetWidth === other.offsetWidth && getComputedStyle(n).backgroundColor === getComputedStyle(other).backgroundColor
            && a.width === b.width && a.bottom <= b.top && b.height >= 30 && b.width > n.offsetWidth * .85;
        }"""), "карточка или строки действий не выровнены")
        head.press("Enter")
        check(card.locator(".card-body").evaluate("n => n.inert"), "действия свёрнутого блока остались доступны")
        head.press("Space")
        page.wait_for_timeout(500)
        for label, target in (("Изменённые файлы", "diff"), ("Качество и проверки", "quality")):
            card.get_by_role("button", name=label).click()
            page.wait_for_selector(f"#inspector-{target}.open")
            check(not card.count(), "сводка перекрывает выбранный раздел")
            page.locator(f"#inspector-{target} .card-head").click()
            card.wait_for()
            page.wait_for_timeout(500)
        result.update(freshness="stale", screens=[{"name": "Макет" * 20, "status": "failed", "freshness": "current"}])
        page.evaluate("window.dispatchEvent(new Event('dokky-map-updated'))")
        card.get_by_text("Нужен повтор").wait_for()
        check(not card.locator(".positive").count() and card.locator(".danger").count() == 1, "устаревший или ошибочный результат")
        check(card.evaluate("n => [...n.querySelectorAll('.turn-check')].every(e => e.scrollWidth <= e.clientWidth+1 && e.getBoundingClientRect().bottom <= n.getBoundingClientRect().bottom+1)"), "длинный результат обрезан")
        panel = page.locator("#inspector-content")
        check(panel.evaluate("n => getComputedStyle(n).overflowY === 'auto' && n.scrollHeight > n.clientHeight"), "панель не прокручивается")
        panel.hover()
        page.mouse.wheel(0, 2400)
        page.wait_for_function("() => document.querySelector('.panel-setup-open').getBoundingClientRect().bottom <= innerHeight")
        page.locator(".panel-setup-open").click()
        page.locator(".panel-setup-done").click()
        card.wait_for()
        result.update(files=0, checks=[], screens=[])
        page.evaluate("window.dispatchEvent(new Event('dokky-map-updated'))")
        card.wait_for(state="detached")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_inspector():
    api = development_api()
    api.extra["/api/chats/1/subagents"] = lambda *_: {"agents": [
        {"id": 8, "title": "Проверка", "status": "completed", "summary": "Проверка завершена"}
    ]}
    api.extra["/api/chats/1/messages/timeline"] = lambda *_: {"items": [
        {"id": 1, "content": "Первый запрос", "created_at": ""}
    ], "before": None}
    # лента должна прокручиваться, иначе полосы нет
    api.extra["/api/chats/1/messages"] = lambda m, p, b, q: [{"id": i, "role": "user" if i % 2 else "assistant", "content": "Строка сообщения. " * 40, "metadata": {}} for i in range(1, 15)]
    with browser_page(api) as page:
        page.wait_for_timeout(1200)
        open_chat(page)
        page.wait_for_timeout(700)
        check(page.locator("#toggle-right[aria-expanded=true]").count() == 1, "правая панель в чате разработки должна быть открыта по умолчанию")
        check(page.locator("#card-environment .environment-list").count() == 1, "карточка среды")
        # правая панель - часть чата: без разделителя и с тем же фоном
        look = page.evaluate("""(() => { const r = getComputedStyle(document.querySelector('#right')), p = getComputedStyle(document.querySelector('.inspector-panel')), m = getComputedStyle(document.querySelector('#main'));
          return {divider: p.borderLeftWidth, shadow: r.boxShadow, same: p.backgroundColor === m.backgroundColor}; })()""")
        check(look["divider"] == "0px" and look["shadow"] == "none" and look["same"], f"у правой панели есть разделитель или другой фон: {look}")
        # полоса прокрутки ленты остаётся у правого края окна, правее панели
        page.mouse.move(1268, 400)
        page.wait_for_timeout(400)
        thumb = page.evaluate("""(() => { const t = document.querySelector('.overlay-thumb.visible'); if (!t) return null; const b = t.getBoundingClientRect(); return {right: b.right, width: b.width, window: innerWidth}; })()""")
        check(thumb is not None and thumb["right"] > 1250 and thumb["width"] <= 6, f"полоса прокрутки: {thumb}")
        # ползунок остаётся на прежнем месте, а зона захвата уходит влево от зоны изменения размера окна (3 px у края)
        grab = page.evaluate("""(() => { const t = document.querySelector('.overlay-thumb.visible'); const b = t.getBoundingClientRect(); const y = b.top + b.height / 2;
          return {left: b.left, width: b.width, atEdge: document.elementFromPoint(innerWidth - 2, y) === t, atLeft: document.elementFromPoint(b.left - 6, y) === t}; })()""")
        check(grab["width"] <= 6 and grab["atLeft"] and not grab["atEdge"], f"зона захвата полосы прокрутки: {grab}")
        page.click("#inspector-diff .card-head")
        page.wait_for_timeout(700)
        check(page.locator(".change-file").count() == 1, "файл изменений")
        page.click(".change-file")
        page.wait_for_timeout(400)
        check(page.locator(".diff-line.added").count() == 2, "добавленные строки")
        page.click("#inspector-files .card-head")
        page.wait_for_timeout(700)
        check(page.locator(".file-row").count() == 2, "файлы проекта")
        page.click(".file-row >> nth=0")
        page.wait_for_timeout(700)
        check(page.locator(".file-editor").count() == 1, "редактор файла")
        page.click("#card-plan .card-head")
        page.wait_for_timeout(700)
        check(page.locator("#task-plan .plan-list li").count() == 2, "план в панели")
        page.click("#task-plan summary:has-text('Проверка')")
        page.wait_for_selector("#task-plan p:has-text('Проверка завершена')")
        page.click("#task-plan summary:has-text('История запросов')")
        page.click("#task-plan button:has-text('Первый запрос')")
        page.wait_for_function("""() => {
            const node = document.querySelector('#feed [data-message-id="1"]');
            return node && node.getBoundingClientRect().top < innerHeight && node.getBoundingClientRect().bottom > 0;
        }""")
        check(page.evaluate("""() => {
            const root = document.documentElement, old = root.dataset.theme;
            try {
                return ['light', 'dark'].every(theme => {
                    root.dataset.theme = theme;
                    const color = getComputedStyle(document.querySelector('.sidebar-panel')).backgroundColor;
                    return [...document.querySelectorAll('.inspector-card')].every(card => getComputedStyle(card).backgroundColor === color);
                });
            } finally { root.dataset.theme = old; }
        }"""), "фон карточек отличается от меню")
        # блоки переставляются перетаскиванием за заголовок: «План» наверх, порядок уходит в настройки
        page.click("#card-plan .card-head")
        page.wait_for_timeout(600)
        def order():
            return page.evaluate("[...document.querySelectorAll('#inspector-content > .inspector-card')].map((n) => n.dataset.card)")

        plan = page.locator("#card-plan .card-head").bounding_box()
        diff = page.locator("#inspector-diff .card-head").bounding_box()
        page.mouse.move(plan["x"] + 40, plan["y"] + plan["height"] / 2)
        page.mouse.down()
        for step in range(1, 13):
            page.mouse.move(plan["x"] + 40, plan["y"] + plan["height"] / 2 - (plan["y"] - diff["y"] + 10) * step / 12)
            page.wait_for_timeout(16)
        check(page.locator("#card-plan.dragging").count() == 1, "перетаскиваемый блок не отмечен")
        page.mouse.up()
        page.wait_for_timeout(500)
        check(order()[:3] == ["environment", "context", "plan"], f"порядок после перетаскивания: {order()}")
        check(page.locator("#card-plan.open").count() == 0, "отпускание после перетаскивания раскрыло блок")
        saved = [call[2] for call in api.calls if call[0] == "PUT" and call[1] == "/api/settings" and isinstance(call[2], dict) and "inspector_order" in call[2]]
        check(saved and saved[-1]["inspector_order"][:3] == ["environment", "context", "plan"], f"порядок не сохранён: {saved}")
        check(page.evaluate("document.querySelector('#card-plan').style.transform") == "", "у блока остался сдвиг")
        # Alt+стрелка возвращает блок на место
        page.focus("#card-plan .card-head")
        page.keyboard.press("Alt+ArrowDown")
        page.wait_for_timeout(400)
        check(order()[2:4] == ["diff", "plan"], f"Alt+стрелка вниз: {order()}")
        check(page.evaluate("document.activeElement?.closest('.inspector-card')?.id") == "card-plan", "фокус ушёл с заголовка")
        page.reload()
        page.wait_for_timeout(1200)
        open_chat(page)
        page.wait_for_timeout(700)
        check(order()[2:4] == ["diff", "plan"], f"порядок после перезагрузки: {order()}")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def map_payload():
    """Мозаика карты настоящего кода (часть этого репозитория), разобранный тем же модулем, что и в приложении."""
    root = Path(__file__).resolve().parents[1]
    sys.path.insert(0, str(root / "backend"))
    from koddi.projectmap.graph import Graph
    from koddi.projectmap.parse import language_of, parse_file
    from koddi.projectmap.views import treemap_payload

    files = {}
    for folder in ("backend/koddi/projectmap", "backend/koddi/tools", "frontend/src/state", "frontend/src/components/inspector"):
        for path in sorted((root / folder).iterdir()):
            relative = path.relative_to(root).as_posix()
            if path.is_file() and language_of(relative):
                data = path.read_bytes()
                files[relative] = {"size": len(data), "sha256": "0" * 64, "info": parse_file(relative, data)}
    note = {"id": 1, "kind": "decision", "title": "Карта строится на сервере", "body": "Интерфейс только показывает [[backend/koddi/projectmap/service.py]].", "targets": [{"ref": "file:backend/koddi/projectmap/views.py"}]}
    graph = Graph(files, [note], version=3)
    payload = treemap_payload(graph)
    payload["state"] = {"status": "ready", "files": len(files), "truncated": False, "built_at": "2026-10-26 10:00:00", "error": None}
    payload["watch"] = "events"
    return payload


def scenario_quality_card():
    api = development_api()
    runs = [
        {"id": 3, "gate": "crap", "status": "unavailable", "turn_id": 7, "started_at": "", "duration_ms": 12,
         "summary": {"unknown_coverage": 2, "notes": ["для 2 функций нет пригодного покрытия"]}, "findings": []},
        {"id": 4, "gate": "mutation", "status": "failed", "turn_id": 7, "started_at": "", "duration_ms": 900,
         "summary": {"evaluated": 6, "killed": 5, "survived": 1}, "findings": [
             {"key": "calc.py|grade|1", "path": "calc.py", "line_start": 2, "kind": "survived", "severity": "high",
              "evidence": {"original": ">=", "replacement": ">", "operator": "compare"}, "advice": "допиши поведенческий тест"}]},
        {"id": 5, "gate": "dry", "status": "skipped", "turn_id": 7, "started_at": "", "duration_ms": 3, "summary": {}, "findings": []},
    ]
    api.extra["/api/projects/1/quality/runs"] = lambda m, p, b, q: {"runs": runs}
    api.extra["/api/projects/1/architecture"] = lambda m, p, b, q: {"policy": None, "proposal_label": "ПРЕДЛОЖЕНИЕ - не применено", "proposals": [
        {"id": 9, "name": "три слоя", "note": "по графу импортов", "created_at": "", "label": "ПРЕДЛОЖЕНИЕ - не применено",
         "policy": {"version": 0, "layers": [{"name": "domain", "paths": ["app/domain/**"]}, {"name": "api", "paths": ["app/api/**"]}]}}]}
    api.extra["/api/chats/1/engineering"] = lambda m, p, b, q: {"turn_id": 7, "workflow": {
        "stage": "make_it_right", "red": {"verified": True, "checks": ["python:test:pytest@"]}, "green": ["python:test:pytest@"],
        "root_cause": "строгое сравнение"}, "decisions": [{"id": 1, "kind": "approach", "summary": "правлю условие, а не тест", "created_at": "", "turn_id": 7}]}
    api.extra["/api/projects/1/quality/decision"] = lambda m, p, b, q: {"ok": True}
    api.extra["/api/projects/1/quality/heatmap"] = lambda m, p, b, q: {"files": {"app.py": {"score": 0.6, "max_complexity": 12, "max_crap": None, "dry": 0, "survived": 1, "violations": 0}}}
    screens = Path(__file__).resolve().parents[1] / "_screens"
    with browser_page(api) as page:
        page.wait_for_timeout(1200)
        open_chat(page)
        page.wait_for_timeout(700)
        page.click("#inspector-quality .card-head")
        page.wait_for_timeout(1000)
        card = page.locator("#inspector-quality.open")
        check(card.count() == 1, "карточка «Качество» открыта")
        text = card.inner_text()
        check("Есть что исправить" in text and "надёжность тестов" in text, f"итог одной фразой: {text[:200]}")
        check(page.locator(".quality-gate").count() == 0, "подробности сначала свёрнуты")
        page.click(".quality-more > summary")
        page.wait_for_timeout(500)
        text = card.inner_text()
        check("Приводит в порядок" in text and "ошибка повторена тестом" in text and "строгое сравнение" in text, f"стадия и проверки: {text[:300]}")
        statuses = page.eval_on_selector_all(".quality-gate", "els => els.map(e => [e.querySelector('strong').textContent, e.dataset.status])")
        check(statuses == [["Сложный код без тестов", "unavailable"], ["Повторы кода", "skipped"], ["Надёжность тестов", "failed"]], f"порядок и статусы гейтов: {statuses}")
        check("не измерено" in text and "не понадобилось" in text and "есть замечания" in text, "разные статусы подписаны по-разному")
        check("тесты заметили 5 из 6 поломок" in text and "тесты не заметили" in text, f"число и находка мутаций: {text[:500]}")
        check("ПРЕДЛОЖЕНИЕ - не применено" in text and "правлю условие" in text, "предложение слоёв и журнал решений")
        page.screenshot(path=str(screens / "quality-card.png"))
        page.click(".quality-finding .quality-decide button:has-text('Принять')")
        page.wait_for_timeout(500)
        posts = [c[2] for c in api.calls if c[0] == "POST" and c[1] == "/api/projects/1/quality/decision"]
        check(posts == [{"gate": "mutation", "key": "calc.py|grade|1", "decision": "accepted"}], f"решение человека: {posts}")
        check("принято" in page.locator(".quality-finding").inner_text(), "решение видно в находке")
        page.click(".quality-actions .quality-heat")
        page.wait_for_timeout(500)
        check(any(c[1] == "/api/projects/1/quality/heatmap" for c in api.calls), "тепловая карта загружена")


def scenario_project_map():
    api = development_api()
    payload = map_payload()
    service = next(item for item in payload["files"] if item["p"] == "backend/koddi/projectmap/service.py")
    api.extra["/api/projects/1/map"] = lambda m, p, b, q: payload
    screens = Path(__file__).resolve().parents[1] / "_screens"
    with browser_page(api) as page:
        page.wait_for_timeout(1200)
        open_chat(page)
        page.wait_for_timeout(700)
        page.click("#inspector-map .card-head")
        page.wait_for_timeout(1500)
        check(page.locator("#inspector-map.open .map-canvas").count() == 1, "холст карты")
        check(page.locator(".map-top, .map-meta, .map-sheet").count() == 0, "над и под мозаикой нет панелей")
        drawn = page.evaluate("""(() => { const c = document.querySelector('.map-canvas'); const x = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
          let n = 0; for (let i = 3; i < x.length; i += 4) if (x[i]) n++; return {w: c.width, h: c.height, n}; })()""")
        check(drawn["w"] > 200 and drawn["h"] > 150 and drawn["n"] > drawn["w"] * drawn["h"] * 0.3, f"мозаика не нарисована: {drawn}")
        box = page.locator(".map-canvas").bounding_box()
        # плитку файла ищем перебором точек: раскладка зависит от размера панели
        found = None
        for row in range(1, 32):
            for col in range(1, 32):
                x, y = box["x"] + box["width"] * col / 32, box["y"] + box["height"] * row / 32
                page.mouse.move(x, y)
                tip = page.locator(".map-tip strong")
                if tip.count() and tip.inner_text() == "service.py":
                    # точка у края плитки при щелчке может попасть в соседнюю: берём ту, где вокруг тот же файл
                    inside = True
                    for dx, dy in ((-5, 0), (5, 0), (0, -5), (0, 5)):
                        page.mouse.move(x + dx, y + dy)
                        if not (tip.count() and tip.inner_text() == "service.py"):
                            inside = False
                            break
                    page.mouse.move(x, y)
                    if inside:
                        found = (x, y)
                        break
            if found:
                break
        check(found is not None, "подсказка над файлом service.py")
        text = page.locator(".map-tip").inner_text()
        check("backend/koddi/projectmap" in text and "строк" in text, f"подсказка файла: {text}")
        if service.get("i"):
            check("импортирует" in text, f"связи в подсказке: {text}")
        page.screenshot(path=str(screens / "project-map.png"))
        page.mouse.click(*found)
        page.wait_for_timeout(800)
        check(page.locator("#editor-view .editor-header span").inner_text() == service["p"], "щелчок по файлу открывает его в редакторе")
        page.click("#inspector-map .card-head")
        page.wait_for_timeout(800)
        page.mouse.move(box["x"] + 1, box["y"] + 1)
        page.mouse.move(found[0], found[1])
        # заголовок папки над файлом: идём вверх, пока подсказка не станет папкой
        folder = None
        for step in range(1, 400, 2):
            page.mouse.move(found[0], found[1] - step)
            tip = page.locator(".map-tip strong")
            if tip.count() and tip.inner_text().endswith("/"):
                folder = tip.inner_text()
                page.mouse.click(found[0], found[1] - step)
                break
        check(folder is not None, "плитка папки над файлом")
        page.wait_for_timeout(800)
        check(page.locator(".file-folder").count() == 1, "щелчок по папке открывает её в «Файлах»")
        check(folder.rstrip("/") in page.locator(".file-folder").inner_text(), f"папка в «Файлах»: {folder}")
        page.click(".file-folder button")
        page.wait_for_timeout(300)
        check(page.locator(".file-folder").count() == 0, "кнопка показывает все файлы")
        check(not page.errors, f"ошибки страницы: {page.errors}")
        check(not api.unexpected, f"лишние запросы: {api.unexpected}")


def scenario_settings_pages_library():
    api = development_api()
    api.extra["/api/tasks"] = lambda m, p, b, q: [{"id": 1, "title": "Исправить фризы", "mode": "development", "status": "completed", "chat_id": 1}]
    api.extra["/api/logs"] = lambda m, p, b, q: [{"level": "INFO", "event": "turn.completed", "created_at": "2026-10-17", "message": "ok", "data_json": "{}"}]
    api.extra["/api/skills"] = lambda m, p, b, q: [{"id": 1, "name": "Ревью", "description": "Проверка кода", "workflow": {"checklist": ["a"]}}]
    api.extra["/api/automations"] = lambda m, p, b, q: [{"id": 1, "name": "Диагностика", "status": "pending", "action": {"tool": "diagnostics.collect"}}]
    with browser_page(api) as page:
        page.wait_for_timeout(1200)
        page.click("#connection-badge .account-name")
        page.wait_for_timeout(700)
        check(page.locator("dialog.settings-window[open]").count() == 1, "окно настроек")
        check(page.locator(".pref-row").count() >= 6, "строки настроек")
        page.keyboard.press("Escape")
        page.wait_for_timeout(500)
        check(page.locator("dialog.settings-window").count() == 0, "окно настроек закрыто")
        for label, selector in [("Проекты", ".project-row"), ("Задачи", ".task-card"), ("Автоматизации", ".auto-card"), ("Проверка изменений", ".review-file")]:
            tile = page.locator(f'#left .side-tile[aria-label="{label}"]')
            if page.locator("#side-more").get_attribute("aria-expanded") != "true" and label in {"Автоматизации", "Проверка изменений"}:
                page.click("#side-more")
                page.wait_for_timeout(450)
            tile.click()
            page.wait_for_timeout(800)
            check(page.locator(selector).count() >= 1, f"страница «{label}»")
        check(page.locator("#title").inner_text() == "Изменения", "название страницы")
        # назад и вперёд
        page.click("#nav-back")
        page.wait_for_timeout(600)
        check(page.locator("#title").inner_text() == "Автоматизации", "назад")
        page.click("#nav-forward")
        page.wait_for_timeout(600)
        check(page.locator("#title").inner_text() == "Изменения", "вперёд")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def cloud_api():
    api = Api(scope="chat")
    text = "Атом — **компактная** машина.\n\n- плюс\n- минус"
    messages = [
        {"id": "msg_1", "role": "user", "content": "Расскажи про Атом", "created_at": "2026-10-17T10:00:00+00:00", "attachments": [], "artifacts": [], "activity": [], "citations": []},
        {"id": "msg_2", "role": "assistant", "content": text, "created_at": "2026-10-17T10:00:09+00:00", "status": "completed", "attachments": [],
         "artifacts": [{"file_id": "file_abc", "name": "report.md", "media_type": "text/markdown"}],
         "activity": [{"kind": "web_search", "text": "Ищу информацию"}, {"kind": "commentary", "text": "Нашёл три источника"}],
         "citations": [{"url": "https://example.com/atom", "title": "Обзор Атома", "snippet": "Подробный обзор", "spans": []}]},
    ]
    api.extra["/api/dokky/cloud/chats/chat_1/messages"] = lambda m, p, b, q: {"items": messages, "next_cursor": None}
    api.extra["/api/dokky/cloud/chats/chat_1"] = lambda m, p, b, q: {"id": "chat_1", "title": "Машины Атом", "mode": "chat", "model": "dokky-default", "version": 1}
    return api


def scenario_cloud():
    api = cloud_api()
    with browser_page(api) as page:
        page.wait_for_timeout(1300)
        check(page.locator("#main[data-home] .home-word").inner_text() == "Докки", "новый экран без сайта")
        check(page.locator("#segmented-mode").is_visible(), "переключатель чат/поиск")
        page.click("text=Машины Атом")
        page.wait_for_timeout(1200)
        check(page.locator("article.message").count() == 2, "два сообщения")
        check(page.locator(".work-progress-toggle").count() == 1, "ход работы")
        page.click(".work-progress-toggle")
        page.wait_for_timeout(500)
        check(page.locator(".work-progress-entry").count() == 2, "этапы работы")
        check(page.locator(".cloud-sources .ai-source-card").count() == 1, "источники ответа")
        check(page.locator(".message-file-tile").count() == 1, "файл ответа")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_cached_history():
    """When fresh history replaces IndexedDB, follow only if the reader was at the end."""
    api = cloud_api()
    path = "/api/dokky/cloud/chats/chat_1/messages"
    seed = api.extra[path](None, None, None, None)["items"]
    items = [
        {**seed[i % 2], "id": f"msg_{i + 1}", "content": f"Строка {i + 1}. " * 24,
         "artifacts": [], "activity": [], "citations": []}
        for i in range(72)
    ]
    api.extra[path] = lambda *_: {"items": items[:24], "next_cursor": None}
    with browser_page(api) as page:
        def enter(count):
            page.wait_for_selector("#main[data-home] .home-word")
            page.wait_for_timeout(600)
            page.locator('.chat-item[title="Машины Атом"]').click()
            page.wait_for_function("n => document.querySelectorAll('article.message').length === n", arg=count, timeout=6000)
            page.wait_for_timeout(450)

        enter(24)
        for count, read in ((24, False), (48, True)):
            pending = []
            pattern = f"**{path}*"
            page.route(pattern, lambda route: pending.append(route))
            page.reload()
            enter(count)
            check(len(pending) == 1, "ожидался один запрос за новой историей")
            if read:
                page.locator("#feed").evaluate("""feed => {
                    feed.dispatchEvent(new WheelEvent('wheel', {deltaY:-150}));
                    feed.scrollTop = 320;
                }""")
                page.wait_for_timeout(80)
            pending[0].fulfill(json={"items": items[:count + 24], "next_cursor": None})
            page.unroute(pattern)
            page.wait_for_function("n => document.querySelectorAll('article.message').length === n", arg=count + 24)
            page.wait_for_timeout(450)
            top, gap = page.locator("#feed").evaluate("f => [f.scrollTop, f.scrollHeight-f.clientHeight-f.scrollTop]")
            if read:
                check(abs(top - 320) < 2, f"обновление чата сдвинуло читаемый текст на {top - 320}px")
            else:
                check(abs(gap) < 2, f"после обновления чата до последнего сообщения ещё {gap}px")


def scenario_history_anchor():
    api = cloud_api()

    def messages(_method, _path, _body, query):
        older = "cursor" in query
        items = []
        for i in range(5) if older else range(5, 25):
            for role, lines in (("user", 22 if older else 1), ("assistant", 7)):
                items.append({
                    "id": f"msg_{i}_{role}", "role": role, "content": "\n".join(f"Строка {j}" for j in range(lines)),
                    "created_at": "2026-10-17T10:00:00+00:00", "status": "completed",
                    "attachments": [], "artifacts": [], "activity": [], "citations": [],
                })
        return {"items": items, "next_cursor": None if older else "older"}

    api.extra["/api/dokky/cloud/chats/chat_1/messages"] = messages
    with browser_page(api) as page:
        page.wait_for_selector("#main[data-home] .home-word")
        page.wait_for_timeout(1300)
        page.click('.chat-item[title="Машины Атом"]')
        page.wait_for_selector('[data-message-id="msg_5_user"]', state="attached")
        page.wait_for_timeout(900)
        before = page.evaluate("""() => {
            const feed = document.querySelector('#feed');
            feed.dispatchEvent(new WheelEvent('wheel', { deltaY: -120 }));
            feed.scrollTop = 320;
            return document.querySelector('[data-message-id="msg_7_user"]').getBoundingClientRect().top;
        }""")
        page.wait_for_selector(".user-copy.folded", state="attached", timeout=5000)
        page.wait_for_timeout(500)
        after = page.locator('[data-message-id="msg_7_user"]').evaluate("node => node.getBoundingClientRect().top")
        check(abs(after - before) <= 2, f"после подгрузки чтение сдвинулось с {before} на {after}")
        check(page.locator(".user-copy.folded").count() == 5, "свёрнуты все длинные вопросы")
        button = page.locator(".user-more").last
        button.click()
        check(button.get_attribute("aria-expanded") == "true", "длинный вопрос раскрылся")
        button.click()
        check(button.get_attribute("aria-expanded") == "false", "длинный вопрос свернулся")
        field = page.locator("#prompt")
        single = field.evaluate("node => node.clientHeight")
        field.fill("Строка\n" * 20)
        page.wait_for_selector('[data-field="live"][data-multiline="true"]')
        check(field.evaluate("node => node.clientHeight") == 180, "ограничение высоты поля")
        field.fill("снова одна строка")
        page.wait_for_selector('[data-field="live"][data-multiline="false"]')
        check(field.evaluate("node => node.clientHeight") == single, "высота после удаления текста")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_cloud_send():
    api = cloud_api()
    state = {"sent": False}
    answer = {"id": "msg_9", "role": "assistant", "content": "Готово: **ответ**", "created_at": "2026-10-17T12:00:09+00:00", "status": "completed", "attachments": [], "artifacts": [], "activity": [{"kind": "commentary", "text": "Думал"}], "citations": []}
    user = {"id": "msg_8", "role": "user", "content": "Новый вопрос", "created_at": "2026-10-17T12:00:00+00:00", "attachments": [], "artifacts": [], "activity": [], "citations": []}

    def chats(m, p, b, q):
        if m == "POST":
            return {"id": "chat_9", "title": "Новый вопрос", "mode": "chat", "model": "dokky-default", "version": 1}
        return {"items": api.cloud_chats, "next_cursor": None}

    api.extra["/api/dokky/cloud/chats"] = chats
    api.extra["/api/dokky/cloud/chats/chat_9/messages"] = lambda m, p, b, q: ({"run_id": "run_1", "message_id": "msg_8"} if m == "POST" else {"items": [user, answer] if state["sent"] else [], "next_cursor": None})
    api.extra["/api/dokky/cloud/chats/chat_9"] = lambda m, p, b, q: {"id": "chat_9", "title": "Новый вопрос", "mode": "chat", "model": "dokky-default", "version": 1, "active_run": None if state["sent"] else {"id": "run_1"}}

    def events(route):
        state["sent"] = True
        body = sse([
            ("activity.updated", {"run_id": "run_1", "activity": {"kind": "commentary", "text": "Думаю над ответом"}}),
            ("message.delta", {"run_id": "run_1", "message_id": "pending_run_1", "content": "Готово: **ответ**", "offset": 0}),
            ("turn.completed", {"run_id": "run_1", "message_id": "msg_9"}),
        ])
        route.fulfill(status=200, content_type="text/event-stream", body=body)

    with browser_page(api) as page:
        page.wait_for_timeout(1300)
        page.route("**/api/dokky/cloud/runs/run_1/events*", events)
        page.fill("#prompt", "Новый вопрос")
        page.click("#send")
        page.wait_for_timeout(3000)
        check(page.locator("#title").inner_text() == "Новый вопрос", "название нового чата")
        check(page.locator("article.message.user").count() == 1, "одно сообщение пользователя")
        check(page.locator("article.message.assistant").count() == 1, "один ответ")
        check("ответ" in page.locator("article.message.assistant").inner_text(), "текст ответа")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_search():
    api = cloud_api()
    answer = {"id": "msg_s2", "role": "assistant", "content": "Ответ поиска", "created_at": "2026-10-17T12:00:09+00:00", "status": "completed", "attachments": [], "artifacts": [], "activity": [], "citations": [{"url": "https://example.com/a", "title": "Страница", "snippet": "Описание", "spans": []}]}

    def chats(m, p, b, q):
        if m == "POST":
            return {"id": "chat_s", "title": "поиск", "mode": "search", "model": "dokky-default", "version": 1}
        return {"items": api.cloud_chats, "next_cursor": None}

    api.extra["/api/dokky/cloud/chats"] = chats
    api.extra["/api/dokky/cloud/chats/chat_s/messages"] = lambda m, p, b, q: ({"run_id": "run_s", "message_id": "m"} if m == "POST" else {"items": [answer], "next_cursor": None})

    def events(route):
        body = sse([
            ("search.started", {}),
            ("search.source", {"source": {"url": "https://example.com/a", "title": "Страница", "snippet": "Описание"}}),
            ("message.delta", {"content": "Ответ поиска", "offset": 0}),
            ("turn.completed", {}),
        ])
        route.fulfill(status=200, content_type="text/event-stream", body=body)

    with browser_page(api) as page:
        page.wait_for_timeout(1300)
        page.route("**/api/dokky/cloud/runs/run_s/events*", events)
        page.click("#product-search")
        page.wait_for_timeout(600)
        check(page.locator("#ai-search-surface").is_visible(), "поверхность поиска")
        page.fill("#ai-search-query", "что такое атом")
        page.keyboard.press("Enter")
        page.wait_for_timeout(2500)
        check(page.locator(".ai-search-result").count() == 1, "результат поиска")
        check("Ответ поиска" in page.locator(".ai-search-answer").inner_text(), "ответ поиска")
        check(page.locator(".ai-search-followup").is_visible(), "кнопка продолжения")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_attachments_and_mode():
    api = development_api()
    api.extra["/api/attachments"] = lambda m, p, b, q: {"id": 77, "original_name": "note.txt", "media_type": "text/plain"}
    patched = []
    api.extra["/api/chats/1/coding-session"] = lambda m, p, b, q: (patched.append(b) or {"id": "s", "reasoning_mode": "light", "pending_reasoning_mode": b.get("reasoning_mode") if b else None, "version": 2, "history": [1], "last_usage": None}) if m == "PATCH" else {"id": "s", "reasoning_mode": "light", "version": 1, "history": [1], "last_usage": None}
    with browser_page(api) as page:
        page.wait_for_timeout(1200)
        open_chat(page)
        page.set_input_files("#files", {"name": "note.txt", "mimeType": "text/plain", "buffer": b"hello"})
        page.wait_for_timeout(800)
        check(page.locator(".attachment-card").count() == 1, "плитка вложения")
        check(page.locator("#attachments.has-files").count() == 1, "полоса вложений раскрыта")
        page.click(".attachment-card button")
        page.wait_for_timeout(500)
        check(page.locator(".attachment-card").count() == 0, "вложение убрано")
        # смена режима только запоминается и подтверждается диалогом
        page.click("button[aria-label='Режим разработки']")
        page.click("[role=option]:has-text('Pro')")
        page.wait_for_timeout(400)
        check(page.locator("dialog.dialog[open]").count() == 1, "подтверждение смены режима")
        page.click("dialog.dialog button:has-text('Сменить режим')")
        page.wait_for_timeout(600)
        check(patched and patched[0].get("reasoning_mode") == "pro", "режим отправлен на сервер")
        check(not any(call[0] == "POST" and "compact" in call[1] for call in api.calls), "сжатия контекста нет")
        check(not page.errors, f"ошибки страницы: {page.errors}")


STREAM_SCRIPT = """
(() => {
  const original = window.fetch;
  const text = Array.from({length: 40}, (_, i) => `Абзац номер ${i + 1}: **важная** мысль про таймер и кадры, которая занимает не одну строку и заставляет ленту прокручиваться.`).join('\\n\\n');
  window.__text = text;
  window.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.includes('/api/chats/50/messages') && (!init || !init.method || init.method === 'GET')) return original(url + (url.includes('?') ? '&' : '?') + 'done=' + (window.__streamDone ? 1 : 0), init);
    if (!url.includes('/api/chats/50/messages') || (init && init.method) !== 'POST') return original(input, init);
    const encoder = new TextEncoder();
    const send = (controller, kind, data, id) => controller.enqueue(encoder.encode(`id: ${id}\\nevent: ${kind}\\ndata: ${JSON.stringify(data)}\\n\\n`));
    const stream = new ReadableStream({
      async start(controller) {
        send(controller, 'turn.started', {turn_id: 9}, 1);
        let offset = 0, id = 2;
        while (offset < text.length) {
          const chunk = text.slice(offset, offset + 60);
          send(controller, 'message.delta', {message_id: 22, content: chunk, offset}, id++);
          offset += chunk.length;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        window.__streamDone = true;
        document.documentElement.dataset.testStreamDone = 'true';
        send(controller, 'turn.completed', {turn_id: 9}, id);
        controller.close();
      },
    });
    return Promise.resolve(new Response(stream, {status: 200, headers: {'content-type': 'text/event-stream'}}));
  };
})();
"""


def scenario_computer_thumbnail():
    for width, height in ((960, 540), (480, 900)):
        api = development_api()
        messages = api.extra["/api/chats/1/messages"](None, None, None, None)[:2]
        events = []
        for idx, (command, args, data) in enumerate((
            ("native-view", {"window_id": "window"}, {"window_id": "frame", "image_url": "/api/attachments/9/content"}),
            ("native-click", {"window_id": "frame", "x": 750, "y": 400}, {}),
        )):
            payload = {"name": "computer.use", "id": str(idx), "arguments": {"app": "Notes", "command": command, **args}}
            events.append({"event": "tool.call", "sequence": 3+idx*2, "data": payload})
            events.append({"event": "tool.result", "sequence": 4+idx*2,
                           "data": {**payload, "result": {"ok": True, "data": data}}})
        messages[1]["metadata"].update(status="running", turn={"status": "running", "id": 7, "timeline": events}, events=events)
        api.extra["/api/chats/1/messages"] = lambda m, p, b, q, rows=messages: rows
        picture = f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}"><rect width="100%" height="100%" fill="#dde3ee"/><circle cx="75%" cy="40%" r="12" fill="#334455"/></svg>'
        with browser_page(api) as page:
            page.route("**/api/attachments/9/content", lambda route: route.fulfill(content_type="image/svg+xml", body=picture))
            open_chat(page)
            marker = page.locator(".computer-point:not(.pending)")
            marker.wait_for(timeout=4000)
            for expanded in (False, True):
                if expanded:
                    page.locator(".computer-thumbnail").click()
                    page.set_viewport_size({"width": 740, "height": 640})
                image = page.locator(".computer-live-shot").bounding_box()
                tip = marker.bounding_box()
                check(abs(image["width"] / image["height"] - width / height) < .02, "Пропорции кадра")
                for axis, size, ratio in (("x", "width", .75), ("y", "height", .4)):
                    check(abs(tip[axis] - image[axis] - image[size]*ratio) < 1, "Указатель сдвинут")
                check(not page.errors, str(page.errors))


def scenario_live_stream():
    api = development_api()
    state = {"done": False}
    user = {"id": 21, "role": "user", "content": "Расскажи", "metadata": {"turn_id": 9}, "created_at": "2026-10-17T11:00:00+00:00"}
    api.extra["/api/chats"] = lambda m, p, b, q: ({"id": 50, "title": "Расскажи", "mode": "chat", "model": "dokky-code", "project_id": None, "updated_at": "2026-10-17T11:00:00+00:00"} if m == "POST" else api.local_chats)
    api.extra["/api/chats/50/messages"] = lambda m, p, b, q: [user, {"id": 22, "role": "assistant", "content": "x", "metadata": {"channel": "final", "status": "completed", "turn_id": 9, "sequence": 5, "turn": {**TURN, "id": 9}}, "created_at": "2026-10-17T11:00:19+00:00"}] if q.get("done") == ["1"] else [user]
    api.extra["/api/chats/50/turn"] = lambda m, p, b, q: {"active": not state["done"]}
    api.extra["/api/chats/50/plan"] = lambda m, p, b, q: {"steps": [], "document": "", "turn_id": None}
    api.extra["/api/chats/50/changes"] = lambda m, p, b, q: []
    with browser_page(api, init_script=STREAM_SCRIPT) as page:
        page.wait_for_timeout(1200)
        page.fill("#prompt", "Расскажи")
        page.click("#send")
        page.wait_for_timeout(300)
        page.wait_for_timeout(900)
        check(page.locator("article.message.assistant.streaming").count() == 1, "идёт потоковый ответ")
        page.evaluate("document.querySelector('article.message.assistant .message-body').__mark = 'same'")
        check(page.locator("#send").get_attribute("data-icon") in {"send", "stop"}, "кнопка отправки")
        page.wait_for_timeout(600)
        # как на сайте: когда пошёл текст ответа, его начало встаёт у верхнего края и лента не уезжает вниз за ним
        start = page.evaluate("(() => { const f = document.querySelector('#feed'); return document.querySelector('article.message.assistant').getBoundingClientRect().top - f.getBoundingClientRect().top; })()")
        check(0 <= start < 120, f"начало ответа не у верхнего края ленты: {start}px")
        check(page.locator(".stream-word").count() > 5, "слова появляются по одному")
        # читатель поднялся вверх: лента больше не тянет вниз, появляется кнопка
        page.mouse.move(700, 400)
        page.mouse.wheel(0, -700)
        page.wait_for_timeout(300)
        top = page.evaluate("document.querySelector('#feed').scrollTop")
        page.wait_for_timeout(500)
        check(abs(page.evaluate("document.querySelector('#feed').scrollTop") - top) < 40, "лента не уезжает от читателя")
        # как на сайте: кнопка показывается, когда до конца больше трёх экранов
        far = page.evaluate("(() => { const f = document.querySelector('#feed'); return f.scrollHeight - f.scrollTop - f.clientHeight >= f.clientHeight * 3; })()")
        check((page.locator("#jump-bottom[data-shown]").count() == 1) == far, "кнопка «К последнему сообщению» показывается не по правилу сайта")
        page.locator('html[data-test-stream-done="true"]').wait_for(state="attached", timeout=20000)
        page.wait_for_timeout(4500)
        check(page.locator("article.message.assistant").count() == 1, "ровно один ответ")
        check(page.evaluate("document.querySelector('article.message.assistant .message-body').__mark") == "same", "узел ответа не пересоздавался")
        check(page.locator("article.message.assistant .message-actions").count() == 1, "кнопки готового ответа")
        check(page.locator("article.message.assistant.streaming").count() == 0, "поток завершён")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_shell_stability():
    """Панели не сжимают и не растягивают содержимое, список чатов не дрожит, кольцо фокуса не остаётся после мыши."""
    api = development_api()
    with browser_page(api) as page:
        page.wait_for_timeout(1200)
        open_chat(page)
        row = ".chat-row[data-selected]"
        idle = page.evaluate("(s) => { const r = document.querySelector(s); return [r.querySelector('.chat-item').getBoundingClientRect().width, getComputedStyle(r.querySelector('.chat-time')).opacity]; }", row)
        page.hover(".chat-row:not([data-selected])")
        page.wait_for_timeout(300)
        hovered = page.evaluate("(s) => { const r = document.querySelector(s); return [r.querySelector('.chat-item').getBoundingClientRect().width, getComputedStyle(r.querySelector('.chat-time')).opacity]; }", row)
        check(idle[0] == hovered[0], f"заголовок чата меняет ширину при наведении: {idle} -> {hovered}")
        widths = []
        page.click("#toggle-left")
        for _ in range(6):
            widths.append(page.evaluate("document.querySelector('.sidebar-panel').getBoundingClientRect().width"))
            page.wait_for_timeout(70)
        check(len({round(value) for value in widths}) == 1, f"содержимое сайдбара сжимается при закрытии: {widths}")
        check(page.evaluate("getComputedStyle(document.activeElement).outlineStyle") in {"none", ""} or page.evaluate("document.documentElement.dataset.input") == "keyboard", "кольцо фокуса после клика мышью")
        page.wait_for_timeout(500)
        page.click("#toggle-left")
        page.wait_for_timeout(500)
        right = []
        page.click("#toggle-right")
        for _ in range(6):
            right.append(page.evaluate("document.querySelector('.inspector-panel').getBoundingClientRect().width"))
            page.wait_for_timeout(70)
        check(len({round(value) for value in right}) == 1, f"содержимое правой панели сжимается: {right}")
        check(page.evaluate("document.querySelector('.side-tile[aria-current]')?.getAttribute('aria-label') ?? ''") != "Новый чат", "«Новый чат» не залипает")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_audit_items():
    """Пункты аудита: выделение текста, размер текста, заголовок на линии кнопок, запоминание проектов и порядка, плавность «Code»."""
    api = development_api()
    with browser_page(api) as page:
        page.wait_for_timeout(1200)

        def select(sel):
            return page.evaluate("(s) => getComputedStyle(document.querySelector(s)).userSelect", sel)

        check(select(".side-tile") == "none" and select("#left .brand-word") == "none", "интерфейс выделяется")
        check(select("#prompt") == "text", "поле ввода должно выделяться")
        # бренд и заголовок
        brand = page.evaluate("[parseFloat(getComputedStyle(document.querySelector('.brand')).fontSize), getComputedStyle(document.querySelector('.brand')).fontFamily]")
        check(brand[0] == 17 and "Unbounded" in brand[1], f"бренд: 17 px и шрифт Unbounded: {brand}")
        check(page.evaluate("document.querySelector('#mode-code').getAttribute('aria-checked')") == "true", "«Код» должен быть выбран в разработке")
        # проекты и порядок запоминаются между запусками
        open_project(page)
        page.wait_for_timeout(500)
        page.click("text=Фризы при возврате из фона")
        page.wait_for_timeout(900)
        page.reload()
        page.wait_for_timeout(1500)
        check(page.locator(".project-group[data-open] .chat-row").count() >= 1, "раскрытый проект не запомнился")
        # размер текста действует на всё и считается от базового
        api.settings["text_size"] = 20
        page.reload()
        page.wait_for_timeout(1500)
        sizes = page.evaluate("[parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--base')), parseFloat(getComputedStyle(document.querySelector('.chat-item')).fontSize), parseFloat(getComputedStyle(document.querySelector('.section-title')).fontSize)]")
        check(sizes[0] == 20 and sizes[1] == 21 and sizes[2] == 17, f"размер текста не применился ко всему: {sizes}")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_sidebar_search_reorder():
    """Поиск по чатам выезжает из строки, чаты перетаскиваются, порядок помнится, «Ещё» ничего не открывает."""
    api = development_api()
    with browser_page(api) as page:
        page.wait_for_timeout(1200)
        open_project(page)
        page.wait_for_timeout(500)
        page.click("#chat-search")
        page.fill("#chat-search-input", "приложения")
        page.wait_for_timeout(400)
        check(page.locator(".chat-row").count() == 1 and page.locator("#chat-search-row[data-open]").count() == 1, "поиск по чатам не фильтрует список на месте")
        page.keyboard.press("Escape")
        page.wait_for_timeout(500)
        check(page.locator(".chat-row").count() >= 3 and page.locator("#chat-search-row[data-open]").count() == 0, "поиск не закрылся по Escape")
        # папки раскрыты сразу, порядок проверяем внутри первой
        group = ".project-group[data-open] >> nth=0 >>"
        before = page.locator(f"{group} .chat-row .chat-item").all_inner_texts()
        page.drag_and_drop(f"{group} .chat-row >> nth=1", f"{group} .chat-row >> nth=0", target_position={"x": 40, "y": 3})
        page.wait_for_timeout(500)
        after = page.locator(f"{group} .chat-row .chat-item").all_inner_texts()
        check(after == before[::-1], f"порядок не изменился: {before} -> {after}")
        page.reload()
        page.wait_for_timeout(1500)
        check(page.locator(f"{group} .chat-row .chat-item").all_inner_texts() == after, "порядок чатов не запомнился")
        # «Ещё» только раскрывает список и не открывает страниц
        page.click("#side-more")
        page.wait_for_timeout(400)
        check(page.locator("#title").inner_text() == "" and page.locator(".side-tile[aria-current]").count() == 0, "«Ещё» что-то открыло или подсветило")
        check(not page.errors, f"ошибки страницы: {page.errors}")

def scenario_pin_and_expand():
    """Закрепление чата Докки и развёрнутое поле ввода (как на сайте)."""
    api = cloud_api()
    patched = []

    def chats(m, p, b, q):
        items = [{**chat, "pinned": chat["id"] in patched} for chat in api.cloud_chats]
        return {"items": items, "next_cursor": None}

    def chat_two(m, p, b, q):
        if m == "PATCH":
            if b.get("pinned"):
                patched.append("chat_2")
            else:
                patched.clear()
            return {"id": "chat_2", "title": "Рецепт борща", "mode": "chat", "version": 2, "pinned": bool(b.get("pinned"))}
        return {"id": "chat_2", "title": "Рецепт борща", "mode": "chat", "version": 1, "pinned": "chat_2" in patched}

    api.extra["/api/dokky/cloud/chats"] = chats
    api.extra["/api/dokky/cloud/chats/chat_2"] = chat_two
    with browser_page(api) as page:
        page.wait_for_timeout(1300)
        rows = page.locator(".chat-row .chat-item")
        check(rows.all_inner_texts() == ["Машины Атом", "Рецепт борща"], "исходный порядок")
        page.hover(".chat-row >> nth=1")
        page.click(".chat-row >> nth=1 >> .chat-more")
        page.click("[role=menuitem]:has-text('Закрепить')")
        page.wait_for_timeout(900)
        check(rows.all_inner_texts()[0] == "Рецепт борща" and page.locator(".chat-pin").count() == 1, "закреплённый чат не поднялся наверх")
        # развёрнутое поле ввода
        page.fill("#prompt", "\n".join(f"строка {i}" for i in range(9)))
        page.wait_for_timeout(300)
        check(page.locator("#expand-composer").count() == 1, "кнопка «Развернуть поле ввода»")
        page.click("#expand-composer")
        page.wait_for_timeout(500)
        check(page.locator(".expanded-editor.open").count() == 1, "развёрнутое поле не открылось")
        page.fill(".expanded-editor textarea", "новый длинный текст")
        page.keyboard.press("Escape")
        page.wait_for_timeout(500)
        check(page.locator(".expanded-editor.open").count() == 0 and page.input_value("#prompt") == "новый длинный текст", "текст не вернулся в поле ввода")
        check(not page.errors, f"ошибки страницы: {page.errors}")

def scenario_shell_rules():
    """Правая панель только в разработке и только с контекстом, переключатель чата и поиска только в новом чате, затухание у краёв, шапка на одной линии."""
    api = development_api()
    with browser_page(api) as page:
        page.wait_for_timeout(1200)
        check(page.locator("#toggle-right").is_hidden(), "кнопка правой панели видна без чата и проекта")
        check(page.evaluate("document.getElementById('shell').classList.contains('right-collapsed')"), "правая панель открыта без контекста")
        open_chat(page)
        check(page.locator("#toggle-right").is_visible(), "в чате разработки нет кнопки правой панели")
        check(not page.evaluate("document.getElementById('shell').classList.contains('right-collapsed')"), "правая панель не открылась по умолчанию в чате")
        # колонки сетки меняются сразу, а плавность идёт через transform: пересчёта чата на каждом кадре нет
        page.click("#toggle-left")
        columns = page.evaluate("getComputedStyle(document.getElementById('shell')).gridTemplateColumns.split(' ')[0]")
        check(columns == "0px", f"левая колонка закрывается не сразу: {columns}")
        page.wait_for_timeout(600)
        page.click("#toggle-left")
        page.wait_for_timeout(600)
        # шапка: название и кнопки на одной линии, у верха ленты затухания нет
        # открытое меню - остров со своей строкой, а при закрытом его кнопка стоит в одной строке с названием
        middle = "q => { const b = document.querySelector(q).getBoundingClientRect(); return b.top + b.height / 2; }"
        line = [page.evaluate(middle, q) for q in ("#toggle-left", ".mode-switch")]
        check(abs(line[0] - line[1]) <= 1, f"кнопки в шапке меню не на одной линии: {line}")
        page.click("#toggle-left")
        page.wait_for_timeout(600)
        line = [page.evaluate(middle, q) for q in ("#title", "#toggle-left")]
        check(abs(line[0] - line[1]) <= 2, f"шапка не на одной линии: {line}")
        page.click("#toggle-left")
        page.wait_for_timeout(600)
        fade = page.evaluate("(() => { const f = document.querySelector('.chat-edge-fade-bottom'); const c = document.getElementById('composer'); return [getComputedStyle(f).opacity, f.getBoundingClientRect().height, c.getBoundingClientRect().height]; })()")
        # у конца ленты затухания нет и текст ему не мешает, с прокруткой оно вырастает на всю высоту поля
        check(fade[0] == "0", f"затухание закрывает текст у конца ленты: {fade}")
        # лента стала длиннее экрана: ниже есть текст, и затухание выросло
        page.evaluate("(() => { const s = document.createElement('div'); s.id = 'fade-spacer'; s.style.height = '1500px'; document.getElementById('feed').prepend(s); })()")
        page.wait_for_function("""() => {
            const fade = document.querySelector('.chat-edge-fade-bottom');
            const composer = document.getElementById('composer');
            return getComputedStyle(fade).opacity === '1' &&
                fade.getBoundingClientRect().height >= composer.getBoundingClientRect().height - 1;
        }""", timeout=5000)
        page.evaluate("document.getElementById('fade-spacer').remove()")
        page.wait_for_timeout(150)
        check(page.evaluate("getComputedStyle(document.querySelector('.chat-edge-fade-top')).opacity") == "0" or page.evaluate("!document.getElementById('main').hasAttribute('data-at-top')"), "затухание сверху не выключается у начала ленты")
    cloud = cloud_api()
    with browser_page(cloud) as page:
        page.wait_for_timeout(1200)
        check(page.locator("#toggle-right").is_hidden(), "правая панель в обычном чате")
        check(page.evaluate("document.getElementById('product-chat') && !document.querySelector('.ai-product-switch').hasAttribute('data-away')"), "в новом чате нет переключателя чата и поиска")
        page.click("text=Машины Атом")
        page.wait_for_timeout(900)
        check(page.evaluate("document.querySelector('.ai-product-switch').hasAttribute('data-away')"), "в начатом чате остался переключатель чата и поиска")


def scenario_motion_rules():
    """Плавность: закрытие панелей, раскрытие журнала, короткая строка состояния, чат открывается на конце, время в UTC."""
    api = development_api()
    ev = [{"event": "tool.call", "data": {"id": "a1", "name": "search.text", "arguments": {"query": "QTimer|singleShot|setInterval|timeout.connect|threading.Thread|QThread"}}, "sequence": 3, "created_at": "2026-10-17T10:00:10+00:00"}]
    running = [
        {"id": 1, "role": "user", "content": "Найди баги", "metadata": {"turn_id": 7}, "created_at": "2026-10-17T10:00:00+00:00"},
        {"id": 4, "role": "assistant", "content": "", "metadata": {"kind": "activity", "channel": "commentary", "status": "running", "sequence": 3, "turn_id": 7, "events": ev}, "created_at": "2026-10-17T10:00:08+00:00"},
    ]
    api.local_chats[0]["updated_at"] = "2026-10-17 10:00:00"
    api.extra["/api/chats/2/messages"] = lambda m, p, b, q: running
    api.extra["/api/chats/2/turn"] = lambda m, p, b, q: {"active": True}
    with browser_page(api) as page:
        page.wait_for_timeout(1200)
        open_chat(page)
        sample = """async (sel) => { const out = []; let stop = false; const loop = () => { out.push(document.querySelector(sel).getBoundingClientRect().left); if (!stop) requestAnimationFrame(loop); }; requestAnimationFrame(loop); document.querySelector('#toggle-right').click(); await new Promise(r => setTimeout(r, 600)); stop = true; return out; }"""
        lefts = page.evaluate(sample, ".inspector-panel")
        # считаем промежуточные положения, а не шаг между кадрами: на медленной машине браузер пропускает кадры
        low, high = min(lefts), max(lefts)
        between = {round(x) for x in lefts if low + 10 < x < high - 10}
        check(high - low > 200 and len(between) >= 2, f"правая панель закрывается рывком: {lefts[:12]}")
        page.click("#toggle-right")
        page.wait_for_timeout(600)
        check(page.evaluate("(() => { const f = document.querySelector('#feed'); return f.scrollHeight - f.scrollTop - f.clientHeight <= 2; })()"), "чат открылся не на конце переписки")
        # журнал: высота растёт плавно, без паузы и скачка
        # кадры снимает сама страница: запросы снаружи на занятой машине опаздывают к концу анимации
        heights = page.evaluate("""async () => { const out = []; let stop = false; const box = document.querySelector('.journal-completed'); const loop = () => { out.push(box.getBoundingClientRect().height); if (!stop) requestAnimationFrame(loop); }; requestAnimationFrame(loop); [...document.querySelectorAll('summary, button, [role=button]')].find(node => node.textContent.includes('Работал')).click(); await new Promise(r => setTimeout(r, 700)); stop = true; return out; }""")
        check(len({round(h) for h in heights}) > 3 and heights[-1] > heights[0], f"журнал раскрывается не плавно: {heights}")
        page.wait_for_timeout(500)
        # время чата читается как UTC
        page.click("text=Фризы приложения")
        page.wait_for_timeout(900)
    api2 = development_api()
    api2.extra["/api/chats/1/messages"] = lambda m, p, b, q: running
    api2.extra["/api/chats/1/turn"] = lambda m, p, b, q: {"active": True}
    with browser_page(api2) as page:
        page.wait_for_timeout(1200)
        open_chat(page)
        label = page.evaluate("document.querySelector('.journal-segment > summary .journal-summary-copy')?.textContent ?? ''")
        check(label == "Ищу в файлах проекта", f"строка состояния длинная: {label!r}")
        box = page.evaluate("(() => { const s = document.querySelector('.journal-segment > summary'); const c = s.querySelector('.journal-summary-copy'); return [c.scrollWidth <= c.clientWidth + 1, getComputedStyle(c).whiteSpace]; })()")
        check(box == [True, "nowrap"], f"строка состояния переносится: {box}")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_long_chat_list():
    """Длинный список чатов прокручивается внутри меню: поле ввода и аккаунт остаются в окне."""
    api = cloud_api()
    api.cloud_chats = [{"id": f"chat_{i}", "title": f"Чат номер {i} с достаточно длинным названием", "mode": "chat", "model": "dokky-default", "version": 1, "updated_at": f"2026-10-{16 - i // 6:02d}T09:00:00+00:00"} for i in range(1, 41)]
    with browser_page(api, viewport=(1200, 800)) as page:
        page.wait_for_timeout(1500)
        box = page.evaluate("(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); return [Math.round(r('#shell').bottom), Math.round(r('#composer').bottom), Math.round(r('.side-bottom').bottom), Math.round(r('.sidebar-scroll').bottom)]; })()")
        check(box[0] == 800 and box[1] <= 800 and box[2] <= 800 and box[3] <= 800, f"список чатов раздвинул страницу: {box}")
        page.evaluate("document.querySelector('.sidebar-scroll').scrollTop = 400")
        page.wait_for_timeout(400)
        check(page.evaluate("document.querySelector('.side-top').classList.contains('is-scrolled')"), "затемнение под шапкой не появилось при прокрутке")
        check(page.locator("#new-chat").is_visible() and page.locator("#connection-badge").is_visible(), "нижний блок меню не виден")
        # «Код» переключает режим сразу, без анимации меню
        page.click("#mode-code")
        page.wait_for_timeout(200)
        check(page.evaluate("document.querySelector('#mode-code').getAttribute('aria-checked')") == "true", "«Код» не включил разработку")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_tiles_library_media_auth():
    """Плитки режима и «Ещё», библиотека-страница, медиа и блоки формата app/1, вход без «Вход» с регистрацией, полоса списка чатов."""
    cloud = cloud_api()
    media = [{"id": "photo_1", "kind": "image", "file_id": "file_abc", "url": "/api/v1/files/file_abc/content", "alt": "Салон", "media_type": "image/png"},
             {"id": "prod_1", "kind": "image", "file_id": "file_prod", "url": "/api/v1/files/file_prod/content", "alt": "Товар"}]
    blocks = [{"type": "product_carousel", "title": "Выбор", "items": [{"title": "Товар один", "price": "100 ₽", "url": "https://example.org/p", "image_media_id": "prod_1"}]}]
    reply = {"id": "msg_9", "role": "assistant", "content": "Вот фото:\n\n![Салон](dokky:media/photo_1)", "content_format": "dokky-md/1", "media": media, "blocks": blocks,
             "created_at": "2026-10-17T10:00:09+00:00", "status": "completed", "attachments": [], "artifacts": [], "activity": [], "citations": []}
    ask = {"id": "msg_8", "role": "user", "content": "найди фотки", "created_at": "2026-10-17T10:00:00+00:00", "attachments": [], "artifacts": [], "activity": [], "citations": []}
    cloud.extra["/api/dokky/cloud/chats/chat_1/messages"] = lambda m, p, b, q: {"items": [ask, reply], "next_cursor": None}
    cloud.extra["/api/dokky/cloud/library"] = lambda m, p, b, q: {"items": [
        {"id": "file_abc", "name": "Салон.png", "kind": "image", "viewer_url": "/api/dokky/cloud/files/file_abc/content", "chat": "Машины", "created_at": "2026-10-16 09:00:00"},
        {"id": "file_doc", "name": "Отчёт.pptx", "kind": "file", "chat": "История", "created_at": "2026-10-15 09:00:00"}], "next_cursor": None, "retention_days": 30}
    cloud.cloud_chats = [{"id": f"chat_{i}", "title": f"Чат номер {i} с длинным названием", "mode": "chat", "model": "dokky-default", "version": 1, "updated_at": f"2026-10-{16 - i // 6:02d}T09:00:00+00:00"} for i in range(1, 41)]
    cloud.cloud_chats[0]["id"] = "chat_1"
    pixel = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")
    with browser_page(cloud, viewport=(1200, 800)) as page:
        page.route("**/files/file_*/content", lambda route: route.fulfill(status=200, content_type="image/png", body=pixel))
        page.wait_for_timeout(1500)
        check(page.locator("#left .side-tiles > .side-tile").count() == 2 and page.locator("#side-more").count() == 0, "в режиме чата две плитки и нет «Ещё»")

        def mode():
            return page.evaluate("document.querySelector('.mode-switch [aria-checked=true]').id")

        check(mode() == "mode-chat", "в чате выбран «Чат»")
        # в списке чатов полосы нет, но он прокручивается
        before = page.evaluate("document.querySelector('.sidebar-scroll').scrollTop")
        page.mouse.move(150, 400)
        page.mouse.wheel(0, 240)
        page.wait_for_timeout(500)
        check(page.evaluate("document.querySelector('.sidebar-scroll').scrollTop") > before, "список чатов не прокручивается")
        check(page.evaluate("document.querySelectorAll('.overlay-thumb.visible').length") == 0 and page.evaluate("getComputedStyle(document.querySelector('.sidebar-scroll')).scrollbarWidth") == "none", "у списка чатов не должно быть полосы прокрутки")
        # библиотека - страница на месте чата
        page.click("#cloud-library-button")
        page.wait_for_timeout(900)
        check(page.locator(".library-page .lib-card").count() == 2 and page.locator("#composer").is_hidden(), "библиотека не стала страницей")
        check(page.locator(".library-page .lib-preview.is-file").count() == 1 and "30 дн." in page.locator(".library-page .muted").inner_text(), "превью и срок хранения в библиотеке")
        # медиа и блоки app/1 в чате
        page.evaluate("document.querySelector('.sidebar-scroll').scrollTop = 0")
        page.locator(".chat-item", has_text="Чат номер 1 с").first.click()
        page.wait_for_timeout(1200)
        src = page.evaluate("document.querySelector('.message-body img')?.getAttribute('src') ?? document.querySelector('.turn-message.assistant')?.innerHTML.slice(0, 700) ?? 'нет сообщения'")
        check("files/file_abc/content" in src and "dokky:media" not in src, f"картинка app/1 не подставилась: {src!r}")
        check(page.locator(".product-card").count() == 1 and "Товар один" in page.locator(".product-card").inner_text(), "карусель товаров не показана")
        # переключатель в шапке меню; «Ещё» есть только когда плитки не помещаются
        page.click("#mode-code")
        page.wait_for_timeout(900)
        check(mode() == "mode-code" and page.locator("#side-more").count() == 1, "в разработке выбран «Код» и есть «Ещё»")
        # выбранная половина ничего не делает
        page.click("#mode-code")
        page.wait_for_timeout(300)
        check(mode() == "mode-code", "нажатие на выбранный режим его сменило")
        # капсулу можно перетащить
        box = page.locator(".mode-switch").bounding_box()
        page.mouse.move(box["x"] + 70, box["y"] + 15)
        page.mouse.down()
        page.mouse.move(box["x"] + 30, box["y"] + 15, steps=5)
        page.mouse.up()
        page.wait_for_timeout(900)
        check(mode() == "mode-chat" and page.locator("#side-more").count() == 0, "перетаскивание капсулы не вернуло в чат")
        page.click("#mode-code")
        page.wait_for_timeout(900)
        check(mode() == "mode-code", "переключатель не включил разработку")
        # полоса ширины горит только на самой ручке
        resizer = page.locator(".panel-resizer[data-side=left]")
        edge = resizer.bounding_box()
        page.mouse.move(150, 400)
        page.wait_for_timeout(300)
        check(resizer.get_attribute("data-hot") is None, "полоса ширины горит, когда курсор просто на меню")
        page.mouse.move(edge["x"] + edge["width"] / 2, 400)
        page.wait_for_timeout(300)
        check(resizer.get_attribute("data-hot") is not None, "полоса ширины не загорелась на ручке")
        page.mouse.move(600, 400)
        page.wait_for_timeout(100)
        check(resizer.get_attribute("data-hot") is None, "полоса ширины осталась гореть после ухода курсора")
        check(not page.errors, f"ошибки страницы: {page.errors}")
    guest = cloud_api()
    guest.extra["/api/dokky/session"] = lambda m, p, b, q: {"authenticated": False, "internal_test": False}
    with browser_page(guest, viewport=(900, 700)) as page:
        page.wait_for_timeout(1200)
        check(page.locator("#auth-screen h2").count() == 0 and page.locator("#auth-register").inner_text() == "Регистрация", "экран входа: без «Вход», с регистрацией")
        check(page.locator("#auth-status").count() == 0 and page.locator("#auth-cancel").count() == 0, "под кнопками нет статуса и «Отмены»")


def scenario_par_login():
    """Вход через серверные попытки: короткая ссылка, «Отмена», «Время на вход вышло» и «Войти снова», ошибка PAR без браузера."""
    api = cloud_api()
    state = {"status": "pending", "message": "", "authed": False, "n": 0}

    def start(method, path, body, query):
        state["n"] += 1
        return {"authorize_url": f"https://dokky.dev/oauth/authorize?client_id=dokky-app&request_uri=urn%3Aattempt%3A{state['n']}", "expires_in": 600}

    api.extra["/api/dokky/session"] = lambda m, p, b, q: api.session() if state["authed"] else {"authenticated": False, "internal_test": False}
    api.extra["/api/dokky/auth/start"] = start
    api.extra["/api/dokky/auth/status"] = lambda m, p, b, q: {"status": state["status"], "message": state["message"], "pending": state["status"] == "pending"}
    api.extra["/api/dokky/auth/cancel"] = lambda m, p, b, q: {"ok": True}
    with browser_page(api, viewport=(900, 700)) as page:
        page.wait_for_timeout(1200)
        page.evaluate("(() => { window.__opened = []; window.open = (url) => { window.__opened.push(url); return null; }; })()")
        page.click("#auth-login")
        page.wait_for_timeout(300)
        opened = page.evaluate("window.__opened")
        check(len(opened) == 1 and "client_id=dokky-app" in opened[0] and "request_uri=urn" in opened[0], f"ссылка входа: {opened}")
        check("state" not in opened[0] and "code_challenge" not in opened[0], "в ссылке нет state и code_challenge")
        check(page.locator("#auth-cancel").count() == 1 and page.locator("#auth-login").is_disabled(), "во время ожидания есть «Отмена»")
        check(page.locator("#auth-register").count() == 0, "«Отмена» заменяет «Регистрацию»")
        # отмена закрывает слушатель и возвращает кнопку входа
        page.click("#auth-cancel")
        page.wait_for_timeout(300)
        check(any(path == "/api/dokky/auth/cancel" for _, path, _ in api.calls), "«Отмена» не закрыла попытку на сервере")
        check(page.locator("#auth-cancel").count() == 0 and page.locator("#auth-login").is_enabled(), "после отмены кнопка входа свободна")
        check(page.locator("#auth-register").inner_text() == "Регистрация", "после отмены вернулась «Регистрация»")
        # время вышло или код сгорел: молча возвращаемся к «Войти» и «Регистрации», без статуса
        for status in ("expired", "invalid"):
            state["status"] = status
            state["message"] = "Время на вход вышло"
            page.click("#auth-login")
            page.wait_for_timeout(1800)
            check(page.locator("#auth-login").inner_text() == "Войти с помощью Докки" and page.locator("#auth-login").is_enabled(), f"{status}: кнопка входа не вернулась")
            check(page.locator("#auth-register").count() == 1 and page.locator("#auth-status").count() == 0 and page.locator(".toast").count() == 0, f"{status}: лишний статус")
        # новая попытка - новая ссылка, успех пускает в приложение
        state["status"] = "done"
        state["authed"] = True
        page.click("#auth-login")
        page.wait_for_selector("#composer", timeout=8000)
        check(state["n"] == 4 and len(page.evaluate("window.__opened")) == 4, "каждая попытка входа должна получать новую ссылку")
        check(not page.errors, f"ошибки страницы: {page.errors}")
    refused = cloud_api()
    refused.extra["/api/dokky/session"] = lambda m, p, b, q: {"authenticated": False, "internal_test": False}
    with browser_page(refused, viewport=(900, 700)) as page:
        page.wait_for_timeout(1200)
        page.evaluate("(() => { window.__opened = []; window.open = (url) => { window.__opened.push(url); return null; }; })()")
        page.route("**/api/dokky/auth/start", lambda route: route.fulfill(status=429, content_type="application/json", body=json.dumps({"detail": {"code": "rate_limited", "message": "Слишком много попыток входа. Подождите минуту и повторите"}})))
        page.click("#auth-login")
        page.wait_for_timeout(500)
        check(page.evaluate("window.__opened.length") == 0, "при ошибке PAR браузер не должен открываться")
        check("Слишком много попыток" in page.locator("#auth-screen [role=alert]").inner_text() and page.locator("#auth-login").is_enabled(), "ошибка PAR не показана уведомлением")


def scenario_nothing_sticks_out():
    """Содержимое не вылезает за карточки и не наезжает на соседа: узкое окно, крупный текст, свои навыки с четырьмя значками."""
    outside = """sel => [...document.querySelectorAll(sel)].flatMap(card => { const edge = card.getBoundingClientRect();
        return [...card.querySelectorAll('button, h3, span, strong')].filter(node => node.checkVisibility()).map(node => node.getBoundingClientRect())
            .filter(box => box.width && (box.right > edge.right + 1 || box.left < edge.left - 1)); }).length"""
    for width, size in ((960, 14), (960, 18), (1280, 14)):
        api = development_api()
        api.settings["text_size"] = size
        api.skills.insert(0, {"id": 900, "name": "Свой навык с длинным названием", "description": "Описание", "builtin": False, "category": "", "workflow": {"instructions": "x"}})
        with browser_page(api, viewport=(width, 700)) as page:
            page.wait_for_timeout(1200)
            page.click(".chat-row:has-text('Фризы при возврате')")
            page.wait_for_timeout(900)
            gap = page.evaluate("""() => { const name = [...document.querySelectorAll('.environment-list dt')].at(-1), text = document.createRange(); text.selectNodeContents(name);
                return name.nextElementSibling.getBoundingClientRect().left - text.getBoundingClientRect().right; }""")
            check(gap >= 4, f"подпись в «Среде» наезжает на значение: {width}/{size} {gap}")
            if page.locator("#side-more").get_attribute("aria-expanded") != "true":
                page.click("#side-more")
                page.wait_for_timeout(450)
            page.click('#left .side-tile[aria-label="Навыки"]')
            page.wait_for_timeout(900)
            check(page.locator(".skill-card").count() > 5, "навыки показаны")
            check(page.evaluate(outside, ".skill-card") == 0, f"кнопки вылезли за карточку навыка: {width}/{size}")
            check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_context_menu_rail_title():
    """Своё контекстное меню вместо родного, рейка сообщений не сдвигает карточку при клике, название чата не режется."""
    api = cloud_api()
    items = []
    for i in range(8):
        items.append({"id": f"msg_u{i}", "role": "user", "content": f"Вопрос номер {i} про длинную тему", "created_at": "2026-10-17T10:00:00+00:00", "attachments": [], "artifacts": [], "activity": [], "citations": []})
        items.append({"id": f"msg_a{i}", "role": "assistant", "content": ("Ответ номер %d. " % i) + "Абзац текста для высоты. " * 60, "created_at": "2026-10-17T10:00:09+00:00", "status": "completed", "attachments": [], "artifacts": [], "activity": [], "citations": []})
    api.extra["/api/dokky/cloud/chats/chat_1/messages"] = lambda m, p, b, q: {"items": items, "next_cursor": None}
    api.extra["/api/dokky/cloud/chats/chat_1"] = lambda m, p, b, q: {"id": "chat_1", "title": "сколько стоит плащ майнкрафт moonlight trial", "mode": "chat", "model": "dokky-default", "version": 1}
    api.cloud_chats[0]["title"] = "сколько стоит плащ майнкрафт moonlight trial"
    with browser_page(api, viewport=(1300, 860)) as page:
        page.wait_for_timeout(1500)
        page.evaluate("(() => { window.__prevented = []; window.addEventListener('contextmenu', (e) => window.__prevented.push(e.defaultPrevented)); })()")
        # меню чата в списке остаётся своим, наше не появляется
        page.click(".chat-item >> nth=0", button="right")
        page.wait_for_timeout(300)
        check(page.locator(".context-menu").count() == 0 and page.locator(".popover").count() == 1, "у чата должно остаться своё меню")
        page.keyboard.press("Escape")
        page.click(".chat-item >> nth=0")
        page.wait_for_selector("article.message", timeout=8000)
        page.wait_for_timeout(900)
        # название чата целиком: хвосты букв не режутся
        title = page.evaluate("(() => { const t = document.getElementById('title'); const s = getComputedStyle(t); return {clipped: t.scrollHeight > t.clientHeight + 1, ratio: parseFloat(s.lineHeight) / parseFloat(s.fontSize)}; })()")
        check(not title["clipped"] and title["ratio"] >= 1.3, f"название чата режется снизу: {title}")
        # пустое место: родное меню подавлено, своего нет
        page.click("#feed", button="right", position={"x": 5, "y": 300})
        page.wait_for_timeout(250)
        check(page.evaluate("window.__prevented.at(-1)") is True and page.locator(".context-menu").count() == 0, "на пустом месте не должно быть меню")
        # выделенный текст: копировать
        page.evaluate("(() => { const p = document.querySelector('article.message.assistant .message-body p'); const r = document.createRange(); r.selectNodeContents(p); const s = getSelection(); s.removeAllRanges(); s.addRange(r); })()")
        page.click("article.message.assistant .message-body p", button="right")
        page.wait_for_selector(".context-menu .menu-item", timeout=3000)
        names = page.locator(".context-menu .menu-item").all_inner_texts()
        check(len(names) == 1 and names[0].startswith("Копировать"), f"меню выделенного текста: {names}")
        check("Save page" not in page.inner_text("body") and "View page source" not in page.inner_text("body"), "родное меню браузера не должно появляться")
        page.keyboard.press("Escape")
        page.wait_for_timeout(300)
        # поле ввода: вырезать, копировать, вставить, выделить всё
        page.fill("#prompt", "привет мир")
        page.click("#prompt", button="right")
        page.wait_for_selector(".context-menu .menu-item", timeout=3000)
        names = [name.split("\n")[0] for name in page.locator(".context-menu .menu-item").all_inner_texts()]
        check(names == ["Вырезать", "Копировать", "Вставить", "Выделить всё"], f"меню поля ввода: {names}")
        page.click(".context-menu .menu-item:has-text('Выделить всё')")
        page.wait_for_timeout(200)
        check(page.evaluate("(() => { const p = document.getElementById('prompt'); return p.selectionStart === 0 && p.selectionEnd === p.value.length; })()"), "«Выделить всё» не выделило текст в поле")
        # рейка: клик по черте не сдвигает карточку и оболочку
        page.mouse.move(650, 400)
        page.wait_for_timeout(200)
        ticks = page.locator(".message-rail-tick")
        check(ticks.count() == 8, f"черт рейки: {ticks.count()}")
        ticks.nth(2).hover()
        page.wait_for_timeout(300)
        card = page.evaluate("(() => { const c = document.getElementById('messageRailCard'); return {visible: c.classList.contains('is-visible'), transform: c.style.transform, text: c.textContent}; })()")
        check(card["visible"] and "Вопрос номер 2" in card["text"], f"карточка рейки: {card}")
        before = page.evaluate("document.getElementById('feed').scrollTop")
        ticks.nth(2).click()
        page.wait_for_timeout(120)
        mid = page.evaluate("(() => { const c = document.getElementById('messageRailCard'); return {transform: c.style.transform, text: c.textContent}; })()")
        check(mid["transform"] == card["transform"] and "Вопрос номер 2" in mid["text"], f"карточка рейки прыгнула или опустела при клике: {card} -> {mid}")
        page.wait_for_timeout(900)
        shell = page.evaluate("[document.scrollingElement.scrollTop, document.getElementById('main').scrollTop, document.body.scrollTop, document.getElementById('shell')?.scrollTop ?? 0]")
        check(shell == [0, 0, 0, 0], f"клик по рейке сдвинул оболочку: {shell}")
        check(page.evaluate("document.getElementById('feed').scrollTop") != before, "клик по рейке не прокрутил ленту")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_media_files_viewer():
    """Созданное изображение стоит в ответе один раз (без плитки «файл»), файлы - плитки, окно просмотра с действиями как на сайте."""
    api = cloud_api()
    shape = {"url": "/api/v1/files/file_gen/content", "name": "Созданное изображение", "media_type": "image/png", "size": 1100278, "width": 736, "height": 912}
    user_media = {"id": "m_in", "kind": "image", "file_id": "file_in", "artifact_id": "art_in", "url": "/api/v1/files/file_in/content", "name": "pug.jpg", "media_type": "image/jpeg", "size": 61864}
    gen_media = {"id": "m_gen", "kind": "generated_image", "file_id": "file_gen", "artifact_id": "art_gen", "alt": "Созданное изображение", **shape}
    items = [
        {"id": "msg_u", "role": "user", "content": "сделай его инопланетянином", "created_at": "2026-10-17T10:00:00+00:00", "attachments": [{"id": "file_in", "name": "pug.jpg", "media_type": "image/jpeg", "size": 61864, "url": "/api/v1/files/file_in/content"}],
         "media": [user_media], "artifacts": [{"id": "art_in", "type": "image", "media_id": "m_in", "file_id": "file_in", "url": "/api/v1/files/file_in/content", "name": "pug.jpg"}], "activity": [], "citations": [], "blocks": []},
        {"id": "msg_a", "role": "assistant", "content": "Готово - изображение создано.\n\n![Созданное изображение](dokky:media/m_gen)", "content_format": "dokky-md/1", "created_at": "2026-10-17T10:00:09+00:00", "status": "completed",
         "attachments": [], "media": [gen_media], "blocks": [], "activity": [], "citations": [],
         "artifacts": [{"id": "art_gen", "type": "generated_image", "media_id": "m_gen", "file_id": "file_gen", "url": "/api/v1/files/file_gen/content", "name": "Созданное изображение"},
                       {"id": "art_ppt", "type": "document", "file_id": "file_ppt", "url": "/api/v1/files/file_ppt/content", "name": "Презентация.pptx"}]},
    ]
    sent = []

    def messages(m, path, body, q):
        if m == "POST":
            sent.append(body)
            return {"run_id": "run_1", "message_id": "msg_x"}
        return {"items": items, "next_cursor": None}

    api.extra["/api/dokky/cloud/chats/chat_1/messages"] = messages
    api.extra["/api/dokky/cloud/library"] = lambda m, p, b, q: {"items": [], "next_cursor": None}
    api.extra["/api/dokky/cloud/library/file_gen/favorite"] = lambda m, p, b, q: {"id": "file_gen", "favorite": True}
    png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAEklEQVR4nGP8z8Dwn4EIwDiqEAAbGAECdtZ9jQAAAABJRU5ErkJggg==")

    def files(route):
        url = route.request.url
        if "file_ppt" in url:
            return route.fulfill(status=200, content_type="application/vnd.openxmlformats-officedocument.presentationml.presentation", body=b"PK\x03\x04", headers={"Content-Disposition": "attachment; filename=pres.pptx"})
        return route.fulfill(status=200, content_type="image/png", body=png)

    with browser_page(api, viewport=(1300, 860)) as page:
        page.route("**/api/dokky/cloud/files/*/content*", files)
        page.wait_for_timeout(1300)
        page.click("text=Машины Атом")
        page.wait_for_selector("article.message.assistant", timeout=8000)
        page.wait_for_timeout(900)
        assistant = page.locator("section.turn-message.assistant")
        check(assistant.locator("img.rich-inline-image").count() == 1, "созданное изображение должно стоять в ответе один раз")
        check(assistant.locator(".message-media").count() == 0 and assistant.locator(".message-file-tile").count() == 1, "дубль картинки плиткой или лишние плитки")
        check("Презентация.pptx" in assistant.locator(".message-file-tile").inner_text() and "PPTX" in assistant.locator(".message-file-tile").inner_text(), "плитка презентации с видом файла")
        check(page.locator("section.turn-message.user .message-attachment.is-image").count() == 1, "вложение пользователя - миниатюра")
        # презентация скачивается по щелчку
        with page.expect_download() as download:
            assistant.locator(".message-file-tile").click()
        check(download.value.suggested_filename.endswith(".pptx"), f"скачивание презентации: {download.value.suggested_filename}")
        # у плитки своё меню
        assistant.locator(".message-file-tile").click(button="right")
        page.wait_for_selector(".popover .menu-item", timeout=3000)
        check([x.strip() for x in page.locator(".popover .menu-item").all_inner_texts()] == ["Открыть", "Скачать"], "меню файла")
        page.keyboard.press("Escape")
        page.wait_for_timeout(300)
        # окно просмотра: действия как на сайте
        assistant.locator("img.rich-inline-image").click()
        page.wait_for_selector("dialog.media-viewer[open] .mv-actions", timeout=3000)
        page.wait_for_timeout(500)
        names = [x.strip() for x in page.locator(".mv-actions > *").all_inner_texts()]
        check(names == ["В избранное", "Скачать", "Копировать", "Редактировать"], f"действия просмотра: {names}")
        page.click(".mv-actions button:has-text('В избранное')")
        page.wait_for_timeout(500)
        check(any(c[0] == "PUT" and c[1].endswith("/library/file_gen/favorite") for c in api.calls) and page.locator(".mv-actions button[aria-pressed='true']").count() == 1, "избранное")
        page.click(".mv-actions button:has-text('Редактировать')")
        page.wait_for_timeout(450)
        check(page.locator(".mv-edit.is-open textarea").is_visible(), "форма правки не раскрылась")
        page.fill(".mv-edit textarea", "сделай фон синим")
        page.click(".mv-edit button[type=submit]")
        page.wait_for_timeout(900)
        check(sent and sent[-1].get("content") == "сделай фон синим" and sent[-1].get("attachment_ids") == ["file_gen"], f"правка уходит сообщением с файлом: {sent}")
        check(page.locator("dialog.media-viewer").count() == 0, "окно просмотра не закрылось после отправки")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_voice_segments():
    """При недоступной модели на устройстве целая запись уходит на сервер только после остановки."""
    api = cloud_api()
    api.extra["/api/dokky/session"] = lambda m, p, b, q: {**api.session(), "internal_test": False}
    sent = []

    def speech(route):
        sent.append(route.request.post_data_buffer or b"")
        route.fulfill(status=200, content_type="application/json", body=json.dumps({"text": f"часть {len(sent)}"}, ensure_ascii=False))

    # непрерывный тон вместо коротких сигналов поддельного микрофона: это и есть «речь» для определения пауз
    import math
    import struct
    import tempfile
    import wave
    tone = Path(tempfile.mkdtemp(prefix="voice-")) / "tone.wav"
    with wave.open(str(tone), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(16000)
        out.writeframes(b"".join(struct.pack("<h", int(14000 * math.sin(2 * math.pi * 440 * i / 16000))) for i in range(16000 * 4)))
    with browser_page(api, viewport=(1300, 860), args=["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", f"--use-file-for-fake-audio-capture={tone}"],
                      init_script="localStorage.setItem('dokky-microphone-consent','1')") as page:
        page.route("**/api/dokky/cloud/speech/transcriptions", speech)
        page.wait_for_timeout(1300)
        page.fill("#prompt", "было")
        page.click("#voice")
        page.wait_for_selector("#composer.recording .voice-wave", timeout=5000)
        check(page.locator("#composer textarea").is_hidden(), "во время записи вместо поля - волна")
        page.wait_for_timeout(800)
        gaps = page.evaluate("""() => {
            const rect = s => document.querySelector(s).getBoundingClientRect();
            const wave = rect('.voice-wave');
            return [wave.left - rect('#attach').right, rect('#voice').left - wave.right,
                    rect('.voice-wave span').width - wave.width];
        }""")
        check(all(0 <= gap <= 4 for gap in gaps[:2]) and gaps[2] >= 0, f"волна между кнопками: {gaps}")
        check(not sent, "звук не уходит до остановки")
        page.click("#voice")
        page.wait_for_function("document.querySelector('#prompt').value.includes('часть')", timeout=15000)
        value = page.input_value("#prompt")
        check(value == "было часть 1" and len(sent) == 1, f"текст записи: {value!r}, кусков {len(sent)}")
        check(page.locator("#composer.recording, #composer.transcribing").count() == 0, "режим записи не выключился")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_settings_overhaul():
    """Настройки: разделы по группам, выпадающие списки поверх окна, сохранение, личные инструкции, оплата и запасной вариант."""
    api = cloud_api()
    saved = []
    prefs = {"detail": "standard", "sources": "both", "memory_enabled": True, "default_model": "dokky-default"}

    def preferences(m, p, b, q):
        if m == "PATCH":
            prefs.update(b or {})
            saved.append(("PATCH", b))
        return prefs

    api.extra["/api/dokky/cloud/preferences"] = preferences
    memory = {"enabled": True, "user": [{"id": 1, "content": "Пишет на TypeScript", "source": "auto", "created_at": ""}], "project": []}

    def remember(m, p, b, q):
        if m == "POST":
            memory["user"].append({"id": 2, "content": b["content"], "source": "manual", "created_at": ""})
        return memory

    api.extra["/api/memory"] = remember
    api.extra["/api/memory/suggestions"] = lambda *_: [
        {"id": 8, "kind": "correction", "content": "Комментарии по-русски"},
        {"id": 9, "kind": "skill", "content": "Проверить отображение " + "x" * 250},
    ]
    mock = Billing("super", remaining=80).install(api)
    with browser_page(api, viewport=(1300, 860)) as page:
        page.wait_for_timeout(1400)
        page.evaluate("(() => { window.__opened = []; window.open = (url) => { window.__opened.push(url); return null; }; })()")
        page.click("#connection-badge .account-name")
        page.wait_for_selector("dialog.settings-window[open]")
        page.wait_for_timeout(500)
        groups = page.locator(".settings-group-title").all_inner_texts()
        sections = [x.strip() for x in page.locator(".settings-nav nav button").all_inner_texts()]
        check(groups == ["Настройки", "Разработка", "Этот компьютер"] and sections == ["Общие", "Аккаунт", "Подписка и оплата", "Общение", "Голос Докки", "Помощь", "Разработка", "Доступ с телефона", "Система", "Обновления", "О приложении"], f"разделы настроек: {groups} {sections}")
        # выпадающий список открывается поверх окна настроек и принимает щелчок
        page.click(".pref-row[data-setting='Поверхность'] .select-trigger")
        page.wait_for_selector(".popover[role=listbox] .menu-item", timeout=3000)
        page.wait_for_timeout(250)
        top = page.evaluate("""(() => { const o = [...document.querySelectorAll('.popover[role=listbox] .menu-item')].find((x) => x.textContent.includes('Тёмный чат')); const r = o.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return {onTop: Boolean(hit && hit.closest('.popover')), inside: r.bottom <= innerHeight && r.top >= 0}; })()""")
        check(top["onTop"] and top["inside"], f"список открылся под окном настроек: {top}")
        page.click(".popover[role=listbox] .menu-item:has-text('Тёмный чат')")
        page.wait_for_timeout(500)
        check(any(c[0] == "PUT" and c[1] == "/api/settings" and (c[2] or {}).get("ui_surface") == "chat-dark" for c in api.calls), "поверхность не сохранилась")
        # оформление «как в системе» и шрифты
        page.click(".pref-row[data-setting='Оформление'] button:has-text('Как в системе')")
        page.click(".pref-row[data-setting='Шрифт интерфейса'] button:has-text('Как в системе')")
        page.wait_for_timeout(500)
        check(page.evaluate("document.documentElement.dataset.uiFont") == "system", "шрифт интерфейса не применился")
        # шрифт кода выбирается из установленных, образец раскрашен как код в чате
        page.click(".pref-row[data-setting='Шрифт кода'] .select-trigger")
        page.wait_for_timeout(250)
        fonts = page.locator(".popover[role=listbox] .menu-item").all_inner_texts()
        check(fonts[0] == "Как в системе" and len(fonts) >= 2, f"список шрифтов кода: {fonts}")
        chosen = next(name for name in fonts[1:] if "не найден" not in name)
        page.click(f".popover[role=listbox] .menu-item:has-text('{chosen}')")
        page.wait_for_timeout(500)
        check(chosen in page.evaluate("document.documentElement.style.getPropertyValue('--code-font')"), f"шрифт кода не применился: {chosen}")
        check(page.locator(".pref-preview .hljs-keyword").count() >= 2, "образец кода не раскрашен")
        page.click(".pref-row[data-setting='Отправка сообщения'] button:nth-child(2)")
        page.wait_for_timeout(400)
        check(any(c[0] == "PUT" and c[1] == "/api/settings" and (c[2] or {}).get("enter_sends") is False for c in api.calls), "клавиша отправки не сохранилась")
        # доступ с телефона: выключен, имя и ссылка появляются только после включения
        page.click("[data-settings-section=remote]")
        page.wait_for_selector(".pref-row[data-setting='Доступ с телефона'] [role=switch][aria-checked=false]")
        check(page.locator(".pref-row[data-setting='Имя компьютера']").count() == 0, "имя компьютера видно при выключенном доступе")
        check(page.locator(".pref-row[data-setting='Не давать компьютеру засыпать']").count() == 1, "нет настройки сна")
        # общение: настройки сайта
        page.click("[data-settings-section=conversation]")
        page.wait_for_selector(".pref-row[data-setting='Полнота ответов']")
        page.click(".pref-row[data-setting='Полнота ответов'] .pref-option:has-text('Подробно')")
        page.wait_for_timeout(400)
        page.click(".pref-row[data-setting='Запоминать новое'] .pref-switch")
        page.wait_for_timeout(400)
        check(("PATCH", {"detail": "full"}) in saved and ("PATCH", {"memory_enabled": False}) in saved, f"настройки общения: {saved}")
        # разработка: личные инструкции
        page.click("[data-settings-section=development]")
        page.wait_for_selector(".pref-textarea")
        page.fill(".pref-textarea", "Комментарии по-русски.")
        page.click(".pref-block-actions .primary")
        page.wait_for_timeout(500)
        check(any(c[0] == "PUT" and (c[2] or {}).get("dev_instructions") == "Комментарии по-русски." for c in api.calls), "личные инструкции не сохранились")
        # разработка: память о пользователе и проекте
        page.wait_for_selector(".memory-list")
        check("Пишет на TypeScript" in page.locator(".memory-list").first.inner_text(), "память о пользователе не показана")
        # старое правило input с тремя :not перебивало радиус форм
        page.wait_for_selector(".memory-suggestions")
        for width in (960, 1300):
            page.set_viewport_size({"width": width, "height": 860})
            field = page.locator(".memory-add .pref-input").first
            check(field.evaluate("el => parseFloat(getComputedStyle(el).borderRadius) >= 12"), "углы поля памяти")
            check(page.locator(".memory-suggestions li").evaluate_all("""rows => rows.length === 2 && rows.every(row => {
                const copy = row.querySelector('.memory-suggestion-copy').getBoundingClientRect();
                const actions = row.querySelector('.memory-suggestion-actions').getBoundingClientRect();
                return row.scrollWidth <= row.clientWidth + 1 && (actions.left >= copy.right + 8 || actions.top >= copy.bottom + 8);
            })"""), "длинное предложение выходит за границы или прижато к кнопкам")
        page.locator(".memory-suggestions").get_by_role("button", name="Создать навык").click()
        page.wait_for_selector(".dialog-form input.field")
        check(page.locator(".dialog-form .field").evaluate_all("""fields => fields.length === 2 && fields.every(el =>
            parseFloat(getComputedStyle(el).borderRadius) >= 12 && el.offsetHeight >= 44)"""), "размер полей навыка")
        page.keyboard.press("Escape")
        page.wait_for_selector(".dialog-form", state="hidden")
        check(page.locator("dialog.settings-window[open]").count() == 1, "отмена закрыла настройки")
        page.fill(".memory-add .pref-input", "Комментарии по-русски")
        page.press(".memory-add .pref-input", "Enter")
        page.wait_for_timeout(400)
        check(any(c[0] == "POST" and c[1] == "/api/memory" and (c[2] or {}).get("scope") == "user" for c in api.calls), "пункт памяти не добавился")
        check("Комментарии по-русски" in page.locator(".memory-list").first.inner_text(), "добавленный пункт не показан")
        # система: автозапуск
        page.click("[data-settings-section=system]")
        page.click(".pref-row[data-setting='Запускать вместе с Windows'] .pref-switch")
        page.wait_for_timeout(500)
        check(any(c[0] == "PUT" and (c[2] or {}).get("launch_at_login") is True for c in api.calls), "автозапуск")
        # подписка и оплата: каталог, цены, иконки и кнопки приходят с сервера, оплата открывается ссылкой в браузере
        page.click("[data-settings-section=billing]")
        page.wait_for_selector(".plan-tabs")
        text = page.locator(".settings-main").inner_text()
        check(page.locator(".billing-limit").count() == 2 and "Общее использование" in text, "использование не объединено с подпиской")
        check("Ваш план" in text and page.locator(".plan-detail.active").count() == 1 and page.locator(".plan-tabs button").count() == 4, "каталог планов не показан")
        check(page.locator(".plan-detail.active .plan-icon svg").count() >= 6, "иконки функций с сервера не вставлены")
        check("Активно до 18.11" in page.locator(".plan-detail.active .plan-buy").inner_text(), f"кнопка текущего плана: {page.locator('.plan-detail.active .plan-buy').inner_text()}")
        page.click(".plan-tabs button[data-plan-tab=ultra]")
        page.wait_for_timeout(300)
        check("Улучшить до Ultra" in page.locator(".plan-detail.active .plan-buy").inner_text() and "700" in page.locator(".plan-detail.active .plan-buy").inner_text(), f"доплата за переход: {page.locator('.plan-detail.active .plan-buy').inner_text()}")
        page.click(".plan-detail.active .plan-buy")
        page.wait_for_selector("dialog.payment-window[open] .payment-body[data-stage=waiting]", timeout=5000)
        check(mock.created and mock.created[0] == {"intent": "plan", "plan": "ultra", "return_app": "koddi"}, f"запрос ссылки: {mock.created}")
        check(page.evaluate("window.__opened") == ["https://dokky.dev/pay/" + "A" * 43], "ссылка на оплату не открылась в браузере")
        mock.finish("paid")
        page.wait_for_selector("dialog.payment-window .payment-body[data-stage=paid]", timeout=9000)
        check("Ultra" in page.locator(".payment-body h2").inner_text(), "после оплаты нет итога")
        page.click(".payment-actions .primary")
        page.wait_for_timeout(500)
        # поиск находит настройку и подсвечивает строку
        page.fill(".settings-search input", "автозапуск")
        page.wait_for_timeout(300)
        check([x.strip() for x in page.locator(".settings-nav nav button").all_inner_texts()] == ["Система"], "поиск по названию настройки")
        check(not page.errors, f"ошибки страницы: {page.errors}")
    # каталог не загрузился: понятная ошибка, повтор и сайт
    broken = cloud_api()
    Billing("free", remaining=0).install(broken).catalog_error = (404, {"detail": {"code": "not_found", "message": "нет"}})
    with browser_page(broken, viewport=(1300, 860)) as page:
        page.wait_for_timeout(1400)
        page.evaluate("(() => { window.__opened = []; window.open = (url) => { window.__opened.push(url); return null; }; })()")
        page.click("#connection-badge .account-name")
        page.wait_for_selector("dialog.settings-window[open]")
        page.click("[data-settings-section=billing]")
        page.wait_for_selector("text=Не удалось загрузить планы", timeout=5000)
        page.click("text=Открыть сайт")
        page.wait_for_timeout(300)
        check(page.evaluate("window.__opened") == ["https://dokky.dev/"], "сайт для оплаты не открылся")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_math_and_map():
    """Формулы рисует KaTeX, а не текстом; места показаны настоящей картой с метками."""
    api = cloud_api()
    content = "Формула: $$E = mc^2$$\n\nВнутри строки \\(x^2 + 1\\) и сумма $5 не формула."
    items = [{"id": "msg_u", "role": "user", "content": "формулу и места", "created_at": "2026-10-17T10:00:00+00:00", "attachments": [], "artifacts": [], "activity": [], "citations": [], "media": [], "blocks": []},
             {"id": "msg_a", "role": "assistant", "content": content, "content_format": "dokky-md/1", "has_math": True, "created_at": "2026-10-17T10:00:09+00:00", "status": "completed", "attachments": [], "artifacts": [], "activity": [], "citations": [], "media": [],
              "blocks": [{"type": "place_map", "title": "Места", "places": [{"name": "Красная площадь", "lat": 55.7539, "lon": 37.6208}, {"name": "ВДНХ", "lat": 55.8266, "lon": 37.6377}]}]}]
    api.extra["/api/dokky/cloud/chats/chat_1/messages"] = lambda m, p, b, q: {"items": items, "next_cursor": None}
    png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAEklEQVR4nGP8z8Dwn4EIwDiqEAAbGAECdtZ9jQAAAABJRU5ErkJggg==")
    with browser_page(api, viewport=(1300, 860)) as page:
        page.route("**/api/dokky/tile/**", lambda r: r.fulfill(status=200, content_type="image/png", body=png))
        page.wait_for_timeout(1300)
        page.click("text=Машины Атом")
        page.wait_for_selector("article.message.assistant", timeout=8000)
        page.wait_for_selector(".place-map .leaflet-container", timeout=8000)
        page.wait_for_timeout(1500)
        check(page.locator("article.message.assistant .message-body .katex").count() >= 2, f"формулы KaTeX: {page.locator('article.message.assistant .message-body .katex').count()}")
        check("E = mc" in page.locator("article.message.assistant .message-body .katex-mathml").first.inner_text() or page.locator("article.message.assistant .message-body .katex-display").count() == 1, "формула не нарисована блоком")
        check("$5" in page.locator("article.message.assistant .message-body").inner_text(), "сумма в долларах не должна становиться формулой")
        check(page.locator(".place-map .leaflet-tile").count() >= 1 and page.locator(".place-map path.leaflet-interactive").count() == 2, "на карте нет плиток или меток")
        check(not page.errors, f"ошибки страницы: {page.errors}")


OPEN_STUB = "(() => { window.__opened = []; window.open = (url) => { window.__opened.push(url); return null; }; })()"


def gated_api(plan, **options):
    api = development_api()
    return api, Billing(plan, **options).install(api)


def scenario_developer_access():
    """Free, пробный период и Base видят приглашение вместо поля ввода; старые чаты читаются; оплата открывает доступ."""
    for plan, price in (("free", "300"), ("trial", "300"), ("base", "200")):
        api, mock = gated_api(plan, remaining=100)
        with browser_page(api, viewport=(1300, 860)) as page:
            page.wait_for_timeout(1500)
            check(page.locator("[data-testid=dev-gate]").is_visible(), f"{plan}: нет приглашения")
            check(page.locator("#prompt").count() == 0 and page.locator("#send").count() == 0, f"{plan}: поле ввода доступно")
            text = page.locator("[data-testid=dev-gate]").inner_text()
            check("Докки Code включается с подпиской Plus" in text and f"Перейти на Plus - {price}" in text, f"{plan}: текст приглашения: {text!r}")
            check(page.locator("[data-testid=dev-gate] .plan-icon svg").count() >= 3, f"{plan}: иконки функций плана")
            # старый чат остаётся: сообщения видны, писать нельзя
            open_chat(page)
            check(page.locator("article.message").count() >= 2, f"{plan}: прежний чат не читается")
            check(page.locator("[data-testid=locked-composer]").is_visible() and page.locator("#prompt").count() == 0, f"{plan}: в старом чате можно писать")
            check(not page.errors, f"{plan}: ошибки страницы: {page.errors}")
    # тестер с кредитами на Base имеет доступ
    api, mock = gated_api("base", tester_credits=40)
    with browser_page(api, viewport=(1300, 860)) as page:
        page.wait_for_timeout(1500)
        check(page.locator("[data-testid=dev-gate]").count() == 0 and page.locator("#prompt").is_visible(), "тестер с кредитами не должен быть заперт")
    # Plus: всё открыто
    api, mock = gated_api("super")
    with browser_page(api, viewport=(1300, 860)) as page:
        page.wait_for_timeout(1500)
        check(page.locator("[data-testid=dev-gate]").count() == 0 and page.locator("#prompt").is_visible(), "Plus не должен видеть приглашение")
    # оплата прямо из приглашения: ссылка, ожидание, доступ появляется сам
    api, mock = gated_api("free", remaining=100)
    with browser_page(api, viewport=(1300, 860)) as page:
        page.wait_for_timeout(1500)
        page.evaluate(OPEN_STUB)
        page.click("[data-testid=dev-gate] .primary")
        page.wait_for_selector("dialog.payment-window .payment-body[data-stage=waiting]", timeout=5000)
        check(mock.created == [{"intent": "plan", "plan": "super", "return_app": "koddi"}], f"ссылка на оплату: {mock.created}")
        mock.finish("paid")
        page.wait_for_selector("dialog.payment-window .payment-body[data-stage=paid]", timeout=9000)
        page.click(".payment-actions .primary")
        page.wait_for_selector("#prompt", timeout=5000)
        check(page.locator("[data-testid=dev-gate]").count() == 0, "приглашение осталось после оплаты")
        check(not page.errors, f"ошибки страницы: {page.errors}")
    # сервер отказал посреди работы: запись закрывается, чат остаётся
    api, mock = gated_api("super")
    history = api.extra["/api/chats/1/messages"]

    def messages(method, path, body, query):
        if method == "POST":
            mock.plan = "free"
            return 403, {"detail": {"code": "plan_required", "message": "Режим разработки доступен с Plus"}}
        return history(method, path, body, query)

    api.extra["/api/chats/1/messages"] = messages
    with browser_page(api, viewport=(1300, 860)) as page:
        page.wait_for_timeout(1500)
        open_chat(page)
        page.fill("#prompt", "сделай")
        page.press("#prompt", "Enter")
        page.wait_for_selector("[data-testid=locked-composer]", timeout=6000)
        check(page.locator("article.message").count() >= 2, "после отказа чат стал нечитаемым")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_optional_code_window():
    """Отключение окна на сервере оставляет общий баланс, смена плана возвращает оба лимита."""
    api, mock = gated_api("ultra", remaining=63, window_used=7)
    atlas = True

    def subscription(*_):
        value = mock.subscription()
        if atlas:
            value.update(plan="atlas")
            value["developer"].update(window_hours=None, window_percent=None,
                                      window_used_percent=None, window_resets_at=None)
        return value

    def catalog(*_):
        value = mock.plans()
        if atlas:
            value["current"].update(plan="atlas", plan_name="Atlas")
            value["plans"][-1].update(id="atlas", name="Atlas")
        return value

    api.extra["/api/dokky/cloud/subscription"] = subscription
    api.extra["/api/dokky/cloud/billing/plans"] = catalog
    with browser_page(api) as page:
        page.wait_for_selector("#account-menu-toggle .usage-percent:has-text('63%')")
        page.click("#account-menu-toggle")
        page.wait_for_selector(".account-limits .limit-row:has-text('Подписка')")
        check(page.locator(".account-limits .limit-row").count() == 1, "лишнее окно в меню Atlas")
        page.click(".account-menu [role=menuitem]:has-text('Подписка и оплата')")
        page.wait_for_selector(".billing-limit:has-text('Общее использование'):has-text('63%')")
        check(page.locator(".billing-limit").count() == 1, "лишнее окно в настройках Atlas")
        check(not page.locator("[data-testid=usage-notice]").count(), "предупреждение без окна")
        atlas = False
        page.click("[data-settings-section=general]")
        page.click("[data-settings-section=billing]")
        page.wait_for_selector(".billing-limit:has-text('Разработка · 5 ч'):has-text('80%')")
        check(page.locator(".billing-limit").count() == 2, "окно Ultra не вернулось")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_usage_hints():
    """Подсказки про остаток: сброс при остатке меньше 10%, улучшение плана при исчерпанном окне (кроме Ultra)."""
    api = cloud_api()
    mock = Billing("super", remaining=7).install(api)
    with browser_page(api, viewport=(1300, 860)) as page:
        page.wait_for_timeout(1500)
        page.evaluate(OPEN_STUB)
        check("Использование заканчивается" in page.locator("[data-testid=usage-notice]").inner_text(), "нет подсказки про остаток")
        check(page.locator(".side-reset").is_visible(), "нет кнопки сброса в меню")
        page.click("[data-testid=usage-notice] .primary")
        page.wait_for_selector("[data-testid=usage-reset]")
        page.click("[data-testid=usage-reset] button[data-percent='50']")
        check("57%" in page.locator(".usage-reset-result").inner_text(), f"итог после сброса: {page.locator('.usage-reset-result').inner_text()}")
        page.click(".usage-reset-pay")
        page.wait_for_selector("dialog.payment-window .payment-body[data-stage=waiting]", timeout=5000)
        check(mock.created == [{"intent": "topup", "percent": 50, "return_app": "koddi"}], f"ссылка пополнения: {mock.created}")
        mock.finish("paid")
        page.wait_for_selector("dialog.payment-window .payment-body[data-stage=paid]", timeout=9000)
        check("107%" in page.locator(".payment-body p").inner_text() or "%" in page.locator(".payment-body p").inner_text(), "итог пополнения без остатка")
        page.click(".payment-actions .primary")
        page.wait_for_timeout(500)
        check(page.locator("[data-testid=usage-reset]").count() == 0 and page.locator(".side-reset").count() == 0, "сброс остался после пополнения")
        check(not page.errors, f"ошибки страницы: {page.errors}")
    # разработка: окно 5 часов исчерпано - предложено улучшение; у Ultra только время
    for plan, expected in (("super", "Улучшить до Premium"), ("ultra", None)):
        api, mock = gated_api(plan, remaining=80, window_used=35)
        with browser_page(api, viewport=(1300, 860)) as page:
            page.wait_for_timeout(1500)
            text = page.locator("[data-testid=usage-notice]").inner_text()
            check("Лимит на 5 часов закончился" in text, f"{plan}: подсказка окна: {text!r}")
            if expected:
                check(expected in text, f"{plan}: нет предложения улучшить: {text!r}")
            else:
                check("Улучшить" not in text, f"{plan}: у Ultra не предлагается улучшение: {text!r}")
            page.click("[data-testid=usage-notice] .usage-notice-close")
            page.wait_for_timeout(300)
            check(page.locator("[data-testid=usage-notice]").count() == 0, f"{plan}: подсказка не скрылась")
    # бесплатное использование закончилось
    api = cloud_api()
    Billing("free", remaining=0).install(api)
    with browser_page(api, viewport=(1300, 860)) as page:
        page.wait_for_timeout(1500)
        check("Бесплатное использование закончилось" in page.locator("[data-testid=usage-notice]").inner_text(), "нет подсказки у Free")


def scenario_payment_states():
    """Оплата: отмена, истёкшая ссылка, отказы сервера и остановка опроса."""
    api = cloud_api()
    mock = Billing("super", remaining=80).install(api)
    with browser_page(api, viewport=(1300, 860)) as page:
        page.wait_for_timeout(1500)
        page.evaluate(OPEN_STUB)
        page.click("#connection-badge .account-name")
        page.click("[data-settings-section=billing]")
        page.click(".plan-tabs button[data-plan-tab=premium]")
        page.click(".plan-detail.active .plan-buy")
        page.wait_for_selector(".payment-body[data-stage=waiting]")
        page.click("text=Открыть страницу ещё раз")
        check(len(page.evaluate("window.__opened")) == 2, "повторное открытие ссылки")
        mock.finish("canceled")
        page.wait_for_selector(".payment-body[data-stage=canceled]", timeout=9000)
        check("Деньги не списаны" in page.locator(".payment-body p").inner_text(), "нет текста про деньги")
        page.click("text=Попробовать снова")
        page.wait_for_selector(".payment-body[data-stage=waiting]")
        check(len(mock.created) == 2, "после отмены нужна новая ссылка")
        mock.finish("expired")
        page.wait_for_selector(".payment-body[data-stage=expired]", timeout=9000)
        page.click(".payment-actions .pref-button:has-text('Закрыть')")
        page.wait_for_timeout(400)
        # «Отмена» останавливает опрос
        page.click(".plan-detail.active .plan-buy")
        page.wait_for_selector(".payment-body[data-stage=waiting]")
        page.click(".payment-actions .pref-button:has-text('Отмена')")
        page.wait_for_timeout(300)
        before = len([c for c in api.calls if "/billing/links/" in c[1]])
        page.wait_for_timeout(3500)
        check(len([c for c in api.calls if "/billing/links/" in c[1]]) == before, "опрос продолжился после отмены")
        # отказы сервера
        for status, reason, retry, expected in (
            (409, "already_included", None, "уже входит"),
            (409, "no_paid_plan", None, "платной подпиской"),
            (429, None, 7, "7 с"),
            (503, None, None, "временно недоступна"),
        ):
            code = "conflict" if status == 409 else "rate_limited" if status == 429 else "upstream_unavailable"
            detail = {"code": code, "message": "сервер"}
            if reason:
                detail["reason"] = reason
            if retry:
                detail["retry_after_seconds"] = retry
            mock.fail_link = (status, {"detail": detail})
            page.click(".plan-detail.active .plan-buy")
            page.wait_for_selector(".payment-body[data-stage=failed]", timeout=5000)
            check(expected in page.locator(".payment-body").inner_text(), f"{status}/{reason}: {page.locator('.payment-body').inner_text()!r}")
            page.click(".payment-actions .pref-button:has-text('Закрыть')")
            page.wait_for_timeout(400)
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_subscription_sync():
    """Оплата на сайте подхватывается приложением само; каталог, иконки и новые планы берутся с сервера; иконки очищаются."""
    api, mock = gated_api("free", remaining=100, evil_icon=True)
    with browser_page(api, viewport=(1300, 860), clock=True) as page:
        page.wait_for_timeout(1500)
        check(page.locator("[data-testid=dev-gate]").is_visible(), "нет приглашения у Free")
        # человек оплатил на сайте сам, администратор добавил план: без действий в приложении
        mock.plan = "super"
        mock.extra_plan = True
        mock.catalog_version = "v2"
        page.clock.fast_forward(61000)
        page.wait_for_selector("#prompt", timeout=8000)
        check(page.locator("[data-testid=dev-gate]").count() == 0, "доступ не открылся после оплаты на сайте")
        page.click("#connection-badge .account-name")
        page.click("[data-settings-section=billing]")
        page.wait_for_selector(".plan-tabs")
        check(page.locator(".plan-tabs button").count() == 5 and "Mega" in page.locator(".plan-tabs").inner_text(), "новый план сервера не показан")
        page.click(".plan-tabs button[data-plan-tab=mega]")
        check("×20 объём использования" in page.locator(".plan-detail.active").inner_text(), "функции нового плана")
        # иконка с вредным кодом очищена
        check(page.evaluate("window.__pwned") is None, "код из иконки выполнился")
        icon = page.evaluate("document.querySelector('.plan-detail.active .plan-icon svg') ? document.querySelector('.plan-detail.active .plan-icon').innerHTML : ''")
        page.click(".plan-tabs button[data-plan-tab=base]")
        icon = page.evaluate("document.querySelector('.plan-detail.active .plan-icon svg') ? document.querySelector('.plan-detail.active .plan-icon').innerHTML : ''")
        check("script" not in icon and "onload" not in icon and "onclick" not in icon and "<use" not in icon and "<style" not in icon, f"иконка не очищена: {icon!r}")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_skills_menu_and_project_menu():
    """Меню «+»: без «Создать проект» и «Сжать контекст», навыки подключаются чипом и уходят в запросе; у проекта есть контекстное меню."""
    api = development_api()
    with browser_page(api, viewport=(1300, 860)) as page:
        page.wait_for_timeout(1500)
        open_chat(page)
        page.click("#attach")
        page.wait_for_selector(".composer-actions .menu-item")
        items = [x.strip() for x in page.locator(".composer-actions .menu-item").all_inner_texts()]
        check(not any("Создать проект" in x or "Сжать контекст" in x for x in items), f"лишние пункты в меню: {items}")
        check(any("Навыки" in x for x in items) and any("Открыть папку" in x for x in items) and any("Планирование" in x for x in items), f"пункты меню: {items}")
        page.click(".composer-actions .menu-item:has-text('Навыки')")
        page.wait_for_selector(".skill-option")
        check(page.locator(".skill-option").count() == len(BUILTIN_SKILLS), "в подменю не все навыки")
        check(page.locator(".skill-category").count() >= 6, "навыки не разложены по категориям")
        page.fill(".skill-search input", "написание")
        page.wait_for_timeout(200)
        check(page.locator(".skill-option").count() == 1 and "Написание тестов" in page.locator(".skill-option").inner_text(), "поиск навыков")
        page.click(".skill-option")
        page.wait_for_selector(".skill-chip")
        check("Написание тестов" in page.locator(".skill-chip").inner_text(), "навык не подключился чипом")
        # запрос уходит с навыком
        api.extra["/api/chats/1/messages"] = lambda m, p, b, q: (500, {"detail": "остановлено проверкой"}) if m == "POST" else []
        page.fill("#prompt", "Покрой тестами оплату")
        page.press("#prompt", "Enter")
        page.wait_for_timeout(800)
        sent = [c for c in api.calls if c[0] == "POST" and c[1] == "/api/chats/1/messages"]
        check(sent and sent[0][2].get("skill_ids") == [next(x["id"] for x in api.skills if x["name"] == "Написание тестов")], f"навык не ушёл в запросе: {sent}")
        check(page.locator(".skill-chip").count() == 1, "после ошибки навык должен вернуться в поле")
        page.click(".skill-chip button")
        check(page.locator(".skill-chip").count() == 0, "чип не убирается")
        # контекстное меню проекта
        page.click(".project-head >> nth=0", button="right")
        page.wait_for_selector("[role=menuitem]:has-text('Новый чат в проекте')")
        names = [x.strip() for x in page.locator(".popover[aria-label='Действия с проектом'] [role=menuitem]").all_inner_texts()]
        check(names == ["Новый чат в проекте", "Копировать путь", "Убрать из списка"], f"меню проекта: {names}")
        page.keyboard.press("Escape")
        page.click(".project-head >> nth=0 >> button[aria-label^='Действия с проектом']")
        page.wait_for_selector("[role=menuitem]:has-text('Убрать из списка')")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_task_and_review_layout():
    api = development_api()
    api.runs[2]["summary"] = "Все проверки прошли"
    api.runs.append(dict(api.runs[1], id="t:6", asking=True, summary="Какую папку выбрать?"))
    changes = [dict(id=i, turn_id=turn, description=title, status=status, created_at="2026-12-15T17:35:12Z", diff=DIFF)
               for i, turn, title, status in [(4, 17, "Файл" * 50, "applied"), (3, 17, "Второй файл", "applied"),
                                               (2, 16, "Отмена", "rolled_back"), (1, None, "Изменение", "applied")]]
    api.extra["/api/changes"] = lambda *_: changes
    with browser_page(api, viewport=(975, 865)) as page:
        page.wait_for_timeout(1200)
        page.click("[aria-label='Задачи']")
        page.wait_for_selector(".task-card[data-status=waiting]")
        check("1 ждёт ответа" in page.locator(".page-content").inner_text(), "подпись ожидания")
        notes = page.locator(".task-note").evaluate_all("els => Object.fromEntries(els.map(e => [e.closest('article').dataset.status, getComputedStyle(e).color]))")
        check(notes["failed"] not in (notes["completed"], notes["waiting"]), "обычные сообщения показаны как ошибка")
        check(page.locator(".task-tabs button").evaluate_all("els => new Set(els.map(e => e.offsetTop)).size === 1"), "последняя вкладка осталась одна в новой строке")
        page.click("[data-tab=waiting]")
        check(page.locator(".task-card").count() == 1, "фильтр ожидающих задач")
        page.click("#side-more")
        page.click("[aria-label='Проверка изменений']")
        page.wait_for_selector(".review-turn")
        check(page.locator(".review-turn").count() == 3, "группировка по ходу")
        check(page.locator(".review-turn > header button").count() == 1, "лишний откат хода")
        check(page.locator(".review-reverted").is_visible(), "нет отметки отмены")
        for i in range(2):
            entry = page.locator(".review-file").nth(i)
            entry.locator("summary").click()
            entry.locator(".code-diff").wait_for()
        check(page.locator(".review-file .code-diff").evaluate_all("els => new Set(els.map(e => e.id)).size === 2"), "повтор id у сравнений")
        for width in (975, 1260):
            page.set_viewport_size({"width": width, "height": 840})
            page.wait_for_timeout(500)
            check(page.locator(".page-body").evaluate("n => n.scrollWidth <= n.clientWidth + 1"), "история изменений шире страницы")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_browser_comparison():
    api = development_api()
    url = "https://example.test/preview"
    api.extra["/api/browser/live"] = lambda *_: [dict(session_id=5, project_id=1, url=url, title="Макет")]
    api.extra["/api/browser/5/input"] = lambda *_: dict(ok=True, selector="#main > " + "section > " * 16 + "button")
    frame = '<svg xmlns="http://www.w3.org/2000/svg" width="390" height="844"><rect width="100%" height="100%" fill="white"/></svg>'
    with browser_page(api, viewport=(1050, 710)) as page:
        page.route("**/api/browser/5/frame.jpg", lambda r: r.fulfill(
            content_type="image/svg+xml", body=frame,
            headers={"x-browser-size": "390x844", "x-browser-device": "phone", "x-browser-url": url}))
        open_chat(page)
        page.click("#inspector-browser .card-head")
        page.wait_for_selector(".browser-frame")
        page.wait_for_timeout(600)
        page.click("[aria-label='Выбрать элемент']")
        page.click(".browser-frame")
        page.wait_for_selector(".browser-selector code")
        check(page.locator(".browser-selector").evaluate("n => n.scrollWidth <= n.clientWidth && n.title.endsWith('button')"), "селектор или его кнопка обрезаны")
        page.click("[aria-label='Сравнить до и после']")
        slider = page.locator(".browser-comparison input")
        slider.press("ArrowRight")
        check(slider.input_value() == "51", "граница не управляется с клавиатуры")
        page.wait_for_timeout(400)
        check(page.locator(".browser-view").evaluate("""n => {
          const box = s => n.querySelector(s).getBoundingClientRect();
          const frame = box('.browser-frame'), photo = box('canvas'), edge = box('.browser-snapshot span');
          return n.scrollWidth <= n.clientWidth && frame.height > 0 && frame.bottom <= n.getBoundingClientRect().bottom + 1
            && Math.abs(photo.top - frame.top) <= 1 && Math.abs(photo.width - frame.width) <= 1
            && Math.abs(edge.left + edge.width / 2 - frame.left - frame.width * .51) <= 1;
        }"""), "не совпадают снимок и граница сравнения или обрезан экран")
        page.click("[aria-label='Сравнить до и после']")
        check(page.locator(".browser-selector").is_visible(), "после сравнения потерян селектор")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_settings_project_retry():
    api = development_api()
    for path, response in (("skills", {"skills": []}), ("architecture", {"policy": None}), ("qa-commands", {"commands": []})):
        api.extra[f"/api/projects/1/{path}"] = lambda *_, response=response: response
    knowledge = {}
    api.extra["/api/projects/1/knowledge"] = lambda *_: knowledge
    api.extra["/api/computer/status"] = lambda *_: {"enabled": True, "ok": True, "can_restart_elevated": True}
    with browser_page(api, viewport=(960, 730)) as page:
        open_chat(page)
        page.click("#connection-badge .account-name")
        page.click("[data-settings-section=development]")
        retry = page.locator(".pref-row[data-setting='Не удалось загрузить настройки проекта']")
        retry.wait_for()
        check(page.locator(".pref-textarea").first.is_visible(), "неполные данные скрыли настройки")
        knowledge.update(location="app", notes=[], folder=None)
        retry.locator("button").click()
        page.wait_for_selector(".pref-row[data-setting='Заметок']")
        check(not retry.count(), "ошибка осталась после загрузки")
        row = page.locator(".pref-row[data-setting='Окна с правами администратора']")
        check(row.evaluate("n => n.querySelector('button').getBoundingClientRect().top >= n.querySelector('.pref-label').getBoundingClientRect().bottom"), "кнопка сжимает пояснение")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_tasks_automations_skills_pages():
    """Страницы «Задачи», «Автоматизации», «Навыки» объясняют себя и работают."""
    api = development_api()
    with browser_page(api, viewport=(1300, 900)) as page:
        page.wait_for_timeout(1500)
        page.click("[aria-label='Задачи']")
        page.wait_for_selector(".task-card")
        text = page.locator(".page-content").inner_text()
        check("Каждое ваше сообщение агенту" in text and "1 в работе, 1 в очереди, 1 готово, 1 с ошибкой" in text, f"пояснение или счётчики: {text[:300]!r}")
        check(page.locator(".task-card").count() == 4, "карточек задач")
        page.click(".task-tabs [data-tab=failed]")
        check(page.locator(".task-card").count() == 1 and "Нужен Plus" in page.locator(".task-card").inner_text() or "недоступен на вашем тарифе" in page.locator(".task-card").inner_text(), "вкладка ошибок")
        page.click(".task-tabs [data-tab=active]")
        check("Почини фризы" in page.locator(".task-card").inner_text(), "вкладка «В работе»")
        page.click(".task-card .task-main")
        page.wait_for_timeout(700)
        check(page.locator("#title").inner_text().strip() != "Задачи", "клик по задаче не открыл чат")
        # автоматизации
        page.click("#side-more")
        page.wait_for_timeout(400)
        page.click("[aria-label='Автоматизации']")
        page.wait_for_selector(".auto-card")
        check(page.locator(".auto-card").count() == 2 and page.locator(".template-card").count() == 4, "карточки и заготовки")
        check("По будням в 09:00" in page.locator(".auto-card").first.inner_text() and "Следующий запуск" in page.locator(".auto-card").first.inner_text(), "расписание словами")
        page.click(".template-card >> nth=0")
        page.wait_for_selector("dialog.form-dialog[open] input[required]")
        check(page.locator("dialog.form-dialog[open] textarea").input_value().startswith("Изучи последние изменения"), "заготовка не подставилась")
        page.fill("dialog.form-dialog[open] input[required]", "Мой обзор")
        page.click("dialog.form-dialog[open] button[type=submit]")
        page.wait_for_timeout(700)
        created = [c for c in api.calls if c[0] == "POST" and c[1] == "/api/automations"]
        check(created and created[0][2]["schedule"] == "weekdays@09:00" and created[0][2]["action"]["kind"] == "agent" and created[0][2]["action"]["project_id"] == 1, f"создание автоматизации: {created}")
        page.click("text=Создать с помощью ИИ")
        page.wait_for_selector("dialog.form-dialog[open] textarea")
        page.fill("dialog.form-dialog[open] textarea", "Каждый вечер собирать изменения за день")
        page.click("dialog.form-dialog[open] button[type=submit]")
        page.wait_for_timeout(900)
        assisted = [c for c in api.calls if c[1] == "/api/automations/assist"]
        check(assisted and assisted[0][2] == {"project_id": 1, "request": "Каждый вечер собирать изменения за день"}, f"запрос к ИИ: {assisted}")
        # навыки
        if not page.locator(".side-more[data-open]").count():
            page.click("#side-more")
            page.wait_for_timeout(300)
        page.click("[aria-label='Навыки']")
        page.wait_for_selector(".skill-card")
        check(page.locator(".skill-card").count() == len(BUILTIN_SKILLS) and page.locator(".skill-badge").count() == len(BUILTIN_SKILLS), "не все стандартные навыки")
        check(page.locator(".skill-card button[aria-label='Изменить']").count() == 0 and page.locator(".skill-card button[aria-label='Удалить']").count() == 0, "стандартные навыки нельзя менять")
        page.fill(".page-search input", "git")
        page.wait_for_timeout(200)
        check(page.locator(".skill-card").count() == 1 and "Коммиты" in page.locator(".skill-card").inner_text(), "поиск на странице навыков")
        page.click(".skill-card button[aria-label='Сделать свою копию']")
        page.wait_for_selector("dialog.form-dialog[open] textarea")
        check("(мой)" in page.locator("dialog.form-dialog[open] input").first.input_value() and len(page.locator("dialog.form-dialog[open] textarea").input_value()) > 800, "копия навыка")
        page.click("dialog.form-dialog[open] button[type=submit]")
        page.wait_for_timeout(700)
        check(any(c[0] == "POST" and c[1] == "/api/skills" for c in api.calls), "копия не сохранилась")
        page.click(".skill-card >> nth=0 >> text=Использовать")
        page.wait_for_selector(".skill-chip")
        check(not page.errors, f"ошибки страницы: {page.errors}")


SITE = "https://dokky.dev"
# подменная страница сайта для режима чата: говорит по протоколу dokky/docs/APP_SURFACE.md и записывает команды
SURFACE_PAGE = """<!doctype html><meta charset="utf-8"><body style="margin:0;background:#202020">
<script>
window.received = [];
let parentOrigin = '';
const icon = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg>');
const state = {
  user: {id: 1, name: 'Иван'},
  sections: [
    {key: 'cloud', label: 'Облако', icon, active: false, badge: false},
    {key: 'scheduled', label: 'Запланированное', icon: '', active: false, badge: true},
  ],
  chats: [
    {id: 10, group: 'pinned', title: 'Облачный сайт', kinds: ['cloud'], icon, workspace: 'Сайт', remote: null, actions: [{action: 'rename', label: 'Переименовать'}]},
    {id: 11, group: 'recent', title: 'Рецепт борща', kinds: [], icon: '', remote: null, working: true,
     actions: [{action: 'rename', label: 'Переименовать'}, {action: 'delete', label: 'Удалить', danger: true}]},
    {id: 12, group: 'recent', title: 'Чат этого компьютера', kinds: ['remote'], remote: {host_id: 'me', host_name: 'Этот Mac', online: true}},
    {id: 13, group: 'recent', title: 'Сборка на работе', kinds: ['remote'], remote: {host_id: 'other', host_name: 'Рабочий ПК', online: true}},
  ],
  hasMore: false, multiChat: true, product: 'chat',
};
window.parentPost = message => window.parent.postMessage({dokkySurface: 1, ...message}, parentOrigin || '*');
addEventListener('message', event => {
  const data = event.data;
  if (event.source !== window.parent || !data || data.dokkySurface !== 1) return;
  window.received.push({type: data.type, name: data.name, args: data.args, token: data.token});
  if (data.type === 'session' && !parentOrigin) { parentOrigin = event.origin; parentPost({type: 'state', state}); parentPost({type: 'ready'}); }
});
window.parent.postMessage({dokkySurface: 1, type: 'hello'}, '*');
</script>"""


def scenario_site_surface():
    api = Api(scope="chat")
    api.extra["/api/dokky/surface"] = lambda m, p, b, q: {"available": True, "url": SITE + "/app-surface", "origin": SITE, "release": "r1", "host_id": "me"}
    api.extra["/api/dokky/surface/session"] = lambda m, p, b, q: {"token": "dks1.test", "expires_in": 900} if m == "POST" else None

    def setup(page):
        page.route(SITE + "/app-surface**", lambda route: route.fulfill(content_type="text/html", body=SURFACE_PAGE))

    with browser_page(api, setup=setup) as page:
        page.wait_for_selector(".site-surface[data-status=ready]", timeout=8000)
        frame = page.frame(url=lambda url: url.startswith(SITE + "/app-surface"))
        check(frame is not None and "theme=dark" in frame.url, "фрейм сайта открыт с темой приложения")
        received = lambda: frame.evaluate("window.received")  # noqa: E731
        commands = lambda name: [item for item in received() if item.get("name") == name]  # noqa: E731
        first = received()[0]
        check(first["type"] == "session" and first["token"] == "dks1.test", f"странице сначала уходит токен: {first}")
        check(commands("theme") and commands("layout"), "тема и отступы ушли странице")
        check(page.locator("#composer").count() == 0, "в режиме чата нет своего поля ввода: чат рисует сайт")
        # плитки разделов - с сайта, вместо своей библиотеки
        check(page.locator("#site-section-cloud .surface-icon").count() == 1, "плитка облака с иконкой сайта")
        check(page.locator("#site-section-scheduled .surface-badge").count() == 1, "отметка на плитке")
        check(page.locator("#cloud-library-button").count() == 0, "своей библиотеки нет: разделы задаёт сайт")
        rows = page.locator(".sidebar-scroll .chat-row .chat-item").all_inner_texts()
        check(rows == ["Облачный сайт", "Рецепт борща"], f"удалённые чаты в режиме чата скрыты: {rows}")
        check(page.locator(".chat-row[data-chat-id='10'] .surface-icon").count() == 1, "значок типа чата")
        check(page.locator(".chat-row[data-chat-id='11'] .chat-working").count() == 1, "чат в работе")
        page.click("#site-section-cloud")
        page.click("text=Рецепт борща")
        page.click("#new-chat")
        page.wait_for_timeout(200)
        check(commands("open-section") == [{"type": "command", "name": "open-section", "args": {"key": "cloud"}, "token": None}], "раздел открывается на сайте")
        check([item["args"] for item in commands("open-chat")] == [{"id": 11}], "чат открывается на сайте")
        check(len(commands("new-chat")) == 1, "новый чат создаёт сайт")
        page.click(".chat-row[data-chat-id='11']", button="right")
        page.wait_for_selector(".menu-item.danger")
        check(page.locator(".menu-item").all_inner_texts() == ["Переименовать", "Удалить"], "действия чата берутся с сайта")
        page.click(".menu-item >> text=Удалить")
        page.wait_for_timeout(150)
        check([item["args"] for item in commands("chat-action")] == [{"id": 11, "action": "delete"}], "действие уходит сайту")
        frame.evaluate("parentPost({type: 'billing', intent: 'plans'})")
        page.wait_for_selector("#settings-heading")
        check(page.locator("[data-settings-section=billing][aria-current=page]").count() == 1, "оплата со страницы - своя оплата приложения")
        page.click("button[aria-label='Закрыть настройки']")
        # режим кода: свой чат, а чаты других компьютеров - свёрнутым списком
        page.click("#mode-code")
        page.wait_for_timeout(700)
        check(page.locator(".site-surface").is_hidden() and page.locator("#composer").count() == 1, "в режиме кода свой чат")
        others = "section[aria-label='Чаты других компьютеров']"
        check(page.locator(others).count() == 1 and page.locator(f"{others}[data-open]").count() == 0, "список других компьютеров свёрнут")
        page.click(f"{others} .section-toggle")
        page.wait_for_timeout(400)
        remote = page.locator(f"{others} .chat-row .chat-item").all_inner_texts()
        check(remote == ["Сборка на работе"], f"только чужие компьютеры: {remote}")
        check("Рабочий ПК" in page.locator(f"{others} .chat-host").inner_text(), "имя компьютера")
        page.hover(f"{others} .chat-row")
        page.wait_for_timeout(400)
        check(page.locator(f"{others} .chat-host").evaluate("node => getComputedStyle(node).opacity") == "0", "имя компьютера не видно под кнопкой меню")
        page.click(f"{others} >> text=Сборка на работе")
        page.wait_for_timeout(200)
        check(page.locator(".site-surface").is_visible() and page.locator("#composer").count() == 0, "чат другого компьютера открывается страницей сайта")
        check([item["args"] for item in commands("open-chat")][-1] == {"id": 13}, "открыт чат другого компьютера")
        # облако: проекты сайта своим разделом, чат и сам раздел открывает страница сайта
        cloud = "section[aria-label='Облачные проекты']"
        page.click(f"{cloud} .section-toggle")
        page.wait_for_timeout(400)
        check(page.locator(f"{cloud} .project-name").all_inner_texts() == ["Сайт"], "облачный проект в меню")
        page.click(f"{cloud} >> text=Облачный сайт")
        page.wait_for_timeout(200)
        check([item["args"] for item in commands("open-chat")][-1] == {"id": 10} and page.locator(".site-surface").is_visible(), "облачный чат открыт страницей сайта")
        page.click("button[aria-label='Новый проект или чат в облаке']")
        page.wait_for_timeout(200)
        check(commands("open-section")[-1]["args"] == {"key": "cloud"}, "плюс открывает раздел облака")
        page.click("button[aria-label='Новый чат в проекте demo-app']")
        page.wait_for_timeout(400)
        check(page.locator(".site-surface").is_hidden(), "переход к своему чату закрывает чужой")
        check(not page.errors, f"ошибки страницы: {page.errors}")
        check(not api.unexpected, f"лишние запросы: {api.unexpected}")


def scenario_chat_without_project():
    api = development_api()
    created = []

    def chats(method, path, body, query):
        if method == "POST":
            created.append(body)
            chat = {"id": 50, "title": "Новый чат", "mode": "development", "model": "dokky-code", "project_id": 99, "updated_at": "2026-10-19T09:00:00+00:00"}
            api.local_chats.insert(0, chat)
            return chat
        return None

    api.extra["/api/chats"] = chats
    with browser_page(api) as page:
        page.wait_for_timeout(1200)
        # чат служебной папки (её нет среди проектов) и прежний чат без проекта - в «Недавнем»
        api.local_chats.append({"id": 51, "title": "Заметки в Документах", "mode": "development", "model": "dokky-code", "project_id": 99, "updated_at": "2026-10-12T09:00:00+00:00"})
        page.click("#mode-chat")
        page.wait_for_timeout(300)
        page.click("#mode-code")
        page.wait_for_timeout(700)
        recent = page.locator(".recent-chats .chat-item").all_inner_texts()
        check("Заметки в Документах" in recent and "Идеи для улучшения" in recent, f"чаты без проекта в «Недавнем»: {recent}")
        page.click(".recent-chats button[aria-label='Новый чат без проекта']")
        page.wait_for_timeout(300)
        page.fill("#composer textarea", "Сделай список дел")
        page.keyboard.press("Enter")
        page.wait_for_timeout(800)
        check(page.locator("dialog.form-dialog[open]").count() == 0, "без вопроса о папке: чат без проекта работает в «Документы/Докки»")
        check(created and created[0]["project_id"] is None, f"чат создан без проекта: {created}")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_update_notice():
    for status in ("available", "downloading", "ready", "error"):
        api = development_api()
        state = {"status": status, "current": "0.2.2", "platform": "windows-x86_64", "kind": "setup", "method": "setup", "auto_download": False, "error": "Ошибка загрузки" if status == "error" else "", "available": {"version": "0.2.3", "name": "Dokky-0.2.3-Windows-x64-Setup.exe", "size": 100}, "progress": {"done": 50, "total": 100} if status == "downloading" else None}
        api.extra["/api/updates/status"] = lambda m, p, b, q: state
        api.extra["/api/updates/download"] = lambda m, p, b, q: {**state, "status": "downloading", "progress": {"done": 50, "total": 100}}
        api.extra["/api/updates/install"] = lambda m, p, b, q: {"ok": True}
        with browser_page(api, viewport=(1280, 700)) as page:
            notice = page.locator(".side-update")
            notice.wait_for()
            check(notice.is_visible(), f"карточка не видна: {status}")
            check(not page.evaluate("document.documentElement.scrollWidth > innerWidth"), f"горизонтальная прокрутка: {status}")
            check(notice.bounding_box()["height"] <= 40, f"строка обновления разрослась: {status}")
            check(page.locator(".side-account .update-dot").count() == 0, f"точка у аватара дублирует строку: {status}")
            if status == "downloading":
                check("50%" in notice.inner_text(), "прогресс загрузки")
            elif status == "ready":
                check("Перезапустить" in notice.inner_text(), "подпись перезапуска")
                notice.click()
                page.wait_for_timeout(200)
                check(any(call[1] == "/api/updates/install" for call in api.calls), "запрос установки")
            else:
                check(("Повторить" if status == "error" else "Обновить") in notice.inner_text(), f"подпись действия: {status}")
                notice.click()
                page.wait_for_timeout(200)
                check("50%" in notice.inner_text(), f"запуск загрузки: {status}")
            check(not page.errors, f"ошибки карточки: {page.errors}")


def scenario_update_busy_agent():
    api = development_api()
    state = {"status": "ready", "current": "0.2.2", "platform": "windows-x86_64", "kind": "setup", "method": "setup", "auto_download": False, "error": "", "available": {"version": "0.2.3", "name": "Dokky-0.2.3-Windows-x64-Setup.exe", "size": 100}, "progress": None}
    api.extra["/api/updates/status"] = lambda m, p, b, q: state
    api.extra["/api/updates/install"] = lambda m, p, b, q: (409, {"detail": "Агент ещё работает"}) if not (b or {}).get("force") else {"ok": True}
    with browser_page(api) as page:
        page.locator(".side-update").click()
        dialog = page.get_by_role("dialog")
        dialog.wait_for()
        check("Агент ещё работает" in dialog.inner_text(), "нет предупреждения о работающем агенте")
        dialog.get_by_role("button", name="Перезапустить").click()
        page.wait_for_timeout(200)
        calls = [call for call in api.calls if call[1] == "/api/updates/install"]
        check(len(calls) == 2 and (calls[1][2] or {}).get("force") is True, f"подтверждение перезапуска: {calls}")
        check(not page.errors, f"ошибки перезапуска: {page.errors}")


def scenario_keyboard_and_menus():
    """Esc уводит в меню и обратно, стрелки ходят по меню, Enter открывает чат; меню закрывается щелчком во фрейме сайта."""
    api = development_api()
    with browser_page(api) as page:
        page.wait_for_timeout(1500)
        open_chat(page)
        active = lambda: page.evaluate("(() => { const n = document.activeElement; return n ? (n.id || n.className) + '|' + (n.textContent || '').trim().slice(0, 40) : ''; })()")  # noqa: E731
        page.focus("#prompt")
        page.keyboard.press("Escape")
        check(active() == "chat-item|Фризы при возврате из фона", f"Esc из поля - в меню на открытый чат: {active()}")
        check(page.evaluate("document.documentElement.dataset.input") == "keyboard", "кольцо фокуса включено")
        page.keyboard.press("ArrowDown")
        moved = active()
        check(moved.startswith("chat-item|Фризы приложения"), f"стрелка вниз - следующий чат: {moved}")
        page.keyboard.press("ArrowUp")
        check(active() == "chat-item|Фризы при возврате из фона", f"стрелка вверх - обратно: {active()}")
        page.keyboard.press("Home")
        check(active() != "chat-item|Фризы при возврате из фона", "Home - первый пункт меню")
        page.keyboard.press("Escape")
        page.wait_for_timeout(200)
        check(active().startswith("prompt|"), f"Esc из меню - обратно в поле: {active()}")
        page.keyboard.press("Escape")
        page.keyboard.press("ArrowDown")
        page.keyboard.press("Enter")
        page.wait_for_timeout(900)
        check(page.locator("#title").inner_text().startswith("Фризы приложения"), "Enter открыл чат")
        check(active().startswith("prompt|"), f"после Enter клавиатура в поле: {active()}")
        check(not page.errors, f"ошибки страницы: {page.errors}")

    api = Api(scope="chat")
    api.extra["/api/dokky/surface"] = lambda m, p, b, q: {"available": True, "url": SITE + "/app-surface", "origin": SITE, "release": "r1", "host_id": "me"}
    api.extra["/api/dokky/surface/session"] = lambda m, p, b, q: {"token": "dks1.test", "expires_in": 900} if m == "POST" else None

    def setup(page):
        page.route(SITE + "/app-surface**", lambda route: route.fulfill(content_type="text/html", body=SURFACE_PAGE))

    with browser_page(api, setup=setup) as page:
        page.wait_for_selector(".site-surface[data-status=ready]", timeout=8000)
        frame = page.frame(url=lambda url: url.startswith(SITE + "/app-surface"))
        page.click("#account-menu-toggle")
        page.wait_for_selector(".account-menu[data-state=open]")
        page.mouse.click(700, 400)
        page.wait_for_timeout(300)
        check(page.locator(".account-menu").count() == 0, "щелчок во фрейме сайта закрывает меню лимитов")
        frame.evaluate("parentPost({type: 'key', key: 'Escape'})")
        page.wait_for_timeout(200)
        check(page.evaluate("document.activeElement?.closest('.sidebar-panel') !== null"), "Esc со страницы сайта уводит в меню")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_first_run_questions_and_missing_folder():
    """При входе только вопрос про чужие данные, про телефон - у первой сессии; у проекта без папки есть пометка и кнопки."""
    api = development_api()
    answers = []
    api.projects[0]["exists"] = False

    def local_data(method, path, body, query):
        if method == "POST":
            answers.append(("data", body))
        return {"ask": not answers, "chats": 3}

    def remote(method, path, body, query):
        if method == "PUT":
            answers.append(("remote", body))
        return {"enabled": False, "asked": False, "state": "off", "shared": {}}

    created = []

    def new_chat(method, path, body, query):
        if method == "POST":
            created.append(body)
        return {"id": 50, "title": "Новый чат", "mode": "code", "model": "dokky-code", "project_id": None, "updated_at": "2026-10-17T11:00:00+00:00"} if method == "POST" else []

    api.extra["/api/local-data"] = local_data
    api.extra["/api/remote-control"] = remote
    api.extra["/api/chats"] = new_chat
    api.extra["/api/chats/50/messages"] = lambda m, p, b, q: []
    api.extra["/api/chats/50/turn"] = lambda m, p, b, q: {"active": False}
    api.extra["/api/chats/50/plan"] = lambda m, p, b, q: {"steps": [], "document": "", "turn_id": None}
    api.extra["/api/chats/50/changes"] = lambda m, p, b, q: []
    with browser_page(api) as page:
        page.route("**/api/chats/50/messages", lambda route: route.fulfill(status=200, content_type="text/event-stream", body=sse([("turn.completed", {"turn_id": 9})])) if route.request.method == "POST" else route.fallback())
        page.wait_for_selector("dialog[open]:has-text('Чьи это данные?')")
        check("3 чата" in page.locator("dialog[open]").inner_text(), "сколько чатов нашлось")
        page.click("dialog[open] button:has-text('Начать с чистого листа')")
        page.wait_for_function("!document.querySelector('dialog[open]')")
        check(answers == [("data", {"take": False})], f"при входе нет вопроса про телефон: {answers}")
        check(page.locator(".project-missing").first.inner_text() == "Папка не найдена", "папка проекта не найдена")
        page.wait_for_selector(".project-missing-actions button:has-text('Указать заново')", state="attached")
        # про доступ с телефона спрашивает первая сессия в режиме кода, сессия создаётся после ответа
        page.fill("#prompt", "Первая сессия")
        page.click("#send")
        page.wait_for_selector("dialog[open]:has-text('Доступ с телефона')")
        check(not created, "сессия создана раньше ответа")
        page.click("dialog[open] button:has-text('Отмена')")
        page.wait_for_function("!document.querySelector('dialog[open]')")
        page.wait_for_timeout(300)
        check(not created and page.input_value("#prompt") == "Первая сессия", "отмена оставляет текст в поле и ничего не отправляет")
        check(answers == [("data", {"take": False})], f"отмена не считается ответом: {answers}")
        page.click("#send")
        page.wait_for_selector("dialog[open]:has-text('Доступ с телефона')")
        page.click("dialog[open] button:has-text('Включить')")
        page.wait_for_function("!document.querySelector('dialog[open]')")
        check(answers[-1] == ("remote", {"enabled": True}), f"ответ ушёл на сервер: {answers}")
        page.wait_for_timeout(600)
        check(len(created) == 1, f"после ответа сессия создана один раз: {created}")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_git_search_palette():
    """Ветка, откат куска, коммит, отправка, поиск по чату и быстрый переход."""
    api = development_api()
    calls = []

    def record(name, value):
        def handler(m, p, b, q):
            calls.append((name, b))
            return value
        return handler

    api.extra["/api/projects/1/git"] = lambda m, p, b, q: {
        "repo": True, "branch": "dev", "head": "956779c", "branches": ["dev", "main", "release/1.0"],
        "files": [{"path": "backend/app.py", "status": "modified", "suggested": True}, {"path": ".env", "status": "new", "suggested": False}],
        "truncated": False, "remote": "origin", "remote_url": "git@github.com:me/app.git", "upstream": "dev", "ahead": 2, "behind": 0,
        "suggestion": "Чинит таймер",
    }
    api.extra["/api/projects/1/git/commit"] = record("commit", {"ok": True, "commit": "abc1234", "files": []})
    api.extra["/api/projects/1/git/push"] = record("push", {"ok": True, "branch": "dev", "remote": "origin", "target": "dev"})
    api.extra["/api/projects/1/git/switch"] = record("switch", {"ok": False, "error": "Переключение затёрло бы незакоммиченные правки: a.txt"})
    api.extra["/api/changes/5/rollback-hunk"] = record("hunk", {"rolled_back": False, "reason": "conflict", "error": "кусок не откатить, файл не тронут"})
    api.extra["/api/chats/1/messages/search"] = lambda m, p, b, q: {"messages": [1, 3], "total": 2}
    with browser_page(api) as page:
        page.wait_for_timeout(1200)
        open_chat(page)
        page.wait_for_timeout(400)
        # фокус в поиске веток: буквы не уходят в поле ввода
        page.click("#branch-button")
        page.wait_for_selector(".branch-search:focus")
        page.keyboard.type("rel")
        page.locator(".branch-list .menu-item", has_text="Создать ветку rel").wait_for()
        check(page.locator(".branch-list .menu-item").all_inner_texts() == ["release/1.0", "Создать ветку rel"], "поиск ветки")
        check(page.locator("#prompt").input_value() == "", "буквы ушли в поле ввода")
        page.locator(".branch-search").fill("main")
        page.keyboard.press("Enter")
        page.wait_for_timeout(300)
        check(page.locator(".toast", has_text="затёрло").count() == 1, "ошибка переключения видна")
        # откат куска и понятный отказ
        page.locator("#inspector-diff button").first.click()
        page.wait_for_timeout(400)
        page.locator(".change-file").first.click()
        page.wait_for_timeout(250)
        page.locator(".diff-line.hunk").first.hover()
        page.locator(".diff-hunk-revert").first.click()
        page.wait_for_timeout(300)
        check(page.locator(".toast", has_text="файл не тронут").count() == 1, "отказ отката виден")
        # за уведомлениями нет тёмной подложки: тень обрезалась бы по стопке
        check(page.evaluate("getComputedStyle(document.querySelector('.toast')).boxShadow") == "none", "тень уведомления")
        # коммит только отмеченных, сообщение предложено агентом
        check(page.locator(".git-commit-message").input_value() == "Чинит таймер", "сообщение от агента")
        page.get_by_role("button", name="Закоммитить").click()
        page.wait_for_timeout(300)
        check(("commit", {"message": "Чинит таймер", "paths": ["backend/app.py"]}) in calls, ".env не должен попасть в коммит")
        # отправка только после подтверждения
        page.get_by_role("button", name="Отправить ↑2").click()
        page.wait_for_timeout(300)
        check(not [call for call in calls if call[0] == "push"], "отправка без подтверждения")
        check("origin" in page.locator("dialog[open]").last.inner_text(), "куда отправится - видно")
        page.locator("dialog[open] button", has_text="Отправить").click()
        page.wait_for_timeout(400)
        check(("push", {"branch": "dev", "remote": "origin", "confirm": True}) in calls, "отправка после подтверждения")
        # поиск по чату
        page.evaluate("window.koddiMenu('chat-search')")
        page.wait_for_timeout(200)
        page.keyboard.type("таймер")
        page.wait_for_timeout(600)
        check(page.locator(".chat-search-count").inner_text() == "2 из 2", "счётчик поиска")
        check(page.evaluate("CSS.highlights.get('chat-search')?.size ?? 0") >= 1, "подсветка совпадений")
        page.keyboard.press("Escape")
        page.wait_for_timeout(150)
        check(page.locator(".chat-search").count() == 0 and page.evaluate("CSS.highlights.get('chat-search')?.size ?? 0") == 0, "поиск закрыт")
        # быстрый переход: фокус возвращается в поиск по чату после закрытия окна
        page.evaluate("window.koddiMenu('palette')")
        page.wait_for_timeout(300)
        page.keyboard.type("найти")
        page.wait_for_timeout(150)
        page.keyboard.press("Enter")
        page.wait_for_timeout(500)
        check(page.evaluate("document.activeElement.getAttribute('aria-label')") == "Найти в чате", "фокус после палитры")
        check(not page.errors, f"ошибки страницы: {page.errors}")
    check(not api.unexpected, f"лишние запросы: {api.unexpected}")


def scenario_choose_existing_folder():
    for existing in (False, True):
        api = development_api()
        changed = []

        def update(method, path, body, query):
            if method == "PATCH":
                changed.append(body)
            return {**api.local_chats[0], **(body or {})}

        folder = {"id": 3, "name": "new-folder", "path": "C:/Projects/new-folder"}
        api.extra["/api/chats/1"] = update
        api.extra["/api/projects"] = lambda m, p, b, q: folder if m == "POST" else api.projects
        with browser_page(api) as page:
            if existing:
                open_chat(page)
            else:
                page.wait_for_selector(".home-row:has-text('Создать проект')")
            page.click("#workspace-selector")
            page.click("dialog[open] [role=combobox]")
            page.wait_for_selector("[role=listbox]:visible [role=option]")
            options = page.locator("[role=listbox]:visible [role=option]").all_text_contents()
            check(options[0] == "Новый проект…" and options[1].startswith("Без проекта") and "demo-app" in options, str(options))
            page.click("[role=option]:has-text('Новый проект…')")
            page.fill("dialog[open] input", folder["path"])
            page.click("dialog[open] button:has-text('Открыть')")
            page.wait_for_selector("#workspace-selector:has-text('new-folder')")
            check(changed == ([{"project_id": 3}] if existing else []), str(changed))
            check(not page.errors, str(page.errors))


def scenario_home_light():
    """На новом экране работает один источник света, без WebGL остаётся мягкий фон."""
    api = development_api()
    api.settings["theme"] = "light"
    with browser_page(api, viewport=(780, 840)) as page:
        page.wait_for_selector(".home-brand")
        page.wait_for_function("""() => {
            const c = document.querySelector('.home-light');
            return (c && !c.hidden && c.width === Math.round(c.clientWidth * Math.min(devicePixelRatio, 1.25)))
                || !document.querySelector('.home-glow').hidden;
        }""")
        check(page.locator(".home-stage :is(.home-light,.home-glow):visible").count() == 1, "два слоя света")
        page.locator(".home-light,.home-glow:not([hidden])").wait_for(state="detached", timeout=5300)
        open_chat(page)
        check(page.locator(".home-light").count() == 0 and not page.errors, f"выход из нового чата: {page.errors}")

    without_gl = """
        const get = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function(kind, ...args) {
            return kind === 'webgl' ? null : get.call(this, kind, ...args);
        };
    """
    with browser_page(development_api(), init_script=without_gl) as page:
        page.wait_for_selector(".home-glow:visible")
        check(page.locator(".home-light").count() == 0 and not page.errors, f"без WebGL: {page.errors}")

    with browser_page(development_api(), setup=lambda p: p.emulate_media(reduced_motion="reduce")) as page:
        page.wait_for_selector(".home-brand")
        page.wait_for_timeout(900)
        check(page.locator(".home-light,.home-glow:visible").count() == 0, "анимация при уменьшенном движении")


def scenario_software_rendering():
    """Программный режим оставляет рабочими ввод и полосы прокрутки без WebGL на стартовом экране."""
    init = WINDOWS_INIT + """
        Object.defineProperty(navigator, 'userAgent', {value: navigator.userAgent + ' KoddiRender/software'});
        window.glAttempts = 0;
        const get = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function(kind, ...args) {
            if (kind.startsWith('webgl')) window.glAttempts++;
            return get.call(this, kind, ...args);
        };
    """
    with browser_page(development_api(), init_script=init) as page:
        page.wait_for_selector(".home-glow:visible")
        check(page.evaluate("window.glAttempts") == 0, "фоновая подсветка запустила WebGL на процессоре")
        check(page.locator(".composer-field").first.evaluate("n => getComputedStyle(n).backdropFilter === 'none'"),
              "программный режим размывает ленту под полем")
        open_chat(page)
        # Область добавлена после старта. Переполнение возникает при изменении текста без смены узла.
        thumbs = page.locator(".overlay-thumb").count()
        page.evaluate("""() => {
            const box = document.createElement('div');
            box.id = 'scroll-test';
            box.dataset.overlayScroll = '';
            box.style.cssText = 'position:fixed;top:0;width:120px;height:80px;overflow:auto';
            box.innerHTML = '<div class="table-scroll" style="overflow:auto;white-space:pre">1</div>';
            document.body.append(box);
            box.firstChild.style.height = '240px';
        }""")
        page.wait_for_function("n => document.querySelectorAll('.overlay-thumb').length === n + 1", arg=thumbs)
        page.evaluate("""() => {
            const box = document.querySelector('#scroll-test');
            box.firstChild.firstChild.data = 'wide '.repeat(60);
            box.scrollTop = 42;
        }""")
        page.wait_for_selector("#scroll-test [data-edge-fade]")
        page.wait_for_function("!!document.querySelector('.overlay-thumb.visible:not(.feed-thumb):not(.inspector-thumb)')")
        page.evaluate("document.querySelector('#scroll-test').remove()")
        page.wait_for_function("n => document.querySelectorAll('.overlay-thumb').length === n", arg=thumbs)
        page.fill("#prompt", "строка 1\nстрока 2")
        page.wait_for_selector('.composer-field[data-multiline="true"]')
        page.fill("#prompt", "короткая строка")
        page.wait_for_function("!document.querySelector('.composer-field[data-multiline=true]')")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_large_text_controls():
    """В минимальном окне с крупным шрифтом видны режимы, вкладки и текущая опция списка."""
    api = development_api()
    api.settings.update(text_size=20, theme="light", ui_motion="reduced", permission_profile="trusted", coding_reasoning_mode="expert")
    api.extra["/api/chats/1/coding-session"] = lambda *_: {"reasoning_mode": "expert", "version": 1}
    api.runs.append(dict(api.runs[1], id="t:6", asking=True, summary="Какую папку выбрать?"))
    with browser_page(api, viewport=(960, 640), init_script=WINDOWS_INIT) as page:
        page.wait_for_selector("#prompt")
        open_chat(page)
        bar = page.locator(".composer-toolbar")
        bar.locator(".select-trigger .expert-label").wait_for()
        check(bar.locator(".select-trigger > span").evaluate_all(
            "els => els.length === 2 && els.every(el => el.clientWidth && el.scrollWidth <= el.clientWidth + 1)"
        ), "подписи разрешений или режима не помещаются")
        check("demo-app" in bar.locator("#workspace-selector").get_attribute("title"), "нет подсказки с названием проекта")
        page.click("#connection-badge .account-name")
        size = page.locator('[data-setting="Размер текста"] .select-trigger')
        size.click()
        menu = page.locator(".select-menu")
        menu.wait_for()
        check(menu.locator('[aria-selected="true"] .select-check:visible').count() == 1, "нет отметки выбранной опции")
        for key, wanted in [(None, "20 px"), ("Home", "8 px"), ("End", "20 px"), ("ArrowDown", "8 px"), ("ArrowUp", "20 px")]:
            if key:
                page.keyboard.press(key)
            state = menu.evaluate("""el => {
                const b = el.getBoundingClientRect(), f = document.activeElement, r = f.getBoundingClientRect();
                return [f.textContent, el.contains(f) && r.top >= b.top && r.bottom <= b.bottom];
            }""")
            check(state == [wanted, True], f"фокус в списке после {key}: {state}")
        page.keyboard.press("Escape")
        check(size.evaluate("el => el === document.activeElement"), "фокус не вернулся в настройки")
        page.emulate_media(forced_colors="active")
        check(page.locator('.pref-widths [aria-pressed="true"]').evaluate(
            "el => getComputedStyle(el).backgroundColor !== getComputedStyle(el.parentElement).backgroundColor"
        ), "выбор ширины чата не виден")
        page.keyboard.press("Escape")
        toggle = page.locator("#right .pref-switch")
        toggle.wait_for()
        check(toggle.evaluate("""el => getComputedStyle(el).backgroundColor !== getComputedStyle(el, '::after').backgroundColor"""),
              "в контрастной теме пропал переключатель доступа")
        page.emulate_media(forced_colors="none")
        page.click('.side-tile[aria-label="Задачи"]')
        page.wait_for_selector(".task-card[data-status=waiting]")
        rows = page.locator(".task-tabs button").evaluate_all("els => Object.values(Object.groupBy(els, el => el.offsetTop)).map(r => r.length)")
        check(rows == [3, 3], f"вкладки задач при крупном тексте: {rows}")
        page.click('.side-tile[aria-label="Проекты"]')
        page.wait_for_selector(".project-row")
        check("2 проекта" in page.locator(".page-heading").inner_text().splitlines(), "склонение числа проектов")
        check(not page.errors, str(page.errors))


def scenario_selected_controls():
    """Выбранные кнопки сохраняют контраст при наведении, фокусе и смене выбора."""
    with browser_page(development_api(), init_script=WINDOWS_INIT) as page:
        page.click("#connection-badge .account-name")
        page.wait_for_selector(".pref-segment")

        def check_selected(button):
            button.hover()
            button.focus()
            colors = button.evaluate("""async el => {
                await Promise.all(el.getAnimations().map(a => a.finished));
                const style = getComputedStyle(el);
                return [style.color, style.backgroundColor];
            }""")
            check(colors[0] != colors[1] and colors[1] != "rgba(0, 0, 0, 0)",
                  f"не видно выбранной кнопки {button.get_attribute('aria-label') or button.inner_text()}: {colors}")

        for theme, label in [("dark", "Тёмное"), ("light", "Светлое")]:
            page.locator('[data-setting="Оформление"] button', has_text=label).click()
            page.wait_for_selector(f'html[data-theme="{theme}"]')
            for title in ("Шрифт интерфейса", "Отправка сообщения"):
                group = page.locator(f'[data-setting="{title}"] .pref-segment')
                check_selected(group.locator('[aria-pressed="true"]'))
                other = group.locator('[aria-pressed="false"]')
                text = other.inner_text()
                other.click()
                check_selected(group.get_by_role("button", name=text, exact=True))
        page.emulate_media(forced_colors="active")
        selected = page.locator('.pref-segment button[aria-pressed="true"]').first
        check_selected(selected)
        check(selected.evaluate("el => getComputedStyle(el).color !== getComputedStyle(el.parentElement.querySelector('[aria-pressed=false]')).color"),
              "в контрастной теме пропало выделение")
        page.keyboard.press("Escape")
        tile = page.locator('.side-tile[aria-label="Проекты"]')
        tile.click()
        page.wait_for_selector('.side-tile[aria-current="page"]')
        check_selected(tile)
        check(not page.errors, str(page.errors))


def scenario_windows_island():
    """В обычной теме Windows меню скруглено и при закрытии целиком уходит за край окна."""
    with browser_page(development_api(), viewport=(1100, 720), init_script=WINDOWS_INIT) as page:
        panel = page.locator(".sidebar-panel")
        panel.wait_for()
        page.wait_for_function("document.querySelector('.sidebar-panel').getBoundingClientRect().left === 8")
        check(page.locator(".composer-field").first.evaluate("n => getComputedStyle(n).backdropFilter.includes('blur(14px)')"), "нет размытия поля")
        radius = panel.evaluate("el => getComputedStyle(el).borderRadius")
        check(panel.evaluate("""node => {
            const css = getComputedStyle(node);
            return css.borderWidth === '0px' && css.boxShadow === 'none' && css.outlineStyle === 'none';
        }"""), "лишняя обводка меню")
        check(radius == "14px", f"скругление меню Windows: {radius}")
        page.locator("#toggle-left").click()
        page.wait_for_function("document.querySelector('.sidebar-panel').getBoundingClientRect().right <= 0")
        page.locator("#toggle-left").click()
        page.wait_for_function("document.querySelector('.sidebar-panel').getBoundingClientRect().left === 8")
        check(not page.errors, f"ошибки страницы: {page.errors}")


def scenario_island_menu_and_panels():
    """Меню стоит островом с ровным полем вокруг, строка проекта сворачивает его, «Настроить панель» идёт сразу за карточками."""
    with browser_page(development_api()) as page:
        page.wait_for_timeout(1200)
        open_chat(page)
        page.wait_for_timeout(900)
        box = page.locator(".sidebar-panel").bounding_box()
        height = page.evaluate("innerHeight")
        gaps = [box["x"], box["y"], height - box["y"] - box["height"]]
        check(min(gaps) >= 4 and max(gaps) - min(gaps) <= 1, f"остров меню: отступы {gaps}")
        row = page.locator(".project-toggle:has-text('demo-app')").first
        chats = page.locator(".chat-row").count()
        for wanted in ("false", "true"):
            row.locator(".project-name").click()
            page.wait_for_timeout(500)
            check(row.get_attribute("aria-expanded") == wanted, "название проекта сворачивает и разворачивает список")
        check(page.locator(".chat-row").count() == chats, "после двух нажатий список прежний")
        place = page.evaluate("""() => { const cards = [...document.querySelectorAll('.inspector-cards > *')].filter(n => n.getClientRects().length && !n.querySelector('.panel-setup-open') && !n.matches('.panel-setup-open'));
          const button = document.querySelector('.panel-setup-open').getBoundingClientRect(); return button.top - Math.max(...cards.map(n => n.getBoundingClientRect().bottom)); }""")
        check(-2 <= place <= 40, f"«Настроить панель» в {place}px от последней карточки")
        check(not page.errors, f"ошибки страницы: {page.errors}")


SCENARIOS = [
    scenario_cached_history,
    scenario_task_and_review_layout, scenario_browser_comparison, scenario_settings_project_retry,
    scenario_turn_result,
    scenario_home_light, scenario_software_rendering,
    scenario_windows_island, scenario_selected_controls, scenario_large_text_controls,
    scenario_island_menu_and_panels,
    scenario_choose_existing_folder,
    scenario_git_search_palette,
    scenario_update_notice, scenario_update_busy_agent,
    scenario_boot_and_open, scenario_send_stream, scenario_repeated_sends_do_not_leak, scenario_fast_correction, scenario_requests_queue_plan, scenario_agent_questions_and_diff_layout, scenario_permission_modes, scenario_compact_permissions, scenario_inspector, scenario_project_map, scenario_quality_card,
    scenario_settings_pages_library, scenario_cloud, scenario_history_anchor, scenario_cloud_send, scenario_search, scenario_attachments_and_mode,
    scenario_computer_thumbnail, scenario_live_stream, scenario_shell_stability, scenario_audit_items,
    scenario_sidebar_search_reorder, scenario_pin_and_expand, scenario_shell_rules, scenario_motion_rules, scenario_long_chat_list, scenario_tiles_library_media_auth, scenario_par_login, scenario_context_menu_rail_title, scenario_media_files_viewer, scenario_voice_segments, scenario_settings_overhaul, scenario_math_and_map, scenario_developer_access, scenario_optional_code_window, scenario_usage_hints, scenario_payment_states, scenario_subscription_sync, scenario_skills_menu_and_project_menu, scenario_tasks_automations_skills_pages,
    scenario_site_surface, scenario_first_run_questions_and_missing_folder, scenario_chat_without_project, scenario_keyboard_and_menus, scenario_nothing_sticks_out,
]


def main() -> int:
    only = sys.argv[1:]
    unknown = set(only) - {scenario.__name__ for scenario in SCENARIOS}
    if unknown:
        raise SystemExit(f"Unknown scenarios: {sorted(unknown)}")
    failed = 0
    for scenario in SCENARIOS:
        if only and scenario.__name__ not in only:
            continue
        try:
            scenario()
            print("OK  ", scenario.__name__)
        except Exception as error:  # noqa: BLE001
            failed += 1
            print("FAIL", scenario.__name__, "-", " ".join(str(error).split())[:400])
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
