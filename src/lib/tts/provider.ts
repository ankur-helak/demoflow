/** One synthesized clip: mono PCM plus its sample rate (gpt-4o-mini-tts emits 24000 Hz). */
export interface TtsSynthesisResult {
	pcm: Float32Array;
	sampleRate: number;
}

/** A selectable voice. `id` is an OpenAI voice id (e.g. "alloy"). */
export interface TtsVoice {
	id: string;
	label: string;
	lang: string;
}

export interface TtsSynthesizeOptions {
	voice: string;
	/** Speech rate. Slider range 0.7–1.2; 1.0 = natural. */
	speed: number;
	onStatus?: (phase: "model" | "synthesize") => void;
	signal?: AbortSignal;
}

/** Text-to-speech engine. `dispose()` releases any held resources (the cloud provider is stateless). */
export interface TtsProvider {
	id: string;
	listVoices(): Promise<TtsVoice[]>;
	synthesize(text: string, opts: TtsSynthesizeOptions): Promise<TtsSynthesisResult>;
	dispose(): void;
}
