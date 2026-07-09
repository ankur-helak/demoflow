import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpenAiKeyStore } from "./openAiKeyStore";
import { TranslationService } from "./translationService";

const fakeSafeStorage = {
	isEncryptionAvailable: () => true,
	encryptString: (s: string) => Buffer.from(s, "utf8"),
	decryptString: (b: Buffer) => b.toString("utf8"),
};

let dir: string;
beforeEach(async () => {
	dir = await mkdtemp(path.join(tmpdir(), "translate-"));
});
afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

function completion(content: unknown): Response {
	return new Response(
		JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }),
		{
			status: 200,
		},
	);
}

function makeService(fetchImpl?: typeof fetch) {
	const keyStore = new OpenAiKeyStore({ configDir: dir, safeStorageImpl: fakeSafeStorage });
	return { svc: new TranslationService({ keyStore, fetchImpl }), keyStore };
}

describe("TranslationService.translate", () => {
	it("returns 'no-key' when no key is set", async () => {
		const { svc } = makeService();
		const res = await svc.translate([{ id: "a", text: "Hello" }], { targetLanguage: "Spanish" });
		expect(res.success).toBe(false);
		if (!res.success) expect(res.code).toBe("no-key");
	});

	it("posts the target language + segments and returns id-preserving results", async () => {
		const fetchImpl = vi.fn(async () =>
			completion({ results: [{ id: "a", text: "Hola" }] }),
		) as unknown as typeof fetch;
		const { svc, keyStore } = makeService(fetchImpl);
		await keyStore.setKey("sk-test");
		const res = await svc.translate([{ id: "a", text: "Hello" }], { targetLanguage: "Spanish" });
		expect(res).toEqual({ success: true, results: [{ id: "a", text: "Hola" }] });
		const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
		expect(url).toContain("/chat/completions");
		expect((init as RequestInit).headers).toMatchObject({ Authorization: "Bearer sk-test" });
		const body = JSON.parse(String((init as RequestInit).body));
		expect(body.model).toBe("gpt-4o-mini");
		expect(body.response_format).toEqual({ type: "json_object" });
		expect(JSON.stringify(body)).toContain("Spanish");
		expect(JSON.stringify(body)).toContain("Hello");
	});

	it("instructs modern natural language and keeping product/UI/technical keywords in English", async () => {
		const fetchImpl = vi.fn(async () =>
			completion({ results: [{ id: "a", text: "..." }] }),
		) as unknown as typeof fetch;
		const { svc, keyStore } = makeService(fetchImpl);
		await keyStore.setKey("sk-test");
		await svc.translate([{ id: "a", text: "Open the dashboard" }], { targetLanguage: "Hindi" });
		const body = JSON.parse(
			String((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1].body),
		);
		const system = String(body.messages[0].content).toLowerCase();
		// modern/natural register — not archaic/"pure"
		expect(system).toMatch(/modern|natural|conversational/);
		// keep product/UI/technical keywords untranslated in English
		expect(system).toContain("english");
		expect(system).toMatch(/\bui\b|acronym|technical|product/);
	});

	it("maps a non-200 to 'api-error'", async () => {
		const fetchImpl = vi.fn(
			async () => new Response("rate limited", { status: 429 }),
		) as unknown as typeof fetch;
		const { svc, keyStore } = makeService(fetchImpl);
		await keyStore.setKey("sk-test");
		const res = await svc.translate([{ id: "a", text: "Hi" }], { targetLanguage: "French" });
		expect(res.success).toBe(false);
		if (!res.success) {
			expect(res.code).toBe("api-error");
			expect(res.message).toContain("429");
		}
	});

	it("maps a fetch throw to 'api-error'", async () => {
		const fetchImpl = vi.fn(async () => {
			throw new Error("network down");
		}) as unknown as typeof fetch;
		const { svc, keyStore } = makeService(fetchImpl);
		await keyStore.setKey("sk-test");
		const res = await svc.translate([{ id: "a", text: "Hi" }], { targetLanguage: "French" });
		expect(res.success).toBe(false);
		if (!res.success) expect(res.code).toBe("api-error");
	});

	it("maps a malformed completion to 'invalid-response'", async () => {
		const fetchImpl = vi.fn(async () => completion({ nope: true })) as unknown as typeof fetch;
		const { svc, keyStore } = makeService(fetchImpl);
		await keyStore.setKey("sk-test");
		const res = await svc.translate([{ id: "a", text: "Hi" }], { targetLanguage: "German" });
		expect(res.success).toBe(false);
		if (!res.success) expect(res.code).toBe("invalid-response");
	});

	it("rejects a completion that omits input segment ids", async () => {
		// Returns only id "a", but we sent both "a" and "b".
		const fetchImpl = vi.fn(async () =>
			completion({ results: [{ id: "a", text: "Hola" }] }),
		) as unknown as typeof fetch;
		const { svc, keyStore } = makeService(fetchImpl);
		await keyStore.setKey("sk-test");
		const res = await svc.translate(
			[
				{ id: "a", text: "Hello" },
				{ id: "b", text: "World" },
			],
			{ targetLanguage: "Spanish" },
		);
		expect(res.success).toBe(false);
		if (!res.success) {
			expect(res.code).toBe("invalid-response");
			expect(res.message).toContain("got 1 of 2");
		}
	});
});
