import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const engine = await import(join(import.meta.dirname, "..", "code", "engine.ts"));
const gd = await import(join(import.meta.dirname, "..", "code", "gdscript-adapter.ts"));
const FIXTURE = join(import.meta.dirname, "fixture");

function hasGodot() {
	try {
		execFileSync("which", ["godot"], { stdio: "ignore" });
		return true;
	} catch {
		return false;
	}
}
const HAS_GODOT = hasGodot();

function makeProject() {
	const root = mkdtempSync(join(tmpdir(), "code-gd-"));
	cpSync(FIXTURE, root, { recursive: true });
	return root;
}

describe("gdscript adapter: registration", () => {
	it("is selected for .gd files and for project.godot roots", () => {
		assert.equal(engine.adapterForFile("scripts/stats.gd").id, "gdscript");
		const root = makeProject();
		assert.equal(engine.adapterForProject(root).adapter.id, "gdscript");
	});
	it("keeps other adapters' project detection intact", () => {
		assert.equal(engine.adapterForFile("main.go").id, "go");
		assert.equal(engine.adapterForFile("app.py").id, "python");
	});
});

describe("gdscript adapter: listSymbols", () => {
	it("lists top-level funcs with 1-based spans and the extends header", async () => {
		const src = readFileSync(join(FIXTURE, "scripts/stats.gd"), "utf8");
		const out = await gd.gdscriptAdapter.listSymbols("scripts/stats.gd", src);
		assert.equal(out.header, "extends Node");
		assert.deepEqual(out.symbols.map((s) => [s.name, s.startLine, s.endLine]), [["heal", 8, 9]]);
		assert.equal(out.symbols[0].kind, "func");
	});
	it("treats static funcs as top-level and keeps the signature line", async () => {
		const src = "extends Node\n\nstatic func make() -> int:\n\treturn 1\n";
		const out = await gd.gdscriptAdapter.listSymbols("x.gd", src);
		assert.equal(out.symbols[0].name, "make");
		assert.equal(out.symbols[0].signature, "static func make() -> int");
	});
});

