import type { Span } from "dnd-timeline";
import type { CursorTelemetryPoint } from "../types";
import { interpolateCursorAt } from "../videoPlayback/cursorFollowUtils";
import { normalizeCursorTelemetry } from "./zoomSuggestionUtils";

/** Grid resolution for the dead-space scan (ms). */
export const AUTO_TRIM_GRID_MS = 100;
/** Minimum raw dead span worth cutting (ms). */
export const AUTO_TRIM_MIN_DEAD_MS = 1500;
/** Breathing room kept on each inner edge of a cut (ms). */
export const AUTO_TRIM_EDGE_PADDING_MS = 250;
/** Discard a padded span shorter than this (ms). */
export const AUTO_TRIM_MIN_KEPT_MS = 800;
/** A window is silent when its peak is below this fraction of the loudest peak. */
export const AUTO_TRIM_SILENCE_RATIO = 0.08;
/** Absolute silence floor so near-silent recordings don't self-normalize to noise. */
export const AUTO_TRIM_SILENCE_ABS_FLOOR = 0.01;
/** Max normalized cursor displacement within a window still considered idle. */
export const AUTO_TRIM_IDLE_MOVE = 0.015;

export type AutoTrimAudioMode = "raw" | "narration";

export interface TimeSpanMs {
	startMs: number;
	endMs: number;
}

/** Largest |amplitude| across all [min,max] peak blocks. 0 when peaks is empty. */
export function computeGlobalPeakMax(peaks: Float32Array): number {
	let max = 0;
	for (let i = 0; i < peaks.length; i += 2) {
		const a = Math.abs(peaks[i]);
		const b = Math.abs(peaks[i + 1]);
		if (a > max) max = a;
		if (b > max) max = b;
	}
	return max;
}

/** Largest |amplitude| across the peak blocks overlapping [startMs, endMs). */
export function peakAbsMaxInRange(
	peaks: Float32Array,
	startMs: number,
	endMs: number,
	videoDurationMs: number,
): number {
	const n = peaks.length / 2;
	if (n === 0 || videoDurationMs <= 0) return 0;
	const lo = Math.max(0, Math.floor((startMs / videoDurationMs) * n));
	const hi = Math.min(n - 1, Math.ceil((endMs / videoDurationMs) * n) - 1);
	let max = 0;
	for (let i = lo; i <= hi; i += 1) {
		const a = Math.abs(peaks[i * 2]);
		const b = Math.abs(peaks[i * 2 + 1]);
		if (a > max) max = a;
		if (b > max) max = b;
	}
	return max;
}

/**
 * Bounding-box diagonal of cursor positions across [startMs, endMs), using in-window samples
 * plus interpolated endpoints. Returns 0 when telemetry is empty (audio-only fallback caller).
 */
export function maxCursorDisplacementInWindow(
	telemetry: CursorTelemetryPoint[],
	startMs: number,
	endMs: number,
): number {
	if (telemetry.length === 0) return 0;
	const startPos = interpolateCursorAt(telemetry, startMs);
	const endPos = interpolateCursorAt(telemetry, endMs);
	const pts: { cx: number; cy: number }[] = [];
	if (startPos) pts.push(startPos);
	for (const s of telemetry) {
		if (s.timeMs >= startMs && s.timeMs < endMs) pts.push({ cx: s.cx, cy: s.cy });
	}
	if (endPos) pts.push(endPos);
	if (pts.length < 2) return 0;
	let minCx = Infinity;
	let maxCx = -Infinity;
	let minCy = Infinity;
	let maxCy = -Infinity;
	for (const p of pts) {
		if (p.cx < minCx) minCx = p.cx;
		if (p.cx > maxCx) maxCx = p.cx;
		if (p.cy < minCy) minCy = p.cy;
		if (p.cy > maxCy) maxCy = p.cy;
	}
	return Math.hypot(maxCx - minCx, maxCy - minCy);
}

/** True when any timestamp falls in [startMs, endMs). */
export function hasTimestampInWindow(
	timestampsMs: number[],
	startMs: number,
	endMs: number,
): boolean {
	return timestampsMs.some((t) => t >= startMs && t < endMs);
}

/** True when [startMs, endMs) overlaps any span (half-open). */
export function spanOverlapsAny(spans: TimeSpanMs[], startMs: number, endMs: number): boolean {
	return spans.some((s) => endMs > s.startMs && startMs < s.endMs);
}

/** True when any anchor falls in [startMs, endMs). Used to guard voiceover segment anchors. */
export function spanContainsAnchor(startMs: number, endMs: number, anchorsMs: number[]): boolean {
	return anchorsMs.some((a) => a >= startMs && a < endMs);
}

