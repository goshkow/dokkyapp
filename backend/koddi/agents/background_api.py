"""Чтение фоновых исследователей родительского чата."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException

from koddi.agents import background_subagents
from koddi.policy.account import local_owner, require_chat

router = APIRouter()


def _public(record: dict) -> dict:
    result = record.get("result") or {}
    if not isinstance(result, dict):
        result = {}
    return {
        "id": record["id"],
        "title": str(record.get("title") or "")[:120],
        "agent": str(record.get("agent") or "")[:120],
        "status": record["status"],
        "pending_messages": record.get("pending_messages", 0),
        "summary": str(result.get("summary") or "")[:20000],
        "error": str(result.get("error") or "")[:2000],
        "undelivered_messages": result.get("undelivered_messages", 0),
    }


@router.get("/api/chats/{chat_id}/subagents")
def list_background_subagents(chat_id: int) -> dict:
    require_chat(chat_id)
    return {"agents": [_public(record) for record in background_subagents.list_agents(local_owner(), chat_id)]}


@router.get("/api/chats/{chat_id}/subagents/{agent_id}")
def get_background_subagent(chat_id: int, agent_id: int) -> dict:
    require_chat(chat_id)
    record = background_subagents.get(local_owner(), chat_id, agent_id)
    if record is None:
        raise HTTPException(404, "Агент не найден")
    return _public(record)
