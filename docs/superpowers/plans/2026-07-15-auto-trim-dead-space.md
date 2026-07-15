# Auto-Trim Dead Space Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Auto-suggest and apply trim regions that remove "dead space" — spans where audio is silent AND the cursor is idle AND nothing is narrated — mirroring the existing auto-zoom suggestion UX.

**Architecture:** A new pure detector (`trimSuggestionUtils.ts`) consumes the already-computed audio peak envelope (`useAudioPeaks`), cursor telemetry, transcript word spans, and voiceover source spans to produce trim `Span`s. `VideoEditor.tsx` twins its auto-zoom machinery (`buildAutoZoomRegions` + one-shot `autoProcessedSourceRef` effect + wand action) to apply them as `source:"auto"` `TrimRegion`s. Trims already flow through the export pipeline unchanged.

**Tech Stack:** Electron + React + TypeScript, Vite, Vitest (jsdom unit tier), Biome, custom i18n.

## Global Constraints

- Node 22.x / npm 10.x.
- Renderer imports use the `@/*` alias; never deep relative paths. (`electron/` is not touched by this plan.)
- `interface` for object shapes, `type` for unions; **no `enum`**, avoid `any`.
- Any user-facing string must be added to **all** locale files under `src/i18n/locales/` (13 locales: `ar en es fr it ja-JP ko-KR pt-BR ru tr vi zh-CN zh-TW`) and pass `npm run i18n:check`.
- Production drops `console.log`/`console.debug`; use `console.warn`/`console.error`/`console.info` tagged `[Component]` for logs that must survive.
- Match surrounding code. Tests co-located (`foo.ts` → `foo.test.ts`).
- Green gate before PR: `npm run lint && npx tsc --noEmit && npm run test` (+ `npm run i18n:check` since strings change).
- Commit after each task.

## File Structure

- `src/components/video-editor/types.ts` — **modify**: add `TrimRegionSource` + `TrimRegion.source`.
- `src/components/video-editor/timeline/trimSuggestionUtils.ts` — **create**: pure detector + constants.
- `src/components/video-editor/timeline/trimSuggestionUtils.test.ts` — **create**: unit tests.
- `src/hooks/useEditorHistory.ts` — **modify**: `autoTrimEnabled` in `EditorState` + `INITIAL_EDITOR_STATE`.
- `src/components/video-editor/projectPersistence.ts` — **modify**: persist/normalize `autoTrimEnabled`; keep `source` on trims.
- `src/components/video-editor/projectPersistence.test.ts` — **modify/create**: normalization tests.
- `src/components/video-editor/VideoEditor.tsx` — **modify**: lift `useAudioPeaks`; auto-trim build/apply/one-shot; source on add + promote on edit; snapshot mirroring.
- `src/components/video-editor/timeline/TimelineEditor.tsx` — **modify**: accept `peaks` prop; add auto-trim toolbar button + `onAutoTrim` prop.
- `src/components/video-editor/SettingsPanel.tsx` — **modify**: `autoTrimEnabled` toggle.
- `src/i18n/locales/*/timeline.json`, `src/i18n/locales/*/settings.json` — **modify**: new keys.

---

### Task 1: `TrimRegion.source` data model + persistence

**Files:**
- Modify: `src/components/video-editor/types.ts:211-215`
- Modify: `src/components/video-editor/projectPersistence.ts:317-331`
- Test: `src/components/video-editor/projectPersistence.test.ts`

**Interfaces:**
- Produces: `type TrimRegionSource = "auto" | "manual"`; `TrimRegion` gains optional `source?: TrimRegionSource`.

- [ ] **Step 1: Write the failing test**

Add to `src/components/video-editor/projectPersistence.test.ts` (create the file if absent, mirroring existing test imports in the repo). If the file exists, append the `describe` block.

```ts
import { describe, expect, it } from "vitest";
import { normalizeEditorState } from "./projectPersistence";

describe("trim region source persistence", () => {
	it("preserves an auto source and defaults missing source to manual", () => {
		const normalized = normalizeEditorState({
			trimRegions: [
				{ id: "trim-1", startMs: 1000, endMs: 2000, source: "auto" },
				{ id: "trim-2", startMs: 3000, endMs: 4000 },
			],
		});
		expect(normalized.trimRegions).toEqual([
			{ id: "trim-1", startMs: 1000, endMs: 2000, source: "auto" },
			{ id: "trim-2", startMs: 3000, endMs: 4000, source: "manual" },
		]);
	});
});
```

> Note: confirm the exported normalizer name with `grep -n "export function normalize" src/components/video-editor/projectPersistence.ts`. If it differs (e.g. `normalizeProjectEditor`), use that name and the argument shape the existing tests use.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/components/video-editor/projectPersistence.test.ts -t "trim region source"`
Expected: FAIL — `source` is `undefined` on both regions (property not yet emitted).

- [ ] **Step 3: Add the type**

In `src/components/video-editor/types.ts`, replace the `TrimRegion` interface (currently `:211-215`):

```ts
/**
 * Origin of a trim region. "auto" marks trims from the auto-remove-dead-space pass;
 * re-running replaces only these. Editing an auto trim promotes it to "manual" so it
 * survives. Undefined is treated as "manual" for back-compat.
 */
export type TrimRegionSource = "auto" | "manual";

