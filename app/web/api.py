"""HTTP API and static hosting for the web app (FastAPI). Imported only by `python -m app.cli serve`.

Authorization is structural rather than a convention:
- every route on the `private` router requires a valid session (and, for anything that is not a
  read, the session's CSRF token);
- handlers read data only through a `Workspace` bound to the signed-in user, so a record outside
  that user's scope looks exactly like one that does not exist (404);
- per-user state (assistant conversation, proposals, preferences, snoozes) is keyed by the session's
  username on the server; a client can never name another user.

Nothing here sends email or changes a CRM. No API key or model call is ever exposed to the browser.
"""
from __future__ import annotations

import hmac
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.exceptions import HTTPException as StarletteHTTPException

from .. import insights, recommendations
from ..access import AccessPolicy, Forbidden, NotFound, User
from ..assistant import AssistantService, make_provider
from ..assistant.intents import TONES
from ..audit import AuditLog
from ..auth import AuthError, AuthService, LockedOut, Session
from ..config import Config
from ..drafts import ApprovalGate, ApprovalRequired, DraftStore, InvalidTransition, StaleDraft
from ..orchestrator import Orchestrator
from ..schemas import DraftKind, DraftStatus
from ..userstate import PREF_CHOICES, UserState
from ..workspace import SnapshotCache, Workspace

COOKIE = "rc_session"
DIST = Path(__file__).resolve().parent / "dist"
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}
CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
       "connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; "
       "frame-ancestors 'none'")
NOT_BUILT = ("<!doctype html><meta charset=utf-8><title>Relationship Copilot</title>"
             "<body style='font:16px system-ui;max-width:40rem;margin:4rem auto;padding:0 1rem'>"
             "<h1>Relationship Copilot</h1><p>The API is running, but the web interface has not been built.</p>"
             "<p>Run <code>npm ci &amp;&amp; npm run build</code> in the <code>web/</code> folder, then reload.</p>")


@dataclass
class Services:
    cfg: Config
    orch: Orchestrator
    store: DraftStore
    audit: AuditLog
    gate: ApprovalGate
    auth: AuthService
    state: UserState
    snapshots: SnapshotCache
    policy: AccessPolicy
    assistant: AssistantService

    def workspace(self, user: User) -> Workspace:
        return Workspace(user, self.snapshots.get(), self.policy, self.store, self.cfg)


def build_services(cfg: Config, orch: Orchestrator, store: DraftStore, audit: AuditLog, gate: ApprovalGate,
                   auth: AuthService, provider: Any = None) -> Services:
    state = UserState(cfg)
    provider = provider or make_provider(cfg, audit)
    return Services(cfg, orch, store, audit, gate, auth, state, SnapshotCache(cfg, orch, audit), AccessPolicy(),
                    AssistantService(cfg, state, audit, provider))


# ---------------------------------------------------------------- request bodies
class LoginIn(BaseModel):
    username: str = Field(max_length=200)
    password: str = Field(max_length=500)


class PasswordIn(BaseModel):
    current: str = Field(max_length=500)
    new: str = Field(max_length=500)


class DraftSaveIn(BaseModel):
    subject: str = Field(min_length=1, max_length=300)
    body: str = Field(min_length=1, max_length=20_000)
    base_version: int


class DraftApproveIn(BaseModel):
    """What the reviewer is looking at. Approval is refused unless it matches what is saved."""
    version: int
    subject: str = Field(max_length=300)
    body: str = Field(max_length=20_000)


class DraftRejectIn(BaseModel):
    version: int
    note: str = Field("", max_length=500)


class VersionIn(BaseModel):
    version: int


class RecStateIn(BaseModel):
    key: str = Field(max_length=300)
    state: str = Field(pattern="^(active|dismissed|snoozed)$")
    hours: int | None = None
    note: str = Field("", max_length=500)


class AssistantIn(BaseModel):
    message: str = Field(min_length=1, max_length=4000)
    context: dict[str, Any] | None = None


class SettingsIn(BaseModel):
    prefs: dict[str, Any]


