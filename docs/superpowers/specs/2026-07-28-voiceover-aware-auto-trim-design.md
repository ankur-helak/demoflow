# Voiceover-Aware Auto-Trim — Design

**Date:** 2026-07-28
**Status:** Approved design → implementation planning
**Area:** `src/components/video-editor/` + `src/lib/voiceover/` (renderer)
**Builds on:** `docs/superpowers/specs/2026-07-15-auto-trim-dead-space-design.md` (the original auto-trim feature, shipped in v2.1.0)

## Summary

Auto-trim currently decides "silence vs speech" from the **raw recording's audio waveform**. But this product's output audio is a pipeline: **raw → (AI voiceover, replace-only) → (dub for output language)**. When AI voiceover is enabled with synthesized clips, the exporter **mutes the original audio entirely** and builds the output audio purely from voiceover clips laid on silence (`synthesizeVoiceoverTrack` → `buildVoiceoverBedMono`). So the raw waveform — the signal auto-trim relies on — is the wrong track.

This causes two systematic errors when voiceover is on:
- **Under-trim:** stretches where the user talked on camera but no voiceover covers them are now muted (dead) in the output, yet the raw waveform reads them as "speech" and keeps them.
- **Mis-protection:** we protect the source span `[sourceStartMs, sourceEndMs]`, but `sourceEndMs` is unused for placement and the synthesized clip has a different duration — so protection doesn't match where narration actually plays.

This change makes auto-trim reason about the **effective output audio**: when voiceover is effectively active, "narrated" = the voiceover clips' source coverage, the raw waveform and original transcript are ignored, and the un-narrated + cursor-idle gaps are trimmed. It also re-optimizes (via a prompt) when the audio reality changes, since voiceover is enabled *after* the on-load auto-run.

## Goals

- Auto-trim optimizes against the audio the viewer will actually hear (raw when no voiceover; voiceover/dub clips when active).
- Fix both error directions: trim now-muted original-speech gaps; keep now-narrated formerly-silent B-roll.
- Never silently delete narration (respect the anchor invariant).
- Re-offer optimization when voiceover/dub materially changes the audio.
- Dubbing/output-language handled for free (same voiceover system).

## Non-goals

- Visual/frame-difference activity detection (the "loading screen with visible progress" case) — orthogonal signal, tracked as a separate future gap.
- Mixing original audio under voiceover — the product is replace-only; no mix path exists.
- Output-time fixpoint detection (reasoning in source time avoids the trims↔placement circularity).
- Per-threshold sensitivity UI — unchanged from the original (fixed smart defaults).

## Decisions (resolved during brainstorming)

| Decision | Choice |
| --- | --- |
| Detection architecture | **Effective-narration-track**: detector gains an audio mode; caller supplies the right silence signal. |
| Recompute trigger | **Prompt to re-optimize** on material voiceover/dub change (not auto, not button-only). |
| Prompt timing | **On synth/localize settle** (debounced; when the effective audio is actually ready). |
| Keep model (narration mode) | **Trim gaps by clip duration**: protect `[sourceStartMs, sourceStartMs + clipDurationMs]` per segment; trim un-narrated + idle gaps; cursor-idle still gates. |
| Dub / output-language | Handled by the same `narration` mode (same segments/clips). |

## Background — how voiceover changes the audio (verified facts)

- **Replace-only.** `VoiceoverConfig` (`src/lib/voiceover/types.ts:24-33`) has no mix/mute/bed field. Export takes mutually exclusive paths (`videoExporter.ts:483-513`): `hasVoiceoverReplacement = voiceover.enabled && placedClips.length > 0` (`:85-87`) → `synthesizeVoiceoverTrack` (original ignored); else original-audio path. **When replace is active, the original waveform is never read.**
- **Output audio = clips on silence.** `synthesizeVoiceoverTrack` (`audioEncoder.ts:850-933`) → `buildVoiceoverBedMono` (`bed.ts:9-26`) writes each `PlacedClip` into a silent buffer at `clip.startMs`. "Bed" = silent baseline, **not** background music.
- **Placement.** `layoutVoiceover` (`layout.ts:58-85`): `clip.startMs = mapSourceToOutputMs(sourceStartMs, trims, speedRegions)`; duration = synthesized `durationMs` (≠ `sourceEndMs - sourceStartMs`); overlaps nudged right by `gapMs` (40ms default). **Segments whose `sourceStartMs` falls inside a trim are dropped** (`layout.ts:70` via `isAnchorTrimmed`).
- **Anchors are read-only** (`VoiceoverSegmentRow.tsx:69-71`); users edit text, not timing.
- **Dub = same system** (`useLocalization.ts:64-199`): translate text → TTS in target language → same `layoutVoiceover` / `synthesizeVoiceoverTrack`. Not a separate track.
- **Current (wrong) auto-trim** (`VideoEditor.tsx` `buildAutoTrimRegions`): always uses raw `audioPeaks`; passes `voiceoverSpansMs = segments.map(s => [sourceStartMs, sourceEndMs])` only as "keep" regions.

