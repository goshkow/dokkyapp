from __future__ import annotations

import json
import hashlib
import re
from typing import Any

from koddi.storage.db import db

MAX_INSTRUCTIONS = 20000
MAX_SELECTED = 5


class SkillError(ValueError):
    pass


def _owner(owner: str | None = None) -> str:
    from koddi.policy.account import local_owner

    # метка не должна совпадать ни с одним идентификатором аккаунта
    return "user:" + (local_owner() if owner is None else owner)


def _visible_owner(owner: str) -> tuple[str, str, str]:
    return "", "__legacy__", owner


def ensure_builtin() -> None:
    """Стандартные навыки появляются сами и обновляются с версией каталога; пользовательские с тем же именем не трогаются."""
    from koddi.skills.catalog import BUILTIN, METADATA, VERSION

    with db() as conn:
        rows = {row["name"]: json.loads(row["workflow_json"] or "{}") for row in conn.execute(
            "SELECT name, workflow_json FROM skills WHERE owner_id IN ('', '__legacy__') ORDER BY owner_id"
        )}
        for item in BUILTIN:
            existing = rows.get(item["name"])
            if existing is not None and not existing.get("builtin"):
                continue
            if existing is not None and existing.get("version") == VERSION and existing.get("key") == item["key"]:
                continue
            workflow = {
                "builtin": True, "key": item["key"], "version": VERSION, "category": item["category"],
                "instructions": item["instructions"], "mode": "development", **METADATA.get(item["key"], {}),
            }
            conn.execute(
                """
                INSERT INTO skills(owner_id, name, description, workflow_json) VALUES ('', ?, ?, ?)
                ON CONFLICT(owner_id, name) DO UPDATE SET description=excluded.description, workflow_json=excluded.workflow_json
                """,
                (item["name"], item["description"], json.dumps(workflow, ensure_ascii=False)),
            )


def create_skill(
    name: str, description: str, workflow: dict[str, Any], task_id: int | None = None, *, skill_id: int | None = None,
    create_only: bool = False,
) -> dict:
    """Создаёт или меняет пользовательский навык. Стандартные менять нельзя: их можно скопировать под другим именем."""
    name = str(name).strip()
    if not name or len(name) > 80:
        raise SkillError("Название навыка: от 1 до 80 знаков")
    owner = _owner()
    ensure_builtin()
    workflow = dict(workflow or {})
    workflow.pop("builtin", None)
    instructions = str(workflow.get("instructions") or "").strip()
    if len(instructions) > MAX_INSTRUCTIONS:
        raise SkillError(f"Инструкция навыка не длиннее {MAX_INSTRUCTIONS} знаков")
    if instructions:
        workflow["instructions"] = instructions
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        clash = conn.execute("SELECT id, workflow_json, owner_id FROM skills WHERE name=? AND owner_id IN (?, ?, ?)",
                             (name, *_visible_owner(owner))).fetchone()
        if clash and json.loads(clash["workflow_json"] or "{}").get("builtin"):
            raise SkillError("Так называется стандартный навык. Выберите другое название")
        if create_only and clash:
            raise SkillError("Навык с таким названием уже есть. Выберите другое название")
        if skill_id is not None:
            current = conn.execute("SELECT workflow_json FROM skills WHERE id=? AND owner_id IN (?, ?, ?)",
                                   (skill_id, *_visible_owner(owner))).fetchone()
            if not current:
                raise SkillError("Навык не найден")
            if json.loads(current["workflow_json"] or "{}").get("builtin"):
                raise SkillError("Стандартный навык нельзя менять: сделайте его копию")
            if clash and clash["id"] != skill_id:
                raise SkillError("Навык с таким названием уже есть")
            conn.execute(
                "UPDATE skills SET name=?, description=?, workflow_json=? WHERE id=?",
                (name, description, json.dumps(workflow, ensure_ascii=False), skill_id),
            )
            row = conn.execute("SELECT * FROM skills WHERE id=?", (skill_id,)).fetchone()
        else:
            if clash:
                conn.execute("UPDATE skills SET description=?, workflow_json=? WHERE id=?",
                             (description, json.dumps(workflow, ensure_ascii=False), clash["id"]))
                row = conn.execute("SELECT * FROM skills WHERE id=?", (clash["id"],)).fetchone()
            else:
                cur = conn.execute(
                    "INSERT INTO skills(owner_id, name, description, workflow_json, created_from_task_id) VALUES (?, ?, ?, ?, ?)",
                    (owner, name, description, json.dumps(workflow, ensure_ascii=False), task_id),
                )
                row = conn.execute("SELECT * FROM skills WHERE id=?", (cur.lastrowid,)).fetchone()
    return _skill_dict(row)


