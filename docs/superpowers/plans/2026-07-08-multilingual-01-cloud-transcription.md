# Cloud Transcription Foundation — Implementation Plan (Plan 1 of 3)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the on-device Whisper caption pipeline with a cloud `whisper-1` pipeline (chunked audio → OpenAI → stitched word-timestamped segments), and remove `@xenova/transformers`.

**Architecture:** A new thin main-process `TranscriptionService` (mirrors `ScriptPolishService`: shared `OpenAiKeyStore`, injectable `fetchImpl`, `{ success, code }` results) POSTs WAV chunks to `whisper-1`. A new renderer `whisperCloudProvider` decodes audio (reusing `extractMono16kFromVideoUrl`), slices it into <25 MB WAV windows, calls the service per window through the native bridge, and stitches the results. The existing `TranscriptionProvider` seam means `useTranscript` and callers are unchanged.

**Tech Stack:** Electron 22.x/Node 22, React, TypeScript, native bridge (`native-bridge:invoke`), Vitest (jsdom + browser tiers), Biome.

**Part of:** `docs/superpowers/specs/2026-07-08-multilingual-openai-localization-design.md` (see it for the full pipeline). This plan delivers Step 1 (source transcription) on cloud and removes the local STT engine. Plans 2 (cloud TTS) and 3 (localization) follow.

## Global Constraints

- Node **22.x** / npm **10.x**; do not change engine pins.
- Renderer (`src/`) imports via the **`@/`** alias only; `electron/` uses **relative** imports and may import shared types from `src/`.
- STT model is **`whisper-1`** (only model returning word timestamps). Endpoint `https://api.openai.com/v1/audio/transcriptions`, `response_format: "verbose_json"`, `timestamp_granularities[]=word`.
- OpenAI upload limit is **25 MB** — audio MUST be chunked. WAV mono 16 kHz 16-bit ≈ 1.9 MB/min, so a **600 s** window is safely under the cap.
- Services use **constructor DI**, the shared **`OpenAiKeyStore`**, an **injectable `fetchImpl`**, and return a discriminated union `{ success: true, ... } | { success: false, code, message }` with a **`no-key`** code. Never send the key to the renderer.
- Never weaken `contextIsolation: true` / `nodeIntegration: false`.
- Tests co-located (`foo.ts` → `foo.test.ts`); real-Web-API code uses `*.browser.test.ts`. Mock OpenAI at the `fetchImpl` boundary — never hit the network in tests.
- Production logging uses `console.warn`/`error`/`info` only, tagged `[Component]` (terser drops `console.log`/`debug`).
- Gates before any commit that closes a task: `npm run lint && npx tsc --noEmit && npm run test` green. Husky runs `biome check` on commit — never `--no-verify`.

---

### Task 1: Extract caption types out of the to-be-deleted worker file

`CaptionSegment` and `CaptionTimestampGranularity` are defined in `src/lib/captioning/transcribe.ts`, which Task 9 deletes. Move the types to a stable module first so every consumer keeps compiling.

**Files:**
- Create: `src/lib/captioning/types.ts`
- Modify: `src/lib/captioning/transcribe.ts` (remove the type declarations, import them from `./types`)
- Modify: `src/lib/captioning/index.ts` (export the types from `./types`)

**Interfaces:**
- Produces: `CaptionSegment { startSec: number; endSec: number; text: string }`, `CaptionTimestampGranularity = "word" | "phrase"` — importable from `@/lib/captioning`.

- [ ] **Step 1: Create the types module**

```ts
// src/lib/captioning/types.ts
/** A single timed caption unit: one word (word granularity) or one phrase (phrase granularity). */
export interface CaptionSegment {
	startSec: number;
	endSec: number;
	text: string;
}

/** How caption layout should interpret `CaptionSegment` times. */
export type CaptionTimestampGranularity = "word" | "phrase";
```

- [ ] **Step 2: Point `transcribe.ts` at the new module**

In `src/lib/captioning/transcribe.ts`, delete the `export interface CaptionSegment { ... }` and `export type CaptionTimestampGranularity ...` declarations (lines ~3-9) and add at the top:

```ts
import type { CaptionSegment, CaptionTimestampGranularity } from "./types";
export type { CaptionSegment, CaptionTimestampGranularity } from "./types";
```

- [ ] **Step 3: Export from the barrel**

In `src/lib/captioning/index.ts`, add:

```ts
export type { CaptionSegment, CaptionTimestampGranularity } from "./types";
```

