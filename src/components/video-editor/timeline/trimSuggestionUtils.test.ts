import { describe, expect, it } from "vitest";
import type { CursorTelemetryPoint } from "../types";
import {
	buildAutoTrimSuggestions,
	computeGlobalPeakMax,
	hasTimestampInWindow,
	maxCursorDisplacementInWindow,
	peakAbsMaxInRange,
	spanContainsAnchor,
	spanOverlapsAny,
} from "./trimSuggestionUtils";

/** Build a peaks array of `n` [min,max] blocks; amplitude at a block is ampAtMs(blockCenterMs). */
function makePeaks(
	videoDurationMs: number,
	n: number,
	ampAtMs: (ms: number) => number,
): Float32Array {
	const peaks = new Float32Array(n * 2);
	for (let i = 0; i < n; i += 1) {
		const ms = ((i + 0.5) / n) * videoDurationMs;
		const a = ampAtMs(ms);
		peaks[i * 2] = -a;
		peaks[i * 2 + 1] = a;
	}
	return peaks;
}

describe("computeGlobalPeakMax", () => {
	it("returns the largest absolute amplitude", () => {
		const peaks = new Float32Array([-0.2, 0.1, -0.05, 0.9]);
		expect(computeGlobalPeakMax(peaks)).toBeCloseTo(0.9);
	});
	it("returns 0 for empty peaks", () => {
		expect(computeGlobalPeakMax(new Float32Array(0))).toBe(0);
	});
});

describe("peakAbsMaxInRange", () => {
	it("returns the peak for windows in loud vs quiet regions", () => {
		// 10s, 100 blocks (1 block = 100ms). Loud only around 5000ms.
		const peaks = makePeaks(10_000, 100, (ms) => (ms >= 4900 && ms < 5100 ? 0.8 : 0.01));
		expect(peakAbsMaxInRange(peaks, 4900, 5100, 10_000)).toBeCloseTo(0.8, 1);
		expect(peakAbsMaxInRange(peaks, 1000, 1100, 10_000)).toBeLessThan(0.05);
	});
	it("handles windows at the timeline start and end", () => {
		const peaks = makePeaks(10_000, 100, () => 0.5);
		expect(peakAbsMaxInRange(peaks, 0, 100, 10_000)).toBeCloseTo(0.5);
		expect(peakAbsMaxInRange(peaks, 9900, 10_000, 10_000)).toBeCloseTo(0.5);
	});
});

describe("maxCursorDisplacementInWindow", () => {
	const telemetry: CursorTelemetryPoint[] = [
		{ timeMs: 0, cx: 0.1, cy: 0.1 },
		{ timeMs: 1000, cx: 0.1, cy: 0.1 },
		{ timeMs: 2000, cx: 0.8, cy: 0.8 },
	];
	it("is ~0 across an idle window", () => {
		expect(maxCursorDisplacementInWindow(telemetry, 0, 1000)).toBeLessThan(0.01);
	});
	it("is large across a moving window", () => {
		expect(maxCursorDisplacementInWindow(telemetry, 1000, 2000)).toBeGreaterThan(0.5);
	});
	it("returns 0 for empty telemetry", () => {
		expect(maxCursorDisplacementInWindow([], 0, 1000)).toBe(0);
	});
});

describe("hasTimestampInWindow", () => {
	it("detects a timestamp in [start,end)", () => {
		expect(hasTimestampInWindow([500, 1500], 1000, 2000)).toBe(true);
		expect(hasTimestampInWindow([500], 1000, 2000)).toBe(false);
	});
});

describe("spanOverlapsAny", () => {
	it("detects overlap with half-open intervals", () => {
		const spans = [{ startMs: 1000, endMs: 2000 }];
		expect(spanOverlapsAny(spans, 1500, 2500)).toBe(true);
		expect(spanOverlapsAny(spans, 2000, 3000)).toBe(false);
	});
});

