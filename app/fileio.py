"""Files shared by several threads and processes: a cross-process lock and all-or-nothing writes.

The data directory is used at the same time by the web server (many threads), scheduled runs and
commands typed in a terminal. Standard library only.
"""
from __future__ import annotations

import os
import secrets
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

try:  # POSIX
    import fcntl
except ImportError:  # Windows
    fcntl = None
    import msvcrt

LOCK_WAIT_SECONDS = 10.0
REPLACE_WAIT_SECONDS = 2.0


@contextmanager
def file_lock(path: Path) -> Iterator[None]:
    """Hold an exclusive lock that every process using the same lock file respects.

    The lock is taken on a small file of its own, never on the data file, so reading the data is
    not blocked on systems where locks are mandatory. It is not re-entrant: do not nest it."""
    with open(path, "a+b") as f:
        if fcntl is not None:
            fcntl.flock(f.fileno(), fcntl.LOCK_EX)
        else:
            deadline = time.monotonic() + LOCK_WAIT_SECONDS
            while True:
                f.seek(0)
                try:
                    msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
                    break
                except OSError:
                    if time.monotonic() >= deadline:
                        raise
                    time.sleep(0.01)
        try:
            yield
        finally:
            if fcntl is not None:
                fcntl.flock(f.fileno(), fcntl.LOCK_UN)
            else:
                f.seek(0)
                msvcrt.locking(f.fileno(), msvcrt.LK_UNLCK, 1)


def atomic_write_text(path: Path, text: str, mode: int = 0o666) -> None:
    """Replace `path` with `text` in one step.

    A reader sees the old file or the new one, never a half-written one, and a crash part-way
    leaves the old file in place. `mode` is the widest permission the file may have from the
    moment it exists (the process umask still narrows it)."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.{threading.get_ident()}.{secrets.token_hex(4)}.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        deadline = time.monotonic() + REPLACE_WAIT_SECONDS
        while True:
            try:
                os.replace(tmp, path)
                break
            except PermissionError:
                # Windows refuses to replace a file that another program has open at that instant.
                if os.name != "nt" or time.monotonic() >= deadline:
                    raise
                time.sleep(0.02)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
