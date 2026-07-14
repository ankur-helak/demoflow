# Doc Export Screenshot Timing (issue #4) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Capture each doc-export step's screenshot at its culminating action instead of the span start, so the frame matches the narration-driven step text.

**Architecture:** One change to the pure function `deriveSteps` in `src/lib/docExport/steps.ts`: a new `screenshotMs` = the latest interaction strictly inside the step's `(start, end)` span, else the span end. Interaction timing is computed from a raw `clicks ∪ zoomStarts ∪ annotationStarts` union kept separate from the anchor list so the narration-only fallback still resolves to the span end. All downstream code (`captureStepScreenshots`, `useDocExport`, `validateGeneratedDoc`, `renderHtml`, `docExportService`) is untouched.

**Tech Stack:** TypeScript, Vitest (jsdom), Biome (lint/format). Node 22.x / npm 10.x.

## Global Constraints

- **Minimal shift only** — change *when* the frame is captured; do NOT restructure anchoring, narration assignment, coalescing, or the step cap. Copied verbatim from spec: "keep the current anchoring and narration assignment; only change when the frame is captured."
- **Do not touch downstream** — no edits to `screenshots.ts`, `useDocExport.ts`, `validateDoc.ts`, `renderHtml.ts`, or `docExportService.ts`.
- **No user-facing strings** added or changed → no i18n work.
- **Style:** match surrounding code — tabs for indentation, `function` declarations, plain `for` loops (as in `coalesce`). Biome must pass clean.
- **Interaction union excludes auto-captions:** already filtered upstream in `VideoEditor.getDeriveInputs`; `deriveSteps` receives only real interactions in `clicks`/`zoomStarts`/`annotationStarts`.

---

### Task 1: Shift screenshot capture to the step's culminating action

**Files:**
- Modify: `src/lib/docExport/steps.ts` (function `deriveSteps`; add helper `screenshotMsForSpan`)
- Test: `src/lib/docExport/steps.test.ts`

**Interfaces:**
- Consumes: `DeriveStepsInput` and `DocStep` from `./types` (unchanged signatures). `DeriveStepsInput` fields used: `clicks: number[]`, `zoomStarts: number[]`, `annotationStarts: number[]`, `narration: NarrationSegment[]`, `endMs: number`, optional `coalesceMs?: number`, `maxSteps?: number`.
- Produces: `deriveSteps(input: DeriveStepsInput): DocStep[]` — signature unchanged. Only the value of `DocStep.screenshotMs` changes (was span start; now the culminating-action time). `id`, `spanStartMs`, `spanEndMs`, `transcriptText` are unchanged.

- [ ] **Step 1: Update existing tests to the new behavior and add the new cases**

Replace the entire contents of `src/lib/docExport/steps.test.ts` with:

