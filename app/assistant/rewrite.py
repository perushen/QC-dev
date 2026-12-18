"""Rule-based tone adjustments (the mock assistant's rewrite engine), a word-level diff, and a lint
that flags risky content in any proposed rewrite, whichever provider wrote it."""
from __future__ import annotations

import difflib
import re

from ..config import Config

_APOS = "['’]"
_EXPAND = (("I" + _APOS + "m", "I am"), ("I" + _APOS + "ll", "I will"), ("I" + _APOS + "d", "I would"),
           ("I" + _APOS + "ve", "I have"), ("we" + _APOS + "re", "we are"), ("we" + _APOS + "ll", "we will"),
           ("we" + _APOS + "ve", "we have"), ("can" + _APOS + "t", "cannot"), ("don" + _APOS + "t", "do not"),
           ("doesn" + _APOS + "t", "does not"), ("won" + _APOS + "t", "will not"), ("it" + _APOS + "s", "it is"),
           ("that" + _APOS + "s", "that is"), ("you" + _APOS + "re", "you are"), ("you" + _APOS + "ll", "you will"),
           ("haven" + _APOS + "t", "have not"), ("hasn" + _APOS + "t", "has not"), ("isn" + _APOS + "t", "is not"),
           ("didn" + _APOS + "t", "did not"), ("couldn" + _APOS + "t", "could not"), ("wouldn" + _APOS + "t", "would not"))
_CONTRACT = (("I am", "I'm"), ("I will", "I'll"), ("I would", "I'd"), ("I have", "I've"), ("we are", "we're"),
             ("we will", "we'll"), ("do not", "don't"), ("cannot", "can't"), ("it is", "it's"))
_SIGNOFF = r"(Best regards|Kind regards|Warm regards|Yours sincerely|Regards|Many thanks|Cheers|Best|Thanks)"

_FORMAL = (
    (r"^(Hi|Hello|Hey) there,", "Good day,"),
    (r"^(Hi|Hello|Hey)\s+([^,\n]+),", r"Dear \2,"),
    (r"\bI (just )?wanted to follow up\b", "I am writing to follow up"),
    (r"\bJust (checking in|following up)\b", "I am following up"),
    (r"\bThanks\b(?! to)", "Thank you"),
    (r"(^|(?<=[.!?]\s)|(?<=\n))Happy to jump on a short call at your convenience\.", r"\1I would be pleased to arrange a short call at a time convenient to you."),
    (r"(^|(?<=[.!?]\s)|(?<=\n))Happy to\b", r"\1I would be pleased to"),
    (r"\bjump on a (short|quick) call\b", r"arrange a short call"),
    (r"\bget that to you\b", "send that to you"),
    (r"(^|(?<=[.!?]\s)|(?<=\n))Let me know\b", r"\1Please let me know"),
    (r"\bASAP\b", "as soon as possible"),
)
_FRIENDLY = (
    (r"^Dear\s+([^,\n]+),", r"Hi \1,"),
    (r"^Good day,", "Hi there,"),
    (r"\bI am writing to follow up\b", "I wanted to follow up"),
    (r"\bHave you had a chance to review\b", "Have you had a chance to look through"),
    (r"\bat your convenience\b", "whenever suits you"),
    (r"\bat a time convenient to you\b", "whenever suits you"),
    (r"\bshort call\b", "quick call"),
    (r"\bI would be pleased to\b", "I'd be glad to"),
    (r"(^|(?<=[.!?]\s)|(?<=\n))Please let me know\b", r"\1Just let me know"),
)
_CONCISE = (
    (r"\bI hope (you(" + _APOS + r"re| are) (keeping )?well|this (email |message )?finds you well)\.\s*", ""),
    (r"\bI (just )?wanted to follow up on\b", "Following up on"),
    (r"\bI am writing to follow up on\b", "Following up on"),
    (r", and is there anything I can clarify or any questions I can take back to the team\?", ", and is there anything I can clarify?"),
    (r"\bI(" + _APOS + r"m| am) also conscious that we still owe you\b", "We still owe you"),
    (r", and I(" + _APOS + r"ll| will) (get|send) that to you shortly\.", ", which I'll send shortly."),
    (r"\bHappy to jump on a (short|quick) call (at your convenience|whenever suits you)\.", "Happy to do a short call."),
    (r"\bI would be pleased to arrange a short call at a time convenient to you\.", "Happy to do a short call."),
    (r"\bplease do not hesitate to\b", "please"),
    (r"\bin order to\b", "to"),
    (r"\bat this point in time\b", "now"),
    (r"\bdue to the fact that\b", "because"),
    (r"\bwith regards? to\b", "on"),
    (r"\bI would like to\b", "I'd like to"),
    (r"\s+at your convenience\b", ""),
)


