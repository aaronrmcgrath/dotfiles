#!/usr/bin/env node
// Roll up cloud spend, local coder work and a 100%-cloud counterfactual per session.
// Usage: node usage-report.mjs [--csv <file>] [--session <id>] [--since YYYY-MM-DD]
// Reads ~/.pi/agent/sessions/**/*.jsonl and ~/.pi/agent/logs/local-routing.jsonl. Read-only.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

const args = process.argv.slice(2);
const flag = (name) => {
	const i = args.indexOf(name);
	return i >= 0 ? args[i + 1] : undefined;
};
const csvOut = flag("--csv");
const onlySession = flag("--session");
const since = flag("--since");

const AGENT = join(homedir(), ".pi", "agent");
const SESSIONS = join(AGENT, "sessions");
const ROUTING = join(AGENT, "logs", "local-routing.jsonl");

// Counterfactual rates in $ per 1M tokens: all session tokens re-priced as if billed at one model.
// Haiku is the cheap baseline; Gemini is the pricier one. Negative savings means that model would have cost less.
// Derived from billed costs in session logs (Haiku: 0.431 in / 2.217 out / 0.050 cache read / 0.591 cache write).
const RATES = {
	haiku: { input: 0.431, output: 2.217, cacheRead: 0.05, cacheWrite: 0.591 },
	gemini: { input: 3.0, output: 15.0, cacheRead: 0.15, cacheWrite: 3.0 },
};

function listJsonl(dir) {
	if (!existsSync(dir)) return [];
	const out = [];
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		if (statSync(p).isDirectory()) out.push(...listJsonl(p));
		else if (name.endsWith(".jsonl")) out.push(p);
	}
	return out;
}

function readJsonl(file) {
	return readFileSync(file, "utf8")
		.split("\n")
		.filter(Boolean)
		.flatMap((l) => {
			try {
				return [JSON.parse(l)];
			} catch {
				return [];
			}
		});
}

const cost = (usage, rates) =>
	((usage.input ?? 0) * rates.input +
		(usage.output ?? 0) * rates.output +
		(usage.cacheRead ?? 0) * rates.cacheRead +
		(usage.cacheWrite ?? 0) * rates.cacheWrite) /
	1e6;

// Session summaries keyed by id.
const sessions = new Map();

function sessionFor(id) {
	if (!sessions.has(id)) {
		sessions.set(id, {
			id,
			project: "",
			start: null,
			end: null,
			cloudTurns: 0,
			localTurns: 0,
			cloudCost: 0,
			cloudTokens: 0,
			localTokens: 0,
			cloudInput: 0,
			cloudOutput: 0,
			cloudCacheRead: 0,
			cloudCacheWrite: 0,
			counterHaiku: 0,
			counterGemini: 0,
			coderCalls: 0,
			coderOk: 0,
			coderEscalated: 0,
			coderMs: [],
			localPromptTokens: 0,
			localEvalTokens: 0,
		});
	}
	return sessions.get(id);
}

for (const file of listJsonl(SESSIONS)) {
	const header = readJsonl(file).find((r) => r.type === "session");
	const id = header?.id ?? basename(file).replace(/^.*_/, "").replace(/\.jsonl$/, "");
	if (onlySession && id !== onlySession) continue;
	const s = sessionFor(id);
	s.project = header?.cwd ?? dirname(file);
	for (const r of readJsonl(file)) {
		if (r.timestamp) {
			s.start = !s.start || r.timestamp < s.start ? r.timestamp : s.start;
			s.end = !s.end || r.timestamp > s.end ? r.timestamp : s.end;
		}
		if (r.type !== "message" || r.message?.role !== "assistant" || !r.message.usage) continue;
		const m = r.message;
		const u = m.usage;
		const tokens = u.totalTokens ?? (u.input ?? 0) + (u.output ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0);
		if (m.provider === "ollama") {
			s.localTurns++;
			s.localTokens += tokens;
		} else {
			s.cloudTurns++;
			s.cloudTokens += tokens;
			s.cloudCost += u.cost?.total ?? 0;
			s.cloudInput += u.input ?? 0;
			s.cloudOutput += u.output ?? 0;
			s.cloudCacheRead += u.cacheRead ?? 0;
			s.cloudCacheWrite += u.cacheWrite ?? 0;
		}
		// Counterfactual covers every token, local or cloud, as if billed by a cloud model.
		s.counterHaiku += cost(u, RATES.haiku);
		s.counterGemini += cost(u, RATES.gemini);
	}
}

