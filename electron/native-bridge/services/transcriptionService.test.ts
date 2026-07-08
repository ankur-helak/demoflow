import { describe, expect, it, vi } from "vitest";
import { TranscriptionService } from "./transcriptionService";

const keyStore = (key: string | null) => ({ readKey: async () => key }) as never;

function okResponse(body: unknown): Response {
	return { ok: true, status: 200, json: async () => body } as Response;
}

describe("TranscriptionService.transcribeChunk", () => {
	it("returns no-key when the key store is empty", async () => {
		const svc = new TranscriptionService({ keyStore: keyStore(null), fetchImpl: vi.fn() });
		const res = await svc.transcribeChunk(new ArrayBuffer(8), {});
		expect(res).toEqual({ success: false, code: "no-key", message: expect.any(String) });
	});

	it("posts multipart to whisper-1 and maps verbose_json words", async () => {
		const fetchImpl = vi.fn(async () =>
			okResponse({
				language: "english",
				words: [{ word: "hi", start: 0, end: 0.4 }],
				segments: [{ text: "hi", start: 0, end: 0.4 }],
			}),
		);
		const svc = new TranscriptionService({ keyStore: keyStore("sk-test"), fetchImpl });
		const res = await svc.transcribeChunk(new ArrayBuffer(8), { language: "en" });
		expect(res).toEqual({
			success: true,
			language: "english",
			words: [{ word: "hi", start: 0, end: 0.4 }],
			segments: [{ text: "hi", start: 0, end: 0.4 }],
		});
		const [url, init] = fetchImpl.mock.calls[0];
		expect(url).toContain("/audio/transcriptions");
		expect((init as RequestInit).body).toBeInstanceOf(FormData);
	});

	it("maps non-ok responses to api-error", async () => {
		const fetchImpl = vi.fn(async () => ({ ok: false, status: 429 }) as Response);
		const svc = new TranscriptionService({ keyStore: keyStore("sk-test"), fetchImpl });
		const res = await svc.transcribeChunk(new ArrayBuffer(8), {});
		expect(res).toEqual({
			success: false,
			code: "api-error",
			message: expect.stringContaining("429"),
		});
	});
});
