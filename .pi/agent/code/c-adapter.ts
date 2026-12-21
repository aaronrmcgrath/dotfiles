import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join, relative, resolve } from "node:path";
import { runFastLint } from "./lint.ts";
import type { CheckResult, FileOutline, LanguageAdapter, SecFinding, SecScanResult, SymbolInfo, TestResult } from "./types.ts";

const DEFAULT_CHECK_TIMEOUT_MS = 120_000;
const DEFAULT_TEST_TIMEOUT_MS = 60_000;
const DEFAULT_SEC_TIMEOUT_MS = 60_000;
const C_EXT_RE = /\.(?:c|h|cpp|hpp|cc|cxx|hh)$/i;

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

interface CtagsEntry {
	name: string;
	kind?: string;
	line?: number;
	end?: number;
	scope?: string;
	scopeKind?: string;
	signature?: string;
	typeref?: string;
}

const SYMBOL_KINDS: Record<string, SymbolInfo["kind"]> = {
	function: "func",
	method: "method",
	struct: "type",
	class: "class",
};

/** Maps a ctags kind onto a SymbolInfo kind, or undefined when the entry is not a supported symbol. */
function mapKind(entry: CtagsEntry): SymbolInfo["kind"] | undefined {
	const kind = entry.kind ?? "";
	if (kind === "function" && entry.scope) return "method";
	if (kind === "prototype" || kind === "declaration") return undefined;
	return SYMBOL_KINDS[kind];
}

async function ctagsEntries(filePath: string, cwd: string): Promise<CtagsEntry[] | undefined> {
	const bin = resolveBin("ctags");
	if (!bin) return undefined;
	const res = await runCmd(
		bin,
		["--output-format=json", "--fields=+neK", "--extras=+q", "-o", "-", filePath],
		{ cwd, timeoutMs: 10_000 },
	);
	if (res.code !== 0 && !res.stdout) return undefined;
	const out: CtagsEntry[] = [];
	for (const line of res.stdout.split(/\r?\n/)) {
		if (!line.trim()) continue;
		try {
			out.push(JSON.parse(line) as CtagsEntry);
		} catch {
			continue;
		}
	}
	return out;
}

function makefileHasTarget(makefile: string, target: string): boolean {
	return readFileSync(makefile, "utf8").split(/\r?\n/).some((l) => l.startsWith(`${target}:`));
}

function headerFrom(source: string): string {
	const lines = source.split(/\r?\n/);
	const header: string[] = [];
	for (let i = 0; i < Math.min(lines.length, 20); i++) {
		const l = lines[i].trim();
		if (l.startsWith("#include") || l.startsWith("#pragma once") || l.startsWith("#define _")) header.push(l);
	}
	return header.join("\n");
}

function walkCFiles(root: string): string[] {
	const out: string[] = [];
	const stack = [root];
	const skip = new Set([".git", "node_modules", "build", "vendor"]);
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
			else if (C_EXT_RE.test(ent.name)) out.push(full);
		}
	}
	return out;
}

export function isCpp(filePath: string): boolean {
	return /\.(?:cpp|cc|cxx|hpp|hh)$/i.test(filePath);
}

function cParseErrors(output: string): string[] {
	return output.split(/\r?\n/).filter((l) => /error:/.test(l));
}