def create_app(svc: Services) -> FastAPI:
    cfg, auth, audit = svc.cfg, svc.auth, svc.audit
    app = FastAPI(title="Relationship Copilot", docs_url=None, redoc_url=None, openapi_url=None)
    run_lock = threading.Lock()

    # ------------------------------------------------------------ dependencies
    def get_session(request: Request) -> Session:
        s = auth.session(request.cookies.get(COOKIE))
        if s is None:
            raise HTTPException(401, "sign in required")
        request.state.user = s.username
        if request.method not in SAFE_METHODS and not hmac.compare_digest(
                request.headers.get("X-CSRF-Token", ""), s.csrf):
            raise HTTPException(403, "missing or invalid CSRF token")
        return s

    def get_user(s: Session = Depends(get_session)) -> User:
        user = auth.get_user(s.username)
        if user is None:  # account removed while signed in
            raise HTTPException(401, "sign in required")
        return user

    def get_ws(user: User = Depends(get_user)) -> Workspace:
        return svc.workspace(user)

    def require_admin(user: User = Depends(get_user)) -> User:
        if not user.is_admin:
            raise Forbidden("administrator role required")
        return user

    public = APIRouter(prefix="/api")
    private = APIRouter(prefix="/api", dependencies=[Depends(get_user)])  # deny by default

    # ------------------------------------------------------------ errors (uniform {"error": ...})
    def err(status: int, message: str, **extra: Any) -> JSONResponse:
        return JSONResponse({"error": message, **extra}, status_code=status)

    @app.exception_handler(StarletteHTTPException)
    async def _http(request: Request, ex: StarletteHTTPException):
        return err(ex.status_code, str(ex.detail))

    @app.exception_handler(RequestValidationError)
    async def _invalid(request: Request, ex: RequestValidationError):
        fields = {".".join(str(p) for p in e["loc"][1:]) or "body": e["msg"] for e in ex.errors()}
        return err(422, "Some of the information sent was missing or invalid.", fields=fields)

    @app.exception_handler(NotFound)
    async def _not_found(request: Request, ex: NotFound):
        return err(404, str(ex) or "not found")

    @app.exception_handler(Forbidden)
    async def _forbidden(request: Request, ex: Forbidden):
        return err(403, str(ex) or "not allowed")

    @app.exception_handler(StaleDraft)
    async def _stale(request: Request, ex: StaleDraft):
        return err(409, str(ex), code="stale")

    @app.exception_handler(InvalidTransition)
    async def _state(request: Request, ex: InvalidTransition):
        return err(409, str(ex), code="invalid_state")

    @app.exception_handler(ApprovalRequired)
    async def _approval(request: Request, ex: ApprovalRequired):
        return err(409, str(ex), code="approval_required")

    @app.exception_handler(ValueError)
    async def _value(request: Request, ex: ValueError):
        return err(400, str(ex))

    @app.exception_handler(Exception)
    async def _crash(request: Request, ex: Exception):
        audit.record("api_error", None, user=getattr(request.state, "user", None), path=request.url.path,
                     error=type(ex).__name__)
        return err(500, "Something went wrong on the server. The problem has been logged.")

    # ------------------------------------------------------------ access log + security headers
    @app.middleware("http")
    async def _guard(request: Request, call_next):
        response = await call_next(request)
        path = request.url.path
        if path.startswith("/api/") and path != "/api/health":
            user = getattr(request.state, "user", None)
            if user:  # every authenticated data access, attributed (the query string is not logged)
                audit.record("api_access", None, user=user, method=request.method, path=path, status=response.status_code)
            elif response.status_code in (401, 403) and path != "/api/login":
                audit.record("api_denied", None, method=request.method, path=path, status=response.status_code)
            response.headers["Cache-Control"] = "no-store"
        elif path.startswith("/assets/"):
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Content-Security-Policy"] = CSP
        return response

    # ------------------------------------------------------------ session
    def session_info(s: Session) -> dict:
        return {"expires_at": s.expires, "server_time": auth.now(), "warn_seconds": cfg.SESSION_WARN_SECONDS}

    @public.get("/health")
    def health():
        return {"ok": True}

    @public.get("/session")
    def session_state(request: Request):
        """Lets the page ask "am I signed in?" and get a plain no. It says nothing about anyone else."""
        return {"authenticated": auth.session(request.cookies.get(COOKIE)) is not None}

    @public.post("/login")
    def login(body: LoginIn, response: Response):
        try:
            s = auth.login(body.username, body.password)
        except LockedOut as ex:
            raise HTTPException(429, str(ex)) from None
        except AuthError as ex:
            raise HTTPException(401, str(ex)) from None
        response.set_cookie(COOKIE, s.token, max_age=cfg.SESSION_TTL_MINUTES * 60, httponly=True,
                            samesite="strict", secure=cfg.COOKIE_SECURE, path="/")
        user = auth.get_user(s.username)
        return {"username": user.username, "name": user.name, "role": user.role}

    @private.post("/logout")
    def logout(response: Response, s: Session = Depends(get_session)):
        auth.logout(s.token)
        response.delete_cookie(COOKIE, path="/", httponly=True, samesite="strict", secure=cfg.COOKIE_SECURE)
        return {"ok": True}

    @private.get("/me")
    def me(s: Session = Depends(get_session), user: User = Depends(get_user)):
        provider = svc.assistant.provider
        return {"username": user.username, "name": user.name, "role": user.role, "csrf": s.csrf,
                "session": session_info(s), "as_of": cfg.now().isoformat(), "clock_pinned": cfg.AS_OF is not None,
                "assistant": {"provider": provider.name, "model_calls": provider.calls_model},
                "brief_model_calls": svc.orch.llm is not None,  # True only when started with --llm
                "prefs": svc.state.prefs(user.username), "snooze_choices_hours": list(cfg.SNOOZE_CHOICES_HOURS)}

    @private.post("/session/refresh")
    def refresh(request: Request):
        s = auth.refresh(request.cookies.get(COOKIE))
        if s is None:
            raise HTTPException(401, "sign in required")
        return session_info(s)

    @private.post("/password")
    def password(body: PasswordIn, request: Request, user: User = Depends(get_user)):
        try:
            ended = auth.change_password(user.username, body.current, body.new,
                                         keep_token=request.cookies.get(COOKIE))
        except LockedOut as ex:
            raise HTTPException(429, str(ex)) from None
        except AuthError as ex:
            raise HTTPException(400, str(ex)) from None
        return {"ok": True, "other_sessions_ended": ended}

    # ------------------------------------------------------------ dashboard, accounts, briefs, sources
    @private.get("/dashboard")
    def dashboard(ws: Workspace = Depends(get_ws)):
        return insights.dashboard(ws, svc.state)

    @private.get("/accounts")
    def accounts(ws: Workspace = Depends(get_ws)):
        return [ws.account_card(c) for c in ws.contexts()]

    @private.get("/accounts/{account_id}")
    def account(account_id: str, ws: Workspace = Depends(get_ws)):
        detail = ws.account_detail(account_id)
        detail["recommendations"] = [r for r in recommendations.for_user(ws, svc.state) if r["account_id"] == account_id]
        return detail

    @private.post("/accounts/{account_id}/run")
    def run_account(account_id: str, ws: Workspace = Depends(get_ws)):
        """Re-read the sources for one account and regenerate its brief (and any new drafts, all
        PENDING_REVIEW). Local computation unless the server was started with --llm, in which case
        the masked context goes to the configured model; either way nothing is sent to a client."""
        ws.ctx(account_id)  # authorise before doing any work
        with run_lock:
            res = svc.orch.run([account_id], requested_by=ws.user.username)
        audit.record("run_requested", res.run_id, user=ws.user.username, account_id=account_id)
        # The run read the sources afresh. Drop the cached picture too, so the account page, the
        # dashboard and the assistant show what the new brief was built from, not what came before.
        svc.snapshots.invalidate()
        ws = svc.workspace(ws.user)
        return {"run_id": res.run_id, "brief": ws.brief_dict(account_id), "hits": len(res.hits),
                "new_drafts": [ws.draft_dict(d) for d in res.drafts]}

    @private.get("/briefs")
    def briefs(ws: Workspace = Depends(get_ws)):
        return ws.briefs()

    @private.get("/briefs/{account_id}")
    def brief(account_id: str, ws: Workspace = Depends(get_ws)):
        return ws.brief_dict(account_id)

    @private.get("/artifacts/{artifact_id}")
    def artifact(artifact_id: str, ws: Workspace = Depends(get_ws)):
        return ws.artifact(artifact_id)

    @private.get("/search")
    def search(q: str = "", ws: Workspace = Depends(get_ws)):
        return ws.search(q[:100])

    @private.post("/snapshot/refresh")
    def refresh_sources(ws: Workspace = Depends(get_ws)):
        svc.snapshots.invalidate()
        return {"ok": True}

    # ------------------------------------------------------------ drafts
    @private.get("/drafts")
    def drafts(status: str | None = None, kind: str | None = None, ws: Workspace = Depends(get_ws)):
        try:
            st = DraftStatus(status) if status else None
            kd = DraftKind(kind) if kind else None
        except ValueError:
            raise HTTPException(400, "unknown status or kind") from None
        return [ws.draft_dict(d) for d in ws.drafts(kd, st)]

    @private.get("/drafts/{draft_id}")
    def draft(draft_id: str, ws: Workspace = Depends(get_ws)):
        return ws.draft_dict(ws.draft(draft_id), with_versions=True)

    @private.put("/drafts/{draft_id}")
    def save_draft(draft_id: str, body: DraftSaveIn, ws: Workspace = Depends(get_ws)):
        d = ws.draft(draft_id)
        if not body.subject.strip() or not body.body.strip():
            raise ValueError("a draft needs a subject and a body")
        saved = svc.store.edit(d.id, ws.user.username, body.subject, body.body, base_version=body.base_version)
        return ws.draft_dict(saved, with_versions=True)

    @private.post("/drafts/{draft_id}/approve")
    def approve_draft(draft_id: str, body: DraftApproveIn, ws: Workspace = Depends(get_ws)):
        d = ws.draft(draft_id)
        done = svc.store.approve(d.id, ws.user.username, expected_version=body.version,
                                 expected_subject=body.subject, expected_body=body.body)
        return ws.draft_dict(done, with_versions=True)

    @private.post("/drafts/{draft_id}/reject")
    def reject_draft(draft_id: str, body: DraftRejectIn, ws: Workspace = Depends(get_ws)):
        d = ws.draft(draft_id)
        return ws.draft_dict(svc.store.reject(d.id, ws.user.username, body.note, expected_version=body.version),
                             with_versions=True)

    @private.post("/drafts/{draft_id}/restore")
    def restore_draft(draft_id: str, body: VersionIn, ws: Workspace = Depends(get_ws)):
        d = ws.draft(draft_id)
        try:
            return ws.draft_dict(svc.store.restore(d.id, ws.user.username, body.version), with_versions=True)
        except KeyError:
            raise NotFound("that version does not exist") from None

    @private.post("/drafts/{draft_id}/release")
    def release_draft(draft_id: str, ws: Workspace = Depends(get_ws)):
        d = ws.draft(draft_id)
        svc.gate.release(d.id)  # refuses unless the stored status is APPROVED; writes to the local outbox only
        audit.record("release_requested", None, user=ws.user.username, draft_id=d.id)
        return svc.workspace(ws.user).draft_dict(ws.draft(draft_id), with_versions=True)  # re-read: now released

    # ------------------------------------------------------------ tasks, recommendations, analytics
    @private.get("/tasks")
    def tasks(ws: Workspace = Depends(get_ws)):
        return {"action_items": ws.action_items(),
                "reminders": [ws.draft_dict(d) for d in ws.drafts(DraftKind.TASK_REMINDER)]}

    @private.get("/recommendations")
    def recs(include_hidden: bool = False, ws: Workspace = Depends(get_ws)):
        return recommendations.for_user(ws, svc.state, include_hidden=include_hidden)

    @private.post("/recommendations/state")
    def rec_state(body: RecStateIn, ws: Workspace = Depends(get_ws)):
        if body.key not in {r["key"] for r in recommendations.build(ws)}:
            raise NotFound("recommendation not found")
        out = svc.state.set_rec_state(ws.user.username, body.key, body.state, body.hours, body.note)
        audit.record("recommendation_state", None, user=ws.user.username, key=body.key, state=body.state,
                     until=out.get("until"))
        return {"key": body.key, **out}

    @private.get("/analytics")
    def analytics(ws: Workspace = Depends(get_ws)):
        return insights.analytics(ws, svc.state, audit)

    # ------------------------------------------------------------ assistant
    @private.post("/assistant/messages")
    def assistant_message(body: AssistantIn, ws: Workspace = Depends(get_ws)):
        ctx = {k: str(v)[:200] for k, v in (body.context or {}).items()
               if k in ("route", "account_id", "draft_id", "rec_key") and isinstance(v, str)}
        return svc.assistant.handle(ws, body.message, ctx)

    @private.get("/assistant/history")
    def assistant_history(ws: Workspace = Depends(get_ws)):
        return svc.assistant.history(ws)

    @private.delete("/assistant/history")
    def assistant_clear(ws: Workspace = Depends(get_ws)):
        svc.assistant.clear(ws)
        return {"ok": True}

    @private.post("/assistant/proposals/{proposal_id}/apply")
    def proposal_apply(proposal_id: str, ws: Workspace = Depends(get_ws)):
        return svc.assistant.apply_proposal(ws, proposal_id)

    @private.post("/assistant/proposals/{proposal_id}/discard")
    def proposal_discard(proposal_id: str, ws: Workspace = Depends(get_ws)):
        return svc.assistant.discard_proposal(ws, proposal_id)

    # ------------------------------------------------------------ settings and administration
    @private.get("/settings")
    def settings(ws: Workspace = Depends(get_ws)):
        provider = svc.assistant.provider
        hidden = [r for r in recommendations.for_user(ws, svc.state, include_hidden=True) if r["state"] != "active"]
        return {"prefs": svc.state.prefs(ws.user.username),
                "choices": {**{k: list(v) for k, v in PREF_CHOICES.items()},
                            "default_snooze_hours": list(cfg.SNOOZE_CHOICES_HOURS), "default_tone": list(TONES)},
                "assistant": {"provider": provider.name, "model_calls": provider.calls_model,
                              "model": getattr(provider, "model", None)},
                "hidden_recommendations": hidden,
                "policy": {"min_password_length": cfg.MIN_PASSWORD_LENGTH,
                           "session_minutes": cfg.SESSION_TTL_MINUTES, "timezone": cfg.TIMEZONE}}

    @private.put("/settings")
    def save_settings(body: SettingsIn, ws: Workspace = Depends(get_ws)):
        return {"prefs": svc.state.set_prefs(ws.user.username, body.prefs)}

    @private.get("/admin/users")
    def admin_users(admin: User = Depends(require_admin)):
        return [{"username": u.username, "name": u.name, "role": u.role} for u in auth.users()]

    @private.get("/admin/audit")
    def admin_audit(limit: int = 100, admin: User = Depends(require_admin)):
        events = list(audit.read())
        keep = [{k: v for k, v in e.items() if k not in ("hash", "prev_hash")} for e in events[-max(1, min(limit, 500)):]]
        return {"total": len(events), "chain_valid": audit.verify_chain(), "events": list(reversed(keep))}

    app.include_router(public)
    app.include_router(private)

    # ------------------------------------------------------------ the web interface (static bundle)
    if (DIST / "assets").is_dir():
        app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")

    @app.api_route("/api/{rest:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"], include_in_schema=False)
    def api_unknown(rest: str):
        raise HTTPException(404, "not found")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str):
        target = (DIST / path).resolve()
        if path and target.is_file() and DIST in target.parents:
            return FileResponse(target)
        index = DIST / "index.html"
        if index.is_file():  # client-side routing: every other path gets the app shell
            return FileResponse(index, headers={"Cache-Control": "no-cache"})
        return HTMLResponse(NOT_BUILT, status_code=503)

    return app


def serve(svc: Services, host: str = "127.0.0.1", port: int = 8765) -> None:
    import uvicorn

    print(f"Relationship Copilot on http://{host}:{port}  (assistant: {svc.assistant.provider.name}; Ctrl+C to stop)")
    uvicorn.run(create_app(svc), host=host, port=port, log_level="warning")
