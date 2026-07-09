import { useCallback, useRef, useState } from "react";
import type { AnnotationRegion, SpeedRegion, TrimRegion } from "@/components/video-editor/types";
import { alignDubCaptions } from "@/lib/localization/dubCaptions";
import { getLocalizationLanguage, isSourceLanguage } from "@/lib/localization/languages";
import type { Transcript } from "@/lib/transcription";
import { getOpenAiTtsProvider } from "@/lib/tts/openAiTtsProvider";
import type { TtsProvider } from "@/lib/tts/provider";
import { layoutVoiceover } from "@/lib/voiceover/layout";
import { segmentTranscript } from "@/lib/voiceover/segmentation";
import { synthesizeVoiceoverClip } from "@/lib/voiceover/synthesizeClip";
import type { VoiceoverConfig, VoiceoverSegment } from "@/lib/voiceover/types";
import { nativeBridgeClient } from "@/native/client";

export type LocalizationStatus =
	| { state: "idle" }
	| { state: "translating" }
	| { state: "synthesizing"; done: number; total: number }
	| { state: "aligning" }
	| { state: "done" }
	| { state: "error"; code?: "no-key"; message: string };

export interface UseLocalizationParams {
	/** Selected output language code ("source" disables). */
	outputLanguage: string;
	transcript: Transcript | null;
	voiceover: VoiceoverConfig;
	captionLayout: { minWords: number; maxWords: number };
	/**
	 * Editor timeline edits, so dub captions can be anchored to the SAME output-time placement
	 * (`layoutVoiceover`) the preview/export audio uses — not raw source starts.
	 */
	trims: TrimRegion[];
	speedRegions: SpeedRegion[];
	/** Write the translated script into voiceover state (enables voiceover). */
	applyScript: (segments: VoiceoverSegment[]) => void;
	/** Replace auto-caption regions with the dub-aligned ones + advance the id/z counters. */
	applyDubCaptions: (result: {
		regions: AnnotationRegion[];
		nextNumericId: number;
		nextZIndex: number;
	}) => void;
	/** Current annotation id/z counters, so dub-caption ids don't collide. */
	getAnnotationStart: () => { numericId: number; zIndex: number };
	/** Called when a step returns no-key so the caller can open the key dialog. */
	onNoKey: () => void;
	provider?: TtsProvider;
}

export interface UseLocalizationResult {
	status: LocalizationStatus;
	localize: () => Promise<void>;
	cancel: () => void;
}

function looksLikeNoKey(message: string): boolean {
	return /\bno-key\b/i.test(message) || /no openai api key/i.test(message);
}

/**
 * Orchestrates one-language localization: seed script → translate → dub (cloud TTS) → align
 * captions from the dub (whisper-1). The API key lives in the main process; a missing key
 * surfaces via `onNoKey` (never a raw error). Cancellable via `cancel()`.
 */
export function useLocalization(params: UseLocalizationParams): UseLocalizationResult {
	const [status, setStatus] = useState<LocalizationStatus>({ state: "idle" });
	const abortRef = useRef<AbortController | null>(null);
	const paramsRef = useRef(params);
	paramsRef.current = params;

	const cancel = useCallback(() => {
		abortRef.current?.abort();
	}, []);

	const localize = useCallback(async () => {
		const p = paramsRef.current;
		const lang = getLocalizationLanguage(p.outputLanguage);
		if (!lang || isSourceLanguage(p.outputLanguage)) return;

		const controller = new AbortController();
		abortRef.current = controller;
		const provider = p.provider ?? getOpenAiTtsProvider();

		try {
			// Build the source script (seed from transcript when the script is empty).
			let segments: VoiceoverSegment[] =
				p.voiceover.segments.length > 0
					? p.voiceover.segments.map((s) => ({ ...s }))
					: segmentTranscript(p.transcript?.segments ?? []).map((d, i) => ({
							id: `vo-${i + 1}`,
							...d,
						}));
			if (segments.length === 0) {
				setStatus({ state: "error", message: "no-script" });
				return;
			}

			// 1) Translate
			setStatus({ state: "translating" });
			const res = await nativeBridgeClient.translation.translate(
				segments.map((s) => ({ id: s.id, text: s.text })),
				{ targetLanguage: lang.englishName },
			);
			if (controller.signal.aborted) {
				setStatus({ state: "idle" });
				return;
			}
			if (!res.success) {
				if (res.code === "no-key") p.onNoKey();
				setStatus({
					state: "error",
					code: res.code === "no-key" ? "no-key" : undefined,
					message: res.message,
				});
				return;
			}
			const byId = new Map(res.results.map((r) => [r.id, r.text]));
			segments = segments.map((s) => ({ ...s, text: byId.get(s.id) ?? s.text }));
			p.applyScript(segments);

			// 2) Dub each translated segment (cache-aware).
			const synthById: Record<
				string,
				{ audioKey: string; durationMs: number; pcm: Float32Array; sampleRate: number }
			> = {};
			for (let i = 0; i < segments.length; i++) {
				if (controller.signal.aborted) {
					setStatus({ state: "idle" });
					return;
				}
				setStatus({ state: "synthesizing", done: i, total: segments.length });
				const seg = segments[i];
				const clip = await synthesizeVoiceoverClip(
					{ text: seg.text, voice: p.voiceover.voice, speed: p.voiceover.speed },
					provider,
					{ signal: controller.signal },
				);
				synthById[seg.id] = {
					audioKey: clip.key,
					durationMs: clip.durationMs,
					pcm: clip.pcm,
					sampleRate: clip.sampleRate,
				};
			}

			// 3) Align captions from the dub — anchored to the SAME output-time placement the
			// preview/export audio uses. `layoutVoiceover` maps each clip through trims/speed and
			// sequences them end-to-end (no overlap), so captions land exactly where the dubbed
			// voice plays. Anchoring to raw sourceStartMs would drift and overlap whenever a
			// translated clip runs longer than its original slot.
			setStatus({ state: "aligning" });
			const placed = layoutVoiceover({
				segments,
				clipsById: Object.fromEntries(
					Object.entries(synthById).map(([id, c]) => [
						id,
						{ audioKey: c.audioKey, durationMs: c.durationMs },
					]),
				),
				trims: p.trims,
				speedRegions: p.speedRegions,
			});
			const clips = placed.map((pc) => ({
				id: pc.segmentId,
				anchorMs: pc.startMs,
				pcm: synthById[pc.segmentId].pcm,
				sampleRate: synthById[pc.segmentId].sampleRate,
			}));

			const start = p.getAnnotationStart();
			const aligned = await alignDubCaptions(clips, {
				whisperCode: lang.whisperCode,
				minWords: p.captionLayout.minWords,
				maxWords: p.captionLayout.maxWords,
				startNumericId: start.numericId,
				startZIndex: start.zIndex,
				signal: controller.signal,
			});
			if (controller.signal.aborted) {
				setStatus({ state: "idle" });
				return;
			}
			p.applyDubCaptions(aligned);
			setStatus({ state: "done" });
		} catch (error) {
			if (controller.signal.aborted) {
				setStatus({ state: "idle" });
				return;
			}
			const message = error instanceof Error ? error.message : String(error);
			const noKey = looksLikeNoKey(message);
			if (noKey) p.onNoKey();
			setStatus({ state: "error", code: noKey ? "no-key" : undefined, message });
		} finally {
			abortRef.current = null;
		}
	}, []);

	return { status, localize, cancel };
}