describe("buildAutoTrimSuggestions", () => {
	const DURATION = 10_000;
	const N = 2000; // 200 blocks/sec, matching the real worker
	// Loud everywhere except a silent gap [3000, 6000).
	const peaksWithGap = makePeaks(DURATION, N, (ms) => (ms >= 3000 && ms < 6000 ? 0.0 : 0.8));

	it("suggests one padded trim over a silent, idle, un-narrated gap", () => {
		const result = buildAutoTrimSuggestions({
			peaks: peaksWithGap,
			videoDurationMs: DURATION,
			cursorTelemetry: [], // empty ⇒ idle everywhere (audio-only fallback)
			existingTrims: [],
		});
		expect(result).toHaveLength(1);
		expect(result[0].start).toBeGreaterThanOrEqual(3200);
		expect(result[0].start).toBeLessThanOrEqual(3300);
		expect(result[0].end).toBeGreaterThanOrEqual(5700);
		expect(result[0].end).toBeLessThanOrEqual(5800);
	});

	it("keeps the gap when the cursor is moving through it", () => {
		const moving = [
			{ timeMs: 3000, cx: 0.1, cy: 0.1 },
			{ timeMs: 4500, cx: 0.9, cy: 0.9 },
			{ timeMs: 6000, cx: 0.1, cy: 0.1 },
		];
		const result = buildAutoTrimSuggestions({
			peaks: peaksWithGap,
			videoDurationMs: DURATION,
			cursorTelemetry: moving,
			existingTrims: [],
		});
		expect(result).toHaveLength(0);
	});

	it("keeps the gap when speech covers the whole gap", () => {
		const result = buildAutoTrimSuggestions({
			peaks: peaksWithGap,
			videoDurationMs: DURATION,
			cursorTelemetry: [],
			speechSpansMs: [{ startMs: 3000, endMs: 6000 }],
			existingTrims: [],
		});
		expect(result).toHaveLength(0);
	});

	it("keeps the gap when covered by a voiceover span", () => {
		const result = buildAutoTrimSuggestions({
			peaks: peaksWithGap,
			videoDurationMs: DURATION,
			cursorTelemetry: [],
			voiceoverSpansMs: [{ startMs: 3000, endMs: 6000 }],
			existingTrims: [],
		});
		expect(result).toHaveLength(0);
	});

	it("never places a trim over a click moment", () => {
		const result = buildAutoTrimSuggestions({
			peaks: peaksWithGap,
			videoDurationMs: DURATION,
			cursorTelemetry: [
				{ timeMs: 3000, cx: 0.5, cy: 0.5 },
				{ timeMs: 6000, cx: 0.5, cy: 0.5 },
			],
			clickTimestampsMs: [4500],
			existingTrims: [],
		});
		expect(result.some((s) => 4500 >= s.start && 4500 < s.end)).toBe(false);
	});

	it("honors clicks even when telemetry is empty (audio-only fallback)", () => {
		const result = buildAutoTrimSuggestions({
			peaks: peaksWithGap,
			videoDurationMs: DURATION,
			cursorTelemetry: [],
			clickTimestampsMs: [4500],
			existingTrims: [],
		});
		// The clicked moment must never fall inside a suggested trim.
		expect(result.some((s) => 4500 >= s.start && 4500 < s.end)).toBe(false);
	});

	it("trims the un-narrated dead remainder around mid-gap speech", () => {
		const result = buildAutoTrimSuggestions({
			peaks: peaksWithGap,
			videoDurationMs: DURATION,
			cursorTelemetry: [],
			speechSpansMs: [{ startMs: 3500, endMs: 4500 }],
			existingTrims: [],
		});
		expect(result).toHaveLength(1);
		expect(result[0].start).toBeGreaterThanOrEqual(4700);
		expect(result[0].end).toBeGreaterThanOrEqual(5700);
	});

	it("ignores gaps shorter than the minimum", () => {
		const shortGap = makePeaks(DURATION, N, (ms) => (ms >= 3000 && ms < 4000 ? 0.0 : 0.8));
		const result = buildAutoTrimSuggestions({
			peaks: shortGap,
			videoDurationMs: DURATION,
			cursorTelemetry: [],
			existingTrims: [],
		});
		expect(result).toHaveLength(0);
	});

	it("cuts a leading silent span flush to 0 (no left padding)", () => {
		const leading = makePeaks(DURATION, N, (ms) => (ms < 3000 ? 0.0 : 0.8));
		const result = buildAutoTrimSuggestions({
			peaks: leading,
			videoDurationMs: DURATION,
			cursorTelemetry: [],
			existingTrims: [],
		});
		expect(result).toHaveLength(1);
		expect(result[0].start).toBe(0);
		expect(result[0].end).toBeGreaterThanOrEqual(2700);
		expect(result[0].end).toBeLessThanOrEqual(2800);
	});

	it("drops a suggestion that overlaps an existing trim", () => {
		const result = buildAutoTrimSuggestions({
			peaks: peaksWithGap,
			videoDurationMs: DURATION,
			cursorTelemetry: [],
			existingTrims: [{ startMs: 3000, endMs: 6000 }],
		});
		expect(result).toHaveLength(0);
	});

	it("returns [] when peaks are null or duration is zero", () => {
		expect(
			buildAutoTrimSuggestions({
				peaks: null,
				videoDurationMs: DURATION,
				cursorTelemetry: [],
				existingTrims: [],
			}),
		).toEqual([]);
		expect(
			buildAutoTrimSuggestions({
				peaks: peaksWithGap,
				videoDurationMs: 0,
				cursorTelemetry: [],
				existingTrims: [],
			}),
		).toEqual([]);
	});
});

