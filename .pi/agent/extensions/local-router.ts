import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

// The driver model runs every turn. GDScript function bodies are written by the coder
// through the gd_write_func tool (godot-tools.ts), not by switching models mid-turn.
// Read on every route, so edits to the config apply without a /reload.
const CONFIG_FILE = join(homedir(), ".pi", "agent", "local-auto.json");
const LOG_FILE = join(homedir(), ".pi", "agent", "logs", "local-routing.jsonl");

interface ModelRef {
	provider: string;
	id: string;
}

type ModeName = "local" | "hybrid" | "cloud";

interface AutoConfig {
	mode?: ModeName;
	driver: ModelRef;
	fallback: ModelRef;
	coder?: boolean;
	aliases?: Record<string, ModelRef>;
}

const DEFAULT_LOCAL: ModelRef = { provider: "ollama", id: "qwen35-ext" };
const DEFAULT_CLOUD: ModelRef = { provider: "openrouter", id: "anthropic/claude-haiku-5.5" };

function logDecision(entry: Record<string, unknown>) {
	try {
		mkdirSync(dirname(LOG_FILE), { recursive: true });
		appendFileSync(LOG_FILE, `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`);
	} catch {
		// Logging must never break a request.
	}
}

function loadConfig(): AutoConfig {
	const cfg = JSON.parse(readFileSync(CONFIG_FILE, "utf8")) as Partial<AutoConfig>;
	for (const [role, ref] of [["driver", cfg.driver], ["fallback", cfg.fallback]] as const) {
		if (!ref?.provider || !ref?.id) throw new Error(`local-auto: ${CONFIG_FILE} needs ${role}.provider and ${role}.id`);
	}
	return cfg as AutoConfig;
}

function saveConfig(cfg: AutoConfig) {
	mkdirSync(dirname(CONFIG_FILE), { recursive: true });
	writeFileSync(CONFIG_FILE, `${JSON.stringify(cfg, null, 2)}\n`, "utf8");
}

export function resolveModelArg(
	arg: string,
	preferredProvider: string,
	aliases: Record<string, ModelRef> | undefined,
	registry: { find: (p: string, id: string) => any; getAll?: () => { provider: string; id: string }[] },
): ModelRef | undefined {
	const key = arg.trim();
	const lower = key.toLowerCase();
	if (aliases) {
		for (const [k, ref] of Object.entries(aliases)) {
			if (k.toLowerCase() === lower) return ref;
		}
	}
	if (key.includes("/")) {
		const slash = key.indexOf("/");
		const provider = key.slice(0, slash);
		const id = key.slice(slash + 1);
		if (registry.find(provider, id)) return { provider, id };
	}
	if (registry.find(preferredProvider, key)) return { provider: preferredProvider, id: key };
	const all = registry.getAll?.() ?? [];
	const byPref = all.find((m) => m.provider === preferredProvider && m.id.toLowerCase().includes(lower));
	if (byPref) return { provider: byPref.provider, id: byPref.id };
	const anyMatch = all.find((m) => `${m.provider}/${m.id}`.toLowerCase().includes(lower));
	return anyMatch ? { provider: anyMatch.provider, id: anyMatch.id } : undefined;
}

const VIRTUAL_AUTO: ModelRef = { provider: "local", id: "auto" };

const isSameModel = (ref: ModelRef, model: { provider: string; id: string }) =>
	model.provider === ref.provider && model.id === ref.id;

