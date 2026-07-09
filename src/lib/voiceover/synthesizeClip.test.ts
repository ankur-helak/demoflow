import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/native/client", () => ({
	nativeBridgeClient: {
		voiceover: {
			getClip: vi.fn(async () => ({ success: true })), // default: cache miss
			putClip: vi.fn(async () => ({ success: true })),
		},
	},
}));

import type { TtsProvider } from "@/lib/tts/provider";
import { nativeBridgeClient } from "@/native/client";
import { synthesizeVoiceoverClip } from "./synthesizeClip";

const getClip = nativeBridgeClient.voiceover.getClip as unknown as ReturnType<typeof vi.fn>;
const putClip = nativeBridgeClient.voiceover.putClip as unknown as ReturnType<typeof vi.fn>;

function fakeProvider(pcm: Float32Array): TtsProvider {
	return {
		id: "fake",
		listVoices: async () => [],
		synthesize: vi.fn(async () => ({ pcm, sampleRate: 24000 })),
		dispose: () => {
			/* no-op for test */
		},
	};
}

describe("synthesizeVoiceoverClip", () => {
	beforeEach(() => vi.clearAllMocks());

	it("synthesizes on a cache miss and stores the clip", async () => {
		getClip.mockResolvedValueOnce({ success: true }); // no pcm → miss
		const provider = fakeProvider(new Float32Array([0, 0.5, -0.5]));
		const clip = await synthesizeVoiceoverClip({ text: "hi", voice: "alloy", speed: 1 }, provider);
		expect(clip.pcm.length).toBe(3);
		expect(clip.sampleRate).toBe(24000);
		expect(clip.durationMs).toBe(Math.round((3 / 24000) * 1000));
		expect(provider.synthesize).toHaveBeenCalledWith("hi", {
			voice: "alloy",
			speed: 1,
			signal: undefined,
		});
		expect(putClip).toHaveBeenCalledTimes(1);
	});

	it("returns the cached clip without synthesizing on a hit", async () => {
		const cached = new Float32Array([1, 1]).buffer;
		getClip.mockResolvedValueOnce({ success: true, pcm: cached, sampleRate: 24000 });
		const provider = fakeProvider(new Float32Array([0]));
		const clip = await synthesizeVoiceoverClip({ text: "hi", voice: "alloy", speed: 1 }, provider);
		expect(clip.pcm.length).toBe(2);
		expect(provider.synthesize).not.toHaveBeenCalled();
		expect(putClip).not.toHaveBeenCalled();
	});
});