// Local coder outcomes from the routing log, attributed by session id.
if (existsSync(ROUTING)) {
	for (const r of readJsonl(ROUTING)) {
		if (!r.session) continue;
		if (onlySession && r.session !== onlySession) continue;
		if (r.role === "coder" && r.outcome === true) {
			const s = sessionFor(r.session);
			s.coderCalls++;
			if (r.ok) s.coderOk++;
			if (r.escalated) s.coderEscalated++;
		}
		if (r.role === "call" && typeof r.ms === "number") sessionFor(r.session).coderMs.push(r.ms);
		if (r.role === "coder" && r.model && (r.promptTokens || r.evalTokens)) {
			const s = sessionFor(r.session ?? "unattributed");
			s.localPromptTokens += r.promptTokens ?? 0;
			s.localEvalTokens += r.evalTokens ?? 0;
		}
	}
}

// GPU samples from gpu-sampler.mjs, joined to each session by time window.
const GPU_LOG = join(AGENT, "logs", "gpu.csv");
const GPU_BUSY_PCT = 20;
function loadGpuSamples() {
	if (!existsSync(GPU_LOG)) return [];
	const [, ...lines] = readFileSync(GPU_LOG, "utf8").trim().split("\n");
	return lines.flatMap((l) => {
		const [ts, gpu, busy, power] = l.split(",");
		if (gpu !== "0" || Number.isNaN(Number(busy))) return [];
		return [{ t: Date.parse(ts), busy: Number(busy), power: Number(power) }];
	});
}
const gpuSamples = loadGpuSamples();

// gpu-monitor.mjs runs, matched to sessions by time overlap with the session span.
const MONITOR_LOG = join(AGENT, "logs", "gpu-monitor.jsonl");
function loadMonitorRuns() {
	if (!existsSync(MONITOR_LOG)) return [];
	return readJsonl(MONITOR_LOG).map((r) => ({
		start: Date.parse(r.startedAt),
		end: Date.parse(r.finishedAt),
		peakTempC: Math.max(
			...r.windows.map((w) => w.summary.tempHotspotCMax ?? 0),
		),
		throttled: r.windows.some((w) => w.summary.throttleStates.some((t) => t !== "" && t !== "N/A")),
		throttleStates: [...new Set(r.windows.flatMap((w) => w.summary.throttleStates))],
	}));
}
const monitorRuns = loadMonitorRuns();

function monitorStats(start, end) {
	if (!start || !end) return { runs: 0, peakHotspotC: null, throttleStates: [] };
	const from = Date.parse(start);
	const to = Date.parse(end);
	const hits = monitorRuns.filter((m) => m.end >= from && m.start <= to);
	return {
		runs: hits.length,
		peakHotspotC: hits.length ? Math.max(...hits.map((m) => m.peakTempC)) : null,
		throttleStates: [...new Set(hits.flatMap((m) => m.throttleStates))],
	};
}

// Each sample represents the interval since the previous one, capped so gaps don't inflate busy time.
function gpuStats(start, end) {
	if (!start || !end) return { busySec: 0, avgPower: null, samples: 0 };
	const from = Date.parse(start);
	const to = Date.parse(end);
	const win = gpuSamples.filter((s) => s.t >= from && s.t <= to);
	const MAX_GAP_MS = 60_000;
	let busySec = 0;
	for (let i = 1; i < win.length; i++) {
		const dt = Math.min(win[i].t - win[i - 1].t, MAX_GAP_MS) / 1000;
		if (win[i - 1].busy >= GPU_BUSY_PCT) busySec += dt;
	}
	const powers = win.map((s) => s.power).filter((p) => !Number.isNaN(p));
	const avgPower = powers.length ? powers.reduce((a, b) => a + b, 0) / powers.length : null;
	return { busySec: Math.round(busySec), avgPower, samples: win.length };
}

// Energy (kWh) drawn by the GPU during a session window, integrated from power samples.
// Only samples from gpu-sampler.mjs exist, so older sessions return null (no measurement).
function gpuEnergyKwh(start, end) {
	if (!start || !end || gpuSamples.length === 0) return null;
	const from = Date.parse(start);
	const to = Date.parse(end);
	const win = gpuSamples.filter((s) => s.t >= from && s.t <= to && !Number.isNaN(s.power));
	if (win.length < 2) return null;
	const MAX_GAP_MS = 60_000;
	let joules = 0;
	for (let i = 1; i < win.length; i++) {
		const dt = Math.min(win[i].t - win[i - 1].t, MAX_GAP_MS) / 1000;
		joules += ((win[i].power + win[i - 1].power) / 2) * dt;
	}
	return joules / 3.6e6;
}

// Electricity valued at the export rate: energy you'd otherwise have sold back.
const EXPORT_RATE_PER_KWH = 0.11;