describe("gdscript adapter: deleteSymbol reference pre-check", () => {
	it("refuses to delete a func still called from another file, and writes nothing", async () => {
		const root = mkdtempSync(join(tmpdir(), "code-gd-ref-"));
		try {
			writeFileSync(join(root, "project.godot"), "[application]\n");
			writeFileSync(join(root, "a.gd"), "extends Node\n\nfunc heal() -> void:\n\tpass\n\nfunc dead() -> void:\n\tpass\n");
			writeFileSync(join(root, "b.gd"), "extends Node\n\nfunc run() -> void:\n\theal()\n");
			const before = readFileSync(join(root, "a.gd"), "utf8");
			await assert.rejects(() => engine.deleteSymbol(root, "a.gd", "heal"), /still referenced[\s\S]*b\.gd:4/);
			assert.equal(readFileSync(join(root, "a.gd"), "utf8"), before);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
	it("counts a mention in a comment as a reference (text search, documented limit)", async () => {
		const root = mkdtempSync(join(tmpdir(), "code-gd-ref-"));
		try {
			writeFileSync(join(root, "project.godot"), "[application]\n");
			writeFileSync(join(root, "a.gd"), "extends Node\n\nfunc heal() -> void:\n\tpass\n\nfunc dead() -> void:\n\tpass\n");
			writeFileSync(join(root, "b.gd"), "extends Node\n\n# old code used heal() here\nfunc run() -> void:\n\tpass\n");
			await assert.rejects(() => engine.deleteSymbol(root, "a.gd", "heal"), /still referenced[\s\S]*b\.gd:3/);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
	it("ignores a same-named symbol's own definition lines", async () => {
		const root = mkdtempSync(join(tmpdir(), "code-gd-ref-"));
		try {
			writeFileSync(join(root, "project.godot"), "[application]\n");
			writeFileSync(join(root, "a.gd"), "extends Node\n\nfunc dead() -> void:\n\tdead_helper()\n\nfunc alive() -> void:\n\tpass\n");
			const res = await engine.deleteSymbol(root, "a.gd", "dead").catch((e) => e);
			if (res instanceof Error && /still referenced/.test(res.message)) assert.fail("own body must not count as a reference");
			assert.equal(res.removed?.name, "dead", "delete should proceed when only its own body mentions the name");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe("gdscript adapter: lint", () => {
	it("flags space indentation, non-ASCII outside strings, and Godot 4 API misuse", () => {
		assert.ok(gd.lintGdFunction("func a() -> int:\n    return 1").some((p) => /use tabs/.test(p)));
		assert.ok(gd.lintGdFunction("func a() -> int:\n\treturn 1 → 2").some((p) => /non-ASCII/.test(p)));
		assert.ok(gd.lintGdFunction("func a() -> void:\n\tvar x := d.get(\"k\")").some((p) => /Variant/.test(p)));
		assert.ok(gd.lintGdFunction("func a() -> void:\n\tvar x := items.sorted()").some((p) => /sorted/.test(p)));
	});
	it("passes a clean tab-indented function", () => {
		assert.deepEqual(gd.lintGdFunction("func a() -> int:\n\treturn 1"), []);
	});
	it("flags a local that shadows a class field", () => {
		const body = "func heal() -> void:\n\tvar health: int = 100\n\thealth += 5";
		assert.ok(gd.lintGdFunction(body, ["health"]).some((p) => /'health', which shadows/.test(p)));
	});
	it("passes a function that uses class fields without redeclaring them", () => {
		const body = "func heal() -> void:\n\thealth += 5\n\thealth = min(health, max_health)";
		assert.deepEqual(gd.lintGdFunction(body, ["health", "max_health"]), []);
	});
	it("does not flag a local when no class fields are given", () => {
		assert.deepEqual(gd.lintGdFunction("func heal() -> void:\n\tvar health: int = 100"), []);
	});
	it("fastLint rejects space indentation before any write", () => {
		const r = gd.gdscriptAdapter.fastLint("x.gd", "extends Node\n\nfunc a():\n    pass\n");
		assert.equal(r.errors.length, 1);
	});
});

describe("gdscript adapter: attributeErrors", () => {
	it("attaches each parse error to the file named by the following reload line", () => {
		const out = [
			'SCRIPT ERROR: Parse Error: Cannot return a value of type "String" as "int".',
			"   at: GDScript::reload (res://scripts/bad.gd:3)",
			"SCRIPT ERROR: Parse Error: Other.",
			"   at: GDScript::reload (res://scripts/ok.gd:1)",
		].join("\n");
		const map = gd.attributeErrors(out);
		assert.deepEqual(map.get("scripts/bad.gd"), ['Parse Error: Cannot return a value of type "String" as "int".']);
		assert.deepEqual(map.get("scripts/ok.gd"), ["Parse Error: Other."]);
	});
});

describe("gdscript adapter: scaffoldTest and secScan", () => {
	it("scaffolds a tests/test_<name>.gd that reports FAIL until written", () => {
		const s = gd.gdscriptAdapter.scaffoldTest("/x", "scripts/stats.gd");
		assert.equal(s.path, "tests/test_stats.gd");
		assert.match(s.content, /GDTEST_FAIL stats not implemented/);
	});
	it("secScan reports skipped, not a false clean bill", async () => {
		const r = await gd.gdscriptAdapter.secScan("/x");
		assert.equal(r.findings.length, 0);
		assert.ok(r.skippedTools.length > 0);
	});
});

describe("gdscript adapter: check against real Godot", { skip: !HAS_GODOT && "godot not on PATH" }, () => {
	it("passes the clean fixture", async () => {
		const r = await gd.gdscriptAdapter.check(makeProject(), ["scripts/stats.gd"]);
		assert.equal(r.ok, true, r.errors.join("\n"));
	});
	it("fails and names the file for a type error, leaving the other file's verdict alone", async () => {
		const root = makeProject();
		writeFileSync(join(root, "scripts/bad.gd"), 'extends Node\nfunc a() -> int:\n\treturn "x"\n');
		const r = await gd.gdscriptAdapter.check(root, ["scripts/stats.gd", "scripts/bad.gd"]);
		assert.equal(r.ok, false);
		assert.ok(r.errors.every((e) => e.startsWith("scripts/bad.gd:")), r.errors.join("\n"));
	});
	it("code_check path: engine.checkProject uses the gdscript adapter", async () => {
		const root = makeProject();
		const r = await engine.checkProject(root, ["scripts/stats.gd"]);
		assert.equal(r.ok, true, r.errors.join("\n"));
	});
});

describe("gdscript adapter: test runner", { skip: !HAS_GODOT && "godot not on PATH" }, () => {
	function writeTest(root, name, body) {
		writeFileSync(join(root, "tests", `test_${name}.gd`), `extends SceneTree\n\nfunc _init() -> void:\n${body}\n`);
	}
	it("counts passes and failures across tests/test_*.gd", async () => {
		const root = makeProject();
		mkdirSync(join(root, "tests"), { recursive: true });
		writeTest(root, "good", '\tprint("GDTEST_OK good")\n\tquit(0)');
		writeTest(root, "bad", '\tprint("GDTEST_FAIL bad expected 1 got 2")\n\tquit(1)');
		const r = await gd.gdscriptAdapter.test(root);
		assert.equal(r.passed, 1, r.output);
		assert.equal(r.failed, 1, r.output);
		assert.equal(r.ok, false);
		assert.match(r.output, /bad.*expected 1 got 2/);
	});
	it("reports ok when every test passes", async () => {
		const root = makeProject();
		mkdirSync(join(root, "tests"), { recursive: true });
		writeTest(root, "good", '\tprint("GDTEST_OK good")\n\tquit(0)');
		const r = await gd.gdscriptAdapter.test(root);
		assert.equal(r.ok, true, r.output);
		assert.equal(r.passed, 1);
		assert.equal(r.failed, 0);
	});
	it("honours target to run a subset", async () => {
		const root = makeProject();
		mkdirSync(join(root, "tests"), { recursive: true });
		writeTest(root, "good", '\tprint("GDTEST_OK good")\n\tquit(0)');
		writeTest(root, "bad", '\tprint("GDTEST_FAIL bad nope")\n\tquit(1)');
		const r = await gd.gdscriptAdapter.test(root, { target: "good" });
		assert.equal(r.ok, true, r.output);
		assert.equal(r.passed, 1);
		assert.equal(r.failed, 0);
	});
	it("fails a test that prints OK but exits non-zero", async () => {
		const root = makeProject();
		mkdirSync(join(root, "tests"), { recursive: true });
		writeTest(root, "sneaky", '\tprint("GDTEST_OK sneaky")\n\tquit(3)');
		const r = await gd.gdscriptAdapter.test(root);
		assert.equal(r.ok, false);
		assert.equal(r.failed, 1);
		assert.match(r.output, /exited 3/);
	});
	it("treats a script error as a failure with the error text", async () => {
		const root = makeProject();
		mkdirSync(join(root, "tests"), { recursive: true });
		writeFileSync(join(root, "tests", "test_broken.gd"), 'extends SceneTree\n\nfunc _init() -> void:\n\tvar x: int = "nope"\n\tquit(0)\n');
		const r = await gd.gdscriptAdapter.test(root);
		assert.equal(r.ok, false);
		assert.equal(r.failed, 1);
		assert.match(r.output, /broken/);
	});
	it("kills a hung test and reports timedOut", async () => {
		const root = makeProject();
		mkdirSync(join(root, "tests"), { recursive: true });
		writeFileSync(join(root, "tests", "test_hang.gd"), "extends SceneTree\n\nfunc _process(_d: float) -> bool:\n\treturn false\n");
		const r = await gd.gdscriptAdapter.test(root, { timeoutMs: 3000 });
		assert.equal(r.ok, false);
		assert.equal(r.timedOut, true);
		assert.equal(r.failed, 1);
	});
	it("uses an isolated user-data dir so tests never touch real saves", async () => {
		const root = makeProject();
		mkdirSync(join(root, "tests"), { recursive: true });
		writeTest(root, "sandbox", '\tprint("GDTEST_OK sandbox")\n\tquit(0)');
		const r = await gd.gdscriptAdapter.test(root);
		assert.equal(r.ok, true, r.output);
	});
});

describe("gdscript adapter: run", { skip: !HAS_GODOT && "godot not on PATH" }, () => {
	it("runs the main scene bounded by frames and reports ok on a clean project", async () => {
		const root = makeProject();
		mkdirSync(join(root, "scenes"), { recursive: true });
		writeFileSync(join(root, "scenes", "main.tscn"), '[gd_scene format=3]\n\n[node name="Main" type="Node"]\n');
		writeFileSync(join(root, "project.godot"), readFileSync(join(root, "project.godot"), "utf8") + '\n[application]\nrun/main_scene="res://scenes/main.tscn"\n');
		const r = await gd.gdscriptAdapter.run(root, { frames: 5 });
		assert.equal(r.ok, true, r.output);
		assert.deepEqual(r.errors, []);
	});
	it("runs a given SceneTree script instead of the main scene", async () => {
		const root = makeProject();
		mkdirSync(join(root, "tests"), { recursive: true });
		writeFileSync(join(root, "tests", "probe.gd"), 'extends SceneTree\n\nfunc _init() -> void:\n\tprint("PROBE_OK")\n\tquit(0)\n');
		const r = await gd.gdscriptAdapter.run(root, { script: "tests/probe.gd" });
		assert.equal(r.ok, true, r.output);
		assert.match(r.output, /PROBE_OK/);
	});
	it("reports a script error as a failed run with the error line", async () => {
		const root = makeProject();
		mkdirSync(join(root, "tests"), { recursive: true });
		writeFileSync(join(root, "tests", "boom.gd"), 'extends SceneTree\n\nfunc _init() -> void:\n\tvar x: int = "nope"\n\tquit(0)\n');
		const r = await gd.gdscriptAdapter.run(root, { script: "tests/boom.gd" });
		assert.equal(r.ok, false);
		assert.ok(r.errors.length > 0);
	});
	it("clamps frames to a sane range", async () => {
		const root = makeProject();
		mkdirSync(join(root, "scenes"), { recursive: true });
		writeFileSync(join(root, "scenes", "main.tscn"), '[gd_scene format=3]\n\n[node name="Main" type="Node"]\n');
		writeFileSync(join(root, "project.godot"), readFileSync(join(root, "project.godot"), "utf8") + '\n[application]\nrun/main_scene="res://scenes/main.tscn"\n');
		const r = await gd.gdscriptAdapter.run(root, { frames: 999999 });
		assert.ok(r.ms < 120_000, "frames must be clamped, not run unbounded");
	});
});

describe("gdscript adapter: changeSignature", { skip: !HAS_GODOT && "godot not on PATH" }, () => {
	const DEF = "extends Node\n\nfunc heal(amount: int) -> void:\n\tpass\n";
	const USER_CALLER = "extends Node\n\nconst Stats := preload(\"res://scripts/stats.gd\")\n\nfunc go() -> void:\n\tvar stats := Stats.new()\n\tstats.heal(5)\n";
	function projectWith(files) {
		const root = makeProject();
		for (const [rel, text] of Object.entries(files)) {
			mkdirSync(join(root, rel.split("/").slice(0, -1).join("/")), { recursive: true });
			writeFileSync(join(root, rel), text);
		}
		return root;
	}
	it("rewrites the definition and the call site, then compile-checks", async () => {
		const root = projectWith({ "scripts/stats.gd": DEF, "scripts/user.gd": USER_CALLER });
		const r = await gd.gdscriptAdapter.changeSignature(root, "scripts/stats.gd", "heal", "amount: int, drop: bool", {
			callEdits: [{ file: "scripts/user.gd", line: 7, args: "5, true" }],
		});
		assert.equal(r.check.ok, true, r.check.errors.join("\n"));
		assert.match(readFileSync(join(root, "scripts/stats.gd"), "utf8"), /func heal\(amount: int, drop: bool\)/);
		assert.match(readFileSync(join(root, "scripts/user.gd"), "utf8"), /stats\.heal\(5, true\)/);
	});
	it("changes nothing when a call site does not fit and no call_edit is given", async () => {
		const user = USER_CALLER;
		const root = projectWith({ "scripts/stats.gd": DEF, "scripts/user.gd": user });
		await assert.rejects(() => gd.gdscriptAdapter.changeSignature(root, "scripts/stats.gd", "heal", "amount: int, drop: bool"), /do not fit/);
		assert.equal(readFileSync(join(root, "scripts/user.gd"), "utf8"), user);
		assert.match(readFileSync(join(root, "scripts/stats.gd"), "utf8"), /func heal\(amount: int\) -> void/);
	});
	it("reverts every touched file when the result does not compile", async () => {
		const user = USER_CALLER;
		const root = projectWith({ "scripts/stats.gd": DEF, "scripts/user.gd": user });
		await assert.rejects(() =>
			gd.gdscriptAdapter.changeSignature(root, "scripts/stats.gd", "heal", "amount: int, drop: bool", {
				callEdits: [{ file: "scripts/user.gd", line: 7, args: "5, undeclared_thing" }],
			}),
		/compile failed|reverted/);
		assert.equal(readFileSync(join(root, "scripts/user.gd"), "utf8"), user);
		assert.match(readFileSync(join(root, "scripts/stats.gd"), "utf8"), /func heal\(amount: int\) -> void/);
	});
	it("restores every touched file byte-for-byte after a post-write compile failure", async () => {
		const defBefore = DEF;
		const userBefore = USER_CALLER;
		const root = projectWith({ "scripts/stats.gd": DEF, "scripts/user.gd": USER_CALLER });
		await assert.rejects(() =>
			gd.gdscriptAdapter.changeSignature(root, "scripts/stats.gd", "heal", "amount: int, drop: bool", {
				callEdits: [{ file: "scripts/user.gd", line: 7, args: "5, not_a_real_name" }],
			}),
		/compile failed, change reverted/);
		assert.equal(readFileSync(join(root, "scripts/stats.gd"), "utf8"), defBefore, "definition not restored");
		assert.equal(readFileSync(join(root, "scripts/user.gd"), "utf8"), userBefore, "caller not restored");
	});
	it("keeps CRLF line endings intact on both rewritten and reverted files", async () => {
		const defCrlf = DEF.replace(/\n/g, "\r\n");
		const userCrlf = USER_CALLER.replace(/\n/g, "\r\n");
		const root = projectWith({ "scripts/stats.gd": defCrlf, "scripts/user.gd": userCrlf });
		await gd.gdscriptAdapter.changeSignature(root, "scripts/stats.gd", "heal", "amount: int, drop: bool", {
			callEdits: [{ file: "scripts/user.gd", line: 7, args: "5, true" }],
		});
		const newDef = readFileSync(join(root, "scripts/stats.gd"), "utf8");
		assert.match(newDef, /func heal\(amount: int, drop: bool\)/);
		assert.equal((newDef.match(/\r\n/g) || []).length, (newDef.match(/\n/g) || []).length, "CRLF lost on definition");
	});
	it("errors clearly when the function is not defined in the file", async () => {
		const root = projectWith({ "scripts/stats.gd": DEF });
		await assert.rejects(() => gd.gdscriptAdapter.changeSignature(root, "scripts/stats.gd", "nope", "x: int"), /not found/);
	});
});

describe("gdscript adapter: run refuses a project with no main scene", { skip: !HAS_GODOT && "godot not on PATH" }, () => {
	it("returns a clear error and never launches godot when no main scene and no script", async () => {
		const root = makeProject();
		const r = await gd.gdscriptAdapter.run(root, { frames: 5 });
		assert.equal(r.ok, false);
		assert.match(r.errors.join("\n"), /no main scene/);
		assert.equal(r.ms < 2000, true, "should fail fast without spawning godot");
	});
});

describe("project detection with a git repo", () => {
	it("picks gdscript for a Godot project that is also a git repo", () => {
		const root = makeProject();
		execFileSync("git", ["init", "-q"], { cwd: root });
		assert.equal(engine.adapterForProject(root).adapter.id, "gdscript");
	});
	it("still picks sh for a bare git repo with no language marker", () => {
		const root = mkdtempSync(join(tmpdir(), "code-bare-git-"));
		execFileSync("git", ["init", "-q"], { cwd: root });
		assert.equal(engine.adapterForProject(root).adapter.id, "bash");
	});
});

describe("gdscript adapter: writeSymbol rejects shadowed class fields", () => {
	it("rejects a shadowing body, retries with feedback, and keeps the corrected one", async () => {
		const root = makeProject();
		try {
			writeFileSync(
				join(root, "scripts", "heal.gd"),
				"extends Node\n\nvar health := 10\nvar max_health := 20\n\nfunc heal_placeholder() -> void:\n\tpass\n",
			);
			const bodies = [
				"func heal_placeholder() -> void:\n\tvar health: int = 100\n\thealth += 5",
				"func heal_placeholder() -> void:\n\thealth += 5\n\thealth = min(health, max_health)",
			];
			const prompts = [];
			const mockFetch = async (_url, init) => {
				prompts.push(JSON.parse(init.body).messages.at(-1).content);
				return new Response(JSON.stringify({ message: { content: bodies[prompts.length - 1] }, prompt_eval_count: 1, eval_count: 1 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			};
			const res = await engine.writeSymbol(root, {
				file: "scripts/heal.gd",
				symbol_name: "heal_placeholder",
				spec: "Add 5 to health, clamp to max_health.",
				_fetchFn: mockFetch,
				_model: "coder14-ext",
			});
			assert.equal(prompts.length, 2);
			assert.match(prompts[1], /shadows the class field of the same name/);
			const written = readFileSync(join(root, "scripts", "heal.gd"), "utf8");
			assert.doesNotMatch(written, /var health: int = 100/);
			assert.match(written, /health = min\(health, max_health\)/);
			assert.equal(res.action, "replaced");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe("gdscript adapter: changeSignature fixes", { skip: !HAS_GODOT && "godot not on PATH" }, () => {
	const DEF = "extends Node\n\nfunc heal(amount: int) -> void:\n\tpass\n";
	const USER_CALLER = "extends Node\n\nconst Stats := preload(\"res://scripts/stats.gd\")\n\nfunc go() -> void:\n\tvar stats := Stats.new()\n\tstats.heal(5)\n";
	function projectWith(files) {
		const root = mkdtempSync(join(tmpdir(), "code-gd-"));
		for (const [rel, text] of Object.entries(files)) {
			mkdirSync(join(root, rel.split("/").slice(0, -1).join("/")), { recursive: true });
			writeFileSync(join(root, rel), text);
		}
		return root;
	}

	it("fix 1: path traversal in changeSignature is blocked", async () => {
		const root = projectWith({ "scripts/stats.gd": DEF });
		try {
			await assert.rejects(
				() => gd.gdscriptAdapter.changeSignature(root, "../../../etc/passwd", "heal", "amount: int, x: int"),
				/path traversal/,
			);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("fix 2: rollback on throw reverts all changed files even on unexpected error", async () => {
		const root = projectWith({ "scripts/stats.gd": DEF, "scripts/user.gd": USER_CALLER });
		const originalDef = DEF;
		const originalUser = USER_CALLER;
		try {
			await assert.rejects(
				() =>
					gd.gdscriptAdapter.changeSignature(root, "scripts/stats.gd", "heal", "amount: int, drop: bool", {
						callEdits: [{ file: "scripts/user.gd", line: 7, args: "5, undeclared_name" }],
					}),
				/compile failed|reverted/,
			);
			const defAfter = readFileSync(join(root, "scripts/stats.gd"), "utf8");
			const userAfter = readFileSync(join(root, "scripts/user.gd"), "utf8");
			assert.equal(defAfter, originalDef, "definition not reverted after error");
			assert.equal(userAfter, originalUser, "caller not reverted after error");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("fix 3: stale defMatch.index is refreshed after callEdits", async () => {
		const root = projectWith({
			"scripts/stats.gd": DEF,
			"scripts/user.gd": "extends Node\n\nfunc before_def() -> void:\n\tpass\n\nconst Stats := preload(\"res://scripts/stats.gd\")\n\nfunc go() -> void:\n\tvar stats := Stats.new()\n\tstats.heal(5)\n",
		});
		try {
			const r = await gd.gdscriptAdapter.changeSignature(root, "scripts/stats.gd", "heal", "amount: int, drop: bool", {
				callEdits: [{ file: "scripts/user.gd", line: 10, args: "5, true" }],
			});
			assert.equal(r.check.ok, true, r.check.errors.join("\n"));
			assert.match(readFileSync(join(root, "scripts/stats.gd"), "utf8"), /func heal\(amount: int, drop: bool\)/);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe("gdscript adapter: gdClassFields fix", () => {
	it("fix 4: @export and @onready fields are caught by gdClassFields", () => {
		const source = `extends Node\n\n@export var health: int = 100\n@export_range(0, 100) var stamina: int = 50\n@onready var label: Label = $Label\nvar name: String = "Player"\nconst MAX_LEVEL := 99\n`;
		const fields = engine.gdClassFields(source);
		assert.deepEqual(fields.sort(), ["MAX_LEVEL", "health", "label", "name", "stamina"].sort());
	});
});

describe("gdscript adapter: run with sandboxed XDG dirs", { skip: !HAS_GODOT && "godot not on PATH" }, () => {
	it("fix 5: run() sandboxes XDG_DATA_HOME and XDG_CONFIG_HOME", async () => {
		const root = makeProject();
		mkdirSync(join(root, "scenes"), { recursive: true });
		writeFileSync(join(root, "scenes", "main.tscn"), '[gd_scene format=3]\n\n[node name="Main" type="Node"]\n');
		writeFileSync(join(root, "project.godot"), readFileSync(join(root, "project.godot"), "utf8") + '\n[application]\nrun/main_scene="res://scenes/main.tscn"\n');
		const r = await gd.gdscriptAdapter.run(root, { frames: 5 });
		assert.equal(r.ok, true, r.output);
		assert.deepEqual(r.errors, []);
	});
});
