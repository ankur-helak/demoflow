import { describe, expect, it } from "vitest";
import { DEFAULT_OPENAI_VOICE, OPENAI_VOICES } from "./voices";

describe("OPENAI_VOICES", () => {
	it("lists 13 unique, non-empty voices with lowercase ids", () => {
		const ids = OPENAI_VOICES.map((v) => v.id);
		expect(ids.length).toBe(13);
		expect(new Set(ids).size).toBe(ids.length);
		for (const v of OPENAI_VOICES) {
			expect(v.id).toMatch(/^[a-z]+$/);
			expect(v.label.length).toBeGreaterThan(0);
		}
	});

	it("includes the default voice", () => {
		expect(OPENAI_VOICES.some((v) => v.id === DEFAULT_OPENAI_VOICE)).toBe(true);
	});
});
