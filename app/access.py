"""Who may see what. The single place authorization rules live.

Roles:
- "rm"    relationship manager: sees accounts they own or are listed on (`Account.coverage`).
- "admin" sees every account (team lead / compliance), and the user list.

Everything else (briefs, drafts, tasks, artifacts, recommendations, assistant answers) inherits
visibility from its account. Code that serves a user must go through `app.workspace.Workspace`,
which applies this policy; something outside a user's scope is reported as not found, so its
existence is never revealed.
"""
from __future__ import annotations

from dataclasses import dataclass

ROLES = ("rm", "admin")


@dataclass(frozen=True)
class User:
    username: str
    role: str = "rm"
    name: str = ""

    @property
    def is_admin(self) -> bool:
        return self.role == "admin"


class NotFound(LookupError):
    """Missing, or not visible to this user (deliberately indistinguishable)."""


class Forbidden(PermissionError):
    """The user is known and the resource is not secret, but their role may not do this."""


class AccessPolicy:
    def can_view_account(self, user: User, account) -> bool:
        return user.is_admin or account.owner == user.username or user.username in account.coverage