export const cAdapter: LanguageAdapter = {
	id: "c",
	extensions: [".c", ".h", ".cpp", ".cc", ".cxx", ".hpp", ".hh"],
	projectMarkers: ["CMakeLists.txt", "Makefile", "meson.build"],
	coderRules: [
		"Write safe, idiomatic C11 (or C++17 for .cpp/.hpp) functions only.",
		"Return ONLY the requested function—no includes, no markdown fences, no prose.",
		"Security: never use gets/strcpy/strcat/sprintf; bound every buffer write (snprintf, fgets, std::string); never call system() with untrusted input.",
	].join("\n"),

	async listSymbols(filePath: string, source: string): Promise<FileOutline> {
		const tags = await ctagsEntries(filePath, resolve(filePath, ".."));
		if (!tags) throw new Error("ctags not installed (sudo pacman -S ctags); code_* C symbol lookup needs Universal Ctags");
		const symbols: SymbolInfo[] = [];
		if (tags) {
			for (const t of tags) {
				const kind = mapKind(t);
				if (!kind || !t.line || !t.end) continue;
				const scope = t.scope ? t.scope.replace(/^.*\./, "") : undefined;
				const qualifiedName = scope ? `${scope}::${t.name}` : t.name;
				symbols.push({
					name: t.name,
					qualifiedName,
					kind,
					signature: `${t.name}${t.signature ?? ""}`,
					startLine: t.line,
					endLine: t.end,
				});
			}
		}
		symbols.sort((a, b) => a.startLine - b.startLine);
		return { header: headerFrom(source), symbols };
	},

	fastLint(filePath: string, source: string) {
		return runFastLint(filePath, source);
	},

	async check(projectRoot: string, files?: string[]): Promise<CheckResult> {
		const errors: string[] = [];
		const warnings: string[] = [];
		const root = resolve(projectRoot);

		const targets = files?.length
			? files.map((f) => resolve(root, f)).filter((f) => existsSync(f) && C_EXT_RE.test(f))
			: walkCFiles(root);

		for (const f of targets) {
			const rel = relative(root, f);
			const res = runFastLint(rel, readFileSync(f, "utf8"));
			errors.push(...res.errors);
			warnings.push(...res.warnings);
		}
		if (errors.length) return { ok: false, errors, warnings };

		const cmakeBuild = existsSync(join(root, "CMakeLists.txt")) && existsSync(join(root, "build"));
		if (cmakeBuild) {
			const bin = resolveBin("cmake");
			if (!bin) {
				warnings.push("cmake not installed (sudo pacman -S cmake)");
			} else {
				const res = await runCmd(bin, ["--build", "build"], { cwd: root, timeoutMs: DEFAULT_CHECK_TIMEOUT_MS });
				if (res.code !== 0) {
					errors.push(...cParseErrors(`${res.stderr}\n${res.stdout}`));
					if (!errors.length) errors.push(res.timedOut ? "cmake --build timed out" : "cmake --build failed");
				}
			}
		} else if (existsSync(join(root, "Makefile"))) {
			const res = await runCmd("make", ["-n"], { cwd: root, timeoutMs: DEFAULT_CHECK_TIMEOUT_MS });
			if (res.code !== 0) {
				errors.push(...cParseErrors(`${res.stderr}\n${res.stdout}`));
				if (!errors.length) errors.push(res.timedOut ? "make timed out" : "make -n failed");
			}
		}

		for (const f of targets) {
			const rel = relative(root, f);
			const compiler = isCpp(f) ? "c++" : "cc";
			const res = await runCmd(compiler, ["-fsyntax-only", "-Wall", "-Wextra", f], {
				cwd: root,
				timeoutMs: 30_000,
			});
			if (res.code !== 0) {
				const msgs = cParseErrors(`${res.stderr}\n${res.stdout}`);
				errors.push(...(msgs.length ? msgs : [`${compiler} -fsyntax-only failed on ${rel}`]));
			}
		}

		return { ok: errors.length === 0, errors, warnings };
	},

	async test(projectRoot: string, opts = {}): Promise<TestResult> {
		const started = Date.now();
		const root = resolve(projectRoot);
		const timeoutMs = opts.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS;
		const sandboxTmp = mkdtempSync(join(tmpdir(), "code-c-test-"));
		const env = { ...process.env, TMPDIR: sandboxTmp };

		try {
			const buildDir = join(root, "build");
			let res;
			if (existsSync(buildDir)) {
				const args = ["--test-dir", "build", "--output-on-failure"];
				if (opts.filter) args.push("-R", opts.filter);
				res = await runCmd("ctest", args, { cwd: root, timeoutMs, env });
			} else if (existsSync(join(root, "Makefile")) && makefileHasTarget(join(root, "Makefile"), "test")) {
				res = await runCmd("make", ["test"], { cwd: root, timeoutMs, env });
			} else {
				return {
					ok: false,
					passed: 0,
					failed: 0,
					skipped: 0,
					output: "No build/ (ctest) or Makefile test target found; nothing to test.",
					ms: Date.now() - started,
					timedOut: false,
				};
			}

			const output = `${res.stdout}\n${res.stderr}`.trim();
			const passed = Number(/(\d+) tests? passed/.exec(output)?.[1] ?? 0);
			const failed = Number(/(\d+) tests? failed/.exec(output)?.[1] ?? (res.code === 0 ? 0 : 1));
			return {
				ok: !res.timedOut && res.code === 0,
				passed,
				failed,
				skipped: 0,
				output,
				ms: Date.now() - started,
				timedOut: res.timedOut,
			};
		} finally {
			rmSync(sandboxTmp, { recursive: true, force: true });
		}
	},

	scaffoldTest(projectRoot: string, target: string, _opts = {}) {
		const base = basename(target, extname(target));
		const dir = existsSync(join(projectRoot, "tests")) ? "tests" : "test";
		const path = join(dir, `test_${base}.c`);
		const content = [
			"#include <assert.h>",
			"",
			`/* Failing scaffold for ${base}: replace the assert with real checks. */`,
			"int main(void) {",
			"\tassert(0 && \"not implemented\");",
			"\treturn 0;",
			"}",
			"",
		].join("\n");
		return { path, content };
	},

	async secScan(projectRoot: string, opts = {}): Promise<SecScanResult> {
		const started = Date.now();
		const root = resolve(projectRoot);
		const timeoutMs = opts.timeoutMs ?? DEFAULT_SEC_TIMEOUT_MS;
		const findings: SecFinding[] = [];
		const toolsRun: string[] = [];
		const skippedTools: string[] = [];

		const cpp = resolveBin("cppcheck");
		if (cpp) {
			toolsRun.push("cppcheck");
			const res = await runCmd(
				cpp,
				["--enable=warning,style,performance,portability", "--quiet", "--template={file}:{line}:{severity}:{message}", "."],
				{ cwd: root, timeoutMs },
			);
			let parsed = 0;
			for (const line of `${res.stderr}\n${res.stdout}`.split(/\r?\n/).filter(Boolean)) {
				const m = /^(.+?):(\d+):(error|warning|style|performance|portability|information):(.*)$/.exec(line);
				if (!m) continue;
				parsed++;
				const sev = m[3] === "error" ? "high" : m[3] === "warning" ? "medium" : "low";
				findings.push({ tool: "cppcheck", severity: sev, file: m[1], line: Number(m[2]), message: m[4].trim() });
			}
			if (res.code !== 0 && parsed === 0) {
				findings.push({
					tool: "cppcheck",
					severity: "high",
					message: `cppcheck failed (exit ${res.code}${res.timedOut ? ", timed out" : ""}): ${res.stderr.trim().split(/\r?\n/)[0] || "no output"}`,
				});
			}
		} else {
			skippedTools.push("cppcheck (sudo pacman -S cppcheck)");
		}

		const gl = resolveBin("gitleaks");
		if (gl) {
			toolsRun.push("gitleaks");
			const reportDir = mkdtempSync(join(tmpdir(), "code-c-sec-"));
			const reportPath = join(reportDir, "gitleaks.json");
			try {
				await runCmd(gl, ["detect", "--no-git", "--source", root, "--report-format", "json", "--report-path", reportPath, "--exit-code", "0", "--redact"], {
					cwd: root,
					timeoutMs,
				});
				if (existsSync(reportPath)) {
					const leaks = JSON.parse(readFileSync(reportPath, "utf8")) as { RuleID?: string; File?: string; StartLine?: number }[];
					for (const leak of leaks ?? []) {
						findings.push({
							tool: "gitleaks",
							severity: "high",
							file: leak.File ? relative(root, leak.File) : undefined,
							line: leak.StartLine,
							message: `${leak.RuleID ?? "secret"} detected`,
						});
					}
				}
			} finally {
				rmSync(reportDir, { recursive: true, force: true });
			}
		} else {
			skippedTools.push("gitleaks");
		}

		return { ok: !findings.some((f) => f.severity === "high"), findings, toolsRun, skippedTools, ms: Date.now() - started };
	},
};