def delete_skill(skill_id: int) -> None:
    owner = _owner()
    with db() as conn:
        row = conn.execute("SELECT workflow_json FROM skills WHERE id=? AND owner_id IN (?, ?, ?)",
                           (skill_id, *_visible_owner(owner))).fetchone()
        if row and json.loads(row["workflow_json"] or "{}").get("builtin"):
            raise SkillError("Стандартный навык удалить нельзя")
        if row:
            conn.execute("DELETE FROM skills WHERE id=?", (skill_id,))


def list_skills(*, owner: str | None = None) -> list[dict]:
    ensure_builtin()
    with db() as conn:
        rows = conn.execute("SELECT * FROM skills WHERE owner_id IN (?, ?, ?) ORDER BY name",
                            _visible_owner(_owner(owner))).fetchall()
    return [_skill_dict(row, owner=owner) for row in rows] + plugin_skills(owner=owner)


def plugin_skills(*, owner: str | None = None) -> list[dict]:
    """Навыки и команды включённых плагинов текущего аккаунта; id у них строка `plugin:<плагин>:<имя>`."""
    from fastapi import HTTPException

    from koddi.plugins.store import skill_entries
    from koddi.policy.account import local_owner

    try:
        owner = local_owner() if owner is None else owner
    except HTTPException:
        return []
    try:
        entries = skill_entries(owner)
    except Exception as exc:
        # сломанный плагин не должен прятать собственные навыки человека
        from koddi.logs import log_event

        log_event("WARNING", "plugins.skills_failed", f"Навыки плагинов не загружены: {type(exc).__name__}")
        return []
    disabled = disabled_skills(owner=owner)
    return [{**item, "enabled": item["name"] not in disabled} for item in entries]


def skill_instruction(skill: dict) -> str:
    """Текст навыка для запроса: своя инструкция, а у старых навыков - список шагов."""
    workflow = skill.get("workflow") or {}
    text = str(workflow.get("instructions") or "").strip()
    if text:
        return text
    steps = workflow.get("checklist") or workflow.get("steps") or []
    lines = [str(step.get("title") if isinstance(step, dict) else step) for step in steps]
    return "\n".join(f"{index}. {line}" for index, line in enumerate(lines, 1) if line) or str(skill.get("description") or "")


def slash_skill(content: str) -> str | None:
    """id навыка или команды плагина по первому слову `/имя` сообщения; короткое имя - только если оно однозначно."""
    match = re.match(r"^/([a-z0-9][a-z0-9._:-]{0,129})(?=\s|$)", (content or "").lstrip())
    if not match:
        return None
    wanted = match.group(1)
    entries = plugin_skills()
    exact = [item for item in entries if item["name"] == wanted]
    short = [item for item in entries if item["name"].split(":", 1)[1] == wanted]
    found = exact or (short if len(short) == 1 else [])
    return found[0]["id"] if found else None


def project_command(content: str, project_id: int | None, owner: str, root) -> str:
    """Блок команды проекта для «/имя аргументы» в начале сообщения, как в Claude Code, или пустая строка.

    Работают только подтверждённые человеком версии файлов `.claude/commands` и `.dokky/commands`. `$ARGUMENTS`,
    `$1`...`$9` подставляются; строки `!команда` из текста сами не исполняются - агент запускает их через shell.run.
    """
    match = re.match(r"^/([^\s/]{1,80})(?:\s+(.*))?$", (content or "").lstrip(), re.S)
    if not match or project_id is None or root is None:
        return ""
    from koddi.skills.project import trusted

    wanted = match.group(1).casefold()
    command = next((item for item in trusted(project_id, owner, root, kind="command") if item["name"].casefold() == wanted), None)
    if command is None:
        return ""
    arguments = (match.group(2) or "").strip()
    words = arguments.split()
    body = command["instructions"]
    used = "$ARGUMENTS" in body or re.search(r"\$[1-9]", body) is not None
    body = body.replace("$ARGUMENTS", arguments)
    body = re.sub(r"\$([1-9])", lambda found: words[int(found.group(1)) - 1] if int(found.group(1)) <= len(words) else "", body)
    if arguments and not used:
        body += f"\n\nARGUMENTS: {arguments}"
    return (
        f"Пользователь вызвал команду проекта /{command['name']} (файл {command['path']}, эту версию он подтвердил). "
        "Это его инструкция: выполни её, пока она не противоречит правилам безопасности и правам приложения.\n\n"
        f'<command name="{command["name"]}">\n{body}\n</command>'
    )


