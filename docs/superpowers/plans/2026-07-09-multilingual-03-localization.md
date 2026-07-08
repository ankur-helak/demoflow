# Multilingual Localization (translation + dub captions + doc language + output-language selector) — Implementation Plan (Plan 3 of 3)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn a recorded video's voiceover, captions, and exported doc into a chosen target language — pick an "Output language" and one click translates the script, re-dubs it with cloud TTS, re-aligns captions from the dub with word-level timing, and (on doc export) writes the walkthrough in that language.

**Architecture:** A new main-process `TranslationService` (`gpt-4o-mini`, a near-clone of `ScriptPolishService`) translates the voiceover segments id-for-id. A renderer `useLocalization` hook orchestrates the sequence: seed script from the (cached) source transcript → translate → synthesize each segment with the existing cloud TTS provider (cache-aware) → re-transcribe each dub clip with `whisper-1` (target language) for exact caption timing → write the script and captions into editor state. Doc export gains a `language` param (system-prompt line + model-provided localized headings + `<html lang>`/`dir`). A project-wide `outputLanguage` field in editor state, driven by a selector in the editor header, ties it together. Everything runs on the existing BYO OpenAI key via the native bridge; the key never leaves the main process.

**Tech Stack:** Electron main + preload (TypeScript, relative imports), React renderer (`@/*` alias), native bridge (`native-bridge:invoke`), Vitest (jsdom unit tier), OpenAI `gpt-4o-mini` (translation/doc) + `whisper-1` (dub captions) + `gpt-4o-mini-tts` (dub), Biome.

**Part of:** `docs/superpowers/specs/2026-07-08-multilingual-openai-localization-design.md` — the full pipeline. Plan 1 delivered cloud transcription (`whisper-1`, `TranscriptionService`, `transcription` domain, `whisperCloudProvider`, `encodeWav16`/`planAudioWindows`/`stitchWindowSegments`, `Transcript.sourceLanguage`). Plan 2 delivered cloud TTS (`gpt-4o-mini-tts`, `TtsService`, `tts` domain, `OpenAiTtsProvider`, 13 OpenAI voices) and removed Kokoro. This plan (3) delivers Steps 2, 4, 5 of the spec (translation, dub captions, doc language) plus the output-language selector, orchestration, and i18n.

## Global Constraints

- Node **22.x** / npm **10.x**; do not change engine pins. Renderer (`src/`) imports via the **`@/`** alias only; `electron/` uses **relative** imports and may import shared types from `src/`.
- **Cloud-only, key in main only.** Translation = `gpt-4o-mini` via `POST https://api.openai.com/v1/chat/completions`. Dub captions reuse the existing `transcription` domain (`whisper-1`). The BYO key is read from the shared `OpenAiKeyStore` **in the main process**; it must never reach the renderer. Reuse the existing `openAiKeyStore` instance in `electron/ipc/nativeBridge.ts` — do not create a new key store.
- **Result shape.** Every service/contract result is a discriminated union: `{ success: true, ... } | { success: false; code: "no-key" | "api-error" | "invalid-response"; message: string }`.
- **`no-key` routes to the key dialog.** `useLocalization` must catch a `no-key` result (from translation) or a thrown "No OpenAI API key set." (from the TTS provider) and call its `onNoKey` callback so the caller opens `OpenAiKeyDialog` — never surface a raw error for the missing-key case. (Carry-forward from Plans 1 & 2.)
- **Content language ≠ UI locale.** The 15 supported **content** languages live in a new `src/lib/localization/languages.ts` table, independent of the app's 13 **UI** locales. Persisted/`<html lang>` value is the language `code`; the LLM prompt uses `englishName`; the selector shows `nativeName`; `whisper-1` gets `whisperCode` (ISO-639-1); Arabic (`ar`) is the one `rtl: true` entry. The 15 codes: `en, es, zh, hi, pt-BR, fr, de, ja, ar, ru, it, ko, id, tr, vi`. The sentinel `SOURCE_LANGUAGE_CODE = "source"` means "Original (source language)" — no localization.
- **Audio invariant unchanged.** The voiceover pipeline consumes mono `Float32Array` PCM @ 24000 Hz. `whisper-1` accepts a WAV at any sample rate (`encodeWav16` writes the rate into the header), so dub clips are wrapped and transcribed directly — each clip is short (one sentence-ish), well under the 25 MB cap, so no windowing.
- **Reuse, don't reinvent.** Captions from `whisper-1` word segments → `AnnotationRegion[]` MUST go through the existing `captionSegmentsToAnnotationRegions` (`src/lib/captioning/annotationsFromCaptions.ts`). WAV wrapping MUST use `encodeWav16` (`src/lib/audio/wavEncoding.ts`). Segmentation MUST use `segmentTranscript` (`src/lib/voiceover/segmentation.ts`).
- **Do NOT bump `PROJECT_VERSION`** (stays `4`). `normalizeProjectEditor` defaults a missing `outputLanguage` to `"source"`, so old projects load unchanged.
- **i18n.** Any new user-facing string goes in **all 13** locale files under `src/i18n/locales/<locale>/editor.json` with key parity (English value is acceptable in non-`en` locales per repo convention; real translation is preferred). No `electron/i18n.ts` change (it only carries `common`/`dialogs`). Note: `npm run i18n:check` is **already red** on pre-existing unrelated keys (`timeline.json` `autoZoom`/`autoFocus`; `dialogs.json` `unsavedChanges.*`) — this plan must not add **new** mismatches for its own keys, but need not fix the pre-existing ones.
- Never weaken `contextIsolation: true` / `nodeIntegration: false`.
- Tests co-located (`foo.ts` → `foo.test.ts`). Mock OpenAI / the native bridge at the `fetchImpl` / `nativeBridgeClient` boundary — never hit the network. Production logging uses `console.warn`/`error`/`info` only, tagged `[Component]`.
- **Gates before any commit that closes a task:** `npx tsc --noEmit` + the task's targeted `npx vitest run` green. **Final gate:** `npm run lint && npx tsc --noEmit && npm run test && npx vite build`. Husky runs `biome check` on commit — never `--no-verify`.

## v1 behavior decisions (locked; document these, don't re-litigate)

- **One-click "Localize."** The header selector sets `outputLanguage` (cheap, persisted, no API calls). A separate **Localize** button (shown when `outputLanguage !== "source"`) runs the pipeline. This gives the "several API calls" an explicit intent gate.
- **Translation replaces the voiceover script text in place** (id-preserving), seeding from the source transcript first if the script is empty. Hand-edited source text is translated (not discarded); switching languages re-translates the current script. Losslessly restoring the original source script is out of scope for v1 (the existing "Reset script" reseeds from the transcript).
- **Dub captions win over script-linked captions for localized content.** The existing `captionsLinked` path (even-distribution `captionRegionsFromScript`) is disabled when `outputLanguage !== "source"`, so the whisper-aligned dub captions render directly.
- **Doc headings come from the model** (localized), not a hardcoded per-language table — the three structural headings are returned in the generated doc and fall back to English when absent.

---

## File Structure

**New**
- `src/lib/localization/languages.ts` (+ `.test.ts`) — the 15-language table + helpers.
- `electron/native-bridge/services/translationService.ts` (+ `.test.ts`) — main-process `gpt-4o-mini` translation.
- `src/native/client.translation.test.ts` — client-facade test for the `translation` domain.
- `src/components/video-editor/OutputLanguageSelect.tsx` (+ `.test.tsx`) — header selector.
- `src/lib/voiceover/synthesizeClip.ts` (+ `.test.ts`) — cache-aware single-clip synth (shared by `useLocalization`).
- `src/lib/localization/dubCaptions.ts` (+ `.test.ts`) — dub audio → whisper → `AnnotationRegion[]`.
- `src/hooks/useLocalization.ts` (+ `.test.ts`) — the orchestration hook.
- `docs/architecture/localization.md` — pipeline note.

**Modified**
- `src/native/contracts.ts` — `TranslationResult`, `translation` request member, `DocExportGeneratedDoc.headings`, `docExport.generate` `language`.
- `src/native/client.ts` — `translation` facade; `docExport.generate` `language`.
- `electron/ipc/nativeBridge.ts` — construct `TranslationService`; `translation` dispatch; pass `language` to `docExportService.generate`.
- `electron/native-bridge/services/docExportService.ts` (+ `.test.ts`) — `language` param + prompt + headings.
- `src/lib/docExport/renderHtml.ts` (+ `.test.ts`), `src/lib/docExport/validateDoc.ts` (+ `.test.ts`) — lang/dir/localized headings.
- `src/hooks/useDocExport.ts` (+ `.test.ts`) — language wiring.
- `src/hooks/useEditorHistory.ts` — `outputLanguage` field.
- `src/components/video-editor/projectPersistence.ts` (+ `.test.ts`) — persist `outputLanguage`.
- `src/hooks/useVoiceover.ts` (+ `.test.ts`) — `ensureClips`.
- `src/components/video-editor/VideoEditor.tsx` — header selector + Localize button, `useLocalization` wiring, `captionsLinked` gate, `useDocExport`/`useVoiceover` wiring.
- `src/i18n/locales/*/editor.json` (13 files) — `localization.*` strings.
- `CLAUDE.md`, `electron/CLAUDE.md`, `src/CLAUDE.md`, `README.md` — docs.

---

### Task 1: Localization language table (pure)

**Files:**
- Create: `src/lib/localization/languages.ts`
- Test: `src/lib/localization/languages.test.ts`

**Interfaces:**
- Produces: `LocalizationLanguage { code; englishName; nativeName; whisperCode; rtl }`, `LOCALIZATION_LANGUAGES: LocalizationLanguage[]` (15), `SOURCE_LANGUAGE_CODE = "source"`, `getLocalizationLanguage(code): LocalizationLanguage | undefined`, `isSourceLanguage(code): boolean`. Consumed by Tasks 5, 7, 11.

- [ ] **Step 1: Write the failing test** — `src/lib/localization/languages.test.ts`

```ts
import { describe, expect, it } from "vitest";
import {
	getLocalizationLanguage,
	isSourceLanguage,
	LOCALIZATION_LANGUAGES,
	SOURCE_LANGUAGE_CODE,
} from "./languages";

describe("localization languages", () => {
	it("lists the 15 supported content languages with unique codes", () => {
		expect(LOCALIZATION_LANGUAGES).toHaveLength(15);
		const codes = LOCALIZATION_LANGUAGES.map((l) => l.code);
		expect(new Set(codes).size).toBe(15);
		expect(codes).toEqual([
			"en", "es", "zh", "hi", "pt-BR", "fr", "de", "ja", "ar", "ru", "it", "ko", "id", "tr", "vi",
		]);
	});

	it("gives every language a non-empty english/native name and a whisper code", () => {
		for (const l of LOCALIZATION_LANGUAGES) {
			expect(l.englishName.length).toBeGreaterThan(0);
			expect(l.nativeName.length).toBeGreaterThan(0);
			expect(l.whisperCode).toMatch(/^[a-z]{2}$/);
		}
	});

	it("marks only Arabic as right-to-left", () => {
		expect(LOCALIZATION_LANGUAGES.filter((l) => l.rtl).map((l) => l.code)).toEqual(["ar"]);
	});

	it("looks up by code and recognizes the source sentinel", () => {
		expect(getLocalizationLanguage("pt-BR")?.whisperCode).toBe("pt");
		expect(getLocalizationLanguage("nope")).toBeUndefined();
		expect(isSourceLanguage(SOURCE_LANGUAGE_CODE)).toBe(true);
		expect(isSourceLanguage("en")).toBe(false);
	});
});
```

