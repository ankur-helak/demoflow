/**
 * Transformers imports `onnxruntime-node`, then picks web vs node from
 * `process.release.name`, which is often `"node"` in Electron's renderer even
 * though we need the WASM build. The real `onnxruntime-node` is aliased away (it
 * pulls `fs`), so re-export `onnxruntime-web` to give the node branch a working ORT.
 *
 * NOTE: @xenova/transformers was removed; this stub remains for kokoro-js's
 * @huggingface/transformers dep (removed in a later plan). The types are nested
 * in @huggingface/transformers/node_modules/, so we type-assert.
 */
// @ts-expect-error — onnxruntime-web is nested under @huggingface/transformers/node_modules/
import * as ortWeb from "onnxruntime-web";

const ort = (ortWeb as { default?: typeof ortWeb }).default ?? ortWeb;
export default ort;
