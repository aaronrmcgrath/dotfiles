import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const LOCAL_MODEL = "ollama/qwen35-ext";

const PATTERNS: Array<[RegExp, string]> = [
	[/\b401\b|unauthori[sz]ed|invalid.*(api )?key|auth/i, "auth failed (401)"],
	[/in_flight_budget_exhausted/i, "in-flight budget cap hit (too many concurrent requests; retry in ~2m)"],
	[/\b402\b|credit|insufficient|quota|payment/i, "out of credits"],
	[/network|fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ECONNRESET|offline|socket/i, "no network connection"],
];

function classify(message: string): string | undefined {
	return PATTERNS.find(([re]) => re.test(message))?.[1];
}

export default function (pi: ExtensionAPI) {
	pi.on("message_end", async (event, ctx) => {
		const message = event.message as any;
		if (message?.role !== "assistant" || message.provider !== "openrouter") return;
		if (message.stopReason !== "error" || !message.errorMessage) return;

		const reason = classify(String(message.errorMessage));
		if (!reason) return;

		ctx.ui.notify(
			`OpenRouter ${reason}. Switch to local with /mode local (on local/auto) or /model ${LOCAL_MODEL}.`,
			"warning",
		);
	});
}
