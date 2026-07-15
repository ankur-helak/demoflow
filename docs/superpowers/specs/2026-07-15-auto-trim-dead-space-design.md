# Auto-Trim Dead Space — Design

**Date:** 2026-07-15
**Status:** Approved design → implementation planning
**Area:** `src/components/video-editor/` (renderer)

## Summary

Add a feature that **auto-suggests and applies trim regions** to remove "dead space" from
a recording — stretches where the user is **not speaking** (audio is minimal) **and** the
**cursor is not moving** (from recorded telemetry). These stretches are typically loading
screens, thinking pauses, or otherwise low-value time.

Detected dead spans become normal `TrimRegion`s on the timeline, tagged `source: "auto"`, so
they flow through the existing trim → export pipeline (`computeSegments` in `streamingDecoder.ts`)
with zero export-side changes. The feature is a direct structural twin of the existing
**auto-zoom** suggestion system (`zoomSuggestionUtils.ts` + the `buildAutoZoomRegions` /
`autoProcessedSourceRef` machinery in `VideoEditor.tsx`).

## Goals

- One-click removal of dead space, mirroring the auto-zoom UX users already know.
- Detection that combines **audio silence** (base signal) with **cursor idleness**, refined by
  **speech transcript** and **AI-voiceover** presence so real content is never cut.
- Fully **reviewable and reversible**: suggestions are ordinary trim regions the user can tweak,
  delete, or undo as a single batch.
- **Offline-capable**: works with no OpenAI key and no transcript; degrades gracefully when
  cursor telemetry is absent.

## Non-goals

- No new user-facing tuning knobs (fixed, well-tuned constants — same philosophy as auto-zoom).
- No new audio-decode pass or RMS energy series (the existing peak envelope is sufficient).
- No changes to the export/muxer/audio-encoder trim handling — trims already work end-to-end.
- No continuous "auto-managed" mode that keeps re-syncing on every edit.

## Decisions (resolved during brainstorming)

| Decision | Choice |
| --- | --- |
| Interaction model | **Apply, then review** — batch-create `source:"auto"` trims; individually editable; one undo reverts the batch. |
| Silence signal | **Amplitude base + transcript refine** — waveform envelope is the base; word-level transcript prevents cutting quiet speech when a transcript exists. |
| Threshold exposure | **Fixed smart defaults** — no UI knobs. |
| Trigger timing | **Button + one-shot auto-run on fresh recordings** (like auto-zoom). |
| No cursor telemetry | **Fall back to audio-only** detection. |
| AI-voiceover spans | **Protect** — never trim a span covered by a voiceover segment. |

## Data model

Add an optional source tag to `TrimRegion`, mirroring `ZoomRegionSource`
(`src/components/video-editor/types.ts:69`, `:211-215`):

```ts
export type TrimRegionSource = "auto" | "manual";

export interface TrimRegion {
	id: string;
	startMs: number;
	endMs: number;
	source?: TrimRegionSource; // undefined ⇒ treated as "manual" (back-compat)
}
```

Semantics (twinning zoom):
- Manual **Add Trim** (`handleTrimAdded`, `VideoEditor.tsx:1458`) sets `source: "manual"`.
- Auto-generated trims set `source: "auto"`.
- Editing an auto-trim's span (`handleTrimSpanChange`, `VideoEditor.tsx:1494`) **promotes it to
  `"manual"`**, exactly as `handleZoomSpanChange` does at `VideoEditor.tsx:1485`. This protects
  user tweaks from being wiped when auto-trim re-runs.
- `projectPersistence.ts` (normalization `:317-324`, write `:534`) preserves `source`; legacy
  projects load with `source` defaulted to `"manual"`.

## Detection engine

New pure module: `src/components/video-editor/timeline/trimSuggestionUtils.ts` (twin of
`zoomSuggestionUtils.ts`). No React, no I/O — fully unit-testable.

```ts
export interface AutoTrimInput {
	peaks: Float32Array | null;      // useAudioPeaks output: [min0,max0,min1,max1,...]
	videoDurationMs: number;
	cursorTelemetry: CursorTelemetryPoint[]; // may be empty
	speechSpansMs?: Span[];          // from transcript segments (optional)
	voiceoverSpansMs?: Span[];       // voiceover segments' SOURCE spans (optional)
	existingTrims: TrimRegion[];     // to avoid overlap / respect manual trims
}

export function buildAutoTrimSuggestions(input: AutoTrimInput): Span[];
```

### Algorithm

