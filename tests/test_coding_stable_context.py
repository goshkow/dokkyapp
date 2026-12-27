"""Стабильный контекст coding-сессии; все ответы и сессии локальные тестовые."""

import json
import os
import subprocess
import sys
from copy import deepcopy
from pathlib import Path

import pytest

import koddi.agents.orchestrator as agent
import koddi.storage.db as storage
from koddi.agents.compaction import SUMMARY_PROMPT, context_limit, context_size, needs_compaction
from koddi.agents.history import CHECKPOINT, compacted_messages, initial_instructions
from koddi.agents.prompts import (
    CONTEXT_PREFIX,
    coding_context_update,
    compose_coding_context,
    compose_coding_system_prompt,
)
from koddi.dokky import coding
from koddi.remote.client import RemoteAIError
from koddi.tools import output_store
from koddi.tools.runner import tool_output_excerpt


def wire(messages):
    result = deepcopy(messages)
    for message in result:
        for call in message.get("tool_calls", []):
            call["function"]["name"] = call["function"]["name"].replace(".", "__")
    return result


@pytest.fixture
def context(tmp_path, monkeypatch):
    monkeypatch.setattr(storage, "DB_PATH", tmp_path / "stable.sqlite3")
    storage.init_db()
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    (workspace / "AGENTS.md").write_text("PROJECT RULE ONE", encoding="utf-8")
    with storage.db() as conn:
        chat = conn.execute("INSERT INTO chats(title,mode) VALUES ('Stable','development')").lastrowid
        conn.execute("INSERT INTO messages(chat_id,role,content) VALUES (?,'user','Earlier')", (chat,))
    value = {
        "session": {"id": "cs_" + "d" * 24, "history": {"length": 0, "hash": ""}},
        "messages": [], "tools": [], "history": None,
    }
    state = {"chat": chat, "workspace": workspace, "canonical": value, "ensures": 0, "memory": []}

    async def ensure(_chat):
        assert _chat == chat
        state["ensures"] += 1
        return value

    async def discover():
        return [], {}, []

    monkeypatch.setattr(coding, "ensure", ensure)
    monkeypatch.setattr(coding, "load", lambda _: value)
    monkeypatch.setattr(coding, "pending", lambda _: None)
    monkeypatch.setattr(agent, "discover_agent_tools", discover)
    monkeypatch.setattr(agent, "retrieve_memory", lambda *_: state["memory"])
    monkeypatch.setattr(agent, "remote_config", lambda: {"provider": "dokky", "model": "dokky-code", "context_tokens": 200000})
    state['transitions'] = []

    async def transition(_chat, **kwargs):
        from koddi.dokky.context import recent_tail

        state['transitions'].append(deepcopy(value))
        yield {'event':'context.compacting', 'text':'Сжимаю контекст…'}
        value['messages'] = [value['messages'][0], {'role':'user','content':'Verified work checkpoint'}, *recent_tail(value['messages'])]
        value['session']['id'] = 'cs_' + 'f' * 24
        value['history'] = None
        with storage.db() as conn:
            value['session']['journal_rebase_after'] = conn.execute('SELECT MAX(id) FROM agent_history').fetchone()[0]
        yield {'event':'context.compacted', 'text':'Контекст сжат'}

    monkeypatch.setattr('koddi.dokky.context.transition', transition)
    return state


class Model:
    config = {"provider": "dokky", "model": "dokky-code", "context_tokens": 200000}

    def __init__(self, context, replies):
        self.state = context
        self.replies = iter(replies)
        self.requests = []
        self.summaries = []

    async def stream(self, **request):
        if request["messages"][0]["content"] == SUMMARY_PROMPT:
            self.summaries.append(deepcopy(request))
            yield {"content": "Verified work retained. Inspect current files before repeating an uncertain action.", "finish_reason": "stop"}
            return
        self.requests.append(deepcopy(request))
        reply = next(self.replies)
        if isinstance(reply, Exception):
            raise reply
        assistant = {"role": "assistant", "content": reply.get("content") or None}
        if "tool_call" in reply:
            call = reply["tool_call"]
            assistant["tool_calls"] = [{"id": call["id"], "type": "function", "function": {
                "name": call["name"], "arguments": call["arguments"],
            }}]
        value = self.state["canonical"]
        value["messages"] = wire(request["messages"] + [assistant])
        value["tools"] = deepcopy(request["tools"])
        for tool in value["tools"]:
            tool["function"]["name"] = tool["function"]["name"].replace(".", "__")
        value["history"] = {"length": len(value["messages"]), "hash": f"test-{len(self.requests)}"}
        yield deepcopy(reply)


async def run(context, model, task="Настоящая задача", **kwargs):
    return [event async for event in agent.AgentOrchestrator(model).run(
        chat_id=context["chat"], project_id=None, workspace=context["workspace"],
        user_message=task, **kwargs,
    )]


def final(text="Проверено."):
    return {"content": text, "finish_reason": "stop"}


def records(context):
    with storage.db() as conn:
        return [json.loads(row[0]) for row in conn.execute(
            "SELECT payload_json FROM agent_history WHERE chat_id=? ORDER BY id", (context["chat"],)
        )]


def seed(context, messages):
    value = context["canonical"]
    value["messages"] = deepcopy(messages)
    value["history"] = {"length": len(messages), "hash": "initial"}
    with storage.db() as conn:
        conn.executemany("INSERT INTO agent_history(chat_id,payload_json) VALUES (?,?)", [
            (context["chat"], json.dumps(message, ensure_ascii=False)) for message in messages
        ])


def test_system_is_complete_stable_and_has_no_runtime_data(context):
    system = compose_coding_system_prompt()
    first = compose_coding_context(mode="development", workspace=context["workspace"], project_id=None)
    (context["workspace"] / "AGENTS.md").write_text("CHANGED PROJECT RULE", encoding="utf-8")
    storage.set_setting("context_budget", "large")
    second = compose_coding_context(mode="review", workspace=context["workspace"], project_id=None)
    assert compose_coding_system_prompt() == system
    assert str(context["workspace"]) not in system and "PROJECT RULE" not in system
    assert "Plan mode" in system and "Development mode" in system
    assert "native function" in system and "private reasoning" in system
    # наглядные блоки: модель знает детали конструктора, а карты не предлагаются
    assert "```dokky-view" in system and "dv-calc" in system and "<openui>" in system and "Map([MapPin(" in system
    assert first != second and "CHANGED PROJECT RULE" in second["content"]
    update = coding_context_update(second, [first])
    delta = json.loads(update["content"][len(CONTEXT_PREFIX):])
    assert delta["mode"] == "review" and "active_mode_instructions" in delta
    assert "workspace" not in delta
    assert coding_context_update(second, [first, update]) is None


def test_work_depth_catalog_is_in_system_and_active_depth_only_in_context(context):
    system = compose_coding_system_prompt()
    for name in ("Light: fast and precise", "Pro: thorough and researched", "Max: exhaustive"):
        assert name in system
    assert "Докки" in system and "You are Koddi" not in system and "Koddi uses" not in system
    light = compose_coding_context(mode="development", workspace=context["workspace"], project_id=None)
    deep = compose_coding_context(mode="development", workspace=context["workspace"], project_id=None, depth="max")
    assert json.loads(light["content"][len(CONTEXT_PREFIX):])["work_depth"] == "light"
    update = coding_context_update(deep, [light])
    # смена глубины доходит до модели одной дельтой, system и остальной снимок не меняются
    assert json.loads(update["content"][len(CONTEXT_PREFIX):]) == {"work_depth": "max"}
    forged = compose_coding_context(mode="development", workspace=context["workspace"], project_id=None, depth="ultra")
    assert json.loads(forged["content"][len(CONTEXT_PREFIX):])["work_depth"] == "light"