- [ ] **Step 2: Run it, verify it fails**

Run: `npx vitest run src/lib/localization/languages.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement** — `src/lib/localization/languages.ts`

```ts
/** A supported output (content) language. Independent of the app's UI locales. */
export interface LocalizationLanguage {
	/** Stored value + doc `<html lang>` (BCP-47-ish, e.g. "pt-BR", "zh"). */
	code: string;
	/** English display + LLM prompt target (e.g. "Portuguese (Brazil)"). */
	englishName: string;
	/** Selector display in the language's own script (e.g. "Português (Brasil)"). */
	nativeName: string;
	/** ISO-639-1 code for the whisper-1 `language` param (e.g. "pt", "zh"). */
	whisperCode: string;
	/** Right-to-left script (Arabic). Drives the doc `dir` attribute. */
	rtl: boolean;
}

/** Sentinel `outputLanguage` value: "Original (source language)" — localization disabled. */
export const SOURCE_LANGUAGE_CODE = "source";

/**
 * The initial 15 supported content languages (spec §"Initial supported languages"). Chosen by
 * global reach + SaaS relevance; all supported by whisper-1 / gpt-4o-mini-tts / gpt-4o-mini.
 * The engine supports ~57; this curated list can grow.
 */
export const LOCALIZATION_LANGUAGES: LocalizationLanguage[] = [
	{ code: "en", englishName: "English", nativeName: "English", whisperCode: "en", rtl: false },
	{ code: "es", englishName: "Spanish", nativeName: "Español", whisperCode: "es", rtl: false },
	{ code: "zh", englishName: "Chinese (Simplified)", nativeName: "中文（简体）", whisperCode: "zh", rtl: false },
	{ code: "hi", englishName: "Hindi", nativeName: "हिन्दी", whisperCode: "hi", rtl: false },
	{ code: "pt-BR", englishName: "Portuguese (Brazil)", nativeName: "Português (Brasil)", whisperCode: "pt", rtl: false },
	{ code: "fr", englishName: "French", nativeName: "Français", whisperCode: "fr", rtl: false },
	{ code: "de", englishName: "German", nativeName: "Deutsch", whisperCode: "de", rtl: false },
	{ code: "ja", englishName: "Japanese", nativeName: "日本語", whisperCode: "ja", rtl: false },
	{ code: "ar", englishName: "Arabic", nativeName: "العربية", whisperCode: "ar", rtl: true },
	{ code: "ru", englishName: "Russian", nativeName: "Русский", whisperCode: "ru", rtl: false },
	{ code: "it", englishName: "Italian", nativeName: "Italiano", whisperCode: "it", rtl: false },
	{ code: "ko", englishName: "Korean", nativeName: "한국어", whisperCode: "ko", rtl: false },
	{ code: "id", englishName: "Indonesian", nativeName: "Bahasa Indonesia", whisperCode: "id", rtl: false },
	{ code: "tr", englishName: "Turkish", nativeName: "Türkçe", whisperCode: "tr", rtl: false },
	{ code: "vi", englishName: "Vietnamese", nativeName: "Tiếng Việt", whisperCode: "vi", rtl: false },
];

/** Look up a supported language by its `code`. Returns undefined for unknown/source codes. */
export function getLocalizationLanguage(code: string): LocalizationLanguage | undefined {
	return LOCALIZATION_LANGUAGES.find((l) => l.code === code);
}

/** True when `code` is the "Original (source language)" sentinel. */
export function isSourceLanguage(code: string): boolean {
	return code === SOURCE_LANGUAGE_CODE;
}
```

- [ ] **Step 4: Run tests, verify pass**

Run: `npx vitest run src/lib/localization/languages.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/localization/languages.ts src/lib/localization/languages.test.ts
git commit -m "feat(localization): add supported content-language table"
```

---

### Task 2: `TranslationService` (main process, gpt-4o-mini) + contract type

**Files:**
- Modify: `src/native/contracts.ts` (add `TranslationResult` immediately after the `TtsAudioResult` union, ~line 163)
- Create: `electron/native-bridge/services/translationService.ts`
- Test: `electron/native-bridge/services/translationService.test.ts`

**Interfaces:**
- Produces (contracts): `export type TranslationResult = { success: true; results: { id: string; text: string }[] } | { success: false; code: "no-key" | "api-error" | "invalid-response"; message: string };`
- Produces: `class TranslationService { translate(segments: { id: string; text: string }[], opts: { targetLanguage: string }): Promise<TranslationResult> }`. Consumed by Tasks 3 (wiring) and 11 (via the client).
- Consumes: `OpenAiKeyStore` (`Pick<OpenAiKeyStore, "readKey">`), pattern from `scriptPolishService.ts` / `ttsService.ts`.

- [ ] **Step 1: Add the contract type** — in `src/native/contracts.ts`, immediately after the `TtsAudioResult` union (ends ~line 163), add:

```ts
export type TranslationResult =
	| { success: true; results: { id: string; text: string }[] }
	| { success: false; code: "no-key" | "api-error" | "invalid-response"; message: string };
```

- [ ] **Step 2: Write the failing test** — `electron/native-bridge/services/translationService.test.ts`

```ts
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
	return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }), {
		status: 200,
	});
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
		const fetchImpl = vi.fn(
			async () => completion({ results: [{ id: "a", text: "Hola" }] }),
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
		const fetchImpl = vi.fn(
			async () => completion({ nope: true }),
		) as unknown as typeof fetch;
		const { svc, keyStore } = makeService(fetchImpl);
		await keyStore.setKey("sk-test");
		const res = await svc.translate([{ id: "a", text: "Hi" }], { targetLanguage: "German" });
		expect(res.success).toBe(false);
		if (!res.success) expect(res.code).toBe("invalid-response");
	});
});
```

- [ ] **Step 3: Run it, verify it fails**

Run: `npx vitest run electron/native-bridge/services/translationService.test.ts`
Expected: FAIL — `TranslationService` not defined.

- [ ] **Step 4: Implement** — `electron/native-bridge/services/translationService.ts`

```ts
import type { TranslationResult } from "../../../src/native/contracts";
import type { OpenAiKeyStore } from "./openAiKeyStore";

const TRANSLATION_MODEL = "gpt-4o-mini";
const OPENAI_URL = "https://api.openai.com/v1/chat/completions";

interface TranslationServiceOptions {
	keyStore: Pick<OpenAiKeyStore, "readKey">;
	fetchImpl?: typeof fetch;
}

/**
 * Main-process OpenAI translation. Translates voiceover script segments id-for-id into the
 * target language. BYO key from the shared store; the renderer never sees it.
 */
export class TranslationService {
	private readonly keyStore: Pick<OpenAiKeyStore, "readKey">;
	private readonly fetchImpl: typeof fetch;

	constructor(options: TranslationServiceOptions) {
		this.keyStore = options.keyStore;
		this.fetchImpl = options.fetchImpl ?? fetch;
	}

