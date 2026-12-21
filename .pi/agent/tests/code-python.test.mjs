import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const engine = await import(join(import.meta.dirname, "..", "code", "engine.ts"));

function makePythonFixture() {
	const dir = mkdtempSync(join(tmpdir(), "code-py-fixture-"));
	mkdirSync(join(dir, "templates"), { recursive: true });
	writeFileSync(
		join(dir, "pyproject.toml"),
		[
			"[project]",
			'name = "webdemo"',
			'version = "0.1.0"',
			'requires-python = ">=3.11"',
			"",
			"[dependency-groups]",
			'dev = ["pytest"]',
			"",
		].join("\n"),
	);
	writeFileSync(
		join(dir, "app.py"),
		[
			"from dataclasses import dataclass",
			"",
			"",
			"@dataclass",
			"class Greeter:",
			"    prefix: str",
			"",
			"    def greet(self, name: str) -> str:",
			'        return f"{self.prefix} {name}"',
			"",
			"",
			"async def health() -> dict[str, str]:",
			'    return {"status": "ok"}',
			"",
			"",
			"def helper_unused() -> str:",
			'    return "ok"',
			"",
		].join("\n"),
	);
	writeFileSync(
		join(dir, "templates", "index.html"),
		'<!doctype html><html><body><h1>{{ title }}</h1><button hx-get="/health">Ping</button></body></html>\n',
	);
	return dir;
}