def test_turn_mode_follows_pending_switch_then_session_then_setting(context, monkeypatch):
    monkeypatch.setattr(coding, "load", lambda _chat: None)
    storage.set_setting("coding_reasoning_mode", "pro")
    assert coding.turn_mode(context["chat"]) == "pro"
    storage.set_setting("coding_reasoning_mode", "bogus")
    assert coding.turn_mode(context["chat"]) == "pro"
    monkeypatch.setattr(coding, "load", lambda _chat: {"session": {"reasoning_mode": "pro"}})
    assert coding.turn_mode(context["chat"]) == "pro"
    monkeypatch.setattr(coding, "load", lambda _chat: {"session": {"reasoning_mode": "pro", "pending_reasoning_mode": "max"}})
    assert coding.turn_mode(context["chat"]) == "max"


@pytest.mark.asyncio
async def test_two_turns_keep_system_tools_and_canonical_prefix_with_context_only_in_tail(context):
    model = Model(context, [final("Первая задача готова."), final("Вторая задача готова.")])
    assert "turn.completed" in (await run(context, model, "Первая задача"))[-1]
    first = deepcopy(context["canonical"]["messages"])
    (context["workspace"] / "AGENTS.md").write_text("PROJECT RULE TWO", encoding="utf-8")
    context["memory"] = [{"content": "Verified project memory"}]
    storage.set_setting("permission_profile", "read-only")
    assert "turn.completed" in (await run(context, model, "Вторая задача", mode="review"))[-1]
    before, after = model.requests
    assert after["messages"][:len(first)] == first
    assert before["tools"] == after["tools"]
    assert before["messages"][0] == after["messages"][0]
    assert sum(message["role"] == "system" for message in after["messages"]) == 1
    assert not any(message["role"] == "developer" for message in after["messages"])
    tail = after["messages"][len(first):]
    assert [message["role"] for message in tail] == ["user", "user"]
    data = json.loads(tail[0]["content"][len(CONTEXT_PREFIX):])
    assert data["mode"] == "review" and "PROJECT RULE TWO" in data["project_instructions"]
    assert data["memory"] == ["Verified project memory"]
    assert "workspace" not in data and "## Active mode" not in tail[0]["content"]
    assert tail[-1]["content"] == "Вторая задача"
    assert not any(record.get(CHECKPOINT) for record in records(context))


@pytest.mark.asyncio
async def test_new_chats_share_tool_order_despite_mcp_discovery_order(context, monkeypatch):
    with storage.db() as conn:
        chat = conn.execute("INSERT INTO chats(title,mode) VALUES ('Other','development')").lastrowid
        conn.execute("INSERT INTO messages(chat_id,role,content) VALUES (?,'user','Earlier')", (chat,))
    second = dict(context, chat=chat, canonical={
        "session": {"id": "cs_" + "e" * 24, "history": {"length": 0, "hash": ""}},
        "messages": [], "tools": [], "history": None,
    })
    states = {context["chat"]: context, chat: second}
    count = 0

    async def ensure(chat_id):
        return states[chat_id]["canonical"]

    async def discover():
        nonlocal count
        count += 1
        names = ["mcp_z", "mcp_a"] if count == 1 else ["mcp_a", "mcp_z"]
        return [{"type": "function", "function": {
            "name": name, "description": name,
            "parameters": {"type": "object", "properties": {}, "additionalProperties": False},
        }} for name in names], {name: ("test", name) for name in names}, []

    monkeypatch.setattr(coding, "ensure", ensure)
    monkeypatch.setattr(coding, "load", lambda chat_id: states[chat_id]["canonical"])
    monkeypatch.setattr(agent, "discover_agent_tools", discover)
    first_model, second_model = Model(context, [final()]), Model(second, [final()])
    assert "turn.completed" in (await run(context, first_model))[-1]
    assert "turn.completed" in (await run(second, second_model))[-1]
    first, other = first_model.requests[0], second_model.requests[0]
    assert first["tools"] == other["tools"]
    assert first["messages"][0] == other["messages"][0]
    names = [item["function"]["name"] for item in first["tools"]]
    assert names == sorted(names)


@pytest.mark.asyncio
async def test_existing_pinned_tool_order_is_not_resorted(context):
    source = agent.tool_schemas_for_mode("development")[:3]
    pinned = [{"type": item["type"], "function": deepcopy(item["function"])} for item in reversed(source)]
    for item in pinned:
        item["function"]["name"] = item["function"]["name"].replace(".", "__")
    context["canonical"]["tools"] = deepcopy(pinned)
    seed(context, [{"role": "system", "content": "Pinned policy"}, {"role": "assistant", "content": "Earlier result"}])
    model = Model(context, [final()])
    assert "turn.completed" in (await run(context, model))[-1]
    actual = deepcopy(model.requests[0]["tools"])
    for item in actual:
        item["function"]["name"] = item["function"]["name"].replace(".", "__")
    assert actual[:len(pinned)] == pinned
    assert {"skill__create", "task__background_start"} <= {item["function"]["name"] for item in actual}


@pytest.mark.asyncio
async def test_canonical_calls_results_and_legacy_empty_message_are_not_rewritten(context):
    prefix = [
        {"role": "system", "content": "Pinned old system"},
        {"role": "assistant", "content": None},
        {"role": "assistant", "content": None, "tool_calls": [{"id": "old", "type": "function", "function": {
            "name": "file__read", "arguments": '{  "path" : "old.py"  }',
        }}]},
        {"role": "tool", "tool_call_id": "old", "content": '{  "ok" : true, "output_file" : "old-reference" }'},
        {"role": "assistant", "content": "Previous result"},
    ]
    seed(context, prefix)
    model = Model(context, [final()])
    assert "turn.completed" in (await run(context, model))[-1]
    assert model.requests[0]["messages"][:len(prefix)] == prefix
    assert records(context)[:len(prefix)] == prefix
    assert not any(record.get("reason") == "protocol_repair" for record in records(context))


@pytest.mark.asyncio
@pytest.mark.parametrize("stale_checkpoint", [False, True])
async def test_recovered_journal_cutoff_does_not_replay_repeated_answers_or_conflicting_users(context, stale_checkpoint):
    server = [
        {"role": "user", "content": "U1"}, {"role": "assistant", "content": "Готово"},
        {"role": "user", "content": "U2"}, {"role": "assistant", "content": "Готово"},
    ]
    audit = [
        *server[:3], {"role": "assistant", "content": "Локальный ответ"},
        {"role": "user", "content": "U3"},
    ]
    if stale_checkpoint:
        audit.append({CHECKPOINT: 1, "reason": "compaction", "messages": [{"role": "user", "content": "U3"}],
                      "coding_base": {"session_id": context["canonical"]["session"]["id"],
                                      "history": {"length": len(server), "hash": "recovered"}}})
    seed(context, audit)
    value = context["canonical"]
    value.update(messages=deepcopy(server), history={"length": len(server), "hash": "recovered"})
    with storage.db() as conn:
        value["session"]["journal_rebase_after"] = conn.execute(
            "SELECT MAX(id) FROM agent_history WHERE chat_id=?", (context["chat"],)
        ).fetchone()[0]
    model = Model(context, [final(), final()])
    events = await run(context, model, "U4")
    assert "turn.completed" in events[-1]
    assert any("agent.warning" in event for event in events)
    sent = model.requests[0]["messages"]
    assert sent[:len(server)] == server
    assert [item["content"] for item in sent if item["role"] == "user" and not item["content"].startswith(CONTEXT_PREFIX)] == ["U1", "U2", "U4"]
    assert not any(item.get("content") in {"U3", "Локальный ответ"} for item in sent)
    assert records(context)[:len(audit)] == audit
    events = await run(context, model, "U5")
    assert "turn.completed" in events[-1]
    assert not any("agent.warning" in event for event in events)
    sent = model.requests[-1]["messages"]
    assert sum(item.get("content") == "U2" for item in sent) == 1
    assert sum(item.get("content") == "U4" for item in sent) == 1
    assert sum(item.get("content") == "U5" for item in sent) == 1
    assert not any(item.get("content") == "U3" for item in sent)