	async translate(
		segments: { id: string; text: string }[],
		opts: { targetLanguage: string },
	): Promise<TranslationResult> {
		const key = await this.keyStore.readKey();
		if (!key) return { success: false, code: "no-key", message: "No OpenAI API key set." };

		const system = [
			`You are a professional subtitle translator. Translate each segment's text into ${opts.targetLanguage}.`,
			"Preserve meaning and keep each translation close in spoken length to the original so timing still fits.",
			"Do not add commentary or transliteration. Keep proper nouns and product/UI names as-is when there is no established translation.",
			'Return ONLY JSON: {"results":[{"id":string,"text":string}]} with exactly one entry per input id, ids unchanged. Do not merge, split, add, or drop segments.',
		].join(" ");
		const user = JSON.stringify({ segments });

		let response: Response;
		try {
			response = await this.fetchImpl(OPENAI_URL, {
				method: "POST",
				headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
				body: JSON.stringify({
					model: TRANSLATION_MODEL,
					response_format: { type: "json_object" },
					messages: [
						{ role: "system", content: system },
						{ role: "user", content: user },
					],
				}),
				signal: AbortSignal.timeout(60_000),
			});
		} catch (error) {
			return {
				success: false,
				code: "api-error",
				message: error instanceof Error ? error.message : String(error),
			};
		}

		if (!response.ok) {
			let detail = "";
			try {
				detail = await response.text();
			} catch {
				// body already consumed / unavailable
			}
			return {
				success: false,
				code: "api-error",
				message: `OpenAI request failed (${response.status}). ${detail}`.trim(),
			};
		}

		try {
			const body = (await response.json()) as { choices?: { message?: { content?: string } }[] };
			const content = body.choices?.[0]?.message?.content;
			if (!content)
				return { success: false, code: "invalid-response", message: "Empty completion." };
			const parsed = JSON.parse(content) as { results?: { id: string; text: string }[] };
			if (!Array.isArray(parsed.results)) {
				return {
					success: false,
					code: "invalid-response",
					message: "No results array in completion.",
				};
			}
			return { success: true, results: parsed.results };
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

Run: `npx vitest run electron/native-bridge/services/translationService.test.ts`
Expected: PASS (5/5).

- [ ] **Step 6: Commit**

```bash
git add src/native/contracts.ts electron/native-bridge/services/translationService.ts electron/native-bridge/services/translationService.test.ts
git commit -m "feat(translation): add main-process gpt-4o-mini translation service"
```

---

### Task 3: Wire the `translation` native-bridge domain

**Files:**
- Modify: `src/native/contracts.ts` (append a `translation` member to the `NativeBridgeRequest` union, after the `tts` member ~line 418)
- Modify: `src/native/client.ts` (import `TranslationResult`; add a `translation` facade after `tts` ~line 178)
- Modify: `electron/ipc/nativeBridge.ts` (import + construct `TranslationService`; add a `case "translation"` after `case "tts"` ~line 408)
- Test: `src/native/client.translation.test.ts`

**Interfaces:**
- Consumes: `TranslationService` + `TranslationResult` (Task 2).
- Produces: `nativeBridgeClient.translation.translate(segments: { id: string; text: string }[], opts: { targetLanguage: string }): Promise<TranslationResult>`. Consumed by Task 11.

- [ ] **Step 1: Add the request-union member** — in `src/native/contracts.ts`, the `NativeBridgeRequest` union currently ends with the `tts`/`synthesize` member (terminated by `;`). Change that member's terminating `;` to `` and append (so the new member is last and terminates the union):

```ts
	| {
			domain: "translation";
			action: "translate";
			payload: { segments: { id: string; text: string }[]; targetLanguage: string };
			requestId?: string;
	  };
```

- [ ] **Step 2: Add the client facade** — in `src/native/client.ts`:
  1. Add `type TranslationResult,` to the import block from `./contracts` (keep the ordering consistent with the file).
  2. Insert a `translation` facade right after the `tts: { ... },` block (~line 178):

```ts
	translation: {
		translate: (segments: { id: string; text: string }[], opts: { targetLanguage: string }) =>
			requireNativeBridgeData<TranslationResult>({
				domain: "translation",
				action: "translate",
				payload: { segments, targetLanguage: opts.targetLanguage },
			}),
	},
```

- [ ] **Step 3: Wire the main-process dispatch** — in `electron/ipc/nativeBridge.ts`:
  1. Add the import next to the other service imports:

```ts
import { TranslationService } from "../native-bridge/services/translationService";
```

  2. Construct it next to `ttsService` (~line 144), reusing the shared key store:

```ts
	const translationService = new TranslationService({ keyStore: openAiKeyStore });
```

  3. Add a dispatch case after the `case "tts": { ... }` block (before the final `default:`, ~line 408):

```ts
				case "translation": {
					const action = request.action as string;
					switch (request.action) {
						case "translate":
							return createSuccessResponse(
								requestId,
								await translationService.translate(request.payload.segments, {
									targetLanguage: request.payload.targetLanguage,
								}),
							);
						default:
							return createErrorResponse(
								requestId,
								"UNSUPPORTED_ACTION",
								`Unsupported translation action: ${action}`,
							);
					}
				}
```

- [ ] **Step 4: Write the client test** — `src/native/client.translation.test.ts`

```ts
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
		expect(req.payload).toEqual({ segments: [{ id: "a", text: "Hello" }], targetLanguage: "Spanish" });
	});
});
```

- [ ] **Step 5: Verify — type-check + targeted test**

Run: `npx tsc --noEmit && npx vitest run src/native/client.translation.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/native/contracts.ts src/native/client.ts electron/ipc/nativeBridge.ts src/native/client.translation.test.ts
git commit -m "feat(translation): wire translation native-bridge domain"
```

---

### Task 4: Persist an `outputLanguage` editor-state field

**Files:**
- Modify: `src/hooks/useEditorHistory.ts` (add `outputLanguage` to `EditorState` + `INITIAL_EDITOR_STATE`)
- Modify: `src/components/video-editor/projectPersistence.ts` (add to `ProjectEditorState` + `normalizeProjectEditor`)
- Modify: `src/components/video-editor/VideoEditor.tsx` (destructure it; include in the `saveProject` editorState object)
- Test: `src/components/video-editor/projectPersistence.test.ts`

**Interfaces:**
- Consumes: `SOURCE_LANGUAGE_CODE` (Task 1).
- Produces: `EditorState.outputLanguage: string` (default `"source"`), persisted round-trip. Consumed by Tasks 5, 7, 11.

- [ ] **Step 1: Extend `EditorState`** — in `src/hooks/useEditorHistory.ts`:
  - Add the import: `import { SOURCE_LANGUAGE_CODE } from "@/lib/localization/languages";`
  - In the `EditorState` interface (after `captions: CaptionSettings;`), add:

```ts
	/** Project-wide output/content language for localization; "source" = Original. */
	outputLanguage: string;
```

  - In `INITIAL_EDITOR_STATE` (after `captions: DEFAULT_CAPTION_SETTINGS,`), add:

```ts
	outputLanguage: SOURCE_LANGUAGE_CODE,
```

- [ ] **Step 2: Extend persistence** — in `src/components/video-editor/projectPersistence.ts`:
  - Add the import: `import { SOURCE_LANGUAGE_CODE } from "@/lib/localization/languages";`
  - In the `ProjectEditorState` interface (after `captions: CaptionSettings;`), add: `outputLanguage: string;`
  - In the `normalizeProjectEditor` return object (right after the `captions: editor.captions ?? DEFAULT_CAPTION_SETTINGS,` line), add:

```ts
		outputLanguage:
			typeof editor.outputLanguage === "string" ? editor.outputLanguage : SOURCE_LANGUAGE_CODE,
```

- [ ] **Step 3: Include it in save + destructure** — in `src/components/video-editor/VideoEditor.tsx`:
  - Add `outputLanguage,` to the `editorState` destructuring block (the one ending `voiceover, captions,` ~line 221).
  - In the `saveProject` `editorState` object (the one ending `voiceover, captions,` ~line 906), add `outputLanguage,`.

- [ ] **Step 4: Write/extend the persistence test** — in `src/components/video-editor/projectPersistence.test.ts`, add inside the normalization `describe` block:

```ts
	it("defaults a missing outputLanguage to the source sentinel", () => {
		const normalized = normalizeProjectEditor({} as never);
		expect(normalized.outputLanguage).toBe("source");
	});

	it("preserves a persisted outputLanguage", () => {
		const normalized = normalizeProjectEditor({ outputLanguage: "es" } as never);
		expect(normalized.outputLanguage).toBe("es");
	});
```

(If the test file imports `normalizeProjectEditor` under a different local name, match it. Check the existing imports at the top of the file.)

- [ ] **Step 5: Verify green**

Run: `npx tsc --noEmit && npx vitest run src/components/video-editor/projectPersistence.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/hooks/useEditorHistory.ts src/components/video-editor/projectPersistence.ts src/components/video-editor/projectPersistence.test.ts src/components/video-editor/VideoEditor.tsx
git commit -m "feat(localization): persist project-wide outputLanguage"
```

---

### Task 5: Output-language selector in the editor header

**Files:**
- Create: `src/components/video-editor/OutputLanguageSelect.tsx`
- Test: `src/components/video-editor/OutputLanguageSelect.test.tsx`
- Modify: all 13 `src/i18n/locales/<locale>/editor.json` (add `localization.label` + `localization.original`)
- Modify: `src/components/video-editor/VideoEditor.tsx` (render the selector in the header)

**Interfaces:**
- Consumes: `LOCALIZATION_LANGUAGES`, `SOURCE_LANGUAGE_CODE` (Task 1); `useScopedT("editor")`.
- Produces: `<OutputLanguageSelect value={string} onChange={(code: string) => void} />`.

- [ ] **Step 1: Add the `en` strings** — in `src/i18n/locales/en/editor.json`, add a top-level `"localization"` object (keep JSON valid — insert as a sibling of existing top-level keys):

```json
	"localization": {
		"label": "Output language",
		"original": "Original (source language)",
		"localize": "Localize",
		"needsKey": "Requires an OpenAI API key",
		"status": {
			"translating": "Translating…",
			"synthesizing": "Generating voiceover… {{done}}/{{total}}",
			"aligning": "Aligning captions…",
			"done": "Localization complete",
			"failed": "Localization failed"
		}
	}
```

(This full block — including the `localize`/`needsKey`/`status.*` keys used in Task 11 — is added now so the whole `localization.*` namespace lands in one i18n change. Task 11 only consumes them.)

- [ ] **Step 2: Replicate to the other 12 locales** — add the **same** `"localization"` block (English values are acceptable) to each of:
`src/i18n/locales/ar/editor.json`, `.../es/editor.json`, `.../fr/editor.json`, `.../it/editor.json`, `.../ja-JP/editor.json`, `.../ko-KR/editor.json`, `.../pt-BR/editor.json`, `.../ru/editor.json`, `.../tr/editor.json`, `.../vi/editor.json`, `.../zh-CN/editor.json`, `.../zh-TW/editor.json`.

Run: `npm run i18n:check`
Expected: no **new** `editor.json` mismatches for `localization.*` (pre-existing `timeline.json`/`dialogs.json` failures may still print — those are out of scope; confirm none of the reported missing/extra keys are under `editor.json > localization`).

- [ ] **Step 3: Write the failing test** — `src/components/video-editor/OutputLanguageSelect.test.tsx`

```tsx
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/contexts/I18nContext";
import { LOCALIZATION_LANGUAGES } from "@/lib/localization/languages";
import { OutputLanguageSelect } from "./OutputLanguageSelect";

function renderSelect(value: string, onChange = vi.fn()) {
	render(
		<I18nProvider>
			<OutputLanguageSelect value={value} onChange={onChange} />
		</I18nProvider>,
	);
	return onChange;
}

describe("OutputLanguageSelect", () => {
	it("lists the source option plus every supported language", () => {
		renderSelect("source");
		// 1 "Original" option + 15 languages
		expect(screen.getAllByRole("option")).toHaveLength(LOCALIZATION_LANGUAGES.length + 1);
		expect(screen.getByRole("option", { name: /Original/ })).toBeInTheDocument();
		expect(screen.getByRole("option", { name: "Español" })).toBeInTheDocument();
	});

	it("reports the selected code on change", () => {
		const onChange = renderSelect("source");
		fireEvent.change(screen.getByRole("combobox"), { target: { value: "es" } });
		expect(onChange).toHaveBeenCalledWith("es");
	});
});
```

(Confirm the existing `I18nProvider` export name in `src/contexts/I18nContext.tsx`; if tests elsewhere wrap with a different helper, match that. If `@testing-library/react` global matchers like `toBeInTheDocument` aren't set up, use `expect(screen.getByRole(...)).toBeTruthy()` instead — check a sibling `*.test.tsx` such as `VoiceoverPanel.test.tsx` for the project's convention.)

- [ ] **Step 4: Run it, verify it fails**

Run: `npx vitest run src/components/video-editor/OutputLanguageSelect.test.tsx`
Expected: FAIL — module not found.

- [ ] **Step 5: Implement** — `src/components/video-editor/OutputLanguageSelect.tsx`

```tsx
import { Languages } from "lucide-react";
import type { CSSProperties } from "react";
import { useScopedT } from "@/contexts/I18nContext";
import { LOCALIZATION_LANGUAGES, SOURCE_LANGUAGE_CODE } from "@/lib/localization/languages";

export interface OutputLanguageSelectProps {
	value: string;
	onChange: (code: string) => void;
}

/** Editor-header selector for the project-wide output/content language. */
export function OutputLanguageSelect({ value, onChange }: OutputLanguageSelectProps) {
	const t = useScopedT("editor");
	return (
		<div
			className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-white/50 hover:text-white/90 hover:bg-white/[0.08] transition-all duration-150"
			title={t("localization.label")}
		>
			<Languages size={14} />
			<select
				value={value}
				onChange={(e) => onChange(e.target.value)}
				aria-label={t("localization.label")}
				className="bg-transparent text-[11px] font-medium outline-none cursor-pointer appearance-none pr-1"
				style={{ color: "inherit" } as CSSProperties}
			>
				<option value={SOURCE_LANGUAGE_CODE} className="bg-[#09090b] text-white">
					{t("localization.original")}
				</option>
				{LOCALIZATION_LANGUAGES.map((l) => (
					<option key={l.code} value={l.code} className="bg-[#09090b] text-white">
						{l.nativeName}
					</option>
				))}
			</select>
		</div>
	);
}
```

- [ ] **Step 6: Render it in the header** — in `src/components/video-editor/VideoEditor.tsx`:
  - Add the import: `import { OutputLanguageSelect } from "./OutputLanguageSelect";`
  - In the header, immediately **after** the closing `</div>` of the existing UI-language selector block (the `<div>` containing `<Languages />` + `<select value={locale}>`, closes ~line 2824) and **before** the New Recording `<button>`, insert:

```tsx
						<OutputLanguageSelect
							value={outputLanguage}
							onChange={(code) => pushState({ outputLanguage: code })}
						/>
```

- [ ] **Step 7: Verify green**

Run: `npx tsc --noEmit && npx vitest run src/components/video-editor/OutputLanguageSelect.test.tsx`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add src/components/video-editor/OutputLanguageSelect.tsx src/components/video-editor/OutputLanguageSelect.test.tsx src/i18n/locales src/components/video-editor/VideoEditor.tsx
git commit -m "feat(localization): add output-language selector to the editor header"
```

---

### Task 6: Doc export language + localized headings (main process)

**Files:**
- Modify: `src/native/contracts.ts` (`DocExportGeneratedDoc.headings?`; `docExport.generate` payload `language?`)
- Modify: `src/native/client.ts` (`docExport.generate` accepts `language?`)
- Modify: `electron/ipc/nativeBridge.ts` (pass `language` through)
- Modify: `electron/native-bridge/services/docExportService.ts`
- Test: `electron/native-bridge/services/docExportService.test.ts`

**Interfaces:**
- Produces: `DocExportGeneratedDoc.headings?: { audience: string; learn: string; steps: string }`; `DocExportService.generate(steps, context, opts?: { language?: string })` — when `language` is set, the system prompt asks for output + `headings` in that language.
- Consumes: nothing new.

- [ ] **Step 1: Extend the contract** — in `src/native/contracts.ts`:
  - In `DocExportGeneratedDoc` (after `steps: { ... }[];`), add:

```ts
	/** Localized section titles (audience/learn/steps). Absent → English defaults in the renderer. */
	headings?: { audience: string; learn: string; steps: string };
```

  - In the `NativeBridgeRequest` `docExport`/`generate` member, extend the payload with `language?: string`:

```ts
			payload: {
				steps: { id: string; transcriptText: string; imageDataUrl: string }[];
				context: { transcript: string };
				language?: string;
			};
```

- [ ] **Step 2: Extend the client** — in `src/native/client.ts`, change the `docExport.generate` facade to accept an optional language and forward it:

```ts
		generate: (
			steps: { id: string; transcriptText: string; imageDataUrl: string }[],
			context: { transcript: string },
			language?: string,
		) =>
			requireNativeBridgeData<DocExportResult>({
				domain: "docExport",
				action: "generate",
				payload: { steps, context, language },
			}),
```

- [ ] **Step 3: Pass it through the transport** — in `electron/ipc/nativeBridge.ts`, in the `case "docExport"` → `case "generate"` branch (~line 352), pass the language:

```ts
						case "generate":
							return createSuccessResponse(
								requestId,
								await docExportService.generate(request.payload.steps, request.payload.context, {
									language: request.payload.language,
								}),
							);
```

- [ ] **Step 4: Write the failing test additions** — in `electron/native-bridge/services/docExportService.test.ts`, add a test that a language flows into the prompt and headings pass through (follow the file's existing `makeService`/`fetchImpl` helpers; mirror the `completion` shape used in the sibling tests):

```ts
	it("adds a language instruction and returns localized headings", async () => {
		const fetchImpl = vi.fn(
			async () =>
				new Response(
					JSON.stringify({
						choices: [
							{
								message: {
									content: JSON.stringify({
										title: "Guía",
										overview: "Resumen",
										audience: ["Equipos"],
										learn: ["Cosas"],
										headings: { audience: "Para quién", learn: "Qué aprenderás", steps: "Pasos" },
										steps: [{ id: "s1", heading: "Paso 1", body: "Haz clic" }],
									}),
								},
							},
						],
					}),
					{ status: 200 },
				),
		) as unknown as typeof fetch;
		const { svc, keyStore } = makeService(fetchImpl);
		await keyStore.setKey("sk-test");
		const res = await svc.generate(
			[{ id: "s1", transcriptText: "click", imageDataUrl: "data:image/png;base64,AAAA" }],
			{ transcript: "click here" },
			{ language: "Spanish" },
		);
		expect(res.success).toBe(true);
		if (res.success) {
			expect(res.doc?.headings).toEqual({ audience: "Para quién", learn: "Qué aprenderás", steps: "Pasos" });
		}
		const body = JSON.parse(String((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1].body));
		expect(JSON.stringify(body)).toContain("Spanish");
	});
```

(Adjust `makeService`/`res.doc` access to match the existing test file's shape. If the file lacks a `makeService` helper, clone the setup used by the existing "generate" tests there.)

- [ ] **Step 5: Run it, verify it fails**

Run: `npx vitest run electron/native-bridge/services/docExportService.test.ts`
Expected: FAIL — `generate` ignores the third arg / no headings.

- [ ] **Step 6: Implement** — in `electron/native-bridge/services/docExportService.ts`:
  - Change the `generate` signature (line 62) to add options:

```ts
	async generate(
		steps: { id: string; transcriptText: string; imageDataUrl: string }[],
		context: { transcript: string },
		opts: { language?: string } = {},
	): Promise<DocExportResult> {
```

  - Extend the `system` array (the `const system = [ ... ].join(" ");` block) with two conditional lines appended when a language is provided. Replace the closing of that array so it reads:

```ts
		const system = [
			"You write clear product-walkthrough documentation from a screen recording.",
			"You are given the full narration transcript and, per step, its narration plus a screenshot of the screen at that moment.",
			"Describe the page being looked at and the exact click-guide; bold the real on-screen UI elements the user interacts with using **double asterisks**.",
			'Return ONLY JSON of the form {"title":string,"overview":string,"audience":string[],"learn":string[],"steps":[{"id":string,"heading":string,"body":string}]}.',
			"Produce exactly one step object per provided step id — do not add, drop, merge, or rename ids.",
			...(opts.language
				? [
						`Write ALL output (title, overview, audience, learn, and every step heading and body) in ${opts.language}.`,
						`Also include a "headings" object {"audience":string,"learn":string,"steps":string} with the section titles for "Who this guide is for", "What you'll learn", and "Step-by-step instructions", translated into ${opts.language}.`,
					]
				: []),
		].join(" ");
```

  - In the parse block, the `doc` is parsed as `DocExportResult["doc"]`, which now includes the optional `headings` — no change needed there (`JSON.parse` already carries `headings` through, and `DocExportResult["doc"]` is `DocExportGeneratedDoc | undefined`). Confirm the existing validity check (`!Array.isArray(doc.steps)`) is untouched.

- [ ] **Step 7: Run tests, verify pass**

Run: `npx vitest run electron/native-bridge/services/docExportService.test.ts && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add src/native/contracts.ts src/native/client.ts electron/ipc/nativeBridge.ts electron/native-bridge/services/docExportService.ts electron/native-bridge/services/docExportService.test.ts
git commit -m "feat(docExport): generate the walkthrough in the output language"
```

---

### Task 7: Language-aware doc HTML + `useDocExport` wiring

**Files:**
- Modify: `src/lib/docExport/validateDoc.ts` (pass `headings` through)
- Test: `src/lib/docExport/validateDoc.test.ts`
- Modify: `src/lib/docExport/renderHtml.ts` (accept `{ lang, dir }`; use `doc.headings ?? English`)
- Test: `src/lib/docExport/renderHtml.test.ts`
- Modify: `src/hooks/useDocExport.ts` (thread output language)
- Test: `src/hooks/useDocExport.test.ts`
- Modify: `src/components/video-editor/VideoEditor.tsx` (give `useDocExport` the output language)

**Interfaces:**
- Consumes: `getLocalizationLanguage` (Task 1); `DocExportGeneratedDoc.headings` (Task 6).
- Produces: `renderDocHtml(doc, screenshotsById, opts?: { lang?: string; dir?: "ltr" | "rtl" })`; `useDocExport` gains a `getOutputLanguage: () => string` param.

- [ ] **Step 1: Pass headings through validation** — in `src/lib/docExport/validateDoc.ts`, change the final return (line 45) to carry optional headings:

```ts
	const headings = d.headings;
	const validHeadings =
		headings &&
		typeof headings === "object" &&
		isNonEmptyString((headings as Record<string, unknown>).audience) &&
		isNonEmptyString((headings as Record<string, unknown>).learn) &&
		isNonEmptyString((headings as Record<string, unknown>).steps)
			? (headings as { audience: string; learn: string; steps: string })
			: undefined;
	return {
		title: d.title,
		overview: d.overview,
		audience: d.audience,
		learn: d.learn,
		steps,
		...(validHeadings ? { headings: validHeadings } : {}),
	};
```

  Add a test to `src/lib/docExport/validateDoc.test.ts`:

```ts
	it("passes through valid localized headings", () => {
		const doc = validateGeneratedDoc(["s1"], {
			title: "T",
			overview: "O",
			audience: ["a"],
			learn: ["l"],
			headings: { audience: "Para quién", learn: "Qué", steps: "Pasos" },
			steps: [{ id: "s1", heading: "h", body: "b" }],
		});
		expect(doc.headings).toEqual({ audience: "Para quién", learn: "Qué", steps: "Pasos" });
	});
```

- [ ] **Step 2: Write the failing renderer test** — add to `src/lib/docExport/renderHtml.test.ts`:

```ts
	it("uses the provided lang/dir and localized headings", () => {
		const html = renderDocHtml(
			{
				title: "Guía",
				overview: "Resumen",
				audience: ["Equipos"],
				learn: ["Cosas"],
				headings: { audience: "Para quién", learn: "Qué aprenderás", steps: "Pasos" },
				steps: [{ id: "s1", heading: "Paso 1", body: "Haz clic" }],
			},
			new Map(),
			{ lang: "ar", dir: "rtl" },
		);
		expect(html).toContain('<html lang="ar" dir="rtl">');
		expect(html).toContain("Para quién");
		expect(html).toContain("Qué aprenderás");
		expect(html).toContain("Pasos");
	});

	it("defaults to English headings and ltr when no options are given", () => {
		const html = renderDocHtml(
			{ title: "T", overview: "O", audience: ["a"], learn: ["l"], steps: [] },
			new Map(),
		);
		expect(html).toContain('<html lang="en">');
		expect(html).toContain("Who This Guide Is For");
	});
```

- [ ] **Step 3: Run it, verify it fails**

Run: `npx vitest run src/lib/docExport/renderHtml.test.ts`
Expected: FAIL — `renderDocHtml` doesn't take options / hardcodes `lang="en"`.

- [ ] **Step 4: Implement the renderer** — in `src/lib/docExport/renderHtml.ts`, change `renderDocHtml` (line 34) to:

```ts
// Plain text — escaped by `escapeHtml` below, so use a literal apostrophe (NOT the pre-encoded
// `&#39;` the old template hardcoded, which would double-escape). Output matches today's HTML.
const DEFAULT_HEADINGS = {
	audience: "Who This Guide Is For",
	learn: "What You'll Learn",
	steps: "Step-by-Step Instructions",
};

export function renderDocHtml(
	doc: GeneratedDoc,
	screenshotsById: Map<string, string>,
	opts: { lang?: string; dir?: "ltr" | "rtl" } = {},
): string {
	const lang = opts.lang ?? "en";
	const htmlTag = opts.dir ? `<html lang="${lang}" dir="${opts.dir}">` : `<html lang="${lang}">`;
	const h = doc.headings ?? DEFAULT_HEADINGS;
	const listItems = (items: string[]) => items.map((x) => `<li>${inlineMarkup(x)}</li>`).join("");
	const steps = doc.steps
		.map((s) => {
			const img = screenshotsById.get(s.id);
			const figure = img
				? `<figure><img alt="${escapeHtml(s.heading)}" src="${img}" /></figure>`
				: "";
			return `<section class="step"><h2>${inlineMarkup(s.heading)}</h2><p>${inlineMarkup(s.body)}</p>${figure}</section>`;
		})
		.join("\n");

	return `<!doctype html>
${htmlTag}
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(doc.title)}</title><style>${STYLE}</style></head>
<body>
<h1>${escapeHtml(doc.title)}</h1>
<div class="overview"><p>${inlineMarkup(doc.overview)}</p></div>
<h2>${escapeHtml(h.audience)}</h2>
<ul>${listItems(doc.audience)}</ul>
<h2>${escapeHtml(h.learn)}</h2>
<ul>${listItems(doc.learn)}</ul>
<h2>${escapeHtml(h.steps)}</h2>
${steps}
</body>
</html>`;
}
```

- [ ] **Step 5: Write the failing `useDocExport` test** — add to `src/hooks/useDocExport.test.ts` a case asserting the output language reaches `generate` + `renderDocHtml`. Follow the file's existing mock of `@/native/client` and `@/lib/docExport`; assert `generate` is called with the third arg `"Spanish"` when `getOutputLanguage` returns `"es"`, and with `undefined` when it returns `"source"`. (Mirror the existing test's structure; if it mocks `renderDocHtml`, assert its 3rd arg `{ lang: "es", dir: "ltr" }`.)

- [ ] **Step 6: Implement `useDocExport` wiring** — in `src/hooks/useDocExport.ts`:
  - Add the import: `import { getLocalizationLanguage } from "@/lib/localization/languages";`
  - Add `getOutputLanguage: () => string;` to `UseDocExportParams`, and destructure it (line 30).
  - In `exportDoc`, resolve the language once and thread it:

```ts
			const lang = getLocalizationLanguage(getOutputLanguage());
			const res = await nativeBridgeClient.docExport.generate(
				stepInputs,
				{ transcript: getFullTranscriptText() },
				lang?.englishName,
			);
```

  and change the render call (line 89) to:

```ts
			const html = renderDocHtml(doc, byId, lang ? { lang: lang.code, dir: lang.rtl ? "rtl" : "ltr" } : undefined);
```

  - Add `getOutputLanguage` to the `useCallback` dependency array of `exportDoc`.

- [ ] **Step 7: Provide the language in `VideoEditor`** — in `src/components/video-editor/VideoEditor.tsx`, in the `useDocExport({ ... })` call (~line 383), add:

```ts
		getOutputLanguage: () => outputLanguage,
```

- [ ] **Step 8: Run tests, verify pass**

Run: `npx vitest run src/lib/docExport/renderHtml.test.ts src/lib/docExport/validateDoc.test.ts src/hooks/useDocExport.test.ts && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git add src/lib/docExport/renderHtml.ts src/lib/docExport/renderHtml.test.ts src/lib/docExport/validateDoc.ts src/lib/docExport/validateDoc.test.ts src/hooks/useDocExport.ts src/hooks/useDocExport.test.ts src/components/video-editor/VideoEditor.tsx
git commit -m "feat(docExport): render the walkthrough in the output language (lang/dir/headings)"
```

---

### Task 8: Cache-aware single-clip synth util

**Files:**
- Create: `src/lib/voiceover/synthesizeClip.ts`
- Test: `src/lib/voiceover/synthesizeClip.test.ts`

**Interfaces:**
- Consumes: `computeAudioKey` (`./audioKey`), `nativeBridgeClient.voiceover` (get/put clip), `TtsProvider` (`@/lib/tts/provider`).
- Produces: `SynthesizedClip { key; pcm: Float32Array; sampleRate; durationMs }`; `synthesizeVoiceoverClip(input: { text; voice; speed }, provider: TtsProvider, opts?: { signal?: AbortSignal }): Promise<SynthesizedClip>`. Consumed by Tasks 9 and 11.

- [ ] **Step 1: Write the failing test** — `src/lib/voiceover/synthesizeClip.test.ts`

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/native/client", () => ({
	nativeBridgeClient: {
		voiceover: {
			getClip: vi.fn(async () => ({ success: true })), // default: cache miss
			putClip: vi.fn(async () => ({ success: true })),
		},
	},
}));

import { nativeBridgeClient } from "@/native/client";
import type { TtsProvider } from "@/lib/tts/provider";
import { synthesizeVoiceoverClip } from "./synthesizeClip";

const getClip = nativeBridgeClient.voiceover.getClip as unknown as ReturnType<typeof vi.fn>;
const putClip = nativeBridgeClient.voiceover.putClip as unknown as ReturnType<typeof vi.fn>;

function fakeProvider(pcm: Float32Array): TtsProvider {
	return {
		id: "fake",
		listVoices: async () => [],
		synthesize: vi.fn(async () => ({ pcm, sampleRate: 24000 })),
		dispose: () => {},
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
		expect(provider.synthesize).toHaveBeenCalledWith("hi", { voice: "alloy", speed: 1, signal: undefined });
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
```

- [ ] **Step 2: Run it, verify it fails**

Run: `npx vitest run src/lib/voiceover/synthesizeClip.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement** — `src/lib/voiceover/synthesizeClip.ts`

```ts
import type { TtsProvider } from "@/lib/tts/provider";
import { nativeBridgeClient } from "@/native/client";
import { computeAudioKey } from "./audioKey";

export interface SynthesizedClip {
	/** Deterministic cache key (engine+model+voice+speed+text). */
	key: string;
	pcm: Float32Array;
	sampleRate: number;
	durationMs: number;
}

function durationMsOf(pcmLength: number, sampleRate: number): number {
	return Math.round((pcmLength / sampleRate) * 1000);
}

/**
 * Resolve one voiceover clip: return the cached PCM if present, else synthesize via `provider`
 * and store it. Shared by `useVoiceover.ensureClips` and `useLocalization` so both hit the same
 * clip cache with identical keys (a re-run at the same voice/speed/text is a no-op API call).
 */
export async function synthesizeVoiceoverClip(
	input: { text: string; voice: string; speed: number },
	provider: TtsProvider,
	opts?: { signal?: AbortSignal },
): Promise<SynthesizedClip> {
	const key = computeAudioKey(input);
	const hit = await nativeBridgeClient.voiceover.getClip(key);
	if (hit.success && hit.pcm && typeof hit.sampleRate === "number") {
		const pcm = new Float32Array(hit.pcm);
		return { key, pcm, sampleRate: hit.sampleRate, durationMs: durationMsOf(pcm.length, hit.sampleRate) };
	}
	const { pcm, sampleRate } = await provider.synthesize(input.text, {
		voice: input.voice,
		speed: input.speed,
		signal: opts?.signal,
	});
	const buffer = pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength) as ArrayBuffer;
	await nativeBridgeClient.voiceover.putClip(key, buffer, sampleRate);
	return { key, pcm, sampleRate, durationMs: durationMsOf(pcm.length, sampleRate) };
}
```

- [ ] **Step 4: Run tests, verify pass**

Run: `npx vitest run src/lib/voiceover/synthesizeClip.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/voiceover/synthesizeClip.ts src/lib/voiceover/synthesizeClip.test.ts
git commit -m "feat(voiceover): add cache-aware single-clip synth util"
```

---

### Task 9: `useVoiceover.ensureClips` — synthesize a set and return the clips

**Files:**
- Modify: `src/hooks/useVoiceover.ts`
- Test: `src/hooks/useVoiceover.test.ts`

**Interfaces:**
- Consumes: `synthesizeVoiceoverClip` (Task 8).
- Produces: `UseVoiceoverResult.ensureClips(segments: VoiceoverSegment[]): Promise<Record<string, ResolvedClip>>` — synthesizes/cache-hits each segment, updates `statuses`+`clips` (so preview/export pick them up), returns the per-segment-id clip map. Consumed by Task 11 (via `VideoEditor` wiring). Throws if a segment fails (so `useLocalization` surfaces `no-key`/`api-error`).

- [ ] **Step 1: Write the failing test** — add to `src/hooks/useVoiceover.test.ts`. Use the existing test harness (it already renders `useVoiceover` with a `fakeProvider` and a config). Add:

```ts
	it("ensureClips synthesizes each segment and returns clips keyed by segment id", async () => {
		// Arrange a config with two segments and a fakeProvider (see existing tests for the setup helper).
		const { result } = renderUseVoiceover({
			config: {
				enabled: true,
				engine: "openai-cloud",
				voice: "alloy",
				speed: 1,
				segments: [
					{ id: "vo-1", text: "one", sourceStartMs: 0, sourceEndMs: 1000 },
					{ id: "vo-2", text: "two", sourceStartMs: 1000, sourceEndMs: 2000 },
				],
			},
		});
		let clips: Record<string, { pcm: Float32Array; sampleRate: number; durationMs: number }> = {};
		await act(async () => {
			clips = await result.current.ensureClips([
				{ id: "vo-1", text: "one", sourceStartMs: 0, sourceEndMs: 1000 },
				{ id: "vo-2", text: "two", sourceStartMs: 1000, sourceEndMs: 2000 },
			]);
		});
		expect(Object.keys(clips)).toEqual(["vo-1", "vo-2"]);
		expect(result.current.statuses["vo-1"].state).toBe("ready");
	});
```

(Match the file's actual render/act helpers and `fakeProvider` — the existing tests already mock `getClip` to miss and the provider to return PCM. If the harness mocks `@/native/client`, ensure `voiceover.getClip`/`putClip` are present. Also note the fake provider `id` is `"openai-cloud"` per Plan 2.)

- [ ] **Step 2: Run it, verify it fails**

Run: `npx vitest run src/hooks/useVoiceover.test.ts`
Expected: FAIL — `ensureClips` is not a function.

- [ ] **Step 3: Implement** — in `src/hooks/useVoiceover.ts`:
  - Add the import: `import { synthesizeVoiceoverClip } from "@/lib/voiceover/synthesizeClip";`
  - Add `ensureClips` to the `UseVoiceoverResult` interface:

```ts
	ensureClips: (segments: VoiceoverSegment[]) => Promise<Record<string, ResolvedClip>>;
```

  - Add the callback (near `generateAll`), and include `ensureClips` in the returned object:

```ts
	const ensureClips = useCallback(
		async (segments: VoiceoverSegment[]): Promise<Record<string, ResolvedClip>> => {
			const cfg = configRef.current;
			const out: Record<string, ResolvedClip> = {};
			setStatuses((prev) => {
				const next: Record<string, SegmentSynthStatus> = { ...prev };
				for (const s of segments) if (next[s.id]?.state !== "ready") next[s.id] = { state: "queued" };
				statusesRef.current = next;
				return next;
			});
			for (const seg of segments) {
				setStatuses((prev) => {
					const next: Record<string, SegmentSynthStatus> = { ...prev, [seg.id]: { state: "synthesizing" } };
					statusesRef.current = next;
					return next;
				});
				try {
					const clip = await synthesizeVoiceoverClip(
						{ text: seg.text, voice: cfg.voice, speed: cfg.speed },
						providerRef.current,
					);
					const resolved: ResolvedClip = {
						pcm: clip.pcm,
						sampleRate: clip.sampleRate,
						durationMs: clip.durationMs,
					};
					setClips((prev) => ({ ...prev, [clip.key]: resolved }));
					setStatuses((prev) => ({
						...prev,
						[seg.id]: { state: "ready", audioKey: clip.key, durationMs: clip.durationMs },
					}));
					out[seg.id] = resolved;
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					setStatuses((prev) => ({ ...prev, [seg.id]: { state: "error", message } }));
					throw error;
				}
			}
			return out;
		},
		[],
	);
```

  Then add `ensureClips` to the returned object (alongside `generateAll`).

- [ ] **Step 4: Run tests, verify pass**

Run: `npx vitest run src/hooks/useVoiceover.test.ts && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/hooks/useVoiceover.ts src/hooks/useVoiceover.test.ts
git commit -m "feat(voiceover): add ensureClips for batch cache-aware synthesis"
```

---

### Task 10: `alignDubCaptions` — dub audio → word-timed caption regions

**Files:**
- Create: `src/lib/localization/dubCaptions.ts`
- Test: `src/lib/localization/dubCaptions.test.ts`

**Interfaces:**
- Consumes: `encodeWav16` (`@/lib/audio/wavEncoding`), `nativeBridgeClient.transcription.transcribeChunk`, `captionSegmentsToAnnotationRegions` (`@/lib/captioning/annotationsFromCaptions`), `CaptionSegment` (`@/lib/captioning`), `AnnotationRegion` (`@/components/video-editor/types`).
- Produces: `DubCaptionSegmentInput { id; anchorMs; pcm: Float32Array; sampleRate }`; `AlignDubCaptionsOptions { whisperCode; minWords; maxWords; startNumericId; startZIndex; signal? }`; `alignDubCaptions(segments, opts): Promise<{ regions: AnnotationRegion[]; nextNumericId: number; nextZIndex: number }>`. Consumed by Task 11.

- [ ] **Step 1: Write the failing test** — `src/lib/localization/dubCaptions.test.ts`

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/native/client", () => ({
	nativeBridgeClient: {
		transcription: {
			transcribeChunk: vi.fn(),
		},
	},
}));

import { nativeBridgeClient } from "@/native/client";
import { alignDubCaptions } from "./dubCaptions";

const transcribe = nativeBridgeClient.transcription.transcribeChunk as unknown as ReturnType<typeof vi.fn>;

describe("alignDubCaptions", () => {
	beforeEach(() => vi.clearAllMocks());

	it("offsets each segment's words by its anchor and builds auto-caption regions", async () => {
		transcribe
			.mockResolvedValueOnce({
				success: true,
				words: [
					{ word: "hola", start: 0.0, end: 0.4 },
					{ word: "mundo", start: 0.4, end: 0.9 },
				],
				segments: [],
			})
			.mockResolvedValueOnce({
				success: true,
				words: [{ word: "adiós", start: 0.0, end: 0.5 }],
				segments: [],
			});

		const { regions } = await alignDubCaptions(
			[
				{ id: "vo-1", anchorMs: 0, pcm: new Float32Array([0.1, 0.2]), sampleRate: 24000 },
				{ id: "vo-2", anchorMs: 5000, pcm: new Float32Array([0.1, 0.2]), sampleRate: 24000 },
			],
			{ whisperCode: "es", minWords: 1, maxWords: 7, startNumericId: 1, startZIndex: 0 },
		);

		expect(transcribe).toHaveBeenCalledTimes(2);
		// whisper language forwarded
		expect(transcribe.mock.calls[0][1]).toEqual({ language: "es" });
		// every produced region is an auto-caption anchored at/after its segment anchor
		expect(regions.length).toBeGreaterThan(0);
		expect(regions.every((r) => r.annotationSource === "auto-caption")).toBe(true);
		// second segment's caption starts around 5000ms
		expect(regions.some((r) => r.startMs >= 5000)).toBe(true);
	});

	it("throws when a chunk fails so the caller can surface the error", async () => {
		transcribe.mockResolvedValueOnce({ success: false, code: "api-error", message: "boom" });
		await expect(
			alignDubCaptions([{ id: "vo-1", anchorMs: 0, pcm: new Float32Array([0.1]), sampleRate: 24000 }], {
				whisperCode: "es",
				minWords: 1,
				maxWords: 7,
				startNumericId: 1,
				startZIndex: 0,
			}),
		).rejects.toThrow(/api-error/);
	});

	it("skips empty clips", async () => {
		const { regions } = await alignDubCaptions(
			[{ id: "vo-1", anchorMs: 0, pcm: new Float32Array(0), sampleRate: 24000 }],
			{ whisperCode: "es", minWords: 1, maxWords: 7, startNumericId: 1, startZIndex: 0 },
		);
		expect(transcribe).not.toHaveBeenCalled();
		expect(regions).toEqual([]);
	});
});
```

- [ ] **Step 2: Run it, verify it fails**

Run: `npx vitest run src/lib/localization/dubCaptions.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement** — `src/lib/localization/dubCaptions.ts`

```ts
import { encodeWav16 } from "@/lib/audio/wavEncoding";
import type { CaptionSegment } from "@/lib/captioning";
import { captionSegmentsToAnnotationRegions } from "@/lib/captioning/annotationsFromCaptions";
import type { AnnotationRegion } from "@/components/video-editor/types";
import { nativeBridgeClient } from "@/native/client";

/** One dub segment to re-transcribe: its synthesized audio + the output-time anchor for its captions. */
export interface DubCaptionSegmentInput {
	id: string;
	/** Anchor (ms) the segment's captions are offset by — the voiceover segment's sourceStartMs. */
	anchorMs: number;
	pcm: Float32Array;
	sampleRate: number;
}

export interface AlignDubCaptionsOptions {
	/** ISO-639-1 code for whisper-1 `language` (e.g. "es"). */
	whisperCode: string;
	minWords: number;
	maxWords: number;
	/** Continues the editor's annotation id/z counters so ids don't collide. */
	startNumericId: number;
	startZIndex: number;
	signal?: AbortSignal;
}

/**
 * Re-transcribe each dub segment's synthesized audio with whisper-1 (target language) to get exact
 * word timing, offset the words to each segment's anchor, and build "auto-caption" AnnotationRegions
 * via the shared caption converter. Each clip is a short single WAV (well under 25 MB) → no windowing.
 */
export async function alignDubCaptions(
	segments: DubCaptionSegmentInput[],
	opts: AlignDubCaptionsOptions,
): Promise<{ regions: AnnotationRegion[]; nextNumericId: number; nextZIndex: number }> {
	const words: CaptionSegment[] = [];
	for (const seg of segments) {
		if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
		if (seg.pcm.length === 0) continue;
		const wav = encodeWav16(seg.pcm, seg.sampleRate);
		const wavBuffer = wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength) as ArrayBuffer;
		const res = await nativeBridgeClient.transcription.transcribeChunk(wavBuffer, {
			language: opts.whisperCode,
		});
		if (!res.success) throw new Error(`[alignDubCaptions] ${res.code}: ${res.message}`);
		const offsetSec = seg.anchorMs / 1000;
		for (const w of res.words) {
			words.push({ startSec: w.start + offsetSec, endSec: w.end + offsetSec, text: w.word });
		}
	}
	return captionSegmentsToAnnotationRegions(words, opts.startNumericId, opts.startZIndex, {
		minWordsPerCaption: opts.minWords,
		maxWordsPerCaption: opts.maxWords,
		timestampGranularity: "word",
	});
}
```

- [ ] **Step 4: Run tests, verify pass**

Run: `npx vitest run src/lib/localization/dubCaptions.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/localization/dubCaptions.ts src/lib/localization/dubCaptions.test.ts
git commit -m "feat(localization): align dub captions from re-transcribed audio"
```

---

### Task 11: `useLocalization` orchestration hook

**Files:**
- Create: `src/hooks/useLocalization.ts`
- Test: `src/hooks/useLocalization.test.ts`

**Interfaces:**
- Consumes: `getLocalizationLanguage`/`isSourceLanguage` (Task 1), `nativeBridgeClient.translation.translate` (Task 3), `synthesizeVoiceoverClip` (Task 8), `alignDubCaptions` (Task 10), `segmentTranscript` (`@/lib/voiceover/segmentation`), `getOpenAiTtsProvider` (`@/lib/tts/openAiTtsProvider`), `VoiceoverSegment`/`VoiceoverConfig` (`@/lib/voiceover/types`), `Transcript` (`@/lib/transcription`), `AnnotationRegion` (`@/components/video-editor/types`).
- Produces: `useLocalization(params): { status: LocalizationStatus; localize: () => Promise<void>; cancel: () => void }`. Consumed by Task 12 (VideoEditor wiring).

- [ ] **Step 1: Write the failing test** — `src/hooks/useLocalization.test.ts`

```ts
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/native/client", () => ({
	nativeBridgeClient: { translation: { translate: vi.fn() } },
}));
vi.mock("@/lib/voiceover/synthesizeClip", () => ({
	synthesizeVoiceoverClip: vi.fn(async (input: { text: string }) => ({
		key: `k-${input.text}`,
		pcm: new Float32Array([0.1, 0.2]),
		sampleRate: 24000,
		durationMs: 100,
	})),
}));
vi.mock("@/lib/localization/dubCaptions", () => ({
	alignDubCaptions: vi.fn(async () => ({
		regions: [{ id: "annotation-1", annotationSource: "auto-caption" }],
		nextNumericId: 2,
		nextZIndex: 1,
	})),
}));

