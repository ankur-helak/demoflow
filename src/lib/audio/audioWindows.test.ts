// src/lib/audio/audioWindows.test.ts
import { describe, expect, it } from "vitest";
import { planAudioWindows } from "./audioWindows";

describe("planAudioWindows", () => {
	it("returns a single window when audio is shorter than one window", () => {
		const w = planAudioWindows(16_000 * 30, 16_000, { windowSec: 600, overlapSec: 5 });
		expect(w).toEqual([{ startSample: 0, endSample: 16_000 * 30, offsetSec: 0 }]);
	});

	it("advances by (window - overlap) and overlaps consecutive windows", () => {
		const sr = 1_000;
		const w = planAudioWindows(2_500, sr, { windowSec: 1, overlapSec: 0.2 });
		// step = 800 samples; last window [1600, 2500] covers the tail — no redundant trailing window
		expect(w.map((x) => x.startSample)).toEqual([0, 800, 1600]);
		expect(w[0]).toEqual({ startSample: 0, endSample: 1000, offsetSec: 0 });
		expect(w[1].offsetSec).toBeCloseTo(0.8, 5);
		expect(w[w.length - 1].endSample).toBe(2500);
	});
});