def test_actual_dokky_window_and_server_estimate_have_only_token_threshold():
    assert context_limit({"provider": "dokky"}) == 200000
    assert context_limit({"provider": "dokky", "context_tokens": 600000}) == 600000
    assert context_limit({"provider": "dokky", "context_tokens_limit": 120000}) == 120000
    assert context_limit({"context_tokens": 1000000}) == 600000
    short = [{"role": "assistant", "content": "x"}] * 3200
    assert not needs_compaction(short, [], {"provider": "dokky"})
    source = [{"role": "user", "content": "x" * 480000}]
    assert needs_compaction(source, [], {"provider": "dokky"})
    assert context_size(source, [], dokky=True) == len(json.dumps(source, ensure_ascii=False)) // 3 + len(json.dumps([])) // 3 + 2


@pytest.mark.asyncio
async def test_compaction_signals_exactly_next_stream_and_keeps_session_tools_and_audit(context):
    old = [
        {"role": "system", "content": "Pinned complete legacy policy"},
        {"role": "user", "content": "old evidence " * 45000},
        {"role": "assistant", "content": "Previous verified result"},
    ]
    seed(context, old)
    model = Model(context, [{"tool_call": {"id": "inspect", "name": "directory.list", "arguments": '{ "path": "." }'}, "finish_reason": "tool_calls"}, final()])
    events = await run(context, model)
    assert "turn.completed" in events[-1]
    assert any("context.compacted" in event for event in events)
    assert len(context['transitions']) == 1 and len(model.requests) == 2
    assert "_context_checkpoint" not in model.requests[0]["options"]
    assert "_context_checkpoint" not in model.requests[1]["options"]
    assert model.requests[0]["tools"] == model.requests[1]["tools"]
    assert model.requests[0]["messages"][0] == old[0]
    assert context["ensures"] == 2
    assert records(context)[:len(old)] == old
    assert not any(record.get("reason") == "compaction" for record in records(context))


def test_legacy_checkpoint_keeps_initial_privileges_and_latest_rules(context):
    leading = [{"role": "system", "content": "Stable system"}, {"role": "developer", "content": "Initial full restrictions"}]
    current = {"role": "developer", "content": "LATEST: review only, no writes"}
    user = {"role": "user", "content": "Review task"}
    runtime = compose_coding_context(mode="review", workspace=context["workspace"], project_id=None)
    source = [*leading, {"role": "user", "content": "old " * 10000}, current, user]
    result = compacted_messages(source, "Only review remains", user, [], current_context=runtime)
    assert initial_instructions(result) == leading
    assert result.index(current) > len(leading)
    assert result.index(current) < result.index(runtime)
    assert result.count(user) == 1 and "Review mode" in runtime["content"]
    value = deepcopy(context["canonical"])
    value.update(messages=source, history={"length": len(source), "hash": "legacy"})
    body = coding.prepare(value, result, [], checkpoint=True)
    assert "history" not in body and initial_instructions(body["messages"]) == leading


@pytest.mark.asyncio
async def test_unconfirmed_checkpoint_survives_restart_without_replaying_old_prefix(context):
    old = [
        {"role": "system", "content": "Pinned instructions"},
        {"role": "user", "content": "old evidence " * 45000},
        {"role": "assistant", "content": "Earlier verified result"},
    ]
    seed(context, old)
    first = Model(context, [RemoteAIError("Тестовый обрыв до подтверждения")])
    assert "turn.failed" in (await run(context, first))[-1]
    assert context["canonical"]["messages"][0] == old[0]
    assert context["canonical"]["session"]["id"] == 'cs_' + 'f' * 24
    second = Model(context, [final()])
    assert "turn.completed" in (await run(context, second, "Продолжи после обрыва"))[-1]
    assert not second.summaries and len(second.requests) == 1
    request = second.requests[0]
    assert "_context_checkpoint" not in request["options"]
    # старой переписки (сотни тысяч знаков) нет; нынешние правила блоков чат прошлой версии получает снимком
    assert "old evidence old evidence" not in json.dumps(request["messages"])
    assert len(json.dumps(request["messages"], ensure_ascii=False)) < 45000
    assert request["messages"][0] == old[0]
    assert len(context['transitions']) == 1


@pytest.mark.asyncio
async def test_mode_change_keeps_schemas_but_disallows_write_server_side(context):
    model = Model(context, [final(), {"tool_call": {
        "id": "denied", "name": "file.create", "arguments": '{"path":"forbidden.py","content":"pass"}'
    }, "finish_reason": "tool_calls"}, final()])
    assert "turn.completed" in (await run(context, model))[-1]
    assert "turn.completed" in (await run(context, model, mode="review"))[-1]
    assert model.requests[0]["tools"] == model.requests[1]["tools"] == model.requests[2]["tools"]
    result = json.loads(model.requests[-1]["messages"][-1]["content"])
    assert result["ok"] is False and "недоступен" in result["error"]
    assert not (context["workspace"] / "forbidden.py").exists()


@pytest.mark.asyncio
async def test_missing_result_is_appended_as_unknown_without_reexecuting_canonical_call(context):
    prefix = [
        {"role": "system", "content": "Stable policy"},
        {"role": "user", "content": "Earlier real task"},
        {"role": "assistant", "content": None, "tool_calls": [{"id": "uncertain", "type": "function", "function": {
            "name": "file__create", "arguments": '{ "path": "never-replay.py", "content": "pass" }'
        }}]},
    ]
    seed(context, prefix)
    model = Model(context, [final()])
    assert "turn.completed" in (await run(context, model))[-1]
    request = model.requests[0]["messages"]
    assert request[:len(prefix)] == prefix
    assert request[len(prefix)]["role"] == "tool"
    assert request[len(prefix)]["tool_call_id"] == "uncertain"
    assert json.loads(request[len(prefix)]["content"])["interrupted"] is True
    assert not (context["workspace"] / "never-replay.py").exists()


@pytest.mark.asyncio
async def test_failed_summary_does_not_commit_checkpoint_or_change_canonical(context, monkeypatch):
    old = [
        {"role": "system", "content": "Stable policy"},
        {"role": "user", "content": "evidence " * 65000},
        {"role": "assistant", "content": "Verified earlier"},
    ]
    seed(context, old)

    async def failed_transition(*args, **kwargs):
        yield {'event':'context.compacting', 'text':'Сжимаю контекст…'}
        raise ValueError('Пустая сводка')

    monkeypatch.setattr('koddi.dokky.context.transition', failed_transition)

    class EmptySummary(Model):
        async def stream(self, **request):
            assert request["messages"][0]["content"] == SUMMARY_PROMPT
            yield {"content": "", "finish_reason": "stop"}

    model = EmptySummary(context, [])
    assert "turn.failed" in (await run(context, model))[-1]
    assert context["canonical"]["messages"] == old
    assert not any(record.get(CHECKPOINT) for record in records(context))


