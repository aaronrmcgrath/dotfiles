import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Every turn re-sends the whole context, so one 50 KB bash dump costs on every later turn.
// Keep the start and end of long bash output and say how much was dropped.
const MAX_CHARS = 8000;
const KEEP_EACH_END = 3500;

export default function (pi: ExtensionAPI) {
	pi.on("tool_result", async (event) => {
		if (event.toolName !== "bash") return undefined;
		const text = event.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
		if (text.length <= MAX_CHARS) return undefined;
		const omitted = text.length - 2 * KEEP_EACH_END;
		return {
			content: [
				{
					type: "text" as const,
					text: `${text.slice(0, KEEP_EACH_END)}\n\n[... ${omitted} chars omitted to save context. Narrow the command with grep, head, tail or -m for the rest ...]\n\n${text.slice(-KEEP_EACH_END)}`,
				},
			],
		};
	});
}
