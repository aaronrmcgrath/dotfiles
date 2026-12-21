// Run: ~/.pi/agent/tests/run.sh (needs godot on PATH; no Ollama, the coder is mocked)
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { call, loadTools, makeProject, readText } from "./harness.mjs";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
const here = dirname(fileURLToPath(import.meta.url));

const realFetch = globalThis.fetch;
const logDir = mkdtempSync(join(tmpdir(), "gdtools-logs-"));
const routeLog = join(logDir, "local-routing.jsonl");

/** Coder replies in order; the last reply repeats. */
const sentToCoder = [];
const sentModels = [];
function mockCoder(replies) {
	let i = 0;
	sentToCoder.length = 0;
	sentModels.length = 0;
	globalThis.fetch = async (_url, opts) => {
		const body = JSON.parse(String(opts?.body ?? "{}"));
		sentModels.push(body.model);
		sentToCoder.push(body.messages.map((m) => m.content).join("\n"));
		const content = replies[Math.min(i++, replies.length - 1)];
		return { ok: true, json: async () => ({ message: { content } }) };
	};
}

const routes = () => (existsSync(routeLog) ? readFileSync(routeLog, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);

const GOOD_FUNC = "func clamp_health() -> int:\n\treturn clampi(health, 0, max_health)\n";
const SPEC = "Return health clamped into the range 0 to max_health as an int. Takes no arguments.";

describe("gd_insert_var", () => {
	let root, tools;
	beforeEach(async () => { root = makeProject(); tools = await loadTools(logDir); });
	it("inserts a new declaration and rejects a duplicate name", async () => {
		const ok = await call(tools, "gd_insert_var", { file: "scripts/stats.gd", source: "var mana := 3" }, root);
		assert.equal(ok.isError, false, ok.text);
		assert.match(readText(join(root, "scripts/stats.gd")), /var mana := 3/);
		const dup = await call(tools, "gd_insert_var", { file: "scripts/stats.gd", source: "var mana := 4" }, root);
		assert.equal(dup.isError, true);
		assert.match(dup.text, /already declared/);
	});
	it("reverts a declaration that does not compile", async () => {
		const before = readText(join(root, "scripts/stats.gd"));
		const bad = await call(tools, "gd_insert_var", { file: "scripts/stats.gd", source: 'var c: int = "x"' }, root);
		assert.equal(bad.isError, true);
		assert.equal(readText(join(root, "scripts/stats.gd")), before);
	});
});

describe("gd_new_script", () => {
	let root, tools;
	beforeEach(async () => { root = makeProject(); tools = await loadTools(logDir); });
	it("writes source and compile-checks it", async () => {
		const r = await call(tools, "gd_new_script", { file: "scripts/ok.gd", source: "extends Node\n\nfunc a() -> int:\n\treturn 1\n" }, root);
		assert.equal(r.isError, false, r.text);
		assert.ok(existsSync(join(root, "scripts/ok.gd")));
	});
	it("gives the coder retry the closest autoload or class name for an undeclared identifier", async () => {
		const root2 = makeProject({
			"autoload/game_data.gd": "extends Node\n",
			"project.godot": readText(join(here, "fixture", "project.godot")) + "\n[autoload]\n\nGameData=\"*res://autoload/game_data.gd\"\n",
		});
		mockCoder(["extends Node\n\nfunc a() -> int:\n\treturn GameDatta.x\n", "extends Node\n\nfunc a() -> int:\n\treturn 1\n"]);
		const r = await call(tools, "gd_new_script", { file: "scripts/spec.gd", spec: "A node with one function a that returns the int 1 for testing." }, root2);
		assert.equal(r.isError, false, r.text);
		assert.match(sentToCoder[1], /"GameDatta" is not declared\. Close known names: GameData/);
	});
	it("deletes a source file that does not compile", async () => {
		const r = await call(tools, "gd_new_script", { file: "scripts/bad.gd", source: "extends Node\nfunc a(:\n" }, root);
		assert.equal(r.isError, true);
		assert.equal(existsSync(join(root, "scripts/bad.gd")), false);
	});
	it("refuses an existing file, and refuses source plus spec together", async () => {
		assert.equal((await call(tools, "gd_new_script", { file: "scripts/stats.gd", source: "extends Node\n" }, root)).isError, true);
		const both = await call(tools, "gd_new_script", { file: "scripts/both.gd", source: "extends Node\n", spec: SPEC }, root);
		assert.match(both.text, /exactly one of/);
	});
	it("spec path: coder retries after a compile error, then succeeds", async () => {
		mockCoder(["extends Node\nfunc a(:\n", "extends Node\n\nfunc a() -> int:\n\treturn 2\n"]);
		const r = await call(tools, "gd_new_script", { file: "scripts/made.gd", spec: "A Node with one function a() that returns the integer 2." }, root);
		assert.equal(r.isError, false, r.text);
		assert.match(r.text, /attempt 2/);
		assert.match(readText(join(root, "scripts/made.gd")), /return 2/);
	});
	it("spec path: removes the file after all attempts fail", async () => {
		mockCoder(["extends Node\nfunc a(:\n"]);
		const r = await call(tools, "gd_new_script", { file: "scripts/nope.gd", spec: "A Node with one function a() that returns the integer 2." }, root);
		assert.equal(r.isError, true);
		assert.equal(existsSync(join(root, "scripts/nope.gd")), false);
	});
});

describe("stateful gate & gd_patch_func", () => {
	let root, tools;
	beforeEach(async () => { root = makeProject(); tools = await loadTools(logDir); });
	it("gd_patch_func replace without stateful is refused", async () => {
		const r = await call(tools, "gd_patch_func", { file: "scripts/stats.gd", func_name: "heal", source: "func heal(amount: int) -> void:\n\thealth += amount\n" }, root);
		assert.equal(r.isError, true);
		assert.match(r.text, /stateful: true/);
	});
	it("gd_patch_func insert without stateful is refused", async () => {
		const r = await call(tools, "gd_patch_func", { file: "scripts/stats.gd", source: "func extra() -> void:\n\tpass\n" }, root);
		assert.equal(r.isError, true);
		assert.match(r.text, /stateful: true/);
	});
	it("gd_patch_func replaces and inserts small surgical tweaks with stateful: true", async () => {
		const rep = await call(tools, "gd_patch_func", { file: "scripts/stats.gd", func_name: "heal", stateful: true, source: "func heal(amount: int) -> void:\n\thealth = mini(health + amount, max_health)\n" }, root);
		assert.equal(rep.isError, false, rep.text);
		assert.match(readText(join(root, "scripts/stats.gd")), /mini\(health \+ amount, max_health\)/);
		const ins = await call(tools, "gd_patch_func", { file: "scripts/stats.gd", stateful: true, source: "func reset_hp() -> void:\n\thealth = max_health\n" }, root);
		assert.equal(ins.isError, false, ins.text);
		assert.match(readText(join(root, "scripts/stats.gd")), /func reset_hp/);
	});
	it("gd_patch_func refuses >5-line inserts/rewrites in hybrid mode and nudges to gd_write_func", async () => {
		const bigBody = ["func big() -> void:", ...Array.from({ length: 8 }, (_, i) => `\tvar v${i}: int = ${i}`)].join("\n") + "\n";
		const ins = await call(tools, "gd_patch_func", { file: "scripts/stats.gd", stateful: true, source: bigBody }, root);
		assert.equal(ins.isError, true);
		assert.match(ins.text, /gd_write_func/);
	});
	it("gd_patch_func refuses >50% shrink on a 20+ line function unless allow_shrink is true", async () => {
		const bigBody = ["func big() -> void:", ...Array.from({ length: 22 }, (_, i) => `\tvar v${i}: int = ${i}`)].join("\n") + "\n";
		writeFileSync(join(root, "scripts/stats.gd"), `${readText(join(root, "scripts/stats.gd"))}\n\n${bigBody}`);
		const shrunk = await call(tools, "gd_patch_func", { file: "scripts/stats.gd", func_name: "big", stateful: true, source: "func big() -> void:\n\tpass\n" }, root);
		assert.equal(shrunk.isError, true);
		assert.match(shrunk.text, /allow_shrink/);
		const forced = await call(tools, "gd_patch_func", { file: "scripts/stats.gd", func_name: "big", stateful: true, allow_shrink: true, source: "func big() -> void:\n\tpass\n" }, root);
		assert.equal(forced.isError, false, forced.text);
	});
});

describe("deterministic read & refactor tools", () => {
	let root, tools;
	beforeEach(async () => { root = makeProject(); tools = await loadTools(logDir); });
	it("gd_list_funcs returns outline with header, members, and signatures", async () => {
		const r = await call(tools, "gd_list_funcs", { file: "scripts/stats.gd" }, root);
		assert.equal(r.isError, false, r.text);
		assert.match(r.text, /Members:/);
		assert.match(r.text, /var health/);
		assert.match(r.text, /func heal\(/);
	});
	it("gd_read_func returns exact function lines with line numbers", async () => {
		const r = await call(tools, "gd_read_func", { file: "scripts/stats.gd", func_name: "heal" }, root);
		assert.equal(r.isError, false, r.text);
		assert.match(r.text, /\d+: func heal\(/);
	});
	it("gd_delete_func removes a function and compile-checks", async () => {
		const r = await call(tools, "gd_delete_func", { file: "scripts/stats.gd", func_name: "heal" }, root);
		assert.equal(r.isError, false, r.text);
		assert.doesNotMatch(readText(join(root, "scripts/stats.gd")), /func heal\(/);
	});
	it("gd_edit_var replaces and deletes a class member", async () => {
		const ins = await call(tools, "gd_insert_var", { file: "scripts/stats.gd", source: "var shield: int = 0" }, root);
		assert.equal(ins.isError, false, ins.text);
		const upd = await call(tools, "gd_edit_var", { file: "scripts/stats.gd", name: "shield", source: "var shield: int = 10" }, root);
		assert.equal(upd.isError, false, upd.text);
		assert.match(readText(join(root, "scripts/stats.gd")), /var shield: int = 10/);
		const del = await call(tools, "gd_edit_var", { file: "scripts/stats.gd", name: "shield" }, root);
		assert.equal(del.isError, false, del.text);
		assert.doesNotMatch(readText(join(root, "scripts/stats.gd")), /var shield/);
	});
});

describe("gd_write_func", () => {
	let root, tools;
	beforeEach(async () => { root = makeProject(); tools = await loadTools(logDir); });
	it("adds a new function from a spec", async () => {
		mockCoder([GOOD_FUNC]);
		const r = await call(tools, "gd_write_func", { file: "scripts/stats.gd", spec: SPEC }, root);
		assert.equal(r.isError, false, r.text);
		assert.match(readText(join(root, "scripts/stats.gd")), /func clamp_health/);
	});
});

describe("coder output lint", () => {
	let root, tools;
	beforeEach(async () => { root = makeProject(); tools = await loadTools(logDir); });
	it("rejects a bodyless function before compiling, then accepts the retry", async () => {
		mockCoder(["func clamp_health() -> int:\n", GOOD_FUNC]);
		const r = await call(tools, "gd_write_func", { file: "scripts/stats.gd", spec: SPEC }, root);
		assert.equal(r.isError, false, r.text);
		assert.match(readText(join(root, "scripts/stats.gd")), /func clamp_health\(\) -> int:\n\treturn clampi/);
	});
	it("reports a non-ASCII arrow as a lint message, not a Godot error", async () => {
		mockCoder(["func clamp_health() \u2192 int:\n\treturn 1\n"]);
		const r = await call(tools, "gd_write_func", { file: "scripts/stats.gd", spec: SPEC }, root);
		assert.equal(r.isError, true);
		assert.match(r.text, /non-ASCII '\u2192' outside a string/);
		assert.doesNotMatch(r.text, /Parse Error/);
	});
	it("does not spend a compile attempt on lint-only rejections", async () => {
		mockCoder(["func clamp_health() -> int:\n", "func clamp_health() \u2192 int:\n\treturn 1\n", "func clamp_health() -> int:\n    return 1\n", GOOD_FUNC]);
		const r = await call(tools, "gd_write_func", { file: "scripts/stats.gd", spec: SPEC }, root);
		assert.equal(r.isError, false, r.text);
		assert.match(readText(join(root, "scripts/stats.gd")), /func clamp_health\(\) -> int:\n\treturn clampi/);
	});
	it("rejects Godot 4 pitfalls before compiling: := on a subscript, sorted(), clamp with two arguments, is_valid()", async () => {
		const cases = [
			["var v := data[\"k\"]", /Variant/],
			["var k := items.sorted()", /sorted\(\)/],
			["var n := clamp(health, 0)", /clamp\(\) with 2 argument/],
			["if mod.is_valid():\n\t\tpass", /is_instance_valid/],
		];
		for (const [body, msg] of cases) {
			mockCoder([`func clamp_health() -> int:\n\t${body}\n\treturn 1\n`]);
			const r = await call(tools, "gd_write_func", { file: "scripts/stats.gd", spec: SPEC }, root);
			assert.equal(r.isError, true, body);
			assert.match(r.text, msg, body);
			assert.doesNotMatch(r.text, /Parse Error/, body);
		}
	});
	it("gives the retry the closest known name for an undeclared identifier", async () => {
		mockCoder(["func clamp_health() -> int:\n\treturn clampi(helth, 0, max_health)\n", GOOD_FUNC]);
		const r = await call(tools, "gd_write_func", { file: "scripts/stats.gd", spec: SPEC }, root);
		assert.equal(r.isError, false, r.text);
		assert.match(sentToCoder[1], /"helth" is not declared\. Close known names: health/);
		assert.match(sentToCoder[1], /Variables, constants, signals and enums declared at top level/);
	});
	it("logs attempts and error classes for every outcome", async () => {
		mockCoder(["func clamp_health() -> int:\n\treturn helth\n", GOOD_FUNC]);
		await call(tools, "gd_write_func", { file: "scripts/stats.gd", spec: SPEC }, root);
		const last = routes().filter((x) => x.outcome).at(-1);
		assert.equal(last.ok, true);
		assert.equal(last.attempts, 2);
		assert.deepEqual(last.errors, ["undeclared_identifier"]);
	});
	it("sends the functions around the target for files over 400 lines", async () => {
		const funcs = Array.from({ length: 150 }, (_, i) => `func f_${i}() -> int:\n\treturn ${i}\n`).join("\n");
		const long = makeProject({ "scripts/long.gd": `extends Node\n\n${funcs}` });
		const tl = await loadTools(logDir);
		mockCoder(["func added() -> int:\n\treturn 1\n"]);
		const r = await call(tl, "gd_write_func", { file: "scripts/long.gd", spec: SPEC, after_func: "f_80" }, long);
		assert.equal(r.isError, false, r.text);
		assert.match(sentToCoder[0], /Nearby functions \(style and helper names to follow\):\n[\s\S]*func f_79\(\)/);
		assert.match(sentToCoder[0], /func f_82\(\)/);
		assert.doesNotMatch(sentToCoder[0], /func f_120\(\)/);
	});
	it("flags space indentation and reports the lint message, not a Godot error", async () => {
		mockCoder(["func clamp_health() -> int:\n    return 1\n"]);
		const r = await call(tools, "gd_write_func", { file: "scripts/stats.gd", spec: SPEC }, root);
		assert.equal(r.isError, true);
		assert.match(r.text, /indented with spaces; use tabs/);
		assert.doesNotMatch(r.text, /Parse Error/);
	});
});

describe("gd_write_func escalation", () => {
	let root, tools;
	const BAD = "func clamp_health() -> int:\n\treturn helth\n";
	beforeEach(async () => { root = makeProject(); tools = await loadTools(logDir); });
	it("does not escalate to coder32-ext after the default coder fails (escalation off)", async () => {
		mockCoder([BAD, BAD, GOOD_FUNC]);
		const r = await call(tools, "gd_write_func", { file: "scripts/stats.gd", spec: SPEC }, root);
		assert.equal(r.isError, true);
		assert.deepEqual(sentModels, ["coder14-godot", "coder14-godot"]);
		const last = routes().filter((x) => x.outcome).at(-1);
		assert.equal(last.escalated, false);
		assert.equal(last.model, "coder14-godot");
	});
	it("does not escalate when the default coder succeeds", async () => {
		mockCoder([GOOD_FUNC]);
		await call(tools, "gd_write_func", { file: "scripts/stats.gd", spec: SPEC }, root);
		assert.deepEqual(sentModels, ["coder14-godot"]);
		const last = routes().filter((x) => x.outcome).at(-1);
		assert.equal(last.escalated, false);
	});
	it("fails on the default coder alone and logs no escalation", async () => {
		mockCoder([BAD]);
		const r = await call(tools, "gd_write_func", { file: "scripts/stats.gd", spec: SPEC }, root);
		assert.equal(r.isError, true);
		assert.deepEqual(sentModels, ["coder14-godot", "coder14-godot"]);
		const last = routes().filter((x) => x.outcome).at(-1);
		assert.equal(last.ok, false);
		assert.equal(last.escalated, false);
		assert.equal(last.attempts, 2);
	});
});

describe("gd_new_test", () => {
	let root, tools;
	beforeEach(async () => { root = makeProject(); tools = await loadTools(logDir); });
	it("scaffolds a compiling test whose stubs report FAIL, not HANG", async () => {
		const s = await call(tools, "gd_new_test", { name: "heal_rules", checks: ["caps at max", "never negative"] }, root);
		assert.equal(s.isError, false, s.text);
		const e = await call(tools, "gd_e2e", { script: "tests/test_heal_rules.gd" }, root);
		assert.equal(e.isError, true);
		assert.match(e.text, /FAIL test_heal_rules/);
		assert.match(e.text, /not written yet/);
		assert.doesNotMatch(e.text, /HANG/);
	});
	it("rejects a bad name and an existing test", async () => {
		assert.match((await call(tools, "gd_new_test", { name: "Bad-Name", checks: ["x"] }, root)).text, /snake_case/);
		await call(tools, "gd_new_test", { name: "once", checks: ["x"] }, root);
		assert.match((await call(tools, "gd_new_test", { name: "once", checks: ["x"] }, root)).text, /already exists/);
	});
});

describe("gd_new_test watchdog", () => {
	it("a scaffolded test stalled before quit() fails with a watchdog reason, not a hang", async () => {
		const root = makeProject();
		const tools = await loadTools(logDir);
		await call(tools, "gd_new_test", { name: "stalled", checks: ["x"] }, root);
		const file = join(root, "tests/test_stalled.gd");
		writeFileSync(file, readFileSync(file, "utf8")
			.replace("const WATCHDOG_SECONDS := 60.0", "const WATCHDOG_SECONDS := 2.0")
			.replace("\tawait process_frame\n", "\tawait create_timer(999.0).timeout\n"));
		const r = await call(tools, "gd_e2e", { script: "tests/test_stalled.gd" }, root);
		assert.equal(r.isError, true);
		assert.match(r.text, /watchdog: no result after/);
		assert.doesNotMatch(r.text, /HANG/);
	});
});

describe("gd_e2e user data sandbox", () => {
	let root, tools;
	const SCRIPT = "extends SceneTree\nfunc _init() -> void:\n\tif OS.get_user_data_dir().contains(\"gd-e2e-userdata-\"):\n\t\tprint(\"GDTEST_OK [sandboxed]\")\n\telse:\n\t\tprint(\"GDTEST_FAIL [sandboxed] user:// is the real save folder\")\n\tquit()\n";
	beforeEach(async () => { root = makeProject({ "tests/test_userdir.gd": SCRIPT }); tools = await loadTools(logDir); });
	it("runs tests with user:// in a per-run temp folder, not the real save folder", async () => {
		const r = await call(tools, "gd_e2e", { script: "tests/test_userdir.gd" }, root);
		assert.equal(r.isError, false, r.text);
		assert.match(r.text, /E2E 1\/1 passed/);
	});
});

describe("gd_e2e", () => {
	let tools;
	before(() => { process.env.PI_E2E_TIMEOUT_MS = "4000"; });
	after(() => { delete process.env.PI_E2E_TIMEOUT_MS; });
	it("reports a test that never quits as HANG, separate from FAIL", async () => {
		const root = makeProject({
			"tests/test_hang.gd": "extends SceneTree\n\nfunc _init() -> void:\n\tawait create_timer(60.0).timeout\n\tquit(0)\n",
		});
		tools = await loadTools(logDir);
		const r = await call(tools, "gd_e2e", { script: "tests/test_hang.gd" }, root);
		assert.equal(r.isError, true);
		assert.match(r.text, /HANG test_hang/);
		assert.match(r.text, /never reached quit\(\)/);
		assert.match(r.text, /1 hung/);
	});
});

describe("gd_e2e script errors", () => {
	it("a runtime script error fails the test even when GDTEST_OK prints", async () => {
		const root = makeProject({
			"tests/test_sloppy.gd": 'extends SceneTree\n\nfunc _init() -> void:\n\tvar x: int = "nope" == 0\n\tprint("GDTEST_OK test_sloppy")\n\tquit(0)\n',
		});
		const tools = await loadTools(logDir);
		const r = await call(tools, "gd_e2e", { script: "tests/test_sloppy.gd" }, root);
		assert.equal(r.isError, true, r.text);
		assert.match(r.text, /FAIL test_sloppy - script error/);
	});
	it("a script error that never quits fails at once, not as a HANG", async () => {
		const root = makeProject({
			"tests/test_stuck.gd": 'extends SceneTree\n\nfunc _init() -> void:\n\tvar s := Node.new()\n\ts.no_such_method()\n\tawait create_timer(999.0).timeout\n\tquit(0)\n',
		});
		const tools = await loadTools(logDir);
		const started = Date.now();
		const r = await call(tools, "gd_e2e", { script: "tests/test_stuck.gd" }, root);
		assert.equal(r.isError, true, r.text);
		assert.match(r.text, /FAIL test_stuck - script error/);
		assert.doesNotMatch(r.text, /HANG/);
		assert.ok(Date.now() - started < 60_000, "script error should stop the run early");
	});
});

describe("routing log", () => {
	it("records Haiku-facing calls with mode, size, ms, ok, and the session", async () => {
		const root = makeProject();
		const tools = await loadTools(logDir);
		await call(tools, "gd_insert_var", { file: "scripts/stats.gd", source: "var log_probe := 1" }, root);
		const rows = routes().filter((r) => r.role === "call" && r.tool === "gd_insert_var" && r.file === "scripts/stats.gd");
		assert.ok(rows.length >= 1, "no call row for gd_insert_var");
		const row = rows.at(-1);
		assert.equal(row.ok, true);
		assert.equal(typeof row.ms, "number");
		assert.ok(row.ts);
	});
});

after(() => { globalThis.fetch = realFetch; });
afterEach(() => { globalThis.fetch = realFetch; });

describe("coder context (project class members)", () => {
	it("gd_new_script sends the class members to the coder", async () => {
		const root = makeProject({ "scripts/body.gd": "class_name Body\nextends RefCounted\nfunc prepare_pack(a: int) -> void:\n\tpass\n", "scripts/other.gd": "class_name Other\nvar secret := 1\n" });
		const tools = await loadTools(logDir);
		let sent = "";
		globalThis.fetch = async (_url, init) => {
			sent = JSON.parse(init.body).messages.map((m) => m.content).join("\n");
			return { ok: true, json: async () => ({ message: { content: "extends Node\n\nfunc run() -> void:\n\tvar b := Body.new()\n\tb.prepare_pack(1)\n" } }) };
		};
		try {
			const r = await call(tools, "gd_new_script", { file: "scripts/user.gd", spec: "A node that calls Body.prepare_pack with one int argument to start a run." }, root);
			assert.equal(r.isError, false, r.text);
			assert.match(sent, /Body \(scripts\/body\.gd\)/);
			assert.match(sent, /func prepare_pack\(a: int\) -> void/);
			assert.doesNotMatch(sent, /secret/);
		} finally {
			globalThis.fetch = realFetch;
		}
	});
});

describe("gd_change_signature", () => {
	const RIG = "extends Node\nfunc track(target: Vector2, speed: float, cooldown_remaining: float) -> void:\n\tprint(target, speed)\n";
	const GAME = "extends Node\nfunc go(r) -> void:\n\tr.track(Vector2.ZERO, 1.0, 0.0)\n\tr.track(Vector2.ONE, 2.0)\n";
	let root, tools;
	beforeEach(async () => { root = makeProject({ "scripts/camera_rig.gd": RIG, "scripts/game.gd": GAME }); tools = await loadTools(logDir); });
	afterEach(() => { try { rmSync(root, { recursive: true, force: true }); } catch {} });

	it("refuses a signature change while a call site does not fit, and changes nothing", async () => {
		const r = await call(tools, "gd_change_signature", { file: "scripts/camera_rig.gd", func_name: "track", params: "target: Vector2, speed: float" }, root);
		assert.equal(r.isError, true);
		assert.match(r.text, /scripts\/game\.gd:3 passes 3, new list takes 2-2/);
		assert.equal(readText(join(root, "scripts/camera_rig.gd")), RIG);
		assert.equal(readText(join(root, "scripts/game.gd")), GAME);
	});

	it("changes the signature and the call on the given line together, then compile-checks", async () => {
		const r = await call(tools, "gd_change_signature", {
			file: "scripts/camera_rig.gd", func_name: "track", params: "target: Vector2, speed: float",
			call_edits: [{ file: "scripts/game.gd", line: 3, args: "Vector2.ZERO, 1.0" }],
		}, root);
		assert.equal(r.isError, false, r.text);
		assert.match(r.text, /Compile check: OK/);
		assert.match(readText(join(root, "scripts/camera_rig.gd")), /func track\(target: Vector2, speed: float\) -> void:/);
		assert.match(readText(join(root, "scripts/game.gd")), /r\.track\(Vector2\.ZERO, 1\.0\)/);
	});

	it("reverts every file when the body no longer compiles", async () => {
		const r = await call(tools, "gd_change_signature", {
			file: "scripts/camera_rig.gd", func_name: "track", params: "target: Vector2, cooldown_remaining: float",
			call_edits: [{ file: "scripts/game.gd", line: 3, args: "Vector2.ZERO, 0.0" }],
		}, root);
		assert.equal(r.isError, true);
		assert.match(r.text, /compile failed, change reverted/);
		assert.equal(readText(join(root, "scripts/camera_rig.gd")), RIG);
		assert.equal(readText(join(root, "scripts/game.gd")), GAME);
	});

	it("handles a multi-line signature and nested or quoted call arguments", async () => {
		const rig = "extends Node\nfunc track(\n\ttarget: Vector2,\n\tspeed: float,\n) -> void:\n\tprint(target, speed, \"a, b\")\n";
		const game = "extends Node\nfunc go(r) -> void:\n\tr.track(Vector2(1, 2), maxf(1.0, 2.0), \"x, y\".length())\n";
		writeFileSync(join(root, "scripts/camera_rig.gd"), rig);
		writeFileSync(join(root, "scripts/game.gd"), game);
		const r = await call(tools, "gd_change_signature", { file: "scripts/camera_rig.gd", func_name: "track", params: "target: Vector2, speed: float" }, root);
		assert.equal(r.isError, true);
		assert.match(r.text, /scripts\/game\.gd:3 passes 3, new list takes 2-2/);
		const r2 = await call(tools, "gd_change_signature", { file: "scripts/camera_rig.gd", func_name: "track", params: "target: Vector2, speed: float", call_edits: [{ file: "scripts/game.gd", line: 3, args: "Vector2(1, 2), maxf(1.0, 2.0)" }] }, root);
		assert.equal(r2.isError, false, r2.text);
		assert.match(readText(join(root, "scripts/camera_rig.gd")), /func track\(target: Vector2, speed: float\) -> void:/);
		assert.match(readText(join(root, "scripts/game.gd")), /r\.track\(Vector2\(1, 2\), maxf\(1\.0, 2\.0\)\)/);
	});

	it("rejects call_edits that name a line with no call", async () => {
		const r = await call(tools, "gd_change_signature", {
			file: "scripts/camera_rig.gd", func_name: "track", params: "target: Vector2, speed: float",
			call_edits: [{ file: "scripts/game.gd", line: 2, args: "x" }],
		}, root);
		assert.equal(r.isError, true);
		assert.match(r.text, /expected one call of track on scripts\/game\.gd:2, found 0/);
	});
});

describe("gd_write_func design card (PI_GD_CARDS=1)", () => {
	let root, tools;
	const CARD = { signature: "func clamp_health() -> int", names: ["health", "max_health"], steps: ["Clamp health into 0 to max_health", "Return it as an int"], avoid: ["no := on dictionary values"] };
	beforeEach(async () => { process.env.PI_GD_CARDS = "1"; root = makeProject(); tools = await loadTools(logDir); });
	afterEach(() => { delete process.env.PI_GD_CARDS; });
	it("puts the card in the coder prompt and logs card: true", async () => {
		mockCoder([GOOD_FUNC]);
		const r = await call(tools, "gd_write_func", { file: "scripts/stats.gd", spec: SPEC, card: CARD }, root);
		assert.equal(r.isError, false, r.text);
		const prompt = sentToCoder[0];
		assert.match(prompt, /Design card \(the steps are the required behavior\):/);
		assert.match(prompt, /Signature: func clamp_health\(\) -> int/);
		assert.match(prompt, /Names you may use \(spelled exactly\): health, max_health/);
		assert.match(prompt, /1\. Clamp health into 0 to max_health\n2\. Return it as an int/);
		assert.match(prompt, /- no := on dictionary values/);
		assert.equal(routes().filter((x) => x.outcome && x.tool === "gd_write_func").at(-1).card, true);
	});
	it("rejects a card whose signature names another function, before any coder call", async () => {
		mockCoder([GOOD_FUNC]);
		const r = await call(tools, "gd_write_func", { file: "scripts/stats.gd", func_name: "heal", spec: SPEC, card: { ...CARD, signature: "func clamp_health() -> int" } }, root);
		assert.equal(r.isError, true);
		assert.match(r.text, /card signature declares 'clamp_health' but func_name is 'heal'/);
		assert.equal(sentToCoder.length, 0);
	});
	it("rejects a card with no steps", async () => {
		mockCoder([GOOD_FUNC]);
		const r = await call(tools, "gd_write_func", { file: "scripts/stats.gd", spec: SPEC, card: { ...CARD, steps: [] } }, root);
		assert.equal(r.isError, true);
		assert.match(r.text, /at least one step/);
		assert.equal(sentToCoder.length, 0);
	});
	it("rejects a coder reply that declares a different name than the card", async () => {
		mockCoder(["func other_name() -> int:\n\treturn 1\n"]);
		const r = await call(tools, "gd_write_func", { file: "scripts/stats.gd", spec: SPEC, card: CARD }, root);
		assert.equal(r.isError, true);
		assert.match(r.text, /declared func 'other_name' but 'clamp_health' was requested/);
	});
});

describe("gd_write_func design card is off by default", () => {
	let root, tools;
	const CARD = { signature: "func clamp_health() -> int", steps: ["Return health clamped to max_health"] };
	beforeEach(async () => { delete process.env.PI_GD_CARDS; root = makeProject(); tools = await loadTools(logDir); });
	it("leaves card out of the schema and ignores it when passed", async () => {
		const schema = tools.gd_write_func.parameters;
		assert.equal((schema.properties ?? schema).card, undefined);
		assert.match(tools.gd_write_func.description, /root\.get_node_or_null\(\"\/root\/Name\"\), never by its bare name/);
		assert.doesNotMatch(tools.gd_write_func.description, /Optional card/);
		mockCoder([GOOD_FUNC]);
		const r = await call(tools, "gd_write_func", { file: "scripts/stats.gd", spec: SPEC, card: CARD }, root);
		assert.equal(r.isError, false, r.text);
		assert.doesNotMatch(sentToCoder.at(-1), /Design card/);
		assert.equal(routes().filter((x) => x.outcome && x.tool === "gd_write_func").at(-1).card, false);
	});
});

describe("gd_check autoloads in SceneTree tests", () => {
	const projectGodot = '[application]\n\nconfig/name="fixture"\n\n[autoload]\n\nGameData="*res://scripts/game_data.gd"\n';
	const dataScript = "extends Node\n\nvar gold: int = 0\n";
	let root, tools;
	beforeEach(async () => {
		root = makeProject({ "project.godot": projectGodot, "scripts/game_data.gd": dataScript });
		tools = await loadTools(logDir);
	});
	it("rejects a SceneTree test that names an autoload directly", async () => {
		const src = "extends SceneTree\n\nfunc _init() -> void:\n\tprint(GameData.gold)\n\tquit(0)\n";
		mkdirSync(join(root, "tests"), { recursive: true });
		writeFileSync(join(root, "tests/test_direct.gd"), src);
		const bad = await call(tools, "gd_check", { files: ["tests/test_direct.gd"] }, root);
		assert.equal(bad.isError, true);
		assert.match(bad.text, /uses autoload GameData by name/);
		assert.match(bad.text, /root\.get_node_or_null\("\/root\/GameData"\)/);
		assert.doesNotMatch(bad.text, /scaffold/);
	});
	it("accepts a SceneTree test that reaches the autoload at run time", async () => {
		const src = "extends SceneTree\n\nfunc _init() -> void:\n\tawait process_frame\n\tprint(autoload(\"GameData\"))\n\tquit(0)\n\nfunc autoload(node_name: String) -> Node:\n\treturn root.get_node_or_null(\"/root/\" + node_name)\n";
		mkdirSync(join(root, "tests"), { recursive: true });
		writeFileSync(join(root, "tests/test_runtime.gd"), src);
		const ok = await call(tools, "gd_check", { files: ["tests/test_runtime.gd"] }, root);
		assert.equal(ok.isError, false, ok.text);
	});
});

describe("SceneTree script hints", () => {
	let root, tools;
	const SCENE_SPEC = "Add a child node named Marker under the scene root. Takes no arguments.";
	beforeEach(async () => { root = makeProject({ "tests/test_marker.gd": "extends SceneTree\n\nfunc _check() -> String:\n\treturn \"\"\n" }); tools = await loadTools(logDir); });
	it("tells the coder to use root.add_child when a SceneTree script calls add_child()", async () => {
		mockCoder(["func _check_marker() -> String:\n\tadd_child(Node.new())\n\treturn \"\"\n", "func _check_marker() -> String:\n\troot.add_child(Node.new())\n\treturn \"\"\n"]);
		const r = await call(tools, "gd_write_func", { file: "tests/test_marker.gd", spec: SCENE_SPEC }, root);
		assert.equal(r.isError, false, r.text);
		assert.match(sentToCoder[1], /add_child\(\) is not a SceneTree method\. This script extends SceneTree, so call root\.add_child/);
	});
});
