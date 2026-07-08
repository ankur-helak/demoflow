/** A supported output (content) language. Independent of the app's UI locales. */
export interface LocalizationLanguage {
	/** Stored value + doc `<html lang>` (BCP-47-ish, e.g. "pt-BR", "zh"). */
	code: string;
	/** English display + LLM prompt target (e.g. "Portuguese (Brazil)"). */
	englishName: string;
	/** Selector display in the language's own script (e.g. "Português (Brasil)"). */
	nativeName: string;
	/** ISO-639-1 code for the whisper-1 `language` param (e.g. "pt", "zh"). */
	whisperCode: string;
	/** Right-to-left script (Arabic). Drives the doc `dir` attribute. */
	rtl: boolean;
}

/** Sentinel `outputLanguage` value: "Original (source language)" — localization disabled. */
export const SOURCE_LANGUAGE_CODE = "source";

/**
 * The initial 15 supported content languages (spec §"Initial supported languages"). Chosen by
 * global reach + SaaS relevance; all supported by whisper-1 / gpt-4o-mini-tts / gpt-4o-mini.
 * The engine supports ~57; this curated list can grow.
 */
export const LOCALIZATION_LANGUAGES: LocalizationLanguage[] = [
	{ code: "en", englishName: "English", nativeName: "English", whisperCode: "en", rtl: false },
	{ code: "es", englishName: "Spanish", nativeName: "Español", whisperCode: "es", rtl: false },
	{
		code: "zh",
		englishName: "Chinese (Simplified)",
		nativeName: "中文（简体）",
		whisperCode: "zh",
		rtl: false,
	},
	{ code: "hi", englishName: "Hindi", nativeName: "हिन्दी", whisperCode: "hi", rtl: false },
	{
		code: "pt-BR",
		englishName: "Portuguese (Brazil)",
		nativeName: "Português (Brasil)",
		whisperCode: "pt",
		rtl: false,
	},
	{ code: "fr", englishName: "French", nativeName: "Français", whisperCode: "fr", rtl: false },
	{ code: "de", englishName: "German", nativeName: "Deutsch", whisperCode: "de", rtl: false },
	{ code: "ja", englishName: "Japanese", nativeName: "日本語", whisperCode: "ja", rtl: false },
	{ code: "ar", englishName: "Arabic", nativeName: "العربية", whisperCode: "ar", rtl: true },
	{ code: "ru", englishName: "Russian", nativeName: "Русский", whisperCode: "ru", rtl: false },
	{ code: "it", englishName: "Italian", nativeName: "Italiano", whisperCode: "it", rtl: false },
	{ code: "ko", englishName: "Korean", nativeName: "한국어", whisperCode: "ko", rtl: false },
	{
		code: "id",
		englishName: "Indonesian",
		nativeName: "Bahasa Indonesia",
		whisperCode: "id",
		rtl: false,
	},
	{ code: "tr", englishName: "Turkish", nativeName: "Türkçe", whisperCode: "tr", rtl: false },
	{
		code: "vi",
		englishName: "Vietnamese",
		nativeName: "Tiếng Việt",
		whisperCode: "vi",
		rtl: false,
	},
];

/** Look up a supported language by its `code`. Returns undefined for unknown/source codes. */
export function getLocalizationLanguage(code: string): LocalizationLanguage | undefined {
	return LOCALIZATION_LANGUAGES.find((l) => l.code === code);
}

/** True when `code` is the "Original (source language)" sentinel. */
export function isSourceLanguage(code: string): boolean {
	return code === SOURCE_LANGUAGE_CODE;
}
