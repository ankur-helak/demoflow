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
		// Window 2 starts at offset 10; overlap 5 → overlap region [10, 15). Word at 10.1 (dup) repeats window 1's tail.
		const out = stitchWindowSegments(
			[
				{
					offsetSec: 0,
					segments: [
						{ startSec: 8.0, endSec: 8.5, text: "keep" },
						{ startSec: 9.9, endSec: 10.3, text: "overlap" },
					],
				},
				{
					offsetSec: 10,
					segments: [
						{ startSec: 10.1, endSec: 10.5, text: "overlap" }, // duplicate of prev tail (within 0.3s, inside overlap region)
						{ startSec: 10.8, endSec: 11.3, text: "next" },
					],
				},
			],
			{ overlapSec: 5 },
		);
		expect(out.map((s) => s.text)).toEqual(["keep", "overlap", "next"]);
	});
});
