"""Deterministic intent routing for the assistant. No model is involved here.

`route()` maps a message to an `Intent` with ordered keyword rules. Messages the rules cannot place
come back as "unknown"; only then may a model-backed provider be asked to classify them.
"""
from __future__ import annotations

import re
from dataclasses import dataclass

INTENTS = ("help", "priorities", "meetings", "overdue", "tasks", "drafts", "stale", "accounts",
           "summarize_account", "timeline", "gaps", "brief", "investigate", "show_draft", "rewrite_draft",
           "approve_draft", "reject_draft", "release_draft", "send", "question", "unknown")
TONES = ("formal", "friendly", "concise")


@dataclass
class Intent:
    name: str
    tone: str | None = None
    instruction: str | None = None  # free-text change request, when it is more than a tone
    draft_id: str | None = None
    account_hint: str | None = None  # an account name suggested by a model; re-resolved by the caller
    source: str = "rules"  # rules | model


_TONE_RULES = (
    ("formal", r"\b(formal(ly)?|professional(ly)?|polish(ed)?|business-?like)\b"),
    ("friendly", r"\b(friend(ly|lier)|warm(er|ly)?|casual|informal|personable|approachable|relaxed|soften|softer)\b"),
    ("concise", r"\b(concise(ly)?|short(er|en)?|briefer|more brief|tight(er|en)?|trim|succinct|less wordy|cut (it )?down)\b"),
)
_REWRITE = re.compile(
    r"\b(re-?write|reword|rephrase|redraft|polish|shorten|tighten|trim|soften|simplify|tone)\b"
    r"|\bmake (it|this|that|the (draft|email|message|follow-?up|reminder|subject))\b"
    r"|\b(more|less|bit|little)\s+(formal|friendly|concise|casual|warm|professional|direct|brief|polite)\b"
    r"|\b(friendlier|warmer|shorter|briefer|politer)\b"
    r"|\b(add|insert|include|mention|remove|delete|drop|replace|change)\b.*\b(line|sentence|paragraph|subject|greeting|sign-?off|draft|email)\b",
    re.I)
_EDIT_VERBS = re.compile(r"\b(add|insert|include|mention|remove|delete|drop|replace|change|say|ask|propose|suggest|invite|offer)\b", re.I)
_DRAFT_ID = re.compile(r"\bdrf_[0-9a-f]{6,}\b")

# Ordered: the first rule that matches wins.
_RULES: tuple[tuple[str, re.Pattern[str]], ...] = tuple((name, re.compile(rx, re.I)) for name, rx in (
    ("send", r"^(please )?send\b|\b(can|could|will) you send\b|\bsend (it|this|that|the (draft|email|follow-?up|message))\b|\bemail (it|this) to\b"),
    ("approve_draft", r"\bapprov(e|al)\b|\bsign[- ]?off\b"),
    ("reject_draft", r"\breject\b|\bdiscard the draft\b|\bbin (it|the draft)\b"),
    ("release_draft", r"\brelease\b|\boutbox\b"),
    ("investigate", r"\bwhy\b|\bexplain\b|\binvestigate\b|\breason(s|ing)?\b|\bevidence\b|\bwhat('s| is) behind\b|\bhow (do|did) you know\b|\bjustif"),
    ("timeline", r"\btimeline\b|\bhistory\b|\bwhat happened\b|\bchronolog|\b(recent|latest) activity\b"),
    ("gaps", r"\bgaps?\b|\bmissing\b|\b(don'?t|do not) (we )?know\b|\bunknowns?\b|\bincomplete\b"),
    ("show_draft", r"\b(show|open|see|view|read|pull up|display)\b.*\b(draft|follow-?up|email|reminder)\b(?!s)|\bthe draft for\b"),
    ("drafts", r"\bdrafts\b|\b(needs?|waiting for|awaiting|to) (my )?review\b|\bpending (emails|follow-?ups)\b"),
    ("brief", r"\b(show|open|see|read|generate|create|build|refresh|the|a|my) brief\b|\bbrief for\b|\bprep(are)? (me )?for\b|\btalking points\b"),
    ("summarize_account", r"\bsummar|\boverview\b|\btell me about\b|\bwhat do we know\b|\b(latest|update) on\b|\bbrief me\b|\bcatch me up\b|\bwhere are we with\b|\bstatus of\b|\bhow are things with\b"),
    ("meetings", r"\bmeetings?\b|\bcalendar\b|\bagenda\b|\bwho am i (seeing|meeting)\b"),
    ("overdue", r"\boverdue\b|\blate\b|\bwhat do (i|we) owe\b|\boutstanding\b|\bbehind on\b"),
    ("tasks", r"\btasks?\b|\baction items?\b|\bto-?dos?\b|\bactions\b|\breminders\b"),
    ("stale", r"\bstale\b|\bquiet\b|\b(haven'?t|not)\b.{0,12}\bheard\b|\bno contact\b|\bgone cold\b|\bneglect|\bsilent\b|\bout of touch\b"),
    ("priorities", r"\bpriorit|\bfocus\b|\btoday\b|\burgent\b|\bimportant\b|\bwhat should i\b|\bwhat do i need\b|\bnext steps?\b|\brecommend|\bwhat'?s next\b|\battention\b|\bto do\b"),
    ("accounts", r"\baccounts\b|\bclients\b|\bportfolio\b|\bmy book\b|\bcoverage\b|\bwho do i cover\b"),
    ("help", r"\bhelp\b|\bwhat can you do\b|\bhow do (i|you)\b|^(hi|hello|hey|good (morning|afternoon))\b"),
))