export default function (pi: ExtensionAPI) {
	pi.registerVirtualModel({
		provider: "local",
		id: "auto",
		name: "Local Auto",
		thinkingLevels: ["off"],
		route(request, ctx) {
			const cfg = loadConfig();
			const session = ctx.sessionManager.getSessionId();

			// Mid-turn requests stay on the model that answered: switching loses the prompt cache.
			if (request.reason === "continuation" || request.reason === "direct") {
				if (request.previous) {
					const { model } = request.previous;
					logDecision({ session, reason: request.reason, model: `${model.provider}/${model.id}`, role: "sticky", messages: request.messages.length });
					return { model, thinkingLevel: "off" };
				}
			}

			// A failed driver request retries on the fallback. A failed fallback retries on the driver.
			const useFallback = request.reason === "retry" && request.failed !== undefined && isSameModel(cfg.driver, request.failed.model);
			const role = useFallback ? "fallback" : "driver";
			const ref = useFallback ? cfg.fallback : cfg.driver;
			const model = ctx.modelRegistry.find(ref.provider, ref.id);
			if (!model) throw new Error(`local router: ${ref.provider}/${ref.id} is not in the model catalog`);
			const failed = request.failed;
			logDecision({
				session,
				reason: request.reason,
				model: `${ref.provider}/${ref.id}`,
				role,
				messages: request.messages.length,
				...(failed ? { failedModel: `${failed.model.provider}/${failed.model.id}`, stopReason: failed.message.stopReason, error: failed.message.errorMessage?.slice(0, 300) } : {}),
			});
			return { model, thinkingLevel: "off" };
		},
	});

	pi.on("model_select", async (event, ctx) => {
		const m = event.model;
		if (!m || (m.provider === "local" && m.id === "auto")) return;
		if (/fable|opus/i.test(m.id) && ctx.hasUI) {
			ctx.ui.notify(
				`Heads up: switched directly to ${m.provider}/${m.id} (bypasses local/auto and can be expensive). Use /model local/auto + /mode to stay on defaults.`,
				"warning",
			);
		}
	});

	pi.registerCommand("mode", {
		description: "Switch local/auto mode: /mode [local|hybrid|cloud] [model_or_nickname]",
		handler: async (args, ctx) => {
			const cfg = loadConfig();
			const parts = (args ?? "").trim().split(/\s+/).filter(Boolean);
			const showStatus = () => {
				const curMode = cfg.mode ?? (cfg.driver.provider === "ollama" ? "local" : cfg.coder === false ? "cloud" : "hybrid");
				const aliasNames = Object.keys(cfg.aliases ?? {}).join(", ") || "(none)";
				ctx.ui.notify(
					`mode: ${curMode}\ndriver: ${cfg.driver.provider}/${cfg.driver.id}\nfallback: ${cfg.fallback.provider}/${cfg.fallback.id}\nlocal coder: ${cfg.coder === false ? "off" : "on"}\naliases: ${aliasNames}`,
					"info",
				);
			};

			let mode: ModeName;
			if (!parts.length) {
				if (!ctx.hasUI || typeof ctx.ui.select !== "function") {
					showStatus();
					return;
				}
				const curMode = cfg.mode ?? (cfg.driver.provider === "ollama" ? "local" : cfg.coder === false ? "cloud" : "hybrid");
				const pick = await ctx.ui.select(`Select mode (current: ${curMode} / ${cfg.driver.id})`, [
					"hybrid — cloud driver + local coder",
					"cloud — cloud driver, no local coder",
					"local — local driver + local coder",
					"status — show current config",
				]);
				if (!pick) return;
				if (pick.startsWith("status")) {
					showStatus();
					return;
				}
				mode = pick.split(" ")[0] as ModeName;
			} else {
				const rawMode = parts[0].toLowerCase();
				if (!["local", "hybrid", "cloud"].includes(rawMode)) {
					ctx.ui.notify("Usage: /mode [local|hybrid|cloud] [model_or_nickname]", "warning");
					return;
				}
				mode = rawMode as ModeName;
			}

			const preferredProvider = mode === "local" ? "ollama" : "openrouter";
			let driver: ModelRef = mode === "local" ? DEFAULT_LOCAL : DEFAULT_CLOUD;

			if (parts[1]) {
				const resolved = resolveModelArg(parts[1], preferredProvider, cfg.aliases, ctx.modelRegistry);
				if (!resolved) {
					ctx.ui.notify(`Model '${parts[1]}' not found in aliases or model catalog.`, "warning");
					return;
				}
				driver = resolved;
			} else if (ctx.hasUI && typeof ctx.ui.select === "function") {
				const seen = new Set<string>();
				const choices: { label: string; ref: ModelRef }[] = [];
				const addChoice = (label: string, ref: ModelRef) => {
					const k = `${ref.provider}/${ref.id}`;
					if (seen.has(k)) return;
					seen.add(k);
					choices.push({ label, ref });
				};
				addChoice(`${driver.id} (default)`, driver);
				for (const [alias, ref] of Object.entries(cfg.aliases ?? {})) {
					if (ref.provider === preferredProvider) addChoice(`${alias} → ${ref.id}`, ref);
				}
				for (const m of ctx.modelRegistry.getAll?.() ?? []) {
					if (m.provider === preferredProvider) addChoice(m.id, { provider: m.provider, id: m.id });
				}
				const picked = await ctx.ui.select(`Pick parent model for ${mode}`, choices.map((c) => c.label));
				if (!picked) return;
				const match = choices.find((c) => c.label === picked);
				if (match) driver = match.ref;
			}

			const fallback: ModelRef = mode === "local" ? DEFAULT_CLOUD : DEFAULT_LOCAL;
			const next: AutoConfig = {
				...cfg,
				mode,
				driver,
				fallback,
				coder: mode !== "cloud",
			};
			saveConfig(next);
			let routeNote = "";
			let level: "info" | "warning" = "info";
			if (!ctx.model || !isSameModel(VIRTUAL_AUTO, ctx.model)) {
				const target = ctx.modelRegistry.find(VIRTUAL_AUTO.provider, VIRTUAL_AUTO.id);
				const ok = target ? await pi.setModel(target) : false;
				if (ok) routeNote = " (session switched back to local/auto)";
				else {
					level = "warning";
					routeNote = " (could not switch session to local/auto; run /model local/auto manually)";
				}
			}
			ctx.ui.notify(
				`Switched to ${mode}: driver=${driver.provider}/${driver.id}, local coder=${next.coder ? "on" : "off"}${routeNote}`,
				level,
			);
		},
	});

	pi.registerCommand("route-log", {
		description: "Show recent local-auto routing decisions",
		handler: async (args, ctx) => {
			const limit = Math.max(1, Math.min(200, Number.parseInt(args ?? "", 10) || 25));
			if (!existsSync(LOG_FILE)) {
				ctx.ui.notify("No routing decisions logged yet.", "info");
				return;
			}
			const recent = readFileSync(LOG_FILE, "utf8")
				.split("\n")
				.filter(Boolean)
				.slice(-limit)
				.map((l) => JSON.parse(l));
			const rows = recent.map((e) => `${e.ts.slice(11, 19)}  ${String(e.reason).padEnd(12)} ${e.role.padEnd(8)} ${e.model}  msgs=${e.messages}`);
			ctx.ui.notify([`last ${recent.length} decisions`, ...rows].join("\n"), "info");
		},
	});
}