1. **Grid walk.** Step across `[0, videoDurationMs)` in `GRID_MS`-wide windows.
2. **Per-window signals:**
   - `isSilent` — the peak `absMax` over the window's peak-block range is
     `< max(ABS_FLOOR, SILENCE_RATIO × globalMax)`. Relative-to-loudest so it adapts to
     recording level; `ABS_FLOOR` guards near-silent recordings. Peak index for time `t`:
     `floor((t / videoDurationMs) × (peaks.length / 2))` (same mapping as
     `BackgroundWaveform.tsx:100-109`).
   - `isCursorIdle` — max cursor displacement across the window (`interpolateCursorAt` at window
     start vs end, plus intermediate samples) `< IDLE_MOVE` **and** no `interactionType` click
     sample lands in the window. **If `cursorTelemetry` is empty → treated as idle** (audio-only
     fallback).
   - `isNarrated` — a `speechSpansMs` entry **or** a `voiceoverSpansMs` entry overlaps the window.
3. **Dead test:** window is dead iff `isSilent && isCursorIdle && !isNarrated`.
4. **Coalesce** consecutive dead windows into raw spans.
5. **Min length:** drop raw spans shorter than `MIN_DEAD_MS`.
6. **Edge padding:** shrink each span inward by `EDGE_PADDING_MS` on each side so cuts aren't
   tight against resuming speech/motion. Exception: no inward padding on the timeline's absolute
   `0` start or `videoDurationMs` end (leading/trailing dead space is cut flush). Drop spans that
   become shorter than `MIN_KEPT_MS` after padding.
7. **Overlap resolution:** discard or clamp any suggestion that intersects an `existingTrims`
   entry; never emit a span that straddles a manual trim. (Two auto-suggestions can't overlap by
   construction.)
8. Return `Span[]` sorted by start.

### Constants (single source of truth in the module)

| Constant | Value | Rationale |
| --- | --- | --- |
| `GRID_MS` | `100` | Fine enough for tight cuts, coarse enough to be cheap. |
| `MIN_DEAD_MS` | `1500` | Below this, a cut is more jarring than the dead time saved. |
| `EDGE_PADDING_MS` | `250` | Breathing room before speech/motion resumes. |
| `MIN_KEPT_MS` | `800` | Discard spans too short to be worth cutting after padding. |
| `SILENCE_RATIO` | `0.08` | Fraction of loudest peak treated as "silent". |
| `ABS_FLOOR` | small ε | Absolute floor so quiet recordings don't self-normalize to noise. |
| `IDLE_MOVE` | `0.015` | Normalized displacement threshold (auto-zoom dwell uses `0.02`). |

All values are tunable in one place and covered by unit tests; final numbers may be nudged during
implementation against real recordings.

## Wiring (`VideoEditor.tsx`)

Twin the auto-zoom machinery (`VideoEditor.tsx:1372-1442`):

- **Lift `useAudioPeaks` up.** Today it's called in `TimelineEditor.tsx:620` for the waveform.
  Move the `useAudioPeaks(sourceUrl)` call into `VideoEditor` and pass `peaks` down to
  `TimelineEditor` as a prop (also feeding `BackgroundWaveform`). This is the one targeted
  refactor — it avoids decoding the audio twice now that both the waveform and the detector need
  the peaks. `showTrimWaveform` gating still applies to rendering only.
- **`buildAutoTrimRegions(existingTrims)`** — twin of `buildAutoZoomRegions`
  (`VideoEditor.tsx:1374`). Assembles `AutoTrimInput` from `peaks`, `duration`, `cursorTelemetry`,
  transcript-derived `speechSpansMs`, voiceover source spans, and `existingTrims`; maps each
  returned `Span` to a `TrimRegion` with `id: `trim-${nextTrimIdRef.current++}`` and
  `source: "auto"`.
- **`speechSpansMs`** — derived from the current transcript (`useTranscript` /
  `CaptionSegment[]`), coalescing word timings into speech spans (reuse/adapt
  `segmentTranscript` from `src/lib/voiceover/segmentation.ts`). Undefined when no transcript.
- **`voiceoverSpansMs`** — the source spans of existing voiceover segments (the same source
  anchors `isAnchorTrimmed` / `mapSourceToOutputMs` operate on in `src/lib/voiceover/layout.ts`).
  Undefined when voiceover isn't in use.
- **One-shot auto-run** — an effect twinning the `autoProcessedSourceRef` guard
  (`VideoEditor.tsx:1400-1422`): once per fresh source, when `peaks !== null`, `duration > 0`, and
  there are no existing trims, apply `buildAutoTrimRegions([])` via a single `pushState`. Gated by
  the `autoTrimEnabled` editor-state flag (see below). Loaded projects are marked processed so
  they're never disturbed. Note the extra readiness condition vs auto-zoom: this effect must wait
  for the async `peaks` to resolve.
- **`autoTrimEnabled`** (editor state, default `true`, persisted) gates **only** the one-shot
  auto-run on fresh recordings — it is the user's opt-out of automatic trimming. The explicit
  toolbar button runs regardless of this flag.
- **Explicit action `handleAutoTrim()`** — regenerates on demand: replace existing `source:"auto"`
  trims, preserve `"manual"` (and promoted-auto) trims, append fresh suggestions — one `pushState`,
  one undo step. (`prev.trimRegions.filter(t => t.source !== "auto")` then append, mirroring the
  wand-off branch of `handleToggleAutoZoom` at `:1437`.)