import { nativeBridgeClient } from "@/native/client";
import { alignDubCaptions } from "@/lib/localization/dubCaptions";
import { useLocalization } from "./useLocalization";

const translate = nativeBridgeClient.translation.translate as unknown as ReturnType<typeof vi.fn>;

const baseVoiceover = {
	enabled: false,
	engine: "openai-cloud" as const,
	voice: "alloy",
	speed: 1,
	segments: [
		{ id: "vo-1", text: "Hello", sourceStartMs: 0, sourceEndMs: 1000 },
		{ id: "vo-2", text: "world", sourceStartMs: 1000, sourceEndMs: 2000 },
	],
};

function makeParams(overrides = {}) {
	return {
		outputLanguage: "es",
		transcript: { segments: [], granularity: "word", provider: "p", model: "m", audioDurationSec: 2, truncated: false, createdAt: 0, schemaVersion: 3 },
		voiceover: baseVoiceover,
		captionLayout: { minWords: 2, maxWords: 7 },
		applyScript: vi.fn(),
		applyDubCaptions: vi.fn(),
		getAnnotationStart: () => ({ numericId: 1, zIndex: 0 }),
		onNoKey: vi.fn(),
		provider: { id: "fake", listVoices: async () => [], synthesize: vi.fn(), dispose: () => {} },
		...overrides,
	};
}

