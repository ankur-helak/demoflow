import type { AnnotationRegion } from "@/components/video-editor/types";
import { encodeWav16 } from "@/lib/audio/wavEncoding";
import type { CaptionSegment } from "@/lib/captioning";
import { captionSegmentsToAnnotationRegions } from "@/lib/captioning/annotationsFromCaptions";
import { nativeBridgeClient } from "@/native/client";

/** One dub segment to re-transcribe: its synthesized audio + the output-time anchor for its captions. */
export interface DubCaptionSegmentInput {
	id: string;
	/** Anchor (ms) the segment's captions are offset by — the voiceover segment's sourceStartMs. */
	anchorMs: number;
	pcm: Float32Array;
	sampleRate: number;
}

export interface AlignDubCaptionsOptions {
	/** ISO-639-1 code for whisper-1 `language` (e.g. "es"). */
	whisperCode: string;
	minWords: number;
	maxWords: number;
	/** Continues the editor's annotation id/z counters so ids don't collide. */
	startNumericId: number;
	startZIndex: number;
	signal?: AbortSignal;
}

/**
 * Re-transcribe each dub segment's synthesized audio with whisper-1 (target language) to get exact
 * word timing, offset the words to each segment's anchor, and build "auto-caption" AnnotationRegions
 * via the shared caption converter. Each clip is a short single WAV (well under 25 MB) → no windowing.
 */
export async function alignDubCaptions(
	segments: DubCaptionSegmentInput[],
	opts: AlignDubCaptionsOptions,
): Promise<{ regions: AnnotationRegion[]; nextNumericId: number; nextZIndex: number }> {
	const words: CaptionSegment[] = [];
	for (const seg of segments) {
		if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
		if (seg.pcm.length === 0) continue;
		const wav = encodeWav16(seg.pcm, seg.sampleRate);
		const wavBuffer = wav.buffer.slice(
			wav.byteOffset,
			wav.byteOffset + wav.byteLength,
		) as ArrayBuffer;
		const res = await nativeBridgeClient.transcription.transcribeChunk(wavBuffer, {
			language: opts.whisperCode,
		});
		if (!res.success) throw new Error(`[alignDubCaptions] ${res.code}: ${res.message}`);
		const offsetSec = seg.anchorMs / 1000;
		for (const w of res.words) {
			words.push({ startSec: w.start + offsetSec, endSec: w.end + offsetSec, text: w.word });
		}
	}
	return captionSegmentsToAnnotationRegions(words, opts.startNumericId, opts.startZIndex, {
		minWordsPerCaption: opts.minWords,
		maxWordsPerCaption: opts.maxWords,
		timestampGranularity: "word",
	});
}
