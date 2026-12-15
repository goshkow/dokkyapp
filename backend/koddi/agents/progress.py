from __future__ import annotations

import hashlib
import json
import re
from collections import OrderedDict


def resumes_plan(request: str) -> bool:
    """История остаётся в контексте. Автоматически требуем старые шаги только при продолжении."""
    text = " ".join(request.casefold().split()).strip(" .!")
    return bool(re.match(
        r"^(?:(?:да|ок|хорошо|пожалуйста|теперь|please|yes)[, ]+)*"
        r"(?:продолж(?:и|ай)(?:$|[ ,]+(?:работу|задачу|план|с того|по плану|дальше|пожалуйста)\b)"
        r"|(?:доделай|закончи|заверши)(?:$| (?:цель|задачу|работу|план|начатое)\b)"
        r"|(?:реализуй|выполни) (?:этот |согласованный )?план\b"
        r"|(?:continue|resume)(?:$| (?:the |our )?(?:work|task|plan|from|where|please)\b)"
        r"|implement the following user-approved plan\b|the previous step was interrupted by a temporary error)",
        text,
    ))


def plan_error(steps: list[dict]) -> str | None:
    titles = [" ".join(step["title"].split()).casefold() for step in steps]
    if not titles or not all(titles) or len(titles) != len(set(titles)):
        return "Передайте непустой план. У каждого шага должно быть своё непустое название."
    if sum(step["status"] == "running" for step in steps) > 1:
        return "Отметьте running только у текущего шага. Остальные оставьте pending."
    return None


def remaining_steps(plan: list[dict]) -> list[str]:
    return [step["title"][:180] for status in ("running", "pending")
            for step in plan if step.get("status") == status][:3]


class FailureTracker:
    """Повторные ошибки одной операции; успешные опросы не считаются зацикливанием."""

    def __init__(self, threshold: int = 3):
        self.threshold = threshold
        self.failures: OrderedDict[str, int] = OrderedDict()

    @staticmethod
    def key(name: str, arguments: dict) -> str:
        return hashlib.sha256(
            json.dumps([name, arguments], sort_keys=True, ensure_ascii=False).encode()
        ).hexdigest()

    def needs_approval(self, name: str, arguments: dict) -> bool:
        return self.failures.get(self.key(name, arguments), 0) >= self.threshold

    def record(self, name: str, arguments: dict, result: dict) -> int:
        key = self.key(name, arguments)
        if result.get("ok") is not False:
            if result.get("change_set_id") or name in {
                "shell.run",
                "git.checkout",
                "devserver.start",
            }:
                self.failures.clear()
            else:
                self.failures.pop(key, None)
        elif not result.get("approval_required") and not result.get("cancelled"):
            self.failures[key] = self.failures.get(key, 0) + 1
            self.failures.move_to_end(key)
            while len(self.failures) > 128:
                self.failures.popitem(last=False)
            return self.failures[key]
        return 0

    def reset(self, name: str, arguments: dict) -> None:
        self.failures.pop(self.key(name, arguments), None)


def local_title(text: str) -> str:
    from koddi.logs.service import redact

    line = next(
        (line.strip().lstrip("# ") for line in text.splitlines() if line.strip()), "Новая задача"
    )
    return " ".join(redact(line).split())[:72] or "Новая задача"


TITLE_CHARS = 300


def title_source(text: str) -> str:
    """Начало сообщения для названия чата: первые предложения, без хвоста вставленного лога или договора."""
    head = " ".join(text.split())
    if len(head) <= TITLE_CHARS:
        return head
    head = head[:TITLE_CHARS]
    ends = [head.rfind(mark) for mark in (". ", "! ", "? ")]
    # обрываем на конце предложения, а если оно длинное - на границе слова
    if max(ends) >= 40:
        return head[: max(ends) + 1]
    return head.rsplit(" ", 1)[0]


def progress_text(progress: dict) -> str:
    """Подпись действия, которое модель ещё пишет: «Правлю файл · templates/landing.html», без полного пути."""
    from koddi.remote_control.mirror import title

    name = str(progress.get("name") or "")
    if not name:
        return "Подготавливаю действие…"
    text = title(name, str(progress.get("display_name") or ""))
    path = progress.get("path")
    if isinstance(path, str) and path.strip():
        tail = "/".join(part for part in path.replace("\\", "/").split("/") if part)
        tail = "/".join(tail.split("/")[-2:])
        text = f"{text} · {tail[-60:]}"
    return text
