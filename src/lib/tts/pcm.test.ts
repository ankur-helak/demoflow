import { describe, expect, it } from "vitest";
import { int16PcmToFloat32 } from "./pcm";

describe("int16PcmToFloat32", () => {
	it("maps 0 / max / min int16 to 0 / 1 / -1", () => {
		const buf = new Int16Array([0, 32767, -32768]).buffer;
		const out = int16PcmToFloat32(buf);
		expect(out.length).toBe(3);
		expect(out[0]).toBe(0);
		expect(out[1]).toBeCloseTo(1, 6);
		expect(out[2]).toBe(-1);
	});

	it("reads little-endian byte order", () => {
		// bytes 0x00 0x01 as LE int16 = 256
		const buf = new Uint8Array([0x00, 0x01]).buffer;
		const out = int16PcmToFloat32(buf);
		expect(out.length).toBe(1);
		expect(out[0]).toBeCloseTo(256 / 0x7fff, 6);
	});

	it("ignores a trailing odd byte", () => {
		const buf = new Uint8Array([0x00, 0x01, 0x7f]).buffer; // 3 bytes → 1 whole sample
		expect(int16PcmToFloat32(buf).length).toBe(1);
	});
});
