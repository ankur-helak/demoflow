import type { TtsAudioResult } from "../../../src/native/contracts";
import type { OpenAiKeyStore } from "./openAiKeyStore";

const TTS_MODEL = "gpt-4o-mini-tts";
const OPENAI_URL = "https://api.openai.com/v1/audio/speech";
/** gpt-4o-mini-tts `response_format: "pcm"` output: 24 kHz, 16-bit signed LE, mono, headerless. */
const OUTPUT_SAMPLE_RATE = 24000;

interface TtsServiceOptions {
	keyStore: Pick<OpenAiKeyStore, "readKey">;
	fetchImpl?: typeof fetch;
}

/** Endpoint accepts speed in [0.25, 4.0]; our slider is 0.7–1.2 but clamp defensively. */
function clampSpeed(speed: number): number {
	if (!Number.isFinite(speed)) return 1;
	return Math.min(4, Math.max(0.25, speed));
}

/** Main-process OpenAI `gpt-4o-mini-tts` call. BYO key from the shared store; renderer never sees it. */
export class TtsService {
	private readonly keyStore: Pick<OpenAiKeyStore, "readKey">;
	private readonly fetchImpl: typeof fetch;

	constructor(options: TtsServiceOptions) {
		this.keyStore = options.keyStore;
		this.fetchImpl = options.fetchImpl ?? fetch;
	}

	async synthesize(text: string, opts: { voice: string; speed: number }): Promise<TtsAudioResult> {
		const key = await this.keyStore.readKey();
		if (!key) return { success: false, code: "no-key", message: "No OpenAI API key set." };

		let response: Response;
		try {
			response = await this.fetchImpl(OPENAI_URL, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${key}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					model: TTS_MODEL,
					input: text,
					voice: opts.voice,
					response_format: "pcm",
					speed: clampSpeed(opts.speed),
				}),
				signal: AbortSignal.timeout(120_000),
			});
		} catch (error) {
			return {
				success: false,
				code: "api-error",
				message: error instanceof Error ? error.message : String(error),
			};
		}

		if (!response.ok) {
			const detail = (await response.text().catch(() => "")).trim().slice(0, 200);
			return {
				success: false,
				code: "api-error",
				message: detail
					? `OpenAI request failed (${response.status}): ${detail}`
					: `OpenAI request failed (${response.status}).`,
			};
		}

		try {
			const audio = await response.arrayBuffer();
			if (audio.byteLength === 0) {
				return {
					success: false,
					code: "invalid-response",
					message: "OpenAI returned empty audio.",
				};
			}
			return { success: true, audio, sampleRate: OUTPUT_SAMPLE_RATE };
		} catch (error) {
			return {
				success: false,
				code: "invalid-response",
				message: error instanceof Error ? error.message : String(error),
			};
		}
	}
}
