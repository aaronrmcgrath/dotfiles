import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { runFastLint } from "./lint.ts";
import type { CheckResult, FileOutline, LanguageAdapter, SecFinding, SecScanResult, TestResult } from "./types.ts";

const execFileAsync = promisify(execFile);

const GO_AST_SRC = join(import.meta.dirname, "go-ast.go");
const GO_AST_BIN = join(import.meta.dirname, "bin", "go-ast");
const DEFAULT_CHECK_TIMEOUT_MS = 60_000;
const DEFAULT_TEST_TIMEOUT_MS = 60_000;
const DEFAULT_SEC_TIMEOUT_MS = 120_000;
const SIBLING_CONTEXT_MAX_CHARS = 6000;

function resolveBin(name: string): string | undefined {
	const pathDirs = (process.env.PATH || "").split(":").filter(Boolean);
	const extra = [join(homedir(), "go", "bin"), "/usr/local/bin", "/usr/bin"];
	for (const dir of [...pathDirs, ...extra]) {
		const candidate = join(dir, name);
		if (existsSync(candidate)) return candidate;
	}
	return undefined;
}

async function ensureGoAstBin(): Promise<string> {
	let needsBuild = !existsSync(GO_AST_BIN);
	if (!needsBuild && existsSync(GO_AST_SRC)) {
		needsBuild = statSync(GO_AST_SRC).mtimeMs > statSync(GO_AST_BIN).mtimeMs;
	}
	if (needsBuild) {
		mkdirSync(dirname(GO_AST_BIN), { recursive: true });
		await execFileAsync("go", ["build", "-o", GO_AST_BIN, GO_AST_SRC], { timeout: 30_000 });
	}
	return GO_AST_BIN;
}

