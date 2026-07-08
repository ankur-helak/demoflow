// electron-builder beforePack hook: ensure the TTS (Kokoro) assets exist before packaging,
// so the `tts-assets` extraResources entry has something to copy. Runs on every package
// invocation. The fetch script is idempotent (no-op once present).

const { execFileSync } = require("node:child_process");
const path = require("node:path");

exports.default = async function beforePack() {
	for (const script of ["fetch-tts-model.mjs"]) {
		execFileSync("node", [path.join(__dirname, script)], {
			stdio: "inherit",
			cwd: path.join(__dirname, ".."),
		});
	}
};
