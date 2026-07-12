# <p align="center">DemoFlow</p>

<p align="center"><strong>An AI-powered screen recorder & demo/walkthrough editor for macOS.</strong></p>

<p align="center">
Record your screen, polish it in a full editor, and let AI do the narration, captions, translations, and written walkthrough — all driven by your own OpenAI key.
</p>

---

> [!IMPORTANT]
> **DemoFlow is the cloud edition (2.x).** Its AI features — captions, voiceover, translation/localization, script polish, and doc export — run on **OpenAI** and require you to bring **your own OpenAI API key**. When you use those features, the relevant data (see [Privacy](#privacy--what-gets-sent-to-openai)) is sent to OpenAI.
>
> Want a **fully offline, no-key** build where captions and voiceover run on-device? Use the original **Openscreen** offline edition on the [`main` branch](https://github.com/ankur-helak/openscreen/tree/main) / the **1.x** releases. DemoFlow (2.x) and Openscreen (1.x) install side by side and open each other's `.openscreen` project files.

## Features

**Recording**
- Record a specific window or your whole screen, with microphone and system audio.
- Webcam overlay (picture-in-picture) with drag-to-position, mirroring, and shape options.

**Editor**
- Auto or manual zooms with adjustable depth, duration, easing, and pixel-precise position; auto-zoom follows your cursor.
- Cursor size, smoothing, click effects, cursor themes, and post-recording path smoothing.
- Backgrounds (wallpapers, solid colors, gradients, or your own image), motion blur, and blur regions.
- Crop, trim, and per-segment speed control; text/arrow/image annotations with animation presets.
- Timeline snapping guides + audio waveform, customizable keyboard shortcuts.
- Export to **MP4 or GIF** in multiple aspect ratios and resolutions.

**AI (OpenAI, bring-your-own-key)**
- **Automatic captions** — transcription via `whisper-1`, optionally linked to the AI voiceover so on-screen text stays in sync.
- **AI voiceover** — natural narration from your script via `gpt-4o-mini-tts`, with per-segment audition, timeline-synced preview, and export.
- **AI script polish** — rewrite the narration with `gpt-4o-mini`, per-segment and in place, with per-segment revert and full undo.
- **Multilingual localization** — one click translates the script (`gpt-4o-mini`), re-dubs it (`gpt-4o-mini-tts`), and re-aligns captions from the dub (`whisper-1`) into any of **15 content languages**, via the header **Output language** selector. Product/UI/technical terms are kept in English so the narration matches what's on screen.
- **AI doc export** — turn a recording into a visual product walkthrough (self-contained **HTML + PDF**) with interaction-anchored steps and composited screenshots, written by a multimodal `gpt-4o-mini` call. Localizes into any of the 15 content languages.

**Content languages (localization):** English, Spanish, Simplified Chinese, Hindi, Portuguese (Brazil), French, German, Japanese, Arabic, Russian, Italian, Korean, Indonesian, Turkish, Vietnamese.

**App UI languages:** Arabic, English, Spanish, French, Italian, Japanese, Korean, Portuguese (Brazil), Russian, Turkish, Vietnamese, Simplified Chinese, Traditional Chinese.

## Requirements

- **macOS** on Apple Silicon or Intel (macOS 13+ recommended; system-audio capture needs macOS 13+, and macOS 14.2+ will prompt for audio-capture permission).
- An **OpenAI API key** for the AI features. Plain recording, editing, and MP4/GIF export work without a key.

## Privacy — what gets sent to OpenAI

DemoFlow only talks to OpenAI when you actively use an AI feature, and only sends what that feature needs:

| Feature | Sent to OpenAI | Model |
|---|---|---|
| Captions / dub caption alignment | the audio clip(s) being transcribed | `whisper-1` |
| AI voiceover | the script text | `gpt-4o-mini-tts` |
| Translation / localization | the script segment text | `gpt-4o-mini` |
| AI script polish | the script segment text | `gpt-4o-mini` |
| AI doc export | the transcript + per-step screenshots | `gpt-4o-mini` |

- The **full video file is never uploaded** — only audio clips and/or individual screenshots for the feature in use.
- Your API key is stored **encrypted on your machine** (macOS `safeStorage`/Keychain) and is only ever sent as the `Authorization` header to OpenAI. It never reaches the app's UI layer.
- Recording, editing, and MP4/GIF export happen entirely on-device with no network calls.
- OpenAI usage is billed to **your** OpenAI account.

## Installation (macOS)

1. Download the latest **DemoFlow** `.dmg` for your chip (Apple Silicon or Intel) from the [Releases page](https://github.com/ankur-helak/openscreen/releases).
2. Open the DMG and drag **DemoFlow** to your Applications folder.
3. These builds are ad-hoc signed (not notarized), so macOS Gatekeeper will block the first launch. Clear the quarantine flag:
   ```bash
   xattr -rd com.apple.quarantine /Applications/DemoFlow.app
   ```
   (If that command is itself blocked, give your terminal **Full Disk Access** under **System Settings > Privacy & Security**, then re-run it.)
4. Launch DemoFlow and grant **Screen Recording** and **Accessibility** permissions under **System Settings > Privacy & Security** when prompted (plus audio capture on macOS 14.2+).
5. Open **Settings** and paste your **OpenAI API key** (`sk-…`) to enable the AI features.

> [!NOTE]
> **Upgrading and hitting permission issues?** If DemoFlow won't record even after granting permissions, remove its existing entries under **System Settings > Privacy & Security** (both Screen Recording and Accessibility), reinstall, and grant them again when prompted.

## Setting your OpenAI API key

Create a key at [platform.openai.com/api-keys](https://platform.openai.com/api-keys), then paste it into DemoFlow's **Settings**. It's stored encrypted locally and used only to call OpenAI for the AI features above.

## Build from source

Node **22.x** / npm **10.x** (see `.nvmrc`).

```bash
npm ci
npm run build:mac    # compiles the native macOS capture helper, then packages the DMGs into release/<version>/
```

Other useful scripts: `npm run dev` (hot-reload dev), `npm run lint`, `npx tsc --noEmit`, `npm run test`.

## Platform notes

The editor and export are cross-platform, but **capture** is native only on macOS (ScreenCaptureKit) and Windows (Windows Graphics Capture); Linux uses the browser pipeline (position-only cursor, no native window capture). The prebuilt DemoFlow releases target **macOS**; you can build Windows/Linux from source via `npm run build:win` / `npm run build:linux`.

## Credits & License

DemoFlow is the cloud edition of [Openscreen](https://github.com/ankur-helak/openscreen), an open-source alternative to Screen Studio.

Licensed under the [MIT License](./LICENSE). By using this software you agree the authors are not liable for any issues, damages, or claims arising from its use.
