/** A single timed caption unit: one word (word granularity) or one phrase (phrase granularity). */
export interface CaptionSegment {
	startSec: number;
	endSec: number;
	text: string;
}

/** How caption layout should interpret `CaptionSegment` times. */
export type CaptionTimestampGranularity = "word" | "phrase";