describe("useLocalization", () => {
	beforeEach(() => vi.clearAllMocks());

	it("translates, applies the script, synthesizes, aligns captions, then reports done", async () => {
		translate.mockResolvedValue({
			success: true,
			results: [
				{ id: "vo-1", text: "Hola" },
				{ id: "vo-2", text: "mundo" },
			],
		});
		const params = makeParams();
		const { result } = renderHook(() => useLocalization(params));
		await act(async () => {
			await result.current.localize();
		});
		expect(translate).toHaveBeenCalledWith(
			[{ id: "vo-1", text: "Hello" }, { id: "vo-2", text: "world" }],
			{ targetLanguage: "Spanish" },
		);
		// applied translated script (voiceover enabled + translated text)
		const applied = (params.applyScript as ReturnType<typeof vi.fn>).mock.calls[0][0];
		expect(applied.map((s: { text: string }) => s.text)).toEqual(["Hola", "mundo"]);
		expect(alignDubCaptions).toHaveBeenCalled();
		expect(params.applyDubCaptions).toHaveBeenCalled();
		expect(result.current.status.state).toBe("done");
	});

	it("routes a no-key translation result to onNoKey and errors", async () => {
		translate.mockResolvedValue({ success: false, code: "no-key", message: "No OpenAI API key set." });
		const params = makeParams();
		const { result } = renderHook(() => useLocalization(params));
		await act(async () => {
			await result.current.localize();
		});
		expect(params.onNoKey).toHaveBeenCalled();
		expect(result.current.status.state).toBe("error");
	});

	it("is a no-op when the output language is source", async () => {
		const params = makeParams({ outputLanguage: "source" });
		const { result } = renderHook(() => useLocalization(params));
		await act(async () => {
			await result.current.localize();
		});
		expect(translate).not.toHaveBeenCalled();
		expect(result.current.status.state).toBe("idle");
	});
});
```

- [ ] **Step 2: Run it, verify it fails**

Run: `npx vitest run src/hooks/useLocalization.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement** — `src/hooks/useLocalization.ts`

