# Doc Export — screenshot/step timing alignment (issue #4)

**Date:** 2026-07-14
**Status:** Approved (design), pending implementation
**Area:** `src/lib/docExport/` (renderer engine)

## Problem

The AI Doc Export turns a recording into a step-by-step walkthrough. Users reported the
**wrong screenshot paired with a step** — e.g. an "Access Settings Tab" step showing a
still-open PDF-download modal.

### Root cause

Each step is captured at its span **start** (`deriveSteps` sets `screenshotMs: start` —
`src/lib/docExport/steps.ts:60`), which is the interaction anchor (a click / zoom-start /
annotation-start). The step's **text**, however, comes from the narration overlapping the span
(`textForSpan`, `steps.ts:15-21`), and the model writes the heading/body primarily from that
narration.

In real walkthroughs the **narration leads the on-screen action**: the presenter says
"now let's go to Settings" while the *previous* screen is still visible, and the actual click
lands later. So the frame at the span start lags the action the words describe. Two contributing
factors:

1. **Narration-leads-action:** capturing at the span start shows the screen *before* the described
   action happens.
2. **Over-coalescing:** the 1500ms coalesce window (`DEFAULT_COALESCE_MS`, `steps.ts:3,40-47`) can
   merge two distinct screens (e.g. a PDF-modal click + a Settings click) into one step. The
   screenshot is taken at the *first* merged interaction while the narration covers both — so the
   one image can't match the text.

## Decisions

- **Screenshot intent = "action screen":** each step's screenshot should show the screen where the
  described action happens — the target control visible, cursor on it (at/just before the click) —
  the standard for a follow-along click-guide.
- **Approach = "minimal shift" (chosen over a click-anchored rebuild):** keep the current anchoring
  and narration assignment; only change *when the frame is captured*. Low-risk, contained to
  `steps.ts`. Accepts that a heavily over-coalesced step can still be imperfect, but the capture
  rule below softens the common case at no extra cost.

## Design

### Core change

Single change in `deriveSteps` (`src/lib/docExport/steps.ts`): replace `screenshotMs: start` with a
computed **culminating-action** time. `spanStartMs`, `spanEndMs`, and `transcriptText` are
unchanged — narration→step assignment is identical; only the captured frame moves.

### `screenshotMs` rule

For a step spanning `[start, end)`:

> **`screenshotMs` = the latest interaction (click, zoom-start, or annotation-start) that falls
> *strictly inside* `(start, end)`; if there is none, use `end`.**

"Interaction" here is the same union already assembled for anchoring:
`clicks ∪ zoomStarts ∪ annotationStarts` (the auto-caption annotations are already excluded
upstream in `VideoEditor.getDeriveInputs`). The set is available inside `deriveSteps` via its
`DeriveStepsInput`, so no new inputs are needed.

Behaviour by case:

- **Normal step** (adjacent anchors, nothing between them): no interior interaction → falls back to
  `end` = the next anchor = the action the narration was leading up to. Fixes narration-leads-action.
- **Over-coalesced step** (middle interactions were dropped by coalescing): the dropped interaction
  now sits *strictly inside* the span, so we capture there — the later, more-relevant screen —
  rather than the first merged interaction. Softens the reported "Settings heading / PDF-modal shot"
  case.
- **Never past `end`:** a step never borrows the next step's screen.

### Edge cases & fallbacks

- **Last step:** `end = max(endMs, start + 1)` (existing logic), which can be past the final frame.
  `captureStepScreenshots` already falls back to the last decoded frame (`screenshots.ts:63-65`),
  so this remains a valid "final state" shot. No change there.
- **No-interaction recordings** (narration-only fallback anchors, `steps.ts:35-37`): no interior
  interactions → each step captures at `end` (≈ the next sentence's start, i.e. after the described
  action). Unchanged in spirit.

### Unaffected downstream

No changes needed in:

- `captureStepScreenshots` (`src/lib/docExport/screenshots.ts`) — keys off the passed `screenshotMs`
  list; still a single linear decode over sorted target times.
- `useDocExport` (`src/hooks/useDocExport.ts`) — `shots[i]`→`id` mapping is by index/id, unchanged.
- `validateGeneratedDoc` and `renderHtml` — key off step `id`, unchanged.
- The multimodal prompt in `docExportService.ts` — unchanged (better-aligned images improve output
  automatically).

## Testing

Extend `src/lib/docExport/steps.test.ts` (pure-function, no video):

1. **Narration-leads:** a click occurring after a narration span moves that step's `screenshotMs`
   to the culminating action (`end`), not `start`.
2. **Coalesced:** two clicks merged into one step capture at the *second* (interior) click, not the
   first.
3. **Last step:** falls back to `end`.
4. **No-interaction fallback:** narration-only steps capture at `end`.

Run: `npx vitest run src/lib/docExport/steps.test.ts`, plus `npm run lint` and `npx tsc --noEmit`.

## Out of scope

- Click-anchored rebuild of `deriveSteps` (one step per click). Considered and deferred in favour of
  the minimal shift.
- Drawing a "click here" marker on the target in the screenshot — possible future enhancement.
- Any change to the model prompt or `docExportService`.
- Issues #1/#2/#3 (already addressed separately in the same testing round).
