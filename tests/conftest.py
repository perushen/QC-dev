from dataclasses import replace

import pytest

from app.cli import build
from app.config import Config


@pytest.fixture
def cfg(tmp_path):
    return replace(Config(), DATA_DIR=tmp_path / "data")


@pytest.fixture
def env(cfg):
    orch, store, audit, gate = build(cfg)
    return cfg, orch, store, audit, gate
