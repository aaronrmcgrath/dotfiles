#!/usr/bin/env node
// Summarise tool routing logs (gd_*, code_*, sec_scan). Usage: node gd-stats.mjs [logfile] [--session <id>]
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const sessionIdx = args.indexOf("--session");
const session = sessionIdx >= 0 ? args[sessionIdx + 1] : undefined;
const positional = args.filter((a, i) => a !== "--session" && (sessionIdx < 0 || i !== sessionIdx + 1));
const file = positional[0] || join(homedir(), ".pi", "agent", "logs", "local-routing.jsonl");

if (!existsSync(file)) {
	console.error(`no log at ${file}`);
	process.exit(1);
}

const rows = readFileSync(file, "utf8")
	.split("\n")
	.filter(Boolean)
	.map((l) => {
		try {
			return JSON.parse(l);
		} catch {
			return null;
		}
	})
	.filter((r) => r && (!session || r.session === session));

const count = (xs) => xs.reduce((m, x) => ((m[x] = (m[x] || 0) + 1), m), {});
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : "n/a");
const median = (xs) => {
	if (!xs.length) return "n/a";
	const s = [...xs].sort((a, b) => a - b);
	return `${Math.round(s[Math.floor(s.length / 2)])} ms`;
};

const calls = rows.filter((r) => r.role === "call");
const coder = rows.filter((r) => r.role === "coder" && r.outcome === true);
const coderCalls = rows.filter((r) => r.role === "coder" && r.outcome !== true);
const e2e = rows.filter((r) => r.role === "e2e");
const guard = rows.filter((r) => r.role === "guard");
const source = rows.filter((r) => r.role === "source");

console.log(`log: ${file}${session ? `  session: ${session}` : ""}  rows: ${rows.length}`);

console.log("\nTool calls (gd_*, code_*, sec_scan)");
const byTool = {};
for (const c of calls) (byTool[c.tool] ??= []).push(c);
const gdCalls = calls.filter((c) => String(c.tool || "").startsWith("gd_")).length;
const codeCalls = calls.filter((c) => String(c.tool || "").startsWith("code_") || c.tool === "sec_scan").length;
if (gdCalls || codeCalls) console.log(`  groups: gd_* ${gdCalls}  code_*/sec_scan ${codeCalls}`);
console.log(
	"  tool                 calls  ok    median",
);
for (const [tool, xs] of Object.entries(byTool).sort((a, b) => b[1].length - a[1].length)) {
	const ok = xs.filter((x) => x.ok).length;
	console.log(`  ${tool.padEnd(20)} ${String(xs.length).padStart(5)}  ${pct(ok, xs.length).padStart(4)}  ${median(xs.map((x) => x.ms))}`);
}
if (!calls.length) console.log("  none logged");

console.log("\nCoder (local model) writes");
const coderOk = coder.filter((c) => c.ok === true);
console.log(`  outcomes: ${coder.length}  ok: ${coderOk.length} (${pct(coderOk.length, coder.length)})`);
	console.log(`  model calls: ${coderCalls.length}  median ${median(coderCalls.map((c) => c.ms))}`);
	const okOf = (xs) => `${xs.filter((x) => x.ok).length}/${xs.length}`;
	const withCard = coder.filter((c) => c.card === true);
	const noCard = coder.filter((c) => c.card === false);
	if (withCard.length || noCard.length) console.log(`  card:     with ${withCard.length} (ok ${okOf(withCard)})  without ${noCard.length} (ok ${okOf(noCard)})`);
if (coder.length) {
	const attempts = count(coder.map((c) => String(c.attempts ?? "?")));
	console.log(`  attempts: ${Object.entries(attempts).map(([k, v]) => `${k}x${v}`).join("  ")}`);
	console.log(`  models:   ${Object.entries(count(coder.map((c) => c.model ?? "?"))).map(([k, v]) => `${k}x${v}`).join("  ")}`);
	const escalated = coder.filter((c) => c.escalated === true);
	if (escalated.length) console.log(`  escalated: ${escalated.length} (ok ${escalated.filter((c) => c.ok).length}) rescued by coder32`);
	const errs = count(coder.flatMap((c) => (Array.isArray(c.errors) ? c.errors : [])));
	if (Object.keys(errs).length) console.log(`  errors:   ${Object.entries(errs).map(([k, v]) => `${k}x${v}`).join("  ")}`);
	const tokens = coder.filter((c) => typeof c.promptTokens === "number");
	if (tokens.length) console.log(`  tokens:   prompt ${tokens.reduce((n, c) => n + c.promptTokens, 0)}  eval ${tokens.reduce((n, c) => n + (c.evalTokens ?? 0), 0)}  (${tokens.length} calls)`);
}

