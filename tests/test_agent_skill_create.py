"""Навыки, созданные агентом, доступны только своему аккаунту и не заменяют прежние."""

import json
import sqlite3
from pathlib import Path

import pytest

import koddi.storage.db as storage
from koddi.skills import create_skill, list_skills, skill_block
from koddi.skills.selector import load, search
from koddi.skills.service import set_skill_enabled
from koddi.tools.runner import ToolRunner
from koddi.tools.schemas import tool_schemas_for_mode


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setattr(storage, "DB_PATH", tmp_path / "skills.sqlite3")
    storage.init_db()
    monkeypatch.setattr("koddi.policy.grants.permission_profile", lambda project_id=None, **_: "full")
    owner = ["first"]
    monkeypatch.setattr("koddi.policy.account.local_owner", lambda: owner[0])
    return tmp_path, owner


def test_agent_creates_searches_and_loads_skill(env):
    root, owner = env
    runner = ToolRunner(root)
    args = {"name": "Точные вопросы", "description": "Помогает писать вопросы ясно",
            "workflow": {"instructions": "Уточни цель, задай один понятный вопрос и предложи варианты."}}
    assert "skill.create" in {x["function"]["name"] for x in tool_schemas_for_mode("development")}
    assert "skill.create" not in {x["function"]["name"] for x in tool_schemas_for_mode("plan")}
    result = runner.run("skill.create", args)
    assert result["ok"] and result["skill"]["name"] == args["name"]
    assert runner.run("skill.search", {"query": "вопросы"})["skills"][0]["name"] == args["name"]
    assert load(args["name"], project_id=None, owner=owner[0], root=root)["instructions"] == args["workflow"]["instructions"]
    assert args["workflow"]["instructions"] in skill_block([result["skill"]["id"]])[0]
    assert runner.run("skill.create", args)["ok"] is False
    assert len([item for item in list_skills() if item["name"] == args["name"]]) == 1
    assert not runner.run("skill.create", {**args, "name": "Пустой", "workflow": {"instructions": " "}})["ok"]
    assert not runner.run("skill.create", {**args, "name": "Скрипт", "workflow": {"instructions": "да", "command": "bad"}})["ok"]
    assert not runner.run("skill.create", {**args, "name": "Секрет", "workflow": {"instructions": "password=unsafe"}})["ok"]


def test_new_skills_are_isolated_between_accounts(env):
    root, owner = env
    first = create_skill("Свой навык", "личное", {"instructions": "private first"})
    owner[0] = "second"
    assert first["id"] not in {item["id"] for item in list_skills()}
    assert not load("Свой навык", project_id=None, owner=owner[0], root=root)["ok"]
    assert search("личное", project_id=None, owner=owner[0], root=root)["total"] == 0
    with pytest.raises(ValueError):
        skill_block([first["id"]])
    second = create_skill("Свой навык", "другой", {"instructions": "private second"})
    assert first["id"] != second["id"]
    set_skill_enabled(second["id"], False)
    assert not load("Свой навык", project_id=None, owner=owner[0], root=root)["ok"]
    owner[0] = "first"
    assert load("Свой навык", project_id=None, owner=owner[0], root=root)["instructions"] == "private first"
    with pytest.raises(ValueError):
        create_skill("Чужой", "", {}, skill_id=second["id"])


def test_legacy_skills_keep_identity_without_being_assigned_to_an_account(env):
    root, owner = env
    with storage.db() as conn:
        conn.execute("INSERT INTO skills(owner_id, name, workflow_json) VALUES ('__legacy__', 'Старый', ?)",
                     (json.dumps({"instructions": "сохранён"}, ensure_ascii=False),))
    assert load("Старый", project_id=None, owner=owner[0], root=root)["instructions"] == "сохранён"
    owner[0] = "second"
    assert load("Старый", project_id=None, owner=owner[0], root=root)["instructions"] == "сохранён"
    with storage.db() as conn:
        assert conn.execute("SELECT owner_id FROM skills WHERE name='Старый'").fetchone()[0] == "__legacy__"


def test_migration_preserves_legacy_and_builtin_rows(tmp_path):
    migrations = Path(storage.__file__).with_name("migrations")
    with sqlite3.connect(tmp_path / "old.sqlite3") as conn:
        conn.executescript((migrations / "0001_initial.sql").read_text(encoding="utf-8"))
        conn.execute("INSERT INTO skills(id, name, workflow_json) VALUES (10, 'Свой', ?)",
                     (json.dumps({"instructions": "старый текст"}, ensure_ascii=False),))
        conn.execute("INSERT INTO skills(id, name, workflow_json) VALUES (11, 'Встроенный', ?)",
                     (json.dumps({"builtin": True, "instructions": "каталог"}, ensure_ascii=False),))
        conn.commit()
        conn.executescript((migrations / "0034_skill_owners.sql").read_text(encoding="utf-8"))
        assert conn.execute("SELECT id, owner_id FROM skills ORDER BY id").fetchall() == [(10, "__legacy__"), (11, "")]
        assert json.loads(conn.execute("SELECT workflow_json FROM skills WHERE id=10").fetchone()[0])["instructions"] == "старый текст"


def test_creation_respects_read_only_and_confirmation(env, monkeypatch):
    root, _ = env
    args = {"name": "Вопросы", "description": "Помогает спрашивать", "workflow": {"instructions": "Сначала уточни цель"}}
    monkeypatch.setattr("koddi.policy.grants.permission_profile", lambda project_id=None, **_: "read-only")
    assert not ToolRunner(root).run("skill.create", args)["ok"]
    monkeypatch.setattr("koddi.policy.grants.permission_profile", lambda project_id=None, **_: "ask")
    pending = ToolRunner(root).run("skill.create", args)
    assert pending.get("approval_required")
    assert "Вопросы" not in {item["name"] for item in list_skills()}
    assert ToolRunner(root).run("skill.create", args, approved=True)["ok"]