## Audio mode resolution (in `VideoEditor`)

```
anyReady        = voiceover.enabled && segments.some(s => statuses[s.id]?.state === "ready")
mode            = anyReady ? "narration" : "raw"
```
- `mode === "raw"`: VO off, or VO enabled but nothing synthesized yet (export still plays original there). Detector behaves as today.
- `mode === "narration"`: VO effectively replacing audio. Detector ignores raw waveform + original transcript.

Rationale: mirror the exporter's `hasVoiceoverReplacement` so detection matches what actually gets exported.

## Narrated source spans (source-time; breaks circularity)

Computed by a **pure helper** (testable without React):

```ts
/** Source-time spans the voiceover narration plays over (union). Ready → clip duration; not-yet-ready → conservative original span. */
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
```

- Ready segment → `[sourceStartMs, sourceStartMs + durationMs]` — the source video that plays under the narration at 1× (the keep-model decision).
- Not-yet-synthesized segment → conservative `[sourceStartMs, sourceEndMs]` so we never pre-trim a segment about to be voiced; refined once it synthesizes (which re-fires the prompt).
- No use of `layoutVoiceover` output → no dependency on trims → no circularity.

## Detector changes (`trimSuggestionUtils.ts`)

Add an audio mode to `AutoTrimInput`; keep the existing grid-walk/coalesce/padding/overlap machinery.

```ts
export type AutoTrimAudioMode = "raw" | "narration";

export interface AutoTrimInput {
	mode: AutoTrimAudioMode;
	videoDurationMs: number;
	cursorTelemetry: CursorTelemetryPoint[];
	clickTimestampsMs?: number[];
	existingTrims: TimeSpanMs[];
	// raw mode:
	peaks?: Float32Array | null;
	speechSpansMs?: TimeSpanMs[];
	// narration mode:
	narratedSpansMs?: TimeSpanMs[];
	// protected in BOTH modes whenever voiceover has segments (a future synth could place a clip here):
	segmentAnchorsMs?: number[];
}
```

Per-window `dead = isSilent && isIdle && !isNarrated`, unchanged, with mode-driven inputs:

| Signal | `raw` | `narration` |
| --- | --- | --- |
| `isSilent` | `peakAbsMaxInRange < threshold` (today) | **`true`** (output is silent baseline; the amplitude gate is meaningless — narration coverage decides) |
| `isNarrated` | `speechSpansMs` (transcript) overlaps | `narratedSpansMs` overlaps |
| `isIdle` | cursor displacement + clicks (today) | same |

So in narration mode `dead = isIdle && !narrated` — raw peaks and the original transcript are simply not passed. Implementation: gate `isSilent` on `mode === "narration" ? true : peakAbsMaxInRange(...) < threshold`. When `mode === "narration"` and `narratedSpansMs`/`videoDurationMs` are empty/zero, return `[]` (nothing to reason about); `peaks === null` still returns `[]` in raw mode.

**Anchor invariant (hard):** after building candidate trims, drop or clamp any trim whose span contains a `segmentAnchorsMs` value, in **both** modes whenever anchors are supplied. Trimming across an anchor makes `layoutVoiceover` drop that segment (deletes narration). The narrated-span protection already starts at each anchor; this is an explicit backstop (covers the raw-mode-with-enabled-VO transient and any padding-zero edge). Add `spanContainsAnchor` helper + unit test.

## Wiring (`VideoEditor.tsx`)

- `buildAutoTrimRegions` resolves `mode`, and assembles inputs:
  - `narration`: `narratedSpansMs = deriveNarratedSourceSpans(voiceover.segments, voiceoverStatuses)`; `segmentAnchorsMs = segments.map(s => s.sourceStartMs)`; no `peaks`/`speechSpansMs`.
  - `raw`: `peaks = audioPeaks`, `speechSpansMs` from transcript (today); if `voiceover.enabled && segments.length > 0`, still pass `segmentAnchorsMs` (protect anchors of segments about to be voiced).
