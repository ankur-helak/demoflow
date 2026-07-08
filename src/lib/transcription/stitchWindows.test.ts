// src/lib/transcription/stitchWindows.test.ts
import { describe, expect, it } from "vitest";
import { stitchWindowSegments } from "./stitchWindows";

describe("stitchWindowSegments", () => {
	it("concatenates a single window unchanged", () => {
		const out = stitchWindowSegments(
			[{ offsetSec: 0, segments: [{ startSec: 0, endSec: 1, text: "hi" }] }],
			{ overlapSec: 5 },
		);
		expect(out).toEqual([{ startSec: 0, endSec: 1, text: "hi" }]);
	});

	it("drops the second window's words that fall inside the overlap boundary", () => {
		// Window 2 starts at offset 10; overlap 5 → boundary at 10. Words at 9.6 (dup) repeat window 1's tail.
		const out = stitchWindowSegments(
			[
				{
					offsetSec: 0,
					segments: [
						{ startSec: 8.0, endSec: 8.5, text: "keep" },
						{ startSec: 9.6, endSec: 10.0, text: "overlap" },
					],
				},
				{
					offsetSec: 10,
					segments: [
						{ startSec: 9.6, endSec: 10.0, text: "overlap" }, // duplicate of prev tail
						{ startSec: 10.4, endSec: 10.9, text: "next" },
					],
				},
			],
			{ overlapSec: 5 },
		);
		expect(out.map((s) => s.text)).toEqual(["keep", "overlap", "next"]);
	});
});