function runCmd(
	bin: string,
	args: string[],
	opts: { cwd: string; timeoutMs: number; env?: NodeJS.ProcessEnv },
): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }> {
	return new Promise((resolvePromise) => {
		const child = spawn(bin, args, {
			cwd: opts.cwd,
			env: opts.env ?? process.env,
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		let timedOut = false;
		child.stdout.on("data", (d) => (stdout += d.toString()));
		child.stderr.on("data", (d) => (stderr += d.toString()));

		const timer = setTimeout(() => {
			timedOut = true;
			child.kill("SIGKILL");
		}, opts.timeoutMs);

		child.on("close", (code) => {
			clearTimeout(timer);
			resolvePromise({ code, stdout, stderr, timedOut });
		});
		child.on("error", (err) => {
			clearTimeout(timer);
			resolvePromise({ code: 1, stdout, stderr: `${stderr}\n${err.message}`.trim(), timedOut });
		});
	});
}

// Go module cache (GOMODCACHE, e.g. ~/go/pkg/mod) holds upstream code, not project files.
function isModuleCacheDir(dir: string): boolean {
	return basename(dir) === "mod" && basename(dirname(dir)) === "pkg";
}

function walkFiles(root: string, exts: Set<string>): string[] {
	const out: string[] = [];
	const stack = [root];
	while (stack.length) {
		const dir = stack.pop()!;
		let entries;
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const ent of entries) {
			if (ent.name === ".git" || ent.name === "vendor" || ent.name === "node_modules" || ent.name.startsWith(".")) {
				continue;
			}
			const full = join(dir, ent.name);
			if (ent.isDirectory() && isModuleCacheDir(full)) continue;
			if (ent.isDirectory()) stack.push(full);
			else if (exts.has(extname(ent.name).toLowerCase())) out.push(full);
		}
	}
	return out;
}

function inferPackageName(projectRoot: string, targetPath: string): string {
	const dir = extname(targetPath) === ".go" ? dirname(targetPath) : targetPath;
	if (existsSync(dir)) {
		for (const ent of readdirSync(dir)) {
			if (!ent.endsWith(".go") || ent.endsWith("_test.go")) continue;
			const txt = readFileSync(join(dir, ent), "utf8");
			const m = /^\s*package\s+([A-Za-z_]\w*)/m.exec(txt);
			if (m) return m[1];
		}
	}
	const base = basename(resolve(projectRoot, dir)).replace(/[^a-z0-9_]/gi, "").toLowerCase();
	return base && base !== "." ? base : "main";
}

export const goAdapter: LanguageAdapter = {
	id: "go",
	extensions: [".go"],
	templateExtensions: [".html", ".tmpl", ".gohtml"],
	projectMarkers: ["go.mod"],
	coderRules: [
		"Write idiomatic, clean Go (gofmt tab-indented).",
		"Return ONLY the requested Go function/method/type declaration—no package line, no imports, no markdown fences, no prose.",
		"Never leave empty stubs or panic(\"TODO\"). Handle errors explicitly.",
		"Security: never use template.HTML/JS/CSS/URL/HTMLAttr on user input; rely on html/template auto-escaping.",
		"Security: never concatenate user input into SQL queries (use parameterized queries). Never hardcode secrets.",
		"HTTP: prefer explicit timeouts on http.Server rather than bare http.ListenAndServe.",
	].join("\n"),

	async listSymbols(filePath: string, source: string): Promise<FileOutline> {
		const bin = await ensureGoAstBin();
		let targetPath = filePath;
		let tmpDir: string | undefined;
		try {
			if (!existsSync(filePath) || readFileSync(filePath, "utf8") !== source) {
				tmpDir = mkdtempSync(join(tmpdir(), "go-ast-"));
				targetPath = join(tmpDir, basename(filePath) || "file.go");
				writeFileSync(targetPath, source, "utf8");
			}
			const { stdout } = await execFileAsync(bin, [targetPath], { timeout: 10_000 });
			return JSON.parse(stdout) as FileOutline;
		} finally {
			if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
		}
	},

	fastLint(filePath: string, source: string) {
		return runFastLint(filePath, source);
	},

	async siblingContext(projectRoot: string, file: string): Promise<string> {
		const bin = await ensureGoAstBin();
		const abs = resolve(projectRoot, file);
		const { stdout } = await execFileAsync(bin, ["-siblings", abs], { timeout: 10_000 });
		if (stdout.length <= SIBLING_CONTEXT_MAX_CHARS) return stdout;
		return `${stdout.slice(0, SIBLING_CONTEXT_MAX_CHARS)}\n[sibling context truncated]`;
	},

	async check(projectRoot: string, files?: string[]): Promise<CheckResult> {
		const errors: string[] = [];
		const warnings: string[] = [];
		const root = resolve(projectRoot);

		// 0. Auto-fix missing/unused Go imports on targeted files (reverted by caller if check fails)
		const goimportsBin = resolveBin("goimports");
		if (goimportsBin && files?.length) {
			const goFiles = files.map((f) => resolve(root, f)).filter((f) => f.endsWith(".go") && existsSync(f));
			if (goFiles.length) {
				await runCmd(goimportsBin, ["-w", ...goFiles], { cwd: root, timeoutMs: 10_000 });
			}
		}

		// 1. Fast (<50ms) deterministic security & hygiene lint
		const lintTargets = files?.length
			? files.map((f) => resolve(root, f)).filter((f) => existsSync(f))
			: walkFiles(root, new Set([".go", ".html", ".tmpl", ".gohtml"]));

		for (const f of lintTargets) {
			const rel = relative(root, f);
			const res = runFastLint(rel, readFileSync(f, "utf8"));
			errors.push(...res.errors);
			warnings.push(...res.warnings);
		}

		// 2. html/template syntax validation
		try {
			const bin = await ensureGoAstBin();
			const tmplRes = await runCmd(bin, ["-check-templates", root], { cwd: root, timeoutMs: 15_000 });
			if (tmplRes.code !== 0) {
				const lines = tmplRes.stderr.trim().split(/\r?\n/).filter(Boolean);
				errors.push(...lines);
			}
		} catch (err: any) {
			errors.push(`template check error: ${err?.message ?? String(err)}`);
		}

		// 3. go vet ./... and go build ./...
		const vetRes = await runCmd("go", ["vet", "./..."], { cwd: root, timeoutMs: DEFAULT_CHECK_TIMEOUT_MS });
		if (vetRes.timedOut) {
			errors.push("go vet timed out");
		} else if (vetRes.code !== 0) {
			const out = `${vetRes.stderr}\n${vetRes.stdout}`.trim();
			if (out) errors.push(...out.split(/\r?\n/).filter((l) => l && !l.startsWith("# ")));
			else errors.push(`go vet exited with code ${vetRes.code}`);
		}

		const buildRes = await runCmd("go", ["build", "./..."], { cwd: root, timeoutMs: DEFAULT_CHECK_TIMEOUT_MS });
		if (buildRes.timedOut) {
			errors.push("go build timed out");
		} else if (buildRes.code !== 0) {
			const out = `${buildRes.stderr}\n${buildRes.stdout}`.trim();
			if (out) {
				for (const line of out.split(/\r?\n/)) {
					if (line && !line.startsWith("# ") && !errors.includes(line)) errors.push(line);
				}
			} else {
				errors.push(`go build exited with code ${buildRes.code}`);
			}
		}

		return { ok: errors.length === 0, errors, warnings };
	},

	async test(projectRoot: string, opts = {}): Promise<TestResult> {
		const started = Date.now();
		const root = resolve(projectRoot);
		const timeoutMs = opts.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS;
		const goTimeoutSec = Math.max(5, Math.floor((timeoutMs - 2000) / 1000));
		const sandboxTmp = mkdtempSync(join(tmpdir(), "code-go-test-"));

		try {
			const args = ["test", "-v", "-race", "-count=1", `-timeout=${goTimeoutSec}s`];
			if (opts.filter) args.push("-run", opts.filter);
			args.push(...(opts.target?.trim().split(/\s+/).filter(Boolean) ?? ["./..."]));

			const res = await runCmd("go", args, {
				cwd: root,
				timeoutMs,
				env: { ...process.env, TMPDIR: sandboxTmp },
			});

			const output = `${res.stdout}\n${res.stderr}`.trim();
			let passed = 0;
			let failed = 0;
			let skipped = 0;
			for (const line of output.split(/\r?\n/)) {
				if (/^--- PASS:/.test(line.trim())) passed++;
				else if (/^--- FAIL:/.test(line.trim())) failed++;
				else if (/^--- SKIP:/.test(line.trim())) skipped++;
			}

			return {
				ok: !res.timedOut && res.code === 0,
				passed,
				failed,
				skipped,
				output,
				ms: Date.now() - started,
				timedOut: res.timedOut,
			};
		} finally {
			rmSync(sandboxTmp, { recursive: true, force: true });
		}
	},

	scaffoldTest(projectRoot: string, target: string, opts = {}): { path: string; content: string } {
		const root = resolve(projectRoot);
		const clean = target.replace(/^@/, "");
		const testRel = clean.endsWith("_test.go")
			? clean
			: clean.endsWith(".go")
				? clean.replace(/\.go$/, "_test.go")
				: `${clean.replace(/\/$/, "")}/handler_test.go`;
		const pkg = inferPackageName(root, resolve(root, testRel));

		if (opts.httpHandler) {
			return {
				path: testRel,
				content: [
					`package ${pkg}`,
					"",
					"import (",
					'\t"net/http"',
					'\t"net/http/httptest"',
					'\t"testing"',
					")",
					"",
					"func TestHandler_Placeholder(t *testing.T) {",
					'\treq := httptest.NewRequest(http.MethodGet, "/", nil)',
					"\trec := httptest.NewRecorder()",
					"",
					"\t// Replace with your http.Handler call under test: handler(rec, req)",
					"\t_ = req",
					'\tt.Fatal("replace stub with handler call and assertions")',
					"",
					"\tif rec.Code != http.StatusOK {",
					'\t\tt.Fatalf("got status %d, want %d", rec.Code, http.StatusOK)',
					"\t}",
					"}",
					"",
				].join("\n"),
			};
		}

		return {
			path: testRel,
			content: [
				`package ${pkg}`,
				"",
				'import "testing"',
				"",
				"func TestUnit_Placeholder(t *testing.T) {",
				"\tcases := []struct {",
				"\t\tname string",
				"\t}{",
				'\t\t{name: "basic case"},',
				"\t}",
				"\tfor _, tc := range cases {",
				"\t\tt.Run(tc.name, func(t *testing.T) {",
				'\t\t\tt.Fatal("replace stub with unit test assertion")',
				"\t\t})",
				"\t}",
				"}",
				"",
			].join("\n"),
		};
	},

	async secScan(projectRoot: string, opts = {}): Promise<SecScanResult> {
		const started = Date.now();
		const root = resolve(projectRoot);
		const timeoutMs = opts.timeoutMs ?? DEFAULT_SEC_TIMEOUT_MS;
		const findings: SecFinding[] = [];
		const toolsRun: string[] = [];
		const skippedTools: string[] = [];

		// 1. gosec
		const gosecBin = resolveBin("gosec");
		if (gosecBin) {
			toolsRun.push("gosec");
			const res = await runCmd(gosecBin, ["-fmt=json", "-quiet", "./..."], { cwd: root, timeoutMs });
			try {
				const parsed = JSON.parse(res.stdout || "{}");
				for (const issue of parsed.Issues ?? []) {
					const sev = String(issue.severity || "MEDIUM").toLowerCase();
					findings.push({
						tool: "gosec",
						severity: sev === "high" ? "high" : sev === "low" ? "low" : "medium",
						file: issue.file ? relative(root, issue.file) : undefined,
						line: issue.line ? Number(issue.line) : undefined,
						message: `[${issue.rule_id}] ${issue.details}`,
					});
				}
			} catch {
				if (res.code !== 0 && res.stderr.trim()) {
					findings.push({ tool: "gosec", severity: "info", message: res.stderr.trim().slice(0, 300) });
				}
			}
		} else {
			skippedTools.push("gosec");
		}

		// 2. govulncheck
		const vulnBin = resolveBin("govulncheck");
		if (vulnBin) {
			toolsRun.push("govulncheck");
			const res = await runCmd(vulnBin, ["-json", "./..."], { cwd: root, timeoutMs });
			const seen = new Set<string>();
			for (const chunk of res.stdout.split(/\n(?=\{)/)) {
				try {
					const obj = JSON.parse(chunk);
					if (obj.finding?.osv && !seen.has(obj.finding.osv)) {
						seen.add(obj.finding.osv);
						findings.push({
							tool: "govulncheck",
							severity: "high",
							message: `Vulnerability ${obj.finding.osv} reachable in module`,
						});
					}
				} catch {
					// ignore non-JSON chunks
				}
			}
		} else {
			skippedTools.push("govulncheck");
		}

		// 3. gitleaks (no-git scan of working tree)
		const gitleaksBin = resolveBin("gitleaks");
		if (gitleaksBin) {
			toolsRun.push("gitleaks");
			const res = await runCmd(
				gitleaksBin,
				["detect", "--no-git", "--no-banner", "--redact", "--report-format", "json", "--report-path", "-", "--source", "."],
				{ cwd: root, timeoutMs },
			);
			try {
				const leaks = JSON.parse(res.stdout || "[]");
				if (Array.isArray(leaks)) {
					for (const leak of leaks) {
						findings.push({
							tool: "gitleaks",
							severity: "high",
							file: leak.File,
							line: leak.StartLine,
							message: `[${leak.RuleID}] ${leak.Description || "Possible secret detected"}`,
						});
					}
				}
			} catch {
				if (res.code && res.code !== 0 && res.stderr.trim()) {
					findings.push({ tool: "gitleaks", severity: "info", message: res.stderr.trim().slice(0, 300) });
				}
			}
		} else {
			skippedTools.push("gitleaks");
		}

		const hasBlocking = findings.some((f) => f.severity === "high" || f.severity === "medium");
		return {
			ok: !hasBlocking,
			findings,
			toolsRun,
			skippedTools,
			ms: Date.now() - started,
		};
	},
};