// Average GPU draw while busy (>=50%), from gpu.csv samples. Used to estimate sessions without GPU data.
const BUSY_DRAW_W = 167;

// Line items for local work. Haiku value = the cloud price of the same measured tokens.
// Energy is measured from gpu.csv when samples cover the session; otherwise estimated from the
// coder's active time (logged ms) x BUSY_DRAW_W, and tagged "estimated".
function localLine(s) {
	const haikuValue =
		(s.localPromptTokens * RATES.haiku.input + s.localEvalTokens * RATES.haiku.output) / 1e6;
	const measured = gpuEnergyKwh(s.start, s.end);
	const activeMs = s.coderMs.reduce((a, b) => a + b, 0);
	const kwh = measured ?? (activeMs / 3.6e6) * (BUSY_DRAW_W / 1000);
	const source = measured === null ? (activeMs > 0 ? "estimated" : "none") : "measured";
	const energyCost = kwh * EXPORT_RATE_PER_KWH;
	const netSavings = haikuValue - energyCost;
	return { haikuValue, kwh, energyCost, netSavings, source };
}

// Heuristic: a monitor run in this session hit a hot or throttled GPU, and this session's coder
// latency was above the all-session median. Suggests the GPU may be the bottleneck. Not proof.
const HOT_HOTSPOT_C = 99;
function bottleneckSuspect(s, medianLatency) {
	const m = monitorStats(s.start, s.end);
	if (!m.runs || medianLatency === null) return false;
	const hot = m.peakHotspotC !== null && m.peakHotspotC > HOT_HOTSPOT_C;
	const throttled = m.throttleStates.some((t) => t && t !== "N/A" && t !== "NONE");
	const own = median(s.coderMs);
	return (hot || throttled) && own !== null && own > medianLatency;
}

const median = (xs) => {
	if (!xs.length) return null;
	const v = [...xs].sort((a, b) => a - b);
	return Math.round(v[Math.floor(v.length / 2)]);
};

let rows = [...sessions.values()].filter((s) => s.cloudTurns + s.localTurns > 0 || s.coderCalls > 0);
if (since) rows = rows.filter((s) => s.start && s.start.slice(0, 10) >= since);
rows.sort((a, b) => (a.start ?? "").localeCompare(b.start ?? ""));

const f = (n) => (n === null || n === undefined || Number.isNaN(n) ? "" : n);
const usd = (n) => `$${n.toFixed(2)}`;

const header = [
	"session",
	"start",
	"project",
	"cloud_turns",
	"cloud_tokens",
	"cloud_cost_usd",
	"local_turns",
	"local_tokens",
	"coder_calls",
	"coder_ok",
	"coder_escalated",
	"coder_median_ms",
	"gpu_busy_sec",
	"gpu_avg_power_w",
	"monitor_runs",
	"monitor_peak_hotspot_c",
	"monitor_throttle_states",
	"gpu_bottleneck_suspect",
	"counterfactual_haiku_usd",
	"counterfactual_gemini_usd",
	"savings_vs_haiku_usd",
	"savings_vs_gemini_usd",
	"local_prompt_tokens",
	"local_eval_tokens",
	"local_haiku_value_usd",
	"local_energy_kwh",
	"local_energy_cost_usd",
	"local_net_savings_usd",
	"energy_source",
];

const allLatencies = rows.flatMap((s) => s.coderMs);
const medianLatency = median(allLatencies);

const csvRows = rows.map((s) => {
	const vsHaiku = s.counterHaiku - s.cloudCost;
	const vsGemini = s.counterGemini - s.cloudCost;
	const local = localLine(s);
	return [
		s.id,
		s.start ?? "",
		s.project,
		s.cloudTurns,
		s.cloudTokens,
		s.cloudCost.toFixed(4),
		s.localTurns,
		s.localTokens,
		s.coderCalls,
		s.coderOk,
		s.coderEscalated,
		f(median(s.coderMs)),
		gpuStats(s.start, s.end).busySec,
		f(gpuStats(s.start, s.end).avgPower === null ? null : Math.round(gpuStats(s.start, s.end).avgPower)),
		monitorStats(s.start, s.end).runs,
		f(monitorStats(s.start, s.end).peakHotspotC),
		monitorStats(s.start, s.end).throttleStates.join("|"),
		bottleneckSuspect(s, medianLatency) ? "yes" : "no",
		s.counterHaiku.toFixed(4),
		s.counterGemini.toFixed(4),
		vsHaiku.toFixed(4),
		vsGemini.toFixed(4),
		s.localPromptTokens,
		s.localEvalTokens,
		local.haikuValue.toFixed(4),
		local.kwh.toFixed(4),
		local.energyCost.toFixed(4),
		local.netSavings.toFixed(4),
		local.source,
	];
});