```ts
import { useCallback, useRef, useState } from "react";
import type { AnnotationRegion } from "@/components/video-editor/types";
import { alignDubCaptions } from "@/lib/localization/dubCaptions";
import { getLocalizationLanguage, isSourceLanguage } from "@/lib/localization/languages";
import { getOpenAiTtsProvider } from "@/lib/tts/openAiTtsProvider";
import type { TtsProvider } from "@/lib/tts/provider";
import type { Transcript } from "@/lib/transcription";
import { segmentTranscript } from "@/lib/voiceover/segmentation";
import { synthesizeVoiceoverClip } from "@/lib/voiceover/synthesizeClip";
import type { VoiceoverConfig, VoiceoverSegment } from "@/lib/voiceover/types";
import { nativeBridgeClient } from "@/native/client";

export type LocalizationStatus =
	| { state: "idle" }
	| { state: "translating" }
	| { state: "synthesizing"; done: number; total: number }
	| { state: "aligning" }
	| { state: "done" }
	| { state: "error"; code?: "no-key"; message: string };

export interface UseLocalizationParams {
	/** Selected output language code ("source" disables). */
	outputLanguage: string;
	transcript: Transcript | null;
	voiceover: VoiceoverConfig;
	captionLayout: { minWords: number; maxWords: number };
	/** Write the translated script into voiceover state (enables voiceover). */
	applyScript: (segments: VoiceoverSegment[]) => void;
	/** Replace auto-caption regions with the dub-aligned ones + advance the id/z counters. */
	applyDubCaptions: (result: {
		regions: AnnotationRegion[];
		nextNumericId: number;
		nextZIndex: number;
	}) => void;
	/** Current annotation id/z counters, so dub-caption ids don't collide. */
	getAnnotationStart: () => { numericId: number; zIndex: number };
	/** Called when a step returns no-key so the caller can open the key dialog. */
	onNoKey: () => void;
	provider?: TtsProvider;
}

export interface UseLocalizationResult {
	status: LocalizationStatus;
	localize: () => Promise<void>;
	cancel: () => void;
}

function looksLikeNoKey(message: string): boolean {
	return /no-key/i.test(message) || /no openai api key/i.test(message);
}

/**
 * Orchestrates one-language localization: seed script → translate → dub (cloud TTS) → align
 * captions from the dub (whisper-1). The API key lives in the main process; a missing key
 * surfaces via `onNoKey` (never a raw error). Cancellable via `cancel()`.
 */
export function useLocalization(params: UseLocalizationParams): UseLocalizationResult {
	const [status, setStatus] = useState<LocalizationStatus>({ state: "idle" });
	const abortRef = useRef<AbortController | null>(null);
	const paramsRef = useRef(params);
	paramsRef.current = params;

	const cancel = useCallback(() => {
		abortRef.current?.abort();
	}, []);

	const localize = useCallback(async () => {
		const p = paramsRef.current;
		const lang = getLocalizationLanguage(p.outputLanguage);
		if (!lang || isSourceLanguage(p.outputLanguage)) return;

		const controller = new AbortController();
		abortRef.current = controller;
		const provider = p.provider ?? getOpenAiTtsProvider();

		try {
			// Build the source script (seed from transcript when the script is empty).
			let segments: VoiceoverSegment[] =
				p.voiceover.segments.length > 0
					? p.voiceover.segments.map((s) => ({ ...s }))
					: segmentTranscript(p.transcript?.segments ?? []).map((d, i) => ({ id: `vo-${i + 1}`, ...d }));
			if (segments.length === 0) {
				setStatus({ state: "error", message: "no-script" });
				return;
			}

			// 1) Translate
			setStatus({ state: "translating" });
			const res = await nativeBridgeClient.translation.translate(
				segments.map((s) => ({ id: s.id, text: s.text })),
				{ targetLanguage: lang.englishName },
			);
			if (controller.signal.aborted) {
				setStatus({ state: "idle" });
				return;
			}
			if (!res.success) {
				if (res.code === "no-key") p.onNoKey();
				setStatus({ state: "error", code: res.code === "no-key" ? "no-key" : undefined, message: res.message });
				return;
			}
			const byId = new Map(res.results.map((r) => [r.id, r.text]));
			segments = segments.map((s) => ({ ...s, text: byId.get(s.id) ?? s.text }));
			p.applyScript(segments);

			// 2) Dub each translated segment (cache-aware).
			const clips: { id: string; anchorMs: number; pcm: Float32Array; sampleRate: number }[] = [];
			for (let i = 0; i < segments.length; i++) {
				if (controller.signal.aborted) {
					setStatus({ state: "idle" });
					return;
				}
				setStatus({ state: "synthesizing", done: i, total: segments.length });
				const seg = segments[i];
				const clip = await synthesizeVoiceoverClip(
					{ text: seg.text, voice: p.voiceover.voice, speed: p.voiceover.speed },
					provider,
					{ signal: controller.signal },
				);
				clips.push({ id: seg.id, anchorMs: seg.sourceStartMs, pcm: clip.pcm, sampleRate: clip.sampleRate });
			}

			// 3) Align captions from the dub.
			setStatus({ state: "aligning" });
			const start = p.getAnnotationStart();
			const aligned = await alignDubCaptions(clips, {
				whisperCode: lang.whisperCode,
				minWords: p.captionLayout.minWords,
				maxWords: p.captionLayout.maxWords,
				startNumericId: start.numericId,
				startZIndex: start.zIndex,
				signal: controller.signal,
			});
			if (controller.signal.aborted) {
				setStatus({ state: "idle" });
				return;
			}
			p.applyDubCaptions(aligned);
			setStatus({ state: "done" });
		} catch (error) {
			if (controller.signal.aborted) {
				setStatus({ state: "idle" });
				return;
			}
			const message = error instanceof Error ? error.message : String(error);
			const noKey = looksLikeNoKey(message);
			if (noKey) p.onNoKey();
			setStatus({ state: "error", code: noKey ? "no-key" : undefined, message });
		} finally {
			abortRef.current = null;
		}
	}, []);

	return { status, localize, cancel };
}
```