export interface TrimRegion {
	id: string;
	startMs: number;
	endMs: number;
	source?: TrimRegionSource;
}
```

- [ ] **Step 4: Emit `source` in normalization**

In `src/components/video-editor/projectPersistence.ts`, in the `normalizedTrimRegions` map (currently `:325-329`), change the returned object to include `source`:

```ts
					return {
						id: region.id,
						startMs,
						endMs,
						source: region.source === "auto" ? "auto" : "manual",
					};
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npx vitest run src/components/video-editor/projectPersistence.test.ts -t "trim region source"`
Expected: PASS

- [ ] **Step 6: Typecheck + commit**

```bash
npx tsc --noEmit
git add src/components/video-editor/types.ts src/components/video-editor/projectPersistence.ts src/components/video-editor/projectPersistence.test.ts
git commit -m "feat(trim): add source tag to TrimRegion + persistence"
```

---

### Task 2: Detector signal primitives

**Files:**
- Create: `src/components/video-editor/timeline/trimSuggestionUtils.ts`
- Test: `src/components/video-editor/timeline/trimSuggestionUtils.test.ts`

**Interfaces:**
- Produces (all exported): constants `AUTO_TRIM_GRID_MS=100`, `AUTO_TRIM_MIN_DEAD_MS=1500`, `AUTO_TRIM_EDGE_PADDING_MS=250`, `AUTO_TRIM_MIN_KEPT_MS=800`, `AUTO_TRIM_SILENCE_RATIO=0.08`, `AUTO_TRIM_SILENCE_ABS_FLOOR=0.01`, `AUTO_TRIM_IDLE_MOVE=0.015`; `interface TimeSpanMs { startMs: number; endMs: number }`; `computeGlobalPeakMax(peaks): number`; `peakAbsMaxInRange(peaks, startMs, endMs, videoDurationMs): number`; `maxCursorDisplacementInWindow(telemetry, startMs, endMs): number`; `hasTimestampInWindow(timestampsMs, startMs, endMs): boolean`; `spanOverlapsAny(spans, startMs, endMs): boolean`.
- Consumes: `interpolateCursorAt` from `../videoPlayback/cursorFollowUtils`; `normalizeCursorTelemetry` from `./zoomSuggestionUtils`; `CursorTelemetryPoint` from `../types`.

- [ ] **Step 1: Write the failing tests**

Create `src/components/video-editor/timeline/trimSuggestionUtils.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import type { CursorTelemetryPoint } from "../types";
import {
	computeGlobalPeakMax,
	hasTimestampInWindow,
	maxCursorDisplacementInWindow,
	peakAbsMaxInRange,
	spanOverlapsAny,
} from "./trimSuggestionUtils";

/** Build a peaks array of `n` [min,max] blocks; amplitude at a block is ampAtMs(blockCenterMs). */
function makePeaks(videoDurationMs: number, n: number, ampAtMs: (ms: number) => number): Float32Array {
	const peaks = new Float32Array(n * 2);
	for (let i = 0; i < n; i += 1) {
		const ms = ((i + 0.5) / n) * videoDurationMs;
		const a = ampAtMs(ms);
		peaks[i * 2] = -a;
		peaks[i * 2 + 1] = a;
	}
	return peaks;
}

describe("computeGlobalPeakMax", () => {
	it("returns the largest absolute amplitude", () => {
		const peaks = new Float32Array([-0.2, 0.1, -0.05, 0.9]);
		expect(computeGlobalPeakMax(peaks)).toBeCloseTo(0.9);
	});
	it("returns 0 for empty peaks", () => {
		expect(computeGlobalPeakMax(new Float32Array(0))).toBe(0);
	});
});

describe("peakAbsMaxInRange", () => {
	it("reads only the blocks overlapping the window", () => {
		// 10s, 100 blocks (1 block = 100ms). Loud only around 5000ms.
		const peaks = makePeaks(10_000, 100, (ms) => (ms >= 4900 && ms < 5100 ? 0.8 : 0.01));
		expect(peakAbsMaxInRange(peaks, 4900, 5100, 10_000)).toBeCloseTo(0.8, 1);
		expect(peakAbsMaxInRange(peaks, 1000, 1100, 10_000)).toBeLessThan(0.05);
	});
});

describe("maxCursorDisplacementInWindow", () => {
	const telemetry: CursorTelemetryPoint[] = [
		{ timeMs: 0, cx: 0.1, cy: 0.1 },
		{ timeMs: 1000, cx: 0.1, cy: 0.1 },
		{ timeMs: 2000, cx: 0.8, cy: 0.8 },
	];
	it("is ~0 across an idle window", () => {
		expect(maxCursorDisplacementInWindow(telemetry, 0, 1000)).toBeLessThan(0.01);
	});
	it("is large across a moving window", () => {
		expect(maxCursorDisplacementInWindow(telemetry, 1000, 2000)).toBeGreaterThan(0.5);
	});
	it("returns 0 for empty telemetry", () => {
		expect(maxCursorDisplacementInWindow([], 0, 1000)).toBe(0);
	});
});

describe("hasTimestampInWindow", () => {
	it("detects a timestamp in [start,end)", () => {
		expect(hasTimestampInWindow([500, 1500], 1000, 2000)).toBe(true);
		expect(hasTimestampInWindow([500], 1000, 2000)).toBe(false);
	});
});