@pytest.mark.asyncio
@pytest.mark.parametrize("code", ["agent_loop_limit", "coding_session_expired"])
async def test_limit_or_expired_session_is_reported_without_new_session_or_synthetic_user(context, code):
    model = Model(context, [RemoteAIError("Явное ограничение сервера", code=code)])
    events = await run(context, model)
    assert "turn.failed" in events[-1] and code in events[-1]
    assert len(model.requests) == 1 and not model.summaries and context["ensures"] == 1
    assert [record["content"] for record in records(context) if record.get("role") == "user" and not record["content"].startswith(CONTEXT_PREFIX)] == ["Настоящая задача"]
    assert not any(record.get(CHECKPOINT) for record in records(context))


@pytest.mark.asyncio
async def test_truncated_answer_gets_two_nudges_then_stops_softly(context):
    partial = {"content": "Частичная реализация", "finish_reason": "length"}
    model = Model(context, [partial, partial, partial])
    events = await run(context, model)
    assert "turn.completed" in events[-1] and len(model.requests) == 3
    assert "Лимит ответа ушёл на рассуждение" in model.requests[1]["messages"][-1]["content"]
    assert records(context)[-1] == {"role": "assistant", "content": "Частичная реализация"}
    with storage.db() as conn:
        row = conn.execute("SELECT content,metadata_json FROM messages WHERE role='assistant' ORDER BY id DESC LIMIT 1").fetchone()
    assert row[0].startswith("Частичная реализация") and "Лимит ответа" in row[0]
    assert json.loads(row[1])["status"] == "completed"


@pytest.mark.asyncio
async def test_incomplete_plan_nudges_model_then_stops_softly(context):
    with storage.db() as conn:
        turn = conn.execute("INSERT INTO turns(chat_id,status) VALUES (?,'completed')", (context["chat"],)).lastrowid
        conn.execute("INSERT INTO agent_plans(turn_id,steps_json) VALUES (?,?)", (turn, json.dumps([{"title": "Unfinished", "status": "pending"}])))
    model = Model(context, [final("Ещё не всё готово.")] * 3)
    events = await run(context, model, task="Продолжай")
    assert "turn.completed" in events[-1] and len(model.requests) == 3
    assert "Unfinished" in model.requests[1]["messages"][-1]["content"]
    assert "незавершённые шаги" in model.requests[1]["messages"][-1]["content"]


@pytest.mark.asyncio
async def test_caller_cannot_enable_checkpoint_without_compaction(context):
    model = Model(context, [final()])
    assert "turn.completed" in (await run(context, model, options={"_context_checkpoint": True}))[-1]
    assert "_context_checkpoint" not in model.requests[0]["options"]


@pytest.mark.asyncio
@pytest.mark.parametrize("with_rules", [False, True])
async def test_new_large_result_has_deterministic_head_tail_and_keeps_full_local_output(
    context, tmp_path, monkeypatch, with_rules,
):
    result = {"ok": True, "output": "HEAD_OF_OUTPUT\n" + "middle evidence\n" * 7000 + "TAIL_OF_OUTPUT"}
    rules = [{"path": "pkg/AGENTS.md", "scope": "pkg", "content": "Complete scoped rules"}]
    if with_rules:
        result["project_instructions"] = rules
    original = json.dumps(result, ensure_ascii=False)
    ordinary = json.dumps({key: value for key, value in result.items() if key != "project_instructions"}, ensure_ascii=False)
    monkeypatch.setattr(output_store, "data_dir", lambda: tmp_path / "profile")

    async def execute(*args, **kwargs):
        yield {"result": deepcopy(result)}

    monkeypatch.setattr(agent, "execute_tool_events", execute)
    model = Model(context, [{"tool_call": {
        "id": "large", "name": "directory.list", "arguments": '{"path":"."}'
    }, "finish_reason": "tool_calls"}, final(), final("Следующая задача.")])
    assert "turn.completed" in (await run(context, model))[-1]
    response = model.requests[1]["messages"][-1]
    payload = json.loads(response["content"])
    assert payload["truncated"] is True and payload["read_tool"] == "tool.output_read"
    assert payload["excerpt"] == tool_output_excerpt(ordinary, 20000)
    assert len(payload["excerpt"]) <= 20000
    assert "HEAD_OF_OUTPUT" in payload["excerpt"] and "TAIL_OF_OUTPUT" in payload["excerpt"]
    assert "пропущено" in payload["excerpt"]
    if with_rules:
        assert payload["project_instructions"] == rules
    path, turn, _ = output_store.output_path(payload["output_id"])
    assert path.read_text(encoding="utf-8") == original
    assert payload["size_bytes"] == len(original.encode("utf-8"))
    assert output_store.read_tool_output(payload["output_id"], turn, max_chars=128)["content"] == original[:128]
    prefix = deepcopy(context["canonical"]["messages"])
    assert "turn.completed" in (await run(context, model, "Следующая настоящая задача"))[-1]
    assert model.requests[-1]["messages"][:len(prefix)] == prefix
    persisted = [record for record in records(context) if record.get("role") == "tool" and record.get("tool_call_id") == "large"]
    assert persisted == [response]
    with storage.db() as conn:
        rows = conn.execute("SELECT metadata_json FROM messages WHERE role='assistant'").fetchall()
    outcomes = [event["data"]["result"] for row in rows for event in json.loads(row[0]).get("events", []) if event["event"] == "tool.result"]
    assert result in outcomes


def test_import_tools_before_remote_does_not_cycle(tmp_path):
    env = dict(os.environ, KODDI_DATA_DIR=str(tmp_path / "profile"))
    env["PYTHONPATH"] = str(Path(__file__).resolve().parents[1] / "backend")
    result = subprocess.run([sys.executable, "-c", "import koddi.tools; import koddi.remote.client; import koddi.agents.prompts"], env=env, capture_output=True, text=True, timeout=30)
    assert result.returncode == 0, result.stderr


def test_chats_of_one_project_share_the_head_of_the_first_snapshot(tmp_path, monkeypatch):
    monkeypatch.setattr(storage, "DB_PATH", tmp_path / "head.sqlite3")
    storage.init_db()
    # снимки двух чатов одного проекта: разные режим работы, план, память и подсказки
    project_map = {"overview": "backend/ - сервер"}
    first = compose_coding_context(mode="development", workspace=tmp_path, project_id=None, depth="light",
                                   project_map=project_map, plan=[], memory=[], hints={"skill_suggestions": {"a": 1}})
    second = compose_coding_context(mode="development", workspace=tmp_path, project_id=None, depth="max",
                                    project_map=project_map, plan=[{"title": "шаг"}], memory=[{"content": "x"}],
                                    hints={"skill_suggestions": {"b": 2}})
    a, b = first["content"], second["content"]
    common = 0
    while common < min(len(a), len(b)) and a[common] == b[common]:
        common += 1
    # общее начало доходит до конца карты проекта: всё до ключей чата читается из кэша другого чата
    assert a.index('"project_map"') < common
    assert common >= a.index('"work_depth"') - 2
    keys = list(json.loads(a[len(CONTEXT_PREFIX):]))
    assert keys.index("project_instructions") < keys.index("work_depth") < keys.index("plan")