console.log("\nDirect-written bodies (source path)");
for (const [tool, n] of Object.entries(count(source.map((s) => s.tool || "gd_patch_func")))) console.log(`  ${tool} source: ${n}`);
if (!source.length) console.log("  none");

console.log("\nGuard blocks");
console.log(`  blocked: ${guard.length}`);
for (const [f, n] of Object.entries(count(guard.map((g) => g.file || g.tool || "?")))) console.log(`    ${n}x ${f}`);

console.log("\nE2E tests");
const e2eOk = e2e.filter((t) => t.ok).length;
console.log(`  runs: ${e2e.length}  passed: ${e2eOk}  failed: ${e2e.filter((t) => !t.ok && !t.hung).length}  hung: ${e2e.filter((t) => t.hung).length}`);
for (const t of e2e.filter((t) => !t.ok).slice(-5)) console.log(`    ${t.hung ? "HANG" : "FAIL"} ${t.test}: ${t.reason ?? ""}`);

const routing = rows.filter((r) => r.role && !["call", "coder", "guard", "e2e", "source"].includes(r.role));
if (routing.length) {
	console.log("\nRouting entries");
	for (const [role, n] of Object.entries(count(routing.map((r) => r.role)))) console.log(`  ${role}: ${n}`);
}

const retries = routing.filter((r) => r.reason === "retry");
if (retries.length) {
	console.log("\nDriver retries");
	const detailed = retries.filter((r) => r.failedModel);
	const byFailed = count(retries.map((r) => r.failedModel ?? "(no detail)"));
	console.log(`  retry: ${retries.length}  failed: ${Object.entries(byFailed).map(([k, v]) => `${k}x${v}`).join("  ")}`);
	console.log(`  with error text: ${detailed.filter((r) => r.error).length} of ${retries.length}`);
	const reasons = count(detailed.map((r) => `${r.stopReason ?? "?"}: ${r.error || "(empty)"}`));
	for (const [k, v] of Object.entries(reasons).sort((a, b) => b[1] - a[1]).slice(0, 5)) console.log(`    ${v}x ${k}`);
}

if (session) {
	const sessionsRoot = join(homedir(), ".pi", "agent", "sessions");
	let sessionPath;
	if (existsSync(sessionsRoot)) {
		for (const dir of readdirSync(sessionsRoot)) {
			const full = join(sessionsRoot, dir);
			try {
				const match = readdirSync(full).find((f) => f.endsWith(`_${session}.jsonl`));
				if (match) { sessionPath = join(full, match); break; }
			} catch { /* skip non-dirs */ }
		}
	}
	if (sessionPath) {
		const byModel = {};
		let totalCost = 0;
		let totalTurns = 0;
		for (const line of readFileSync(sessionPath, "utf8").split("\n").filter(Boolean)) {
			try {
				const row = JSON.parse(line);
				const u = row?.message?.usage;
				if (!u || row?.message?.role !== "assistant") continue;
				const model = row.message.model || "?";
				const cost = Number(u.cost?.total ?? 0);
				totalCost += cost;
				totalTurns += 1;
				const b = (byModel[model] ??= { turns: 0, cost: 0, inTok: 0, outTok: 0, cacheR: 0, cacheW: 0 });
				b.turns += 1;
				b.cost += cost;
				b.inTok += Number(u.input ?? 0);
				b.outTok += Number(u.output ?? 0);
				b.cacheR += Number(u.cacheRead ?? 0);
				b.cacheW += Number(u.cacheWrite ?? 0);
			} catch { /* ignore malformed lines */ }
		}
		if (totalTurns) {
			console.log(`\nSession cost (${totalTurns} assistant turns, total $${totalCost.toFixed(4)})`);
			for (const [m, b] of Object.entries(byModel).sort((a, b) => b[1].cost - a[1].cost)) {
				console.log(`  ${m.padEnd(34)} ${String(b.turns).padStart(4)} turns  $${b.cost.toFixed(4)}  (in ${b.inTok} / out ${b.outTok} / cacheR ${b.cacheR} / cacheW ${b.cacheW})`);
			}
		}
	}
}
