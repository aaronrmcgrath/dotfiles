#!/usr/bin/env node
// Sample GPU utilisation, VRAM and power via amd-smi into logs/gpu.csv.
// Usage: node gpu-sampler.mjs [--interval 30] [--out <file>] [--once]
// Run in the background during coding sessions, or use --once for a single row.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const args = process.argv.slice(2);
const flag = (name, dflt) => {
	const i = args.indexOf(name);
	return i >= 0 ? args[i + 1] : dflt;
};
const intervalSec = Number(flag("--interval", "30"));
const out = flag("--out", join(homedir(), ".pi", "agent", "logs", "gpu.csv"));
const once = args.includes("--once");

const HEADER = ["ts", "gpu", "gfx_busy_pct", "power_w", "vram_used_mb", "vram_total_mb", "throttle"];

// Map AMD SMI's CSV columns into the fields we keep. Column names come from `amd-smi metric --csv`.
function sample() {
	const res = spawnSync("amd-smi", ["metric", "--usage", "--power", "--mem-usage", "--csv"], {
		encoding: "utf8",
		timeout: 10_000,
	});
	if (res.status !== 0 || !res.stdout) {
		throw new Error(`amd-smi failed: ${res.stderr || res.error?.message || "no output"}`);
	}
	const [headerLine, ...lines] = res.stdout.trim().split("\n");
	const cols = headerLine.split(",");
	const ts = new Date().toISOString();
	const rows = [];
	for (const line of lines) {
		// Split only on commas outside quoted lists so per-field arrays stay intact.
		const cells = line.match(/("[^"]*"|[^,]+)/g) ?? [];
		const get = (name) => {
			const i = cols.indexOf(name);
			return i >= 0 ? (cells[i] ?? "").replace(/"/g, "") : "";
		};
		const gpu = get("gpu");
		if (gpu === "") continue;
		rows.push([
			ts,
			gpu,
			get("gfx_activity"),
			get("socket_power"),
			get("used_vram"),
			get("total_vram"),
			get("throttle_status"),
		]);
	}
	return rows;
}

function ensureHeader() {
	mkdirSync(dirname(out), { recursive: true });
	if (!existsSync(out)) writeFileSync(out, `${HEADER.join(",")}\n`);
}

function tick() {
	try {
		const rows = sample();
		if (rows.length) appendFileSync(out, rows.map((r) => r.join(",")).join("\n") + "\n");
		return rows.length;
	} catch (err) {
		console.error(`gpu-sampler: ${err.message}`);
		return 0;
	}
}

ensureHeader();

if (once) {
	const n = tick();
	console.log(`wrote ${n} row(s) to ${out}`);
	process.exit(n ? 0 : 1);
}

console.log(`sampling every ${intervalSec}s into ${out} (ctrl-c to stop)`);
const timer = setInterval(tick, intervalSec * 1000);
tick();
const stop = () => {
	clearInterval(timer);
	process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
