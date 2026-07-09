# Multilingual Localization

**Status:** Shipped in Plan 3 (branch `feat/multilingual-openai-localization`).

## Overview

OpenScreen supports localization of captions, AI voiceover, and doc export into 15 content languages via a project-wide "Output language" selector in the editor header. Localization runs as a one-click orchestrated pipeline: translate → dub → re-caption, all via OpenAI cloud models (BYO key).

## Architecture

### Output language selector

- **Editor state:** `outputLanguage` field (default: `"source"` = Original language).
- **UI:** `OutputLanguageSelect` dropdown in the header (`components/video-editor/OutputLanguageSelect.tsx`).
- **Languages:** 15 supported content languages defined in `src/lib/localization/languages.ts` (English, Spanish, Simplified Chinese, Hindi, Portuguese (Brazil), French, German, Japanese, Arabic, Russian, Italian, Korean, Indonesian, Turkish, Vietnamese). Independent of the app's 13 UI locales.

### Localization pipeline

Orchestrated by `useLocalization` hook (`src/hooks/useLocalization.ts`):

1. **Translate** voiceover script segments (id-for-id) via `TranslationService` (`electron/native-bridge/services/translationService.ts`), exposed on the `translation` native-bridge domain. Uses OpenAI `gpt-4o-mini`.
2. **Dub** each translated segment into speech via `synthesizeVoiceoverClip` (`src/lib/tts/synthesizeVoiceoverClip.ts`), which calls `OpenAiTtsProvider` → `gpt-4o-mini-tts` through the native bridge (`tts` domain). Returns cache-aware 24 kHz 16-bit mono PCM.
3. **Re-caption** the dubbed audio by transcribing each clip with `whisper-1` (`alignDubCaptions` in `src/lib/localization/alignDubCaptions.ts`) and converting the returned segments to annotation regions (`captionSegmentsToAnnotationRegions`).

### Doc export localization

- `docExport` native-bridge domain (`services/docExportService.ts`) now takes an optional `language` parameter.
- When set, the multimodal OpenAI call generates localized headings and body text, and the HTML output sets `<html lang="..." dir="...">` (RTL for Arabic).

### Key management

All OpenAI calls (translation, dubbing, re-transcription, doc export) share a single BYO OpenAI API key, managed by `OpenAiKeyStore` (`electron/auth/openAiKeyStore.ts`) with `safeStorage`-backed persistence. If no key is set, the `no-key` state opens `OpenAiKeyDialog`.

## Design decisions (v1)

1. **One-click Localize** — a single button triggers the full pipeline (translate → dub → re-caption) rather than separate manual steps.
2. **In-place script translation** — translated script segments replace the source script for the current `outputLanguage`. Switching back to "Original" only sets `outputLanguage="source"` via state; the translated segments remain in place. Restoring the original hand-edited script after localization is not implemented in v1 (the user may Undo to recover the pre-translation state, or "Reset script" to reseed from the transcript).
3. **Dub captions win** — localized captions are regenerated from the dub audio, not direct-translated from the source captions. This ensures caption timing matches the dubbing.
4. **Model-provided headings** — doc export heading translations come from the LLM prompt, not a static i18n file (flexibility over byte-for-byte consistency).
5. **No translation cache** — translation re-runs on each Localize (TTS re-uses the existing voice clip cache). Carry-forward: per-(recording, language) translation sidecar.

## Constraints and carry-forwards

- **v1 limitations:**
  - Translation is not cached; re-selecting a language re-translates the script (TTS re-uses cached dub clips).
  - No batch multi-language generation in one run.
  - Switching back to "Original" does not restore the pre-translation script state (the user may Undo or "Reset script" to reseed from the transcript).
  - No cancel UI for the Localize run (the hook exposes a `cancel()` method; wiring deferred).
- **Carry-forwards (future):**
  - Translation cache per (recording, language) sidecar.
  - Batch multi-language generation.
  - Lossless "Original" restore of hand-edited source scripts.
  - Per-language voice steering via `instructions` (Plan 2 carry-forward).

## Dependencies

- **OpenAI models:** `whisper-1` (re-transcription), `gpt-4o-mini` (translation), `gpt-4o-mini-tts` (dubbing).
- **Native bridge domains:** `translation`, `tts`, `transcription`, `docExport`.
- **Shared key:** `OpenAiKeyStore` (all domains use the same BYO OpenAI key).

## Files

- `src/lib/localization/languages.ts` — language table (15 languages).
- `src/lib/localization/alignDubCaptions.ts` — re-transcribe dub clips → annotation regions.
- `src/hooks/useLocalization.ts` — orchestration hook (translate → dub → re-caption).
- `src/components/video-editor/OutputLanguageSelect.tsx` — header dropdown.
- `electron/native-bridge/services/translationService.ts` — main-process translation.
- `electron/native-bridge/services/docExportService.ts` — doc export with optional `language`.
