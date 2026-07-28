# Voiceover-Aware Auto-Trim Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make auto-trim reason about the *effective output audio* — when AI voiceover (replace-only) or a dub is active, treat voiceover-clip source coverage as "narration" (ignore the raw waveform + original transcript), trim the un-narrated + cursor-idle gaps, never trim across a segment anchor, and prompt to re-optimize when the audio reality changes.

**Architecture:** The pure detector (`trimSuggestionUtils.ts`) gains an audio `mode` (`raw` | `narration`). New pure voiceover helpers (`autoTrimVoiceover.ts`) resolve the mode, derive narrated source spans, and compute an audio signature. `VideoEditor.tsx` wires the mode into `buildAutoTrimRegions` and adds a debounced "re-optimize" toast that fires when the audio signature changes.

**Tech Stack:** Electron + React + TypeScript, Vite, Vitest (jsdom unit tier), Biome, sonner toasts, custom i18n.

## Global Constraints

- Node 22.x / npm 10.x. Renderer imports use the `@/*` alias; never deep relative paths.
- `interface` for object shapes, `type` for unions; **no `enum`**, avoid `any`.
- Any user-facing string added to **all** 13 locales under `src/i18n/locales/` (`ar en es fr it ja-JP ko-KR pt-BR ru tr vi zh-CN zh-TW`); English fallback acceptable for non-en (native translation deferred).
- Every commit must pass `biome check` (husky pre-commit via lint-staged) and `npx tsc --noEmit` (tsconfig has `noUnusedLocals` — an unused local/import fails tsc even when Biome passes). Don't use `--no-verify`.
- **Raw-mode behavior must be byte-for-byte unchanged** when voiceover is off (existing detector tests stay green).
- Tests co-located (`foo.ts` → `foo.test.ts`).
- Confirmed semantics (from the spec): `mode = "narration"` iff `voiceover.enabled && ≥1 segment status is "ready"` (mirrors exporter `hasVoiceoverReplacement`). In narration mode, `isSilent = true` everywhere (output is a silent baseline; narration coverage decides). Narrated source span per segment = ready → `[sourceStartMs, sourceStartMs + status.durationMs]`, not-ready → `[sourceStartMs, sourceEndMs]`. A trim must NEVER contain a segment's `sourceStartMs` (that makes `layoutVoiceover` drop the narration).

## File Structure

- `src/components/video-editor/timeline/trimSuggestionUtils.ts` — **modify**: `AutoTrimAudioMode`, `mode` + narration fields in `AutoTrimInput`, mode-gated `isSilent`, `spanContainsAnchor` + anchor invariant.
- `src/components/video-editor/timeline/trimSuggestionUtils.test.ts` — **modify**: narration-mode + anchor tests (existing raw tests unchanged).
- `src/components/video-editor/timeline/autoTrimVoiceover.ts` — **create**: `resolveAutoTrimAudioMode`, `deriveNarratedSourceSpans`, `computeAudioSignature`, `AUTO_TRIM_REOPTIMIZE_DEBOUNCE_MS`.
- `src/components/video-editor/timeline/autoTrimVoiceover.test.ts` — **create**: helper tests.
- `src/components/video-editor/VideoEditor.tsx` — **modify**: mode-aware `buildAutoTrimRegions`, `handleAutoTrim` guard, re-optimize prompt (refs + debounced effect + baseline updates).
- `src/i18n/locales/*/timeline.json` — **modify**: `reoptimize.title`, `reoptimize.action`.

---

### Task 1: Detector — audio mode + anchor invariant

**Files:**
- Modify: `src/components/video-editor/timeline/trimSuggestionUtils.ts`
- Test: `src/components/video-editor/timeline/trimSuggestionUtils.test.ts`

**Interfaces:**
- Produces: `export type AutoTrimAudioMode = "raw" | "narration"`; `AutoTrimInput` gains `mode?: AutoTrimAudioMode` (default `"raw"`), `narratedSpansMs?: TimeSpanMs[]`, `segmentAnchorsMs?: number[]`; `export function spanContainsAnchor(startMs, endMs, anchorsMs): boolean`.
- Consumes: existing helpers in the same file.

- [ ] **Step 1: Write failing tests**

Append to `trimSuggestionUtils.test.ts`. Reuse the existing `makePeaks` helper and `DURATION`/`N` constants already defined in the `buildAutoTrimSuggestions` describe block (import `buildAutoTrimSuggestions`, `spanContainsAnchor` — add `spanContainsAnchor` to the existing import from `./trimSuggestionUtils`):