@pytest.mark.asyncio
async def test_compacted_session_without_schemas_resumes_without_false_conflict(context):
    value = context["canonical"]
    value["session"].update(previous_session_id="cs_" + "c" * 24, journal_rebase_after=0)
    value["messages"] = [{"role": "system", "content": "Policy"}, {"role": "user", "content": "Summary"}]
    model = Model(context, [final()])
    events = await run(context, model, "Продолжай")
    assert "turn.completed" in events[-1]
    assert not any("agent.warning" in event for event in events)
    assert model.requests[0]["messages"][:2] == value["messages"][:2]
    assert "task.background_start" in {t["function"]["name"] for t in model.requests[0]["tools"]}


@pytest.mark.asyncio
async def test_upgrade_with_many_external_tools_keeps_core_and_api_limit(context, monkeypatch):
    async def discover():
        names = [f"mcp_test_{i}" for i in range(20)]
        return [{"type": "function", "function": {"name": name, "parameters": {"type": "object"}}}
                for name in names], {name: ("test", name) for name in names}, []

    monkeypatch.setattr(agent, "discover_agent_tools", discover)
    model = Model(context, [final()])
    assert "turn.completed" in (await run(context, model))[-1]
    names = {t["function"]["name"] for t in model.requests[0]["tools"]}
    assert len(names) <= 128 and {"file.read", "task.background_start", "skill.create"} <= names


# что видно в чате, тем модель должна уметь пользоваться: инструмент уходит в запросе, а правило - в снимке или инструкциях
CHAT_FEATURES = {
    "поиск по чатам": (("chat.search", "chat.read"), "scope=all"),
    "вопрос с вариантами": (("task.ask_user",), "offer the real options"),
    "фоновые исследования": (("task.background_start", "task.background"), "task.background_start"),
    "навыки": (("skill.search", "skill.load", "skill.create"), "skill.search"),
    "вложения": (("attachment.view", "attachment.read"), "attachment.view"),
    "о компьютере": (("system.info",), "system.info"),
    "экраны браузера": (("browser.open", "browser.resize"), "desktop, tablet, phone"),
    "план": (("plan.update",), "plan.update"),
    "уточнение на ходу": ((), "between your steps"),
    "ссылки на файлы": ((), "markdown link"),
    "карточка результата": ((), "root = Attachment("),
    "язык блока кода": ((), "Give every code block its language"),
}


@pytest.mark.asyncio
async def test_new_chat_features_reach_the_model_with_tool_and_rule(context):
    model = Model(context, [final()])
    await run(context, model)
    request = model.requests[0]
    sent = {tool["function"]["name"].replace("__", ".") for tool in request["tools"]}
    told = "\n".join(str(message["content"]) for message in request["messages"])
    for feature, (tools, rule) in CHAT_FEATURES.items():
        assert set(tools) <= sent, feature
        assert rule in told or json.dumps(rule)[1:-1] in told, feature


@pytest.mark.asyncio
async def test_old_chat_learns_new_tools_and_answer_blocks_once(context):
    from koddi.agents.prompts import visual_prompt

    # чат начат прошлой версией: system закреплён без нынешних блоков, инструментов меньше
    context["canonical"]["tools"] = [{"type": "function", "function": {"name": "file__read", "parameters": {"type": "object", "properties": {}}}}]
    seed(context, [{"role": "system", "content": "Прошлая версия"}, {"role": "user", "content": "Привет"},
                   {"role": "assistant", "content": "Привет!"}])
    model = Model(context, [final(), final()])
    await run(context, model, "Первая")
    first = model.requests[0]
    assert first["messages"][0]["content"] == "Прошлая версия"
    assert {"chat.search", "system.info", "attachment.view"} <= {t["function"]["name"].replace("__", ".") for t in first["tools"]}
    data = json.loads(first["messages"][-2]["content"][len(CONTEXT_PREFIX):])
    assert visual_prompt() in data["answer_blocks_policy"] and "chat.search" in data["harness_policy"]
    sent = len(first["messages"])
    await run(context, model, "Вторая")
    # во втором ходе длинные правила не повторяются
    assert "answer_blocks_policy" not in json.dumps(model.requests[1]["messages"][sent:], ensure_ascii=False)


@pytest.mark.asyncio
async def test_fresh_chat_does_not_get_answer_blocks_twice(context):
    model = Model(context, [final(), final()])
    await run(context, model, "Первая")
    await run(context, model, "Вторая")
    assert "answer_blocks_policy" not in json.dumps(model.requests[1]["messages"], ensure_ascii=False)


@pytest.mark.asyncio
@pytest.mark.parametrize("computer_use", [False, True])
@pytest.mark.parametrize("extensions", [False, True])
async def test_request_never_exceeds_the_server_tool_limit(context, monkeypatch, computer_use, extensions):
    from koddi.policy.account import local_owner
    from koddi.tools.schemas import MAX_REQUEST_TOOLS

    monkeypatch.setattr("koddi.computer_use.service.consent_enabled", lambda: computer_use)
    storage.set_setting("coding_runtime_extensions:" + local_owner(), extensions)
    model = Model(context, [final()])
    assert "turn.completed" in (await run(context, model))[-1]
    sent = {tool["function"]["name"].replace("__", ".") for tool in model.requests[0]["tools"]}
    assert len(model.requests[0]["tools"]) == len(sent) <= MAX_REQUEST_TOOLS
    # предел не съедает новое и основное
    assert {name for tools, _ in CHAT_FEATURES.values() for name in tools} <= sent
    assert {"file.read", "shell.run", "test.run", "task.complete", "task.delegate"} <= sent
    assert ("computer.use" in sent) is computer_use


def test_every_offered_tool_has_a_human_title_in_chat_and_on_phone():
    from koddi.agents.orchestrator import CONTROL_TOOLS, WITHOUT_PROJECT
    from koddi.remote_control.mirror import CONTROL_TOOLS as PHONE_CARDS, TITLES
    from koddi.tools.schemas import tool_schemas_for_mode

    offered = {tool["function"]["name"] for mode in ("development", "plan", "debug", "review") for tool in tool_schemas_for_mode(mode)}
    offered |= {tool["function"]["name"] for tool in CONTROL_TOOLS} | set(WITHOUT_PROJECT)
    lib = Path(__file__).resolve().parents[1] / "frontend" / "src" / "lib"
    window = (lib / "toolTitles.ts").read_text(encoding="utf-8") + (lib / "journal.ts").read_text(encoding="utf-8")
    own = {"computer.use"}  # подписи строятся по команде
    # без подписи человек видит «Выполняю: task.background»
    assert not [name for name in sorted(offered - own) if f"'{name}': [" not in window and f"'{name}': args" not in window]
    assert not sorted(offered - own - PHONE_CARDS - set(TITLES))


def test_commands_let_the_model_set_a_longer_timeout():
    from koddi.tools.schemas import TOOL_SCHEMAS

    schemas = {tool["function"]["name"]: tool["function"]["parameters"] for tool in TOOL_SCHEMAS}
    for name in ("shell.run", "test.run", "build.run", "lint.run"):
        assert "timeout_seconds" in schemas[name]["properties"] and "timeout_seconds" not in schemas[name]["required"]


