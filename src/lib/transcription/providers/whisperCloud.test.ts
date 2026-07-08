// src/lib/transcription/providers/whisperCloud.test.ts
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/captioning", () => ({
	extractMono16kFromVideoUrl: vi.fn(async () => ({
		samples: new Float32Array(16_000), // 1 s
		truncated: false,
		durationSec: 1,
	})),
}));
vi.mock("@/native/client", () => ({
	nativeBridgeClient: {
		transcription: {
			transcribeChunk: vi.fn(async () => ({
				success: true,
				language: "english",
				words: [{ word: "hello", start: 0, end: 0.5 }],
				segments: [],
			})),
		},
	},
}));

import { whisperCloudProvider } from "./whisperCloud";

describe("whisperCloudProvider", () => {
	beforeEach(() => vi.clearAllMocks());

	it("maps whisper-1 words to word-granularity segments with source language", async () => {
		const res = await whisperCloudProvider.transcribe("blob:vid");
		expect(res.granularity).toBe("word");
		expect(res.sourceLanguage).toBe("english");
		expect(res.segments).toEqual([{ startSec: 0, endSec: 0.5, text: "hello" }]);
	});

	it("throws TranscriptionNoAudioError for empty audio", async () => {
		const { extractMono16kFromVideoUrl } = await import("@/lib/captioning");
		(extractMono16kFromVideoUrl as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
			samples: new Float32Array(0),
			truncated: false,
			durationSec: 0,
		});
		await expect(whisperCloudProvider.transcribe("blob:vid")).rejects.toThrow();
	});
});
