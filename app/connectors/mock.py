"""Mock connectors backed by app/fixtures/firm.json. Swap for MCP-backed ones (see README)."""
from __future__ import annotations

import json
from pathlib import Path

from ..schemas import Account, ActionItem, Contact, Deal, Document, MarketNote, Message, Thread, ViewEvent
from .base import ReadOnlySource

FIXTURE = Path(__file__).resolve().parent.parent / "fixtures" / "firm.json"


def _load(path: Path | None = None) -> dict:
    return json.loads((path or FIXTURE).read_text())


class MockCrm(ReadOnlySource):
    def __init__(self, path: Path | None = None) -> None:
        d = _load(path)
        self._accounts = {
            a["id"]: Account(**{**a, "contacts": tuple(Contact(**c) for c in a["contacts"]),
                                "notes": tuple(a.get("notes", [])),
                                "coverage": tuple(a.get("coverage", []))})
            for a in d["accounts"]
        }
        self._deals = [Deal(**x) for x in d["deals"]]
        self._items = [ActionItem(**x) for x in d["action_items"]]

    def list_accounts(self): return list(self._accounts.values())
    def get_account(self, account_id): return self._accounts.get(account_id)
    def get_deals(self, account_id): return [x for x in self._deals if x.account_id == account_id]
    def get_action_items(self, account_id): return [x for x in self._items if x.account_id == account_id]


class MockDocuments(ReadOnlySource):
    def __init__(self, path: Path | None = None) -> None:
        self._docs = [Document(**x) for x in _load(path)["documents"]]

    def search_documents(self, account_id, query=None):
        out = [d for d in self._docs if d.account_id == account_id]
        if query:
            q = query.lower()
            out = [d for d in out if q in d.title.lower() or q in d.excerpt.lower() or q == d.kind]
        return out


class MockComms(ReadOnlySource):
    def __init__(self, path: Path | None = None) -> None:
        self._threads = [
            Thread(**{**t, "messages": tuple(Message(**m) for m in t["messages"])})
            for t in _load(path)["threads"]
        ]

    def get_threads(self, account_id, since=None):
        out = [t for t in self._threads if t.account_id == account_id]
        if since:
            out = [t for t in out if t.last_sent >= since]
        return out


class MockActivity(ReadOnlySource):
    def __init__(self, path: Path | None = None) -> None:
        d = _load(path)
        self._events = [ViewEvent(**e) for e in d["view_events"]]
        self._doc_account = {x["id"]: x["account_id"] for x in d["documents"]}

    def get_view_events(self, account_id, document_id=None):
        return [e for e in self._events
                if self._doc_account.get(e.document_id) == account_id
                and (document_id is None or e.document_id == document_id)]


class MockMarketNotes(ReadOnlySource):
    def __init__(self, path: Path | None = None) -> None:
        self._notes = [MarketNote(**n) for n in _load(path).get("market_notes", [])]

    def get_market_notes(self, account_id, since=None):
        return [n for n in self._notes if n.account_id == account_id and (not since or n.published >= since)]


def mock_connectors(path: Path | None = None):
    return MockCrm(path), MockDocuments(path), MockComms(path), MockActivity(path), MockMarketNotes(path)