@pytest.mark.asyncio
@pytest.mark.parametrize("name", ["file.create", "shell.run", "task.delegate", "project.map_update", "task.background_start"])
async def test_research_rejects_writes_even_in_pinned_session(context, name):
    model = Model(context, [final(), {"tool_call": {
        "id": "denied", "name": name, "arguments": '{"path":"forbidden.py","content":"pass"}'
    }, "finish_reason": "tool_calls"}, final()])
    assert "turn.completed" in (await run(context, model))[-1]
    assert "turn.completed" in (await run(context, model, mode="research"))[-1]
    result = json.loads(model.requests[-1]["messages"][-1]["content"])
    assert result["ok"] is False and "недоступен" in result["error"]
    assert not (context["workspace"] / "forbidden.py").exists()


@pytest.mark.asyncio
@pytest.mark.parametrize("consent", [False, True])
async def test_window_observations_require_one_consent_and_no_review(context, monkeypatch, consent, mock_window_commands):
    import asyncio
    from types import SimpleNamespace

    from PIL import Image
    from koddi.computer_use import service, windows

    calls = []

    def native(argv, **kwargs):
        assert kwargs["native"] is True
        calls.append(argv[0])
        if argv[0] == "native-windows":
            return {"ok": True, "windows": [{"window": "52", "pid": 42, "app": "Notes"}]}
        if argv[0] == "native-click":
            return {"ok": True}
        assert argv[0] == "native-view"
        Image.new("RGB", (36, 24), "green").save(argv[-1], format="PNG")
        return {"ok": True, "digest": "a" * 64}

    async def unexpected_review(*args, **kwargs):
        pytest.fail("Повторная автопроверка окна")

    monkeypatch.setattr(agent, "review_action", unexpected_review)
    keys = iter(["c" * 24, "e" * 24, "d" * 24])
    monkeypatch.setattr(windows, "secrets", SimpleNamespace(token_hex=lambda _: next(keys)))
    monkeypatch.setattr(service, "run_process", native)
    requests = [{"command": "native-windows"}, {"command": "native-view", "app": "Notes", "window_id": "c" * 24}]
    if consent:
        requests += [{"command": "native-click", "app": "Notes", "window_id": "e" * 24, "x": 20, "y": 45},
                     requests[1]]
    replies = [{"tool_call": {"id": str(i), "name": "computer.use", "arguments": json.dumps(a)},
                "finish_reason": "tool_calls"} for i, a in enumerate(requests)]
    model = Model(context, [*replies, final()])
    approvals = []
    try:
        async with asyncio.timeout(30):
            async for event in agent.AgentOrchestrator(model).run(
                chat_id=context["chat"], project_id=None, workspace=context["workspace"], user_message="Проверь вид окна",
            ):
                if "event: agent.input_required" in event:
                    data = json.loads(event.split("data: ", 1)[1])
                    approvals.append(data["arguments"]["command"])
                    with storage.db() as conn:
                        conn.execute("UPDATE agent_requests SET response_json=? WHERE id=?",
                                     (json.dumps({"approved": consent}), data["id"]))
        assert approvals == ["native-view"]
        assert calls == (["native-windows", "native-view", "native-click", "native-view"] if consent else ["native-windows"])
        images = [i for i, request in enumerate(model.requests) for m in request["messages"]
                  if m["role"] == "user" and isinstance(m["content"], list)
                  for item in m["content"] if item.get("type") == "image_url"
                  and item["image_url"]["url"].startswith("data:image/")]
        # модель видит историю чата, новый снимок добавляется только после каждого просмотра
        assert images == ([2, 3, 4, 4] if consent else [])
    finally:
        windows.clear()


def harness_call(key, name, args):
    return {"tool_call": {"id": key, "name": name, "arguments": json.dumps(args)}, "finish_reason": "tool_calls"}


@pytest.mark.asyncio
async def test_question_does_not_resume_a_stale_plan(context):
    with storage.db() as conn:
        old = conn.execute("INSERT INTO turns(chat_id,status) VALUES (?,'failed')", (context["chat"],)).lastrowid
        conn.execute("INSERT INTO agent_plans(turn_id,steps_json) VALUES (?,?)",
                     (old, json.dumps([{"title": "Deploy", "status": "pending"}])))
    model = Model(context, [final("Локальная сборка.")])
    events = await run(context, model, task="Что значит локальная сборка?")
    assert "turn.completed" in events[-1] and len(model.requests) == 1
    assert not any("plan.updated" in event for event in events)


@pytest.mark.asyncio
@pytest.mark.parametrize("name", ["file.create", "shell.run", "task.delegate", "task.background_start", "computer.use"])
async def test_analysis_request_denies_side_effects_and_does_not_change_pinned_tools(context, name):
    model = Model(context, [final(), harness_call("a", name, {"path": "bad.txt", "content": "bad"}), final(), final()])
    await run(context, model)
    events = await run(context, model, task="Посмотри, не меняй ничего в коде, просто придумай.")
    assert "turn.completed" in events[-1]
    result = json.loads(model.requests[-1]["messages"][-1]["content"])
    assert result["ok"] is False and "недоступен" in result["error"]
    assert not (context["workspace"] / "bad.txt").exists()
    assert '"mode": "research"' in model.requests[1]["messages"][-2]["content"]
    await run(context, model, task="Теперь делай")
    assert '"mode": "development"' in model.requests[-1]["messages"][-2]["content"]
    assert model.requests[0]["tools"] == model.requests[-1]["tools"]


@pytest.mark.asyncio
async def test_pending_correction_skips_an_old_call_and_constrains_next_one(context, monkeypatch):
    item = {"content": "Только анализ", "attachment_ids": []}
    waiting = [item]
    monkeypatch.setattr(agent.request_queue, "waiting_corrections", lambda *_: waiting.copy())

    def take(*_):
        return {"role": "user", "content": waiting.pop()["content"]}

    monkeypatch.setattr(agent.request_queue, "take_correction", take)
    args = {"path": "bad.txt", "content": "bad"}
    model = Model(context, [harness_call("one", "file.create", args), harness_call("two", "file.create", args), final()])
    events = await run(context, model)
    assert "turn.completed" in events[-1]
    assert json.loads(model.requests[1]["messages"][-2]["content"])["skipped"]
    assert model.requests[1]["messages"][-1]["content"] == "Только анализ"
    assert "недоступен" in json.loads(model.requests[2]["messages"][-1]["content"])["error"]
    assert not (context["workspace"] / "bad.txt").exists()


@pytest.mark.asyncio
async def test_plain_answer_after_contract_cannot_hide_missing_criteria(context):
    model = Model(context, [harness_call("p", "plan.update", {
        "steps": [{"title": "Сделать", "status": "completed"}],
        "contract": {"acceptance": ["Обработка отказа"]},
    }), final("Готово"), final("Готово")])
    events = await run(context, model)
    assert "turn.completed" in events[-1] and len(model.requests) == 3
    assert "task.complete" in model.requests[-1]["messages"][-1]["content"]
    assert any("Обработка отказа - не проверено" in event for event in events)
    assert "Обработка отказа" not in records(context)[-1]["content"]


@pytest.mark.asyncio
async def test_failed_call_suggests_a_different_approach_only_after_repeat(context):
    model = Model(context, [harness_call(key, "file.read", {"path": "missing.txt"}) for key in ("a", "b")] + [final()])
    await run(context, model)
    assert "retry_guidance" not in json.loads(model.requests[1]["messages"][-1]["content"])
    assert "retry_guidance" in json.loads(model.requests[2]["messages"][-1]["content"])


