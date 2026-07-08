// src/lib/transcription/stitchWindows.ts
import type { CaptionSegment } from "@/lib/captioning";

/**
 * Merge per-window segments (already in absolute time) into one ordered list, removing
 * words the next window re-emits inside the shared overlap region. A word from window N+1
 * is dropped when it starts inside the overlap region [offsetSec, offsetSec + overlapSec)
 * and a near-identical word already exists from the previous window.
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
				// Inside the overlap with the previous window — drop if a near-duplicate exists.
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
