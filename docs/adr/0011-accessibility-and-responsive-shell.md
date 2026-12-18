# 0011 — Accessibility and the responsive shell

Status: accepted (Phase 2.5)

## Context
The brief asks for keyboard navigation, responsive layouts, loading states and useful errors. The
people this tool is for review client-facing text for a living: some will use a keyboard only,
some a screen reader, some a phone between meetings. With no UI kit in the build
([0002](0002-react-typescript-vite-frontend.md)), every accessible behaviour is ours to get right
and ours to test.

## Decision
**Lean on the browser.** Dialogs are the native `<dialog>` opened with `showModal()`: the browser
traps focus, makes the rest of the page inert, and closes on Escape. Where the application covers
the page itself (the navigation drawer, the floating assistant), the covered part gets the `inert`
attribute, so neither Tab nor a screen reader can wander into something that cannot be seen.
Buttons are `<button>`, links are links, and form fields have real labels.

**Focus is managed, and it is managed early.**
- The first Tab stop on every page is a skip link past the navigation.
- When a page appears, its `h1` takes focus, so the keyboard and the screen reader start from the
  new content, and the tab title changes with it.
- This happens *before the page is painted*, and so does the attaching of the keyboard shortcuts.
  It used to happen just after, which left a window (15 to 120 ms, measured) in which the page
  could be seen but a key did nothing. A person will not hit that window; a browser test did, and
  on a slow machine a shortcut that works "a little later" is a lost keystroke.
- The heading never takes focus *out of a field*. A page that finishes loading while someone is
  typing in the search box or to the assistant leaves the caret where it is. Otherwise the rest of
  their sentence would reach the page as shortcuts.
- Closing a dialog, the drawer, a menu or the assistant hands focus back to what opened it.
- A confirmation opens with focus on Cancel, so Enter never confirms by accident.

**Keyboard.** Everything works without a pointer. Tabs, menus and the search results follow the
usual arrow-key patterns. Shortcuts: `/` or Ctrl+K for search, `a` for the assistant, `g` then a
letter for a section, Ctrl+S to save a draft, `?` for the list. Single-key shortcuts never fire
while typing or behind a dialog, and can be switched off in Settings (WCAG 2.1.4); Ctrl+K and
Ctrl+S stay.

**Status is announced, not just shown.** Toasts are live regions (`status`, or `alert` for
errors), the save state of a draft is a live region, loading placeholders say "Loading", and an
error says what happened and offers the next step (try again, go back, sign in). Colour never
carries meaning alone: status has an icon and a word, charts have labels and a table view
([0008](0008-charts-and-colour.md)).

**Three layouts, chosen by width.**

| Width | Navigation | Assistant |
|---|---|---|
| 1280 px and up | Full rail with labels | Docked beside the page; both stay in use |
| 1100 to 1279 px | Full rail with labels | Floats over the page, which is inert until it is closed |
| 720 to 1099 px | 64 px icon rail; the icons keep their names | Floats over the page |
| Below 720 px | A drawer opened from the top bar | Takes the whole screen |

Tables become stacked rows where they would not fit, and no page scrolls sideways at 390 px.
Where behaviour and not just appearance depends on the layout (is the drawer modal?), the same
media query is read in script (`web/src/lib/media.ts`), so the two cannot disagree.

**Preferences and system settings.** Light, dark or "follow the device"; comfortable or compact
density. `prefers-reduced-motion` removes transitions and animation; `forced-colors` keeps
borders, focus rings and chart marks visible in high-contrast mode.

## How it stays true
| Check | Where |
|---|---|
| Every text colour on every surface it is used on is at least 4.5:1, and field borders and the focus ring at least 3:1, in both themes | `web/tests/tokens.test.ts` |
| Dialog, menu, tabs, confirmation and heading focus behaviour; a heading does not take the caret out of an input, a text area or a select | `web/tests/ui.test.tsx` |
| One `h1` per page with its own tab title; the skip link; shortcuts; letters typed into a box are text; search from the keyboard | `web/e2e/navigation.spec.ts` |
| A key pressed the instant the top bar exists works; a page that finishes loading leaves the caret in the search box | `web/e2e/navigation.spec.ts` |
| Phone: no sideways scrolling on any page, the drawer holds focus and gives it back, the assistant keeps focus to itself, a draft can be edited and approved. Tablet: icon rail with names, the page behind the assistant cannot be reached. Desktop: docked assistant; resizing never strands the page | `web/e2e/responsive.spec.ts` |
| Session dialogs keep the page inert and keep unsaved work | `web/e2e/session.spec.ts` |

## Consequences
- No audit by an accessibility specialist and no testing with real assistive technology has been
  done. The automated checks cover roles, names, focus and contrast; they do not replace a person
  with a screen reader.
- `inert` and `<dialog>` need a browser from 2023 or later. Older browsers are not supported.
- Browser tests run in Chromium only; Firefox and Safari have not been checked.
- English only, left-to-right only.
- When the browser's Back button is used while the caret is in the search box or the assistant,
  focus stays in that field and does not move to the new page's heading. That follows from the
  rule above and was judged the smaller surprise.

## Where to look
`web/src/components/ui.tsx` (`Dialog`, `Menu`, `Tabs`, `PageHeader`) · `web/src/components/Shell.tsx` ·
`web/src/lib/focus.ts` · `web/src/lib/media.ts` · `web/src/styles/base.css` · `web/src/styles/shell.css`
