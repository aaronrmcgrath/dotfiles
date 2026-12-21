#!/usr/bin/env node
// Benchmark code_write_symbol (Go) on the two context-driven failure classes:
// undefined_symbol and type_or_sig_mismatch. Each task needs a fact that lives in a sibling file.
// Each task runs with sibling context on and off, same model, same reps. Pass = writeSymbol accepted the file (compile gate).
// Usage: node bench-go.mjs --model coder14-ext [--reps 2]
// Results append to ~/.pi/agent/logs/bench-go.jsonl
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const flag = (name, dflt) => {
	const i = args.indexOf(name);
	return i >= 0 ? args[i + 1] : dflt;
};
const MODEL = flag("--model", "coder14-ext");
const REPS = Math.max(1, Number(flag("--reps", "2")));
const LOG_DIR = join(homedir(), ".pi", "agent", "logs");
const RESULTS = join(LOG_DIR, "bench-go.jsonl");

const engine = await import(join(homedir(), ".pi", "agent", "code", "engine.ts"));
const goAdapter = engine.getAdapters().find((a) => a.id === "go");
const realSiblingContext = goAdapter.siblingContext;

// Each task: sibling files define the facts; the target file has a stub to fill in.
const TASKS = [
	{
		id: "undefined_method_user_repo",
		class: "undefined_symbol",
		files: {
			"repo.go": "package main\n\ntype UserRepo struct{ rows map[int]string }\n\nfunc (r *UserRepo) FindByHandle(h string) (int, bool) { return 0, false }\n",
		},
		target: "api.go",
		src: "package main\n\nvar repo = &UserRepo{}\n\nfunc Resolve(h string) int {\n\treturn -1\n}\n\n\nfunc main() {}\n",
		sym: "Resolve",
		spec: "Resolve(h) calls repo.FindByHandle(h). If found, return the id; otherwise return -1. Use only methods that exist on UserRepo in repo.go.",
	},
	{
		id: "struct_field_order",
		class: "undefined_symbol",
		files: {
			"model.go": "package main\n\ntype Order struct {\n\tID         int\n\tCustomer   string\n\tTotalCents int64\n}\n",
		},
		target: "fmt.go",
		src: "package main\n\nfunc Describe(o Order) string {\n\treturn \"\"\n}\n\n\nfunc main() {}\n",
		sym: "Describe",
		spec: "Describe returns Customer and TotalCents formatted as 'customer:cents', using the exact field names from Order in model.go.",
	},
	{
		id: "constant_from_config",
		class: "undefined_symbol",
		files: {
			"config.go": "package main\n\nconst MaxRetries = 7\n\nconst defaultTimeout = 30\n",
		},
		target: "retry.go",
		src: "package main\n\nfunc ShouldRetry(attempt int) bool {\n\treturn false\n}\n\n\nfunc main() {}\n",
		sym: "ShouldRetry",
		spec: "ShouldRetry returns true while attempt is less than MaxRetries. Use the constant from config.go.",
	},
	{
		id: "iface_quote_sig",
		class: "type_or_sig_mismatch",
		files: {
			"ship.go": "package main\n\ntype Shipper interface {\n\tQuote(weightKg float64) (int64, error)\n}\n\ntype flatShip struct{}\n\nfunc (flatShip) Quote(w float64) (int64, error) { return 500, nil }\n\nfunc NewShipper() Shipper { return flatShip{} }\n",
		},
		target: "price.go",
		src: "package main\n\nfunc Price(w float64) int64 {\n\treturn 0\n}\n\n\nfunc main() {}\n",
		sym: "Price",
		spec: "Price(w) uses NewShipper().Quote(w). Return the cents; on error return 0. Match the exact Quote signature from ship.go.",
	},
	{
		id: "helper_arg_count",
		class: "type_or_sig_mismatch",
		files: {
			"text.go": "package main\n\nfunc Truncate(s string, max int, suffix string) string {\n\tif len(s) <= max {\n\t\treturn s\n\t}\n\treturn s[:max] + suffix\n}\n",
		},
		target: "label.go",
		src: "package main\n\nfunc Label(s string) string {\n\treturn s\n}\n\n\nfunc main() {}\n",
		sym: "Label",
		spec: "Label(s) returns s truncated to 10 characters with \"...\" as the suffix, using Truncate from text.go with its exact parameter list.",
	},
	{
		id: "result_struct_fields",
		class: "type_or_sig_mismatch",
		files: {
			"result.go": "package main\n\ntype Result struct {\n\tOK    bool\n\tValue string\n\tErr   error\n}\n\nfunc Run(n int) Result {\n\treturn Result{OK: true, Value: \"x\"}\n}\n",
		},
		target: "report.go",
		src: "package main\n\nfunc Report(n int) string {\n\treturn \"\"\n}\n\n\nfunc main() {}\n",
		sym: "Report",
		spec: "Report(n) calls Run(n). If the Result is OK return its Value; otherwise return the Err message. Use the exact Result field names from result.go.",
	},
];

async function runOne(task, withSiblings) {
	const dir = mkdtempSync(join(tmpdir(), "benchgo-"));
	try {
		writeFileSync(join(dir, "go.mod"), "module example.com/bench\n\ngo 1.22\n");
		for (const [f, c] of Object.entries(task.files)) writeFileSync(join(dir, f), c);
		writeFileSync(join(dir, task.target), task.src);
		goAdapter.siblingContext = withSiblings ? realSiblingContext : undefined;
		try {
			await engine.writeSymbol(dir, { file: task.target, symbol_name: task.sym, spec: task.spec, _model: MODEL, _escalationModel: "" });
			return { ok: true, error: null };
		} catch (e) {
			return { ok: false, error: String(e.message).split("\n")[0].slice(0, 140) };
		}
	} finally {
		goAdapter.siblingContext = realSiblingContext;
		rmSync(dir, { recursive: true, force: true });
	}
}

async function main() {
	mkdirSync(LOG_DIR, { recursive: true });
	const ts = new Date().toISOString();
	const summary = { ts, model: MODEL, reps: REPS, arms: {} };
	for (const withSiblings of [false, true]) {
		const arm = withSiblings ? "siblings" : "no_siblings";
		const stats = { ok: 0, total: 0, byClass: {} };
		for (const task of TASKS) {
			for (let rep = 0; rep < REPS; rep++) {
				const r = await runOne(task, withSiblings);
				stats.total++;
				if (r.ok) stats.ok++;
				const c = (stats.byClass[task.class] ??= { ok: 0, total: 0 });
				c.total++;
				if (r.ok) c.ok++;
				const row = { ts: new Date().toISOString(), model: MODEL, arm, task: task.id, class: task.class, rep, ok: r.ok, error: r.error };
				appendFileSync(RESULTS, JSON.stringify(row) + "\n");
				console.log(`${arm.padEnd(12)} ${task.id.padEnd(30)} rep${rep} ${r.ok ? "ok" : "FAIL " + (r.error ?? "")}`);
			}
		}
		summary.arms[arm] = stats;
	}
	console.log("\nsummary:");
	for (const [arm, s] of Object.entries(summary.arms)) {
		console.log(`  ${arm.padEnd(12)} ${s.ok}/${s.total}  ${Object.entries(s.byClass).map(([k, v]) => `${k} ${v.ok}/${v.total}`).join("  ")}`);
	}
}

await main();
