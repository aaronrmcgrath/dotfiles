#!/usr/bin/env node
// Manual, read-only GPU monitor. Samples amd-smi for a window, waits, then samples again.
// Never signals processes, never changes GPU state, never runs in the background.
// Usage: node gpu-monitor.mjs [--window 30] [--gap 45] [--interval 5] [--gpu 0] [--json] [--out <file>]
//        [--watch-after <pid>] [--watch-timeout 3600]
// --watch-after waits until the PID exits (polled with kill -0, which sends no signal) before sampling.
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const args = process.argv.slice(2);
const flag = (name, dflt) => {
	const i = args.indexOf(name);
	return i >= 0 ? args[i + 1] : dflt;
};
const windowSec = Number(flag("--window", "30"));
const gapSec = Number(flag("--gap", "45"));
const intervalSec = Number(flag("--interval", "5"));
const gpuId = flag("--gpu", "0");
const asJson = args.includes("--json");
const watchPid = flag("--watch-after", null);
const watchTimeoutSec = Number(flag("--watch-timeout", "3600"));
const outFile = flag("--out", join(homedir(), ".pi", "agent", "logs", "gpu-monitor.jsonl"));

const AMD = "amd-smi";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const val = (x) => (x && typeof x === "object" && "value" in x ? x.value : x);
const num = (x) => (typeof x === "number" ? x : Number.isFinite(Number(x)) && x !== "" && x !== null && x !== "N/A" ? Number(x) : null);

// Every amd-smi call is read-only: it queries metrics or process lists and changes nothing.
function query(extra) {
	const res = spawnSync(AMD, ["metric", ...extra, "--json", "-g", gpuId], { encoding: "utf8", timeout: 10_000 });
	if (res.status !== 0) throw new Error(`amd-smi metric failed: ${res.stderr || res.error?.message || "no output"}`);
	return JSON.parse(res.stdout).gpu_data[0];
}

function processes() {
	const res = spawnSync(AMD, ["process", "--json", "-g", gpuId], { encoding: "utf8", timeout: 10_000 });
	if (res.status !== 0) return [];
	const d = JSON.parse(res.stdout);
	const gpu = (Array.isArray(d) ? d : [d]).find((g) => String(g.gpu) === gpuId);
	return (gpu?.process_list ?? []).map((p) => {
		const info = p.process_info ?? {};
		return {
			pid: info.pid,
			name: info.name && info.name !== "N/A" ? info.name : null,
			vramMb: Math.round((val(info.memory_usage?.vram_mem) ?? 0) / 1_048_576),
			gfxNs: val(info.usage?.gfx),
		};
	});
}

function sample() {
	const g = query(["-u", "-p", "-t", "-m", "-c", "-f"]);
	const clk = g.clock ?? {};
	const gfxMax = num(val(clk.gfx_0?.max_clk)) ?? null;
	return {
		ts: new Date().toISOString(),
		gfxBusyPct: num(val(g.usage?.gfx_activity)),
		umcBusyPct: num(val(g.usage?.umc_activity)),
		powerW: num(val(g.power?.socket_power)),
		throttle: g.power?.throttle_status ?? null,
		tempEdgeC: num(val(g.temperature?.edge)),
		tempHotspotC: num(val(g.temperature?.hotspot)),
		tempMemC: num(val(g.temperature?.mem)),
		fanPct: num(val(g.fan?.usage)),
		gfxClkMhz: num(val(clk.gfx_0?.clk)),
		gfxClkMaxMhz: gfxMax,
		memClkMhz: num(val(clk.mem_0?.clk)),
		vramUsedMb: num(val(g.mem_usage?.used_vram)),
		vramTotalMb: num(val(g.mem_usage?.total_vram)),
		processes: processes(),
	};
}

const avg = (xs) => {
	const v = xs.filter((x) => x !== null);
	return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : null;
};
const max = (xs) => {
	const v = xs.filter((x) => x !== null);
	return v.length ? Math.max(...v) : null;
};

