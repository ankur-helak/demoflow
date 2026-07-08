/**
 * Convert raw 16-bit signed little-endian PCM bytes to normalized mono Float32
 * samples in [-1, 1]. This is the shape `gpt-4o-mini-tts` returns with
 * `response_format: "pcm"` (24 kHz, 16-bit, mono, headerless). A trailing odd
 * byte (never expected from the API) is ignored.
 */
export function int16PcmToFloat32(buffer: ArrayBuffer): Float32Array {
	const sampleCount = Math.floor(buffer.byteLength / 2);
	const view = new DataView(buffer);
	const out = new Float32Array(sampleCount);
	for (let i = 0; i < sampleCount; i++) {
		const sample = view.getInt16(i * 2, true);
		out[i] = sample < 0 ? sample / 0x8000 : sample / 0x7fff;
	}
	return out;
}