export interface AutoTrimInput {
	/** "raw" = decide silence from the recording waveform; "narration" = from voiceover coverage. */
	mode?: AutoTrimAudioMode;
	videoDurationMs: number;
	cursorTelemetry: CursorTelemetryPoint[];
	/** Click timestamps (ms) — a click in a window keeps it. */
	clickTimestampsMs?: number[];
	/** Existing trims (manual + promoted) to avoid overlapping. */
	existingTrims: TimeSpanMs[];
	/** raw mode: audio peak envelope from useAudioPeaks; null when there is no decodable audio. */
	peaks?: Float32Array | null;
	/** raw mode: source-time spans where speech occurs (from transcript words). */
	speechSpansMs?: TimeSpanMs[];
	/** raw mode: source-time spans covered by AI voiceover (legacy keep-regions). */
	voiceoverSpansMs?: TimeSpanMs[];
	/** narration mode: source-time spans the voiceover clips play over. */
	narratedSpansMs?: TimeSpanMs[];
	/** Voiceover segment source anchors — a trim must never cross one (would drop the narration). */
	segmentAnchorsMs?: number[];
}

/**
 * Detect dead space (silent + cursor-idle + un-narrated) and return non-overlapping trim spans.
 * Pure; shared by the on-load auto-run and the toolbar button. Returns [] when there is no audio.
 */
export function buildAutoTrimSuggestions(input: AutoTrimInput): Span[] {
	const {
		mode = "raw",
		videoDurationMs,
		cursorTelemetry,
		clickTimestampsMs = [],
		existingTrims,
		peaks = null,
		speechSpansMs = [],
		voiceoverSpansMs = [],
		narratedSpansMs = [],
		segmentAnchorsMs = [],
	} = input;

	if (videoDurationMs <= 0) return [];
	if (mode === "raw" && (!peaks || peaks.length === 0)) return [];
	if (mode === "narration" && narratedSpansMs.length === 0) return [];

	const telemetry = normalizeCursorTelemetry(cursorTelemetry, videoDurationMs);
	const silenceThreshold =
		mode === "raw" && peaks
			? Math.max(AUTO_TRIM_SILENCE_ABS_FLOOR, AUTO_TRIM_SILENCE_RATIO * computeGlobalPeakMax(peaks))
			: 0;
	const narratedSpans =
		mode === "narration" ? narratedSpansMs : [...speechSpansMs, ...voiceoverSpansMs];

	// 1. Grid-walk → coalesce contiguous dead windows into raw spans.
	const rawSpans: TimeSpanMs[] = [];
	let current: TimeSpanMs | null = null;
	for (let t = 0; t < videoDurationMs; t += AUTO_TRIM_GRID_MS) {
		const wStart = t;
		const wEnd = Math.min(t + AUTO_TRIM_GRID_MS, videoDurationMs);
		// Narration mode: the output is a silent baseline except under clips, so amplitude is
		// meaningless — coverage alone decides. Raw mode: gate on the recording waveform.
		const isSilent =
			mode === "narration" ||
			(peaks !== null &&
				peakAbsMaxInRange(peaks, wStart, wEnd, videoDurationMs) < silenceThreshold);
		const isIdle =
			(telemetry.length === 0 ||
				maxCursorDisplacementInWindow(telemetry, wStart, wEnd) < AUTO_TRIM_IDLE_MOVE) &&
			!hasTimestampInWindow(clickTimestampsMs, wStart, wEnd);
		const isNarrated = spanOverlapsAny(narratedSpans, wStart, wEnd);

		if (isSilent && isIdle && !isNarrated) {
			if (current && current.endMs === wStart) {
				current.endMs = wEnd;
			} else {
				current = { startMs: wStart, endMs: wEnd };
				rawSpans.push(current);
			}
		} else {
			current = null;
		}
	}

	// 2. Min-length → edge padding → overlap + anchor filtering.
	const out: Span[] = [];
	for (const span of rawSpans) {
		if (span.endMs - span.startMs < AUTO_TRIM_MIN_DEAD_MS) continue;
		const padStart = span.startMs > 0 ? span.startMs + AUTO_TRIM_EDGE_PADDING_MS : 0;
		const padEnd =
			span.endMs < videoDurationMs ? span.endMs - AUTO_TRIM_EDGE_PADDING_MS : videoDurationMs;
		if (padEnd - padStart < AUTO_TRIM_MIN_KEPT_MS) continue;
		if (spanOverlapsAny(existingTrims, padStart, padEnd)) continue;
		// Never cut across a voiceover anchor — layoutVoiceover would drop that narration.
		if (spanContainsAnchor(padStart, padEnd, segmentAnchorsMs)) continue;
		out.push({ start: Math.round(padStart), end: Math.round(padEnd) });
	}

	return out.sort((a, b) => a.start - b.start);
}