## UI

- A **timeline-toolbar button** next to the trim (scissors) tool, styled like the auto-zoom magic
  wand — a wand action labelled "Auto-remove dead space". Invokes `handleAutoTrim()` and always
  runs regardless of `autoTrimEnabled`.
- A **settings toggle** "Auto-remove dead space on new recordings" in `SettingsPanel`, bound to
  `autoTrimEnabled` and persisted — mirroring the existing `showTrimWaveform` toggle
  (`SettingsPanel.tsx:1895`). This is the opt-out for the automatic on-fresh-recording run.
- **Toast feedback** on explicit press:
  - success → "Removed N dead sections (Xs)"
  - none found → "No dead space found"
  - no audio track (`peaks === null`) → "No audio to analyze"
- New i18n keys added to **all** locale files under `src/i18n/locales/`, verified with
  `npm run i18n:check`. (No `electron/i18n.ts` change — this surface is renderer-only.)

## Edge cases & degradation

| Case | Behavior |
| --- | --- |
| No audio track (`peaks === null`) | No suggestions; explicit press shows "No audio to analyze"; one-shot run no-ops. |
| No cursor telemetry | Audio-only detection (idle guard treated as always-idle). Still catches loading screens / dead air. |
| Transcript absent | Skip the speech refine; rely on amplitude + cursor. |
| AI voiceover over silent B-roll | Protected by `voiceoverSpansMs` keep-check — not trimmed. |
| Mostly-silent recording | Cursor-active + narrated windows are kept; the remainder is genuinely dead and is reviewable/undoable. |
| Re-run after manual edits | Manual and promoted-auto trims preserved; only untouched `source:"auto"` trims are replaced. |
| Overlap with existing trims | Suggestions clamped/discarded so no trim overlap is ever produced (timeline forbids it). |

## Interaction with other timeline regions

- **Zoom / annotation / blur** are per-frame render effects, not time remaps — trims and these
  coexist; the export pipeline already compacts timestamps. No conflict.
- **Speed regions** compose with trims in the same segment pipeline
  (`computeSegments` → `splitBySpeed`, `streamingDecoder.ts:350-353`) — unchanged.
- **Voiceover** anchors inside a trim are already greyed via `isAnchorTrimmed`
  (`layout.ts:21`); the voiceover keep-check prevents auto-trim from creating that situation for
  narrated spans in the first place.

## Testing

Per `docs/tests/writing-tests.md` (co-located; jsdom unit tier is sufficient — the detector is
pure and takes a `Float32Array`, no real Web Audio needed):

- **`trimSuggestionUtils.test.ts`** (unit):
  - dead span detected from synthetic silent+idle peaks/telemetry;
  - loud audio → not silent → kept;
  - cursor movement above `IDLE_MOVE` → kept;
  - click sample in window → kept;
  - transcript speech span → kept even if amplitude is low;
  - voiceover span → kept even if source audio is silent;
  - `MIN_DEAD_MS` rejects short gaps; `EDGE_PADDING_MS` shrinks correctly; leading/trailing spans
    cut flush (no outer padding);
  - overlap with an existing manual trim is clamped/discarded;
  - empty peaks / empty telemetry / zero duration → `[]`.
- **`projectPersistence.test.ts`** (unit): `source` round-trips; legacy trims default to
  `"manual"`.
- **Light integration** (VideoEditor-level): editing an auto-trim promotes it to `"manual"` and it
  survives a subsequent `handleAutoTrim()` re-run.

## Files touched (anticipated)

- `src/components/video-editor/types.ts` — `TrimRegionSource`, `TrimRegion.source`.
- `src/components/video-editor/timeline/trimSuggestionUtils.ts` — **new** detector + constants.
- `src/components/video-editor/timeline/trimSuggestionUtils.test.ts` — **new** tests.
- `src/components/video-editor/VideoEditor.tsx` — lift `useAudioPeaks`; `buildAutoTrimRegions`,
  one-shot effect, `handleAutoTrim`, source on manual add + promote-on-edit.
- `src/components/video-editor/timeline/TimelineEditor.tsx` — accept `peaks` as a prop; add the
  auto-trim toolbar button.
- `src/components/video-editor/SettingsPanel.tsx` — "Auto-remove dead space on new recordings"
  toggle bound to `autoTrimEnabled`.
- `src/hooks/useEditorHistory.ts` — `autoTrimEnabled` in `EditorState` + `INITIAL_EDITOR_STATE`.
- `src/components/video-editor/editorDefaults.ts` — default for `autoTrimEnabled` (`true`).
- `src/components/video-editor/projectPersistence.ts` — persist `autoTrimEnabled`; normalize
  `source`.
- `src/i18n/locales/**` — button label, tooltip, toast strings across all locales.

## Open questions

None — all design decisions resolved. Constant values may be tuned against real recordings during
implementation without changing the design.