```ts
describe("spanContainsAnchor", () => {
	it("detects an anchor inside [start,end)", () => {
		expect(spanContainsAnchor(1000, 2000, [1500])).toBe(true);
		expect(spanContainsAnchor(1000, 2000, [2000])).toBe(false); // end-exclusive
		expect(spanContainsAnchor(1000, 2000, [])).toBe(false);
	});
});

describe("buildAutoTrimSuggestions — narration mode", () => {
	const DURATION = 10_000;

	it("trims an un-narrated, idle gap between two narrations", () => {
		const result = buildAutoTrimSuggestions({
			mode: "narration",
			videoDurationMs: DURATION,
			cursorTelemetry: [],
			narratedSpansMs: [
				{ startMs: 0, endMs: 2000 },
				{ startMs: 6000, endMs: 8000 },
			],
			segmentAnchorsMs: [0, 6000],
			existingTrims: [],
		});
		// gap [2000,6000] → padded ~[2250,5750]; trailing [8000,10000] → ~[8250,10000]
		expect(result).toHaveLength(2);
		expect(result[0].start).toBeGreaterThanOrEqual(2200);
		expect(result[0].end).toBeLessThanOrEqual(5800);
		expect(result[1].end).toBe(10_000);
	});

	it("keeps a narrated span (silent B-roll under narration)", () => {
		const result = buildAutoTrimSuggestions({
			mode: "narration",
			videoDurationMs: DURATION,
			cursorTelemetry: [],
			narratedSpansMs: [{ startMs: 0, endMs: 10_000 }],
			segmentAnchorsMs: [0],
			existingTrims: [],
		});
		expect(result).toHaveLength(0);
	});

	it("keeps an un-narrated gap when the cursor is active", () => {
		const result = buildAutoTrimSuggestions({
			mode: "narration",
			videoDurationMs: DURATION,
			cursorTelemetry: [
				{ timeMs: 2000, cx: 0.1, cy: 0.1 },
				{ timeMs: 4000, cx: 0.9, cy: 0.9 },
				{ timeMs: 6000, cx: 0.1, cy: 0.1 },
			],
			narratedSpansMs: [
				{ startMs: 0, endMs: 2000 },
				{ startMs: 6000, endMs: 8000 },
			],
			segmentAnchorsMs: [0, 6000],
			existingTrims: [],
		});
		expect(result).toHaveLength(0);
	});

	it("ignores raw peaks entirely in narration mode (returns spans without peaks)", () => {
		const result = buildAutoTrimSuggestions({
			mode: "narration",
			videoDurationMs: DURATION,
			cursorTelemetry: [],
			peaks: null,
			narratedSpansMs: [{ startMs: 0, endMs: 2000 }],
			segmentAnchorsMs: [0],
			existingTrims: [],
		});
		// [2000,10000] is un-narrated + idle → trimmed
		expect(result).toHaveLength(1);
		expect(result[0].end).toBe(10_000);
	});

	it("returns [] when narratedSpansMs is empty (never trims the whole video)", () => {
		expect(
			buildAutoTrimSuggestions({
				mode: "narration",
				videoDurationMs: DURATION,
				cursorTelemetry: [],
				narratedSpansMs: [],
				segmentAnchorsMs: [],
				existingTrims: [],
			}),
		).toEqual([]);
	});

	it("never emits a trim that contains a segment anchor (backstop)", () => {
		// raw mode, all-silent, idle, one pending anchor mid-gap → the whole-gap candidate is dropped
		const silent = makePeaks(DURATION, 2000, () => 0.0);
		const withAnchor = buildAutoTrimSuggestions({
			mode: "raw",
			videoDurationMs: DURATION,
			cursorTelemetry: [],
			peaks: silent,
			segmentAnchorsMs: [5000],
			existingTrims: [],
		});
		expect(withAnchor.some((s) => 5000 >= s.start && 5000 < s.end)).toBe(false);
		expect(withAnchor).toHaveLength(0);
		// control: no anchor → a trim IS produced
		const noAnchor = buildAutoTrimSuggestions({
			mode: "raw",
			videoDurationMs: DURATION,
			cursorTelemetry: [],
			peaks: silent,
			segmentAnchorsMs: [],
			existingTrims: [],
		});
		expect(noAnchor.length).toBeGreaterThan(0);
	});
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/components/video-editor/timeline/trimSuggestionUtils.test.ts -t "narration mode"`
Expected: FAIL — `mode`/`narratedSpansMs`/`spanContainsAnchor` not supported yet.

- [ ] **Step 3: Implement**

