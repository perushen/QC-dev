"""Append-only, hash-chained structured audit log (JSONL).

The class exposes only `record()` (append) and read helpers -- there is deliberately no
update/delete API. Each entry embeds the previous entry's hash so tampering is detectable.

Several programs can write to the same log at once: the web server, a scheduled run, a command
typed in a terminal. So every append takes a lock file shared by all of them and chains to the
entry that is last in the file at that moment, not to the last one this process happened to write.
Without that, two honest writers would produce a chain that looks tampered with.
"""
from __future__ import annotations

import hashlib
import json
import os
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

from .fileio import file_lock

GENESIS = "GENESIS"


class AuditLog:
    def __init__(self, path: Path, actor: str, clock) -> None:
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.actor = actor
        self._clock = clock
        self._lock = threading.Lock()  # this process's threads; the lock file covers other processes
        self._lock_path = self.path.with_name(self.path.name + ".lock")
        with self._exclusive():
            self._tail_hash()  # fail at start-up, not at the first action, if the log cannot be read

    @contextmanager
    def _exclusive(self) -> Iterator[None]:
        with self._lock, file_lock(self._lock_path):
            yield

    def _tail_hash(self) -> str:
        """Hash of the entry that is last in the file right now, whoever wrote it."""
        try:
            f = open(self.path, "rb")
        except FileNotFoundError:
            return GENESIS
        with f:
            pos = f.seek(0, os.SEEK_END)
            data = b""
            while pos > 0:
                step = min(65536, pos)
                pos -= step
                f.seek(pos)
                data = f.read(step) + data
                text = data.rstrip()
                cut = text.rfind(b"\n")
                if text and (cut != -1 or pos == 0):
                    return json.loads(text[cut + 1:])["hash"]
        return GENESIS

    @staticmethod
    def _digest(body: dict[str, Any], prev: str) -> str:
        return hashlib.sha256((prev + json.dumps(body, sort_keys=True, default=str)).encode()).hexdigest()

    def record(self, event: str, run_id: str | None = None, **fields: Any) -> dict[str, Any]:
        with self._exclusive():
            prev = self._tail_hash()
            body = {"ts": self._clock().isoformat(), "actor": self.actor, "run_id": run_id,
                    "event": event, **fields}
            entry = {**body, "prev_hash": prev, "hash": self._digest(body, prev)}
            with open(self.path, "a", encoding="utf-8") as f:  # append-only
                f.write(json.dumps(entry, default=str) + "\n")
            return entry

    def read(self) -> Iterator[dict[str, Any]]:
        """Every entry, oldest first. The file is read under the lock, so a reader never sees half
        of an entry that another process is in the middle of writing."""
        with self._exclusive():
            try:
                with open(self.path, encoding="utf-8") as f:
                    lines = f.readlines()
            except FileNotFoundError:
                return
        for line in lines:
            if line.strip():
                yield json.loads(line)

    def verify_chain(self) -> bool:
        prev = GENESIS
        for e in self.read():
            body = {k: v for k, v in e.items() if k not in ("prev_hash", "hash")}
            if e["prev_hash"] != prev or e["hash"] != self._digest(body, prev):
                return False
            prev = e["hash"]
        return True
