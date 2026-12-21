#!/usr/bin/env node
// Compare two gpu-monitor runs side by side, e.g. before and after a model swap.
// Usage: node gpu-monitor-compare.mjs <A> <B> [--log <file>]
// A and B are run indexes (0-based, as listed by --list) or ISO timestamps (prefix match on startedAt).
// Read-only: reads logs/gpu-monitor.jsonl and prints a table.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const flag = (name) => {
	const i = args.indexOf(name);
	return i >= 0 ? args[i + 1] : undefined;
};
const logFile = flag("--log") ?? join(homedir(), ".pi", "agent", "logs", "gpu-monitor.jsonl");
const positional = args.filter((a, i) => !a.startsWith("--") && (i === 0 || args[i - 1] !== "--log"));

if (!existsSync(logFile)) {
	console.error(`no log at ${logFile}`);
	process.exit(1);
}

const runs = readFileSync(logFile, "utf8")
	.split("\n")
	.filter(Boolean)
	.flatMap((l) => {
		try {
			return [JSON.parse(l)];
		} catch {
			return [];
		}
	});

if (args.includes("--list") || positional.length < 2) {
	runs.forEach((r, i) => {
		const ts = r.startedAt;
		const modes = r.windows?.map((w) => w.label).join(", ");
		console.log(`[${i}] ${ts}  GPU ${r.gpu}  ${modes}`);
	});
	if (!args.includes("--list")) console.error("\nusage: gpu-monitor-compare.mjs <A> <B>");
	process.exit(args.includes("--list") ? 0 : 1);
}

function pick(ref) {
	if (/^\d+$/.test(ref) && Number(ref) < runs.length) return runs[Number(ref)];
	const hit = runs.filter((r) => r.startedAt?.startsWith(ref));
	if (hit.length === 1) return hit[0];
	console.error(hit.length ? `ambiguous: ${ref} matches ${hit.length} runs` : `no run matches ${ref}`);
	process.exit(1);
}

// Pool all windows of a run into one set of numbers, so a run with 2 windows compares fairly.
function metrics(run) {
	const ws = run.windows.map((w) => w.summary);
	const max = (k) => Math.max(...ws.map((s) => s[k] ?? -Infinity).filter(Number.isFinite));
	const avg = (k) => {
		const v = ws.map((s) => s[k]).filter((x) => typeof x === "number");
		return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
	};
	const states = [...new Set(ws.flatMap((s) => s.throttleStates))];
	return {
		"gpu busy avg %": avg("gfxBusyPctAvg"),
		"power avg W": avg("powerWAvg"),
		"power max W": max("powerWMax"),
		"edge max C": max("tempEdgeCMax"),
		"hotspot max C": max("tempHotspotCMax"),
		"mem max C": max("tempMemCMax"),
		"gfx clk avg MHz": avg("gfxClkMhzAvg"),
		"gfx clk min MHz": Math.min(...ws.map((s) => s.gfxClkMhzMin ?? Infinity)),
		"vram max MB": max("vramUsedMbMax"),
		"throttle states": states.join("|") || "none",
	};
}

const a = pick(positional[0]);
const b = pick(positional[1]);
const ma = metrics(a);
const mb = metrics(b);

const fmt = (v) => (v === null || v === undefined || !Number.isFinite(v) ? "n/a" : Number.isInteger(v) ? String(v) : v.toFixed(1));
const delta = (x, y) => {
	if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return "";
	const d = y - x;
	return `${d > 0 ? "+" : ""}${fmt(d)}`;
};

const rows = Object.keys(ma).map((k) => [k, fmt(ma[k]), fmt(mb[k]), typeof ma[k] === "number" ? delta(ma[k], mb[k]) : ""]);
const headers = ["metric", "A", "B", "B-A"];
const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
const line = (cells) => cells.map((c, i) => String(c).padEnd(widths[i])).join("  ");

console.log(`A: ${a.startedAt}`);
console.log(`B: ${b.startedAt}\n`);
console.log(line(headers));
console.log(widths.map((w) => "-".repeat(w)).join("  "));
for (const r of rows) console.log(line(r));
