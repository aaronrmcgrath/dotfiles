import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { basename, extname, join, relative, resolve } from "node:path";
import { runFastLint } from "./lint.ts";
import type { CheckResult, FileOutline, LanguageAdapter, SecFinding, SecScanResult, SymbolInfo, TestResult } from "./types.ts";

const DEFAULT_CHECK_TIMEOUT_MS = 60_000;
const DEFAULT_TEST_TIMEOUT_MS = 60_000;
const DEFAULT_SEC_TIMEOUT_MS = 120_000;

function resolveBin(name: string, extraDirs: string[] = []): string | undefined {
	const pathDirs = (process.env.PATH || "").split(":").filter(Boolean);
	for (const dir of [...extraDirs, ...pathDirs, "/usr/local/bin", "/usr/bin"]) {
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

function walkFiles(root: string, exts: Set<string>): string[] {
	const out: string[] = [];
	const stack = [root];
	const skip = new Set([".git", "node_modules", "dist", "build", ".next", "coverage"]);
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

/** Count net `{` / `}` delta on a line, ignoring strings and // comments. */
function braceDelta(line: string): { open: number; close: number } {
	let open = 0;
	let close = 0;
	let quote = "";
	for (let i = 0; i < line.length; i++) {
		const c = line[i];
		if (quote) {
			if (c === "\\") i++;
			else if (c === quote) quote = "";
		} else if (c === '"' || c === "'" || c === "`") {
			quote = c;
		} else if (c === "/" && line[i + 1] === "/") {
			break;
		} else if (c === "{") {
			open++;
		} else if (c === "}") {
			close++;
		}
	}
	return { open, close };
}

function findBlockEnd(lines: string[], startIdx: number): number {
	let depth = 0;
	let sawOpen = false;
	for (let i = startIdx; i < lines.length; i++) {
		const { open, close } = braceDelta(lines[i]);
		if (open > 0) sawOpen = true;
		depth += open - close;
		if (sawOpen && depth <= 0) return i;
		if (!sawOpen && lines[i].trimEnd().endsWith(";")) return i;
	}
	return startIdx;
}

function includeLeadingDocs(lines: string[], idx: number): number {
	let s = idx;
	if (s > 0 && lines[s - 1].trim().endsWith("*/")) {
		let k = s - 1;
		while (k > 0 && !lines[k].trim().startsWith("/*")) k--;
		if (lines[k].trim().startsWith("/*")) return k;
	}
	while (s > 0 && lines[s - 1].trim().startsWith("//")) s--;
	return s;
}

const TOP_FUNC_RE = /^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*[<(]/;
const TOP_ARROW_RE = /^(?:export\s+)?(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>/;
const TOP_CLASS_RE = /^(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)\b/;
const TOP_TYPE_RE = /^(?:export\s+)?(?:interface|type)\s+([A-Za-z_$][\w$]*)\b/;
const METHOD_RE = /^[\t ]+(?:(?:public|private|protected|static|readonly|override|async)\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\([^)]*\)\s*(?::[^{;]+)?\{/;
const METHOD_SKIP = new Set(["if", "for", "while", "switch", "catch", "constructor", "return"]);

export const tsAdapter: LanguageAdapter = {
	id: "typescript",
	extensions: [".ts", ".mts", ".js", ".mjs"],
	projectMarkers: ["tsconfig.json", "package.json"],
	coderRules: [
		"Write clean, modern ESM TypeScript/JavaScript matching the file's indentation.",
		"Return ONLY the requested function, method, class, interface, or type declaration—no imports, no markdown fences, no prose.",
		"When replacing a class method, preserve its leading indentation.",
		"Security: never use eval(), new Function(), or direct innerHTML assignment. Never hardcode secrets.",
	].join("\n"),

	async listSymbols(_filePath: string, source: string): Promise<FileOutline> {
		const lines = source.split(/\r?\n/);
		const headerLines: string[] = [];
		const symbols: SymbolInfo[] = [];

		for (let i = 0; i < lines.length; i++) {
			const line = lines[i];
			if (/^import\s+/.test(line)) {
				headerLines.push(line.trim());
				continue;
			}
			let m: RegExpExecArray | null;
			if ((m = TOP_FUNC_RE.exec(line)) || (m = TOP_ARROW_RE.exec(line))) {
				const end = findBlockEnd(lines, i);
				symbols.push({
					name: m[1],
					qualifiedName: m[1],
					kind: "func",
					signature: line.trim().replace(/\s*\{$/, ""),
					startLine: includeLeadingDocs(lines, i) + 1,
					endLine: end + 1,
				});
				i = end;
			} else if ((m = TOP_CLASS_RE.exec(line))) {
				const clsName = m[1];
				const end = findBlockEnd(lines, i);
				symbols.push({
					name: clsName,
					qualifiedName: clsName,
					kind: "class",
					signature: line.trim().replace(/\s*\{$/, ""),
					startLine: includeLeadingDocs(lines, i) + 1,
					endLine: end + 1,
				});
				for (let j = i + 1; j < end; j++) {
					const mm = METHOD_RE.exec(lines[j]);
					if (!mm || METHOD_SKIP.has(mm[1])) continue;
					const mEnd = findBlockEnd(lines, j);
					symbols.push({
						name: mm[1],
						qualifiedName: `${clsName}.${mm[1]}`,
						kind: "method",
						signature: lines[j].trim().replace(/\s*\{$/, ""),
						startLine: includeLeadingDocs(lines, j) + 1,
						endLine: mEnd + 1,
					});
					j = mEnd;
				}
				i = end;
			} else if ((m = TOP_TYPE_RE.exec(line))) {
				const end = findBlockEnd(lines, i);
				symbols.push({
					name: m[1],
					qualifiedName: m[1],
					kind: "type",
					signature: line.trim().replace(/\s*\{$/, ""),
					startLine: includeLeadingDocs(lines, i) + 1,
					endLine: end + 1,
				});
				i = end;
			}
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
			: walkFiles(root, new Set([".ts", ".mts", ".js", ".mjs"]));

		// 1. Fast lint + syntax check via Node 24 built-in stripTypeScriptTypes + node --check
		const checkTmp = mkdtempSync(join(tmpdir(), "code-ts-check-"));
		try {
			for (const f of targets) {
				const rel = relative(root, f);
				const src = readFileSync(f, "utf8");
				const lintRes = runFastLint(rel, src);
				errors.push(...lintRes.errors);
				warnings.push(...lintRes.warnings);

				try {
					const js = f.endsWith(".ts") || f.endsWith(".mts") ? stripTypeScriptTypes(src, { mode: "strip" }) : src;
					const tmpFile = join(checkTmp, `${basename(f)}.mjs`);
					writeFileSync(tmpFile, js, "utf8");
					const syn = await runCmd("node", ["--check", tmpFile], { cwd: root, timeoutMs: 10_000 });
					if (syn.code !== 0) {
						const msg = syn.stderr.trim().replaceAll(tmpFile, rel) || `syntax error in ${rel}`;
						errors.push(msg.split(/\r?\n/).slice(0, 4).join("\n"));
					}
				} catch (err: any) {
					errors.push(`${rel}: ${err?.message ?? String(err)}`);
				}
			}
		} finally {
			rmSync(checkTmp, { recursive: true, force: true });
		}

		// 2. Full tsc --noEmit if tsconfig.json exists
		if (existsSync(join(root, "tsconfig.json"))) {
			const tscBin = resolveBin("tsc", [
				join(root, "node_modules", ".bin"),
				join(import.meta.dirname, "..", "extensions", "node_modules", ".bin"),
			]);
			if (tscBin) {
				const res = await runCmd(tscBin, ["--noEmit"], { cwd: root, timeoutMs: DEFAULT_CHECK_TIMEOUT_MS });
				if (res.timedOut) {
					errors.push("tsc --noEmit timed out");
				} else if (res.code !== 0) {
					const out = `${res.stdout}\n${res.stderr}`.trim();
					for (const line of out.split(/\r?\n/)) {
						if (line.trim() && !errors.includes(line.trim())) errors.push(line.trim());
					}
				}
			}
		}

		return { ok: errors.length === 0, errors, warnings };
	},

	async test(projectRoot: string, opts = {}): Promise<TestResult> {
		const started = Date.now();
		const root = resolve(projectRoot);
		const timeoutMs = opts.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS;
		const sandboxTmp = mkdtempSync(join(tmpdir(), "code-ts-test-"));

		try {
			const args = ["--test"];
			if (opts.filter) args.push("--test-name-pattern", opts.filter);
			if (opts.target) args.push(opts.target);

			const env = { ...process.env, TMPDIR: sandboxTmp };
			delete env.NODE_TEST_CONTEXT;
			const res = await runCmd("node", args, {
				cwd: root,
				timeoutMs,
				env,
			});

			const output = `${res.stdout}\n${res.stderr}`.trim();
			const passM = /pass\s+(\d+)/.exec(output);
			const failM = /fail\s+(\d+)/.exec(output);
			const skipM = /skipped\s+(\d+)/.exec(output);

			return {
				ok: !res.timedOut && res.code === 0,
				passed: passM ? Number(passM[1]) : 0,
				failed: failM ? Number(failM[1]) : 0,
				skipped: skipM ? Number(skipM[1]) : 0,
				output,
				ms: Date.now() - started,
				timedOut: res.timedOut,
			};
		} finally {
			rmSync(sandboxTmp, { recursive: true, force: true });
		}
	},

	scaffoldTest(_projectRoot: string, target: string): { path: string; content: string } {
		const clean = target.replace(/^@/, "");
		const stem = basename(clean, extname(clean));
		const testRel = clean.includes(".test.") ? clean : join("tests", `${stem}.test.mjs`);
		return {
			path: testRel,
			content: [
				'import { describe, it } from "node:test";',
				'import assert from "node:assert/strict";',
				"",
				`describe("${stem}", () => {`,
				'\tit("placeholder failing test", () => {',
				'\t\tassert.fail("replace stub with real assertion");',
				"\t});",
				"});",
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

		const npmBin = resolveBin("npm");
		if (npmBin && existsSync(join(root, "package-lock.json"))) {
			toolsRun.push("npm-audit");
			const res = await runCmd(npmBin, ["audit", "--json"], { cwd: root, timeoutMs });
			try {
				const parsed = JSON.parse(res.stdout || "{}");
				for (const [pkg, info] of Object.entries<any>(parsed.vulnerabilities ?? {})) {
					const sev = String(info.severity || "moderate").toLowerCase();
					findings.push({
						tool: "npm-audit",
						severity: sev === "critical" || sev === "high" ? "high" : sev === "low" ? "low" : "medium",
						message: `${pkg}: ${sev} vulnerability`,
					});
				}
			} catch {
				// ignore malformed audit output
			}
		} else {
			skippedTools.push("npm-audit");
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