describe("code_* engine + Python adapter", () => {
	let dir;
	beforeEach(() => {
		engine.resetCoderFailureTracking();
		dir = makePythonFixture();
	});

	it("lists and reads symbols via stdlib ast (classes, methods, async funcs, decorators)", async () => {
		try {
			const { outline } = await engine.listSymbols(dir, "app.py");
			assert.match(outline.header, /from dataclasses import dataclass/);
			const names = outline.symbols.map((s) => s.qualifiedName);
			assert.deepEqual(names, ["Greeter", "Greeter.greet", "health", "helper_unused"]);

			const cls = await engine.readSymbol(dir, "app.py", "Greeter");
			assert.match(cls.numbered, /@dataclass/);

			const method = await engine.readSymbol(dir, "app.py", "Greeter.greet");
			assert.equal(method.symbol.kind, "method");
			assert.match(method.numbered, /def greet/);

			const asyncFn = await engine.readSymbol(dir, "app.py", "health");
			assert.match(asyncFn.symbol.signature, /^async def health/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("newFile verifies valid Python and deletes invalid or insecure files", async () => {
		try {
			const ok = await engine.newFile(dir, "util.py", 'def double(n: int) -> int:\n    return n * 2\n');
			assert.equal(ok.check.ok, true);
			assert.equal(existsSync(join(dir, "util.py")), true);

			// Type error caught by pyright -> removed
			await assert.rejects(
				() => engine.newFile(dir, "bad_type.py", 'def bad(n: int) -> int:\n    return "not-an-int"\n'),
				/Verification failed/,
			);
			assert.equal(existsSync(join(dir, "bad_type.py")), false);

			// shell=True caught by fast lint -> never created
			await assert.rejects(
				() => engine.newFile(dir, "cmd.py", 'import subprocess\ndef run(c: str) -> None:\n    subprocess.run(c, shell=True)\n'),
				/Fast lint failed/,
			);
			assert.equal(existsSync(join(dir, "cmd.py")), false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("patchSymbol enforces hybrid gate and auto-reverts on type/lint error", async () => {
		try {
			const res = await engine.patchSymbol(dir, {
				file: "app.py",
				symbol_name: "helper_unused",
				source: 'def helper_unused() -> str:\n    return "updated"',
				stateful: true,
				_coderOnOverride: true,
			});
			assert.equal(res.action, "replaced");
			assert.match(readFileSync(join(dir, "app.py"), "utf8"), /return "updated"/);

			const before = readFileSync(join(dir, "app.py"), "utf8");
			await assert.rejects(
				() =>
					engine.patchSymbol(dir, {
						file: "app.py",
						symbol_name: "helper_unused",
						source: "def helper_unused() -> str:\n    return 12345",
						stateful: true,
						_coderOnOverride: true,
					}),
				/reverted/,
			);
			assert.equal(readFileSync(join(dir, "app.py"), "utf8"), before);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("writeSymbol uses local coder and escalates on repeated failure", async () => {
		try {
			const models = [];
			const mockFetch = async (_url, init) => {
				const body = JSON.parse(init.body);
				models.push(body.model);
				const content =
					body.model === "coder32-ext"
						? 'def helper_unused() -> str:\n    return "from-coder32"'
						: "def helper_unused() -> str:\n    return 999";
				return new Response(JSON.stringify({ message: { content }, prompt_eval_count: 10, eval_count: 5 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			};

			const res = await engine.writeSymbol(dir, {
				file: "app.py",
				symbol_name: "helper_unused",
				spec: 'Return "from-coder32".',
				_fetchFn: mockFetch,
				_model: "coder14-ext",
				_escalationModel: "coder32-ext",
			});
			assert.equal(res.escalated, true);
			assert.deepEqual(models, ["coder14-ext", "coder14-ext", "coder32-ext"]);
			assert.match(readFileSync(join(dir, "app.py"), "utf8"), /from-coder32/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("checkProject catches Jinja | safe XSS and unbalanced template delimiters", async () => {
		try {
			const clean = await engine.checkProject(dir);
			assert.equal(clean.ok, true);

			writeFileSync(join(dir, "templates", "xss.html"), "<p>{{ user_html | safe }}</p>\n");
			const xss = await engine.checkProject(dir);
			assert.equal(xss.ok, false);
			assert.ok(xss.errors.some((e) => e.includes("safe")));
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("scoped checkProject ignores broken templates outside the changed files", async () => {
		try {
			writeFileSync(join(dir, "templates", "broken.html"), "<p>{{ x | }}</p>\n");
			writeFileSync(join(dir, "templates", "fine.html"), "<p>{{ x }}</p>\n");
			const full = await engine.checkProject(dir);
			assert.equal(full.ok, false);
			const scoped = await engine.checkProject(dir, ["templates/fine.html"]);
			assert.equal(scoped.ok, true, scoped.errors.join("\n"));
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("newTest scaffolds FastAPI TestClient & unit tests, and testProject runs pytest via uv", async () => {
		try {
			const httpScaffold = await engine.newTest(dir, "routes.py", { httpHandler: true });
			assert.equal(httpScaffold.file, "tests/test_routes.py");
			assert.match(httpScaffold.content, /TestClient/);
			rmSync(join(dir, httpScaffold.file));

			const unitScaffold = await engine.newTest(dir, "app.py");
			assert.equal(unitScaffold.file, "tests/test_app.py");

			// Red: scaffolded test fails
			const red = await engine.testProject(dir);
			assert.equal(red.ok, false);
			assert.equal(red.failed, 1);

			// Green: real passing unit test
			writeFileSync(
				join(dir, "tests", "test_app.py"),
				[
					"from app import Greeter",
					"",
					"",
					"def test_greeter() -> None:",
					'    assert Greeter("hi").greet("htmx") == "hi htmx"',
					"",
				].join("\n"),
			);
			const green = await engine.testProject(dir);
			assert.equal(green.ok, true);
			assert.equal(green.passed, 1);
			assert.equal(green.failed, 0);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("secScanProject runs ruff-security and gitleaks", async () => {
		try {
			const res = await engine.secScanProject(dir);
			assert.ok(res.toolsRun.includes("ruff-security"));
			assert.ok(res.toolsRun.includes("gitleaks"));
			assert.equal(res.ok, true, `unexpected findings: ${JSON.stringify(res.findings)}`);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
