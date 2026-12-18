"""Throwaway server for the browser tests and for taking screenshots.

Builds the real application on a temporary data directory with the mock data and the demo logins,
and adds two test-only routes: POST /__e2e__/reset swaps in a completely fresh instance so every
test starts from the same state, and GET /__e2e__/has-key answers true or false (never the value)
so the "no key reaches the browser" test can show that there was a value to leak. Nothing here
ships: the product is started with `python -m app.cli serve`, which has no such routes.

    python web/e2e/server.py [port]
"""
from __future__ import annotations

import os
import shutil
import sys
import tempfile
from dataclasses import replace
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from app.auth import AuthService  # noqa: E402
from app.cli import DEMO_USERS, build  # noqa: E402
from app.config import Config  # noqa: E402
from app.web.api import build_services, create_app  # noqa: E402

# A test-only password for logins that exist only inside the temporary directory.
PASSWORD = os.environ.get("RC_E2E_PASSWORD", "correct horse battery")


class Resettable:
    """The application, replaceable between tests."""

    def __init__(self) -> None:
        self.dir: Path | None = None
        self.app = self._fresh()

    def _fresh(self):
        if self.dir:
            shutil.rmtree(self.dir, ignore_errors=True)
        self.dir = Path(tempfile.mkdtemp(prefix="rc-e2e-"))
        # Fewer hash rounds than production so each test's sign-in is quick; nothing else differs.
        cfg = replace(Config(), DATA_DIR=self.dir, ACTOR="system:web", PASSWORD_HASH_ITERATIONS=1000)
        orch, store, audit, gate = build(cfg)
        orch.run()
        auth = AuthService(cfg, audit)
        for username, role, name in DEMO_USERS:
            auth.add_user(username, PASSWORD, role, name)
        return create_app(build_services(cfg, orch, store, audit, gate, auth))

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and scope["path"] == "/__e2e__/reset" and scope["method"] == "POST":
            self.app = self._fresh()
            await send({"type": "http.response.start", "status": 204, "headers": []})
            await send({"type": "http.response.body", "body": b""})
            return
        if scope["type"] == "http" and scope["path"] == "/__e2e__/has-key" and scope["method"] == "GET":
            body = b'{"has_key": true}' if os.environ.get("ANTHROPIC_API_KEY") else b'{"has_key": false}'
            await send({"type": "http.response.start", "status": 200, "headers": [(b"content-type", b"application/json")]})
            await send({"type": "http.response.body", "body": body})
            return
        await self.app(scope, receive, send)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(Resettable(), host="127.0.0.1", port=int(sys.argv[1]) if len(sys.argv) > 1 else 8799, log_level="warning")
