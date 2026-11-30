"""Append-only, hash-chained structured audit log (JSONL).

The class exposes only `record()` (append) and read helpers -- there is deliberately no
update/delete API. Each entry embeds the previous entry's hash so tampering is detectable.
"""
from __future__ import annotations

import hashlib
import json
import threading
from pathlib import Path
from typing import Any, Iterator


class AuditLog:
    def __init__(self, path: Path, actor: str, clock) -> None:
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.actor = actor
        self._clock = clock
        self._lock = threading.Lock()
        self._prev = self._last_hash()

    def _last_hash(self) -> str:
        last = ""
        for e in self.read():
            last = e["hash"]
        return last or "GENESIS"

    @staticmethod
    def _digest(body: dict[str, Any], prev: str) -> str:
        return hashlib.sha256((prev + json.dumps(body, sort_keys=True, default=str)).encode()).hexdigest()

    def record(self, event: str, run_id: str | None = None, **fields: Any) -> dict[str, Any]:
        with self._lock:
            body = {"ts": self._clock().isoformat(), "actor": self.actor, "run_id": run_id,
                    "event": event, **fields}
            entry = {**body, "prev_hash": self._prev, "hash": self._digest(body, self._prev)}
            with open(self.path, "a", encoding="utf-8") as f:  # append-only
                f.write(json.dumps(entry, default=str) + "\n")
            self._prev = entry["hash"]
            return entry

    def read(self) -> Iterator[dict[str, Any]]:
        if not self.path.exists():
            return
        with open(self.path, encoding="utf-8") as f:
            for line in f:
                if line.strip():
                    yield json.loads(line)

    def verify_chain(self) -> bool:
        prev = "GENESIS"
        for e in self.read():
            body = {k: v for k, v in e.items() if k not in ("prev_hash", "hash")}
            if e["prev_hash"] != prev or e["hash"] != self._digest(body, prev):
                return False
            prev = e["hash"]
        return True
