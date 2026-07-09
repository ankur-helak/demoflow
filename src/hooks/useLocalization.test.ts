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

import { alignDubCaptions } from "@/lib/localization/dubCaptions";
import { synthesizeVoiceoverClip } from "@/lib/voiceover/synthesizeClip";
import { nativeBridgeClient } from "@/native/client";
import { useLocalization } from "./useLocalization";

const translate = nativeBridgeClient.translation.translate as unknown as ReturnType<typeof vi.fn>;
const synthClip = synthesizeVoiceoverClip as unknown as ReturnType<typeof vi.fn>;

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
		transcript: {
			segments: [],
			granularity: "word",
			provider: "p",
			model: "m",
			audioDurationSec: 2,
			truncated: false,
			createdAt: 0,
			schemaVersion: 3,
		},
		voiceover: baseVoiceover,
		captionLayout: { minWords: 2, maxWords: 7 },
		trims: [],
		speedRegions: [],
		applyScript: vi.fn(),
		applyDubCaptions: vi.fn(),
		getAnnotationStart: () => ({ numericId: 1, zIndex: 0 }),
		onNoKey: vi.fn(),
		provider: {
			id: "fake",
			listVoices: async () => [],
			synthesize: vi.fn(),
			dispose: () => {
				/* no-op */
			},
		},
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
			[
				{ id: "vo-1", text: "Hello" },
				{ id: "vo-2", text: "world" },
			],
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
		translate.mockResolvedValue({
			success: false,
			code: "no-key",
			message: "No OpenAI API key set.",
		});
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

	it("seeds the script from transcript when voiceover.segments is empty", async () => {
		translate.mockResolvedValue({
			success: true,
			results: [{ id: "vo-1", text: "Bonjour monde." }],
		});
		const params = makeParams({
			voiceover: { ...baseVoiceover, segments: [] },
			transcript: {
				segments: [
					{ startSec: 0, endSec: 1, text: "Hello." },
					{ startSec: 1.8, endSec: 2.5, text: "How are you?" },
				],
				granularity: "word",
				provider: "p",
				model: "m",
				audioDurationSec: 2.5,
				truncated: false,
				createdAt: 0,
				schemaVersion: 3,
			},
		});
		const { result } = renderHook(() => useLocalization(params));
		await act(async () => {
			await result.current.localize();
		});
		// Should translate the seeded segments (segmentTranscript groups by sentence/gap).
		const call = translate.mock.calls[0];
		expect(call[1]).toEqual({ targetLanguage: "Spanish" });
		// Verify the segments carry vo-1, vo-2, ... ids.
		expect(call[0]).toEqual([
			{ id: "vo-1", text: "Hello." },
			{ id: "vo-2", text: "How are you?" },
		]);
		expect(result.current.status.state).toBe("done");
	});

	it("anchors dub captions to the sequenced audio layout, not raw source starts (fixes overlap)", async () => {
		translate.mockResolvedValue({
			success: true,
			results: [
				{ id: "vo-1", text: "Hola" },
				{ id: "vo-2", text: "mundo" },
			],
		});
		// Both dubs run 5s — far longer than the 1s original gap between vo-1 (0ms) and vo-2
		// (1000ms), so vo-2 must be pushed AFTER vo-1 rather than overlapping it.
		synthClip.mockResolvedValue({
			key: "k",
			pcm: new Float32Array([0.1, 0.2]),
			sampleRate: 24000,
			durationMs: 5000,
		});
		const params = makeParams();
		const { result } = renderHook(() => useLocalization(params));
		await act(async () => {
			await result.current.localize();
		});
		const clipsArg = (alignDubCaptions as ReturnType<typeof vi.fn>).mock.calls[0][0] as {
			id: string;
			anchorMs: number;
		}[];
		const anchorById = Object.fromEntries(clipsArg.map((c) => [c.id, c.anchorMs]));
		expect(anchorById["vo-1"]).toBe(0);
		// vo-2 nudged to prevEnd + gap = 0 + 5000 + 40 (DEFAULT_GAP_MS), NOT its raw 1000ms source start.
		expect(anchorById["vo-2"]).toBe(5040);
	});
});
