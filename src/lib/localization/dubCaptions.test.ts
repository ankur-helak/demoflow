import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/native/client", () => ({
	nativeBridgeClient: {
		transcription: {
			transcribeChunk: vi.fn(),
		},
	},
}));

import { nativeBridgeClient } from "@/native/client";
import { alignDubCaptions } from "./dubCaptions";

const transcribe = nativeBridgeClient.transcription.transcribeChunk as unknown as ReturnType<
	typeof vi.fn
>;

describe("alignDubCaptions", () => {
	beforeEach(() => vi.clearAllMocks());

	it("offsets each segment's words by its anchor and builds auto-caption regions", async () => {
		transcribe
			.mockResolvedValueOnce({
				success: true,
				words: [
					{ word: "hola", start: 0.0, end: 0.4 },
					{ word: "mundo", start: 0.4, end: 0.9 },
				],
				segments: [],
			})
			.mockResolvedValueOnce({
				success: true,
				words: [{ word: "adiós", start: 0.0, end: 0.5 }],
				segments: [],
			});

		const { regions } = await alignDubCaptions(
			[
				{ id: "vo-1", anchorMs: 0, pcm: new Float32Array([0.1, 0.2]), sampleRate: 24000 },
				{ id: "vo-2", anchorMs: 5000, pcm: new Float32Array([0.1, 0.2]), sampleRate: 24000 },
			],
			{ whisperCode: "es", minWords: 1, maxWords: 7, startNumericId: 1, startZIndex: 0 },
		);

		expect(transcribe).toHaveBeenCalledTimes(2);
		// whisper language forwarded
		expect(transcribe.mock.calls[0][1]).toEqual({ language: "es" });
		// every produced region is an auto-caption anchored at/after its segment anchor
		expect(regions.length).toBeGreaterThan(0);
		expect(regions.every((r) => r.annotationSource === "auto-caption")).toBe(true);
		// second segment's caption starts around 5000ms
		expect(regions.some((r) => r.startMs >= 5000)).toBe(true);
	});

	it("throws when a chunk fails so the caller can surface the error", async () => {
		transcribe.mockResolvedValueOnce({ success: false, code: "api-error", message: "boom" });
		await expect(
			alignDubCaptions(
				[{ id: "vo-1", anchorMs: 0, pcm: new Float32Array([0.1]), sampleRate: 24000 }],
				{
					whisperCode: "es",
					minWords: 1,
					maxWords: 7,
					startNumericId: 1,
					startZIndex: 0,
				},
			),
		).rejects.toThrow(/api-error/);
	});

	it("skips empty clips", async () => {
		const { regions } = await alignDubCaptions(
			[{ id: "vo-1", anchorMs: 0, pcm: new Float32Array(0), sampleRate: 24000 }],
			{ whisperCode: "es", minWords: 1, maxWords: 7, startNumericId: 1, startZIndex: 0 },
		);
		expect(transcribe).not.toHaveBeenCalled();
		expect(regions).toEqual([]);
	});
});
