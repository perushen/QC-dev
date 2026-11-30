"""Minimal review UI + JSON API (stdlib only), bound to localhost, behind a login.

GET  /                      login page, or the review UI once signed in
POST /api/login             {"username":..,"password":..} -> session cookie
POST /api/logout            GET /api/me -> {"username":..,"csrf":..}
GET  /api/briefs            list of briefs     GET /api/briefs/<account_id>
GET  /api/drafts            list of drafts
POST /api/drafts/<id>/approve | reject | edit   (edit body: {"subject":..,"body":..})
POST /api/drafts/<id>/release                   (only works for APPROVED drafts -> local outbox)

Everything under /api except /api/login needs a valid session; POSTs also need the session's
CSRF token in the X-CSRF-Token header. Draft actions are attributed to the signed-in user.
"""
from __future__ import annotations

import hmac
import json
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .auth import AuthError, AuthService, LockedOut, Session
from .config import Config
from .drafts import ApprovalGate, ApprovalRequired, DraftStore, InvalidTransition

COOKIE = "rc_session"
MAX_BODY = 1_000_000

STYLE = """<style>body{font:14px system-ui;max-width:900px;margin:2rem auto;padding:0 1rem}pre{white-space:pre-wrap;background:#f5f5f5;padding:.6rem;border-radius:6px}
.d{border:1px solid #ccc;border-radius:8px;padding:.8rem;margin:.8rem 0}.s{font-weight:600}button{margin-right:.4rem}input,textarea{width:100%;box-sizing:border-box}
.login{max-width:320px}.login input{margin:.2rem 0 .8rem;padding:.4rem}.err{color:#b00020}.who{float:right}</style>"""

LOGIN_PAGE = """<!doctype html><meta charset=utf-8><title>Relationship Copilot - Sign in</title>""" + STYLE + """
<h1>Relationship Copilot</h1><form class=login id=f><label>Username<input id=u autocomplete=username autofocus required></label>
<label>Password<input id=p type=password autocomplete=current-password required></label>
<button>Sign in</button><p class=err id=e role=alert></p></form>
<script>
f.onsubmit=async ev=>{ev.preventDefault();e.textContent='';
 const r=await fetch('/api/login',{method:'POST',body:JSON.stringify({username:u.value,password:p.value})});
 if(r.ok)location.reload();else e.textContent=(await r.json()).error||'Sign-in failed'};
</script>"""

PAGE = """<!doctype html><meta charset=utf-8><title>Relationship Copilot - Review</title>""" + STYLE + """
<p class=who>Signed in as <b id=who></b> · <button onclick="signout()">Sign out</button></p>
<h1>Relationship Copilot</h1><p>Draft-only. Nothing is sent from this tool.</p>
<h2>Briefs</h2><div id=briefs></div><h2>Drafts</h2><div id=drafts></div>
<script>
let csrf='';
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
async function api(p,m='GET',b){const r=await fetch(p,{method:m,headers:m=='POST'?{'X-CSRF-Token':csrf}:{},body:b?JSON.stringify(b):undefined});
 if(r.status==401){location.reload();throw new Error('signed out')}return r.json()}
async function act(id,a,b){const r=await api(`/api/drafts/${id}/${a}`,'POST',b);if(r.error)alert(r.error);load()}
async function signout(){await api('/api/logout','POST');location.reload()}
async function load(){
 const me=await api('/api/me');csrf=me.csrf;document.getElementById('who').textContent=me.username;
 const bs=await api('/api/briefs');document.getElementById('briefs').innerHTML=bs.map(b=>`<details><summary>${esc(b.account_name)}</summary><pre>${esc(b.markdown)}</pre></details>`).join('');
 const ds=await api('/api/drafts');document.getElementById('drafts').innerHTML=ds.map(d=>`<div class=d><span class=s>${esc(d.status)}</span> · ${esc(d.kind)} · to ${esc(d.to)}${d.reviewer?` · reviewed by ${esc(d.reviewer)}`:''}<br><small>why: ${esc(d.rationale)} · sources: ${esc(d.citations.join(', '))}</small>
 <p><input id=s_${d.id} value="${esc(d.subject)}"><textarea id=b_${d.id} rows=6>${esc(d.body)}</textarea></p>
 ${d.status=='PENDING_REVIEW'?`<button onclick="act('${d.id}','edit',{subject:s_${d.id}.value,body:b_${d.id}.value})">Save edit</button><button onclick="act('${d.id}','approve')">Approve</button><button onclick="act('${d.id}','reject')">Reject</button>`:''}
 ${d.status=='APPROVED'?`<button onclick="act('${d.id}','release')">Release to local outbox</button>`:''}</div>`).join('')}
load();
</script>"""


