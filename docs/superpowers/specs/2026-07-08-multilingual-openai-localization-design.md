# Multilingual Localization via OpenAI — Design

- **Date:** 2026-07-08
- **Status:** Approved (design) — pending implementation plan
- **Author:** brainstorming session (ankur_helak + Claude)

## Summary

Make a recording's **captions, AI voiceover, and exported doc** available in other
languages. The model is **localization / dubbing**: one spoken source recording is
translated and re-voiced into a chosen target language, with captions and the walkthrough
doc produced in that same language.

All AI capabilities move to a **cloud-only OpenAI pipeline** on a single BYO API key. The
on-device engines (Kokoro TTS, local Whisper transcription) are **removed**. This lifts the
content-language ceiling from ~5 (Kokoro's on-device Latin languages) to **~57** (OpenAI's
TTS/Whisper language set), far beyond the app's 13 UI locales.

## Decisions (from brainstorming)

| Question | Decision |
|---|---|
| Core use case | **Localization / dubbing** — one spoken source → target-language outputs |
| Multiplicity | **One target language per run** in v1; language is a parameter so a batch wrapper can be added later |
| Language control | **One project-wide "Output language"** drives captions + voiceover + doc together |
| Engine strategy | **Cloud-only OpenAI**; remove Kokoro + local Whisper |
| Architecture | **Approach A** — thin per-capability main-process services + renderer orchestration |
| Caption timing on the dub | **Re-transcribe the dub** with `whisper-1` for exact word-level timing |

## Verified API facts (2026-07-08)

- **STT:** `whisper-1` is the **only** model that returns word-level timestamps
  (`timestamp_granularities: ["word"]`, `response_format: "verbose_json"`). Upload limit
  **25 MB** → long audio must be chunked. Whisper's `translate` task only targets English, so
  arbitrary target languages must go through the LLM.
- **TTS:** `gpt-4o-mini-tts` (newest), 13 voices, ~57 languages (voices optimized for English),
  output formats incl. WAV/PCM/Opus/MP3. **Returns no timestamps** — hence re-transcribing the
  dub for caption alignment.
- **LLM:** `gpt-4o-mini` for translation and doc generation (already used by `docExport` /
  `scriptPolish`).