describe("spanContainsAnchor", () => {
	it("detects an anchor inside [start,end)", () => {
		expect(spanContainsAnchor(1000, 2000, [1500])).toBe(true);
		expect(spanContainsAnchor(1000, 2000, [2000])).toBe(false); // end-exclusive
		expect(spanContainsAnchor(1000, 2000, [])).toBe(false);
	});
});

describe("buildAutoTrimSuggestions — narration mode", () => {
	const DURATION = 10_000;

	it("trims an un-narrated, idle gap between two narrations", () => {
		const result = buildAutoTrimSuggestions({
			mode: "narration",
			videoDurationMs: DURATION,
			cursorTelemetry: [],
			narratedSpansMs: [
				{ startMs: 0, endMs: 2000 },
				{ startMs: 6000, endMs: 8000 },
			],
			segmentAnchorsMs: [0, 6000],
			existingTrims: [],
		});
		// gap [2000,6000] → padded ~[2250,5750]; trailing [8000,10000] → ~[8250,10000]
		expect(result).toHaveLength(2);
		expect(result[0].start).toBeGreaterThanOrEqual(2200);
		expect(result[0].end).toBeLessThanOrEqual(5800);
		expect(result[1].end).toBe(10_000);
	});

	it("keeps a narrated span (silent B-roll under narration)", () => {
		const result = buildAutoTrimSuggestions({
			mode: "narration",
			videoDurationMs: DURATION,
			cursorTelemetry: [],
			narratedSpansMs: [{ startMs: 0, endMs: 10_000 }],
			segmentAnchorsMs: [0],
			existingTrims: [],
		});
		expect(result).toHaveLength(0);
	});

	it("keeps an un-narrated gap when the cursor is active", () => {
		const result = buildAutoTrimSuggestions({
			mode: "narration",
			videoDurationMs: DURATION,
			cursorTelemetry: [
				{ timeMs: 2000, cx: 0.1, cy: 0.1 },
				{ timeMs: 4000, cx: 0.9, cy: 0.9 },
				{ timeMs: 6000, cx: 0.1, cy: 0.1 },
			],
			narratedSpansMs: [
				{ startMs: 0, endMs: 2000 },
				{ startMs: 6000, endMs: 8000 },
			],
			segmentAnchorsMs: [0, 6000],
			existingTrims: [],
		});
		// The middle gap [2000, 6000] is kept due to cursor activity,
		// but the trailing gap [8000, 10000] is un-narrated and idle → trimmed
		expect(result).toHaveLength(1);
		expect(result[0].end).toBe(10_000);
	});

	it("ignores raw peaks entirely in narration mode (returns spans without peaks)", () => {
		const result = buildAutoTrimSuggestions({
			mode: "narration",
			videoDurationMs: DURATION,
			cursorTelemetry: [],
			peaks: null,
			narratedSpansMs: [{ startMs: 0, endMs: 2000 }],
			segmentAnchorsMs: [0],
			existingTrims: [],
		});
		// [2000,10000] is un-narrated + idle → trimmed
		expect(result).toHaveLength(1);
		expect(result[0].end).toBe(10_000);
	});

	it("returns [] when narratedSpansMs is empty (never trims the whole video)", () => {
		expect(
			buildAutoTrimSuggestions({
				mode: "narration",
				videoDurationMs: DURATION,
				cursorTelemetry: [],
				narratedSpansMs: [],
				segmentAnchorsMs: [],
				existingTrims: [],
			}),
		).toEqual([]);
	});

	it("never emits a trim that contains a segment anchor (backstop)", () => {
		// raw mode, all-silent, idle, one pending anchor mid-gap → the whole-gap candidate is dropped
		const silent = makePeaks(DURATION, 2000, () => 0.0);
		const withAnchor = buildAutoTrimSuggestions({
			mode: "raw",
			videoDurationMs: DURATION,
			cursorTelemetry: [],
			peaks: silent,
			segmentAnchorsMs: [5000],
			existingTrims: [],
		});
		expect(withAnchor.some((s) => 5000 >= s.start && 5000 < s.end)).toBe(false);
		expect(withAnchor).toHaveLength(0);
		// control: no anchor → a trim IS produced
		const noAnchor = buildAutoTrimSuggestions({
			mode: "raw",
			videoDurationMs: DURATION,
			cursorTelemetry: [],
			peaks: silent,
			segmentAnchorsMs: [],
			existingTrims: [],
		});
		expect(noAnchor.length).toBeGreaterThan(0);
	});
});