In `trimSuggestionUtils.ts`, after the `AUTO_TRIM_IDLE_MOVE` constant add:

```ts
export type AutoTrimAudioMode = "raw" | "narration";
```

Add the `spanContainsAnchor` helper next to `spanOverlapsAny`:

```ts
/** True when any anchor falls in [startMs, endMs). Used to guard voiceover segment anchors. */
export function spanContainsAnchor(startMs: number, endMs: number, anchorsMs: number[]): boolean {
	return anchorsMs.some((a) => a >= startMs && a < endMs);
}
```

Replace the `AutoTrimInput` interface with:

```ts
export interface AutoTrimInput {
	/** "raw" = decide silence from the recording waveform; "narration" = from voiceover coverage. */
	mode?: AutoTrimAudioMode;
	videoDurationMs: number;
	cursorTelemetry: CursorTelemetryPoint[];
	/** Click timestamps (ms) — a click in a window keeps it. */
	clickTimestampsMs?: number[];
	/** Existing trims (manual + promoted) to avoid overlapping. */
	existingTrims: TimeSpanMs[];
	/** raw mode: audio peak envelope from useAudioPeaks; null when there is no decodable audio. */
	peaks?: Float32Array | null;
	/** raw mode: source-time spans where speech occurs (from transcript words). */
	speechSpansMs?: TimeSpanMs[];
	/** raw mode: source-time spans covered by AI voiceover (legacy keep-regions). */
	voiceoverSpansMs?: TimeSpanMs[];
	/** narration mode: source-time spans the voiceover clips play over. */
	narratedSpansMs?: TimeSpanMs[];
	/** Voiceover segment source anchors — a trim must never cross one (would drop the narration). */
	segmentAnchorsMs?: number[];
}
```

Replace the body of `buildAutoTrimSuggestions` with:

```ts
export function buildAutoTrimSuggestions(input: AutoTrimInput): Span[] {
	const {
		mode = "raw",
		videoDurationMs,
		cursorTelemetry,
		clickTimestampsMs = [],
		existingTrims,
		peaks = null,
		speechSpansMs = [],
		voiceoverSpansMs = [],
		narratedSpansMs = [],
		segmentAnchorsMs = [],
	} = input;

	if (videoDurationMs <= 0) return [];
	if (mode === "raw" && (!peaks || peaks.length === 0)) return [];
	if (mode === "narration" && narratedSpansMs.length === 0) return [];

	const telemetry = normalizeCursorTelemetry(cursorTelemetry, videoDurationMs);
	const silenceThreshold =
		mode === "raw" && peaks
			? Math.max(AUTO_TRIM_SILENCE_ABS_FLOOR, AUTO_TRIM_SILENCE_RATIO * computeGlobalPeakMax(peaks))
			: 0;
	const narratedSpans = mode === "narration" ? narratedSpansMs : [...speechSpansMs, ...voiceoverSpansMs];

	// 1. Grid-walk → coalesce contiguous dead windows into raw spans.
	const rawSpans: TimeSpanMs[] = [];
	let current: TimeSpanMs | null = null;
	for (let t = 0; t < videoDurationMs; t += AUTO_TRIM_GRID_MS) {
		const wStart = t;
		const wEnd = Math.min(t + AUTO_TRIM_GRID_MS, videoDurationMs);
		// Narration mode: the output is a silent baseline except under clips, so amplitude is
		// meaningless — coverage alone decides. Raw mode: gate on the recording waveform.
		const isSilent =
			mode === "narration" ||
			(peaks !== null &&
				peakAbsMaxInRange(peaks, wStart, wEnd, videoDurationMs) < silenceThreshold);
		const isIdle =
			(telemetry.length === 0 ||
				maxCursorDisplacementInWindow(telemetry, wStart, wEnd) < AUTO_TRIM_IDLE_MOVE) &&
			!hasTimestampInWindow(clickTimestampsMs, wStart, wEnd);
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

	// 2. Min-length → edge padding → overlap + anchor filtering.
	const out: Span[] = [];
	for (const span of rawSpans) {
		if (span.endMs - span.startMs < AUTO_TRIM_MIN_DEAD_MS) continue;
		const padStart = span.startMs > 0 ? span.startMs + AUTO_TRIM_EDGE_PADDING_MS : 0;
		const padEnd =
			span.endMs < videoDurationMs ? span.endMs - AUTO_TRIM_EDGE_PADDING_MS : videoDurationMs;
		if (padEnd - padStart < AUTO_TRIM_MIN_KEPT_MS) continue;
		if (spanOverlapsAny(existingTrims, padStart, padEnd)) continue;
		// Never cut across a voiceover anchor — layoutVoiceover would drop that narration.
		if (spanContainsAnchor(padStart, padEnd, segmentAnchorsMs)) continue;
		out.push({ start: Math.round(padStart), end: Math.round(padEnd) });
	}

	return out.sort((a, b) => a.start - b.start);
}
```