(Keep the existing `export type { ... } from "./transcribe"` line working — the re-export in Step 2 preserves it. If a duplicate-export lint error appears, remove the `CaptionSegment`/`CaptionTimestampGranularity` names from the `./transcribe` export list, leaving them sourced from `./types`.)

- [ ] **Step 4: Verify green**

Run: `npx tsc --noEmit && npm run test`
Expected: PASS (pure move — no behavior change).

- [ ] **Step 5: Commit**

```bash
git add src/lib/captioning/types.ts src/lib/captioning/transcribe.ts src/lib/captioning/index.ts
git commit -m "refactor(captioning): extract CaptionSegment types to stable module"
```

---

### Task 2: WAV encoder (pure)

**Files:**
- Create: `src/lib/audio/wavEncoding.ts`
- Test: `src/lib/audio/wavEncoding.test.ts`

**Interfaces:**
- Produces: `encodeWav16(samples: Float32Array, sampleRate: number): Uint8Array` — a complete 16-bit PCM mono WAV (44-byte header + data).

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/audio/wavEncoding.test.ts
import { describe, expect, it } from "vitest";
import { encodeWav16 } from "./wavEncoding";

describe("encodeWav16", () => {
	it("writes a RIFF/WAVE header sized for the samples", () => {
		const wav = encodeWav16(new Float32Array([0, 1, -1, 0.5]), 16_000);
		const text = (a: number, b: number) => String.fromCharCode(...wav.subarray(a, b));
		expect(text(0, 4)).toBe("RIFF");
		expect(text(8, 12)).toBe("WAVE");
		expect(text(36, 40)).toBe("data");
		// 44-byte header + 2 bytes per sample
		expect(wav.length).toBe(44 + 4 * 2);
		const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
		expect(view.getUint32(24, true)).toBe(16_000); // sample rate
		expect(view.getUint16(22, true)).toBe(1); // mono
		expect(view.getUint16(34, true)).toBe(16); // bits per sample
	});

	it("clamps out-of-range samples to the 16-bit range", () => {
		const wav = encodeWav16(new Float32Array([2, -2]), 8_000);
		const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
		expect(view.getInt16(44, true)).toBe(32767);
		expect(view.getInt16(46, true)).toBe(-32768);
	});
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/audio/wavEncoding.test.ts`
Expected: FAIL ("encodeWav16 is not a function" / module not found).

- [ ] **Step 3: Implement**

```ts
// src/lib/audio/wavEncoding.ts
/** Encode mono float samples as a 16-bit PCM WAV (Uint8Array). Values are clamped to [-1, 1]. */
export function encodeWav16(samples: Float32Array, sampleRate: number): Uint8Array {
	const bytesPerSample = 2;
	const dataBytes = samples.length * bytesPerSample;
	const buffer = new ArrayBuffer(44 + dataBytes);
	const view = new DataView(buffer);

	const writeString = (offset: number, str: string) => {
		for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
	};

	writeString(0, "RIFF");
	view.setUint32(4, 36 + dataBytes, true);
	writeString(8, "WAVE");
	writeString(12, "fmt ");
	view.setUint32(16, 16, true); // PCM chunk size
	view.setUint16(20, 1, true); // PCM format
	view.setUint16(22, 1, true); // mono
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * bytesPerSample, true); // byte rate
	view.setUint16(32, bytesPerSample, true); // block align
	view.setUint16(34, 16, true); // bits per sample
	writeString(36, "data");
	view.setUint32(40, dataBytes, true);

	let offset = 44;
	for (let i = 0; i < samples.length; i++) {
		const clamped = Math.max(-1, Math.min(1, samples[i]));
		view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
		offset += bytesPerSample;
	}

	return new Uint8Array(buffer);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/lib/audio/wavEncoding.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/audio/wavEncoding.ts src/lib/audio/wavEncoding.test.ts
git commit -m "feat(audio): add 16-bit PCM WAV encoder"
```

---

### Task 3: Audio windowing (pure)

**Files:**
- Create: `src/lib/audio/audioWindows.ts`
- Test: `src/lib/audio/audioWindows.test.ts`

**Interfaces:**
- Produces: `planAudioWindows(totalSamples: number, sampleRate: number, opts: { windowSec: number; overlapSec: number }): AudioWindow[]` where `AudioWindow { startSample: number; endSample: number; offsetSec: number }`. `endSample` is exclusive. Consecutive windows overlap by `overlapSec`. `offsetSec = startSample / sampleRate`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/audio/audioWindows.test.ts
import { describe, expect, it } from "vitest";
import { planAudioWindows } from "./audioWindows";

describe("planAudioWindows", () => {
	it("returns a single window when audio is shorter than one window", () => {
		const w = planAudioWindows(16_000 * 30, 16_000, { windowSec: 600, overlapSec: 5 });
		expect(w).toEqual([{ startSample: 0, endSample: 16_000 * 30, offsetSec: 0 }]);
	});

	it("advances by (window - overlap) and terminates when a window reaches the end", () => {
		const sr = 1_000;
		const w = planAudioWindows(2_500, sr, { windowSec: 1, overlapSec: 0.2 });
		// step = 800 samples; the window at 1600 already covers [1600, 2500], so the loop
		// stops there — no redundant tiny trailing window at 2400.
		expect(w.map((x) => x.startSample)).toEqual([0, 800, 1600]);
		expect(w[0]).toEqual({ startSample: 0, endSample: 1000, offsetSec: 0 });
		expect(w[1].offsetSec).toBeCloseTo(0.8, 5);
		expect(w[w.length - 1].endSample).toBe(2500); // last window covers the tail
	});
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/audio/audioWindows.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement**

```ts
// src/lib/audio/audioWindows.ts
export interface AudioWindow {
	/** Inclusive start sample index. */
	startSample: number;
	/** Exclusive end sample index (clamped to total). */
	endSample: number;
	/** Window start time in seconds (used to offset returned timestamps). */
	offsetSec: number;
}

/**
 * Split `totalSamples` into overlapping windows of `windowSec`, advancing by
 * `windowSec - overlapSec` each step. Overlap lets the stitcher dedupe words that
 * straddle a boundary. A single window is returned when the audio fits in one.
 */
export function planAudioWindows(
	totalSamples: number,
	sampleRate: number,
	opts: { windowSec: number; overlapSec: number },
): AudioWindow[] {
	const windowSamples = Math.floor(opts.windowSec * sampleRate);
	const stepSamples = Math.max(1, Math.floor((opts.windowSec - opts.overlapSec) * sampleRate));
	if (totalSamples <= windowSamples) {
		return [{ startSample: 0, endSample: totalSamples, offsetSec: 0 }];
	}
	const windows: AudioWindow[] = [];
	for (let start = 0; start < totalSamples; start += stepSamples) {
		windows.push({
			startSample: start,
			endSample: Math.min(totalSamples, start + windowSamples),
			offsetSec: start / sampleRate,
		});
		if (start + windowSamples >= totalSamples) break;
	}
	return windows;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/lib/audio/audioWindows.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/audio/audioWindows.ts src/lib/audio/audioWindows.test.ts
git commit -m "feat(audio): add overlapping audio-window planner"
```

---

### Task 4: Window stitching (pure)

**Files:**
- Create: `src/lib/transcription/stitchWindows.ts`
- Test: `src/lib/transcription/stitchWindows.test.ts`

**Interfaces:**
- Consumes: `CaptionSegment` from `@/lib/captioning` (Task 1). Each input window's segments already have **absolute** times (offset applied by the caller).
- Produces: `stitchWindowSegments(windows: { segments: CaptionSegment[]; offsetSec: number }[], opts: { overlapSec: number }): CaptionSegment[]` — concatenated, time-ordered, with duplicate words in the overlap region between windows removed (keep the earlier window's copy).

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/transcription/stitchWindows.test.ts
import { describe, expect, it } from "vitest";
import { stitchWindowSegments } from "./stitchWindows";

describe("stitchWindowSegments", () => {
	it("concatenates a single window unchanged", () => {
		const out = stitchWindowSegments(
			[{ offsetSec: 0, segments: [{ startSec: 0, endSec: 1, text: "hi" }] }],
			{ overlapSec: 5 },
		);
		expect(out).toEqual([{ startSec: 0, endSec: 1, text: "hi" }]);
	});

	it("drops the second window's words that fall inside the overlap region", () => {
		// Window 2 starts at offset 10, overlap 5 → overlap region [10, 15). The consumer offsets
		// each window's words to ABSOLUTE time, so window 2's words are all >= 10. Its first word
		// (10.1) is the same spoken word window 1 emitted at 9.9 — a near-duplicate to drop.
		const out = stitchWindowSegments(
			[
				{
					offsetSec: 0,
					segments: [
						{ startSec: 8.0, endSec: 8.5, text: "keep" },
						{ startSec: 9.9, endSec: 10.0, text: "overlap" },
					],
				},
				{
					offsetSec: 10,
					segments: [
						{ startSec: 10.1, endSec: 10.5, text: "overlap" }, // duplicate of window 1's tail
						{ startSec: 10.8, endSec: 11.3, text: "next" },
					],
				},
			],
			{ overlapSec: 5 },
		);
		expect(out.map((s) => s.text)).toEqual(["keep", "overlap", "next"]);
	});
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/transcription/stitchWindows.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement**

```ts
// src/lib/transcription/stitchWindows.ts
import type { CaptionSegment } from "@/lib/captioning";

/**
 * Merge per-window segments (already in absolute time) into one ordered list, removing
 * words the next window re-emits inside the shared overlap region `[offsetSec, offsetSec +
 * overlapSec)`. Because the caller offsets each window's words to absolute time, window N+1's
 * words all start at >= its offsetSec; a word is a duplicate when it starts inside that
 * window's overlap region AND a near-identical word already exists from the previous window.
 */
export function stitchWindowSegments(
	windows: { segments: CaptionSegment[]; offsetSec: number }[],
	opts: { overlapSec: number },
): CaptionSegment[] {
	const out: CaptionSegment[] = [];
	for (let i = 0; i < windows.length; i++) {
		const { segments, offsetSec } = windows[i];
		for (const seg of segments) {
			if (i > 0 && seg.startSec < offsetSec + opts.overlapSec) {
				// Inside the overlap region with the previous window — drop if a near-duplicate exists.
				const dup = out.some(
					(prev) => prev.text === seg.text && Math.abs(prev.startSec - seg.startSec) < 0.3,
				);
				if (dup) continue;
			}
			out.push(seg);
		}
	}
	out.sort((a, b) => a.startSec - b.startSec);
	return out;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/lib/transcription/stitchWindows.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/transcription/stitchWindows.ts src/lib/transcription/stitchWindows.test.ts
git commit -m "feat(transcription): add window-stitch with overlap dedupe"
```

---

### Task 5: `TranscriptionService` (main process, OpenAI whisper-1)

**Files:**
- Create: `electron/native-bridge/services/transcriptionService.ts`
- Test: `electron/native-bridge/services/transcriptionService.test.ts`
- Modify: `src/native/contracts.ts` (add result + word/segment types)

**Interfaces:**
- Consumes: `OpenAiKeyStore` (`electron/native-bridge/services/openAiKeyStore.ts`), its `readKey()`.
- Produces (in `src/native/contracts.ts`):
  ```ts
  export interface TranscriptionWord { word: string; start: number; end: number }
  export interface TranscriptionSegmentRaw { text: string; start: number; end: number }
  export type TranscriptionResult =
  	| { success: true; language?: string; words: TranscriptionWord[]; segments: TranscriptionSegmentRaw[] }
  	| { success: false; code: "no-key" | "api-error" | "invalid-response"; message: string };
  ```
- Produces: `class TranscriptionService` with `transcribeChunk(wav: ArrayBuffer, opts: { language?: string }): Promise<TranscriptionResult>`.

- [ ] **Step 1: Add contract types**

In `src/native/contracts.ts`, add the three exports from the Interfaces block above (place them near the `ScriptPolishResult` declarations for consistency).

- [ ] **Step 2: Write the failing test**

```ts
// electron/native-bridge/services/transcriptionService.test.ts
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
		expect(res).toEqual({ success: false, code: "api-error", message: expect.stringContaining("429") });
	});
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run electron/native-bridge/services/transcriptionService.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 4: Implement**

```ts
// electron/native-bridge/services/transcriptionService.ts
import type { TranscriptionResult } from "../../../src/native/contracts";
import type { OpenAiKeyStore } from "./openAiKeyStore";

const TRANSCRIPTION_MODEL = "whisper-1";
const OPENAI_URL = "https://api.openai.com/v1/audio/transcriptions";

interface TranscriptionServiceOptions {
	keyStore: Pick<OpenAiKeyStore, "readKey">;
	fetchImpl?: typeof fetch;
}

/** Main-process OpenAI whisper-1 call. BYO key from the shared store; renderer never sees it. */
export class TranscriptionService {
	private readonly keyStore: Pick<OpenAiKeyStore, "readKey">;
	private readonly fetchImpl: typeof fetch;

	constructor(options: TranscriptionServiceOptions) {
		this.keyStore = options.keyStore;
		this.fetchImpl = options.fetchImpl ?? fetch;
	}

	async transcribeChunk(
		wav: ArrayBuffer,
		opts: { language?: string },
	): Promise<TranscriptionResult> {
		const key = await this.keyStore.readKey();
		if (!key) return { success: false, code: "no-key", message: "No OpenAI API key set." };

		const form = new FormData();
		form.append("file", new Blob([wav], { type: "audio/wav" }), "audio.wav");
		form.append("model", TRANSCRIPTION_MODEL);
		form.append("response_format", "verbose_json");
		form.append("timestamp_granularities[]", "word");
		form.append("timestamp_granularities[]", "segment");
		if (opts.language) form.append("language", opts.language);

		let response: Response;
		try {
			response = await this.fetchImpl(OPENAI_URL, {
				method: "POST",
				headers: { Authorization: `Bearer ${key}` },
				body: form,
				signal: AbortSignal.timeout(120_000),
			});
		} catch (error) {
			return { success: false, code: "api-error", message: error instanceof Error ? error.message : String(error) };
		}

		if (!response.ok) {
			return { success: false, code: "api-error", message: `OpenAI request failed (${response.status}).` };
		}

		try {
			const body = (await response.json()) as {
				language?: string;
				words?: { word: string; start: number; end: number }[];
				segments?: { text: string; start: number; end: number }[];
			};
			return {
				success: true,
				language: body.language,
				words: body.words ?? [],
				segments: (body.segments ?? []).map((s) => ({ text: s.text, start: s.start, end: s.end })),
			};
		} catch (error) {
			return { success: false, code: "invalid-response", message: error instanceof Error ? error.message : String(error) };
		}
	}
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npx vitest run electron/native-bridge/services/transcriptionService.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add electron/native-bridge/services/transcriptionService.ts electron/native-bridge/services/transcriptionService.test.ts src/native/contracts.ts
git commit -m "feat(native-bridge): add TranscriptionService (whisper-1)"
```

---

### Task 6: Wire the `transcription` native-bridge domain

**Files:**
- Modify: `src/native/contracts.ts` (add request-union entry)
- Modify: `src/native/client.ts` (add `transcription` client)
- Modify: `electron/ipc/nativeBridge.ts` (instantiate service, add `case "transcription"`)

**Interfaces:**
- Consumes: `TranscriptionService` (Task 5), the shared `openAiKeyStore` already built in `registerNativeBridgeHandlers`.
- Produces: `nativeBridgeClient.transcription.transcribeChunk(wav: ArrayBuffer, opts: { language?: string }): Promise<TranscriptionResult>`.

- [ ] **Step 1: Add the request-union entry** in `src/native/contracts.ts` (alongside the other domains in the `NativeBridgeRequest` union):

```ts
	| {
			domain: "transcription";
			action: "transcribeChunk";
			payload: { wav: ArrayBuffer; language?: string };
			requestId?: string;
	  }
```

- [ ] **Step 2: Add the client** in `src/native/client.ts` — import `TranscriptionResult` in the top type import block, and add this domain to `nativeBridgeClient` (after `transcript`):

```ts
	transcription: {
		transcribeChunk: (wav: ArrayBuffer, opts: { language?: string }) =>
			requireNativeBridgeData<TranscriptionResult>({
				domain: "transcription",
				action: "transcribeChunk",
				payload: { wav, language: opts.language },
			}),
	},
```

- [ ] **Step 3: Register in transport** — in `electron/ipc/nativeBridge.ts`:

Add the import: `import { TranscriptionService } from "../native-bridge/services/transcriptionService";`

After `const docExportService = new DocExportService({ keyStore: openAiKeyStore });` add:

```ts
	const transcriptionService = new TranscriptionService({ keyStore: openAiKeyStore });
```

Add a new `case` in the domain switch (after the `transcript` case):

```ts
				case "transcription": {
					const action = request.action as string;
					switch (request.action) {
						case "transcribeChunk":
							return createSuccessResponse(
								requestId,
								await transcriptionService.transcribeChunk(
									request.payload.wav,
									{ language: request.payload.language },
								),
							);
						default:
							return createErrorResponse(
								requestId,
								"UNSUPPORTED_ACTION",
								`Unsupported transcription action: ${action}`,
							);
					}
				}
```

- [ ] **Step 4: Verify green**

Run: `npx tsc --noEmit && npm run lint`
Expected: PASS (types line up across contracts/client/transport).

- [ ] **Step 5: Commit**

```bash
git add src/native/contracts.ts src/native/client.ts electron/ipc/nativeBridge.ts
git commit -m "feat(native-bridge): wire transcription domain"
```

---

### Task 7: `whisperCloudProvider` (renderer orchestration)

**Files:**
- Create: `src/lib/transcription/providers/whisperCloud.ts`
- Test: `src/lib/transcription/providers/whisperCloud.test.ts`
- Modify: `src/lib/transcription/types.ts` (add `sourceLanguage?` to `TranscribeVideoResult`)

**Interfaces:**
- Consumes: `extractMono16kFromVideoUrl` from `@/lib/captioning`; `encodeWav16` (Task 2); `planAudioWindows` (Task 3); `stitchWindowSegments` (Task 4); `nativeBridgeClient.transcription.transcribeChunk` (Task 6).
- Produces: `whisperCloudProvider: TranscriptionProvider` with `id: "whisper-cloud"`, `model: "whisper-1"`; its `transcribe` returns `TranscribeVideoResult` including `sourceLanguage?`.

- [ ] **Step 1: Extend the result type** — in `src/lib/transcription/types.ts`, add `sourceLanguage?: string;` to `TranscribeVideoResult`.

- [ ] **Step 2: Write the failing test**

```ts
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
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run src/lib/transcription/providers/whisperCloud.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 4: Implement**

```ts
// src/lib/transcription/providers/whisperCloud.ts
import { planAudioWindows } from "@/lib/audio/audioWindows";
import { encodeWav16 } from "@/lib/audio/wavEncoding";
import { type CaptionSegment, extractMono16kFromVideoUrl } from "@/lib/captioning";
import { nativeBridgeClient } from "@/native/client";
import { stitchWindowSegments } from "../stitchWindows";
import {
	type TranscribeOptions,
	type TranscribeVideoResult,
	TranscriptionNoAudioError,
	type TranscriptionProvider,
} from "../types";

const MIN_SAMPLES = 800;
const SAMPLE_RATE = 16_000;
const WINDOW_SEC = 600; // ≈ 18 MB WAV — under the 25 MB cap
const OVERLAP_SEC = 5;

/** Cloud Whisper (OpenAI whisper-1) provider: decode → window → WAV → service → stitch. */
export const whisperCloudProvider: TranscriptionProvider = {
	id: "whisper-cloud",
	model: "whisper-1",

	async transcribe(videoUrl: string, opts: TranscribeOptions = {}): Promise<TranscribeVideoResult> {
		const { samples, truncated, durationSec } = await extractMono16kFromVideoUrl(videoUrl, {
			signal: opts.signal,
		});
		if (!Number.isFinite(durationSec) || durationSec <= 0 || samples.length < MIN_SAMPLES) {
			throw new TranscriptionNoAudioError();
		}

		const windows = planAudioWindows(samples.length, SAMPLE_RATE, {
			windowSec: WINDOW_SEC,
			overlapSec: OVERLAP_SEC,
		});
		const perWindow: { segments: CaptionSegment[]; offsetSec: number }[] = [];
		let language: string | undefined;

		for (const w of windows) {
			if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
			const wav = encodeWav16(samples.subarray(w.startSample, w.endSample), SAMPLE_RATE);
			const res = await nativeBridgeClient.transcription.transcribeChunk(
				wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength),
				{},
			);
			if (!res.success) throw new Error(`[whisperCloud] ${res.code}: ${res.message}`);
			language ??= res.language;
			perWindow.push({
				offsetSec: w.offsetSec,
				segments: res.words.map((word) => ({
					startSec: word.start + w.offsetSec,
					endSec: word.end + w.offsetSec,
					text: word.word,
				})),
			});
		}

		const segments = stitchWindowSegments(perWindow, { overlapSec: OVERLAP_SEC });
		return { segments, granularity: "word", audioDurationSec: durationSec, truncated, sourceLanguage: language };
	},
};
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npx vitest run src/lib/transcription/providers/whisperCloud.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/lib/transcription/providers/whisperCloud.ts src/lib/transcription/providers/whisperCloud.test.ts src/lib/transcription/types.ts
git commit -m "feat(transcription): add whisper-cloud provider"
```

---

### Task 8: Make cloud the active provider; persist source language; bump cache

**Files:**
- Modify: `src/lib/transcription/config.ts` (register + default to `whisperCloudProvider`)
- Modify: `src/lib/transcription/index.ts` (export `whisperCloudProvider`)
- Modify: `src/lib/transcription/types.ts` (bump `TRANSCRIPT_SCHEMA_VERSION` → 3; add `sourceLanguage?` to `Transcript`)
- Modify: `src/hooks/useTranscript.ts` (stamp `sourceLanguage` into the built transcript)

**Interfaces:**
- Consumes: `whisperCloudProvider` (Task 7).
- Produces: `getActiveProvider()` returns the cloud provider; cached `Transcript` gains `sourceLanguage?: string`.

- [ ] **Step 1: Register the provider** — in `src/lib/transcription/config.ts`, replace the `whisperLocalProvider` import/registration with:

```ts
import { whisperCloudProvider } from "./providers/whisperCloud";
import type { TranscriptionProvider } from "./types";

const PROVIDERS: Record<string, TranscriptionProvider> = {
	[whisperCloudProvider.id]: whisperCloudProvider,
};

export const DEFAULT_PROVIDER_ID = whisperCloudProvider.id;
```

(Leave `getActiveProvider` and `listProviderIds` unchanged.)

- [ ] **Step 2: Export from the barrel** — in `src/lib/transcription/index.ts`, replace the `whisperLocalProvider` export line with:

```ts
export { whisperCloudProvider } from "./providers/whisperCloud";
```

- [ ] **Step 3: Bump schema + extend `Transcript`** — in `src/lib/transcription/types.ts`:

```ts
export const TRANSCRIPT_SCHEMA_VERSION = 3;
```

Update the doc comment to note: "Bumped to 3: transcription moved to cloud whisper-1; on-device-model caches must regenerate." Add to the `Transcript` interface:

```ts
	/** BCP-47-ish language whisper-1 detected for the source audio (e.g. "english"). */
	sourceLanguage?: string;
```

- [ ] **Step 4: Stamp source language** — in `src/hooks/useTranscript.ts`, in the `built` object (after `truncated: result.truncated,`), add:

```ts
		sourceLanguage: result.sourceLanguage,
```

- [ ] **Step 5: Verify green**

Run: `npx tsc --noEmit && npm run test`
Expected: PASS. (The old `config.test.ts` asserting `whisper-base.en` will fail — fix it in Step 6.)

- [ ] **Step 6: Fix the provider config test** — in `src/lib/transcription/config.test.ts`, update the model assertion from `"whisper-base.en"` to `"whisper-1"` and the id to `"whisper-cloud"`. Re-run `npx vitest run src/lib/transcription/config.test.ts` → PASS.

- [ ] **Step 7: Commit**

```bash
git add src/lib/transcription/config.ts src/lib/transcription/config.test.ts src/lib/transcription/index.ts src/lib/transcription/types.ts src/hooks/useTranscript.ts
git commit -m "feat(transcription): switch default provider to cloud whisper-1; bump cache to v3"
```

---

### Task 9: Remove the on-device Whisper engine

**Files:**
- Delete: `src/lib/captioning/transcribe.worker.ts`, `src/lib/captioning/transcribeCore.ts`, `src/lib/transcription/providers/whisperLocal.ts`, `src/lib/transcription/providers/whisperLocal.test.ts` (if present), `scripts/fetch-caption-model.mjs`
- Modify: `src/lib/captioning/transcribe.ts` (drop the worker-invoking `transcribeMono16kToSegments`; keep `CaptionSegment` re-export + any pure helpers still used)
- Modify: `src/lib/captioning/index.ts` (drop `transcribeMono16kToSegments` export)
- Modify: `package.json` (remove `@xenova/transformers` dependency)
- Modify: `scripts/before-pack.cjs` (remove the caption-model fetch step)

**Interfaces:**
- Produces: no runtime API change — the cloud provider (Task 7) already supplies transcription.

- [ ] **Step 1: Find every consumer of the code being removed**

Run: `grep -rn "transcribeMono16kToSegments\|transcribe.worker\|transcribeCore\|whisperLocal\|@xenova/transformers\|fetch-caption-model" src electron scripts vite.config.ts package.json | cat`
Expected: hits only in the files listed above plus `vite.config.ts` (transformers alias/worker config — leave those for Plan 2, which removes the remaining `@huggingface/transformers` usage from Kokoro). Note any unexpected consumer and stop to reassess.

- [ ] **Step 2: Delete the files**

```bash
git rm src/lib/captioning/transcribe.worker.ts src/lib/captioning/transcribeCore.ts src/lib/transcription/providers/whisperLocal.ts scripts/fetch-caption-model.mjs
git rm --ignore-unmatch src/lib/transcription/providers/whisperLocal.test.ts
```

- [ ] **Step 3: Trim `transcribe.ts` and the barrel**

In `src/lib/captioning/transcribe.ts`, remove `transcribeMono16kToSegments` and the worker message plumbing; keep only the `CaptionSegment` / `CaptionTimestampGranularity` re-export (from Task 1) and any pure exports still imported elsewhere (verify against Step 1's grep). In `src/lib/captioning/index.ts`, remove the `export { transcribeMono16kToSegments } from "./transcribe";` line. If `transcribe.ts` ends up holding only re-exports, keep it as-is (the barrel depends on it).

- [ ] **Step 4: Remove the dependency + build step**

- In `package.json`, delete the `"@xenova/transformers": "..."` line from `dependencies`.
- In `scripts/before-pack.cjs`, remove the call that runs `fetch-caption-model.mjs` (leave the TTS-model fetch untouched — Plan 2 removes it).
- Delete any bundled caption assets: `git rm -r --ignore-unmatch caption-assets`
- Run `npm install` to update the lockfile.

- [ ] **Step 5: Verify green (full gates)**

Run: `npm run lint && npx tsc --noEmit && npm run test`
Expected: PASS. If `tsc` reports a dangling import of a removed symbol, fix that consumer (should have surfaced in Step 1).

- [ ] **Step 6: Verify the renderer still builds without transformers**

Run: `npx vite build`
Expected: build completes. (The `vite.config.ts` transformers stub aliases are now unused but harmless; Plan 2 removes them after Kokoro is gone.)

- [ ] **Step 7: Commit**

```bash
git add -A
git commit -m "chore(captioning): remove on-device Whisper engine and @xenova/transformers"
```

---

### Task 10: Docs + final verification

**Files:**
- Modify: `src/CLAUDE.md` (captioning/transcription now cloud), root `CLAUDE.md` (native-bridge domains list + on-device gotcha note), `electron/CLAUDE.md` (register `transcription` domain)
- Modify: `README.md` (captions now require an OpenAI key)

- [ ] **Step 1: Update folder docs**

- `electron/CLAUDE.md`: add `transcription` to the native-bridge "Current domains" list (`services/transcriptionService.ts` — main-process whisper-1 call, shares `OpenAiKeyStore`).
- `src/CLAUDE.md`: update the `transcription`/`captioning` bullet — transcription is now cloud whisper-1 via the native bridge; captioning no longer runs `@xenova/transformers` (that removal is complete for STT; note the Vite stubs remain until Plan 2 removes Kokoro).
- Root `CLAUDE.md`: in "On-device captioning gotcha (Vite)", add a note that STT is now cloud; the stubs remain only for Kokoro until Plan 2.

- [ ] **Step 2: Update README**

In the captions/features section, state that automatic captions now require an OpenAI API key (transcription runs on OpenAI `whisper-1`). Remove any "captions run entirely on-device" claim.

- [ ] **Step 3: Full gate + i18n check**

Run: `npm run lint && npx tsc --noEmit && npm run test && npm run i18n:check`
Expected: all PASS (no user-facing strings changed in this plan, so `i18n:check` is a safety net).

- [ ] **Step 4: Commit**

```bash
git add -A
git commit -m "docs: reflect cloud transcription (whisper-1) and key requirement"
```

---

## Self-Review

**Spec coverage (Plan 1 slice):**
- Cloud STT via whisper-1 with word timestamps → Tasks 5–8. ✅
- 25 MB chunking → Tasks 2–4, 7. ✅
- Shared `OpenAiKeyStore` + `no-key`/`api-error`/`invalid-response` codes → Task 5. ✅
- Source language capture (feeds Plan 3's "L == source" skip) → Tasks 7–8. ✅
- Cache invalidation for the engine swap → Task 8 (schema v3 + model-string change). ✅
- Remove local Whisper + `@xenova/transformers` → Task 9. ✅
- Docs/positioning (captions now key-gated) → Task 10. ✅
- Deferred to later plans (intentional): Vite transformers-stub removal + `before-pack` TTS step + Kokoro (Plan 2); translation, dub, doc language, selector UI, i18n strings (Plan 3).

**Placeholder scan:** none — every code step contains full code; every run step has an expected result.

**Type consistency:** `TranscriptionResult` / `TranscriptionWord` / `TranscriptionSegmentRaw` defined in Task 5 and consumed identically in Tasks 6–7; `whisperCloudProvider` (`id: "whisper-cloud"`, `model: "whisper-1"`) matches the Task 8 config test; `CaptionSegment` sourced from `@/lib/captioning` throughout; `sourceLanguage?` added to both `TranscribeVideoResult` (Task 7) and `Transcript` (Task 8) and stamped in `useTranscript` (Task 8).

**Known assumptions to confirm during execution (explicit, not placeholders):**
- whisper-1 `verbose_json` returns `words: [{ word, start, end }]` and `segments: [{ text, start, end }]` — per the OpenAI STT guide; Task 5's test encodes this shape. If field names differ at runtime, adjust the mapping in `TranscriptionService` only.
- `trimRegions` are applied downstream at layout/playback time; the cloud provider transcribes full audio (whisper-1 is robust to silence), unlike the old provider's leading-silence trim. Confirm captions still align after trims during the Task 10 smoke check; if a regression appears, port `trimLeadingSilenceMono16k` into the provider before Step 7 of Task 9.
