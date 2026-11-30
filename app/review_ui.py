"""Minimal review UI + JSON API (stdlib only), bound to localhost.

GET  /                      single-page review UI
GET  /api/briefs            list of briefs     GET /api/briefs/<account_id>
GET  /api/drafts            list of drafts
POST /api/drafts/<id>/approve | reject | edit   (edit body: {"subject":..,"body":..})
POST /api/drafts/<id>/release                   (only works for APPROVED drafts -> local outbox)
"""
from __future__ import annotations

import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .config import Config
from .drafts import ApprovalGate, ApprovalRequired, DraftStore, InvalidTransition

PAGE = """<!doctype html><meta charset=utf-8><title>Relationship Copilot - Review</title>
<style>body{font:14px system-ui;max-width:900px;margin:2rem auto;padding:0 1rem}pre{white-space:pre-wrap;background:#f5f5f5;padding:.6rem;border-radius:6px}
.d{border:1px solid #ccc;border-radius:8px;padding:.8rem;margin:.8rem 0}.s{font-weight:600}button{margin-right:.4rem}input,textarea{width:100%;box-sizing:border-box}</style>
<h1>Relationship Copilot</h1><p>Draft-only. Nothing is sent from this tool.</p>
<h2>Briefs</h2><div id=briefs></div><h2>Drafts</h2><div id=drafts></div>
<script>
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
async function api(p,m='GET',b){const r=await fetch(p,{method:m,body:b?JSON.stringify(b):undefined});return r.json()}
async function act(id,a,b){const r=await api(`/api/drafts/${id}/${a}`,'POST',b);if(r.error)alert(r.error);load()}
async function load(){
 const bs=await api('/api/briefs');document.getElementById('briefs').innerHTML=bs.map(b=>`<details><summary>${esc(b.account_name)}</summary><pre>${esc(b.markdown)}</pre></details>`).join('');
 const ds=await api('/api/drafts');document.getElementById('drafts').innerHTML=ds.map(d=>`<div class=d><span class=s>${esc(d.status)}</span> · ${esc(d.kind)} · to ${esc(d.to)}<br><small>why: ${esc(d.rationale)} · sources: ${esc(d.citations.join(', '))}</small>
 <p><input id=s_${d.id} value="${esc(d.subject)}"><textarea id=b_${d.id} rows=6>${esc(d.body)}</textarea></p>
 ${d.status=='PENDING_REVIEW'?`<button onclick="act('${d.id}','edit',{subject:s_${d.id}.value,body:b_${d.id}.value})">Save edit</button><button onclick="act('${d.id}','approve')">Approve</button><button onclick="act('${d.id}','reject')">Reject</button>`:''}
 ${d.status=='APPROVED'?`<button onclick="act('${d.id}','release')">Release to local outbox</button>`:''}</div>`).join('')}
load();
</script>"""


def make_handler(cfg: Config, store: DraftStore, gate: ApprovalGate):
    class H(BaseHTTPRequestHandler):
        def _send(self, code: int, body, ctype="application/json") -> None:
            raw = body.encode() if isinstance(body, str) else json.dumps(body).encode()
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self):
            if self.path == "/":
                return self._send(200, PAGE, "text/html; charset=utf-8")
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
            parts = self.path.strip("/").split("/")
            if len(parts) != 4 or parts[:2] != ["api", "drafts"]:
                return self._send(404, {"error": "not found"})
            did, action = parts[2], parts[3]
            n = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(n) or b"{}")
            who = cfg.ACTOR  # real deployment: derive from authenticated session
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


def serve(cfg: Config, store: DraftStore, gate: ApprovalGate, port: int = 8765) -> None:
    srv = ThreadingHTTPServer(("127.0.0.1", port), make_handler(cfg, store, gate))
    print(f"Review UI on http://127.0.0.1:{port}  (Ctrl+C to stop)")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