- [ ] **Step 4: Run the full detector test file**

Run: `npx vitest run src/components/video-editor/timeline/trimSuggestionUtils.test.ts`
Expected: PASS — new narration + anchor tests green, all pre-existing raw-mode tests still green (they omit `mode` → default `"raw"`).

- [ ] **Step 5: Typecheck, lint, commit**

```bash
npx tsc --noEmit && npm run lint
git add src/components/video-editor/timeline/trimSuggestionUtils.ts src/components/video-editor/timeline/trimSuggestionUtils.test.ts
git commit -m "feat(trim): audio mode (raw|narration) + anchor invariant in detector"
```

---

### Task 2: Voiceover helpers (mode / narrated spans / signature)

**Files:**
- Create: `src/components/video-editor/timeline/autoTrimVoiceover.ts`
- Test: `src/components/video-editor/timeline/autoTrimVoiceover.test.ts`

**Interfaces:**
- Consumes: `AutoTrimAudioMode`, `TimeSpanMs` from `./trimSuggestionUtils`; `VoiceoverSegment`, `SegmentSynthStatus` from `@/lib/voiceover/types`.
- Produces: `resolveAutoTrimAudioMode(voiceoverEnabled, segments, statuses): AutoTrimAudioMode`; `deriveNarratedSourceSpans(segments, statuses): TimeSpanMs[]`; `computeAudioSignature({voiceoverEnabled, outputLanguage, segments, statuses}): string`; `AUTO_TRIM_REOPTIMIZE_DEBOUNCE_MS = 600`.

- [ ] **Step 1: Write failing tests**

Create `src/components/video-editor/timeline/autoTrimVoiceover.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import type { SegmentSynthStatus, VoiceoverSegment } from "@/lib/voiceover/types";
import {
	computeAudioSignature,
	deriveNarratedSourceSpans,
	resolveAutoTrimAudioMode,
} from "./autoTrimVoiceover";

function seg(id: string, sourceStartMs: number, sourceEndMs: number): VoiceoverSegment {
	return { id, sourceStartMs, sourceEndMs, text: "x" };
}
const ready = (durationMs: number): SegmentSynthStatus => ({
	state: "ready",
	audioKey: "k",
	durationMs,
});

describe("resolveAutoTrimAudioMode", () => {
	const segments = [seg("vo-1", 0, 2000)];
	it("is raw when voiceover disabled", () => {
		expect(resolveAutoTrimAudioMode(false, segments, { "vo-1": ready(3000) })).toBe("raw");
	});
	it("is raw when enabled but nothing ready", () => {
		expect(resolveAutoTrimAudioMode(true, segments, { "vo-1": { state: "queued" } })).toBe("raw");
	});
	it("is narration when enabled with a ready clip", () => {
		expect(resolveAutoTrimAudioMode(true, segments, { "vo-1": ready(3000) })).toBe("narration");
	});
});

describe("deriveNarratedSourceSpans", () => {
	it("uses clip duration when ready, original span when not", () => {
		const segments = [seg("vo-1", 1000, 2000), seg("vo-2", 5000, 9000)];
		const spans = deriveNarratedSourceSpans(segments, { "vo-1": ready(4000) });
		expect(spans).toEqual([
			{ startMs: 1000, endMs: 5000 }, // ready → start + durationMs
			{ startMs: 5000, endMs: 9000 }, // not ready → sourceEnd
		]);
	});
});

describe("computeAudioSignature", () => {
	const segments = [seg("vo-1", 0, 2000)];
	const base = { voiceoverEnabled: true, outputLanguage: "source", segments };
	it("changes when a ready duration changes", () => {
		const a = computeAudioSignature({ ...base, statuses: { "vo-1": ready(3000) } });
		const b = computeAudioSignature({ ...base, statuses: { "vo-1": ready(3500) } });
		expect(a).not.toBe(b);
	});
	it("changes when output language changes", () => {
		const a = computeAudioSignature({ ...base, statuses: {} });
		const b = computeAudioSignature({ ...base, outputLanguage: "es", statuses: {} });
		expect(a).not.toBe(b);
	});
	it("is stable for the same inputs", () => {
		const a = computeAudioSignature({ ...base, statuses: { "vo-1": ready(3000) } });
		const b = computeAudioSignature({ ...base, statuses: { "vo-1": ready(3000) } });
		expect(a).toBe(b);
	});
});
```

