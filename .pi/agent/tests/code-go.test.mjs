import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const engine = await import(join(import.meta.dirname, "..", "code", "engine.ts"));
const lint = await import(join(import.meta.dirname, "..", "code", "lint.ts"));

function makeGoFixture() {
	const dir = mkdtempSync(join(tmpdir(), "code-go-fixture-"));
	mkdirSync(join(dir, "templates"), { recursive: true });
	writeFileSync(join(dir, "go.mod"), "module example.com/webdemo\n\ngo 1.22\n");
	writeFileSync(
		join(dir, "server.go"),
		[
			"package main",
			"",
			'import "net/http"',
			"",
			"// Server holds app dependencies.",
			"type Server struct {",
			"\tTitle string",
			"}",
			"",
			"// HandleIndex renders the landing response.",
			"func (s *Server) HandleIndex(w http.ResponseWriter, r *http.Request) {",
			'\t_, _ = w.Write([]byte("hello " + s.Title))',
			"}",
			"",
			"func helperUnused() string {",
			'\treturn "ok"',
			"}",
			"",
			"func main() {",
			'\ts := &Server{Title: "world"}',
			"\tmux := http.NewServeMux()",
			'\tmux.HandleFunc("/", s.HandleIndex)',
			"\t_ = mux",
			"}",
			"",
		].join("\n"),
	);
	writeFileSync(
		join(dir, "templates", "index.html"),
		'<!doctype html><html><body><h1>{{.Title}}</h1><button hx-get="/ping">Ping</button></body></html>\n',
	);
	return dir;
}

describe("fast lint", () => {
	it("catches secrets, Go XSS escapes, and HTMX template XSS", () => {
		const goBad = lint.runFastLint("handler.go", 'out := template.HTML(userInput)\nkey := "AKIA1234567890ABCDEF"');
		assert.equal(goBad.errors.length, 2);

		const htmlBad = lint.runFastLint("templates/a.html", '<div hx-on:click="alert({{.Name}})">{{ .Raw | safe }}</div>');
		assert.equal(htmlBad.errors.length, 2);
	});

	it("exempts only the sanctioned template.HTML conversion in rss/summary.go", () => {
		const conv = "out := template.HTML(summary)";
		const conversionErrors = (path) =>
			lint.runFastLint(path, conv).errors.filter((e) => e.includes("unescaped template conversion")).length;

		assert.equal(conversionErrors("internal/module/rss/summary.go"), 0);
		assert.equal(conversionErrors("internal/module/rss/feed.go"), 1);
		assert.equal(conversionErrors("internal/other/summary.go"), 1);
		assert.equal(conversionErrors("x/notinternal/module/rss/summary.go"), 1);
	});
});

