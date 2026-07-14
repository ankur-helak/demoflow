import { describe, expect, it } from "vitest";
import { deriveSteps } from "./steps";
import type { NarrationSegment } from "./types";

const narration: NarrationSegment[] = [
	{ sourceStartMs: 0, sourceEndMs: 900, text: "Open the homepage." },
	{ sourceStartMs: 1000, sourceEndMs: 1900, text: "Click create." },
	{ sourceStartMs: 5000, sourceEndMs: 5900, text: "Fill in the details." },
];

describe("deriveSteps", () => {
	it("coalesces nearby interactions and attaches the overlapping narration", () => {
		const steps = deriveSteps({
			clicks: [100, 200, 5100], // 100 & 200 coalesce; 5100 is a second step
			zoomStarts: [],
			annotationStarts: [],
			narration,
			endMs: 6000,
			coalesceMs: 1500,
		});
		expect(steps.map((s) => s.id)).toEqual(["step-1", "step-2"]);
		// screenshotMs = latest interaction strictly inside the span, else span end.
		// Step 1 span [100, 5100): interior interaction 200 → capture at the later merged
		// click, not the span start.
		expect(steps[0].screenshotMs).toBe(200);
		expect(steps[0].transcriptText).toContain("Open the homepage.");
		expect(steps[0].transcriptText).toContain("Click create.");
		// Step 2 span [5100, 6000): no interior interaction → capture at span end.
		expect(steps[1].screenshotMs).toBe(6000);
		expect(steps[1].transcriptText).toBe("Fill in the details.");
	});

	it("captures the culminating action, not the span start (narration leads the click)", () => {
		const steps = deriveSteps({
			clicks: [1000, 4000], // two separate steps (no coalescing)
			zoomStarts: [],
			annotationStarts: [],
			narration,
			endMs: 5000,
			coalesceMs: 1,
		});
		expect(steps.map((s) => s.id)).toEqual(["step-1", "step-2"]);
		// Step 1 span [1000, 4000): no interior interaction → capture at the span end
		// (4000) — the next action the narration was leading up to, not the start (1000).
		expect(steps[0].screenshotMs).toBe(4000);
		expect(steps[1].screenshotMs).toBe(5000);
	});

	it("captures the interior interaction when a step coalesces two clicks", () => {
		const steps = deriveSteps({
			clicks: [1000, 1500, 6000], // 1000 & 1500 coalesce into step 1
			zoomStarts: [],
			annotationStarts: [],
			narration,
			endMs: 7000,
			coalesceMs: 1500,
		});
		// Step 1 span [1000, 6000): latest interior interaction is 1500 (the second, more
		// relevant click) — not the first merged click (1000).
		expect(steps[0].screenshotMs).toBe(1500);
	});

	it("captures the last step at its span end", () => {
		const steps = deriveSteps({
			clicks: [1000],
			zoomStarts: [],
			annotationStarts: [],
			narration,
			endMs: 5000,
			coalesceMs: 1,
		});
		// Single anchor: span [1000, max(endMs, start + 1) = 5000) with no interior
		// interaction → capture at the span end.
		expect(steps).toHaveLength(1);
		expect(steps[0].screenshotMs).toBe(5000);
	});

	it("falls back to narration starts when there are no interactions", () => {
		const steps = deriveSteps({
			clicks: [],
			zoomStarts: [],
			annotationStarts: [],
			narration,
			endMs: 6000,
			coalesceMs: 1, // don't merge — one step per narration segment
		});
		expect(steps).toHaveLength(3);
		// No interactions at all → every step captures at its span end.
		expect(steps[0].screenshotMs).toBe(1000);
		expect(steps[1].screenshotMs).toBe(5000);
		expect(steps[2].screenshotMs).toBe(6000);
	});

	it("returns [] when there is nothing to anchor", () => {
		expect(
			deriveSteps({ clicks: [], zoomStarts: [], annotationStarts: [], narration: [], endMs: 0 }),
		).toEqual([]);
	});

	it("caps the number of steps", () => {
		const clicks = Array.from({ length: 100 }, (_, i) => i * 10_000);
		const steps = deriveSteps({
			clicks,
			zoomStarts: [],
			annotationStarts: [],
			narration: [],
			endMs: 1_000_000,
			coalesceMs: 1,
			maxSteps: 20,
		});
		expect(steps.length).toBeLessThanOrEqual(20);
	});
});
