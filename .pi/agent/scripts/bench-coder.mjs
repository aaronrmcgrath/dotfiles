#!/usr/bin/env node
// Benchmark local coder models on fixed Godot specs.
// Usage: node bench-coder.mjs --models coder14-godot,coder32-ext [--runs 1]
// Each task runs gd_write_func (the same path Haiku uses) on a fresh copy of tests/fixture,
// then a GDScript behaviour check decides pass or fail. Results go to logs/bench-coder.jsonl.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { call, exec, loadTools, makeProject } from "../tests/harness.mjs";

const args = process.argv.slice(2);
const flag = (name, dflt) => {
	const i = args.indexOf(name);
	return i >= 0 ? args[i + 1] : dflt;
};
const models = flag("--models", "coder14-godot").split(",").map((m) => m.trim()).filter(Boolean);
const runs = Number(flag("--runs", "1"));
const LOG_DIR = join(homedir(), ".pi", "agent", "logs");
const RESULTS = join(LOG_DIR, "bench-coder.jsonl");

// Each task: a function to add to fixture scripts/stats.gd, and a check body run in a SceneTree script.
// check returns "" on pass or a message on fail.
const TASKS = [
	{
		id: "clamp_health",
		func: "clamp_health",
		spec: "Add func clamp_health() -> int. Return health clamped to the range 0 through max_health, using clampi.",
		check: `	var s := Stats.new()
	s.max_health = 10
	s.health = 15
	if s.clamp_health() != 10: return "health 15 should clamp to 10"
	s.health = -3
	if s.clamp_health() != 0: return "health -3 should clamp to 0"
	s.health = 4
	if s.clamp_health() != 4: return "health 4 should stay 4"
	return ""`,
	},
	{
		id: "is_full",
		func: "is_full",
		spec: "Add func is_full() -> bool that returns true when health equals max_health, otherwise false.",
		check: `	var s := Stats.new()
	s.max_health = 10
	s.health = 10
	if not s.is_full(): return "health == max should be full"
	s.health = 9
	if s.is_full(): return "health 9 of 10 should not be full"
	return ""`,
	},
	{
		id: "add_item",
		func: "add_item",
		spec: "Add func add_item(item_name: String) -> void. Append item_name to items unless items already contains it.",
		check: `	var s := Stats.new()
	s.add_item("a")
	s.add_item("a")
	s.add_item("b")
	if s.items.size() != 2: return "expected 2 unique items, got %d" % s.items.size()
	return ""`,
	},
	{
		id: "damage",
		func: "damage",
		spec: "Add func damage(amount: int) -> int. Subtract amount from health, never letting health drop below 0, and return the new health.",
		check: `	var s := Stats.new()
	s.health = 4
	if s.damage(10) != 0 or s.health != 0: return "damage 10 on 4 should leave 0"
	s.health = 10
	if s.damage(3) != 7: return "damage 3 on 10 should return 7"
	return ""`,
	},
	{
		id: "item_count",
		func: "item_count",
		spec: "Add func item_count() -> int that returns the number of entries in items.",
		check: `	var s := Stats.new()
	if s.item_count() != 0: return "empty should be 0"
	s.items.append("x")
	s.items.append("y")
	if s.item_count() != 2: return "two items should count 2"
	return ""`,
	},
];

function checkScript(task) {
	return `extends SceneTree

const Stats := preload("res://scripts/stats.gd")

func _init() -> void:
	var msg := _run()
	if msg == "":
		print("GDTEST_OK check_${task.id}")
	else:
		print("GDTEST_FAIL check_${task.id} ", msg)
	quit(0 if msg == "" else 1)

func _run() -> String:
${task.check}
`;
}

async function runCheck(root, task) {
	const rel = `tests/check_${task.id}.gd`;
	mkdirSync(join(root, "tests"), { recursive: true });
	writeFileSync(join(root, rel), checkScript(task));
	const r = await exec("godot", ["--headless", "--path", root, "--script", `res://${rel}`], { cwd: root, timeout: 20_000 });
	const out = `${r.stdout}\n${r.stderr}`;
	if (/GDTEST_OK/.test(out)) return { ok: true };
	const line = out.split("\n").find((l) => /GDTEST_FAIL|SCRIPT ERROR|Parse Error/.test(l));
	return { ok: false, reason: (line || "no result").trim().slice(0, 200) };
}

async function runTask(model, task) {
	process.env.PI_CODER_MODEL = model;
	const tools = await loadTools(LOG_DIR);
	const root = makeProject();
	const started = Date.now();
	const write = await call(tools, "gd_write_func", { file: "scripts/stats.gd", spec: task.spec, after_func: "heal" }, root);
	const ms = Date.now() - started;
	const compiled = !write.isError;
	const attempts = Number((write.text.match(/attempt (\d+)/) || [])[1] ?? 2);
	const base = { ts: new Date().toISOString(), bench: true, model, task: task.id, compiled, attempts: compiled ? attempts : 2, ms };
	if (!compiled) return { ...base, ok: false, reason: write.text.split("\n")[0].slice(0, 200) };
	const check = await runCheck(root, task);
	return { ...base, ok: check.ok, reason: check.reason };
}

async function main() {
	mkdirSync(LOG_DIR, { recursive: true });
	const summary = {};
	for (const model of models) {
		for (let run = 1; run <= runs; run++) {
			for (const task of TASKS) {
				const row = { ...(await runTask(model, task)), run };
				appendFileSync(RESULTS, `${JSON.stringify(row)}\n`);
				console.log(`${row.ok ? "PASS" : "FAIL"} ${model} ${task.id} run${run} attempts=${row.attempts} ${Math.round(row.ms / 1000)}s${row.ok ? "" : " " + row.reason}`);
				const s = (summary[model] ??= { pass: 0, total: 0, ms: 0 });
				s.total++;
				s.ms += row.ms;
				if (row.ok) s.pass++;
			}
		}
	}
	console.log("\nmodel               pass     mean");
	for (const [model, s] of Object.entries(summary)) {
		console.log(`${model.padEnd(19)} ${`${s.pass}/${s.total}`.padEnd(8)} ${Math.round(s.ms / s.total / 1000)}s`);
	}
}

main();
