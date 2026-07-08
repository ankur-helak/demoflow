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
		const endSample = Math.min(totalSamples, start + windowSamples);
		windows.push({ startSample: start, endSample, offsetSec: start / sampleRate });
		if (endSample >= totalSamples) break;
	}
	return windows;
}
