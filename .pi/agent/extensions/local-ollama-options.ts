import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// qwen3.5 reasons by default on Ollama's OpenAI endpoint. Pi's "off" thinking level is not
// forwarded, so reasoning consumed the output budget and caused "length" stops and compaction
// failures. reasoning_effort "none" turns it off (verified: 117 -> 2 tokens for a one-word reply).
const OLLAMA_MODELS = [/^qwen/i, /^coder\d/i, /^llama/i];

export default function (pi: ExtensionAPI) {
	pi.on("before_provider_request", (event, ctx) => {
		// ctx.model is the routed selection (local/auto) for the driver, so match on the payload model instead.
		const modelId = String((event.payload as Record<string, unknown>)?.model ?? "");
		if (!OLLAMA_MODELS.some((re) => re.test(modelId))) return;
		const payload = event.payload as Record<string, unknown>;
		if (!payload || typeof payload !== "object") return;
		return { ...payload, reasoning_effort: "none" };
	});
}