- [ ] **Step 2: Run to verify fail**

Run: `npx vitest run src/components/video-editor/timeline/autoTrimVoiceover.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

Create `src/components/video-editor/timeline/autoTrimVoiceover.ts`:

```ts
import type { SegmentSynthStatus, VoiceoverSegment } from "@/lib/voiceover/types";
import type { AutoTrimAudioMode, TimeSpanMs } from "./trimSuggestionUtils";

/** Debounce before offering re-optimization, so multi-segment synthesis settles first (ms). */
export const AUTO_TRIM_REOPTIMIZE_DEBOUNCE_MS = 600;

/**
 * "narration" when voiceover effectively replaces the audio (enabled + ≥1 synthesized clip),
 * mirroring the exporter's hasVoiceoverReplacement; otherwise "raw".
 */
export function resolveAutoTrimAudioMode(
	voiceoverEnabled: boolean,
	segments: VoiceoverSegment[],
	statuses: Record<string, SegmentSynthStatus>,
): AutoTrimAudioMode {
	const anyReady = voiceoverEnabled && segments.some((s) => statuses[s.id]?.state === "ready");
	return anyReady ? "narration" : "raw";
}

/**
 * Source-time spans the voiceover narration plays over. Ready segment → [start, start+clipDuration]
 * (the source video shown under the narration at 1×); not-yet-synthesized → conservative original
 * span so we never pre-trim a segment about to be voiced.
 */
export function deriveNarratedSourceSpans(
	segments: VoiceoverSegment[],
	statuses: Record<string, SegmentSynthStatus>,
): TimeSpanMs[] {
	return segments.map((s) => {
		const st = statuses[s.id];
		const endMs =
			st?.state === "ready"
				? s.sourceStartMs + st.durationMs
				: Math.max(s.sourceEndMs, s.sourceStartMs + 1);
		return { startMs: s.sourceStartMs, endMs };
	});
}

/**
 * Stable string of everything that changes the effective output audio. Changing it means the
 * current auto-trims may be stale, so we offer re-optimization.
 */
