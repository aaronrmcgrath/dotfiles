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
	{
		id: "lookup_two_value_method",
		class: "type_or_sig_mismatch",
		files: {
			"cache.go": "package main\n\ntype Cache struct{ m map[string]int }\n\nfunc (c *Cache) Lookup(k string) (int, error) { return c.m[k], nil }\n",
		},
		target: "score.go",
		src: "package main\n\nvar cache = &Cache{}\n\nfunc Score(k string) int {\n\treturn 0\n}\n\nfunc main() {}\n",
		sym: "Score",
		spec: "Score(k) calls cache.Lookup(k), which returns (int, error). Return the int, or 0 when Lookup returns an error. Match the two-value return in cache.go.",
	},
	{
		id: "nested_struct_field",
		class: "undefined_symbol",
		files: {
			"customer.go": "package main\n\ntype Address struct{ City, Zip string }\n\ntype Customer struct {\n\tName string\n\tAddr Address\n}\n",
	},
		target: "city.go",
		src: "package main\n\nfunc City(c Customer) string {\n\treturn \"\"\n}\n\nfunc main() {}\n",
		sym: "City",
		spec: "City(c) returns the city of the customer's address. Address is a nested struct field defined in customer.go; use the exact field names.",
	},
	{
		id: "variadic_interface_method",
		class: "type_or_sig_mismatch",
		files: {
			"log.go": "package main\n\ntype Logger interface {\n\tLogf(format string, args ...any)\n}\n\ntype stdLog struct{}\n\nfunc (stdLog) Logf(format string, args ...any) {}\n\nfunc NewLogger() Logger { return stdLog{} }\n",
		},
		target: "note.go",
		src: "package main\n\nfunc Note(s string) {\n}\n\nfunc main() {}\n",
		sym: "Note",
		spec: "Note(s) logs s using NewLogger().Logf. Match the variadic Logf signature in log.go: pass a format string and the args.",
	},
	{
		id: "generic_sum_call",
		class: "type_or_sig_mismatch",
		files: {
			"sum.go": "package main\n\nfunc Sum[T int | float64](xs []T) T {\n\tvar t T\n\tfor _, x := range xs {\n\t\tt += x\n\t}\n\treturn t\n}\n",
		},
		target: "total.go",
		src: "package main\n\nfunc Total(xs []float64) float64 {\n\treturn 0\n}\n\nfunc main() {}\n",
		sym: "Total",
		spec: "Total(xs) returns the sum of xs by calling the generic Sum from sum.go.",
	},
	{
		id: "iota_status_const",
		class: "undefined_symbol",
		files: {
			"acct.go": "package main\n\ntype Status int\n\nconst (\n\tActive Status = iota\n\tSuspended\n)\n\ntype Account struct{ S Status }\n",
		},
		target: "active.go",
		src: "package main\n\nfunc IsActive(a Account) bool {\n\treturn false\n}\n\nfunc main() {}\n",
		sym: "IsActive",
		spec: "IsActive(a) reports whether a.S equals the Active constant defined in acct.go.",
	},
	{
		id: "dial_error_return",
		class: "type_or_sig_mismatch",
		files: {
			"dial.go": "package main\n\nimport \"errors\"\n\ntype Conn struct{ addr string }\n\nfunc Dial(addr string) (*Conn, error) {\n\tif addr == \"\" {\n\t\treturn nil, errors.New(\"empty\")\n\t}\n\treturn &Conn{addr: addr}, nil\n}\n",
		},
		target: "open.go",
		src: "package main\n\nfunc Open(addr string) string {\n\treturn \"\"\n}\n\nfunc main() {}\n",
		sym: "Open",
		spec: "Open(addr) calls Dial(addr). On error return \"err\"; otherwise return the connection's addr field. Match Dial's two-value return from dial.go.",
	},
	{
		id: "control_shout_stdlib",
		class: "control_no_sibling",
		files: {},
		target: "shout.go",
		src: "package main\n\nfunc Shout(s string) string {\n\treturn \"\"\n}\n\nfunc main() {}\n",
		sym: "Shout",
		spec: "Shout(s) returns s upper-cased followed by an exclamation mark. Use the strings package.",
	},
	{
		id: "control_clamp_ints",
		class: "control_no_sibling",
		files: {},
		target: "clamp.go",
		src: "package main\n\nfunc Clamp(v, lo, hi int) int {\n\treturn v\n}\n\nfunc main() {}\n",
		sym: "Clamp",
		spec: "Clamp(v, lo, hi) returns v limited to the inclusive range lo..hi.",
	},
	{
		id: "control_words_split",
		class: "control_no_sibling",
		files: {},
		target: "words.go",
		src: "package main\n\nfunc Words(s string) []string {\n\treturn nil\n}\n\nfunc main() {}\n",
		sym: "Words",
		spec: "Words(s) splits s into whitespace-separated fields. Use the strings package.",
	},
	{
		id: "control_is_even",
		class: "control_no_sibling",
		files: {},
		target: "even.go",
		src: "package main\n\nfunc IsEven(n int) bool {\n\treturn false\n}\n\nfunc main() {}\n",
		sym: "IsEven",
		spec: "IsEven(n) reports whether n is even.",
	},
	{
		id: "control_div_error",
		class: "control_no_sibling",
		files: {},
		target: "div.go",
		src: "package main\n\nfunc Div(a, b int) (int, error) {\n\treturn 0, nil\n}\n\nfunc main() {}\n",
		sym: "Div",
		spec: "Div(a, b) returns a divided by b. If b is zero, return an error with the message \"divide by zero\".",
	},
	{
		id: "control_reverse_slice",
		class: "control_no_sibling",
		files: {},
		target: "rev.go",
		src: "package main\n\nfunc Reverse(xs []int) []int {\n\treturn xs\n}\n\nfunc main() {}\n",
		sym: "Reverse",
		spec: "Reverse(xs) returns a new slice with the elements of xs in reverse order, without modifying xs.",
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