```ts
import { describe, expect, it } from "vitest";
import { deriveSteps } from "./steps";
import type { NarrationSegment } from "./types";

const narration: NarrationSegment[] = [
	{ sourceStartMs: 0, sourceEndMs: 900, text: "Open the homepage." },
	{ sourceStartMs: 1000, sourceEndMs: 1900, text: "Click create." },
	{ sourceStartMs: 5000, sourceEndMs: 5900, text: "Fill in the details." },
];

describe("deriveSteps", () => {
	it("coalesces nearby interactions and attaches the overlapping narration", () => {
		const steps = deriveSteps({
			clicks: [100, 200, 5100], // 100 & 200 coalesce; 5100 is a second step
			zoomStarts: [],
			annotationStarts: [],
			narration,
			endMs: 6000,
			coalesceMs: 1500,
		});
		expect(steps.map((s) => s.id)).toEqual(["step-1", "step-2"]);
		// screenshotMs = latest interaction strictly inside the span, else span end.
		// Step 1 span [100, 5100): interior interaction 200 → capture at the later merged
		// click, not the span start.
		expect(steps[0].screenshotMs).toBe(200);
		expect(steps[0].transcriptText).toContain("Open the homepage.");
		expect(steps[0].transcriptText).toContain("Click create.");
		// Step 2 span [5100, 6000): no interior interaction → capture at span end.
		expect(steps[1].screenshotMs).toBe(6000);
		expect(steps[1].transcriptText).toBe("Fill in the details.");
	});

	it("captures the culminating action, not the span start (narration leads the click)", () => {
		const steps = deriveSteps({
			clicks: [1000, 4000], // two separate steps (no coalescing)
			zoomStarts: [],
			annotationStarts: [],
			narration,
			endMs: 5000,
			coalesceMs: 1,
		});
		expect(steps.map((s) => s.id)).toEqual(["step-1", "step-2"]);
		// Step 1 span [1000, 4000): no interior interaction → capture at the span end
		// (4000) — the next action the narration was leading up to, not the start (1000).
		expect(steps[0].screenshotMs).toBe(4000);
		expect(steps[1].screenshotMs).toBe(5000);
	});

	it("captures the interior interaction when a step coalesces two clicks", () => {
		const steps = deriveSteps({
			clicks: [1000, 1500, 6000], // 1000 & 1500 coalesce into step 1
			zoomStarts: [],
			annotationStarts: [],
			narration,
			endMs: 7000,
			coalesceMs: 1500,
		});
		// Step 1 span [1000, 6000): latest interior interaction is 1500 (the second, more
		// relevant click) — not the first merged click (1000).
		expect(steps[0].screenshotMs).toBe(1500);
	});

	it("captures the last step at its span end", () => {
		const steps = deriveSteps({
			clicks: [1000],
			zoomStarts: [],
			annotationStarts: [],
			narration,
			endMs: 5000,
			coalesceMs: 1,
		});
		// Single anchor: span [1000, max(endMs, start + 1) = 5000) with no interior
		// interaction → capture at the span end.
		expect(steps).toHaveLength(1);
		expect(steps[0].screenshotMs).toBe(5000);
	});

	it("falls back to narration starts when there are no interactions", () => {
		const steps = deriveSteps({
			clicks: [],
			zoomStarts: [],
			annotationStarts: [],
			narration,
			endMs: 6000,
			coalesceMs: 1, // don't merge — one step per narration segment
		});
		expect(steps).toHaveLength(3);
		// No interactions at all → every step captures at its span end.
		expect(steps[0].screenshotMs).toBe(1000);
		expect(steps[2].screenshotMs).toBe(6000);
	});

	it("returns [] when there is nothing to anchor", () => {
		expect(
			deriveSteps({ clicks: [], zoomStarts: [], annotationStarts: [], narration: [], endMs: 0 }),
		).toEqual([]);
	});

	it("caps the number of steps", () => {
		const clicks = Array.from({ length: 100 }, (_, i) => i * 10_000);
		const steps = deriveSteps({
			clicks,
			zoomStarts: [],
			annotationStarts: [],
			narration: [],
			endMs: 1_000_000,
			coalesceMs: 1,
			maxSteps: 20,
		});
		expect(steps.length).toBeLessThanOrEqual(20);
	});
});
```

- [ ] **Step 2: Run the tests to verify the new/updated ones fail**

Run: `npx vitest run src/lib/docExport/steps.test.ts`
Expected: FAIL. The first test now expects `steps[0].screenshotMs === 200` but the current code returns `100` (span start); "captures the culminating action…", "captures the interior interaction…", "captures the last step at its span end", and the updated fallback assertions also fail for the same reason.

- [ ] **Step 3: Implement the culminating-action capture in `steps.ts`**

Replace the entire contents of `src/lib/docExport/steps.ts` with:

