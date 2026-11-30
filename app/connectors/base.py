"""Read-only connector interfaces.

Real MCP-backed connectors implement the same Protocols. None of them has a write method;
`ReadOnlySource` additionally makes any attempt to call a mutating verb raise.
"""
from __future__ import annotations

from typing import Protocol, runtime_checkable

from ..schemas import Account, ActionItem, Deal, Document, MarketNote, Thread, ViewEvent

_WRITE_VERBS = ("send", "update", "create", "delete", "write", "post", "put", "patch", "set", "mutate", "reply")


class ReadOnlyViolation(RuntimeError):
    """Raised when code attempts a mutating operation through a connector."""


class ReadOnlySource:
    """Mixin: any attribute that looks like a write verb raises instead of resolving."""

    def __getattr__(self, name: str):  # only called when normal lookup fails
        if name.split("_")[0] in _WRITE_VERBS:
            raise ReadOnlyViolation(f"{type(self).__name__}.{name}: connectors are read-only in this MVP")
        raise AttributeError(name)


@runtime_checkable
class CrmSource(Protocol):
    def list_accounts(self) -> list[Account]: ...
    def get_account(self, account_id: str) -> Account | None: ...
    def get_deals(self, account_id: str) -> list[Deal]: ...
    def get_action_items(self, account_id: str) -> list[ActionItem]: ...


@runtime_checkable
class DocumentSource(Protocol):
    def search_documents(self, account_id: str, query: str | None = None) -> list[Document]: ...


@runtime_checkable
class CommsSource(Protocol):
    def get_threads(self, account_id: str, since: str | None = None) -> list[Thread]: ...


@runtime_checkable
class ActivitySignalSource(Protocol):
    def get_view_events(self, account_id: str, document_id: str | None = None) -> list[ViewEvent]: ...


@runtime_checkable
class MarketNotesSource(Protocol):
    """External company/market notes. A live adapter maps the account to its company/issuer names."""

    def get_market_notes(self, account_id: str, since: str | None = None) -> list[MarketNote]: ...
