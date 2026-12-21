import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const HIDDEN_TOOLS: ReadonlySet<string> = new Set([
	"web_youtube",
	"web_video_local",
]);

export default function (pi: ExtensionAPI) {
	pi.on("session_start", () => {
		const active = pi.getActiveTools();
		const filtered = active.filter((name) => !HIDDEN_TOOLS.has(name));
		if (filtered.length !== active.length) {
			pi.setActiveTools(filtered);
		}
	});
}
