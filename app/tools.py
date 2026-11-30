"""Explicit read-only tool schemas + an audited dispatcher.

Every retrieval the orchestrator (or a model tool loop) performs goes through
`ToolRegistry.call`, which logs the call and every artifact ID it returned.
"""
from __future__ import annotations

from dataclasses import asdict, is_dataclass
from typing import Any, Callable

from .audit import AuditLog
from .config import Config
from .schemas import Thread

# Anthropic tool-use compatible schemas (name / description / input_schema).
TOOL_SCHEMAS: list[dict[str, Any]] = [
    {"name": "get_account", "description": "Read a CRM account record (summary, contacts, next meeting).",
     "input_schema": {"type": "object", "properties": {"account_id": {"type": "string"}}, "required": ["account_id"]}},
    {"name": "get_deals", "description": "Read CRM deals/opportunities for an account.",
     "input_schema": {"type": "object", "properties": {"account_id": {"type": "string"}}, "required": ["account_id"]}},
    {"name": "get_action_items", "description": "Read CRM action items/tasks for an account.",
     "input_schema": {"type": "object", "properties": {"account_id": {"type": "string"}}, "required": ["account_id"]}},
    {"name": "search_documents", "description": "Search proposals, decks, memos and notes for an account.",
     "input_schema": {"type": "object", "properties": {"account_id": {"type": "string"}, "query": {"type": "string"}},
                      "required": ["account_id"]}},
    {"name": "get_threads", "description": "Read email/chat threads for an account.",
     "input_schema": {"type": "object", "properties": {"account_id": {"type": "string"}, "since": {"type": "string"}},
                      "required": ["account_id"]}},
    {"name": "get_view_events", "description": "Read document-view events for an account's shared documents.",
     "input_schema": {"type": "object", "properties": {"account_id": {"type": "string"}, "document_id": {"type": "string"}},
                      "required": ["account_id"]}},
    {"name": "get_market_notes", "description": "Read external company/market notes (research, news) for an account.",
     "input_schema": {"type": "object", "properties": {"account_id": {"type": "string"}, "since": {"type": "string"}},
                      "required": ["account_id"]}},
]


class ToolNotPermitted(PermissionError):
    pass


def artifact_ids(obj: Any) -> list[str]:
    """IDs a retrieved object can be cited by (threads also expose their message IDs)."""
    ids = [obj.id]
    if isinstance(obj, Thread):
        ids += [m.id for m in obj.messages]
    return ids


class ToolRegistry:
    def __init__(self, cfg: Config, audit: AuditLog, run_id: str, crm, docs, comms, activity, market) -> None:
        self.cfg, self.audit, self.run_id = cfg, audit, run_id
        self._handlers: dict[str, Callable[..., Any]] = {
            "get_account": crm.get_account,
            "get_deals": crm.get_deals,
            "get_action_items": crm.get_action_items,
            "search_documents": docs.search_documents,
            "get_threads": comms.get_threads,
            "get_view_events": activity.get_view_events,
            "get_market_notes": market.get_market_notes,
        }
        # Least privilege: only allow-listed tools are ever registered.
        self._handlers = {k: v for k, v in self._handlers.items() if k in cfg.ALLOWED_TOOLS}
        self._schemas = {s["name"]: s for s in TOOL_SCHEMAS}
        self.retrieved: set[str] = set()

    def schemas(self) -> list[dict[str, Any]]:
        return [self._schemas[n] for n in self._handlers]

    def call(self, name: str, **args: Any) -> Any:
        if name not in self._handlers:
            self.audit.record("tool_denied", self.run_id, tool=name, args=args)
            raise ToolNotPermitted(f"tool '{name}' is not an allow-listed read tool")
        missing = [r for r in self._schemas[name]["input_schema"]["required"] if r not in args]
        if missing:
            raise ValueError(f"{name}: missing required args {missing}")
        result = self._handlers[name](**args)
        items = result if isinstance(result, list) else ([] if result is None else [result])
        ids = [i for obj in items for i in artifact_ids(obj)]
        self.retrieved.update(ids)
        self.audit.record("tool_call", self.run_id, tool=name, args=args, result_count=len(items))
        self.audit.record("artifacts_retrieved", self.run_id, tool=name, artifact_ids=ids)
        return result
