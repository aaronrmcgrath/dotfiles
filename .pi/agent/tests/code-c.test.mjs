import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const engine = await import(join(import.meta.dirname, "..", "code", "engine.ts"));

const HAS_CTAGS = hasBin("ctags");
const HAS_CPPCHECK = hasBin("cppcheck");
const HAS_CC = hasBin("cc");

function hasBin(name) {
	try {
		execFileSync("which", [name], { stdio: "ignore" });
		return true;
	} catch {
		return false;
	}
}

function makeCFixture() {
	const dir = mkdtempSync(join(tmpdir(), "code-c-fixture-"));
	writeFileSync(join(dir, "Makefile"), "all:\n\tcc -c util.c -o /dev/null\n");
	writeFileSync(
		join(dir, "util.c"),
		[
			"#include <stdio.h>",
			"",
			"/* Add two ints. */",
			"int add(int a, int b) {",
			"\treturn a + b;",
			"}",
			"",
			"static void greet(const char *name) {",
			'\tprintf("hello %s\\n", name);',
			"}",
			"",
		].join("\n"),
	);
	return dir;
}

describe("code_* C adapter", () => {
	let dir;
	beforeEach(() => {
		engine.resetCoderFailureTracking();
		dir = makeCFixture();
	});

	it("registers .c/.h/.cpp extensions and C project markers", () => {
		const adapter = engine.adapterForFile("main.cpp");
		assert.equal(adapter.id, "c");
		assert.equal(engine.adapterForFile("util.h").id, "c");
		assert.equal(engine.adapterForFile("x.hpp").id, "c");
	});

	it("fast lint errors on gets/strcpy/strcat/sprintf and warns on system()", () => {
		const adapter = engine.adapterForFile("a.c");
		const bad = adapter.fastLint("a.c", "char b[8];\ngets(b);\nstrcpy(b, x);\nstrcat(b, x);\nsprintf(b, x);\n");
		assert.equal(bad.errors.length, 4);
		const warn = adapter.fastLint("a.c", "system(cmd);\n");
		assert.equal(warn.errors.length, 0);
		assert.equal(warn.warnings.length, 1);
	});

	it("newFile rejects gets()", async () => {
		await assert.rejects(
			engine.newFile(dir, "bad.c", "void f(void) { char b[8]; gets(b); }\n"),
			/unsafe C call|gets/,
		);
		assert.equal(existsSync(join(dir, "bad.c")), false);
	});

	it("newFile rejects strcpy() in C++ source", async () => {
		await assert.rejects(
			engine.newFile(dir, "bad.cpp", "void f() { char b[8]; strcpy(b, \"x\"); }\n"),
			/unsafe C call|strcpy/,
		);
		assert.equal(existsSync(join(dir, "bad.cpp")), false);
	});

	it("listSymbols and readSymbol return exact 1-based ranges (needs ctags)", { skip: !HAS_CTAGS && "ctags not installed" }, async () => {
		const { outline } = await engine.listSymbols(dir, "util.c");
		const add = outline.symbols.find((s) => s.name === "add");
		assert.ok(add, "add should be listed");
		assert.equal(add.kind, "func");
		assert.equal(add.startLine, 4);
		assert.equal(add.endLine, 6);

		const read = await engine.readSymbol(dir, "util.c", "greet");
		assert.equal(read.symbol.startLine, 8);
		assert.equal(read.symbol.endLine, 10);
		assert.match(read.source, /^static void greet\(/);
		assert.match(read.source, /\}$/);
	});

	it("patchSymbol auto-reverts when the result does not compile (needs ctags + cc)", { skip: (!HAS_CTAGS || !HAS_CC) && "ctags or cc not installed" }, async () => {
		const before = readFileSync(join(dir, "util.c"), "utf8");
		const broken = "int add(int a, int b) {\n\treturn a + ;\n}";
		await assert.rejects(engine.patchSymbol(dir, "util.c", "add", broken));
		assert.equal(readFileSync(join(dir, "util.c"), "utf8"), before);
	});

	it("check reports a compile error via single-file fallback (needs cc)", { skip: !HAS_CC && "cc not installed" }, async () => {
		writeFileSync(join(dir, "broken.c"), "int f(void) { return ; }\n");
		const { adapter, root } = engine.adapterForProject(dir);
		const res = await adapter.check(root, ["broken.c"]);
		assert.equal(res.ok, false);
		assert.ok(res.errors.length > 0);
	});

	it("check passes on a valid file (needs cc)", { skip: !HAS_CC && "cc not installed" }, async () => {
		const { adapter, root } = engine.adapterForProject(dir);
		const res = await adapter.check(root, ["util.c"]);
		assert.equal(res.ok, true, res.errors.join("\n"));
	});

	it("test returns a TestResult with no build system (sandboxed, no crash)", async () => {
		const { adapter, root } = engine.adapterForProject(dir);
		const res = await adapter.test(root, { timeoutMs: 5000 });
		assert.equal(res.ok, false);
		assert.match(res.output, /nothing to test/);
	});

	it("scaffoldTest writes a failing assert-based C test file", () => {
		const { adapter, root } = engine.adapterForProject(dir);
		const scaffold = adapter.scaffoldTest(root, "util.c");
		assert.match(scaffold.path, /test_util\.c$/);
		assert.match(scaffold.content, /assert\(0/);
	});

	it("secScan surfaces a cppcheck finding for an unsafe function (needs cppcheck)", { skip: !HAS_CPPCHECK && "cppcheck not installed" }, async () => {
		writeFileSync(join(dir, "bad.c"), "int f(void) {\n\tint a;\n\treturn a;\n\treturn 0;\n\tint x = 1;\n}\n");
		const { adapter, root } = engine.adapterForProject(dir);
		const res = await adapter.secScan(root, { timeoutMs: 60_000 });
		const cpp = res.findings.filter((f) => f.tool === "cppcheck");
		assert.ok(cpp.length > 0, "expected at least one cppcheck finding");
		assert.ok(cpp.some((f) => f.file === "bad.c" && f.line > 0));
	});

	it("secScan never reports ok when cppcheck itself fails (regression: failed run gave false pass)", { skip: !HAS_CPPCHECK && "cppcheck not installed" }, async () => {
		const { adapter } = engine.adapterForProject(dir);
		const res = await adapter.secScan(join(dir, "no-such-dir"), { timeoutMs: 60_000 });
		assert.equal(res.ok, false);
		assert.ok(res.findings.some((f) => f.tool === "cppcheck" && f.severity === "high"));
	});

	it("secScan runs cppcheck and gitleaks, reporting skipped tools", { skip: false }, async () => {
		const { adapter, root } = engine.adapterForProject(dir);
		const res = await adapter.secScan(root, { timeoutMs: 60_000 });
		assert.ok(Array.isArray(res.toolsRun));
		assert.ok(Array.isArray(res.skippedTools));
		if (!HAS_CPPCHECK) assert.ok(res.skippedTools.some((t) => t.startsWith("cppcheck")));
		assert.equal(typeof res.ok, "boolean");
	});
});