```ts
import type { DeriveStepsInput, DocStep, NarrationSegment } from "./types";

const DEFAULT_COALESCE_MS = 1500;
const DEFAULT_MAX_STEPS = 20;

/** Merge ascending moments that fall within `windowMs` of the previous kept moment. */
function coalesce(moments: number[], windowMs: number): number[] {
	const out: number[] = [];
	for (const m of moments) {
		if (out.length === 0 || m - out[out.length - 1] >= windowMs) out.push(m);
	}
	return out;
}

function textForSpan(narration: NarrationSegment[], start: number, end: number): string {
	return narration
		.filter((s) => s.sourceEndMs > start && s.sourceStartMs < end)
		.map((s) => s.text.trim())
		.filter(Boolean)
		.join(" ");
}

/**
 * The frame to capture for a step: its culminating action. Narration leads the on-screen
 * action, so the span start shows a stale screen. Use the latest interaction strictly inside
 * `(start, end)` — for an over-coalesced step that is the later, more-relevant click — and
 * otherwise the span end (the next anchor the narration was leading up to).
 * `interactions` must be sorted ascending.
 */
function screenshotMsForSpan(interactions: number[], start: number, end: number): number {
	let result = end;
	for (const t of interactions) {
		if (t > start && t < end) result = t; // sorted ascending → last match is the latest
	}
	return result;
}

/**
 * Interaction-anchored step derivation: steps come from clicks + zoom/annotation moments,
 * coalesced so we don't get too many. Falls back to narration-segment starts when a recording
 * has no interactions. Each step spans [anchor, nextAnchor) and carries the narration in that span.
 */
export function deriveSteps(input: DeriveStepsInput): DocStep[] {
	const coalesceMs = input.coalesceMs ?? DEFAULT_COALESCE_MS;
	const maxSteps = input.maxSteps ?? DEFAULT_MAX_STEPS;

	// Real interactions, kept separate from `moments` so screenshot timing stays
	// interaction-only even when anchoring falls back to narration starts.
	const interactions = [...input.clicks, ...input.zoomStarts, ...input.annotationStarts]
		.filter((m) => Number.isFinite(m) && m >= 0)
		.sort((a, b) => a - b);

	let moments = interactions;
	if (moments.length === 0) {
		moments = input.narration.map((s) => s.sourceStartMs).sort((a, b) => a - b);
	}
	if (moments.length === 0) return [];

	let windowMs = coalesceMs;
	let anchors = coalesce(moments, windowMs);
	while (anchors.length > maxSteps) {
		windowMs *= 2;
		const next = coalesce(moments, windowMs);
		if (next.length === anchors.length) break; // can't reduce further
		anchors = next;
	}
	if (anchors.length > maxSteps) {
		console.info(`[docExport] capping steps ${anchors.length} -> ${maxSteps}`);
		anchors = anchors.slice(0, maxSteps);
	}

	const steps: DocStep[] = [];
	for (let i = 0; i < anchors.length; i++) {
		const start = anchors[i];
		const end = i + 1 < anchors.length ? anchors[i + 1] : Math.max(input.endMs, start + 1);
		steps.push({
			id: `step-${i + 1}`,
			screenshotMs: screenshotMsForSpan(interactions, start, end),
			spanStartMs: start,
			spanEndMs: end,
			transcriptText: textForSpan(input.narration, start, end),
		});
	}
	return steps;
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run src/lib/docExport/steps.test.ts`
Expected: PASS — all 7 tests green.

- [ ] **Step 5: Lint and type-check**

Run: `npx biome check src/lib/docExport/steps.ts src/lib/docExport/steps.test.ts && npx tsc --noEmit`
Expected: Biome reports no errors; `tsc` prints nothing (exit 0).

- [ ] **Step 6: Commit (only the two docExport files)**

```bash
git add src/lib/docExport/steps.ts src/lib/docExport/steps.test.ts
git commit -m "$(cat <<'EOF'
fix(docexport): capture step screenshot at the culminating action (#4)

deriveSteps captured each step at its span start (the interaction anchor),
but step text follows narration, which leads the on-screen action — so the
frame lagged the described step (e.g. a "Settings" step showing the prior
PDF-download modal). Capture at the latest interaction strictly inside the
span, else the span end; this also picks the later, more-relevant click for
an over-coalesced step. Downstream capture/render is unchanged.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>
EOF
)"
```

Note: the working tree also has uncommitted issue-#1/#2/#3 changes (`VideoEditor.tsx`, `Item.tsx`). The `git add` above is intentionally scoped to the two docExport files so those stay out of this commit.

---

## Self-Review

**1. Spec coverage:**
- Core change (`screenshotMs` = latest interior interaction, else `end`) → Task 1 Step 3 (`screenshotMsForSpan` + call site). ✓
- Interaction union kept separate from anchors so narration-only fallback → `end` → Task 1 Step 3 (`interactions` const distinct from `moments`); test "falls back to narration starts…". ✓
- Normal step → `end`; over-coalesced → interior click; last step → `end`; no-interaction → `end` → tests 2, 3, 4, 5. ✓
- Downstream untouched → Global Constraints + Files list (only `steps.ts`/`steps.test.ts`). ✓
- Tests from spec (narration-leads, coalesced, last-step, no-interaction) → all four present. ✓

**2. Placeholder scan:** No TBD/TODO/"handle edge cases"/vague steps. All code shown in full. ✓

**3. Type consistency:** `screenshotMsForSpan(interactions: number[], start: number, end: number): number` defined and called with the sorted `interactions` array; `deriveSteps` signature and `DocStep` shape unchanged. Names consistent between definition and call site. ✓
