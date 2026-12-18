# 0002 — React, TypeScript and Vite, with three runtime dependencies

Status: accepted (Phase 2.5)

## Context
The interface has eight sections, a draft editor with save states and version history, a chat
surface whose replies are structured blocks, dialogs, client-side routing and session-expiry
handling. That is more state than an inline script can carry and stay maintainable. At the same
time, every third-party package in a regulated firm is something to review, license-check and
patch, and the product must still run on a machine with only Python.

## Decision
1. **React 19, TypeScript in strict mode, Vite.** The runtime dependencies are exactly three:
   `react`, `react-dom`, `react-router`.
2. **Nothing else at runtime.** No component kit, CSS framework, state library, data-fetching
   library, chart library, icon font or date library. In their place:

   | Need | What is used instead |
   |---|---|
   | Styling | Design tokens and hand-written CSS in `web/src/styles/` (about 3,900 lines) |
   | Server data | A read cache of about 125 lines (`lib/query.ts`): one entry per GET path, invalidated by prefix, emptied at sign-out |
   | Shared state | Four small React context stores (`store/`) |
   | Dialogs, menus, tabs | The browser's own `<dialog>` and a few components in `components/ui.tsx` ([0011](0011-accessibility-and-responsive-shell.md)) |
   | Charts | HTML and CSS ([0008](0008-charts-and-colour.md)) |
   | Icons | Inline SVG (`components/Icon.tsx`) |
   | Dates | Assembled by hand ([0012](0012-dates-and-time.md)) |

3. **The compiled bundle is committed** in `app/web/dist`. A Python-only machine runs the product;
   Node is needed only to change the interface. File names carry a content hash and the build is
   reproducible, so rebuilding unchanged source produces no diff.
4. **Every dependency is pinned to an exact version** and locked with integrity hashes
   (`package-lock.json`, installed with `npm ci`). Each version was at least two weeks old when it
   was chosen: a cooldown against freshly published, compromised releases.
5. **React Router 7, not 8.** Version 8 is the current major. Version 7 still receives releases
   (npm tag `version-7`), and the app uses a small part of the router: a route table, links,
   scroll restoration and blocking navigation away from unsaved text. Nothing in version 8 is
   needed, so that upgrade was left for a deliberate, separately tested change.
6. **Same origin only.** The bundle talks to `/api/*` on the server that served it, through one
   module (`src/api.ts`). There is no CORS, no API base URL, no environment variable in the bundle
   and no source map in what ships.
7. **Playwright is pinned at 1.63.0**, the version matching the Chromium build available where the
   browser suite was written. Update the two together.

## Consequences
- One JavaScript file of 448 kB (136 kB compressed) and one stylesheet of 48 kB (10 kB compressed),
  cached for a year under their hashed names. There is no code splitting; for an internal tool the
  first load is a single cached download.
- More interface code is ours to maintain than with a component kit. In exchange there is no
  third-party UI code to audit or restyle, and the accessibility behaviour is ours to test, which
  the unit and browser suites do.
- A committed bundle can drift from its source if someone edits `web/src` and forgets to rebuild.
  Two things catch it today: `web/tests/guardrails.test.ts` inspects the bundle that ships, and the
  browser tests run against it. A build-and-compare step in CI is the proper guard and is listed in
  [limitations](../limitations.md).

## Alternatives considered
- **Server-rendered pages with small scripts.** The draft editor's state machine and the chat
  surface would still need substantial client code, without type checking against the API.
- **ES modules with no build step.** No toolchain, but also no types and awkward component tests.
- **A Node-rendered framework (Next.js, Remix).** Needs a Node server in production, which breaks
  the rule that Python alone runs the product.

## Where to look
`web/package.json` · `web/vite.config.ts` · `web/src/` · `web/tests/guardrails.test.ts` ·
`app/web/dist/`
