# Cloud TTS Voiceover (gpt-4o-mini-tts) + Kokoro Removal — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the on-device Kokoro TTS engine with a cloud OpenAI `gpt-4o-mini-tts` call routed through the native bridge, and delete Kokoro entirely (code, deps, Vite stubs, packaging).

**Architecture:** A new main-process `TtsService` (a near-clone of `TranscriptionService`/`ScriptPolishService`) calls `POST /v1/audio/speech` with `response_format: "pcm"`, returning raw 24 kHz 16-bit mono PCM bytes over the existing `native-bridge:invoke` channel. A new renderer `OpenAiTtsProvider implements TtsProvider` converts those bytes to mono `Float32Array` and plugs into `useVoiceover`'s existing `provider` seam — so the voiceover layout / bed / export / preview pipeline is unchanged (still 24 kHz Float32). The API key never leaves the main process. This is Plan 2 of the multilingual localization effort (Plan 1 delivered cloud transcription); Plan 3 adds translation, dub captions, the doc language, and the output-language selector.

**Tech Stack:** Electron main + preload (TypeScript, relative imports), React renderer (`@/*` alias), Vitest (jsdom unit tier), OpenAI `gpt-4o-mini-tts`, existing `OpenAiKeyStore` (safeStorage + session fallback), native bridge.

## Global Constraints