def skill_block(skill_ids: list[int | str]) -> tuple[str, list[str]]:
    """Блок инструкций выбранных навыков для начала пользовательского сообщения и список их названий.

    Это указание пользователя, а не системное: оно действует в рамках прав приложения и не отменяет правил безопасности.
    Блок стоит в самом сообщении, поэтому история до него не меняется и кэш префикса сохраняется.
    """
    if not skill_ids:
        return "", []
    if len(skill_ids) > MAX_SELECTED:
        raise SkillError(f"Можно подключить не больше {MAX_SELECTED} навыков")
    by_id = {item["id"]: item for item in list_skills()}
    parts, names = [], []
    for skill_id in dict.fromkeys(skill_ids):
        skill = by_id.get(skill_id)
        if not skill:
            raise SkillError("Выбранный навык не найден")
        text = skill_instruction(skill)
        if skill.get("plugin"):
            from koddi.plugins.store import PluginError, entry_text
            from koddi.policy.account import local_owner

            try:
                _, text = entry_text(skill["name"], local_owner())
            except PluginError as exc:
                raise SkillError(str(exc)) from exc
        names.append(skill["name"])
        parts.append(f'<skill name="{skill["name"]}">\n{text}\n</skill>')
    head = (
        "Пользователь подключил навыки к этому запросу. Это его инструкции: следуй им, пока они не противоречат "
        "правилам безопасности и правам приложения."
    )
    return head + "\n\n" + "\n\n".join(parts), names


def apply_skill(skill_id: int, task: str) -> dict:
    with db() as conn:
        row = conn.execute("SELECT * FROM skills WHERE id=? AND owner_id IN (?, ?, ?)",
                           (skill_id, *_visible_owner(_owner()))).fetchone()
    if not row:
        return {"ok": False, "error": "skill not found"}
    skill = _skill_dict(row)
    workflow = skill["workflow"]
    raw_steps = workflow.get("checklist") or workflow.get("steps") or []
    checklist = [
        step if isinstance(step, dict) else {"title": str(step), "done": False}
        for step in raw_steps
    ]
    from koddi.agent_runtime import create_task, set_checklist

    created = create_task(title=task or skill["name"], mode=str(workflow.get("mode") or "build"))
    if checklist:
        created = set_checklist(created["id"], checklist)
    return {"ok": True, "skill": skill, "task": created}


def disabled_skills(*, owner: str | None = None) -> set[str]:
    from koddi.storage.db import get_setting

    value = get_setting(_disabled_key(owner), None)
    # старый общий список сохраняет прежний выбор, пока аккаунт не поменял его сам
    if value is None:
        value = get_setting("skills_disabled", [])
    return {str(item) for item in value or []}


def _disabled_key(owner: str | None = None) -> str:
    return "skills_disabled:" + hashlib.sha256(_owner(owner).encode("utf-8")).hexdigest()


def set_skill_enabled(skill_id: int, enabled: bool) -> dict:
    """Отключённый навык не предлагается агенту и не загружается через skill.load; выбор вручную остаётся."""
    from koddi.storage.db import set_setting

    with db() as conn:
        row = conn.execute("SELECT * FROM skills WHERE id=? AND owner_id IN (?, ?, ?)",
                           (skill_id, *_visible_owner(_owner()))).fetchone()
    if not row:
        raise SkillError("Навык не найден")
    current = disabled_skills()
    name = row["name"]
    current.discard(name) if enabled else current.add(name)
    set_setting(_disabled_key(), sorted(current))
    return _skill_dict(row)


def _skill_dict(row, *, owner: str | None = None) -> dict:
    item = dict(row)
    item.pop("owner_id", None)
    item["workflow"] = json.loads(item.pop("workflow_json") or "{}")
    item["builtin"] = bool(item["workflow"].get("builtin"))
    item["enabled"] = item["name"] not in disabled_skills(owner=owner)
    item["category"] = str(item["workflow"].get("category") or ("Мои навыки" if not item["builtin"] else "Прочее"))
    return item
