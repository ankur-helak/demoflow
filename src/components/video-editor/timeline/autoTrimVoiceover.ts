import type { SegmentSynthStatus, VoiceoverSegment } from "@/lib/voiceover/types";
import type { AutoTrimAudioMode, TimeSpanMs } from "./trimSuggestionUtils";

/** Debounce before offering re-optimization, so multi-segment synthesis settles first (ms). */
export const AUTO_TRIM_REOPTIMIZE_DEBOUNCE_MS = 600;

/**
 * "narration" when voiceover effectively replaces the audio (enabled + ≥1 synthesized clip),
 * mirroring the exporter's hasVoiceoverReplacement; otherwise "raw".
 * Divergence note: this returns "narration" on any ready segment, while the exporter mutes original
 * audio only when layoutVoiceover actually PLACES a clip (placedClips>0). If every ready segment's
 * anchor sits inside a MANUAL trim, layoutVoiceover drops all clips → export falls back to raw audio
 * while detection stays "narration". Self-inflicted + rare (auto-trims never cross anchors); accepted.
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
