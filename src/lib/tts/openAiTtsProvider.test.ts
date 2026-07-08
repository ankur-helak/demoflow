import { describe, expect, it, vi } from "vitest";

vi.mock("@/native/client", () => ({
	nativeBridgeClient: { tts: { synthesize: vi.fn() } },
}));

import { nativeBridgeClient } from "@/native/client";
import { getOpenAiTtsProvider, OpenAiTtsProvider } from "./openAiTtsProvider";

const synthMock = nativeBridgeClient.tts.synthesize as unknown as ReturnType<typeof vi.fn>;

describe("OpenAiTtsProvider", () => {
	it("converts int16 PCM to Float32 and preserves the sample rate", async () => {
		const audio = new Int16Array([0, 32767, -32768]).buffer;
		synthMock.mockResolvedValue({ success: true, audio, sampleRate: 24000 });
		const provider = new OpenAiTtsProvider();
		const res = await provider.synthesize("hi", { voice: "alloy", speed: 1 });
		expect(res.sampleRate).toBe(24000);
		expect(res.pcm.length).toBe(3);
		expect(res.pcm[0]).toBeCloseTo(0);
		expect(res.pcm[1]).toBeCloseTo(1, 4);
		expect(res.pcm[2]).toBeCloseTo(-1, 4);
		expect(synthMock).toHaveBeenCalledWith("hi", { voice: "alloy", speed: 1 });
	});

	it("throws the failure message (e.g. no-key)", async () => {
		synthMock.mockResolvedValue({
			success: false,
			code: "no-key",
			message: "No OpenAI API key set.",
		});
		const provider = new OpenAiTtsProvider();
		await expect(provider.synthesize("hi", { voice: "alloy", speed: 1 })).rejects.toThrow(
			"No OpenAI API key set.",
		);
	});

	it("rejects immediately if the signal is already aborted", async () => {
		const provider = new OpenAiTtsProvider();
		await expect(
			provider.synthesize("hi", { voice: "alloy", speed: 1, signal: AbortSignal.abort() }),
		).rejects.toThrow();
	});

	it("getOpenAiTtsProvider returns a singleton", () => {
		expect(getOpenAiTtsProvider()).toBe(getOpenAiTtsProvider());
	});
});
