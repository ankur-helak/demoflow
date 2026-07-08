import type { TranscriptionResult } from "../../../src/native/contracts";
import type { OpenAiKeyStore } from "./openAiKeyStore";

const TRANSCRIPTION_MODEL = "whisper-1";
const OPENAI_URL = "https://api.openai.com/v1/audio/transcriptions";

interface TranscriptionServiceOptions {
	keyStore: Pick<OpenAiKeyStore, "readKey">;
	fetchImpl?: typeof fetch;
}

/** Main-process OpenAI whisper-1 call. BYO key from the shared store; renderer never sees it. */
export class TranscriptionService {
	private readonly keyStore: Pick<OpenAiKeyStore, "readKey">;
	private readonly fetchImpl: typeof fetch;

	constructor(options: TranscriptionServiceOptions) {
		this.keyStore = options.keyStore;
		this.fetchImpl = options.fetchImpl ?? fetch;
	}

	async transcribeChunk(
		wav: ArrayBuffer,
		opts: { language?: string },
	): Promise<TranscriptionResult> {
		const key = await this.keyStore.readKey();
		if (!key) return { success: false, code: "no-key", message: "No OpenAI API key set." };

		const form = new FormData();
		form.append("file", new Blob([wav], { type: "audio/wav" }), "audio.wav");
		form.append("model", TRANSCRIPTION_MODEL);
		form.append("response_format", "verbose_json");
		form.append("timestamp_granularities[]", "word");
		form.append("timestamp_granularities[]", "segment");
		if (opts.language) form.append("language", opts.language);

		let response: Response;
		try {
			response = await this.fetchImpl(OPENAI_URL, {
				method: "POST",
				headers: { Authorization: `Bearer ${key}` },
				body: form,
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
			return {
				success: false,
				code: "api-error",
				message: `OpenAI request failed (${response.status}).`,
			};
		}

		try {
			const body = (await response.json()) as {
				language?: string;
				words?: { word: string; start: number; end: number }[];
				segments?: { text: string; start: number; end: number }[];
			};
			return {
				success: true,
				language: body.language,
				words: body.words ?? [],
				segments: (body.segments ?? []).map((s) => ({ text: s.text, start: s.start, end: s.end })),
			};
		} catch (error) {
			return {
				success: false,
				code: "invalid-response",
				message: error instanceof Error ? error.message : String(error),
			};
		}
	}
}