def _sub_all(text: str, rules) -> str:
    for rx, rep in rules:
        text = re.sub(rx, rep, text, flags=re.M)
    return text


def _words(text: str, pairs) -> str:
    for a, b in pairs:
        text = re.sub(rf"\b{a}\b", b, text)
        text = re.sub(rf"\b{a[0].upper() + a[1:]}\b", b[0].upper() + b[1:], text)
    return text


def _signoff(text: str, new: str) -> str:
    return re.sub(rf"(\n\s*){_SIGNOFF}(,?)(\s*(\n.*)?)$", rf"\g<1>{new}\g<3>\g<4>", text, count=1, flags=re.S)


def _tidy(text: str) -> str:
    text = re.sub(r"[ \t]{2,}", " ", text)
    text = re.sub(r" +([,.;:?!])", r"\1", text)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def apply_tone(subject: str, body: str, tone: str) -> tuple[str, str]:
    """Deterministic tone change. Facts are never added or removed, only phrasing."""
    if tone == "formal":
        out = _signoff(_words(_sub_all(body, _FORMAL), _EXPAND), "Kind regards")
    elif tone == "friendly":
        out = _words(_sub_all(body, _FRIENDLY), _CONTRACT)
        if not re.search(r"\bhope (you|this)\b", out, re.I):
            # put a warm opener at the start of the first paragraph after the greeting
            out = re.sub(r"^([^\n]+,\n\n)(?=\S)", r"\1I hope you're well. ", out, count=1)
        out = _signoff(out, "Warm regards")
    elif tone == "concise":
        out = _sub_all(body, _CONCISE)
    else:
        raise ValueError(f"unknown tone '{tone}'")
    return subject, _tidy(out)


# ------------------------------------------------------------------ diff
def word_diff(before: str, after: str) -> list[dict]:
    """Word-level diff as [{op: equal|delete|insert, text}] (whitespace preserved)."""
    a, b = re.findall(r"\s+|\S+", before), re.findall(r"\s+|\S+", after)
    out: list[dict] = []
    for op, i1, i2, j1, j2 in difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes():
        if op == "equal":
            out.append({"op": "equal", "text": "".join(a[i1:i2])})
            continue
        if i2 > i1:
            out.append({"op": "delete", "text": "".join(a[i1:i2])})
        if j2 > j1:
            out.append({"op": "insert", "text": "".join(b[j1:j2])})
    return out


# ------------------------------------------------------------------ lint
_TRACKING = re.compile(r"\b(viewed|opened (the|our|your) (document|proposal|deck|attachment|file)|track(ed|ing)|"
                       r"read receipts?|views? (of|on) the (document|proposal|deck))\b", re.I)
_URL = re.compile(r"https?://\S+|\bwww\.\S+", re.I)
_PLACEHOLDER = re.compile(r"\[[A-Z_]+_\d+\]")
_KIND = {"EMAIL": "email address", "ACCOUNT_NO": "account number", "PHONE": "phone number", "TAX_ID": "tax identifier"}


def lint(cfg: Config, before: str, after: str) -> list[str]:
    """Warnings a reviewer should see before accepting a rewrite. Only things the rewrite introduced."""
    warnings = []
    if _TRACKING.search(after) and not _TRACKING.search(before):
        warnings.append("Mentions document views or tracking. Clients are not told their activity is tracked.")
    for rule, rx in cfg.compiled_mask_rules():
        new = set(rx.findall(after)) - set(rx.findall(before))
        if new:
            warnings.append(f"Contains a new {_KIND.get(rule.placeholder, 'identifier')} that is not in the saved draft. Check it before applying.")
    if set(_URL.findall(after)) - set(_URL.findall(before)):
        warnings.append("Contains a new link that is not in the saved draft.")
    if _PLACEHOLDER.search(after) and not _PLACEHOLDER.search(before):
        warnings.append("Contains a masked placeholder (for example [EMAIL_1]) that was not resolved.")
    if len(after) > 2 * len(before) + 200:
        warnings.append("Considerably longer than the saved draft.")
    return warnings