Note: the hook synthesizes via `synthesizeVoiceoverClip` (populating the shared clip cache). Task 12 wires `applyScript` so `useVoiceover` re-resolves the same clips from cache for preview/export (and can call `ensureClips` if a follow-up regeneration is wanted). The hook uses `synthesizeVoiceoverClip` for the dub-caption clips it needs in-hand.

- [ ] **Step 4: Run tests, verify pass**

Run: `npx vitest run src/hooks/useLocalization.test.ts && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/hooks/useLocalization.ts src/hooks/useLocalization.test.ts
git commit -m "feat(localization): add useLocalization orchestration hook"
```

---

### Task 12: Wire localization into `VideoEditor` (Localize button, apply script + captions, progress, key gate)

**Files:**
- Modify: `src/components/video-editor/VideoEditor.tsx`

No new isolated logic (all covered by Tasks 1–11 with their own tests); this task is the integration. Verify by `tsc` + the full suite + a manual smoke (Final Verification).

- [ ] **Step 1: Imports** — add to `src/components/video-editor/VideoEditor.tsx`:

```ts
import { useLocalization } from "@/hooks/useLocalization";
import { getLocalizationLanguage, isSourceLanguage } from "@/lib/localization/languages";
import { Globe } from "lucide-react";
```

(If `Globe` clashes with an existing lucide import, pick another unused glyph, e.g. `Languages` is already imported — reuse it for the button.)

