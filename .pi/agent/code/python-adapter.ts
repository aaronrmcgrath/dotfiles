import { execFile, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { runFastLint } from "./lint.ts";
import type { CheckResult, FileOutline, LanguageAdapter, SecFinding, SecScanResult, TestResult } from "./types.ts";

const execFileAsync = promisify(execFile);

const PY_AST_SCRIPT = join(import.meta.dirname, "py-ast.py");
const TEMPLATE_EXTS = new Set([".html", ".jinja", ".jinja2"]);
const DEFAULT_CHECK_TIMEOUT_MS = 60_000;
const DEFAULT_TEST_TIMEOUT_MS = 60_000;
const DEFAULT_SEC_TIMEOUT_MS = 120_000;

function resolveBin(name: string): string | undefined {
	const pathDirs = (process.env.PATH || "").split(":").filter(Boolean);
	for (const dir of [...pathDirs, "/usr/local/bin", "/usr/bin"]) {
		const candidate = join(dir, name);
		if (existsSync(candidate)) return candidate;
	}
	return undefined;
}

function projectPython(root: string): string {
	for (const rel of [".venv/bin/python", "venv/bin/python"]) {
		const p = join(root, rel);
		if (existsSync(p)) return p;
	}
	return "python3";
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

function walkFiles(root: string, exts: Set<string>): string[] {
	const out: string[] = [];
	const stack = [root];
	const skip = new Set([".git", ".venv", "venv", "__pycache__", "node_modules", ".pytest_cache", ".ruff_cache"]);
	while (stack.length) {
		const dir = stack.pop()!;
		let entries;
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const ent of entries) {
			if (skip.has(ent.name) || ent.name.startsWith(".")) continue;
			const full = join(dir, ent.name);
			if (ent.isDirectory()) stack.push(full);
			else if (exts.has(extname(ent.name).toLowerCase())) out.push(full);
		}
	}
	return out;
}

export const pythonAdapter: LanguageAdapter = {
	id: "python",
	extensions: [".py"],
	templateExtensions: [".html", ".jinja", ".jinja2"],
	projectMarkers: ["pyproject.toml"],
	coderRules: [
		"Write clean, typed Python 3 (4-space indentation, explicit type annotations).",
		"Return ONLY the requested function, async function, class, or method—no module imports, no markdown fences, no prose.",
		"When replacing a method inside a class, preserve its leading indentation (4 spaces).",
		"Never leave empty pass/... stubs. Handle errors explicitly.",
		"Security: never use Jinja '| safe' or Markup() on user input; rely on auto-escaping.",
		"Security: never use subprocess(..., shell=True), eval(), exec(), or SQL string concatenation. Never hardcode secrets.",
	].join("\n"),

	async listSymbols(filePath: string, source: string): Promise<FileOutline> {
		let targetPath = filePath;
		let tmpDir: string | undefined;
		try {
			if (!existsSync(filePath) || readFileSync(filePath, "utf8") !== source) {
				tmpDir = mkdtempSync(join(tmpdir(), "py-ast-"));
				targetPath = join(tmpDir, basename(filePath) || "file.py");
				writeFileSync(targetPath, source, "utf8");
			}
			const { stdout } = await execFileAsync("python3", [PY_AST_SCRIPT, targetPath], { timeout: 10_000 });
			return JSON.parse(stdout) as FileOutline;
		} finally {
			if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
		}
	},

	fastLint(filePath: string, source: string) {
		return runFastLint(filePath, source);
	},

	async check(projectRoot: string, files?: string[]): Promise<CheckResult> {
		const errors: string[] = [];
		const warnings: string[] = [];
		const root = resolve(projectRoot);

		// 1. Fast (<50ms) deterministic security & hygiene lint
		const lintTargets = files?.length
			? files.map((f) => resolve(root, f)).filter((f) => existsSync(f))
			: walkFiles(root, new Set([".py", ".html", ".jinja", ".jinja2"]));

		for (const f of lintTargets) {
			const rel = relative(root, f);
			const res = runFastLint(rel, readFileSync(f, "utf8"));
			errors.push(...res.errors);
			warnings.push(...res.warnings);
		}

		// 2. Template syntax check (Jinja2 when installed, delimiter balance fallback)
		const pyBin = projectPython(root);
		const tmplTargets = files?.length ? files.filter((f) => TEMPLATE_EXTS.has(extname(f).toLowerCase())) : undefined;
		const tmplRes = tmplTargets?.length === 0
			? { code: 0, stdout: "", stderr: "", timedOut: false }
			: await runCmd(pyBin, [PY_AST_SCRIPT, "--check-templates", root, ...(tmplTargets ?? [])], {
					cwd: root,
					timeoutMs: 15_000,
				});
		if (tmplRes.code !== 0) {
			const lines = tmplRes.stderr.trim().split(/\r?\n/).filter(Boolean);
			errors.push(...lines);
		}

		// 3. ruff check (syntax + fast lint)
		const ruffBin = resolveBin("ruff");
		if (ruffBin) {
			const ruffTargets = files?.length
				? files.filter((f) => f.endsWith(".py"))
				: ["."];
			if (ruffTargets.length) {
				const ruffRes = await runCmd(ruffBin, ["check", "--no-fix", "--output-format", "concise", ...ruffTargets], {
					cwd: root,
					timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
				});
				if (ruffRes.timedOut) {
					errors.push("ruff check timed out");
				} else if (ruffRes.code !== 0) {
					const out = `${ruffRes.stdout}\n${ruffRes.stderr}`.trim();
					for (const line of out.split(/\r?\n/)) {
						if (line && !line.startsWith("Found ") && !line.startsWith("[*]")) errors.push(line);
					}
				}
			}
		} else {
			warnings.push("ruff not found on PATH; skipped ruff check");
		}

		// 4. pyright typecheck
		const pyrightBin = resolveBin("pyright");
		if (pyrightBin) {
			const pyrightArgs = ["--outputjson"];
			if (pyBin !== "python3") pyrightArgs.push("--pythonpath", pyBin);
			const prTargets = files?.length ? files.filter((f) => f.endsWith(".py")) : ["."];
			if (prTargets.length) {
				pyrightArgs.push(...prTargets);
				const prRes = await runCmd(pyrightBin, pyrightArgs, {
					cwd: root,
					timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
				});
				if (prRes.timedOut) {
					errors.push("pyright timed out");
				} else if (prRes.code !== 0) {
					try {
						const parsed = JSON.parse(prRes.stdout || "{}");
						for (const diag of parsed.generalDiagnostics ?? []) {
							const loc = diag.file ? `${relative(root, diag.file)}:${(diag.range?.start?.line ?? 0) + 1}` : "";
							const msg = `${loc}: ${diag.message}${diag.rule ? ` (${diag.rule})` : ""}`;
							if (diag.severity === "error") errors.push(msg);
							else warnings.push(msg);
						}
					} catch {
						const out = `${prRes.stderr}\n${prRes.stdout}`.trim();
						if (out) errors.push(out.slice(0, 500));
					}
				}
			}
		} else {
			warnings.push("pyright not found on PATH; skipped typecheck");
		}

		return { ok: errors.length === 0, errors, warnings };
	},

	async test(projectRoot: string, opts = {}): Promise<TestResult> {
		const started = Date.now();
		const root = resolve(projectRoot);
		const timeoutMs = opts.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS;
		const sandboxTmp = mkdtempSync(join(tmpdir(), "code-py-test-"));

		try {
			const pytestArgs = ["-q", "--tb=short"];
			if (opts.filter) pytestArgs.push("-k", opts.filter);
			if (opts.target) pytestArgs.push(opts.target);

			let bin: string;
			let args: string[];
			const venvPytest = join(root, ".venv", "bin", "pytest");
			const uvBin = resolveBin("uv");
			if (existsSync(venvPytest)) {
				bin = venvPytest;
				args = pytestArgs;
			} else if (uvBin) {
				bin = uvBin;
				args = ["run", "pytest", ...pytestArgs];
			} else {
				bin = "pytest";
				args = pytestArgs;
			}

			const pyPath = [root, join(root, "src"), process.env.PYTHONPATH].filter(Boolean).join(":");
			const res = await runCmd(bin, args, {
				cwd: root,
				timeoutMs,
				env: { ...process.env, TMPDIR: sandboxTmp, PYTHONDONTWRITEBYTECODE: "1", PYTHONPATH: pyPath },
			});

			const output = `${res.stdout}\n${res.stderr}`.trim();
			const passMatch = /(\d+)\s+passed/.exec(output);
			const failMatch = /(\d+)\s+failed/.exec(output);
			const skipMatch = /(\d+)\s+skipped/.exec(output);
			const passed = passMatch ? Number(passMatch[1]) : 0;
			const failed = failMatch ? Number(failMatch[1]) : 0;
			const skipped = skipMatch ? Number(skipMatch[1]) : 0;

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

	scaffoldTest(_projectRoot: string, target: string, opts = {}): { path: string; content: string } {
		const clean = target.replace(/^@/, "");
		const base = basename(clean, ".py");
		const testRel =
			basename(clean).startsWith("test_") && clean.endsWith(".py")
				? clean
				: join("tests", `test_${base.replace(/[^a-z0-9_]/gi, "_")}.py`);

		if (opts.httpHandler) {
			return {
				path: testRel,
				content: [
					"from fastapi.testclient import TestClient",
					"",
					"# Import your FastAPI app, e.g.: from app import app",
					"",
					"",
					"def test_route_placeholder() -> None:",
					"    # client = TestClient(app)",
					"    # res = client.get('/')",
					"    # assert res.status_code == 200",
					"    _ = TestClient",
					'    raise AssertionError("replace stub with FastAPI TestClient assertions")',
					"",
				].join("\n"),
			};
		}

		return {
			path: testRel,
			content: [
				"def test_unit_placeholder() -> None:",
				'    raise AssertionError("replace stub with unit test assertion")',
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

		// 1. ruff security rules (Bandit S-rules)
		const ruffBin = resolveBin("ruff");
		if (ruffBin) {
			toolsRun.push("ruff-security");
			const res = await runCmd(ruffBin, ["check", "--select", "S", "--output-format", "json", "."], {
				cwd: root,
				timeoutMs,
			});
			try {
				const items = JSON.parse(res.stdout || "[]");
				if (Array.isArray(items)) {
					for (const item of items) {
						const file = item.filename ? relative(root, item.filename) : undefined;
						// Ignore S101 (assert) in test files
						if (item.code === "S101" && file && /(^|\/)test_/.test(file)) continue;
						findings.push({
							tool: "ruff-security",
							severity: "medium",
							file,
							line: item.location?.row,
							message: `[${item.code}] ${item.message}`,
						});
					}
				}
			} catch {
				if (res.code !== 0 && res.stderr.trim()) {
					findings.push({ tool: "ruff-security", severity: "info", message: res.stderr.trim().slice(0, 300) });
				}
			}
		} else {
			skippedTools.push("ruff-security");
		}

		// 2. pip-audit (if installed)
		const pipAuditBin = resolveBin("pip-audit");
		if (pipAuditBin) {
			toolsRun.push("pip-audit");
			const res = await runCmd(pipAuditBin, ["--format", "json"], { cwd: root, timeoutMs });
			try {
				const parsed = JSON.parse(res.stdout || "{}");
				for (const dep of parsed.dependencies ?? []) {
					for (const vuln of dep.vulns ?? []) {
						findings.push({
							tool: "pip-audit",
							severity: "high",
							message: `${dep.name}==${dep.version}: ${vuln.id} (${vuln.description?.slice(0, 120) || "vulnerable"})`,
						});
					}
				}
			} catch {
				// non-fatal if no venv/lockfile
			}
		} else {
			skippedTools.push("pip-audit");
		}

		// 3. gitleaks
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
