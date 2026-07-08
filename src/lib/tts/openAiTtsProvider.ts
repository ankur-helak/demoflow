import { nativeBridgeClient } from "@/native/client";
import { int16PcmToFloat32 } from "./pcm";
import type { TtsProvider, TtsSynthesisResult, TtsSynthesizeOptions, TtsVoice } from "./provider";
import { OPENAI_VOICES } from "./voices";

/**
 * Cloud TTS provider backed by OpenAI `gpt-4o-mini-tts` via the native bridge. The
 * API key lives in the main process only; this provider sends text and receives raw
 * 16-bit PCM, normalized here to mono Float32. Stateless — no worker/model lifecycle.
 */
export class OpenAiTtsProvider implements TtsProvider {
	readonly id = "openai-cloud";

	async listVoices(): Promise<TtsVoice[]> {
		return OPENAI_VOICES;
	}

	async synthesize(text: string, opts: TtsSynthesizeOptions): Promise<TtsSynthesisResult> {
		if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
		opts.onStatus?.("synthesize");
		const res = await nativeBridgeClient.tts.synthesize(text, {
			voice: opts.voice,
			speed: opts.speed,
		});
		if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
		// `no-key`/`api-error`/`invalid-response` surface as a thrown Error; useVoiceover
		// catches it and marks the segment errored. (Plan 3's useLocalization maps `no-key`
		// to the OpenAiKeyDialog.)
		if (!res.success) throw new Error(res.message);
		return { pcm: int16PcmToFloat32(res.audio), sampleRate: res.sampleRate };
	}

	dispose(): void {
		// Stateless: nothing to release.
	}
}

let singleton: OpenAiTtsProvider | null = null;

/** Lazily-created shared cloud TTS provider. */
export function getOpenAiTtsProvider(): TtsProvider {
	if (!singleton) singleton = new OpenAiTtsProvider();
	return singleton;
}
