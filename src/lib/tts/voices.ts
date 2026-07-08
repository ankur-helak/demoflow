import type { TtsVoice } from "./provider";

/**
 * OpenAI's 13 built-in TTS voices (all supported by `gpt-4o-mini-tts`). Voices are
 * language-agnostic — the spoken language follows the input text — so `lang` is "multi".
 */
export const OPENAI_VOICES: TtsVoice[] = [
	{ id: "alloy", label: "Alloy", lang: "multi" },
	{ id: "ash", label: "Ash", lang: "multi" },
	{ id: "ballad", label: "Ballad", lang: "multi" },
	{ id: "coral", label: "Coral", lang: "multi" },
	{ id: "echo", label: "Echo", lang: "multi" },
	{ id: "fable", label: "Fable", lang: "multi" },
	{ id: "nova", label: "Nova", lang: "multi" },
	{ id: "onyx", label: "Onyx", lang: "multi" },
	{ id: "sage", label: "Sage", lang: "multi" },
	{ id: "shimmer", label: "Shimmer", lang: "multi" },
	{ id: "verse", label: "Verse", lang: "multi" },
	{ id: "marin", label: "Marin", lang: "multi" },
	{ id: "cedar", label: "Cedar", lang: "multi" },
];

export const DEFAULT_OPENAI_VOICE = "alloy";