@pytest.mark.asyncio
async def test_second_plan_cannot_silently_remove_a_goal(context):
    steps = [{"title": "Сделать оба", "status": "completed"}]
    model = Model(context, [
        harness_call("a", "plan.update", {"steps": steps, "contract": {"acceptance": ["A", "B"]}}),
        harness_call("b", "plan.update", {"steps": steps, "contract": {"acceptance": ["A"]}}),
        harness_call("c", "task.complete", {"summary": "Готово", "evidence": [{"criterion": "A", "status": "met"}]}),
        harness_call("d", "task.complete", {"summary": "Остался B", "evidence": [
            {"criterion": "A", "status": "unverified"}, {"criterion": "B", "status": "not_met"},
        ]}),
    ])
    events = await run(context, model)
    assert "turn.completed" in events[-1] and len(model.requests) == 4
    for request in model.requests[2:]:
        assert json.loads(request["messages"][-1]["content"])["missing"] == ["B"]
    assert any("quality.updated" in event and "failed" in event for event in events)


@pytest.mark.asyncio
async def test_full_profile_does_not_confirm_a_screen_request_after_timeout(context, monkeypatch):
    import asyncio
    from koddi.computer_use import service

    monkeypatch.setattr(agent, "access_profile", lambda _: "full")
    monkeypatch.setattr("koddi.policy.grants.permission_profile", lambda _: "full")
    monkeypatch.setattr(service, "consent_enabled", lambda: True)
    monkeypatch.setattr(service, "screen_requests_enabled", lambda: True)
    model = Model(context, [harness_call("scope", "computer.use", {"command": "native-screen"}), final()])
    denied = []

    async def deny_after_poll(key):
        await asyncio.sleep(1.2)
        with storage.db() as conn:
            denied.append(conn.execute("UPDATE agent_requests SET response_json=? WHERE id=? AND response_json IS NULL",
                                       (json.dumps({"approved": False}), key)).rowcount)

    answer = None
    async with asyncio.timeout(12):
        async for event in agent.AgentOrchestrator(model).run(
            chat_id=context["chat"], project_id=None, workspace=context["workspace"], user_message="Посмотри экран",
        ):
            if "event: agent.input_required" in event:
                data = json.loads(event.split("data: ", 1)[1])
                answer = asyncio.create_task(deny_after_poll(data["id"]))
        assert answer is not None
        await answer
    assert denied == [1]
    result = json.loads(model.requests[-1]["messages"][-1]["content"])
    assert not result["ok"] and "запретил" in result["error"]


def expert_sessions(context, monkeypatch):
    sessions = {}

    def session(chat):
        return sessions.setdefault(chat, {
            "session": {"id": f"cs_{chat:024x}", "reasoning_mode": "expert",
                        "agent_role": "expert" if chat == context["chat"] else "executor",
                        "history": {"length": 0, "hash": ""}},
            "messages": [], "tools": [], "history": None,
        })

    async def ensure(chat):
        return session(chat)

    monkeypatch.setattr(coding, "load", session)
    monkeypatch.setattr(coding, "ensure", ensure)


@pytest.mark.asyncio
@pytest.mark.parametrize("writes", [False, True])
async def test_expert_parallel_execution_reports_actual_evidence(context, monkeypatch, writes):
    import asyncio

    expert_sessions(context, monkeypatch)
    active_writers = peak_writers = 0
    attempted = []

    async def hook(name, *args):
        nonlocal active_writers, peak_writers
        if name == "pre_tool" and args[3] == "file.create":
            active_writers += 1
            peak_writers = max(peak_writers, active_writers)
            attempted.append(args[4]["path"])
            await asyncio.sleep(.2)
            active_writers -= 1
            return "Проверка отказа до записи"

    if writes:
        monkeypatch.setattr(agent, "plugin_hook", hook)

    class Team:
        active = peak = 0
        observed = []
        roles = []

        async def stream(self, **kw):
            messages = kw["messages"]
            snapshot = next(m["content"] for m in messages if str(m.get("content")).startswith(CONTEXT_PREFIX))
            role = json.loads(snapshot[len(CONTEXT_PREFIX):])["agent_role"]
            self.roles.append(role)
            assert messages[0]["content"] == compose_coding_system_prompt()
            if role == "executor":
                team_view = json.loads(snapshot[len(CONTEXT_PREFIX):])["team"]
                assert team_view["total_peers"] == 3 and len(team_view["peers"]) == 3
                assert len({m["task"] for m in [team_view["self"], *team_view["peers"]]}) == 4
                assert "inspect source" not in str(team_view)
                assert not {"shell.run", "task.delegate", "task.background_start"} & {
                    t["function"]["name"] for t in kw["tools"]
                }
                self.active += 1
                self.peak = max(self.peak, self.active)
                await asyncio.sleep(.2)
                self.active -= 1
                if messages[-1]["role"] == "user" and writes:
                    yield {"tool_call": {"id": "write", "name": "file.create",
                                         "arguments": json.dumps({"path": "worker.txt", "content": "test"})}}
                elif messages[-1]["role"] == "user":
                    yield {"tool_call": {"id": "read", "name": "file.read", "arguments": '{"path":"AGENTS.md"}'}}
                else:
                    yield final("Готово")
            elif messages[-1]["role"] == "tool":
                self.observed.extend(json.loads(m["content"]) for m in messages if m["role"] == "tool")
                yield final("Проверил отчёты")
            else:
                for index in range(4):
                    yield {"tool_call": {"id": f"call{index}", "name": "task.delegate",
                                         "arguments": json.dumps({"agent": "general", "title": f"check-{index}",
                                                                  "task": f"inspect source {index}"})}}

    team = Team()
    events = await run(context, team)
    assert "turn.completed" in events[-1], events[-1]
    assert team.peak == 3
    assert len(team.observed) == 4 and len({r["chat_id"] for r in team.observed}) == 4
    if writes:
        assert peak_writers == 1 and len(attempted) == 4
        for report in team.observed:
            proof = report["observed"]
            assert proof["review_needed"] and not proof["applied_files"]
            assert proof["step_errors"][0]["tool"] == "file.create"
            assert "Проверка отказа" in proof["step_errors"][0]["error"]
        assert not (context["workspace"] / "worker.txt").exists()
        return
    for report in team.observed:
        assert report["ok"], report
        assert report["observed"]["reads"][0]["path"] == "AGENTS.md"
        assert "AGENTS.md" not in report["summary"]


@pytest.mark.asyncio
async def test_expert_tool_scope_and_return_to_max(context):
    context["canonical"]["session"]["reasoning_mode"] = "expert"
    model = Model(context, [final(), final(), final()])
    for task in ("Проверь код", "Исправь файл. Команд не запускай."):
        assert "turn.completed" in (await run(context, model, task))[-1]
    context["canonical"]["session"]["reasoning_mode"] = "max"
    assert "turn.completed" in (await run(context, model))[-1]
    expert, limited, normal = [{t["function"]["name"] for t in r["tools"]} for r in model.requests]
    assert {"task.delegate", "file.read", "git.diff", "qa.run"} <= expert
    assert not {"file.edit", "shell.run", "quality.run"} & expert
    assert {"task.delegate", "file.read", "task.complete"} <= limited
    assert "qa.run" not in limited and "git.diff" not in limited
    assert {"shell.run", "file.edit", "qa.run"} <= normal
    assert len(expert) < len(normal) / 2


