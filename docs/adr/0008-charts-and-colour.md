# 0008 — Charts and colour

Status: accepted (Phase 2.5)

## Context
The dashboard and Analytics need figures: counts, a review rate, the split of drafts by status, days
since each client was last heard from. There is no chart library ([0002](0002-react-typescript-vite-frontend.md)).
The figures must read correctly in light and dark themes, for people with colour-vision
deficiencies, by keyboard, with a screen reader, and without hovering over anything.

## Decision
1. **The form follows what the data is.**

   | The data is | It is shown as | Component |
   |---|---|---|
   | one number | a stat tile | `StatTile` |
   | one ratio against its whole | a meter | `Meter` |
   | one whole split into parts | a thin segmented bar above a list giving each part's name, amount and share (the list is the legend) | `PartsBar` |
   | a comparison across named things | thin horizontal bars on one zero baseline, the value printed at each tip | `BarList` |
   | a threshold | one labelled reference line across the bars | `BarList` `reference` |

   No pie charts, no second axis, no gradients. Charts are HTML and CSS; there is no canvas.
2. **Three series colours per theme, in a fixed order, following the thing and not its rank**
   (`--viz-1` to `--viz-3` in `web/src/styles/tokens.css`). The dark values were chosen for the
   dark surface; they are not an automatic inversion.

   | | Series 1 | Series 2 | Series 3 | Surface |
   |---|---|---|---|---|
   | Light | `#257de0` | `#f47230` | `#00b894` | `#ffffff` |
   | Dark | `#338ced` | `#e76624` | `#00a888` | `#17191d` |

3. **The palette was run through a validator, not judged by eye.** Differences are ΔE in OKLab × 100.

   | Check | Light | Dark |
   |---|---|---|
   | Lightness band | pass (all within L 0.43–0.78) | pass (all within L 0.48–0.70) |
   | Chroma floor (≥ 0.1) | pass | pass |
   | Separation under colour-vision deficiency, adjacent pairs (target ≥ 8) | pass: worst 12.6 (deutan), tritan 31.8 | pass: worst 12.8 (deutan), tritan 32.9 |
   | Separation in normal vision (floor 15) | pass: worst 28.1 | pass: worst 27.4 |
   | Contrast against the surface (≥ 3:1) | **warning**: `#f47230` 2.88:1, `#00b894` 2.54:1 | pass |

4. **The light-theme contrast warning is answered, not dismissed.** Two of the three light colours
   are a little too pale against white to be relied on alone. So nothing relies on them alone:
   every mark has a visible name and value next to it, and every chart has a "Show table" button
   that swaps it for the same figures as a table. Text is never printed in a series colour.
5. **Severity colours are a separate set** (`--status-good`, `--status-warning`,
   `--status-critical`) and always come with an icon and a word.
6. **Empty is said in words.** "No drafts have been prepared yet." replaces an empty chart, and a
   row with nothing to plot says so ("No message on record") instead of drawing a bar of zero
   length.
7. **Reading does not need a mouse.** Values are visible without hovering. Hover or keyboard focus
   adds a detail tip; bars that are not links are tab stops so the tip is reachable. The table
   toggle is a real button with `aria-pressed`, the segmented bar is one image with a full text
   description, and a meter is exposed as a meter with its value in words.
8. **System settings are respected.** In Windows high-contrast mode the data marks keep their own
   colours while everything else follows the system. Animations stop for people who ask for reduced
   motion.

## Consequences
- Four forms cover what the product shows today. A trend over time would need a new form (a line
  with a hover crosshair) and a fresh validation; none is needed yet because nothing stores history.
- A fourth series must not be a generated colour. It needs a validated step, or the data should be
  folded into "Other" or split into small multiples.
- Re-run the validator if any of the six colours or the two surfaces changes.

## How it is checked
- `web/tests/tokens.test.ts`: every text colour reaches 4.5:1 on the surfaces it sits on and every
  interface mark 3:1, in both themes; dark mode is defined identically whether the device or the
  person asked for it; no custom property is used before it is defined.
- `web/e2e/pages.spec.ts`, in a real browser: each chart's table view has the right columns and
  rows, focus stays on the toggle, the tip appears on hover and on keyboard focus, the figures
  match after a draft is edited, approved and rejected, and a person with no drafts gets the
  sentences instead of empty charts.
- `docs/screenshots/26-analytics.png`, `27-analytics-table-and-hover.png`,
  `36-dark-analytics.png` and `44-phone-analytics.png` show the result.

## Where to look
`web/src/components/Charts.tsx` · `web/src/styles/tokens.css` · `web/src/styles/components.css`
(`.bars`, `.parts`, `.meter`, `.stat`) · `web/src/pages/Analytics.tsx`, `web/src/pages/Home.tsx`
