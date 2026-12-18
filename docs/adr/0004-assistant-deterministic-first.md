# 0004 — The assistant is a code-driven workflow with a provider seam

Status: accepted (Phase 2.5)

## Context
The brief asks for a conversational assistant that understands natural language, retrieves through
the existing services, proposes rewrites and explains recommendations. It also asks to preserve a
deterministic mock mode, to minimise model calls, never to expose a key to the browser, and to keep
every consequential action with a person. The assistant reads client correspondence and third-party
market notes, so text it processes may contain instructions written by someone else.

## Decision
1. **A workflow, not an agent.** A message is routed to one of 21 intents, a handler written in
   Python fetches data through the caller's `Workspace` ([0003](0003-user-scoped-workspace.md)) and
   returns text plus typed blocks for the interface (account cards, cited points, timelines,
   priority lists, draft editors, rewrite proposals, confirmations). No model chooses which tool to
   call and there is no tool-use loop. The application decides what is read; a model, when
   present, only fills in three well-defined gaps.
2. **Rules first.** `route()` in `app/assistant/intents.py` is an ordered list of patterns. In the
   built-in mode nothing else runs: priorities, meetings, overdue items, tasks, drafts, quiet
   relationships, account summaries, timelines, gaps, briefs, "why is this recommended", showing a
   draft and tone rewrites are all computed from cited data without a model.
3. **Two providers behind one interface** (`AssistantProvider`):

   | | `mock` (default) | `claude` |
   |---|---|---|
   | Model calls | none | only the three below |
   | A message the rules cannot place | "I'm not sure how to help with that", with suggestions | one classification call at low effort, returning an intent from the fixed list |
   | Rewrite a draft | formal, friendlier or more concise, by rule | written by the model, which is given the draft and no other account data; the built-in rules are the fallback if the model is unavailable |
   | An open question | declined | answered from the person's sources; every point must cite a record |

   The provider is `mock` unless the server is started with `serve --assistant claude` (or
   `Config.ASSISTANT_PROVIDER = "claude"`). A key in the server's environment does not, on its own,
   switch model calls on.
4. **Everything a model returns is checked again by code.** The intent must be in the list. An
   account name is looked up again through the workspace. Answer points without a valid citation
   to a record in the supplied context are dropped, counted and audited. A rewrite is linted for
   things it introduced (a mention of document tracking, a new link, a new identifier, an
   unresolved masked token, more than twice the length) and the warnings are shown beside it.
5. **A model can never act.** Its output is either a label from a fixed list or text shown to the
   person. A rewrite becomes a proposal the person applies
   ([0005](0005-propose-then-apply-and-approve-what-you-see.md)); "approve it", "release it" and
   "send it" produce a confirmation card or an explanation, never the action. This is the real
   defence against instructions hidden in an email or a market note: there is nothing for them to
   trigger. The system prompts also say that context is data and not instruction, but nothing
   depends on a model obeying that.
6. **Structured answers, masked inputs, audited calls.** Each call asks for JSON matching an
   explicit schema, sends a masked payload (`app/redaction.py`), and is recorded with its purpose,
   model, sizes and digests, never its content. A declined answer (`stop_reason: "refusal"`) or a
   truncated one is an error shown to the person, not a partial result.
7. **Limits.** A message is cut to 2,000 characters; each person gets 60 model-backed answers an
   hour (`Config.ASSISTANT_MODEL_CALLS_PER_HOUR`); built-in answers are never limited.
8. **The key stays on the server.** The Anthropic SDK reads its credentials from the server's
   environment. No application object holds the key, `/api/me` reports only the provider's name
   and whether model calls are on, and the browser tests run the server with a recognisable value
   in its environment and check that it never appears in any response
   ([0013](0013-test-strategy.md)).

### Model settings (only used when a model is switched on)
| Setting | Default | Notes |
|---|---|---|
| `Config.MODEL`, `ASSISTANT_MODEL`, `ASSISTANT_ROUTER_MODEL` | `claude-opus-5-5` | Briefs written with `--llm`, rewrites and answers, and routing |
| `Config.MODEL_EFFORT` / `ASSISTANT_ROUTER_EFFORT` | `medium` / `low` | Routing is a classification step |
| `Config.MODEL_REFUSAL_FALLBACKS` | `True` | Lets the API re-run a declined request on its default fallback model (beta `server-side-fallback-2026-07-01`). The log records which model served each call. Set to `False` to keep every call on the named model. |
| `Config.MAX_TOKENS`, `MODEL_TIMEOUT_SECONDS` | 16,000 / 120 s | The output cap includes the model's own reasoning |

Cost is a configuration choice. At list prices when this was written (US dollars per million
tokens, input / output), `claude-opus-5-5` is 4 / 20 and `claude-sonnet-5-5` is 2 / 10. Routing is a
short classification and could run on `claude-haiku-5-5` (0.10 / 0.50) by changing
`ASSISTANT_ROUTER_MODEL`; text a client will read should stay on a larger model. Check current
prices before relying on these figures.

## Consequences
- The built-in assistant understands a fixed set of phrasings. Outside them it says so and offers
  suggestions rather than guessing ([limitations](../limitations.md)).
- With the Claude provider every rewrite is a model call, including tone-only ones, because the
  rules only know the phrases in the generated drafts. That is the main cost lever left unused.
- The live Claude path has been tested against a stand-in for the SDK client (routing, rewrite,
  grounded answers, refusal, unavailability, masking), not against the real service
  ([limitations](../limitations.md)).
- Conversation history (the last 200 messages per person) is stored on the server and can be
  cleared by its owner.

## Alternatives considered
- **A tool-using agent** (the model plans and calls tools). More flexible phrasing, but every
  message would cost a model call, behaviour would vary between runs, and prompt injection would
  have something to steer. The retrieval this product needs is small and known in advance.
- **A hosted agent runtime.** Would move client data handling and the loop outside the firm's
  process for no capability this product uses.
- **Model-only intent routing.** Simpler code, but it would end deterministic mock mode and put a
  network call in front of "what are my priorities".

## Where to look
`app/assistant/` (`intents.py`, `service.py`, `providers.py`, `rewrite.py`, `explain.py`) ·
`app/llm.py` · `tests/test_assistant.py` · `web/src/components/Assistant.tsx` ·
`web/e2e/assistant.spec.ts` · `web/e2e/guardrails.spec.ts`