def detect_tone(text: str) -> str | None:
    for tone, rx in _TONE_RULES:
        if re.search(rx, text, re.I):
            return tone
    return None


def route(message: str) -> Intent:
    text = message.strip()
    m = _DRAFT_ID.search(text)
    draft_id = m.group(0) if m else None
    low = text.lower().replace("’", "'")
    if _REWRITE.search(low):
        tone = detect_tone(low)
        needs_text = bool(_EDIT_VERBS.search(low)) or tone is None
        return Intent("rewrite_draft", tone=tone, instruction=text if needs_text else None, draft_id=draft_id)
    for name, rx in _RULES:
        if rx.search(low):
            return Intent(name, draft_id=draft_id)
    return Intent("unknown", draft_id=draft_id)


# ------------------------------------------------------------------ "did the user name something?"
_OBJECTS = (
    re.compile(r"\bwhy (?:is|are|was|were) (.+?) (?:flagged|urgent|recommended|a priority|important|stale|overdue|"
               r"listed|on (?:my|the) list)\b", re.I),
    re.compile(r"\b(?:about|on|for|with|of|at|regarding|summari[sz]e|investigate|explain|open|show)\s+(.+)$", re.I),
)
_GENERIC = set("""
a an the it its this that these those them they their there here my me i you your our we us one ones first second
third top account accounts client clients prospect prospects draft drafts email emails message messages follow up
followup follow-up reminder reminders brief briefs meeting meetings timeline history summary overview status update
latest recommendation recommendations recommended priority priorities task tasks action actions item items today
tomorrow yesterday week month year quarter now recent recently next last upcoming soon pending overdue urgent open
more less formal formally friendly friendlier concise shorter short tone please thanks thank and or in is are was be
been do does did have has what why how when who which all any some each every review reviews work day morning
afternoon detail details list everything anything something relationship relationships stale quiet missing gaps gap
know data sources source evidence call version changes change flagged important monday tuesday wednesday thursday
friday saturday sunday january february march april may june july august september october november december
for with about from into onto over under than then also just only very much many per via not but can could
would should will shall want need like get got see say tell give make made let
""".split())


def unresolved_name(message: str) -> str | None:
    """If the message appears to name a specific thing (an account) return that phrase, else None.

    Used only when no visible account matched: it stops "summarise <unknown name>" from being
    silently answered about whichever account the conversation was last on.
    """
    text = message.strip().rstrip("?.! ")
    for rx in _OBJECTS:
        m = rx.search(text)
        if not m:
            continue
        phrase = m.group(1).strip()
        words = [w.lower().removesuffix("'s") for w in re.findall(r"[A-Za-z][A-Za-z'-]+", phrase) if len(w) >= 3]
        if any(w not in _GENERIC for w in words):
            return phrase
    return None