- `handleAutoTrim` (button) and the one-shot both call `buildAutoTrimRegions`, so both become mode-aware automatically. The button's "no audio" guard becomes: in narration mode, guard on "no narrated spans" instead of `!audioPeaks`.

## Re-optimize prompt (on synth/localize settle)

- **Audio signature** — a pure helper: `computeAudioSignature({ mode, outputLanguage, segments, statuses })` → a stable string of `mode | outputLanguage | segmentId:readyDurationOr0 | …`. Captures every input that changes the effective audio.
- `VideoEditor` records `lastAppliedSignatureRef` whenever auto-trim applies (one-shot, button, or accepted prompt).
- A **debounced effect** (~600ms, to batch multi-segment synth) compares the current signature to `lastAppliedSignatureRef`. When they differ, `autoTrimEnabled` is on, and the change is material (mode flip, or narrated coverage/outputLanguage changed), fire a **sonner toast with a "Re-optimize" action**:
  - Accept → `handleAutoTrim()` (replaces `source:"auto"` trims, preserves manual/edited, honors anchor invariant), then update `lastAppliedSignatureRef`.
  - Dismiss → record the dismissed signature so the same state doesn't nag; re-arm on the next material change.
- The on-load one-shot still runs `raw` for VO-free recordings; entering/leaving narration mode is handled by this prompt (VO enabled→clips ready, re-synth, localize/dub, VO disabled→raw).

## Edge cases

| Case | Behavior |
| --- | --- |
| VO enabled, zero ready clips | `raw` mode (export still plays original); anchors still protected. |
| Partial synth (some ready) | `narration` mode; unsynthesized segments protected via conservative span; re-prompt when they finish. |
| VO disabled after VO-trims | signature change → prompt to re-optimize back to `raw`. |
| No segments / empty script | `raw` mode. |
| Dub / output-language switch | same segments, new durations/language → signature change → prompt; detection identical (`narration`). |
| Narration longer than source-to-next-anchor | narrated spans union/overlap; anchor invariant still protects the next anchor. |
| All-narrated, nothing idle | no suggestions. |

## Interaction with existing behavior

- **Persistence:** none. `mode`, narrated spans, and signature are all *derived* at runtime — nothing new is stored. `TrimRegion.source` and `autoTrimEnabled` are unchanged.
- **Undo/redo:** an accepted re-optimize is one `pushState` (one undo), same as the button.
- **Export/preview:** unchanged — trims still flow through the existing pipeline; we're only changing which spans get suggested.
- **Original raw-mode behavior:** byte-for-byte unchanged when voiceover is off.

## Testing

Per `docs/tests/writing-tests.md` (co-located; pure jsdom unit tier):

- **`trimSuggestionUtils.test.ts`** (extend): narration-mode cases —
  - gap between two narrations (idle) → trimmed;
  - narrated span → kept;
  - silent B-roll under a narration (ready segment covering it) → kept;
  - source region with no narration but cursor-active → kept;
  - a trim is never emitted across a `segmentAnchorsMs` value (both modes);
  - unsynthesized segment (conservative span) protected;
  - narration mode with empty `narratedSpansMs` / zero duration → `[]`.
- **`deriveNarratedSourceSpans`** unit test: ready → clip duration; not-ready → original span.
- **`computeAudioSignature`** unit test: changes iff mode / a ready duration / outputLanguage / segment set changes; stable otherwise.
- Raw-mode existing tests must stay green (no regression).

## Files touched (anticipated)

- `src/components/video-editor/timeline/trimSuggestionUtils.ts` — `AutoTrimAudioMode`, mode in `AutoTrimInput`, `isSilent` mode gate, `spanContainsAnchor` + anchor invariant, `deriveNarratedSourceSpans`, `computeAudioSignature` (or a small sibling module for the latter two).
- `src/components/video-editor/timeline/trimSuggestionUtils.test.ts` — narration-mode + helper tests.
- `src/components/video-editor/VideoEditor.tsx` — mode resolution in `buildAutoTrimRegions`; narration inputs; anchor plumbing; `lastAppliedSignatureRef`; debounced re-optimize prompt effect + toast action; button "no narrated spans" guard.
- `src/i18n/locales/**` — re-optimize prompt strings (title, "Re-optimize" action, result) across all 13 locales.

## Open questions

None — all decisions resolved. Constant tuning (debounce ms, keep-model) may be nudged against real recordings during implementation without changing the design.
