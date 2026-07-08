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
