import { describe, expect, it } from "vitest";
import {
	getLocalizationLanguage,
	isSourceLanguage,
	LOCALIZATION_LANGUAGES,
	SOURCE_LANGUAGE_CODE,
} from "./languages";

describe("localization languages", () => {
	it("lists the 15 supported content languages with unique codes", () => {
		expect(LOCALIZATION_LANGUAGES).toHaveLength(15);
		const codes = LOCALIZATION_LANGUAGES.map((l) => l.code);
		expect(new Set(codes).size).toBe(15);
		expect(codes).toEqual([
			"en",
			"es",
			"zh",
			"hi",
			"pt-BR",
			"fr",
			"de",
			"ja",
			"ar",
			"ru",
			"it",
			"ko",
			"id",
			"tr",
			"vi",
		]);
	});

	it("gives every language a non-empty english/native name and a whisper code", () => {
		for (const l of LOCALIZATION_LANGUAGES) {
			expect(l.englishName.length).toBeGreaterThan(0);
			expect(l.nativeName.length).toBeGreaterThan(0);
			expect(l.whisperCode).toMatch(/^[a-z]{2}$/);
		}
	});

	it("marks only Arabic as right-to-left", () => {
		expect(LOCALIZATION_LANGUAGES.filter((l) => l.rtl).map((l) => l.code)).toEqual(["ar"]);
	});

	it("looks up by code and recognizes the source sentinel", () => {
		expect(getLocalizationLanguage("pt-BR")?.whisperCode).toBe("pt");
		expect(getLocalizationLanguage("nope")).toBeUndefined();
		expect(isSourceLanguage(SOURCE_LANGUAGE_CODE)).toBe(true);
		expect(isSourceLanguage("en")).toBe(false);
	});
});