describe("spanOverlapsAny", () => {
	it("detects overlap with half-open intervals", () => {
		const spans = [{ startMs: 1000, endMs: 2000 }];
		expect(spanOverlapsAny(spans, 1500, 2500)).toBe(true);
		expect(spanOverlapsAny(spans, 2000, 3000)).toBe(false);
	});
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/components/video-editor/timeline/trimSuggestionUtils.test.ts`
Expected: FAIL — module `./trimSuggestionUtils` not found.

- [ ] **Step 3: Implement the primitives**

Create `src/components/video-editor/timeline/trimSuggestionUtils.ts`:

```ts
import type { CursorTelemetryPoint } from "../types";
import { interpolateCursorAt } from "../videoPlayback/cursorFollowUtils";
import { normalizeCursorTelemetry } from "./zoomSuggestionUtils";

/** Grid resolution for the dead-space scan (ms). */
export const AUTO_TRIM_GRID_MS = 100;
/** Minimum raw dead span worth cutting (ms). */
export const AUTO_TRIM_MIN_DEAD_MS = 1500;
/** Breathing room kept on each inner edge of a cut (ms). */
export const AUTO_TRIM_EDGE_PADDING_MS = 250;
/** Discard a padded span shorter than this (ms). */
export const AUTO_TRIM_MIN_KEPT_MS = 800;
/** A window is silent when its peak is below this fraction of the loudest peak. */
export const AUTO_TRIM_SILENCE_RATIO = 0.08;
/** Absolute silence floor so near-silent recordings don't self-normalize to noise. */
export const AUTO_TRIM_SILENCE_ABS_FLOOR = 0.01;
/** Max normalized cursor displacement within a window still considered idle. */
export const AUTO_TRIM_IDLE_MOVE = 0.015;

export interface TimeSpanMs {
	startMs: number;
	endMs: number;
}

/** Largest |amplitude| across all [min,max] peak blocks. 0 when peaks is empty. */
export function computeGlobalPeakMax(peaks: Float32Array): number {
	let max = 0;
	for (let i = 0; i < peaks.length; i += 2) {
		const a = Math.abs(peaks[i]);
		const b = Math.abs(peaks[i + 1]);
		if (a > max) max = a;
		if (b > max) max = b;
	}
	return max;
}

/** Largest |amplitude| across the peak blocks overlapping [startMs, endMs). */
export function peakAbsMaxInRange(
	peaks: Float32Array,
	startMs: number,
	endMs: number,
	videoDurationMs: number,
): number {
	const n = peaks.length / 2;
	if (n === 0 || videoDurationMs <= 0) return 0;
	const lo = Math.max(0, Math.floor((startMs / videoDurationMs) * n));
	const hi = Math.min(n - 1, Math.ceil((endMs / videoDurationMs) * n) - 1);
	let max = 0;
	for (let i = lo; i <= hi; i += 1) {
		const a = Math.abs(peaks[i * 2]);
		const b = Math.abs(peaks[i * 2 + 1]);
		if (a > max) max = a;
		if (b > max) max = b;
	}
	return max;
}

/**
 * Bounding-box diagonal of cursor positions across [startMs, endMs), using in-window samples
 * plus interpolated endpoints. Returns 0 when telemetry is empty (audio-only fallback caller).
 */
export function maxCursorDisplacementInWindow(
	telemetry: CursorTelemetryPoint[],
	startMs: number,
	endMs: number,
): number {
	if (telemetry.length === 0) return 0;
	const startPos = interpolateCursorAt(telemetry, startMs);
	const endPos = interpolateCursorAt(telemetry, endMs);
	const pts: { cx: number; cy: number }[] = [];
	if (startPos) pts.push(startPos);
	for (const s of telemetry) {
		if (s.timeMs >= startMs && s.timeMs < endMs) pts.push({ cx: s.cx, cy: s.cy });
	}
	if (endPos) pts.push(endPos);
	if (pts.length < 2) return 0;
	let minCx = Infinity;
	let maxCx = -Infinity;
	let minCy = Infinity;
	let maxCy = -Infinity;
	for (const p of pts) {
		if (p.cx < minCx) minCx = p.cx;
		if (p.cx > maxCx) maxCx = p.cx;
		if (p.cy < minCy) minCy = p.cy;
		if (p.cy > maxCy) maxCy = p.cy;
	}
	return Math.hypot(maxCx - minCx, maxCy - minCy);
}

/** True when any timestamp falls in [startMs, endMs). */
export function hasTimestampInWindow(
	timestampsMs: number[],
	startMs: number,
	endMs: number,
): boolean {
	return timestampsMs.some((t) => t >= startMs && t < endMs);
}

/** True when [startMs, endMs) overlaps any span (half-open). */
export function spanOverlapsAny(spans: TimeSpanMs[], startMs: number, endMs: number): boolean {
	return spans.some((s) => endMs > s.startMs && startMs < s.endMs);
}
```

> `normalizeCursorTelemetry` is imported here so it is available to Task 3 in the same module; it is unused by the primitives themselves — that's fine, Task 3's `buildAutoTrimSuggestions` uses it. If Biome flags an unused import at this step, add the `buildAutoTrimSuggestions` skeleton from Task 3 Step 3 now rather than leaving a dangling import.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/components/video-editor/timeline/trimSuggestionUtils.test.ts`
Expected: PASS (all primitive describes green).

- [ ] **Step 5: Commit**

```bash
git add src/components/video-editor/timeline/trimSuggestionUtils.ts src/components/video-editor/timeline/trimSuggestionUtils.test.ts
git commit -m "feat(trim): detector signal primitives (silence/idle/overlap)"
```

---

### Task 3: `buildAutoTrimSuggestions`

**Files:**
- Modify: `src/components/video-editor/timeline/trimSuggestionUtils.ts`
- Test: `src/components/video-editor/timeline/trimSuggestionUtils.test.ts`

**Interfaces:**
- Consumes: primitives from Task 2; `Span` from `dnd-timeline`.
- Produces: `interface AutoTrimInput { peaks: Float32Array | null; videoDurationMs: number; cursorTelemetry: CursorTelemetryPoint[]; clickTimestampsMs?: number[]; speechSpansMs?: TimeSpanMs[]; voiceoverSpansMs?: TimeSpanMs[]; existingTrims: TimeSpanMs[]; }` and `buildAutoTrimSuggestions(input: AutoTrimInput): Span[]` (each `Span` is `{ start: number; end: number }`, source-time ms).

- [ ] **Step 1: Write the failing tests**

Append to `src/components/video-editor/timeline/trimSuggestionUtils.test.ts` (reuse the `makePeaks` helper defined at the top of the file):

```ts
import { buildAutoTrimSuggestions } from "./trimSuggestionUtils";

describe("buildAutoTrimSuggestions", () => {
	const DURATION = 10_000;
	const N = 2000; // 200 blocks/sec, matching the real worker
	// Loud everywhere except a silent gap [3000, 6000).
	const peaksWithGap = makePeaks(DURATION, N, (ms) => (ms >= 3000 && ms < 6000 ? 0.0 : 0.8));

	it("suggests one padded trim over a silent, idle, un-narrated gap", () => {
		const result = buildAutoTrimSuggestions({
			peaks: peaksWithGap,
			videoDurationMs: DURATION,
			cursorTelemetry: [], // empty ⇒ idle everywhere (audio-only fallback)
			existingTrims: [],
		});
		expect(result).toHaveLength(1);
		expect(result[0].start).toBeGreaterThanOrEqual(3200);
		expect(result[0].start).toBeLessThanOrEqual(3300);
		expect(result[0].end).toBeGreaterThanOrEqual(5700);
		expect(result[0].end).toBeLessThanOrEqual(5800);
	});

	it("keeps the gap when the cursor is moving through it", () => {
		const moving = [
			{ timeMs: 3000, cx: 0.1, cy: 0.1 },
			{ timeMs: 4500, cx: 0.9, cy: 0.9 },
			{ timeMs: 6000, cx: 0.1, cy: 0.1 },
		];
		const result = buildAutoTrimSuggestions({
			peaks: peaksWithGap,
			videoDurationMs: DURATION,
			cursorTelemetry: moving,
			existingTrims: [],
		});
		expect(result).toHaveLength(0);
	});

	it("keeps the gap when it is narrated (speech span overlaps)", () => {
		const result = buildAutoTrimSuggestions({
			peaks: peaksWithGap,
			videoDurationMs: DURATION,
			cursorTelemetry: [],
			speechSpansMs: [{ startMs: 3500, endMs: 4500 }],
			existingTrims: [],
		});
		expect(result).toHaveLength(0);
	});

	it("keeps the gap when covered by a voiceover span", () => {
		const result = buildAutoTrimSuggestions({
			peaks: peaksWithGap,
			videoDurationMs: DURATION,
			cursorTelemetry: [],
			voiceoverSpansMs: [{ startMs: 3000, endMs: 6000 }],
			existingTrims: [],
		});
		expect(result).toHaveLength(0);
	});

	it("keeps the gap when a click lands inside it", () => {
		const result = buildAutoTrimSuggestions({
			peaks: peaksWithGap,
			videoDurationMs: DURATION,
			cursorTelemetry: [
				{ timeMs: 3000, cx: 0.5, cy: 0.5 },
				{ timeMs: 6000, cx: 0.5, cy: 0.5 },
			],
			clickTimestampsMs: [4500],
			existingTrims: [],
		});
		expect(result).toHaveLength(0);
	});

	it("ignores gaps shorter than the minimum", () => {
		const shortGap = makePeaks(DURATION, N, (ms) => (ms >= 3000 && ms < 4000 ? 0.0 : 0.8));
		const result = buildAutoTrimSuggestions({
			peaks: shortGap,
			videoDurationMs: DURATION,
			cursorTelemetry: [],
			existingTrims: [],
		});
		expect(result).toHaveLength(0);
	});

	it("cuts a leading silent span flush to 0 (no left padding)", () => {
		const leading = makePeaks(DURATION, N, (ms) => (ms < 3000 ? 0.0 : 0.8));
		const result = buildAutoTrimSuggestions({
			peaks: leading,
			videoDurationMs: DURATION,
			cursorTelemetry: [],
			existingTrims: [],
		});
		expect(result).toHaveLength(1);
		expect(result[0].start).toBe(0);
		expect(result[0].end).toBeGreaterThanOrEqual(2700);
		expect(result[0].end).toBeLessThanOrEqual(2800);
	});

	it("drops a suggestion that overlaps an existing trim", () => {
		const result = buildAutoTrimSuggestions({
			peaks: peaksWithGap,
			videoDurationMs: DURATION,
			cursorTelemetry: [],
			existingTrims: [{ startMs: 3000, endMs: 6000 }],
		});
		expect(result).toHaveLength(0);
	});

	it("returns [] when peaks are null or duration is zero", () => {
		expect(
			buildAutoTrimSuggestions({
				peaks: null,
				videoDurationMs: DURATION,
				cursorTelemetry: [],
				existingTrims: [],
			}),
		).toEqual([]);
		expect(
			buildAutoTrimSuggestions({
				peaks: peaksWithGap,
				videoDurationMs: 0,
				cursorTelemetry: [],
				existingTrims: [],
			}),
		).toEqual([]);
	});
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/components/video-editor/timeline/trimSuggestionUtils.test.ts -t "buildAutoTrimSuggestions"`
Expected: FAIL — `buildAutoTrimSuggestions` is not exported.

- [ ] **Step 3: Implement `buildAutoTrimSuggestions`**

Append to `src/components/video-editor/timeline/trimSuggestionUtils.ts` (add the `Span` import to the top with the other imports):

```ts
import type { Span } from "dnd-timeline";
```

```ts
export interface AutoTrimInput {
	/** Audio peak envelope from useAudioPeaks; null when there is no decodable audio. */
	peaks: Float32Array | null;
	videoDurationMs: number;
	cursorTelemetry: CursorTelemetryPoint[];
	/** Click timestamps (ms) — a click in a window keeps it. */
	clickTimestampsMs?: number[];
	/** Source-time spans where speech occurs (from transcript words). */
	speechSpansMs?: TimeSpanMs[];
	/** Source-time spans covered by AI voiceover clips. */
	voiceoverSpansMs?: TimeSpanMs[];
	/** Existing trims (manual + promoted) to avoid overlapping. */
	existingTrims: TimeSpanMs[];
}

/**
 * Detect dead space (silent + cursor-idle + un-narrated) and return non-overlapping trim spans.
 * Pure; shared by the on-load auto-run and the toolbar button. Returns [] when there is no audio.
 */
export function buildAutoTrimSuggestions(input: AutoTrimInput): Span[] {
	const {
		peaks,
		videoDurationMs,
		cursorTelemetry,
		clickTimestampsMs = [],
		speechSpansMs = [],
		voiceoverSpansMs = [],
		existingTrims,
	} = input;

	if (!peaks || peaks.length === 0 || videoDurationMs <= 0) return [];

	const globalMax = computeGlobalPeakMax(peaks);
	const silenceThreshold = Math.max(
		AUTO_TRIM_SILENCE_ABS_FLOOR,
		AUTO_TRIM_SILENCE_RATIO * globalMax,
	);
	const telemetry = normalizeCursorTelemetry(cursorTelemetry, videoDurationMs);
	const narratedSpans = [...speechSpansMs, ...voiceoverSpansMs];

	// 1. Grid-walk → coalesce contiguous dead windows into raw spans.
	const rawSpans: TimeSpanMs[] = [];
	let current: TimeSpanMs | null = null;
	for (let t = 0; t < videoDurationMs; t += AUTO_TRIM_GRID_MS) {
		const wStart = t;
		const wEnd = Math.min(t + AUTO_TRIM_GRID_MS, videoDurationMs);
		const isSilent = peakAbsMaxInRange(peaks, wStart, wEnd, videoDurationMs) < silenceThreshold;
		const isIdle =
			telemetry.length === 0 ||
			(maxCursorDisplacementInWindow(telemetry, wStart, wEnd) < AUTO_TRIM_IDLE_MOVE &&
				!hasTimestampInWindow(clickTimestampsMs, wStart, wEnd));
		const isNarrated = spanOverlapsAny(narratedSpans, wStart, wEnd);

		if (isSilent && isIdle && !isNarrated) {
			if (current && current.endMs === wStart) {
				current.endMs = wEnd;
			} else {
				current = { startMs: wStart, endMs: wEnd };
				rawSpans.push(current);
			}
		} else {
			current = null;
		}
	}

	// 2. Min-length → edge padding → overlap filtering.
	const out: Span[] = [];
	for (const span of rawSpans) {
		if (span.endMs - span.startMs < AUTO_TRIM_MIN_DEAD_MS) continue;
		const padStart = span.startMs > 0 ? span.startMs + AUTO_TRIM_EDGE_PADDING_MS : 0;
		const padEnd =
			span.endMs < videoDurationMs ? span.endMs - AUTO_TRIM_EDGE_PADDING_MS : videoDurationMs;
		if (padEnd - padStart < AUTO_TRIM_MIN_KEPT_MS) continue;
		if (spanOverlapsAny(existingTrims, padStart, padEnd)) continue;
		out.push({ start: Math.round(padStart), end: Math.round(padEnd) });
	}

	return out.sort((a, b) => a.start - b.start);
}
```

- [ ] **Step 4: Run the full detector test file**

Run: `npx vitest run src/components/video-editor/timeline/trimSuggestionUtils.test.ts`
Expected: PASS (all describes, including `buildAutoTrimSuggestions`).

- [ ] **Step 5: Lint + commit**

```bash
npm run lint
git add src/components/video-editor/timeline/trimSuggestionUtils.ts src/components/video-editor/timeline/trimSuggestionUtils.test.ts
git commit -m "feat(trim): buildAutoTrimSuggestions dead-space detector"
```

---

### Task 4: `autoTrimEnabled` editor state

**Files:**
- Modify: `src/hooks/useEditorHistory.ts:39-40,67-68`
- Modify: `src/components/video-editor/projectPersistence.ts:83,532`
- Test: `src/components/video-editor/projectPersistence.test.ts`

**Interfaces:**
- Produces: `EditorState.autoTrimEnabled: boolean` (default `true`); persisted + normalized (default `true` for legacy).

- [ ] **Step 1: Write the failing test**

Append to `src/components/video-editor/projectPersistence.test.ts`:

```ts
describe("autoTrimEnabled persistence", () => {
	it("defaults to true when absent and preserves an explicit false", () => {
		expect(normalizeEditorState({}).autoTrimEnabled).toBe(true);
		expect(normalizeEditorState({ autoTrimEnabled: false }).autoTrimEnabled).toBe(false);
	});
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/components/video-editor/projectPersistence.test.ts -t "autoTrimEnabled"`
Expected: FAIL — `autoTrimEnabled` is `undefined`.

- [ ] **Step 3: Add to `EditorState` + initial state**

In `src/hooks/useEditorHistory.ts`, after the `autoZoomEnabled` field in `EditorState` (`:35`) add:

```ts
	/** When on, fresh recordings get auto-trimmed dead space once. User opt-out via settings. */
	autoTrimEnabled: boolean;
```

Then in `INITIAL_EDITOR_STATE`, after `autoZoomEnabled: true,` (`:67`) add:

```ts
	autoTrimEnabled: true,
```

- [ ] **Step 4: Persist + normalize**

In `src/components/video-editor/projectPersistence.ts`, in the persisted-shape interface after `autoZoomEnabled: boolean;` (`:83`) add:

```ts
	autoTrimEnabled: boolean;
```

Then in the normalizer return, after the `autoZoomEnabled:` line (`:532`) add:

```ts
		autoTrimEnabled: typeof editor.autoTrimEnabled === "boolean" ? editor.autoTrimEnabled : true,
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npx vitest run src/components/video-editor/projectPersistence.test.ts -t "autoTrimEnabled"`
Expected: PASS

- [ ] **Step 6: Typecheck + commit**

```bash
npx tsc --noEmit
git add src/hooks/useEditorHistory.ts src/components/video-editor/projectPersistence.ts src/components/video-editor/projectPersistence.test.ts
git commit -m "feat(trim): add autoTrimEnabled editor state + persistence"
```

> After this step `npx tsc --noEmit` will flag any object literal that must include `autoTrimEnabled`. If it reports missing-property errors in `VideoEditor.tsx`, that is expected — they are resolved in Task 6 Step 6. If you want a clean typecheck at this commit, do Task 6 Step 6 before committing this task; otherwise proceed and accept the transient error until Task 6.

---

### Task 5: Lift `useAudioPeaks` to `VideoEditor`, pass `peaks` prop

**Files:**
- Modify: `src/components/video-editor/VideoEditor.tsx` (add hook call; pass prop at `:3279-3329`)
- Modify: `src/components/video-editor/timeline/TimelineEditor.tsx:50-100,580-620,3279`

**Interfaces:**
- Produces: `TimelineEditorProps.peaks?: Float32Array | null`; `VideoEditor` holds `audioPeaks: Float32Array | null`.
- Consumes: `useAudioPeaks(videoUrl?)` from `@/hooks/useAudioPeaks`.

This is a refactor (no behavior change). Verify the waveform still renders after.

- [ ] **Step 1: Add the `peaks` prop to `TimelineEditor`**

In `src/components/video-editor/timeline/TimelineEditor.tsx`, in `TimelineEditorProps` (after `showTrimWaveform?: boolean;` at `:100`) add:

```ts
	/** Precomputed audio peaks ([min,max] pairs). Lifted from VideoEditor so audio decodes once. */
	peaks?: Float32Array | null;
```

- [ ] **Step 2: Consume the prop instead of the internal hook**

In `TimelineEditor.tsx`, the inner component destructures props around `:580` and again `:965` (there are two prop-destructure sites — the outer wrapper and the inner list). Locate the site that calls `useAudioPeaks` (currently `const peaks = useAudioPeaks(showTrimWaveform ? videoUrl : undefined);` at `:620`). Replace that line with a prop read. Concretely:

1. Add `peaks,` to the props destructured at the component that currently owns `:620` (add near `videoUrl,`/`showTrimWaveform,` at `:580-581`).
2. Delete the `useAudioPeaks` call at `:620`:

```ts
// DELETE this line:
const peaks = useAudioPeaks(showTrimWaveform ? videoUrl : undefined);
```

3. Remove the now-unused import `import { useAudioPeaks } from "@/hooks/useAudioPeaks";` at `:27`.

> The `BackgroundWaveform` render at `:823` already reads `peaks`; it now comes from props. Gating stays: it only renders when `showTrimWaveform` is true. Passing peaks unconditionally is fine — waveform visibility is controlled by the `showTrimWaveform` branch, not by whether peaks are present.

- [ ] **Step 3: Call `useAudioPeaks` in `VideoEditor` and pass the prop**

In `src/components/video-editor/VideoEditor.tsx`:

1. Add the import near the other hook imports:

```ts
import { useAudioPeaks } from "@/hooks/useAudioPeaks";
```

2. Add the hook call after the cursor telemetry block (after `:296`):

```ts
	const audioPeaks = useAudioPeaks(videoPath ?? undefined);
```

3. In the `<TimelineEditor .../>` props (after `showTrimWaveform={showTrimWaveform}` at `:3329`) add:

```tsx
										peaks={audioPeaks}
```

- [ ] **Step 4: Typecheck**

Run: `npx tsc --noEmit`
Expected: PASS (aside from any transient `autoTrimEnabled` literal error carried from Task 4 — resolved in Task 6).

- [ ] **Step 5: Manually verify the waveform still renders**

Run: `npm run dev`, open a recording, ensure the green waveform still shows on the trim track and toggling "Show Audio Waveform on Trim Track" in Settings still hides/shows it. (This confirms the lift is behavior-preserving.)

- [ ] **Step 6: Commit**

```bash
git add src/components/video-editor/VideoEditor.tsx src/components/video-editor/timeline/TimelineEditor.tsx
git commit -m "refactor(trim): lift useAudioPeaks to VideoEditor, pass peaks prop"
```

---

### Task 6: `VideoEditor` auto-trim wiring

**Files:**
- Modify: `src/components/video-editor/VideoEditor.tsx` (build/apply/effect + source on add/edit + snapshot mirroring)

**Interfaces:**
- Consumes: `buildAutoTrimSuggestions`, `TimeSpanMs` from `./timeline/trimSuggestionUtils`; `audioPeaks`, `cursorTelemetry`, `cursorClickTimestamps`, `transcript`, `voiceover`, `duration`, `nextTrimIdRef` (existing in `VideoEditor`).
- Produces: `handleAutoTrim()` (bound to the toolbar button in Task 7) and `autoTrimEnabled` passed to `SettingsPanel`.

- [ ] **Step 1: Import the detector + timeline scope**

In `VideoEditor.tsx`, add near the `buildAutoZoomSuggestions` import (`:103`):

```ts
import { buildAutoTrimSuggestions, type TimeSpanMs } from "./timeline/trimSuggestionUtils";
```

Add a timeline-scoped translator near the other `useScopedT` calls (`:329-332`):

```ts
	const tTimeline = useScopedT("timeline");
```

Destructure `autoTrimEnabled` from editor state — add it right after `autoZoomEnabled,` at `:204`:

```ts
		autoTrimEnabled,
```

- [ ] **Step 2: Set `source:"manual"` on manual add + promote on edit**

In `handleTrimAdded` (`:1461`), add `source` to the new region:

```ts
			const newRegion: TrimRegion = {
				id,
				startMs: Math.round(span.start),
				endMs: Math.round(span.end),
				source: "manual",
			};
```

In `handleTrimSpanChange` (`:1497-1505`), add `source: "manual"` to the mapped region so editing an auto trim promotes it (mirrors `handleZoomSpanChange`):

```ts
					region.id === id
						? {
								...region,
								startMs: Math.round(span.start),
								endMs: Math.round(span.end),
								source: "manual",
							}
						: region,
```

- [ ] **Step 3: Add `buildAutoTrimRegions`**

Add after `buildAutoZoomRegions` (after `:1395`):

```ts
	// Builds fresh "auto" trim regions over silent + cursor-idle + un-narrated dead space,
	// avoiding overlap with the supplied existing trims. Shared by the on-load pass and the button.
	const buildAutoTrimRegions = useCallback(
		(existingTrims: TrimRegion[]): TrimRegion[] => {
			const videoDurationMs = Math.round(duration * 1000);
			const speechSpansMs: TimeSpanMs[] = (transcript?.segments ?? []).map((s) => ({
				startMs: Math.round(s.startSec * 1000),
				endMs: Math.round(s.endSec * 1000),
			}));
			const voiceoverSpansMs: TimeSpanMs[] = voiceover.enabled
				? voiceover.segments.map((s) => ({ startMs: s.sourceStartMs, endMs: s.sourceEndMs }))
				: [];
			const spans = buildAutoTrimSuggestions({
				peaks: audioPeaks,
				videoDurationMs,
				cursorTelemetry,
				clickTimestampsMs: cursorClickTimestamps,
				speechSpansMs,
				voiceoverSpansMs,
				existingTrims: existingTrims.map((t) => ({ startMs: t.startMs, endMs: t.endMs })),
			});
			return spans.map((span) => ({
				id: `trim-${nextTrimIdRef.current++}`,
				startMs: Math.round(span.start),
				endMs: Math.round(span.end),
				source: "auto" as const,
			}));
		},
		[
			audioPeaks,
			duration,
			cursorTelemetry,
			cursorClickTimestamps,
			transcript,
			voiceover.enabled,
			voiceover.segments,
		],
	);
```

- [ ] **Step 4: One-shot auto-run on fresh recordings**

Add after `buildAutoTrimRegions`:

```ts
	// Auto-trim once per fresh recording: audio decoded, telemetry considered, no existing trims,
	// feature enabled. Loaded projects are marked processed on load so they're never touched.
	const autoTrimProcessedSourceRef = useRef<string | null>(null);
	useEffect(() => {
		if (!autoTrimEnabled || !cursorTelemetrySourcePath) return;
		if (autoTrimProcessedSourceRef.current === cursorTelemetrySourcePath) return;
		if (!audioPeaks || duration <= 0) return; // wait for peaks to decode
		if (trimRegions.length > 0) {
			autoTrimProcessedSourceRef.current = cursorTelemetrySourcePath;
			return;
		}
		const newRegions = buildAutoTrimRegions([]);
		autoTrimProcessedSourceRef.current = cursorTelemetrySourcePath;
		if (newRegions.length === 0) return;
		pushState((prev) => ({ trimRegions: [...prev.trimRegions, ...newRegions] }));
	}, [
		autoTrimEnabled,
		cursorTelemetrySourcePath,
		audioPeaks,
		duration,
		trimRegions,
		buildAutoTrimRegions,
		pushState,
	]);
```

- [ ] **Step 5: Add the explicit `handleAutoTrim` action**

Add after the effect above:

```ts
	// Button action: replace untouched auto trims, keep manual (and promoted) trims, add fresh ones.
	const handleAutoTrim = useCallback(() => {
		if (!audioPeaks) {
			toast.error(tTimeline("errors.noAudioForAutoTrim"));
			return;
		}
		const manualTrims = trimRegions.filter((region) => region.source !== "auto");
		const fresh = buildAutoTrimRegions(manualTrims);
		if (fresh.length === 0) {
			toast.info(tTimeline("success.noDeadSpaceFound"));
			return;
		}
		pushState({ trimRegions: [...manualTrims, ...fresh] });
		toast.success(
			fresh.length === 1
				? tTimeline("success.addedTrimSuggestions", { count: fresh.length })
				: tTimeline("success.addedTrimSuggestionsPlural", { count: fresh.length }),
		);
	}, [audioPeaks, trimRegions, buildAutoTrimRegions, pushState, tTimeline]);
```

- [ ] **Step 6: Mirror `autoTrimEnabled` through snapshots + loaded-project guard**

Run to list every site: `grep -n "autoZoomEnabled" src/components/video-editor/VideoEditor.tsx`

For each occurrence, add a sibling `autoTrimEnabled` line immediately after:
- Load `pushState` literal (`:699`, form `autoZoomEnabled: normalizedEditor.autoZoomEnabled,`) → add `autoTrimEnabled: normalizedEditor.autoTrimEnabled,`
- Save-snapshot literals (`:777`, `:965`, `:1040`, shorthand `autoZoomEnabled,`) → add `autoTrimEnabled,`
- Deps array (`:810`, bare `autoZoomEnabled,`) → add `autoTrimEnabled,`

Then, at the loaded-project guard where the zoom ref is marked (`:687`, `autoProcessedSourceRef.current = sourcePath;`), add directly below:

```ts
			autoTrimProcessedSourceRef.current = sourcePath;
```

> `autoTrimProcessedSourceRef` is declared in Step 4, which is later in the file than `:687`. That is fine — `useRef` is hoisted via `const` in render order but the guard at `:687` runs inside a callback (`loadProject`), not at declaration time, so the ref is defined by the time the callback fires. If TypeScript complains about use-before-declaration (it will not for refs used in callbacks), move the `autoTrimProcessedSourceRef` declaration up next to `autoProcessedSourceRef` (`:1400`→ near `:246`).

- [ ] **Step 7: Typecheck + lint**

Run: `npx tsc --noEmit && npm run lint`
Expected: PASS. (Resolves any transient `autoTrimEnabled` literal errors from Task 4.)

- [ ] **Step 8: Commit**

```bash
git add src/components/video-editor/VideoEditor.tsx
git commit -m "feat(trim): wire auto-trim build/apply/one-shot in VideoEditor"
```

---

### Task 7: UI surfaces + i18n

**Files:**
- Modify: `src/components/video-editor/timeline/TimelineEditor.tsx` (toolbar button + `onAutoTrim` prop)
- Modify: `src/components/video-editor/VideoEditor.tsx` (pass `onAutoTrim`, `autoTrimEnabled`, `onAutoTrimEnabledChange`)
- Modify: `src/components/video-editor/SettingsPanel.tsx` (toggle)
- Modify: `src/i18n/locales/*/timeline.json`, `src/i18n/locales/*/settings.json`

**Interfaces:**
- Produces: `TimelineEditorProps.onAutoTrim?: () => void`; `SettingsPanel` `autoTrimEnabled?: boolean` + `onAutoTrimEnabledChange?: (on: boolean) => void`.

- [ ] **Step 1: Add i18n keys to all locales**

Run this Node script from the repo root to insert the keys into every locale (English values; native translations are a follow-up and are not required to pass `i18n:check`, which validates key parity):

```bash
node -e '
const fs = require("fs");
const path = require("path");
const base = "src/i18n/locales";
const locales = fs.readdirSync(base);
for (const loc of locales) {
  const tlPath = path.join(base, loc, "timeline.json");
  const tl = JSON.parse(fs.readFileSync(tlPath, "utf8"));
  tl.buttons = tl.buttons || {};
  tl.buttons.autoTrim = "Auto-remove dead space";
  tl.errors = tl.errors || {};
  tl.errors.noAudioForAutoTrim = "No audio to analyze";
  tl.success = tl.success || {};
  tl.success.addedTrimSuggestions = "Removed {{count}} dead section";
  tl.success.addedTrimSuggestionsPlural = "Removed {{count}} dead sections";
  tl.success.noDeadSpaceFound = "No dead space found";
  fs.writeFileSync(tlPath, JSON.stringify(tl, null, "\t") + "\n");

  const stPath = path.join(base, loc, "settings.json");
  const st = JSON.parse(fs.readFileSync(stPath, "utf8"));
  st.timeline = st.timeline || {};
  st.timeline.autoTrim = "Auto-remove dead space on new recordings";
  fs.writeFileSync(stPath, JSON.stringify(st, null, "\t") + "\n");
}
console.log("i18n keys added to", locales.length, "locales");
'
```

> Verify the JSON formatting matches the repo (tabs, trailing newline). If `npm run lint` reformats these files, accept its formatting.

- [ ] **Step 2: Verify i18n parity**

Run: `npm run i18n:check`
Expected: PASS (no missing keys vs `en`).

- [ ] **Step 3: Add the toolbar button to `TimelineEditor`**

In `TimelineEditor.tsx`:

1. Add `onAutoTrim?: () => void;` to `TimelineEditorProps` after `onTrimDelete?` (`:70`).
2. Add `onAutoTrim,` to the props destructure of the component that renders the toolbar (the one that already destructures `onTrimAdded`/`handleAddTrim`, near `:934`).
3. Import the icon — add `Sparkles` to the existing `lucide-react` import block (which already imports `WandSparkles`, `Scissors`, etc. at `:12`).
4. Insert a button immediately after the trim (Scissors) button (after `:1566`):

```tsx
					<Button
						onClick={() => onAutoTrim?.()}
						variant="ghost"
						size="icon"
						className="h-7 w-7 rounded-lg text-slate-400 hover:text-[#ef4444] hover:bg-[#ef4444]/10 transition-all"
						title={t("buttons.autoTrim")}
					>
						<Sparkles className="w-4 h-4" />
					</Button>
```

- [ ] **Step 4: Pass `onAutoTrim` from `VideoEditor`**

In `VideoEditor.tsx`, in the `<TimelineEditor .../>` props (near the trim handlers, after `onSelectTrim={handleSelectTrim}` at `:3298`) add:

```tsx
										onAutoTrim={handleAutoTrim}
```

- [ ] **Step 5: Add the Settings toggle**

In `SettingsPanel.tsx`:

1. Add props after `onTrimWaveformChange?` (`:273`):

```ts
	autoTrimEnabled?: boolean;
	onAutoTrimEnabledChange?: (on: boolean) => void;
```

2. Add to the props destructure after `onTrimWaveformChange,` (`:429`):

```ts
	autoTrimEnabled = true,
	onAutoTrimEnabledChange,
```

3. In the timeline accordion `AccordionContent`, after the waveform toggle's closing `</div>` (the row ending near `:1898`), add a sibling row:

```tsx
									<div className="flex items-center justify-between p-2 rounded-lg editor-control-surface mt-2">
										<div className="text-[10px] font-medium text-slate-300">
											{t("timeline.autoTrim")}
										</div>
										<Switch
											checked={autoTrimEnabled}
											onCheckedChange={onAutoTrimEnabledChange}
											className="data-[state=checked]:bg-[#34B27B] scale-90 ml-2 shrink-0"
										/>
									</div>
```

- [ ] **Step 6: Wire the Settings toggle from `VideoEditor`**

In `VideoEditor.tsx`, at the `<SettingsPanel .../>` usage, next to `showTrimWaveform={showTrimWaveform}` / `onTrimWaveformChange={(v) => pushState({ showTrimWaveform: v })}` (`:3137-3138`) add:

```tsx
									autoTrimEnabled={autoTrimEnabled}
									onAutoTrimEnabledChange={(v) => pushState({ autoTrimEnabled: v })}
```

- [ ] **Step 7: Typecheck + lint**

Run: `npx tsc --noEmit && npm run lint`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add src/components/video-editor/timeline/TimelineEditor.tsx src/components/video-editor/VideoEditor.tsx src/components/video-editor/SettingsPanel.tsx src/i18n/locales
git commit -m "feat(trim): auto-trim toolbar button, settings toggle, i18n"
```

---

### Task 8: Final verification

**Files:** none (verification only)

- [ ] **Step 1: Full gate**

Run: `npm run lint && npx tsc --noEmit && npm run test && npm run i18n:check`
Expected: all PASS. The detector tests (`trimSuggestionUtils.test.ts`) and persistence tests are green.

- [ ] **Step 2: Manual smoke test (real app)**

Run: `npm run dev`. Then:
1. Open a recording that has loading pauses / silent stretches with no cursor movement.
2. On first open (fresh source, `autoTrimEnabled` on), confirm auto trims (red trim regions) appear over dead spans and NOT over spans where you were talking or moving the cursor.
3. Undo (Cmd/Ctrl+Z) — confirm the whole auto-trim batch reverts in one step.
4. Click the new Sparkles toolbar button — confirm a toast ("Removed N dead sections" or "No dead space found") and trims (re)appear.
5. Drag an auto trim's edge, then click the button again — confirm your edited trim survives (promoted to manual) while other auto trims regenerate.
6. Settings → Timeline → toggle "Auto-remove dead space on new recordings" off; open another fresh recording — confirm no automatic trimming; the button still works.
7. Export (MP4) a clip with auto trims — confirm dead space is removed from the output (trims already flow through the pipeline).

- [ ] **Step 3: Optional — export-touching tests**

If any export/render code was affected (it should not be by this plan), run: `npm run test:browser`.

- [ ] **Step 4: Finish the branch**

Use the `superpowers:finishing-a-development-branch` skill to decide merge/PR/cleanup.

## Self-Review

**Spec coverage:**
- Data model (`TrimRegion.source`) → Task 1. ✅
- Detector (amplitude + idle + transcript/voiceover refine, constants) → Tasks 2–3. ✅
- Graceful degradation (no audio → []; no telemetry → audio-only; no transcript → skip refine; voiceover protected) → Task 3 tests + `buildAutoTrimRegions`. ✅
- Apply-then-review, source promotion, one-undo batch → Task 6 (`handleAutoTrim`, promote-on-edit). ✅
- One-shot auto-run on fresh recordings + `autoTrimEnabled` opt-out → Tasks 4, 6, 7. ✅
- `useAudioPeaks` lifted (decode once) → Task 5. ✅
- Toolbar button + settings toggle + i18n across all locales → Task 7. ✅
- Testing (detector unit, persistence, manual integration) → Tasks 1–3, 8. ✅

**Placeholder scan:** No TBD/TODO; every code step shows full code; every test step shows assertions and the run command with expected result.

**Type consistency:** `TimeSpanMs {startMs,endMs}` used consistently; detector returns `Span {start,end}`; `buildAutoTrimRegions` maps `Span`→`TrimRegion` with `source:"auto"`; `AutoTrimInput` field names match call sites in Task 6. `autoTrimEnabled` name identical across state, persistence, props. `handleAutoTrim` produced in Task 6, consumed in Task 7.

**Known deferrals (not blockers):** Native (non-English) translations for the new i18n keys ship as English fallback to satisfy `i18n:check`; localize as a follow-up. Detector constants may be nudged against real recordings (Task 8 step 2) without design change.
