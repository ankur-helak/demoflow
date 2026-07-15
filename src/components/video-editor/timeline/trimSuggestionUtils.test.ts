import { describe, expect, it } from "vitest";
import type { CursorTelemetryPoint } from "../types";
import {
	computeGlobalPeakMax,
	hasTimestampInWindow,
	maxCursorDisplacementInWindow,
	peakAbsMaxInRange,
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