describe("code_* engine + Go adapter", () => {
	let dir;
	beforeEach(() => {
		engine.resetCoderFailureTracking();
		dir = makeGoFixture();
	});

	it("lists and reads symbols via real go/ast (including receiver methods)", async () => {
		try {
			const { outline } = await engine.listSymbols(dir, "server.go");
			assert.match(outline.header, /package main/);
			const names = outline.symbols.map((s) => s.qualifiedName);
			assert.deepEqual(names, ["Server", "(*Server).HandleIndex", "helperUnused", "main"]);

			const read = await engine.readSymbol(dir, "server.go", "HandleIndex");
			assert.match(read.numbered, /HandleIndex/);
			assert.equal(read.symbol.kind, "method");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("routes .gd files to the gdscript adapter instead of rejecting them", async () => {
		writeFileSync(join(dir, "player.gd"), "extends Node\n\nfunc heal() -> void:\n\tpass\n");
		const res = await engine.listSymbols(dir, "player.gd");
		assert.equal(res.outline.symbols[0].name, "heal");
		rmSync(dir, { recursive: true, force: true });
	});

	it("newFile verifies valid files and deletes invalid or insecure files", async () => {
		try {
			const ok = await engine.newFile(dir, "greet.go", 'package main\n\nfunc Greet(name string) string {\n\treturn "hi " + name\n}\n');
			assert.equal(ok.check.ok, true);
			assert.equal(existsSync(join(dir, "greet.go")), true);

			await assert.rejects(() => engine.newFile(dir, "broken.go", "package main\nfunc Broken( {\n"), /Verification failed/);
			assert.equal(existsSync(join(dir, "broken.go")), false);

			await assert.rejects(
				() => engine.newFile(dir, "xss.go", 'package main\nimport "html/template"\nfunc Bad(s string) template.HTML { return template.HTML(s) }\n'),
				/Fast lint failed/,
			);
			assert.equal(existsSync(join(dir, "xss.go")), false);

			// spec mode uses local coder
			const mockFetch = async () =>
				new Response(
					JSON.stringify({ message: { content: 'package main\n\nfunc Ping() string {\n\treturn "pong"\n}\n' } }),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			const specOk = await engine.newFile(dir, "ping.go", undefined, {
				spec: 'Create Ping() returning "pong".',
				_fetchFn: mockFetch,
				_model: "coder14-ext",
			});
			assert.equal(specOk.check.ok, true);
			assert.equal(specOk.model, "coder14-ext");
			assert.equal(existsSync(join(dir, "ping.go")), true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("patchSymbol refuses a Go signature change unless allow_signature_change is set, and leaves the file untouched", async () => {
		const before = readFileSync(join(dir, "server.go"), "utf8");
		await assert.rejects(
			() =>
				engine.patchSymbol(dir, {
					file: "server.go",
					symbol_name: "helperUnused",
					stateful: true,
					source: "func helperUnused(n int) string {\n\treturn \"x\"\n}",
				}),
			/Signature change blocked/,
		);
		assert.equal(readFileSync(join(dir, "server.go"), "utf8"), before);

		const res = await engine.patchSymbol(dir, {
			file: "server.go",
			symbol_name: "helperUnused",
			stateful: true,
			allow_signature_change: true,
			source: "func helperUnused(n int) string {\n\treturn \"x\"\n}",
		});
		assert.equal(res.action, "replaced");
	});

	it("patchSymbol allows a body edit that keeps the signature", async () => {
		const res = await engine.patchSymbol(dir, {
			file: "server.go",
			symbol_name: "helperUnused",
			stateful: true,
			source: 'func helperUnused() string {\n\treturn "updated"\n}',
		});
		assert.equal(res.action, "replaced");
	});

	it("patchSymbol enforces hybrid gate, shrink-guard, and auto-revert on compile error", async () => {
		try {
			// Hybrid gate blocks without stateful: true
			await assert.rejects(
				() =>
					engine.patchSymbol(dir, {
						file: "server.go",
						symbol_name: "helperUnused",
						source: 'func helperUnused() string {\n\treturn "updated"\n}',
						_coderOnOverride: true,
					}),
				/Hybrid mode|hybrid mode/i,
			);

			// Allows <=5-line surgical edit when stateful: true
			const res = await engine.patchSymbol(dir, {
				file: "server.go",
				symbol_name: "helperUnused",
				source: 'func helperUnused() string {\n\treturn "updated"\n}',
				stateful: true,
				_coderOnOverride: true,
			});
			assert.equal(res.action, "replaced");
			assert.match(readFileSync(join(dir, "server.go"), "utf8"), /return "updated"/);

			// Auto-imports missing stdlib package via goimports
			const autoImp = await engine.patchSymbol(dir, {
				file: "server.go",
				symbol_name: "helperUnused",
				source: 'func helperUnused() string {\n\treturn strings.ToUpper("ok")\n}',
				stateful: true,
				_coderOnOverride: true,
			});
			assert.equal(autoImp.check.ok, true);
			assert.match(readFileSync(join(dir, "server.go"), "utf8"), /"strings"/);

			// Auto-reverts on compile failure
			const before = readFileSync(join(dir, "server.go"), "utf8");
			await assert.rejects(
				() =>
					engine.patchSymbol(dir, {
						file: "server.go",
						symbol_name: "helperUnused",
						source: "func helperUnused() string {\n\treturn undefinedVar\n}",
						stateful: true,
						_coderOnOverride: true,
					}),
				/reverted/,
			);
			assert.equal(readFileSync(join(dir, "server.go"), "utf8"), before);

			// Shrink-guard blocks shrinking >=20-line symbol by >50%
			const longBody = Array.from({ length: 22 }, (_, i) => `\t_ = ${i}`).join("\n");
			await engine.patchSymbol(dir, {
				file: "server.go",
				symbol_name: "helperUnused",
				source: `func helperUnused() string {\n${longBody}\n\treturn "long"\n}`,
				_coderOnOverride: false,
			});
			await assert.rejects(
				() =>
					engine.patchSymbol(dir, {
						file: "server.go",
						symbol_name: "helperUnused",
						source: 'func helperUnused() string {\n\treturn "short"\n}',
						_coderOnOverride: false,
					}),
				/Shrink-guard/,
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("writeSymbol uses local coder, escalates on repeated failure, and unlocks patch fallback on total failure", async () => {
		try {
			const modelsCalled = [];
			const mockFetch = async (_url, init) => {
				const body = JSON.parse(init.body);
				modelsCalled.push(body.model);
				// Fail twice on coder14-ext, succeed on coder32-ext
				const content =
					body.model === "coder32-ext"
						? 'func helperUnused() string {\n\treturn "from-coder32"\n}'
						: "func helperUnused() string {\n\treturn brokenSymbol\n}";
				return new Response(JSON.stringify({ message: { content }, prompt_eval_count: 10, eval_count: 5 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			};

			const res = await engine.writeSymbol(dir, {
				file: "server.go",
				symbol_name: "helperUnused",
				spec: 'Return "from-coder32".',
				_fetchFn: mockFetch,
				_model: "coder14-ext",
				_escalationModel: "coder32-ext",
			});
			assert.equal(res.escalated, true);
			assert.equal(res.model, "coder32-ext");
			assert.deepEqual(modelsCalled, ["coder14-ext", "coder14-ext", "coder32-ext"]);
			assert.match(readFileSync(join(dir, "server.go"), "utf8"), /from-coder32/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("deleteSymbol removes unused symbol and reverts if deletion breaks compilation", async () => {
		try {
			await engine.deleteSymbol(dir, "server.go", "helperUnused");
			assert.equal(readFileSync(join(dir, "server.go"), "utf8").includes("helperUnused"), false);

			const before = readFileSync(join(dir, "server.go"), "utf8");
			await assert.rejects(() => engine.deleteSymbol(dir, "server.go", "HandleIndex"), /still referenced/);
			assert.equal(readFileSync(join(dir, "server.go"), "utf8"), before);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("moveSymbol atomically moves a const from a test file to a prod file without redeclared/undefined errors", async () => {
		try {
			writeFileSync(
				join(dir, "age_test.go"),
				[
					"package main",
					"",
					'import "testing"',
					"",
					"const sessionMaxAge = 24",
					"",
					"func TestAge(t *testing.T) {",
					"\tif sessionMaxAge != 24 {",
					'\t\tt.Fatal("bad age")',
					"\t}",
					"}",
					"",
				].join("\n"),
			);
			const res = await engine.moveSymbol(dir, "age_test.go", "server.go", "sessionMaxAge");
			assert.equal(res.check.ok, true);
			assert.equal(readFileSync(join(dir, "age_test.go"), "utf8").includes("const sessionMaxAge"), false);
			assert.match(readFileSync(join(dir, "server.go"), "utf8"), /const sessionMaxAge = 24/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("checkProject validates html/template syntax and catches template errors", async () => {
		try {
			const clean = await engine.checkProject(dir);
			assert.equal(clean.ok, true);

			writeFileSync(join(dir, "templates", "bad.html"), "<h1>{{if .Title}}unclosed</h1>\n");
			const bad = await engine.checkProject(dir);
			assert.equal(bad.ok, false);
			assert.ok(bad.errors.some((e) => e.includes("bad.html")));
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("newTest scaffolds failing httptest and testProject runs Go tests sandboxed", async () => {
		try {
			const scaffold = await engine.newTest(dir, "server.go", { httpHandler: true });
			assert.equal(scaffold.file, "server_test.go");
			assert.match(scaffold.content, /httptest\.NewRequest/);

			// Red: scaffolded test fails
			const red = await engine.testProject(dir);
			assert.equal(red.ok, false);
			assert.equal(red.failed, 1);

			// Green: replace with real passing handler test
			writeFileSync(
				join(dir, "server_test.go"),
				[
					"package main",
					"",
					"import (",
					'\t"net/http"',
					'\t"net/http/httptest"',
					'\t"strings"',
					'\t"testing"',
					")",
					"",
					"func TestHandleIndex(t *testing.T) {",
					'\ts := &Server{Title: "htmx"}',
					'\treq := httptest.NewRequest(http.MethodGet, "/", nil)',
					"\trec := httptest.NewRecorder()",
					"\ts.HandleIndex(rec, req)",
					"\tif rec.Code != http.StatusOK {",
					'\t\tt.Fatalf("got %d, want 200", rec.Code)',
					"\t}",
					'\tif !strings.Contains(rec.Body.String(), "hello htmx") {',
					'\t\tt.Fatalf("unexpected body: %q", rec.Body.String())',
					"\t}",
					"}",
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

	it("testProject splits a space-separated target list into separate package args", async () => {
		const pkgs = ["alpha", "beta"];
		try {
			writeFileSync(join(dir, "go.mod"), "module example.com/multi\n\ngo 1.22\n");
			for (const p of pkgs) {
				mkdirSync(join(dir, p), { recursive: true });
				writeFileSync(join(dir, p, "x.go"), `package ${p}\n`);
				writeFileSync(join(dir, p, "x_test.go"), `package ${p}\n\nimport "testing"\n\nfunc TestX(t *testing.T) {}\n`);
			}
			const res = await engine.testProject(dir, { target: "./alpha ./beta" });
			assert.equal(res.ok, true, res.output);
			assert.equal(res.passed, 2);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("secScanProject runs gosec, govulncheck, and gitleaks", async () => {
		try {
			const res = await engine.secScanProject(dir);
			assert.ok(res.toolsRun.includes("gosec"));
			assert.ok(res.toolsRun.includes("govulncheck"));
			assert.ok(res.toolsRun.includes("gitleaks"));
			assert.equal(res.ok, true, `unexpected findings: ${JSON.stringify(res.findings)}`);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("goSignatureOf", () => {
	it("returns the declaration up to the body brace, whitespace-normalised", () => {
		assert.equal(engine.goSignatureOf("func (s *Server)  HandleIndex(w http.ResponseWriter,\n\tr *http.Request) error {\n\treturn nil\n}"), "func (s *Server) HandleIndex(w http.ResponseWriter, r *http.Request) error");
	});

	it("ignores leading declarations before the func keyword", () => {
		assert.equal(
			engine.goSignatureOf("const (\n\tActive Status = iota\n)\n\nfunc IsActive(a Account) bool {\n\treturn false\n}"),
			"func IsActive(a Account) bool",
		);
	});

	it("returns null when there is no body (interface method declaration)", () => {
		assert.equal(engine.goSignatureOf("Save(id int) error"), null);
	});
});

describe("go template check skips module cache", () => {
	it("ignores upstream testdata under pkg/mod but still fails real template errors", async () => {
		const { execFileSync } = await import("node:child_process");
		const bin = join(import.meta.dirname, "..", "code", "bin", "go-ast");
		const root = mkdtempSync(join(tmpdir(), "code-go-tplcache-"));
		try {
			mkdirSync(join(root, "pkg", "mod", "x@v1", "testdata"), { recursive: true });
			writeFileSync(join(root, "pkg", "mod", "x@v1", "testdata", "go1.html"), '{{ code "x" }}');
			writeFileSync(join(root, "ok.html"), "<p>{{.A}}</p>");
			execFileSync(bin, ["-check-templates", root]);

			writeFileSync(join(root, "bad.html"), "{{ bad");
			assert.throws(() => execFileSync(bin, ["-check-templates", root], { stdio: "pipe" }));
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe("project root is required for writes", () => {
	it("newFile refuses a directory with no project marker instead of scanning cwd", async () => {
		const bare = mkdtempSync(join(tmpdir(), "code-bare-"));
		try {
			await assert.rejects(
				() => engine.newFile(bare, "x.go", "package main\n"),
				/no project root|project marker/i,
			);
			assert.equal(existsSync(join(bare, "x.go")), false);
		} finally {
			rmSync(bare, { recursive: true, force: true });
		}
	});

	it("siblingContext exposes package types and signatures from other files only", async () => {
		const dir = mkdtempSync(join(tmpdir(), "code-go-sib-"));
		try {
			writeFileSync(join(dir, "go.mod"), "module example.com/sib\n\ngo 1.22\n");
			writeFileSync(join(dir, "db.go"), "package main\n\ntype DB struct {\n\tDSN string\n}\n\nfunc (d *DB) Ping() error { return nil }\n");
			writeFileSync(join(dir, "target.go"), "package main\n\nfunc useDB() {}\n");
			writeFileSync(join(dir, "target_test.go"), "package main\n\nfunc TestHidden() {}\n");
			const ctx = await engine.getAdapters().find((a) => a.id === "go").siblingContext(dir, "target.go");
			assert.match(ctx, /type DB struct/);
			assert.match(ctx, /DSN string/);
			assert.match(ctx, /func \(d \*DB\) Ping\(\) error/);
			assert.doesNotMatch(ctx, /useDB|TestHidden/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("writeSymbol fails fast on an unparsable target without calling the coder", async () => {
		const dir = mkdtempSync(join(tmpdir(), "code-go-pre-"));
		try {
			writeFileSync(join(dir, "go.mod"), "module example.com/pre\n\ngo 1.22\n");
			writeFileSync(join(dir, "broken.go"), "package main\nfunc Broken( {\n");
			let called = false;
			const fetchFn = async () => {
				called = true;
				return new Response(JSON.stringify({ message: { content: "func X() {}" } }), { status: 200 });
			};
			await assert.rejects(
				() => engine.writeSymbol(dir, { file: "broken.go", symbol_name: "Broken", spec: "fix it", _fetchFn: fetchFn, _model: "coder14-ext" }),
				/Pre-flight failed/,
			);
			assert.equal(called, false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("writeSymbol passes sibling declarations to the coder prompt", async () => {
		const dir = mkdtempSync(join(tmpdir(), "code-go-prompt-"));
		try {
			writeFileSync(join(dir, "go.mod"), "module example.com/prompt\n\ngo 1.22\n");
			writeFileSync(join(dir, "db.go"), "package main\n\ntype DB struct {\n\tDSN string\n}\n");
			writeFileSync(join(dir, "server.go"), "package main\n\nfunc main() {}\n\nfunc helper() string {\n\treturn \"x\"\n}\n");
			let prompt = "";
			const fetchFn = async (_url, init) => {
				prompt = JSON.parse(init.body).messages.at(-1).content;
				return new Response(JSON.stringify({ message: { content: 'func helper() string {\n\treturn "y"\n}' } }), { status: 200 });
			};
			await engine.writeSymbol(dir, { file: "server.go", symbol_name: "helper", spec: "return y", _fetchFn: fetchFn, _model: "coder14-ext" });
			assert.match(prompt, /Other files in the same package/);
			assert.match(prompt, /DSN string/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("deleteSymbol Go method lookup", () => {
	it("accepts Type.Method for a pointer-receiver method", async () => {
		const dir = mkdtempSync(join(tmpdir(), "code-go-del-"));
		try {
			writeFileSync(join(dir, "go.mod"), "module example.com/del\n\ngo 1.22\n");
			writeFileSync(join(dir, "main.go"), "package main\n\nfunc main() {}\n\ntype Store struct{}\n\nfunc (s *Store) Create() {}\n\nfunc (s *Store) Keep() {}\n");
			const res = await engine.deleteSymbol(dir, "main.go", "Store.Create");
			assert.equal(res.removed.qualifiedName, "(*Store).Create");
			assert.doesNotMatch(readFileSync(join(dir, "main.go"), "utf8"), /Create\(\)/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("deleteSymbol reference pre-check", () => {
	it("refuses to delete a symbol that is still referenced, without writing", async () => {
		const dir = mkdtempSync(join(tmpdir(), "code-go-ref-"));
		try {
			writeFileSync(join(dir, "go.mod"), "module example.com/ref\n\ngo 1.22\n");
			writeFileSync(join(dir, "main.go"), "package main\n\nfunc main() { Used() }\n\nfunc Used() {}\n\nfunc Dead() {}\n");
			const before = readFileSync(join(dir, "main.go"), "utf8");
			await assert.rejects(() => engine.deleteSymbol(dir, "main.go", "Used"), /still referenced[\s\S]*main\.go:3/);
			assert.equal(readFileSync(join(dir, "main.go"), "utf8"), before);

			const res = await engine.deleteSymbol(dir, "main.go", "Dead");
			assert.equal(res.removed.name, "Dead");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