if (csvOut) {
	mkdirSync(dirname(csvOut), { recursive: true });
	const esc = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
	writeFileSync(csvOut, [header, ...csvRows].map((r) => r.map(esc).join(",")).join("\n") + "\n");
	console.log(`wrote ${rows.length} session(s) to ${csvOut}`);
}

// Console summary.
const total = rows.reduce(
	(t, s) => {
		const local = localLine(s);
		return {
			cloud: t.cloud + s.cloudCost,
			haiku: t.haiku + s.counterHaiku,
			gemini: t.gemini + s.counterGemini,
			coder: t.coder + s.coderCalls,
			coderOk: t.coderOk + s.coderOk,
			esc: t.esc + s.coderEscalated,
			promptTok: t.promptTok + s.localPromptTokens,
			evalTok: t.evalTok + s.localEvalTokens,
			localHaiku: t.localHaiku + local.haikuValue,
			measKwh: t.measKwh + (local.source === "measured" ? local.kwh : 0),
			estKwh: t.estKwh + (local.source === "estimated" ? local.kwh : 0),
			measHaiku: t.measHaiku + (local.source === "measured" ? local.haikuValue : 0),
			estHaiku: t.estHaiku + (local.source === "estimated" ? local.haikuValue : 0),
			measCost: t.measCost + (local.source === "measured" ? local.energyCost : 0),
			estCost: t.estCost + (local.source === "estimated" ? local.energyCost : 0),
			measSessions: t.measSessions + (local.source === "measured" ? 1 : 0),
			estSessions: t.estSessions + (local.source === "estimated" ? 1 : 0),
		};
	},
	{ cloud: 0, haiku: 0, gemini: 0, coder: 0, coderOk: 0, esc: 0, promptTok: 0, evalTok: 0, localHaiku: 0, measKwh: 0, estKwh: 0, measHaiku: 0, estHaiku: 0, measCost: 0, estCost: 0, measSessions: 0, estSessions: 0 },
);

console.log(`\nSessions: ${rows.length}`);
for (const s of rows) {
	const short = s.id.slice(0, 8);
	console.log(
		`  ${short}  ${(s.start ?? "").slice(0, 16).padEnd(16)}  cloud ${usd(s.cloudCost).padStart(7)}  ` +
			`local coder ${String(s.coderCalls).padStart(3)} calls (${s.coderOk} ok, ${s.coderEscalated} esc)  ` +
			`vs haiku ${usd(s.counterHaiku - s.cloudCost)} vs gemini ${usd(s.counterGemini - s.cloudCost)}`,
	);
}
const totalTokens = total.promptTok + total.evalTok;
const netMeasured = total.measHaiku - total.measCost;
const netEstimated = total.estHaiku - total.estCost;
const netLocal = netMeasured + netEstimated;
const haikuCloudDelta = total.haiku - total.cloud;
console.log(
	`\nTotal cloud spend:       ${usd(total.cloud)}\n` +
		`Counterfactual (Haiku):  ${usd(total.haiku)}  delta ${usd(haikuCloudDelta)}\n` +
		`Counterfactual (Gemini): ${usd(total.gemini)}  delta ${usd(total.gemini - total.cloud)}\n` +
		`Local coder:             ${total.coder} calls, ${total.coderOk} ok, ${total.esc} escalated\n` +
		`\nLocal work (measured tokens, Ollama):\n` +
		`  Tokens in / out        ${total.promptTok.toLocaleString()} / ${total.evalTok.toLocaleString()}  (${(total.promptTok + total.evalTok).toLocaleString()} total)\n` +
		`  Haiku value            ${usd(total.localHaiku)}  (same tokens at Haiku rates)\n` +
		`  Energy, measured       ${(total.measKwh).toFixed(3)} kWh  (${total.measSessions} session(s), gpu.csv)\n` +
		`  Energy, estimated      ${(total.estKwh).toFixed(3)} kWh  (${total.estSessions} session(s), coder time x ${BUSY_DRAW_W} W)\n` +
		`  Credit opportunity     -${usd(total.measCost + total.estCost)}  (${(total.measKwh + total.estKwh).toFixed(3)} kWh x $${EXPORT_RATE_PER_KWH}/kWh export)\n` +
		`  Net local, measured    ${usd(netMeasured)}\n` +
		`  Net local, estimated   ${usd(netEstimated)}\n` +
		`\nEstimated local savings (conservative): ${usd(netLocal)}\n` +
		`  Cloud-vs-cloud delta ${usd(haikuCloudDelta)} is separate; it is not local savings.`,
);