- Sources: OpenAI [TTS guide](https://developers.openai.com/api/docs/guides/text-to-speech),
  [STT guide](https://developers.openai.com/api/docs/guides/speech-to-text).

## Architecture & components

### New main-process services

Three thin services in `electron/native-bridge/services/`, each a near-clone of
`ScriptPolishService` (constructor DI, shared `OpenAiKeyStore`, injectable `fetchImpl`,
discriminated-union `{ success, code?, ... }` results with a `no-key` code):

| Service | Endpoint / model | In → Out |
|---|---|---|
| `TranscriptionService` | `whisper-1` · `/audio/transcriptions` | WAV chunk bytes + optional lang hint → segments + word timestamps |
| `TranslationService` | `gpt-4o-mini` · `/chat/completions` | segments + target lang → translated segments (id-preserving) |
| `TtsService` | `gpt-4o-mini-tts` · `/audio/speech` | text + voice + format → audio bytes |

`DocExportService` stays and gains a `language` param, one system-prompt line ("write all output
in `<language>`"), and localization of its three hard-coded section headings + `<html lang>`
(see `renderHtml.ts`). All four are native-bridge domains registered in
`src/native/contracts.ts` and `src/native/client.ts`.

### Audio handling (renderer)

Audio work stays in the renderer (the app has no ffmpeg; it decodes via WebCodecs). The renderer
decodes recording audio → PCM 16k mono (already done for captioning today), slices into <25 MB
WAV windows (WAV needs only a header over PCM — no encoder), and sends bytes to
`TranscriptionService`. New pure helpers under `src/lib/transcription/` (or `src/lib/audio/`) for
WAV wrapping + window slicing + timestamp stitching.

### Renderer orchestration — `useLocalization`

Because captions-on-the-dub depend on the dub existing, the steps are ordered. A new
`useLocalization` hook owns the sequence, progress, cancellation, and errors, calling the
service clients. The caption / voiceover / doc panels stay thin. One `outputLanguage` state
lives in `VideoEditor` and is prop-drilled in (matching the no-Redux / Context-only convention).

### Provider seams

The existing `TtsProvider` and transcription-provider interfaces are kept, each with a single
OpenAI-backed implementation — preserving clean test boundaries without the old multi-engine
machinery.

### Removed (cloud-only)

- **Kokoro:** `kokoro-js` dep, `src/lib/tts/synthesize.worker.ts`, `src/lib/tts/kokoroProvider.ts`,
  `src/lib/tts/voices.ts` (→ OpenAI's 13 voices), `scripts/fetch-tts-model.mjs`,
  `src/lib/vite-stubs/kokoroVoiceFs.ts`, the `tts-assets/` bundle.
- **Local Whisper:** `@xenova/transformers` dep, `src/lib/captioning/transcribe.worker.ts`,
  `src/lib/captioning/transcribeCore.ts`, `src/lib/transcription/providers/whisperLocal.ts`,
  `scripts/fetch-caption-model.mjs`, the `caption-assets/` bundle, and the transformers
  `vite-stubs` + aliases (after a grep confirms nothing else uses them).
- Prune `scripts/before-pack.cjs` (no model fetching) and the captioning-worker config in
  `vite.config.ts`.

### Key requirement

The BYO OpenAI key becomes **required** for captions/voiceover/doc/translation. Reuse the
existing `OpenAiKeyDialog` (trigger-on-use) and `OpenAiKeyStore` session fallback — no new key
mechanism.

## Data flow

Trigger: user sets **Output language = L**; features run through `useLocalization`.

0. **Key gate.** No key (persisted or session) → show `OpenAiKeyDialog`; abort until provided.
1. **Source transcription** *(once per recording, language-independent, cached).* Decode →
   PCM 16k mono → slice into ≤10-min WAV windows (~1.9 MB/min, safely under 25 MB) with ~5s
   overlap → `whisper-1` (`verbose_json`, word timestamps, auto-detect source) → stitch with
   window offsets, dedupe overlap → `{segments, words, detectedLanguage}`. Extends today's
   transcript cache (keyed by video signature; add `sourceLanguage`).
2. **Translation** *(per L).* Group into segments (`segmentTranscript`) → `TranslationService`
   (id-preserving, word-budget to keep spoken length close) → translated segments = the editable
   localized voiceover script.
3. **Dub / TTS** *(per L).* Each translated segment → `TtsService` (chosen voice) → audio bytes
   → placed as voiceover clips via the existing placement path. = localized audio track.
4. **Captions on the dub** *(per L).* Dub audio → WAV → `whisper-1` again (`language: L`, word
   timestamps) → cues aligned to what's heard. Cached per (video, L).
5. **Doc** *(per L, parallel to 2–4).* `DocExportService` already holds source transcript +
   screenshots; pass `language: L` → doc in L.

**Ordering / concurrency:** 1 → 2 → 3 → 4 sequential; 5 parallel after 1. `useLocalization`
surfaces per-step progress ("Transcribing… Translating… Generating voiceover… Aligning
captions… Writing doc…").

**Caching / re-runs:** Step 1 cached per recording; Steps 2–5 cached per (recording, L).
Switching L reuses Step 1 and regenerates the rest — the seam a future batch loop wraps. If
**L == detected source**, Step 2 is skipped (straight pass-through).

## UX & error handling

- **Output-language selector:** one control in the **editor header/toolbar** (a "Localization"
  control), defaulting to **"Original (source language)"**, listing the **initial 15 languages
  below** by native name. `useLocalization` reads it. (The engine supports ~57; the list is a
  curated starting set and can grow.)

### Initial supported languages (v1) — top 15

Chosen by global speaker reach + SaaS/tech-market relevance; all 15 are well-supported by
OpenAI whisper-1 (STT), gpt-4o-mini-tts (dub), and gpt-4o-mini (translation/doc):

| # | Language | Code | Native name |
|---|---|---|---|
| 1 | English | `en` | English |
| 2 | Spanish | `es` | Español |
| 3 | Mandarin Chinese (Simplified) | `zh` | 中文（简体） |
| 4 | Hindi | `hi` | हिन्दी |
| 5 | Portuguese (Brazil) | `pt-BR` | Português (Brasil) |
| 6 | French | `fr` | Français |
| 7 | German | `de` | Deutsch |
| 8 | Japanese | `ja` | 日本語 |
| 9 | Arabic | `ar` | العربية |
| 10 | Russian | `ru` | Русский |
| 11 | Italian | `it` | Italiano |
| 12 | Korean | `ko` | 한국어 |
| 13 | Indonesian | `id` | Bahasa Indonesia |
| 14 | Turkish | `tr` | Türkçe |
| 15 | Vietnamese | `vi` | Tiếng Việt |

Notes: content language is decoupled from the app's 13 UI locales — `de`, `hi`, and `id` are
offered as content languages without needing UI translations. Arabic is the one RTL entry, so
the doc-export template's RTL handling (see Doc export in the pipeline) matters for it.
- **Voice picker:** existing `VoiceoverPanel` `<Select>`, repopulated with OpenAI's 13 voices
  (language-agnostic). Speed control stays.
- **Progress + cancel:** visible progress with per-step labels; cancel via `AbortController`
  aborts in-flight calls. Long recordings get a one-line "this makes several API calls"
  heads-up. No cost estimator in v1.
- **Key experience:** `OpenAiKeyDialog` trigger-on-use + session fallback; inline note in
  affected panels ("Requires an OpenAI API key — transcription, translation, voiceover, doc")
  and a way to open it from settings.
- **Errors** (discriminated-union `{ success, code }`):
  - `no-key` → open key dialog.
  - `api-error` (network / 4xx / 5xx / rate-limit) → surfaced on the failing step with **retry**;
    cached steps let retry resume rather than restart; partial results kept.
  - `invalid-response` (bad translation JSON) → retry once, then surface.
  - Per-window chunk failure (steps 1/4) → per-window retry; persistent failure fails that step.
  - Audio calls use a longer `AbortSignal.timeout` than the 30s text calls.
- **App-UI strings** for new controls → all 13 locales (`i18n:check`). Content language (~57)
  stays decoupled from UI locale (13).

## Testing

Three tiers per `docs/tests/writing-tests.md`; OpenAI mocked at the `fetchImpl`/transport
boundary — never hit the real API.

- **Unit (jsdom):** each service with injected `fetchImpl` (`success`, `no-key`, `api-error`,
  `invalid-response`); translation **id-preservation**; WAV **chunking/stitching** as pure
  functions (offsets, overlap dedupe); `useLocalization` sequencing, progress, cancel,
  cache-resume with a mocked client.
- **Browser tier (real Chromium):** audio decode → PCM → WAV chunking against a real audio
  sample (WebCodecs).
- **E2E (Playwright):** key-dialog gating flow; pick a language → localized outputs produced,
  OpenAI stubbed at the network boundary.

## Removal / migration

- Delete the Kokoro + local-Whisper code, deps, `scripts/fetch-*-model.mjs`, and the
  `tts-assets/` + `caption-assets/` bundles; remove transformers `vite-stubs`/aliases after
  grep confirms disuse; prune `before-pack.cjs`, the captioning-worker config in
  `vite.config.ts`, and dead `package.json` deps.
- **User migration:** bump `TRANSCRIPT_SCHEMA_VERSION` so old on-device-model transcript caches
  are ignored; existing projects keep working and regenerate captions/voiceover via cloud on
  next run (once a key is set). No other data migration.

## Docs / positioning

- README: drop "entirely on-device / offline" for these features; state that
  captions/voiceover/doc/translation now require an OpenAI key; list supported content languages.
- Update root `CLAUDE.md`, `electron/CLAUDE.md` (register `transcription` / `translation` / `tts`
  native-bridge domains), and `src/CLAUDE.md` (remove the on-device captioning/transformers-Vite
  gotcha; note the cloud pipeline).
- Add a short `docs/architecture` note for the localization pipeline.

## Non-goals (v1)

- Batch multi-language generation in one run.
- Subtitles over the *original* audio (translated captions without generating a dub).
- Cost estimation / budgeting.
- Any non-OpenAI provider (the provider seam remains, but only an OpenAI impl ships).

## Risks / notes

- **Privacy/positioning shift:** all audio + derived text now leaves the device to OpenAI; the
  "on-device" headline no longer applies to these features. This is an accepted, deliberate
  trade-off.
- **Cost & latency:** localization is multi-minute and per-character/minute billed (user's key).
  Mitigated by caching and progress/cancel UX; not eliminated.
- **Voice quality in non-English:** OpenAI voices are "optimized for English"; non-English
  output is good but should be spot-checked per language before promoting a language to the
  curated list.
- **Chunk-boundary accuracy:** overlap + dedupe reduces but may not perfectly eliminate
  boundary-word artifacts in very long recordings.
