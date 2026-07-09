import type { TranslationResult } from "../../../src/native/contracts";
import type { OpenAiKeyStore } from "./openAiKeyStore";

const TRANSLATION_MODEL = "gpt-4o-mini";
const OPENAI_URL = "https://api.openai.com/v1/chat/completions";

interface TranslationServiceOptions {
	keyStore: Pick<OpenAiKeyStore, "readKey">;
	fetchImpl?: typeof fetch;
}

/**
 * Main-process OpenAI translation. Translates voiceover script segments id-for-id into the
 * target language. BYO key from the shared store; the renderer never sees it.
 */
export class TranslationService {
	private readonly keyStore: Pick<OpenAiKeyStore, "readKey">;
	private readonly fetchImpl: typeof fetch;

	constructor(options: TranslationServiceOptions) {
		this.keyStore = options.keyStore;
		this.fetchImpl = options.fetchImpl ?? fetch;
	}

	async translate(
		segments: { id: string; text: string }[],
		opts: { targetLanguage: string },
	): Promise<TranslationResult> {
		const key = await this.keyStore.readKey();
		if (!key) return { success: false, code: "no-key", message: "No OpenAI API key set." };

		const system = [
			`You are a professional translator localizing the voiceover of a software product-walkthrough video into ${opts.targetLanguage}.`,
			`Write natural, modern, conversational ${opts.targetLanguage} the way a native professional actually speaks today — never archaic, literary, or overly formal/"pure" wording (for example, prefer everyday spoken Hindi over heavily Sanskritized Hindi). Where native speakers habitually mix in an English word, keep it.`,
			"The on-screen UI in the video is in English, so the viewer must be able to map your words to what they see. Keep these EXACTLY as written in the source — in English, Latin script, untranslated: the product/brand name, feature and screen names, UI labels (menus, buttons, tabs, fields, dialogs, settings), and technical terms, acronyms, and industry jargon. When unsure whether a term is such a keyword, keep it in English rather than translating it.",
			"Translate only the ordinary connecting language around those kept terms. Do not transliterate kept terms into the target script, and do not add commentary, notes, or explanations.",
			"Preserve meaning and keep each translation close in spoken length to the original so timing still fits.",
			'Return ONLY JSON: {"results":[{"id":string,"text":string}]} with exactly one entry per input id, ids unchanged. Do not merge, split, add, or drop segments.',
		].join(" ");
		const user = JSON.stringify({ segments });

		let response: Response;
		try {
			response = await this.fetchImpl(OPENAI_URL, {
				method: "POST",
				headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
				body: JSON.stringify({
					model: TRANSLATION_MODEL,
					response_format: { type: "json_object" },
					messages: [
						{ role: "system", content: system },
						{ role: "user", content: user },
					],
				}),
				signal: AbortSignal.timeout(60_000),
			});
		} catch (error) {
			return {
				success: false,
				code: "api-error",
				message: error instanceof Error ? error.message : String(error),
			};
		}

		if (!response.ok) {
			let detail = "";
			try {
				detail = await response.text();
			} catch {
				// body already consumed / unavailable
			}
			return {
				success: false,
				code: "api-error",
				message: `OpenAI request failed (${response.status}). ${detail}`.trim(),
			};
		}

		try {
			const body = (await response.json()) as { choices?: { message?: { content?: string } }[] };
			const content = body.choices?.[0]?.message?.content;
			if (!content)
				return { success: false, code: "invalid-response", message: "Empty completion." };
			const parsed = JSON.parse(content) as { results?: { id: string; text: string }[] };
			if (!Array.isArray(parsed.results)) {
				return {
					success: false,
					code: "invalid-response",
					message: "No results array in completion.",
				};
			}
			// Verify every input segment id is present in the returned results.
			const returnedIds = new Set(parsed.results.map((r) => r.id));
			for (const seg of segments) {
				if (!returnedIds.has(seg.id)) {
					return {
						success: false,
						code: "invalid-response",
						message: `Translation did not return all segments (got ${parsed.results.length} of ${segments.length}).`,
					};
				}
			}
			return { success: true, results: parsed.results };
		} catch (error) {
			return {
				success: false,
				code: "invalid-response",
				message: error instanceof Error ? error.message : String(error),
			};
		}
	}
}
