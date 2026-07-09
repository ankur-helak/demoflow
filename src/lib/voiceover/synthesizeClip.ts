import type { TtsProvider } from "@/lib/tts/provider";
import { nativeBridgeClient } from "@/native/client";
import { computeAudioKey } from "./audioKey";

export interface SynthesizedClip {
	/** Deterministic cache key (engine+model+voice+speed+text). */
	key: string;
	pcm: Float32Array;
	sampleRate: number;
	durationMs: number;
}

function durationMsOf(pcmLength: number, sampleRate: number): number {
	return Math.round((pcmLength / sampleRate) * 1000);
}

/**
 * Resolve one voiceover clip: return the cached PCM if present, else synthesize via `provider`
 * and store it. Shared by `useVoiceover.ensureClips` and `useLocalization` so both hit the same
 * clip cache with identical keys (a re-run at the same voice/speed/text is a no-op API call).
 */
export async function synthesizeVoiceoverClip(
	input: { text: string; voice: string; speed: number },
	provider: TtsProvider,
	opts?: { signal?: AbortSignal },
): Promise<SynthesizedClip> {
	const key = computeAudioKey(input);
	const hit = await nativeBridgeClient.voiceover.getClip(key);
	if (hit.success && hit.pcm && typeof hit.sampleRate === "number") {
		const pcm = new Float32Array(hit.pcm);
		return {
			key,
			pcm,
			sampleRate: hit.sampleRate,
			durationMs: durationMsOf(pcm.length, hit.sampleRate),
		};
	}
	const { pcm, sampleRate } = await provider.synthesize(input.text, {
		voice: input.voice,
		speed: input.speed,
		signal: opts?.signal,
	});
	const buffer = pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength) as ArrayBuffer;
	await nativeBridgeClient.voiceover.putClip(key, buffer, sampleRate);
	return { key, pcm, sampleRate, durationMs: durationMsOf(pcm.length, sampleRate) };
}