- **Cloud-only, key in main only.** TTS uses OpenAI `gpt-4o-mini-tts` via `POST https://api.openai.com/v1/audio/speech`. The BYO key is read from the shared `OpenAiKeyStore` **in the main process**; it must never reach the renderer. Reuse the existing `openAiKeyStore` instance in `electron/ipc/nativeBridge.ts` — do not create a new key store.
- **Result shape.** Every service/contract result is a discriminated union: `{ success: true, ... } | { success: false; code: "no-key" | "api-error" | "invalid-response"; message: string }`.
- **Audio invariant.** The whole voiceover pipeline consumes **mono `Float32Array` PCM at 24000 Hz**. `gpt-4o-mini-tts` with `response_format: "pcm"` returns **raw 16-bit signed little-endian mono PCM at 24 kHz, no header**; convert Int16 → Float32 `[-1, 1]` in the renderer. Return `sampleRate: 24000`.
- **Keep the provider seam.** The `TtsProvider` interface (`src/lib/tts/provider.ts`) and `useVoiceover`'s `provider?` DI parameter are preserved (tests inject fakes). Only the default implementation changes.
- **13 OpenAI voices** (language-agnostic, all supported by `gpt-4o-mini-tts`): `alloy`, `ash`, `ballad`, `coral`, `echo`, `fable`, `nova`, `onyx`, `sage`, `shimmer`, `verse`, `marin`, `cedar`. Default voice = `alloy`.
- **Speed.** Keep the existing 0.7–1.2 slider. Send `speed` (clamped to the endpoint's `[0.25, 4.0]`) in the request body. NOTE (smoke-test item #1): `gpt-4o-mini-tts` documents pacing via `instructions`, and `speed` support for this model is unconfirmed; if the real API rejects `speed`, the fallback is to drop it and steer pacing via `instructions` — a one-line service change. Do not block the plan on this.
- **Cache invalidation is automatic.** Bumping `VOICEOVER_MODEL_TAG` and `VOICEOVER_ENGINE` changes every `computeAudioKey`, so old Kokoro clips are naturally superseded (no migration of cached audio). Do NOT bump `PROJECT_VERSION`.
- **No new user-facing strings.** Voice labels are proper nouns rendered directly (matching today's Kokoro labels), so `i18n:check` is unaffected. (There is a pre-existing, unrelated `i18n:check` failure on `timeline.json` `autoZoom`/`autoFocus` keys — ignore it.)
- **Transitive deps.** `@huggingface/transformers`, `onnxruntime-web`, `onnxruntime-node` are **transitive via `kokoro-js`** (not direct `package.json` deps). Removing `kokoro-js` is the only dependency change.
- **Green gates before PR:** `npm run lint && npx tsc --noEmit && npm run test`, plus `npx vite build` (CI build gate). Husky runs `biome check` on commit — never use `--no-verify`.

---

## File Structure

**New files**
- `src/lib/tts/pcm.ts` — pure Int16-LE-PCM → Float32 converter (+ `pcm.test.ts`).
- `electron/native-bridge/services/ttsService.ts` — main-process `gpt-4o-mini-tts` call (+ `ttsService.test.ts`).
- `src/lib/tts/openAiTtsProvider.ts` — renderer `TtsProvider` over the native bridge (+ `openAiTtsProvider.test.ts`).
- `src/native/client.tts.test.ts` — renderer client-facade test for the new `tts` domain.

**Modified**
- `src/native/contracts.ts` — add `TtsAudioResult` + the `tts`/`synthesize` request-union member.
- `src/native/client.ts` — add `nativeBridgeClient.tts.synthesize`.
- `electron/ipc/nativeBridge.ts` — construct `TtsService`, dispatch `tts` domain.
- `src/lib/tts/voices.ts` (+ `voices.test.ts`) — replace Kokoro voices with `OPENAI_VOICES` / `DEFAULT_OPENAI_VOICE`.
- `src/lib/tts/provider.ts` — comment updates (Kokoro → OpenAI).
- `src/lib/voiceover/types.ts` — `VOICEOVER_ENGINE = "openai-cloud"`, default voice.
- `src/lib/voiceover/audioKey.ts` (+ `audioKey.test.ts` cosmetic) — `VOICEOVER_MODEL_TAG`.
- `src/components/video-editor/projectPersistence.ts` (+ `projectPersistence.test.ts`) — voice-id validation/migration.
- `src/hooks/useVoiceover.ts` — default provider → `getOpenAiTtsProvider()`.
- `src/components/video-editor/VoiceoverPanel.tsx` — voice `<Select>` → `OPENAI_VOICES`.
- `vite.config.ts`, `electron-builder.json5`, `.github/workflows/build.yml`, `package.json` — remove Kokoro wiring/assets/dep.
- `CLAUDE.md`, `electron/CLAUDE.md`, `src/CLAUDE.md`, `scripts/CLAUDE.md`, `README.md` — docs.

**Deleted (Kokoro)**
- `src/lib/tts/synthesize.worker.ts`, `src/lib/tts/synthesize.ts`, `src/lib/tts/kokoroProvider.ts`, `src/lib/tts/kokoroProvider.test.ts`, `src/lib/tts/kokoroProvider.browser.test.ts`, `src/lib/tts/__screenshots__/kokoroProvider.browser.test.ts/` (dir).
- `src/lib/vite-stubs/kokoroVoiceFs.ts` (+ test), `src/lib/vite-stubs/kokoroPath.ts` (+ test), `src/lib/vite-stubs/onnxruntime-node-stub.ts`, `src/lib/vite-stubs/empty-node-module.ts`.
- `vite-plugins/stubNodeBuiltins.ts` (repo-root dir).
- `scripts/fetch-tts-model.mjs`, `scripts/before-pack.cjs`.

---

### Task 1: Int16-PCM → Float32 converter

**Files:**
- Create: `src/lib/tts/pcm.ts`
- Test: `src/lib/tts/pcm.test.ts`

**Interfaces:**
- Produces: `int16PcmToFloat32(buffer: ArrayBuffer): Float32Array` — consumed by Task 5's provider.

- [ ] **Step 1: Write the failing test** — `src/lib/tts/pcm.test.ts`

```ts
import { describe, expect, it } from "vitest";
import { int16PcmToFloat32 } from "./pcm";

describe("int16PcmToFloat32", () => {
	it("maps 0 / max / min int16 to 0 / 1 / -1", () => {
		const buf = new Int16Array([0, 32767, -32768]).buffer;
		const out = int16PcmToFloat32(buf);
		expect(out.length).toBe(3);
		expect(out[0]).toBe(0);
		expect(out[1]).toBeCloseTo(1, 6);
		expect(out[2]).toBe(-1);
	});

	it("reads little-endian byte order", () => {
		// bytes 0x00 0x01 as LE int16 = 256
		const buf = new Uint8Array([0x00, 0x01]).buffer;
		const out = int16PcmToFloat32(buf);
		expect(out.length).toBe(1);
		expect(out[0]).toBeCloseTo(256 / 0x7fff, 6);
	});

	it("ignores a trailing odd byte", () => {
		const buf = new Uint8Array([0x00, 0x01, 0x7f]).buffer; // 3 bytes → 1 whole sample
		expect(int16PcmToFloat32(buf).length).toBe(1);
	});
});
```

- [ ] **Step 2: Run it, verify it fails**

Run: `npx vitest run src/lib/tts/pcm.test.ts`
Expected: FAIL — `int16PcmToFloat32` not defined.

- [ ] **Step 3: Implement** — `src/lib/tts/pcm.ts`

```ts
/**
 * Convert raw 16-bit signed little-endian PCM bytes to normalized mono Float32
 * samples in [-1, 1]. This is the shape `gpt-4o-mini-tts` returns with
 * `response_format: "pcm"` (24 kHz, 16-bit, mono, headerless). A trailing odd
 * byte (never expected from the API) is ignored.
 */
export function int16PcmToFloat32(buffer: ArrayBuffer): Float32Array {
	const sampleCount = Math.floor(buffer.byteLength / 2);
	const view = new DataView(buffer);
	const out = new Float32Array(sampleCount);
	for (let i = 0; i < sampleCount; i++) {
		const sample = view.getInt16(i * 2, true);
		out[i] = sample < 0 ? sample / 0x8000 : sample / 0x7fff;
	}
	return out;
}
```

- [ ] **Step 4: Run tests, verify pass**

Run: `npx vitest run src/lib/tts/pcm.test.ts`
Expected: PASS (3/3).

- [ ] **Step 5: Commit**

```bash
git add src/lib/tts/pcm.ts src/lib/tts/pcm.test.ts
git commit -m "feat(tts): add int16 PCM → Float32 converter"
```

---

### Task 2: `TtsService` (main-process, gpt-4o-mini-tts) + contract result type

**Files:**
- Modify: `src/native/contracts.ts` (add `TtsAudioResult` near the other result types, after `TranscriptionResult` ~line 159)
- Create: `electron/native-bridge/services/ttsService.ts`
- Test: `electron/native-bridge/services/ttsService.test.ts`

**Interfaces:**
- Produces: `TtsAudioResult` (contracts) and `class TtsService { synthesize(text: string, opts: { voice: string; speed: number }): Promise<TtsAudioResult> }`. Consumed by Task 3 (wiring) and Task 5 (provider, via the contract type).
- Consumes: `OpenAiKeyStore` (`Pick<OpenAiKeyStore, "readKey">`), pattern from `electron/native-bridge/services/transcriptionService.ts` and `scriptPolishService.ts`.

- [ ] **Step 1: Add the contract type** — in `src/native/contracts.ts`, immediately after the `TranscriptionResult` union (ends ~line 159), add:

```ts
export type TtsAudioResult =
	| { success: true; audio: ArrayBuffer; sampleRate: number }
	| { success: false; code: "no-key" | "api-error" | "invalid-response"; message: string };
```

- [ ] **Step 2: Write the failing test** — `electron/native-bridge/services/ttsService.test.ts` (clone of `scriptPolishService.test.ts`; note we set the key via the store directly, since `TtsService` does not expose key management)

```ts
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
		if (!res.success) expect(res.code).toBe("api-error");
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
```

- [ ] **Step 3: Run it, verify it fails**

Run: `npx vitest run electron/native-bridge/services/ttsService.test.ts`
Expected: FAIL — `TtsService` not defined.

- [ ] **Step 4: Implement** — `electron/native-bridge/services/ttsService.ts`

```ts
import type { TtsAudioResult } from "../../../src/native/contracts";
import type { OpenAiKeyStore } from "./openAiKeyStore";

const TTS_MODEL = "gpt-4o-mini-tts";
const OPENAI_URL = "https://api.openai.com/v1/audio/speech";
/** gpt-4o-mini-tts `response_format: "pcm"` output: 24 kHz, 16-bit signed LE, mono, headerless. */
const OUTPUT_SAMPLE_RATE = 24000;

interface TtsServiceOptions {
	keyStore: Pick<OpenAiKeyStore, "readKey">;
	fetchImpl?: typeof fetch;
}

/** Endpoint accepts speed in [0.25, 4.0]; our slider is 0.7–1.2 but clamp defensively. */
function clampSpeed(speed: number): number {
	if (!Number.isFinite(speed)) return 1;
	return Math.min(4, Math.max(0.25, speed));
}

/** Main-process OpenAI `gpt-4o-mini-tts` call. BYO key from the shared store; renderer never sees it. */
export class TtsService {
	private readonly keyStore: Pick<OpenAiKeyStore, "readKey">;
	private readonly fetchImpl: typeof fetch;

	constructor(options: TtsServiceOptions) {
		this.keyStore = options.keyStore;
		this.fetchImpl = options.fetchImpl ?? fetch;
	}

	async synthesize(text: string, opts: { voice: string; speed: number }): Promise<TtsAudioResult> {
		const key = await this.keyStore.readKey();
		if (!key) return { success: false, code: "no-key", message: "No OpenAI API key set." };

		let response: Response;
		try {
			response = await this.fetchImpl(OPENAI_URL, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${key}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					model: TTS_MODEL,
					input: text,
					voice: opts.voice,
					response_format: "pcm",
					speed: clampSpeed(opts.speed),
				}),
				signal: AbortSignal.timeout(120_000),
			});
		} catch (error) {
			return {
				success: false,
				code: "api-error",
				message: error instanceof Error ? error.message : String(error),
			};
		}

		if (!response.ok) {
			return {
				success: false,
				code: "api-error",
				message: `OpenAI request failed (${response.status}).`,
			};
		}

		try {
			const audio = await response.arrayBuffer();
			if (audio.byteLength === 0) {
				return { success: false, code: "invalid-response", message: "OpenAI returned empty audio." };
			}
			return { success: true, audio, sampleRate: OUTPUT_SAMPLE_RATE };
		} catch (error) {
			return {
				success: false,
				code: "invalid-response",
				message: error instanceof Error ? error.message : String(error),
			};
		}
	}
}
```

- [ ] **Step 5: Run tests, verify pass**

Run: `npx vitest run electron/native-bridge/services/ttsService.test.ts`
Expected: PASS (6/6).

- [ ] **Step 6: Commit**

```bash
git add src/native/contracts.ts electron/native-bridge/services/ttsService.ts electron/native-bridge/services/ttsService.test.ts
git commit -m "feat(tts): add main-process gpt-4o-mini-tts service"
```

---

### Task 3: Wire the `tts` native-bridge domain

**Files:**
- Modify: `src/native/contracts.ts` (add a `tts` member to the `NativeBridgeRequest` union — after the `transcription` member, ~line 408)
- Modify: `src/native/client.ts` (import `TtsAudioResult`; add a `tts` facade after `transcription`, ~line 169)
- Modify: `electron/ipc/nativeBridge.ts` (import + construct `TtsService`; add a `case "tts"` to the dispatch switch, after `case "transcription"`)
- Test: `src/native/client.tts.test.ts`

**Interfaces:**
- Consumes: `TtsService` and `TtsAudioResult` (Task 2).
- Produces: `nativeBridgeClient.tts.synthesize(text: string, opts: { voice: string; speed: number }): Promise<TtsAudioResult>` — consumed by Task 5's provider. Mirror the existing `transcription` domain exactly.

- [ ] **Step 1: Add the request-union member** — in `src/native/contracts.ts`, the `NativeBridgeRequest` union currently ends with the `transcription`/`transcribeChunk` member (~line 404-408). Append a new member (keep it a union, so add `|` before it):

```ts
	| {
			domain: "tts";
			action: "synthesize";
			payload: { text: string; voice: string; speed: number };
			requestId?: string;
	  };
```

(Move the terminating `;` so the new member is last in the union.)

- [ ] **Step 2: Add the client facade** — in `src/native/client.ts`:
  1. Add `type TtsAudioResult,` to the import block from `./contracts` (keep alphabetical-ish ordering consistent with the file).
  2. Insert a `tts` facade right after the `transcription: { ... },` block (~line 169):

```ts
	tts: {
		synthesize: (text: string, opts: { voice: string; speed: number }) =>
			requireNativeBridgeData<TtsAudioResult>({
				domain: "tts",
				action: "synthesize",
				payload: { text, voice: opts.voice, speed: opts.speed },
			}),
	},
```

- [ ] **Step 3: Wire the main-process dispatch** — in `electron/ipc/nativeBridge.ts`:
  1. Add the import (next to the other service imports, keep alphabetical grouping):

```ts
import { TtsService } from "../native-bridge/services/ttsService";
```

  2. Construct it next to `transcriptionService` (~line 142), reusing the shared key store:

```ts
	const ttsService = new TtsService({ keyStore: openAiKeyStore });
```

  3. Add a dispatch case after the `case "transcription": { ... }` block (before the final `default:`):

```ts
				case "tts": {
					const action = request.action as string;
					switch (request.action) {
						case "synthesize":
							return createSuccessResponse(
								requestId,
								await ttsService.synthesize(request.payload.text, {
									voice: request.payload.voice,
									speed: request.payload.speed,
								}),
							);
						default:
							return createErrorResponse(
								requestId,
								"UNSUPPORTED_ACTION",
								`Unsupported tts action: ${action}`,
							);
					}
				}
```

- [ ] **Step 4: Write the client test** — `src/native/client.tts.test.ts`

```ts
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
```

- [ ] **Step 5: Verify — type-check + targeted test + suite**

Run: `npx tsc --noEmit`
Expected: PASS (the union, client, and dispatch types line up).

Run: `npx vitest run src/native/client.tts.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/native/contracts.ts src/native/client.ts electron/ipc/nativeBridge.ts src/native/client.tts.test.ts
git commit -m "feat(tts): wire tts native-bridge domain"
```

---

### Task 4: OpenAI voices list

**Files:**
- Modify: `src/lib/tts/voices.ts` (ADD OpenAI voices; keep the Kokoro exports for now)
- Modify: `src/lib/tts/voices.test.ts` (replace contents)
- Modify: `src/lib/tts/provider.ts` (comment updates only)

**Interfaces:**
- Produces: `OPENAI_VOICES: TtsVoice[]` (13), `DEFAULT_OPENAI_VOICE = "alloy"`. Consumed by Tasks 5, 6, 7.

> **Sequencing (important):** `kokoroProvider.ts` still exists (deleted in Task 8) and imports `KOKORO_VOICES`, and `types.ts` still imports `DEFAULT_KOKORO_VOICE` until Task 6. So this task **keeps both Kokoro exports** in `voices.ts` and only **adds** the OpenAI ones — every task stays `tsc`-green. Task 8 removes the Kokoro exports when it deletes the engine.

- [ ] **Step 1: Replace the test** — `src/lib/tts/voices.test.ts`

```ts
import { describe, expect, it } from "vitest";
import { DEFAULT_OPENAI_VOICE, OPENAI_VOICES } from "./voices";

describe("OPENAI_VOICES", () => {
	it("lists 13 unique, non-empty voices with lowercase ids", () => {
		const ids = OPENAI_VOICES.map((v) => v.id);
		expect(ids.length).toBe(13);
		expect(new Set(ids).size).toBe(ids.length);
		for (const v of OPENAI_VOICES) {
			expect(v.id).toMatch(/^[a-z]+$/);
			expect(v.label.length).toBeGreaterThan(0);
		}
	});

	it("includes the default voice", () => {
		expect(OPENAI_VOICES.some((v) => v.id === DEFAULT_OPENAI_VOICE)).toBe(true);
	});
});
```

- [ ] **Step 2: Run it, verify it fails**

Run: `npx vitest run src/lib/tts/voices.test.ts`
Expected: FAIL — `OPENAI_VOICES` / `DEFAULT_OPENAI_VOICE` not exported.

- [ ] **Step 3: Append OpenAI voices to `src/lib/tts/voices.ts`** — keep the existing `KOKORO_VOICES` / `DEFAULT_KOKORO_VOICE` block untouched (Task 8 removes it), and add below it:

```ts
/**
 * OpenAI's 13 built-in TTS voices (all supported by `gpt-4o-mini-tts`). Voices are
 * language-agnostic — the spoken language follows the input text — so `lang` is "multi".
 */
export const OPENAI_VOICES: TtsVoice[] = [
	{ id: "alloy", label: "Alloy", lang: "multi" },
	{ id: "ash", label: "Ash", lang: "multi" },
	{ id: "ballad", label: "Ballad", lang: "multi" },
	{ id: "coral", label: "Coral", lang: "multi" },
	{ id: "echo", label: "Echo", lang: "multi" },
	{ id: "fable", label: "Fable", lang: "multi" },
	{ id: "nova", label: "Nova", lang: "multi" },
	{ id: "onyx", label: "Onyx", lang: "multi" },
	{ id: "sage", label: "Sage", lang: "multi" },
	{ id: "shimmer", label: "Shimmer", lang: "multi" },
	{ id: "verse", label: "Verse", lang: "multi" },
	{ id: "marin", label: "Marin", lang: "multi" },
	{ id: "cedar", label: "Cedar", lang: "multi" },
];

export const DEFAULT_OPENAI_VOICE = "alloy";
```

- [ ] **Step 4: Update `src/lib/tts/provider.ts` comments** (no behavior change): replace the three Kokoro-referencing comments so they describe the cloud engine:
  - Line 1 (`TtsSynthesisResult`): `/** One synthesized clip: mono PCM plus its sample rate (gpt-4o-mini-tts emits 24000 Hz). */`
  - Line 7 (`TtsVoice`): `/** A selectable voice. \`id\` is an OpenAI voice id (e.g. "alloy"). */`
  - Line 16 (`speed`): `/** Speech rate. Slider range 0.7–1.2; 1.0 = natural. */`
  - Lines 22-25 (`TtsProvider` doc block): replace "On-device text-to-speech engine. Implementations own their model/worker lifecycle; call `dispose()` to release the worker (and the loaded model)." with: `/** Text-to-speech engine. \`dispose()\` releases any held resources (the cloud provider is stateless). */`

- [ ] **Step 5: Run tests, verify pass**

Run: `npx vitest run src/lib/tts/voices.test.ts && npx tsc --noEmit`
Expected: voices PASS (2/2); tsc PASS. (Both Kokoro and OpenAI exports coexist, so `kokoroProvider.ts` and `types.ts` still compile.)

- [ ] **Step 6: Commit**

```bash
git add src/lib/tts/voices.ts src/lib/tts/voices.test.ts src/lib/tts/provider.ts
git commit -m "feat(tts): replace Kokoro voices with OpenAI's 13 voices"
```

---

### Task 5: `OpenAiTtsProvider` (renderer)

**Files:**
- Create: `src/lib/tts/openAiTtsProvider.ts`
- Test: `src/lib/tts/openAiTtsProvider.test.ts`

**Interfaces:**
- Consumes: `int16PcmToFloat32` (Task 1), `nativeBridgeClient.tts.synthesize` (Task 3), `OPENAI_VOICES` (Task 4), `TtsProvider`/`TtsSynthesisResult`/`TtsSynthesizeOptions`/`TtsVoice` (`src/lib/tts/provider.ts`).
- Produces: `class OpenAiTtsProvider implements TtsProvider` (id `"openai-cloud"`) and `getOpenAiTtsProvider(): TtsProvider`. Consumed by Task 7.

- [ ] **Step 1: Write the failing test** — `src/lib/tts/openAiTtsProvider.test.ts`

```ts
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
```

- [ ] **Step 2: Run it, verify it fails**

Run: `npx vitest run src/lib/tts/openAiTtsProvider.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement** — `src/lib/tts/openAiTtsProvider.ts`

```ts
import { nativeBridgeClient } from "@/native/client";
import { int16PcmToFloat32 } from "./pcm";
import type { TtsProvider, TtsSynthesisResult, TtsSynthesizeOptions, TtsVoice } from "./provider";
import { OPENAI_VOICES } from "./voices";

/**
 * Cloud TTS provider backed by OpenAI `gpt-4o-mini-tts` via the native bridge. The
 * API key lives in the main process only; this provider sends text and receives raw
 * 16-bit PCM, normalized here to mono Float32. Stateless — no worker/model lifecycle.
 */
export class OpenAiTtsProvider implements TtsProvider {
	readonly id = "openai-cloud";

	async listVoices(): Promise<TtsVoice[]> {
		return OPENAI_VOICES;
	}

	async synthesize(text: string, opts: TtsSynthesizeOptions): Promise<TtsSynthesisResult> {
		if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
		opts.onStatus?.("synthesize");
		const res = await nativeBridgeClient.tts.synthesize(text, {
			voice: opts.voice,
			speed: opts.speed,
		});
		if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
		// `no-key`/`api-error`/`invalid-response` surface as a thrown Error; useVoiceover
		// catches it and marks the segment errored. (Plan 3's useLocalization maps `no-key`
		// to the OpenAiKeyDialog.)
		if (!res.success) throw new Error(res.message);
		return { pcm: int16PcmToFloat32(res.audio), sampleRate: res.sampleRate };
	}

	dispose(): void {
		// Stateless: nothing to release.
	}
}

let singleton: OpenAiTtsProvider | null = null;

/** Lazily-created shared cloud TTS provider. */
export function getOpenAiTtsProvider(): TtsProvider {
	if (!singleton) singleton = new OpenAiTtsProvider();
	return singleton;
}
```

- [ ] **Step 4: Run tests, verify pass**

Run: `npx vitest run src/lib/tts/openAiTtsProvider.test.ts`
Expected: PASS (4/4).

- [ ] **Step 5: Commit**

```bash
git add src/lib/tts/openAiTtsProvider.ts src/lib/tts/openAiTtsProvider.test.ts
git commit -m "feat(tts): add renderer OpenAiTtsProvider over the native bridge"
```

---

### Task 6: Swap engine tag, model tag, and defaults

**Files:**
- Modify: `src/lib/voiceover/types.ts`
- Modify: `src/lib/voiceover/audioKey.ts`
- Modify: `src/lib/voiceover/audioKey.test.ts` (cosmetic voice ids)
- Modify: `src/components/video-editor/projectPersistence.ts`
- Modify: `src/components/video-editor/projectPersistence.test.ts`

**Interfaces:**
- Consumes: `DEFAULT_OPENAI_VOICE`, `OPENAI_VOICES` (Task 4).
- Produces: `VOICEOVER_ENGINE = "openai-cloud"`; `VOICEOVER_MODEL_TAG = "gpt-4o-mini-tts"`; persisted voice ids validated against `OPENAI_VOICES` (legacy Kokoro ids migrate to the default).

- [ ] **Step 1: Update `src/lib/voiceover/types.ts`**
  - Line 1: `import { DEFAULT_OPENAI_VOICE } from "@/lib/tts/voices";`
  - Line 3-4 comment + const:

```ts
/** Provider id for cloud OpenAI TTS. The single value of the cloud seam in v1. */
export const VOICEOVER_ENGINE = "openai-cloud" as const;
```

  - Line 28 comment (the `speed` field): `/** OpenAI TTS speech rate. Range 0.7–1.2; 1.0 = natural. */`
  - Line 54 (default config voice): `voice: DEFAULT_OPENAI_VOICE,`

- [ ] **Step 2: Update `src/lib/voiceover/audioKey.ts`** — replace the tag + comment (lines 3-7):

```ts
/**
 * Identifies the exact synthesis inputs. Bump/extend if the model changes so old cache
 * entries are naturally superseded (a different tag → a different key).
 */
export const VOICEOVER_MODEL_TAG = "gpt-4o-mini-tts";
```

- [ ] **Step 3: Update `src/components/video-editor/projectPersistence.ts`**
  - Add an import (next to the existing `@/lib/tts/...` / voiceover imports): `import { OPENAI_VOICES } from "@/lib/tts/voices";`
  - Above `normalizeVoiceoverConfig` (~line 226), add a module-level set:

```ts
const VALID_VOICE_IDS = new Set(OPENAI_VOICES.map((v) => v.id));
```

  - In `normalizeVoiceoverConfig`, replace the `voice:` line (currently line 248) with validation so legacy/unknown ids fall back to the default:

```ts
		voice:
			typeof v.voice === "string" && VALID_VOICE_IDS.has(v.voice)
				? v.voice
				: DEFAULT_VOICEOVER_CONFIG.voice,
```

- [ ] **Step 4: Update `src/components/video-editor/projectPersistence.test.ts`** — the existing normalization test (lines ~280-299) feeds `voice: "am_adam"` (a legacy Kokoro id). Its expectation at line 294 must change from the passthrough to the migrated default, and add a passthrough case for a valid OpenAI voice. Replace line 294:

```ts
		expect(normalized.voiceover.voice).toBe(DEFAULT_VOICEOVER_CONFIG.voice); // legacy Kokoro id → default
```

  Then add a new test inside the same `describe` block:

```ts
	it("keeps a valid OpenAI voice id", () => {
		const normalized = normalizeProjectEditor({
			voiceover: { enabled: true, voice: "echo", speed: 1, segments: [] },
		} as never);
		expect(normalized.voiceover.voice).toBe("echo");
	});
```

- [ ] **Step 5: Update `src/lib/voiceover/audioKey.test.ts`** (cosmetic — keep tests meaningful post-Kokoro): change the base voice and the changed-voice to OpenAI ids:
  - Line 5: `const base = { text: "Hello world.", voice: "alloy", speed: 1 };`
  - Line 17: `expect(computeAudioKey({ ...base, voice: "echo" })).not.toBe(key);`

- [ ] **Step 6: Run tests, verify pass**

Run: `npx vitest run src/lib/voiceover/audioKey.test.ts src/components/video-editor/projectPersistence.test.ts && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/lib/voiceover/types.ts src/lib/voiceover/audioKey.ts src/lib/voiceover/audioKey.test.ts src/components/video-editor/projectPersistence.ts src/components/video-editor/projectPersistence.test.ts
git commit -m "feat(voiceover): point engine/model tags + defaults at cloud OpenAI TTS"
```

---

### Task 7: Wire `useVoiceover` + `VoiceoverPanel` to the cloud provider

**Files:**
- Modify: `src/hooks/useVoiceover.ts`
- Modify: `src/components/video-editor/VoiceoverPanel.tsx`
- Modify: `src/hooks/useVoiceover.test.ts` (cosmetic fake id)

**Interfaces:**
- Consumes: `getOpenAiTtsProvider` (Task 5), `OPENAI_VOICES` (Task 4). This is the task that makes the app use cloud TTS by default; after it, nothing imports Kokoro.

- [ ] **Step 1: Update `src/hooks/useVoiceover.ts`**
  - Line 3: replace `import { getKokoroProvider } from "@/lib/tts/kokoroProvider";` with `import { getOpenAiTtsProvider } from "@/lib/tts/openAiTtsProvider";`
  - Line 41: replace `const provider = params.provider ?? getKokoroProvider();` with `const provider = params.provider ?? getOpenAiTtsProvider();`

- [ ] **Step 2: Update `src/components/video-editor/VoiceoverPanel.tsx`**
  - Line 17: replace `import { KOKORO_VOICES } from "@/lib/tts/voices";` with `import { OPENAI_VOICES } from "@/lib/tts/voices";`
  - Line 122: replace `{KOKORO_VOICES.map((v) => (` with `{OPENAI_VOICES.map((v) => (`

- [ ] **Step 3: Update `src/hooks/useVoiceover.test.ts`** (cosmetic): in `fakeProvider` (line 20), change `id: "kokoro-local",` to `id: "openai-cloud",`. (No behavioral change — every test injects `fakeProvider`, so the default `getOpenAiTtsProvider()` is never constructed here.)

- [ ] **Step 4: Run tests, verify pass**

Run: `npx vitest run src/hooks/useVoiceover.test.ts src/components/video-editor/VoiceoverPanel.test.tsx && npx tsc --noEmit`
Expected: PASS. (`VoiceoverPanel.test.tsx` asserts segments/generate/text, not voice-list contents, so it needs no changes.)

- [ ] **Step 5: Commit**

```bash
git add src/hooks/useVoiceover.ts src/hooks/useVoiceover.test.ts src/components/video-editor/VoiceoverPanel.tsx
git commit -m "feat(voiceover): use cloud OpenAI TTS provider by default"
```

---

### Task 8: Remove the Kokoro TTS engine + Vite stub wiring

This task is **atomic**: the deleted stub files exist only to satisfy `vite.config.ts` aliases, so the deletions and the `vite.config.ts` edit must land together to keep `tsc`/`vite build` green.

**Files:**
- Delete: `src/lib/tts/synthesize.worker.ts`, `src/lib/tts/synthesize.ts`, `src/lib/tts/kokoroProvider.ts`, `src/lib/tts/kokoroProvider.test.ts`, `src/lib/tts/kokoroProvider.browser.test.ts`, and the directory `src/lib/tts/__screenshots__/kokoroProvider.browser.test.ts/`
- Delete: `src/lib/vite-stubs/kokoroVoiceFs.ts`, `src/lib/vite-stubs/kokoroVoiceFs.test.ts`, `src/lib/vite-stubs/kokoroPath.ts`, `src/lib/vite-stubs/kokoroPath.test.ts`, `src/lib/vite-stubs/onnxruntime-node-stub.ts`, `src/lib/vite-stubs/empty-node-module.ts`
- Delete: `vite-plugins/stubNodeBuiltins.ts`
- Modify: `vite.config.ts`
- Modify: `src/lib/tts/voices.ts` (remove the now-unused `KOKORO_VOICES` + `DEFAULT_KOKORO_VOICE` exports, leaving OpenAI-only)

- [ ] **Step 1: Confirm nothing still imports Kokoro** (should be clean after Task 7)

Run: `grep -rn "kokoro\|KOKORO\|synthesize.worker\|@huggingface/transformers\|onnxruntime\|stubNodeBuiltins" src vite.config.ts vite-plugins`
Expected: matches only inside files this task deletes or edits — `src/lib/tts/kokoroProvider*.ts` (deleted), the `vite-stubs`/`stubNodeBuiltins` files (deleted), `vite.config.ts` (edited), and the `KOKORO_VOICES`/`DEFAULT_KOKORO_VOICE` block in `src/lib/tts/voices.ts` (edited below). If anything **else** matches (e.g. a stray app import), fix it before deleting.

- [ ] **Step 1b: Strip the Kokoro exports from `src/lib/tts/voices.ts`** — delete the `KOKORO_VOICES` array and `DEFAULT_KOKORO_VOICE` (added-back-in-Task-4 coexistence ends here), and update the file's top doc comment so only the OpenAI block remains. Result: `voices.ts` exports exactly `OPENAI_VOICES` and `DEFAULT_OPENAI_VOICE`.

- [ ] **Step 2: Delete the files**

```bash
git rm src/lib/tts/synthesize.worker.ts src/lib/tts/synthesize.ts \
  src/lib/tts/kokoroProvider.ts src/lib/tts/kokoroProvider.test.ts \
  src/lib/tts/kokoroProvider.browser.test.ts
git rm -r "src/lib/tts/__screenshots__/kokoroProvider.browser.test.ts"
git rm src/lib/vite-stubs/kokoroVoiceFs.ts src/lib/vite-stubs/kokoroVoiceFs.test.ts \
  src/lib/vite-stubs/kokoroPath.ts src/lib/vite-stubs/kokoroPath.test.ts \
  src/lib/vite-stubs/onnxruntime-node-stub.ts src/lib/vite-stubs/empty-node-module.ts
git rm vite-plugins/stubNodeBuiltins.ts
```

(If `src/lib/vite-stubs/` is now empty, `git rm` will leave it removed; that is fine. If any other file remains there, leave it.)

- [ ] **Step 3: Replace `vite.config.ts` with the cleaned version** (removes the stub import, the four stub consts, all Node/ORT aliases except `@`, the `optimizeDeps` block, and `worker.plugins`; **keeps `worker.format: "es"`** for the remaining `useAudioPeaks` worker)

```ts
import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import electron from "vite-plugin-electron/simple";

// https://vitejs.dev/config/
export default defineConfig({
	plugins: [
		react(),
		electron({
			main: {
				entry: "electron/main.ts",
				onstart({ startup }) {
					const env = { ...process.env };
					delete env.ELECTRON_RUN_AS_NODE;
					return startup(["."], { env });
				},
				vite: {
					build: {},
				},
			},
			preload: {
				input: path.join(__dirname, "electron/preload.ts"),
			},
			renderer: process.env.NODE_ENV === "test" ? undefined : {},
		}),
	],
	resolve: {
		alias: [{ find: "@", replacement: path.resolve(__dirname, "src") }],
	},
	// Renderer workers (e.g. useAudioPeaks' audioPeaksWorker) are ES modules.
	worker: {
		format: "es",
	},
	build: {
		target: "esnext",
		minify: "terser",
		terserOptions: {
			compress: {
				drop_console: true,
				drop_debugger: true,
				pure_funcs: ["console.log", "console.debug"],
			},
		},
		rollupOptions: {
			output: {
				manualChunks(id) {
					if (id.includes("pixi.js") || id.includes("pixi-filters") || id.includes("@pixi/"))
						return "pixi";
					if (id.includes("react-dom") || id.includes("/react/")) return "react-vendor";
					if (
						id.includes("mediabunny") ||
						id.includes("mp4box") ||
						id.includes("fix-webm-duration")
					)
						return "video-processing";
				},
			},
		},
		chunkSizeWarningLimit: 1000,
	},
});
```

- [ ] **Step 4: Verify — type-check, full test suite, renderer build**

Run: `npx tsc --noEmit`
Expected: PASS.

Run: `npm run test`
Expected: PASS (the whole suite is green again now that `KOKORO_VOICES`/kokoro tests are gone and the panel/hook use OpenAI).

Run: `npx vite build`
Expected: PASS (no unresolved aliases; worker still builds).

Run: `grep -rn "kokoro\|KOKORO\|@huggingface/transformers\|onnxruntime\|stubNodeBuiltins\|vite-stubs" src vite.config.ts`
Expected: **no matches** (the `src/lib/vite-stubs` dir is gone and nothing references it).

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "refactor(tts): remove on-device Kokoro engine and Vite stubs"
```

---

### Task 9: Remove Kokoro packaging + dependency

**Files:**
- Modify: `electron-builder.json5`
- Delete: `scripts/fetch-tts-model.mjs`, `scripts/before-pack.cjs`
- Modify: `.github/workflows/build.yml`
- Modify: `package.json` (+ regenerate `package-lock.json`)

- [ ] **Step 1: Edit `electron-builder.json5`**
  - Remove the `beforePack` line and its two comment lines (currently lines 11-13):

```json5
  // Fetch the voiceover (Kokoro) model + ORT wasm into tts-assets/ before
  // packaging (idempotent).
  "beforePack": "scripts/before-pack.cjs",
```

  - Remove the `tts-assets` `extraResources` entry (and the trailing comma on the preceding `cursors` object) so the array ends:

```json5
    {
      "from": "public/cursors",
      "to": "cursors"
    }
  ],
```

- [ ] **Step 2: Delete the packaging scripts**

```bash
git rm scripts/fetch-tts-model.mjs scripts/before-pack.cjs
```

- [ ] **Step 3: Edit `.github/workflows/build.yml`** — remove all three identical `Cache TTS assets` steps (each is a 5-line `actions/cache@v4` block plus its trailing blank line, currently at ~32-37, ~87-92, ~271-276):

```yaml
      - name: Cache TTS assets
        uses: actions/cache@v4
        with:
          path: tts-assets
          key: tts-assets-${{ hashFiles('scripts/fetch-tts-model.mjs') }}
```

- [ ] **Step 4: Remove the dependency** — in `package.json`, delete the line `"kokoro-js": "1.2.1",` from `dependencies`. Then regenerate the lockfile:

```bash
npm install
```

Expected: `package-lock.json` updated; `kokoro-js` (and its transitive `@huggingface/transformers`/`onnxruntime-*`) removed from the tree.

- [ ] **Step 5: Verify — grep clean, config valid, gates green**

```bash
grep -rn "tts-assets\|before-pack\|fetch-tts-model\|kokoro" electron-builder.json5 .github/workflows/build.yml package.json scripts
```
Expected: **no matches**.

```bash
node -e "const JSON5=require('json5');JSON5.parse(require('fs').readFileSync('electron-builder.json5','utf8'));console.log('electron-builder.json5 OK')"
```
Expected: `electron-builder.json5 OK`. (If `json5` isn't resolvable standalone, validate by running `npx electron-builder --help` or trust the reviewer's read — the edit is a pure deletion.)

Run: `npm run lint && npx tsc --noEmit && npm run test && npx vite build`
Expected: all PASS.

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "chore(tts): drop Kokoro model fetch, tts-assets packaging, and dependency"
```

---

### Task 10: Documentation

**Files:**
- Modify: `CLAUDE.md` (root), `electron/CLAUDE.md`, `src/CLAUDE.md`, `scripts/CLAUDE.md`, `README.md`

No tests; the deliverable is accurate docs matching the new architecture. Verify each change with the grep in Step 6.

- [ ] **Step 1: Root `CLAUDE.md`** — replace the whole "**On-device TTS gotcha (Vite).**" paragraph (the one about transformers stubs / `vite.config.ts` aliases / ONNX) with a short note that TTS is now cloud-only:

```markdown
**Cloud TTS/STT (no on-device models).** Captions (whisper-1) and AI voiceover
(`gpt-4o-mini-tts`) now run through the OpenAI cloud via the native bridge; the
on-device Kokoro/transformers engines and their Vite stubs/aliases were removed.
The renderer bundle is plain web (only the `@` alias remains in `vite.config.ts`).
```

  Also scan the rest of root `CLAUDE.md` for any remaining "Kokoro"/"on-device TTS"/"transformers" mentions and update them to reflect cloud TTS.

- [ ] **Step 2: `electron/CLAUDE.md`** — in the native-bridge "Current domains" list (the paragraph naming `transcript`, `transcription`, `scriptPolish`, `docExport`), add the `tts` domain, e.g.:

```markdown
`tts` (`services/ttsService.ts` — main-process OpenAI `gpt-4o-mini-tts` call for
cloud voiceover synthesis; returns raw 24 kHz 16-bit PCM; shares `OpenAiKeyStore`
with `transcription`/`scriptPolish`/`docExport`)
```

- [ ] **Step 3: `src/CLAUDE.md`** — update the `lib/` description: the `tts/` folder is now a cloud provider (`openAiTtsProvider` → native bridge, `pcm` converter, `voices` = OpenAI's 13), not an on-device Kokoro worker. Remove any "on-device"/Kokoro wording for TTS.

- [ ] **Step 4: `scripts/CLAUDE.md`** — remove the section(s) documenting `fetch-tts-model.mjs` and `before-pack.cjs` (both deleted). Verify with `grep -in "tts-model\|before-pack\|kokoro\|tts-assets" scripts/CLAUDE.md` → no matches.

- [ ] **Step 5: `README.md`** — where the README claims voiceover runs on-device/offline, update it to say AI voiceover now uses OpenAI `gpt-4o-mini-tts` and **requires an OpenAI API key** (same BYO key as script-polish / doc-export / captions). Keep it consistent with how Plan 1 described captions requiring a key. (Leave the supported-content-language list and the output-language selector to Plan 3.)

- [ ] **Step 6: Verify + commit**

```bash
grep -rin "kokoro" CLAUDE.md electron/CLAUDE.md src/CLAUDE.md scripts/CLAUDE.md README.md
```
Expected: **no matches** (or only intentional historical mentions — there should be none).

```bash
git add CLAUDE.md electron/CLAUDE.md src/CLAUDE.md scripts/CLAUDE.md README.md
git commit -m "docs(tts): document cloud gpt-4o-mini-tts voiceover; drop Kokoro references"
```

---

## Final Verification (whole branch)

```bash
npm run lint && npx tsc --noEmit && npm run test && npx vite build
```

All must pass. `npm run test:browser` is optional here (we deleted the only Kokoro browser test; no new browser-tier code was added — the PCM converter is covered by jsdom unit tests). `npm run i18n:check` remains red only on the pre-existing, unrelated `timeline.json` keys.

**Smoke test (post-merge, needs a real key), in priority order:**
1. **`speed` acceptance** — generate a segment at speed ≠ 1.0 and confirm `gpt-4o-mini-tts` does not 400 on the `speed` field. If it does, drop `speed` from `TtsService` and steer via `instructions` (see Global Constraints).
2. Set an OpenAI key, enable voiceover, "Generate all" → audio plays in preview; export replaces audio.
3. Switch voices (e.g. `alloy` → `cedar`) → distinct output; regeneration works.
4. Open a **pre-Plan-2 project** with a saved Kokoro voice id → it loads, the voice resets to the default, and regeneration works.
5. No key set → segment shows an error (Plan 3 will route this to the key dialog).

## Carry-forwards to Plan 3

- `OpenAiTtsProvider.synthesize` throws on `no-key` (surfaced as a segment error). Plan 3's `useLocalization` must catch `no-key` and open `OpenAiKeyDialog` (same carry-forward noted for `whisperCloud` in Plan 1).
- The `tts` domain takes no `language` param — `gpt-4o-mini-tts` infers language from the input text. Plan 3 feeds it translated text; no `TtsService` change needed for language.
- Voiceover config still has no `instructions`/language field; if Plan 3 wants per-language voice steering, extend `TtsSynthesizeOptions` + the `tts` payload then.
```
