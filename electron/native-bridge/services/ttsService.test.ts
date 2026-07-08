import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpenAiKeyStore } from "./openAiKeyStore";
import { TtsService } from "./ttsService";

const fakeSafeStorage = {
	isEncryptionAvailable: () => true,
	encryptString: (s: string) => Buffer.from(s, "utf8"),
	decryptString: (b: Buffer) => b.toString("utf8"),
};

let dir: string;
beforeEach(async () => {
	dir = await mkdtemp(path.join(tmpdir(), "tts-"));
});
afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

function makeService(fetchImpl?: typeof fetch) {
	const keyStore = new OpenAiKeyStore({ configDir: dir, safeStorageImpl: fakeSafeStorage });
	return { svc: new TtsService({ keyStore, fetchImpl }), keyStore };
}

describe("TtsService.synthesize", () => {
	it("returns code 'no-key' when no key is set", async () => {
		const { svc } = makeService();
		const res = await svc.synthesize("hello", { voice: "alloy", speed: 1 });
		expect(res.success).toBe(false);
		if (!res.success) expect(res.code).toBe("no-key");
	});

	it("posts model/voice/pcm + key and returns the audio bytes", async () => {
		const bytes = new Uint8Array([0, 0, 0xff, 0x7f]); // two int16 LE samples
		const fetchImpl = vi.fn(
			async () => new Response(bytes, { status: 200 }),
		) as unknown as typeof fetch;
		const { svc, keyStore } = makeService(fetchImpl);
		await keyStore.setKey("sk-test");
		const res = await svc.synthesize("hello world", { voice: "echo", speed: 1.1 });
		expect(res.success).toBe(true);
		if (res.success) {
			expect(res.sampleRate).toBe(24000);
			expect(new Uint8Array(res.audio)).toEqual(bytes);
		}
		const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
		expect(url).toContain("/audio/speech");
		expect((init as RequestInit).headers).toMatchObject({ Authorization: "Bearer sk-test" });
		const body = JSON.parse(String((init as RequestInit).body));
		expect(body.model).toBe("gpt-4o-mini-tts");
		expect(body.input).toBe("hello world");
		expect(body.voice).toBe("echo");
		expect(body.response_format).toBe("pcm");
		expect(body.speed).toBe(1.1);
	});

	it("clamps speed into the endpoint's [0.25, 4.0] range", async () => {
		const fetchImpl = vi.fn(
			async () => new Response(new Uint8Array([1, 0]), { status: 200 }),
		) as unknown as typeof fetch;
		const { svc, keyStore } = makeService(fetchImpl);
		await keyStore.setKey("sk-test");
		await svc.synthesize("x", { voice: "alloy", speed: 9 });
		const [, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
		expect(JSON.parse(String((init as RequestInit).body)).speed).toBe(4);
	});

	it("returns code 'api-error' on a non-200 response", async () => {
		const fetchImpl = vi.fn(
			async () => new Response("nope", { status: 429 }),
		) as unknown as typeof fetch;
		const { svc, keyStore } = makeService(fetchImpl);
		await keyStore.setKey("sk-test");
		const res = await svc.synthesize("hi", { voice: "alloy", speed: 1 });
		expect(res.success).toBe(false);
		if (!res.success) {
			expect(res.code).toBe("api-error");
			expect(res.message).toContain("429");
			expect(res.message).toContain("nope");
		}
	});

	it("returns code 'api-error' on fetch timeout/abort", async () => {
		const fetchImpl = vi.fn(async () => {
			const err = new Error("The operation was aborted");
			err.name = "AbortError";
			throw err;
		}) as unknown as typeof fetch;
		const { svc, keyStore } = makeService(fetchImpl);
		await keyStore.setKey("sk-test");
		const res = await svc.synthesize("hi", { voice: "alloy", speed: 1 });
		expect(res.success).toBe(false);
		if (!res.success) expect(res.code).toBe("api-error");
	});

	it("returns code 'invalid-response' on empty audio", async () => {
		const fetchImpl = vi.fn(
			async () => new Response(new Uint8Array(0), { status: 200 }),
		) as unknown as typeof fetch;
		const { svc, keyStore } = makeService(fetchImpl);
		await keyStore.setKey("sk-test");
		const res = await svc.synthesize("hi", { voice: "alloy", speed: 1 });
		expect(res.success).toBe(false);
		if (!res.success) expect(res.code).toBe("invalid-response");
	});
});