function summarize(samples) {
	const pick = (k) => samples.map((s) => s[k]);
	return {
		samples: samples.length,
		gfxBusyPctAvg: avg(pick("gfxBusyPct")),
		gfxBusyPctMax: max(pick("gfxBusyPct")),
		powerWAvg: avg(pick("powerW")),
		powerWMax: max(pick("powerW")),
		tempEdgeCMax: max(pick("tempEdgeC")),
		tempHotspotCMax: max(pick("tempHotspotC")),
		tempMemCMax: max(pick("tempMemC")),
		gfxClkMhzAvg: avg(pick("gfxClkMhz")),
		gfxClkMhzMin: (() => {
			const v = pick("gfxClkMhz").filter((x) => x !== null);
			return v.length ? Math.min(...v) : null;
		})(),
		gfxClkMaxMhz: max(pick("gfxClkMaxMhz")),
		vramUsedMbMax: max(pick("vramUsedMb")),
		vramTotalMb: samples.at(-1)?.vramTotalMb ?? null,
		throttleStates: [...new Set(pick("throttle").filter(Boolean))],
	};
}

async function collect(label, seconds) {
	const samples = [];
	const end = Date.now() + seconds * 1000;
	while (Date.now() < end) {
		try {
			samples.push(sample());
		} catch (err) {
			samples.push({ ts: new Date().toISOString(), error: err.message });
		}
		await sleep(intervalSec * 1000);
	}
	return { label, samples: samples.filter((s) => !s.error), errors: samples.filter((s) => s.error).length };
}

function fmt(report) {
	const lines = [];
	for (const w of report.windows) {
		const s = w.summary;
		lines.push(`== ${w.label} (${s.samples} samples${w.errors ? `, ${w.errors} errors` : ""})`);
		lines.push(`  GPU busy     avg ${s.gfxBusyPctAvg ?? "n/a"}%  max ${s.gfxBusyPctMax ?? "n/a"}%`);
		lines.push(`  Power        avg ${s.powerWAvg ?? "n/a"} W  max ${s.powerWMax ?? "n/a"} W`);
		lines.push(`  Temp         edge max ${s.tempEdgeCMax ?? "n/a"} C  hotspot max ${s.tempHotspotCMax ?? "n/a"} C  mem max ${s.tempMemCMax ?? "n/a"} C`);
		lines.push(`  GFX clock    avg ${s.gfxClkMhzAvg ?? "n/a"} MHz  min ${s.gfxClkMhzMin ?? "n/a"}  peak cap ${s.gfxClkMaxMhz ?? "n/a"}`);
		lines.push(`  VRAM         max ${s.vramUsedMbMax ?? "n/a"} / ${s.vramTotalMb ?? "n/a"} MB`);
		lines.push(`  Throttle     ${s.throttleStates.join(", ") || "n/a"}`);
		const last = w.samples.at(-1);
		const procs = last?.processes ?? [];
		lines.push(`  Processes    ${procs.length ? procs.map((p) => `pid ${p.pid}${p.name ? ` (${p.name})` : ""} ${p.vramMb} MB VRAM`).join("; ") : "none"}`);
	}
	return lines.join("\n");
}

const startedAt = new Date().toISOString();
console.log(`gpu-monitor: GPU ${gpuId}, window ${windowSec}s, gap ${gapSec}s, sample every ${intervalSec}s (read-only)`);

// Probe with signal 0: checks the process exists without signalling it.
function pidAlive(pid) {
	try {
		process.kill(Number(pid), 0);
		return true;
	} catch (err) {
		return err.code === "EPERM";
	}
}

async function waitForExit(pid, timeoutSec) {
	const deadline = Date.now() + timeoutSec * 1000;
	while (pidAlive(pid)) {
		if (Date.now() >= deadline) return false;
		await sleep(2000);
	}
	return true;
}

if (watchPid) {
	console.log(`waiting for PID ${watchPid} to exit (timeout ${watchTimeoutSec}s, nothing is signalled)...`);
	const exited = await waitForExit(watchPid, watchTimeoutSec);
	console.log(exited ? `PID ${watchPid} exited; sampling.` : `PID ${watchPid} still running after timeout; sampling anyway.`);
}

const first = await collect("window 1", windowSec);
console.log(`  window 1 done; waiting ${gapSec}s before window 2...`);
await sleep(gapSec * 1000);
const second = await collect("window 2", windowSec);

const windows = [first, second].map((w) => ({ label: w.label, errors: w.errors, summary: summarize(w.samples), samples: w.samples }));
const report = { startedAt, finishedAt: new Date().toISOString(), gpu: gpuId, watchAfterPid: watchPid, windows };

mkdirSync(dirname(outFile), { recursive: true });
appendFileSync(outFile, JSON.stringify(report) + "\n");

console.log("");
console.log(asJson ? JSON.stringify(report, null, 2) : fmt(report));
console.log(`\nlogged to ${outFile}`);
