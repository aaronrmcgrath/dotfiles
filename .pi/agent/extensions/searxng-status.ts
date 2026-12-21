import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const execFileP = promisify(execFile);

const SEARXNG_URL = process.env.SEARXNG_URL ?? "http://localhost:8888";
const CONTAINER_NAME = process.env.SEARXNG_CONTAINER ?? "searxng";

async function checkDocker(): Promise<{ running: boolean; uptime?: string; image?: string }> {
	try {
		const { stdout } = await execFileP("docker", [
			"inspect",
			"-f",
			"{{.State.Running}}|{{.State.StartedAt}}|{{.Config.Image}}",
			CONTAINER_NAME,
		]);
		const [running, startedAt, image] = stdout.trim().split("|");
		if (running !== "true") return { running: false, image };
		const started = new Date(startedAt);
		const uptimeMs = Date.now() - started.getTime();
		const days = Math.floor(uptimeMs / 86_400_000);
		const hours = Math.floor((uptimeMs % 86_400_000) / 3_600_000);
		const minutes = Math.floor((uptimeMs % 3_600_000) / 60_000);
		const uptime = days > 0 ? `${days}d ${hours}h` : hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
		return { running: true, uptime, image: image?.split(":")[1] ?? image };
	} catch {
		return { running: false };
	}
}

async function probeSearxng(): Promise<{ ok: boolean; latencyMs: number; status?: number; error?: string }> {
	const start = Date.now();
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 5000);
	try {
		const res = await fetch(`${SEARXNG_URL}/healthz`, {
			signal: controller.signal,
			headers: { Accept: "text/plain" },
		});
		return { ok: res.ok, latencyMs: Date.now() - start, status: res.status };
	} catch (err) {
		return { ok: false, latencyMs: Date.now() - start, error: String(err) };
	} finally {
		clearTimeout(timer);
	}
}

async function countResults(query: string): Promise<number | null> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 10_000);
	try {
		const url = new URL("/search", SEARXNG_URL);
		url.searchParams.set("q", query);
		url.searchParams.set("format", "json");
		const res = await fetch(url, {
			signal: controller.signal,
			headers: { Accept: "application/json" },
		});
		if (!res.ok) return null;
		const data = (await res.json()) as { results?: unknown[] };
		return data.results?.length ?? 0;
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
	}
}

export default function (pi: ExtensionAPI) {
	pi.registerCommand("searxng-status", {
		description: "Check local SearXNG container health (Docker, /healthz, sample search)",
		handler: async (_args, ctx) => {
			const lines: string[] = ["SearXNG Status", "──────────────"];

			const docker = await checkDocker();
			if (!docker.running) {
				lines.push(`Container:   NOT RUNNING`);
				lines.push(`Start with:  docker start ${CONTAINER_NAME}`);
				lines.push(`Or create:   docker run -d --name ${CONTAINER_NAME} --restart unless-stopped -p 8888:8080 -v ~/.config/searxng:/etc/searxng searxng/searxng`);
				ctx.ui.notify(lines.join("\n"), "warn");
				return;
			}
			lines.push(`Container:   running (${docker.uptime})`);
			lines.push(`Image:       ${docker.image ?? "?"}`);

			const probe = await probeSearxng();
			if (probe.ok) {
				lines.push(`HTTP probe:  ${probe.status} (${probe.latencyMs}ms)`);
			} else {
				lines.push(`HTTP probe:  FAILED (${probe.error ?? probe.status})`);
				ctx.ui.notify(lines.join("\n"), "warn");
				return;
			}

			const sample = await countResults("test");
			lines.push(
				sample === null
					? `Sample search: FAILED`
					: `Sample search: ${sample} results for "test"`,
			);
			lines.push(`Endpoint:    ${SEARXNG_URL}`);

			ctx.ui.notify(lines.join("\n"), "info");
		},
	});
}