def make_handler(cfg: Config, store: DraftStore, gate: ApprovalGate, auth: AuthService):
    class H(BaseHTTPRequestHandler):
        def _send(self, code: int, body, ctype="application/json", headers: dict | None = None) -> None:
            raw = body.encode() if isinstance(body, str) else json.dumps(body).encode()
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Frame-Options", "DENY")
            for k, v in (headers or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(raw)

        def _token(self) -> str | None:
            c = SimpleCookie(self.headers.get("Cookie", ""))
            return c[COOKIE].value if COOKIE in c else None

        def _session(self) -> Session | None:
            return auth.session(self._token())

        def _body(self) -> dict:
            n = int(self.headers.get("Content-Length") or 0)
            if n > MAX_BODY:
                raise ValueError("request too large")
            data = json.loads(self.rfile.read(n) or b"{}")
            if not isinstance(data, dict):
                raise ValueError("expected a JSON object")
            return data

        def do_GET(self):
            s = self._session()
            if self.path == "/":
                return self._send(200, PAGE if s else LOGIN_PAGE, "text/html; charset=utf-8")
            if not s:
                return self._send(401, {"error": "sign in required"})
            if self.path == "/api/me":
                return self._send(200, {"username": s.username, "csrf": s.csrf})
            if self.path == "/api/drafts":
                return self._send(200, [d.to_dict() for d in store.list()])
            if self.path.startswith("/api/briefs"):
                from .schemas import Brief
                files = sorted(cfg.briefs_dir.glob("*.json"))
                want = self.path.rsplit("/", 1)[-1]
                out = []
                for f in files:
                    if f.stem == want or self.path == "/api/briefs":
                        b = Brief.from_dict(json.loads(f.read_text()))
                        out.append({**b.to_dict(), "markdown": b.to_markdown()})
                return self._send(200, out if self.path == "/api/briefs" else (out[0] if out else {"error": "not found"}))
            self._send(404, {"error": "not found"})

        def do_POST(self):
            try:
                body = self._body()
            except ValueError as e:
                return self._send(400, {"error": str(e)})
            if self.path == "/api/login":
                try:
                    s = auth.login(str(body.get("username", "")), str(body.get("password", "")))
                except LockedOut as e:
                    return self._send(429, {"error": str(e)})
                except AuthError as e:
                    return self._send(401, {"error": str(e)})
                cookie = (f"{COOKIE}={s.token}; HttpOnly; SameSite=Strict; Path=/; "
                          f"Max-Age={cfg.SESSION_TTL_MINUTES * 60}")
                return self._send(200, {"username": s.username}, headers={"Set-Cookie": cookie})

            s = self._session()
            if not s:
                return self._send(401, {"error": "sign in required"})
            if not hmac.compare_digest(self.headers.get("X-CSRF-Token", ""), s.csrf):
                return self._send(403, {"error": "missing or invalid CSRF token"})
            if self.path == "/api/logout":
                auth.logout(s.token)
                return self._send(200, {"ok": True}, headers={"Set-Cookie": f"{COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0"})

            parts = self.path.strip("/").split("/")
            if len(parts) != 4 or parts[:2] != ["api", "drafts"]:
                return self._send(404, {"error": "not found"})
            did, action = parts[2], parts[3]
            who = s.username  # attribution comes from the authenticated session
            try:
                if action == "approve": d = store.approve(did, who)
                elif action == "reject": d = store.reject(did, who)
                elif action == "edit": d = store.edit(did, who, body.get("subject"), body.get("body"))
                elif action == "release": gate.release(did); d = store.get(did)
                else: return self._send(404, {"error": "unknown action"})
                self._send(200, d.to_dict())
            except (InvalidTransition, ApprovalRequired, KeyError) as e:
                self._send(409, {"error": str(e)})

        def log_message(self, *a): pass

    return H


def make_server(cfg: Config, store: DraftStore, gate: ApprovalGate, auth: AuthService, port: int = 8765):
    return ThreadingHTTPServer(("127.0.0.1", port), make_handler(cfg, store, gate, auth))


def serve(cfg: Config, store: DraftStore, gate: ApprovalGate, auth: AuthService, port: int = 8765) -> None:
    srv = make_server(cfg, store, gate, auth, port)
    print(f"Review UI on http://127.0.0.1:{port}  (Ctrl+C to stop)")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