def test_expert_worker_keeps_shared_openui_catalog(context):
    system = compose_coding_system_prompt()
    assert "private reasoning" in system and "<openui>" in system and "Map([MapPin(" in system
    snapshot = compose_coding_context(mode="development", workspace=context["workspace"], project_id=None,
                                      depth="expert", executor=True, pinned_system=system, no_commands=True)
    data = json.loads(snapshot["content"][len(CONTEXT_PREFIX):])
    assert data["work_depth"] == "expert" and data["agent_role"] == "executor"
    assert "explicitly forbids" in data["role_instructions"]
    assert "answer_blocks_policy" not in data and "Development mode" in data["active_mode_instructions"]


@pytest.mark.asyncio
@pytest.mark.parametrize("cut_off", [False, True])
async def test_expert_enforces_parent_limits_and_handles_partial_reports(context, monkeypatch, cut_off):
    expert_sessions(context, monkeypatch)
    results = []
    attempts = []

    class Team:
        async def stream(self, **kw):
            messages = kw["messages"]
            tools = {t["function"]["name"] for t in kw["tools"]}
            snapshot = next(m["content"] for m in messages if str(m.get("content")).startswith(CONTEXT_PREFIX))
            data = json.loads(snapshot[len(CONTEXT_PREFIX):])
            assert "qa.run" not in tools and "shell.run" not in tools
            assert "explicitly forbids" in data["role_instructions"]
            if data["agent_role"] == "expert":
                if messages[-1]["role"] == "user":
                    yield {"tool_call": {"id": "delegate", "name": "task.delegate", "arguments": json.dumps(
                        {"title": "Проверка", "agent": "general", "task": "Проверь функцию и запусти тесты"})}}
                else:
                    results.append(json.loads(messages[-1]["content"]))
                    yield final("Проверил ограничения")
            elif cut_off:
                attempts.append(1)
                yield {"content": "Неполный ответ", "finish_reason": "length"}
            elif messages[-1]["role"] == "user":
                assert "file.edit" in tools and "task.delegate" not in tools
                yield {"tool_call": {"id": "qa", "name": "qa.run", "arguments": "{}"}}
            else:
                assert not json.loads(messages[-1]["content"])["ok"]
                yield final("Начало " + "x" * 4000 + " Тесты не запускались")

    events = await run(context, Team(), "Проверь функцию. Команд не запускай.")
    assert "turn.completed" in events[-1] and len(results) == 1
    result = results[0]
    if cut_off:
        assert len(attempts) == 2 and result["status"] == "failed"
        assert not result["ok"] and result["summary"] == "Неполный ответ" and result["error"]
        return
    assert result["summary_truncated"] and result["summary"].endswith("Тесты не запускались")
    assert result["observed"]["step_errors"][0]["tool"] == "qa.run"
    assert not result["observed"]["checks_and_commands"]


def test_expert_uses_source_line_numbers_without_touching_originals():
    from koddi.agents.expert import review_lines

    first = {"ok": True, "path": "a", "content": "first\r\n\r\nlast"}
    files = {"ok": True, "files": [first, {"ok": True, "path": "b", "content": "another"}]}
    view = review_lines("file.read_many", files, 5000)
    assert view["files"][0]["numbered_content"] == "1|first\r\n2|\r\n3|last"
    assert view["files"][1]["numbered_content"] == "1|another"
    assert "content" not in view["files"][0] and first["content"] == "first\r\n\r\nlast"
    assert review_lines("file.read_range", {**first, "start": 20}, 5000)["numbered_content"].endswith("22|last")
    assert review_lines("file.read_many", files, 30) is files
    assert review_lines("file.read_chunk", first, 5000) is first


@pytest.mark.parametrize("name, raw", [
    ("file.edit", '{"path":"app.py","old_text":"x","new_text":"y"'),
    ("shell.run", '{"command":"echo 1"'),
    ("task.complete", '{"summary":"оборвано'),
    ("task.complete", '{"summary":"раз","summary":"два"'),
    ("task.complete", '{"summary":"ответ","evidence":"придумано"'),
    ("task.complete", '{"summary":"ответ","commit_message":"ещё"'),
])
def test_truncated_actions_and_ambiguous_reports_are_discarded(name, raw):
    assert agent._call_arguments({"name": name, "arguments": raw}) is None


@pytest.mark.asyncio
async def test_expert_complete_recovers_only_a_closed_summary_string(context):
    context["canonical"]["session"]["reasoning_mode"] = "expert"
    summary = 'Строка 4. Сравнение с полем "id".'
    raw = json.dumps({"summary": summary}, ensure_ascii=False)[:-1]
    model = Model(context, [{"tool_call": {"name": "task.complete", "arguments": raw, "id": "report"}}])
    events = await run(context, model, "Проверь код. Ничего не меняй.")
    assert "turn.completed" in events[-1] and len(model.requests) == 1
    assert any(summary == json.loads(e.split("data: ", 1)[1]).get("content") for e in events if "message.delta" in e)


@pytest.mark.asyncio
async def test_expert_surfaces_sibling_conflict_and_delivers_openui(context, monkeypatch):
    expert_sessions(context, monkeypatch)
    monkeypatch.setattr("koddi.policy.grants.permission_profile", lambda *a, **kw: "full")
    monkeypatch.setattr(agent, "access_profile", lambda *a, **kw: "full")
    target = context["workspace"] / "shared.py"
    target.write_text("before = 0\n")
    card = '```openui\nroot = Stats([Stat("1", "Изменено файлов"), Stat("1", "Конфликтов")])\n```'
    results = []

    class Team:
        async def stream(self, **kw):
            messages = kw["messages"]
            assert "<openui>" in messages[0]["content"]
            snapshot = next(m["content"] for m in messages if str(m.get("content")).startswith(CONTEXT_PREFIX))
            data = json.loads(snapshot[len(CONTEXT_PREFIX):])
            if data["agent_role"] == "expert":
                if messages[-1]["role"] == "user":
                    for i, title in enumerate(("Интерфейс", "Клиент")):
                        args = {"title": title, "task": "Своя правка", "agent": "general"}
                        if i == 0:
                            args["owned_files"] = ["shared.py"]
                        yield {"tool_call": {"id": f"worker-{i}", "name": "task.delegate", "arguments": json.dumps(args)}}
                else:
                    results.extend(json.loads(m["content"]) for m in messages if m["role"] == "tool")
                    yield {"tool_call": {"id": "final", "name": "task.complete", "arguments": json.dumps({"summary": card})}}
            elif messages[-1]["role"] == "user":
                team = data["team"]
                if team["self"]["id"] == 2:
                    assert team["peers"][0]["reserved"] == ["shared.py"]
                args = {"path": "shared.py", "content": f"owner = {team['self']['id']}\n", "description": "Правка"}
                yield {"tool_call": {"id": "write", "name": "file.write_patch", "arguments": json.dumps(args)}}
            else:
                yield final("Проверить по журналу")

    events = await run(context, Team(), "Работайте вместе. Команд не запускай.")
    assert "turn.completed" in events[-1] and len(results) == 2
    assert target.read_text() == "owner = 1\n"
    assert results[0]["observed"]["applied_files"] == ["shared.py"]
    assert "закреплён" in results[1]["observed"]["step_errors"][0]["error"]
    assert any(card in json.loads(e.split("data: ", 1)[1]).get("content", "") for e in events if "message.delta" in e)
