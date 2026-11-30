"""Reversible-in-memory masking of PII/identifiers before any external model call."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from .config import Config


@dataclass
class Masker:
    cfg: Config
    mapping: dict[str, str] = field(default_factory=dict)  # original -> placeholder
    counts: dict[str, int] = field(default_factory=dict)
    _rules: list = field(default_factory=list)

    def __post_init__(self) -> None:
        self._rules = self.cfg.compiled_mask_rules()

    def mask_text(self, text: str) -> str:
        for rule, rx in self._rules:
            def sub(m, rule=rule):
                orig = m.group(0)
                if orig not in self.mapping:
                    n = self.counts.get(rule.placeholder, 0) + 1
                    self.counts[rule.placeholder] = n
                    self.mapping[orig] = f"[{rule.placeholder}_{n}]"
                return self.mapping[orig]

            text = rx.sub(sub, text)
        return text

    def mask(self, obj: Any) -> Any:
        """Recursively mask all strings in a JSON-like structure."""
        if isinstance(obj, str):
            return self.mask_text(obj)
        if isinstance(obj, (list, tuple, set)):
            return [self.mask(x) for x in obj]
        if isinstance(obj, dict):
            return {k: self.mask(v) for k, v in obj.items()}
        return obj

    def unmask_text(self, text: str) -> str:
        for orig, ph in self.mapping.items():
            text = text.replace(ph, orig)
        return text

    def stats(self) -> dict[str, int]:
        return dict(self.counts)
