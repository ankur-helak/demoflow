import { afterEach, describe, expect, it, vi } from "vitest";
import { nativeBridgeClient } from "./client";

const originalApi = (window as unknown as { electronAPI?: unknown }).electronAPI;
afterEach(() => {
	(window as unknown as { electronAPI?: unknown }).electronAPI = originalApi;
	vi.restoreAllMocks();
});

describe("nativeBridgeClient.tts.synthesize", () => {
	it("posts a tts/synthesize request and returns the unwrapped data", async () => {
		const audio = new ArrayBuffer(4);
		const invoke = vi.fn(async (req: { requestId?: string }) => ({
			ok: true,
			data: { success: true, audio, sampleRate: 24000 },
			meta: { version: 1, requestId: req.requestId, timestampMs: 0 },
		}));
		(window as unknown as { electronAPI: unknown }).electronAPI = { invokeNativeBridge: invoke };

		const res = await nativeBridgeClient.tts.synthesize("hi", { voice: "alloy", speed: 1 });
		expect(res).toEqual({ success: true, audio, sampleRate: 24000 });

		const req = invoke.mock.calls[0][0] as {
			domain: string;
			action: string;
			payload: unknown;
		};
		expect(req.domain).toBe("tts");
		expect(req.action).toBe("synthesize");
		expect(req.payload).toEqual({ text: "hi", voice: "alloy", speed: 1 });
	});
});
