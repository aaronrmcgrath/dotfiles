import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join, relative, resolve } from "node:path";
import { runFastLint } from "./lint.ts";
import type { CheckResult, FileOutline, LanguageAdapter, SecFinding, SecScanResult, SymbolInfo, TestResult } from "./types.ts";

const DEFAULT_CHECK_TIMEOUT_MS = 30_000;
const DEFAULT_TEST_TIMEOUT_MS = 60_000;
const DEFAULT_SEC_TIMEOUT_MS = 60_000;

const SH_FUNC_RE = /^(?:function\s+)?([A-Za-z_][A-Za-z0-9_-]*)\s*(?:\(\)\s*)?\{\s*(?:#.*)?$/;

function resolveBin(name: string): string | undefined {
	const pathDirs = (process.env.PATH || "").split(":").filter(Boolean);
	for (const dir of [...pathDirs, "/usr/local/bin", "/usr/bin"]) {
		const candidate = join(dir, name);
		if (existsSync(candidate)) return candidate;
	}
	return undefined;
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

function walkShFiles(root: string): string[] {
	const out: string[] = [];
	const stack = [root];
	const skip = new Set([".git", "node_modules", ".venv", "venv"]);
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
			else if (ent.name.endsWith(".sh") || ent.name.endsWith(".bash")) out.push(full);
		}
	}
	return out;
}

export const shAdapter: LanguageAdapter = {
	id: "bash",
	extensions: [".sh", ".bash"],
	projectMarkers: [".git"],
	coderRules: [
		"Write safe, POSIX/Bash 5 shell functions with quoted variables (\"$var\") and explicit error handling.",
		"Return ONLY the requested bash function—no shebang, no markdown fences, no prose.",
		"Security: never use eval on untrusted input, never hardcode secrets, never use unquoted rm -rf.",
	].join("\n"),

	async listSymbols(_filePath: string, source: string): Promise<FileOutline> {
		const lines = source.split(/\r?\n/);
		const headerLines: string[] = [];
		const symbols: SymbolInfo[] = [];

		for (let i = 0; i < Math.min(lines.length, 10); i++) {
			const l = lines[i].trim();
			if (l.startsWith("#!") || l.startsWith("set -")) headerLines.push(l);
		}

		for (let i = 0; i < lines.length; i++) {
			const m = SH_FUNC_RE.exec(lines[i]);
			if (!m) continue;
			const name = m[1];
			let start = i;
			while (start > 0 && lines[start - 1].trim().startsWith("#") && !lines[start - 1].startsWith("#!")) {
				start--;
			}
			let depth = 0;
			let end = i;
			for (let j = i; j < lines.length; j++) {
				for (const ch of lines[j]) {
					if (ch === "{") depth++;
					else if (ch === "}") depth--;
				}
				end = j;
				if (depth <= 0) break;
			}
			symbols.push({
				name,
				qualifiedName: name,
				kind: "func",
				signature: `${name}()`,
				startLine: start + 1,
				endLine: end + 1,
			});
			i = end;
		}

		return { header: headerLines.join("\n"), symbols };
	},

	fastLint(filePath: string, source: string) {
		return runFastLint(filePath, source);
	},

	async check(projectRoot: string, files?: string[]): Promise<CheckResult> {
		const errors: string[] = [];
		const warnings: string[] = [];
		const root = resolve(projectRoot);

		const targets = files?.length
			? files.map((f) => resolve(root, f)).filter((f) => existsSync(f))
			: walkShFiles(root);

		for (const f of targets) {
			const rel = relative(root, f);
			const res = runFastLint(rel, readFileSync(f, "utf8"));
			errors.push(...res.errors);
			warnings.push(...res.warnings);

			const syn = await runCmd("bash", ["-n", f], { cwd: root, timeoutMs: 10_000 });
			if (syn.code !== 0) {
				const msg = syn.stderr.trim() || `bash -n failed on ${rel}`;
				errors.push(...msg.split(/\r?\n/).filter(Boolean));
			}
		}

		const scBin = resolveBin("shellcheck");
		if (scBin && targets.length) {
			const scRes = await runCmd(scBin, ["-f", "gcc", ...targets], { cwd: root, timeoutMs: DEFAULT_CHECK_TIMEOUT_MS });
			if (scRes.code !== 0) {
				for (const line of scRes.stdout.trim().split(/\r?\n/).filter(Boolean)) {
					if (line.includes(": error:")) errors.push(line);
					else warnings.push(line);
				}
			}
		} else if (!scBin && targets.length) {
			warnings.push("shellcheck not installed (optional: sudo pacman -S shellcheck)");
		}

		return { ok: errors.length === 0, errors, warnings };
	},

	async test(projectRoot: string, opts = {}): Promise<TestResult> {
		const started = Date.now();
		const root = resolve(projectRoot);
		const timeoutMs = opts.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS;
		const sandboxTmp = mkdtempSync(join(tmpdir(), "code-sh-test-"));

		try {
			const target = opts.target ? resolve(root, opts.target) : undefined;
			if (target && existsSync(target)) {
				const res = await runCmd("bash", [target], {
					cwd: root,
					timeoutMs,
					env: { ...process.env, TMPDIR: sandboxTmp },
				});
				const output = `${res.stdout}\n${res.stderr}`.trim();
				return {
					ok: !res.timedOut && res.code === 0,
					passed: res.code === 0 ? 1 : 0,
					failed: res.code === 0 ? 0 : 1,
					skipped: 0,
					output,
					ms: Date.now() - started,
					timedOut: res.timedOut,
				};
			}

			// Default: run all test_*.sh scripts if present, else syntax-check all .sh files
			const allSh = walkShFiles(root);
			const testScripts = allSh.filter((f) => basename(f).startsWith("test_"));
			let passed = 0;
			let failed = 0;
			const outs: string[] = [];

			const list = testScripts.length ? testScripts : allSh;
			for (const f of list) {
				const args = testScripts.length ? [f] : ["-n", f];
				const res = await runCmd("bash", args, {
					cwd: root,
					timeoutMs,
					env: { ...process.env, TMPDIR: sandboxTmp },
				});
				if (res.code === 0) passed++;
				else failed++;
				const o = `${res.stdout}\n${res.stderr}`.trim();
				if (o) outs.push(`${relative(root, f)}:\n${o}`);
			}

			return {
				ok: failed === 0,
				passed,
				failed,
				skipped: 0,
				output: outs.join("\n"),
				ms: Date.now() - started,
				timedOut: false,
			};
		} finally {
			rmSync(sandboxTmp, { recursive: true, force: true });
		}
	},

	scaffoldTest(_projectRoot: string, target: string): { path: string; content: string } {
		const clean = target.replace(/^@/, "");
		const stem = basename(clean, extname(clean));
		const testRel = basename(clean).startsWith("test_") ? clean : join("tests", `test_${stem}.sh`);
		return {
			path: testRel,
			content: [
				"#!/usr/bin/env bash",
				"set -euo pipefail",
				"",
				`echo "FAIL: replace stub with real assertions for ${stem}" >&2`,
				"exit 1",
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

		const scBin = resolveBin("shellcheck");
		const shFiles = walkShFiles(root);
		if (scBin && shFiles.length) {
			toolsRun.push("shellcheck");
			const res = await runCmd(scBin, ["-S", "warning", "-f", "gcc", ...shFiles], { cwd: root, timeoutMs });
			for (const line of res.stdout.trim().split(/\r?\n/).filter(Boolean)) {
				findings.push({
					tool: "shellcheck",
					severity: line.includes(": error:") ? "high" : "medium",
					message: line,
				});
			}
		} else {
			skippedTools.push("shellcheck");
		}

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
				// ignore
			}
		} else {
			skippedTools.push("gitleaks");
		}

		const hasBlocking = findings.some((f) => f.severity === "high" || f.severity === "medium");
		return { ok: !hasBlocking, findings, toolsRun, skippedTools, ms: Date.now() - started };
	},
};