export function computeAudioSignature(input: {
	voiceoverEnabled: boolean;
	outputLanguage: string;
	segments: VoiceoverSegment[];
	statuses: Record<string, SegmentSynthStatus>;
}): string {
	const { voiceoverEnabled, outputLanguage, segments, statuses } = input;
	const mode = resolveAutoTrimAudioMode(voiceoverEnabled, segments, statuses);
	const segPart = segments
		.map((s) => {
			const st = statuses[s.id];
			const dur = st?.state === "ready" ? st.durationMs : 0;
			return `${s.id}@${s.sourceStartMs}:${dur}`;
		})
		.join(",");
	return `${mode}|${outputLanguage}|${segPart}`;
}
```

- [ ] **Step 4: Run tests to verify pass**

Run: `npx vitest run src/components/video-editor/timeline/autoTrimVoiceover.test.ts`
Expected: PASS.

- [ ] **Step 5: Typecheck, lint, commit**

```bash
npx tsc --noEmit && npm run lint
git add src/components/video-editor/timeline/autoTrimVoiceover.ts src/components/video-editor/timeline/autoTrimVoiceover.test.ts
git commit -m "feat(trim): voiceover audio-mode + narrated-span + signature helpers"
```

---

### Task 3: Mode-aware `buildAutoTrimRegions` + button guard

**Files:**
- Modify: `src/components/video-editor/VideoEditor.tsx` (`buildAutoTrimRegions` ~1417-1452; `handleAutoTrim` ~1520-1537)

**Interfaces:**
- Consumes: `resolveAutoTrimAudioMode`, `deriveNarratedSourceSpans` from `./timeline/autoTrimVoiceover`; existing `voiceoverStatuses`, `voiceover`, `transcript`, `audioPeaks`, `cursorTelemetry`, `cursorClickTimestamps`, `duration`, `nextTrimIdRef`.

- [ ] **Step 1: Add imports**

Add to the import from `./timeline/autoTrimVoiceover` (create the import line near the `buildAutoTrimSuggestions` import at line ~104):

```ts
import { deriveNarratedSourceSpans, resolveAutoTrimAudioMode } from "./timeline/autoTrimVoiceover";
```

- [ ] **Step 2: Rewrite `buildAutoTrimRegions`**

Replace the current `buildAutoTrimRegions` useCallback body (lines ~1417-1452) with:

```ts
	const buildAutoTrimRegions = useCallback(
		(existingTrims: TrimRegion[]): TrimRegion[] => {
			const videoDurationMs = Math.round(duration * 1000);
			const mode = resolveAutoTrimAudioMode(
				voiceover.enabled,
				voiceover.segments,
				voiceoverStatuses,
			);
			const segmentAnchorsMs = voiceover.enabled
				? voiceover.segments.map((s) => s.sourceStartMs)
				: [];
			const speechSpansMs: TimeSpanMs[] =
				mode === "raw"
					? (transcript?.segments ?? []).map((s) => ({
							startMs: Math.round(s.startSec * 1000),
							endMs: Math.round(s.endSec * 1000),
						}))
					: [];
			const narratedSpansMs: TimeSpanMs[] =
				mode === "narration"
					? deriveNarratedSourceSpans(voiceover.segments, voiceoverStatuses)
					: [];
			const spans = buildAutoTrimSuggestions({
				mode,
				peaks: mode === "raw" ? audioPeaks : null,
				videoDurationMs,
				cursorTelemetry,
				clickTimestampsMs: cursorClickTimestamps,
				speechSpansMs,
				narratedSpansMs,
				segmentAnchorsMs,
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
			voiceoverStatuses,
		],
	);
```

- [ ] **Step 3: Update the `handleAutoTrim` guard**

In `handleAutoTrim` (lines ~1520-1537), replace the leading `if (!audioPeaks) {...}` guard with a mode-aware guard, and add `voiceover`/`voiceoverStatuses` to the dep array:

```ts
	const handleAutoTrim = useCallback(() => {
		const mode = resolveAutoTrimAudioMode(
			voiceover.enabled,
			voiceover.segments,
			voiceoverStatuses,
		);
		if (mode === "raw" && !audioPeaks) {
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
	}, [
		audioPeaks,
		voiceover.enabled,
		voiceover.segments,
		voiceoverStatuses,
		trimRegions,
		buildAutoTrimRegions,
		pushState,
		tTimeline,
	]);
```

> Note: the `lastAutoTrimSignatureRef` update is added to this handler in Task 5.

- [ ] **Step 4: Typecheck, lint, run detector tests**

Run: `npx tsc --noEmit && npm run lint && npx vitest run src/components/video-editor/timeline/trimSuggestionUtils.test.ts src/components/video-editor/timeline/autoTrimVoiceover.test.ts`
Expected: all clean/green. (`voiceoverStatuses` is already in scope — it's used by `voiceoverPlacedClips`.)

- [ ] **Step 5: Commit**

```bash
git add src/components/video-editor/VideoEditor.tsx
git commit -m "feat(trim): make buildAutoTrimRegions voiceover-aware (raw|narration)"
```

---

### Task 4: i18n — re-optimize prompt keys

**Files:**
- Modify: `src/i18n/locales/*/timeline.json`

- [ ] **Step 1: Add keys to all locales**

Run from repo root:

```bash
node -e '
const fs = require("fs"); const path = require("path");
const base = "src/i18n/locales";
for (const loc of fs.readdirSync(base)) {
  const p = path.join(base, loc, "timeline.json");
  const tl = JSON.parse(fs.readFileSync(p, "utf8"));
  tl.reoptimize = tl.reoptimize || {};
  tl.reoptimize.title = "Voiceover changed — re-optimize trims?";
  tl.reoptimize.action = "Re-optimize";
  fs.writeFileSync(p, JSON.stringify(tl, null, "\t") + "\n");
}
console.log("done");
'
```

- [ ] **Step 2: Verify parity + lint**

Run: `npm run i18n:check 2>&1 | grep -i reoptimize || echo "reoptimize keys OK in all locales"`
Expected: no `reoptimize` key reported missing. (Note: `i18n:check` may still exit 1 due to **pre-existing** auto-zoom key debt — unrelated to this change; confirm no `reoptimize.*` appears in its missing list.)
Then: `npm run lint` (accept any biome JSON reformatting).

- [ ] **Step 3: Commit**

```bash
git add src/i18n/locales
git commit -m "i18n(trim): re-optimize prompt strings"
```

---

### Task 5: Re-optimize prompt (signature + debounced toast)

**Files:**
- Modify: `src/components/video-editor/VideoEditor.tsx`

**Interfaces:**
- Consumes: `computeAudioSignature`, `AUTO_TRIM_REOPTIMIZE_DEBOUNCE_MS` from `./timeline/autoTrimVoiceover`; `autoTrimEnabled`, `voiceover`, `voiceoverStatuses`, `outputLanguage`, `handleAutoTrim`, `tTimeline`, `toast`.

- [ ] **Step 1: Extend the autoTrimVoiceover import**

Update the import added in Task 3:

```ts
import {
	AUTO_TRIM_REOPTIMIZE_DEBOUNCE_MS,
	computeAudioSignature,
	deriveNarratedSourceSpans,
	resolveAutoTrimAudioMode,
} from "./timeline/autoTrimVoiceover";
```

- [ ] **Step 2: Add the signature refs**

Immediately after the `autoTrimProcessedSourceRef` declaration (line ~1489), add:

```ts
	// Audio state the current auto-trims reflect; when it changes (voiceover/dub), offer re-optimize.
	const lastAutoTrimSignatureRef = useRef<string | null>(null);
	const promptedSignatureRef = useRef<string | null>(null);
	const reoptimizeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
```

- [ ] **Step 3: Record the baseline signature where trims are applied / a project loads**

(a) In the one-shot auto-trim effect, replace the tail (from `const newRegions = buildAutoTrimRegions([]);` through the `pushState(...)`) with a version that always records the baseline signature:

```ts
		const newRegions = buildAutoTrimRegions([]);
		autoTrimProcessedSourceRef.current = cursorTelemetrySourcePath;
		lastAutoTrimSignatureRef.current = computeAudioSignature({
			voiceoverEnabled: voiceover.enabled,
			outputLanguage,
			segments: voiceover.segments,
			statuses: voiceoverStatuses,
		});
		if (newRegions.length === 0) return;
		pushState((prev) => ({ trimRegions: [...prev.trimRegions, ...newRegions] }));
```

Add `outputLanguage`, `voiceover.enabled`, `voiceover.segments`, `voiceoverStatuses` to that effect's dependency array.

(b) In the project-load handler, next to `autoTrimProcessedSourceRef.current = sourcePath;` (line ~700), seed the baseline so loaded projects only prompt on *future* changes:

```ts
			autoTrimProcessedSourceRef.current = sourcePath;
			lastAutoTrimSignatureRef.current = computeAudioSignature({
				voiceoverEnabled: normalizedEditor.voiceover.enabled,
				outputLanguage: normalizedEditor.outputLanguage,
				segments: normalizedEditor.voiceover.segments,
				statuses: {},
			});
			promptedSignatureRef.current = null;
```

> `statuses: {}` is correct at load — no clips are synthesized yet on a fresh load; the baseline is the "no ready clips" state, and the prompt fires once synthesis produces ready clips.

(c) In `handleAutoTrim`, after the successful `pushState({ trimRegions: [...] })` and before/after the success toast, record the applied signature:

```ts
		pushState({ trimRegions: [...manualTrims, ...fresh] });
		lastAutoTrimSignatureRef.current = computeAudioSignature({
			voiceoverEnabled: voiceover.enabled,
			outputLanguage,
			segments: voiceover.segments,
			statuses: voiceoverStatuses,
		});
		toast.success(/* unchanged */);
```

Add `outputLanguage` to `handleAutoTrim`'s dependency array.

- [ ] **Step 4: Add the debounced re-optimize prompt effect**

After `handleAutoTrim` (after line ~1537), add:

```ts
	// When the effective audio changes (voiceover enabled/synthesized/localized/disabled), offer to
	// re-optimize the auto-trims. Debounced so multi-segment synthesis settles into one prompt.
	useEffect(() => {
		if (!autoTrimEnabled) return;
		if (lastAutoTrimSignatureRef.current === null) return; // no baseline yet (nothing applied)
		const signature = computeAudioSignature({
			voiceoverEnabled: voiceover.enabled,
			outputLanguage,
			segments: voiceover.segments,
			statuses: voiceoverStatuses,
		});
		if (signature === lastAutoTrimSignatureRef.current) return; // trims already reflect this
		if (signature === promptedSignatureRef.current) return; // already prompted/dismissed
		if (reoptimizeTimerRef.current) clearTimeout(reoptimizeTimerRef.current);
		reoptimizeTimerRef.current = setTimeout(() => {
			promptedSignatureRef.current = signature;
			toast(tTimeline("reoptimize.title"), {
				action: { label: tTimeline("reoptimize.action"), onClick: () => handleAutoTrim() },
			});
		}, AUTO_TRIM_REOPTIMIZE_DEBOUNCE_MS);
		return () => {
			if (reoptimizeTimerRef.current) clearTimeout(reoptimizeTimerRef.current);
		};
	}, [
		autoTrimEnabled,
		voiceover.enabled,
		voiceover.segments,
		voiceoverStatuses,
		outputLanguage,
		handleAutoTrim,
		tTimeline,
	]);
```

- [ ] **Step 5: Typecheck, lint**

Run: `npx tsc --noEmit && npm run lint`
Expected: clean. (All refs consumed; `computeAudioSignature`/`AUTO_TRIM_REOPTIMIZE_DEBOUNCE_MS` used.)

- [ ] **Step 6: Commit**

```bash
git add src/components/video-editor/VideoEditor.tsx
git commit -m "feat(trim): prompt to re-optimize trims when voiceover/dub audio changes"
```

---

### Task 6: Final verification

**Files:** none (verification only)

- [ ] **Step 1: Full gate**

Run: `npm run lint && npx tsc --noEmit && npm run test`
Expected: lint clean, tsc exit 0, all unit tests pass (detector + autoTrimVoiceover green; no regression). `npm run i18n:check` may still fail ONLY on pre-existing auto-zoom keys — confirm no `reoptimize.*` / `autoTrim` key is in its missing list.

- [ ] **Step 2: Manual smoke (real app)**

Run `npm run dev`, then:
1. Open a recording where you **talked on camera** but will replace it with voiceover. Confirm raw-mode auto-trim behaves as before (no voiceover yet).
2. Enable AI voiceover, write/seed a script that **only narrates part** of the timeline, synthesize. Confirm: a **"Voiceover changed — re-optimize trims?"** toast appears once synthesis settles.
3. Click **Re-optimize**. Confirm: stretches you talked over but that voiceover does NOT cover get trimmed (previously kept); voiceover-covered stretches (incl. originally-silent B-roll) are kept; **no narration segment disappears** from the voiceover panel (anchor invariant).
4. Edit a segment's text → re-synthesize (duration changes) → confirm the prompt reappears; re-optimize updates trims.
5. Apply a **language dub** (output-language selector → localize). Confirm the prompt appears and re-optimize works against the dubbed audio.
6. Disable voiceover. Confirm the prompt offers to re-optimize back to raw.
7. Export MP4 with voiceover + re-optimized trims — confirm dead space is gone and no narration is cut off.

- [ ] **Step 3: Finish the branch**

Use the `superpowers:finishing-a-development-branch` skill.

## Self-Review

**Spec coverage:**
- Audio-mode model + narration `isSilent=true` → Task 1. ✅
- Narrated source spans (clip-duration keep-model) → Task 2 (`deriveNarratedSourceSpans`) + Task 3. ✅
- Raw waveform + original transcript ignored in narration mode → Task 1 (`isSilent`/`narratedSpans` branch) + Task 3 (peaks/speech only in raw). ✅
- Anchor invariant → Task 1 (`spanContainsAnchor`) + Task 3 (anchors plumbed in both modes when VO has segments). ✅
- Effective-replace mode resolution (enabled + ≥1 ready) → Task 2 (`resolveAutoTrimAudioMode`). ✅
- Prompt to re-optimize on synth/localize settle → Task 4 (i18n) + Task 5 (debounced signature effect). ✅
- Dub/output-language via same path → covered by `narration` mode + `outputLanguage` in the signature. ✅
- No persistence changes → confirmed (all derived at runtime). ✅
- Tests: detector narration + anchor (Task 1), helpers (Task 2), gate + manual smoke (Task 6). ✅

**Placeholder scan:** No TBD/TODO; every code step shows full code; test steps show assertions + run commands + expected results.

**Type consistency:** `AutoTrimAudioMode`/`TimeSpanMs` exported from `trimSuggestionUtils` and imported by `autoTrimVoiceover`; `deriveNarratedSourceSpans`/`resolveAutoTrimAudioMode`/`computeAudioSignature` signatures match call sites in Tasks 3 & 5; `SegmentSynthStatus.durationMs` (only on the `"ready"` variant) accessed via the `state === "ready"` narrow. `mode` optional-default-`"raw"` keeps existing detector tests compiling.

**Known/accepted:** Pre-existing `i18n:check` auto-zoom debt persists (out of scope). Task 5's prompt wiring is React/timer-heavy and covered by tsc/lint + manual smoke rather than a unit test; the risky logic (signature/mode/narrated-span) is pure and unit-tested in Task 2. Anchor backstop **drops** (not splits) a candidate trim containing an anchor — conservative; splitting is a possible future refinement.
