// src/lib/transcription/providers/whisperCloud.ts
import { planAudioWindows } from "@/lib/audio/audioWindows";
import { encodeWav16 } from "@/lib/audio/wavEncoding";
import { type CaptionSegment, extractMono16kFromVideoUrl } from "@/lib/captioning";
import { nativeBridgeClient } from "@/native/client";
import { stitchWindowSegments } from "../stitchWindows";
import {
	type TranscribeOptions,
	type TranscribeVideoResult,
	TranscriptionNoAudioError,
	type TranscriptionProvider,
} from "../types";

const MIN_SAMPLES = 800;
const SAMPLE_RATE = 16_000;
const WINDOW_SEC = 600; // ≈ 18 MB WAV — under the 25 MB cap
const OVERLAP_SEC = 5;

/** Cloud Whisper (OpenAI whisper-1) provider: decode → window → WAV → service → stitch. */
export const whisperCloudProvider: TranscriptionProvider = {
	id: "whisper-cloud",
	model: "whisper-1",

	async transcribe(videoUrl: string, opts: TranscribeOptions = {}): Promise<TranscribeVideoResult> {
		const { samples, truncated, durationSec } = await extractMono16kFromVideoUrl(videoUrl, {
			signal: opts.signal,
		});
		if (!Number.isFinite(durationSec) || durationSec <= 0 || samples.length < MIN_SAMPLES) {
			throw new TranscriptionNoAudioError();
		}

		const windows = planAudioWindows(samples.length, SAMPLE_RATE, {
			windowSec: WINDOW_SEC,
			overlapSec: OVERLAP_SEC,
		});
		const perWindow: { segments: CaptionSegment[]; offsetSec: number }[] = [];
		let language: string | undefined;

		for (const w of windows) {
			if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
			const wav = encodeWav16(samples.subarray(w.startSample, w.endSample), SAMPLE_RATE);
			const res = await nativeBridgeClient.transcription.transcribeChunk(
				(wav.buffer as ArrayBuffer).slice(wav.byteOffset, wav.byteOffset + wav.byteLength),
				{},
			);
			if (!res.success) throw new Error(`[whisperCloud] ${res.code}: ${res.message}`);
			language ??= res.language;
			perWindow.push({
				offsetSec: w.offsetSec,
				segments: res.words.map((word) => ({
					startSec: word.start + w.offsetSec,
					endSec: word.end + w.offsetSec,
					text: word.word,
				})),
			});
		}

		const segments = stitchWindowSegments(perWindow, { overlapSec: OVERLAP_SEC });
		return {
			segments,
			granularity: "word",
			audioDurationSec: durationSec,
			truncated,
			sourceLanguage: language,
		};
	},
};