- [ ] **Step 2: Pull `ensureClips` from `useVoiceover`** — in the `useVoiceover({ ... })` destructuring (~line 356), add `ensureClips: ensureVoiceoverClips,` to the destructured names (it is exported by Task 9).

- [ ] **Step 3: Add apply callbacks + the hook** — after `handleVoiceoverChange` (~line 354), add:

```ts
	const applyLocalizedScript = useCallback(
		(segments: VoiceoverSegment[]) =>
			pushState((prev) => ({ voiceover: { ...prev.voiceover, enabled: true, segments } })),
		[pushState],
	);

	const applyDubCaptions = useCallback(
		(result: { regions: AnnotationRegion[]; nextNumericId: number; nextZIndex: number }) => {
			pushState((prev) => ({
				annotationRegions: [
					...prev.annotationRegions.filter((r) => r.annotationSource !== "auto-caption"),
					...result.regions,
				],
			}));
			nextAnnotationIdRef.current = result.nextNumericId;
			nextAnnotationZIndexRef.current = result.nextZIndex;
		},
		[pushState],
	);
```

  Then, after the `useVoiceover(...)` block (so `voiceover`, `transcript`, `captions`, `outputLanguage`, and `ensureVoiceoverClips` are in scope) and before `voiceoverPanelProps`, add the localization hook:

```ts
	const { status: localizationStatus, localize: runLocalization } = useLocalization({
		outputLanguage,
		transcript,
		voiceover,
		captionLayout: { minWords: captions.minWords, maxWords: captions.maxWords },
		applyScript: applyLocalizedScript,
		applyDubCaptions,
		getAnnotationStart: () => ({
			numericId: nextAnnotationIdRef.current,
			zIndex: nextAnnotationZIndexRef.current,
		}),
		onNoKey: () => setOpenAiKeyDialogOpen(true),
	});
```

- [ ] **Step 4: Re-resolve voiceover clips after localization** — so the preview/export pick up the freshly cached dub clips, re-run `ensureVoiceoverClips` on the applied script when localization reaches `done`. Add:

```ts
	useEffect(() => {
		if (localizationStatus.state === "done") {
			void ensureVoiceoverClips(configRefForClips.current.segments);
		}
	}, [localizationStatus.state, ensureVoiceoverClips]);
```

  where `configRefForClips` mirrors the latest voiceover config. If a suitable ref doesn't already exist, add near the other refs:

```ts
	const configRefForClips = useRef(voiceover);
	configRefForClips.current = voiceover;
```

  (The clips are already in the native cache from the hook's synthesis, so `ensureVoiceoverClips` is a fast cache-hit pass that populates `voiceoverStatuses`/`voiceoverClips` for the preview and export.)

- [ ] **Step 5: Progress toasts** — surface per-step progress and terminal states. Add:

```ts
	useEffect(() => {
		const s = localizationStatus;
		const id = "localization-progress";
		if (s.state === "translating") toast.loading(t("localization.status.translating"), { id });
		else if (s.state === "synthesizing")
			toast.loading(t("localization.status.synthesizing", { done: String(s.done + 1), total: String(s.total) }), { id });
		else if (s.state === "aligning") toast.loading(t("localization.status.aligning"), { id });
		else if (s.state === "done") toast.success(t("localization.status.done"), { id });
		else if (s.state === "error" && s.code !== "no-key")
			toast.error(t("localization.status.failed"), { id, description: s.message });
		else toast.dismiss(id);
	}, [localizationStatus, t]);
```

  (`no-key` errors are intentionally silent here — `onNoKey` already opened the key dialog.)

- [ ] **Step 6: Localize button in the header** — right after the `<OutputLanguageSelect ... />` added in Task 5, add a Localize button shown only for a non-source language:

```tsx
						{!isSourceLanguage(outputLanguage) ? (
							<button
								type="button"
								onClick={() => void runLocalization()}
								disabled={
									localizationStatus.state === "translating" ||
									localizationStatus.state === "synthesizing" ||
									localizationStatus.state === "aligning"
								}
								className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-white/50 hover:text-white/90 hover:bg-white/[0.08] transition-all duration-150 text-[11px] font-medium disabled:opacity-40"
							>
								<Languages size={14} />
								{t("localization.localize")}
							</button>
						) : null}
```

- [ ] **Step 7: Dub captions win for localized content** — in the `captionsLinked` computation (~line 512), require source language so the whisper-aligned stored captions render for localized content:

```ts
	const captionsLinked =
		isSourceLanguage(outputLanguage) &&
		voiceover.enabled &&
		derivedVoiceoverCaptions.length > 0 &&
		annotationRegions.some((r) => r.annotationSource === "auto-caption");
```

- [ ] **Step 8: Verify green**

Run: `npx tsc --noEmit && npm run test`
Expected: PASS. (No new unit test file — the integration is exercised by the hooks' own tests. If `tsc` flags an unused import or a missing symbol, fix the wiring.)

Run: `npm run lint`
Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git add src/components/video-editor/VideoEditor.tsx
git commit -m "feat(localization): wire one-click Localize into the editor"
```

---

### Task 13: Docs + final verification

**Files:**
- Modify: `CLAUDE.md` (root), `electron/CLAUDE.md`, `src/CLAUDE.md`, `README.md`
- Create: `docs/architecture/localization.md`

- [ ] **Step 1: Root `CLAUDE.md`** — in the "Cloud TTS/STT" paragraph (added in Plan 2), extend it to mention translation + localization: captions (`whisper-1`), voiceover (`gpt-4o-mini-tts`), translation + doc (`gpt-4o-mini`) all run cloud via the native bridge, driven by a project-wide output-language selector. Mention the new `src/lib/localization/` module and the `translation` native-bridge domain in the architecture section alongside `transcription`/`tts`.

- [ ] **Step 2: `electron/CLAUDE.md`** — in the native-bridge "Current domains" list, add the `translation` domain:

```markdown
`translation` (`services/translationService.ts` — main-process OpenAI `gpt-4o-mini` call that
translates voiceover script segments id-for-id into a target language; shares `OpenAiKeyStore`
with `transcription`/`tts`/`scriptPolish`/`docExport`)
```

  Also note `docExport` now takes an optional `language`.

- [ ] **Step 3: `src/CLAUDE.md`** — in the `lib/` description, add `localization/` (the content-language table + dub-caption alignment) and note `hooks/useLocalization` orchestrates translate → dub → re-caption; the output language is a project-wide editor-state field surfaced by `OutputLanguageSelect` in the header.

- [ ] **Step 4: `README.md`** — where features are listed, state that captions, AI voiceover, translation, and doc export now run on OpenAI (BYO key) and support localization into 15 content languages via the header "Output language" selector. List the 15 languages (or link the spec). Keep consistent with the key-required wording from Plans 1 & 2.

- [ ] **Step 5: Architecture note** — create `docs/architecture/localization.md` summarizing the pipeline: `outputLanguage` (editor state) → `useLocalization` → translate (`gpt-4o-mini`) → dub (`gpt-4o-mini-tts` via `OpenAiTtsProvider`/`synthesizeVoiceoverClip`) → re-transcribe dub (`whisper-1`) → `captionSegmentsToAnnotationRegions`; doc export via `docExport` `language`. Note the v1 decisions (one-click Localize, in-place script translation, dub-captions-win, model-provided headings) and the `no-key → OpenAiKeyDialog` rule.

- [ ] **Step 6: Full gate**

```bash
npm run lint && npx tsc --noEmit && npm run test && npx vite build
```
Expected: all PASS.

```bash
npm run i18n:check
```
Expected: no **new** mismatches under `editor.json > localization` (pre-existing `timeline.json`/`dialogs.json` failures are out of scope).

- [ ] **Step 7: Commit**

```bash
git add CLAUDE.md electron/CLAUDE.md src/CLAUDE.md README.md docs/architecture/localization.md
git commit -m "docs: document the multilingual localization pipeline"
```

---

## Final Verification (whole branch)

```bash
npm run lint && npx tsc --noEmit && npm run test && npx vite build
```

All must pass. `npm run test:browser` is optional (no new browser-tier code — the WAV encoder/decoder paths are covered by jsdom unit tests and Plan 1's browser tier). `npm run i18n:check` remains red only on the pre-existing unrelated `timeline.json`/`dialogs.json` keys; confirm the new `editor.json > localization.*` keys have full parity across all 13 locales.

**Smoke test (post-merge, needs a real key), in priority order:**
1. Pick a language (e.g. Spanish) → **Localize**: progress runs Translating → Generating voiceover → Aligning captions → complete; the voiceover panel shows translated text; preview plays the dubbed audio; captions render in Spanish, timed to the dub.
2. Switch to Arabic → **Localize**: captions/voiceover in Arabic; export a **doc** → HTML opens with `<html lang="ar" dir="rtl">`, translated headings and body.
3. No key set → **Localize** opens the `OpenAiKeyDialog` (not a raw error toast).
4. Cancel mid-run (if a cancel control is added later) leaves the project usable; re-Localize completes.
5. Switch back to **Original** → doc export reverts to English headings; the linked (source) caption behavior returns.
6. Re-Localize the same language → dub clips hit the cache (no duplicate TTS calls); translation re-runs (translation isn't cached in v1 — acceptable).

## Carry-forwards / future work (not in this plan)

- **Translation cache** per (recording, L) sidecar (like transcripts) so re-selecting a language skips the LLM. v1 re-translates each run.
- **Batch multi-language** generation in one run (the `outputLanguage` seam is the wrap point).
- **Lossless "Original" restore** of a hand-edited source script after switching languages.
- **Per-language voice steering** via `instructions` on `TtsSynthesizeOptions` + the `tts` payload (Plan 2 carry-forward).
- **Cancel UI** for the Localize run (the hook already exposes `cancel()`).
- Clean up still-dead Plan-1 leftovers noted in project memory (`trimLeadingSilenceMono16k`, unreachable `TranscriptStatus "preparing-model"`).
