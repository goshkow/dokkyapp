"""Эксперт, вложенные чаты и новость Code на локальных данных без вызова моделей."""
from __future__ import annotations

import os
from pathlib import Path

from smoke_next import gated_api, open_chat
from ui_testkit import browser_page


def capture(page, name: str):
    if folder := os.getenv("DOKKY_EXPERT_SCREENS"):
        page.wait_for_timeout(450)
        page.screenshot(path=Path(folder) / (name + ".png"))


def exercise():
    api, account = gated_api("ultra")
    api.settings.update(coding_reasoning_mode="max", inspector_order=["executors", "environment", "context"])
    api.local_chats[0].update(title="Возврат из фона", executors=[
        {"id": 11, "title": "Проверка таймера", "status": "completed", "parent_chat_id": 1},
        {"id": 12, "title": "Исправление запуска", "status": "completed", "parent_chat_id": 1},
        {"id": 13, "title": "Повторный запуск", "status": "completed", "parent_chat_id": 1},
    ])
    api.extra["/api/dokky/cloud/subscription"] = lambda *_: {**account.subscription(), "code_expert": "available"}
    api.extra["/api/dokky/cloud/code/news"] = lambda *_: {"news": {
        "revision": "expert1", "title": "В Докки Code появился Эксперт",
        "body": "На тарифах Ultra и Atlas доступен новый режим. Более мощная модель анализирует задачу, составляет план и проверяет результат. До трёх исполнителей могут одновременно писать код и запускать проверки. Выберите «Эксперт» в меню режимов у поля ввода.",
    }}
    original = api.extra["/api/chats/1/messages"]("", "", {}, {})
    original[0]["content"] = "Исправь зависание при возврате из фона"
    original[2].update(content="Исправил повторный запуск таймера в `app.py`. При возврате из фона приложение теперь использует один таймер.\n\nТест на повторный запуск прошёл.")
    original[2]["metadata"]["agent_role"] = "expert"
    api.extra["/api/chats/1/messages"] = lambda *_: original
    api.extra["/api/chats/1/coding-session"] = lambda *_: {"reasoning_mode": "expert", "version": 1}
    api.extra["/api/chats/11/messages"] = lambda *_: [
        {"id": 10, "role": "user", "content": "Проверь, откуда берутся повторные таймеры."},
        {"id": 11, "role": "assistant", "content": "Обработчик в `app.py` создаёт новый таймер при каждом возврате из фона. Старый остаётся активным."},
    ]
    with browser_page(api, viewport=(1250, 800)) as page:
        page.set_default_timeout(5000)
        page.wait_for_selector(".code-news[open]")
        capture(page, "news")
        page.click(".code-news-accept")
        open_chat(page, "Возврат из фона")
        page.click(".executor-toggle")
        assert page.locator(".executor-tree button").count() == 3
        page.click('#card-executors .card-head')
        page.wait_for_selector("#card-executors.open .executor-link")
        page.click("button[aria-label='Режим разработки']")
        page.wait_for_selector(".select-menu .expert-label")
        capture(page, "expert")
        page.keyboard.press("Escape")
        page.locator(".executor-tree button").first.click()
        page.wait_for_selector(".executor-transcript:has-text('Старый остаётся активным')")
        capture(page, "transcript")
        page.keyboard.press("Escape")
        page.wait_for_selector(".executor-chat", state="hidden")
        page.locator("#card-executors .executor-link").first.click()
        page.wait_for_selector(".executor-chat[open]")
        page.keyboard.press("Escape")
        page.reload()
        page.wait_for_timeout(900)
        assert not page.locator(".code-news[open]").count()
        assert not page.errors, page.errors


def check_locked():
    api, account = gated_api("super")
    api.extra["/api/dokky/cloud/subscription"] = lambda *_: {**account.subscription(), "code_expert": "plan"}
    api.extra["/api/dokky/cloud/code/news"] = lambda *_: {"news": None}
    api.settings.update(coding_reasoning_mode="light", theme="light")
    with browser_page(api, viewport=(900, 680)) as page:
        page.set_default_timeout(5000)
        page.click("button[aria-label='Режим разработки']")
        page.click(".select-menu [role=option]:has-text('Эксперт')")
        page.wait_for_selector("dialog[open]:has-text('Ultra или Atlas')")
        capture(page, "locked")
        assert "Light" in page.locator("button[aria-label='Режим разработки']").inner_text()
        page.click("dialog[open] button:has-text('Посмотреть тарифы')")
        page.wait_for_selector('[data-plan-tab="ultra"][aria-selected="true"]')
        assert not page.errors, page.errors


if __name__ == "__main__":
    exercise()
    check_locked()
