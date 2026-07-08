import { afterEach, describe, expect, it, vi } from "vitest";
import { nativeBridgeClient } from "./client";

const originalApi = (window as unknown as { electronAPI?: unknown }).electronAPI;
afterEach(() => {
	(window as unknown as { electronAPI?: unknown }).electronAPI = originalApi;
	vi.restoreAllMocks();
});

describe("nativeBridgeClient.translation.translate", () => {
	it("posts a translation/translate request and returns the unwrapped data", async () => {
		const invoke = vi.fn(async (req: { requestId?: string }) => ({
			ok: true,
			data: { success: true, results: [{ id: "a", text: "Hola" }] },
			meta: { version: 1, requestId: req.requestId, timestampMs: 0 },
		}));
		(window as unknown as { electronAPI: unknown }).electronAPI = { invokeNativeBridge: invoke };

		const res = await nativeBridgeClient.translation.translate([{ id: "a", text: "Hello" }], {
			targetLanguage: "Spanish",
		});
		expect(res).toEqual({ success: true, results: [{ id: "a", text: "Hola" }] });

		const req = invoke.mock.calls[0][0] as { domain: string; action: string; payload: unknown };
		expect(req.domain).toBe("translation");
		expect(req.action).toBe("translate");
		expect(req.payload).toEqual({
			segments: [{ id: "a", text: "Hello" }],
			targetLanguage: "Spanish",
		});
	});
});
