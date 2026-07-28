import { describe, expect, it } from "vitest";
import type { SegmentSynthStatus, VoiceoverSegment } from "@/lib/voiceover/types";
import {
	computeAudioSignature,
	deriveNarratedSourceSpans,
	resolveAutoTrimAudioMode,
} from "./autoTrimVoiceover";

function seg(id: string, sourceStartMs: number, sourceEndMs: number): VoiceoverSegment {
	return { id, sourceStartMs, sourceEndMs, text: "x" };
}
const ready = (durationMs: number): SegmentSynthStatus => ({
	state: "ready",
	audioKey: "k",
	durationMs,
});

describe("resolveAutoTrimAudioMode", () => {
	const segments = [seg("vo-1", 0, 2000)];
	it("is raw when voiceover disabled", () => {
		expect(resolveAutoTrimAudioMode(false, segments, { "vo-1": ready(3000) })).toBe("raw");
	});
	it("is raw when enabled but nothing ready", () => {
		expect(resolveAutoTrimAudioMode(true, segments, { "vo-1": { state: "queued" } })).toBe("raw");
	});
	it("is narration when enabled with a ready clip", () => {
		expect(resolveAutoTrimAudioMode(true, segments, { "vo-1": ready(3000) })).toBe("narration");
	});
});

describe("deriveNarratedSourceSpans", () => {
	it("uses clip duration when ready, original span when not", () => {
		const segments = [seg("vo-1", 1000, 2000), seg("vo-2", 5000, 9000)];
		const spans = deriveNarratedSourceSpans(segments, { "vo-1": ready(4000) });
		expect(spans).toEqual([
			{ startMs: 1000, endMs: 5000 }, // ready → start + durationMs
			{ startMs: 5000, endMs: 9000 }, // not ready → sourceEnd
		]);
	});
});

describe("computeAudioSignature", () => {
	const segments = [seg("vo-1", 0, 2000)];
	const base = { voiceoverEnabled: true, outputLanguage: "source", segments };
	it("changes when a ready duration changes", () => {
		const a = computeAudioSignature({ ...base, statuses: { "vo-1": ready(3000) } });
		const b = computeAudioSignature({ ...base, statuses: { "vo-1": ready(3500) } });
		expect(a).not.toBe(b);
	});
	it("changes when output language changes", () => {
		const a = computeAudioSignature({ ...base, statuses: {} });
		const b = computeAudioSignature({ ...base, outputLanguage: "es", statuses: {} });
		expect(a).not.toBe(b);
	});
	it("is stable for the same inputs", () => {
		const a = computeAudioSignature({ ...base, statuses: { "vo-1": ready(3000) } });
		const b = computeAudioSignature({ ...base, statuses: { "vo-1": ready(3000) } });
		expect(a).toBe(b);
	});
});
