import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { CheckResult, FileOutline, LanguageAdapter, RunOptions, RunResult, SecScanResult, SignatureChangeResult, SymbolInfo, TestResult } from "./types.ts";

const TOP_FUNC = /^(static\s+)?func\s+([A-Za-z_]\w*)\s*\(/;
const CHECK_TIMEOUT_MS = 60_000;
const TEST_TIMEOUT_MS = 120_000;
const RUN_TIMEOUT_MS = 120_000;
const HARNESS = join(homedir(), ".pi", "agent", "godot", "gdcheck_harness.gd");

/** Top-level func spans. A span runs from its func line to the last non-blank indented line before the next column-0 line. */
function listFuncSpans(lines: string[]): { name: string; start: number; end: number }[] {
	const spans: { name: string; start: number; end: number }[] = [];
	for (let i = 0; i < lines.length; i++) {
		const m = TOP_FUNC.exec(lines[i]);
		if (!m) continue;
		let end = i + 1;
		while (end < lines.length && (lines[end].trim() === "" || /^[ \t]/.test(lines[end]))) end++;
		while (end > i + 1 && lines[end - 1].trim() === "") end--;
		spans.push({ name: m[2], start: i, end });
	}
	return spans;
}

/** Godot-specific lint for a single function's text. Returns problems; empty means clean. */
export function lintGdFunction(text: string, classFields: string[] = []): string[] {
	const lines = text.split("\n");
	const problems: string[] = [];
	const fields = new Set(classFields);
	const header = lines[0].replace(/#.*$/, "").trimEnd();
	const hasBody = lines.slice(1).some((l) => /^\t/.test(l) && l.trim() !== "");
	if (header.endsWith(":") && !hasBody) problems.push("the function has no indented body after its header");
	lines.forEach((line, i) => {
		const code = line.replace(/"[^"]*"|'[^']*'/g, "").replace(/#.*$/, "");
		const bad = /[^\x00-\x7F]/.exec(code);
		if (bad) problems.push(`line ${i + 1} has non-ASCII '${bad[0]}' outside a string (GDScript uses ASCII, e.g. -> for return types)`);
		if (i > 0 && /^ +\S/.test(line)) problems.push(`line ${i + 1} is indented with spaces; use tabs`);
		if (/\b(var|const)\s+\w+\s*:=\s*[\w.]+\s*(\[\s*["']|\.get\()/.test(line.replace(/#.*$/, ""))) problems.push(`line ${i + 1} uses := on a dictionary key or .get() result, which Godot 4 types as Variant; write an explicit type (var x: int = ...)`);
		if (/\.is_valid\s*\(/.test(code)) problems.push(`line ${i + 1} calls .is_valid(), which Godot 4 objects do not have; use is_instance_valid(obj)`);
		if (/\.sorted\(/.test(code)) problems.push(`line ${i + 1} calls sorted(), which Godot 4 Array does not have; sort() in place instead`);
		if (/(=(?!=)|\breturn\b)[^=;]*\.sort\(\)/.test(code)) problems.push(`line ${i + 1} uses the value of sort(), which returns nothing; call it as a statement`);
		const local = /^\t+(?:var|const)\s+(\w+)\b/.exec(code);
		if (i > 0 && local && fields.has(local[1])) problems.push(`line ${i + 1} declares local '${local[1]}', which shadows the class field of the same name; use the field directly`);
	});
	return problems;
}

/** Run godot with fixed args and a hard timeout. Output is captured; a killed run is flagged. */
function runGodot(root: string, args: string[], timeoutMs: number, env?: Record<string, string>): Promise<{ code: number | null; stdout: string; stderr: string; killed: boolean }> {
	return new Promise((resolvePromise) => {
		const child = spawn("godot", args, { cwd: root, stdio: ["ignore", "pipe", "pipe"], env: env ? { ...process.env, ...env } : process.env });
		let stdout = "";
		let stderr = "";
		let killed = false;
		const timer = setTimeout(() => {
			killed = true;
			child.kill("SIGKILL");
		}, timeoutMs);
		child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
		child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
		child.on("close", (code) => {
			clearTimeout(timer);
			resolvePromise({ code, stdout, stderr, killed });
		});
		child.on("error", (err) => {
			clearTimeout(timer);
			resolvePromise({ code: 1, stdout, stderr: `${stderr}\n${err.message}`, killed });
		});
	});
}

/** Index of the bracket that closes the one opened at `open`, skipping strings and comments. -1 if unclosed. */
function matchParen(text: string, open: number): number {
	let depth = 0;
	let quote: string | undefined;
	for (let i = open; i < text.length; i++) {
		const c = text[i];
		if (quote) {
			if (c === "\\") i++;
			else if (c === quote) quote = undefined;
			continue;
		}
		if (c === '"' || c === "'") quote = c;
		else if (c === "#") {
			const nl = text.indexOf("\n", i);
			if (nl < 0) return -1;
			i = nl;
		} else if (c === "(" || c === "[" || c === "{") depth++;
		else if (c === ")" || c === "]" || c === "}") {
			depth--;
			if (depth === 0) return i;
		}
	}
	return -1;
}

/** Calls of `name(` in text, with the argument list split at top level. Strings and comments are ignored. */
function findCalls(text: string, name: string): { open: number; close: number; line: number; args: string[] }[] {
	const out: { open: number; close: number; line: number; args: string[] }[] = [];
	const re = new RegExp(`\\b${name}\\s*\\(`, "g");
	const stripped = text.replace(/"[^"\n]*"|'[^'\n]*'|#[^\n]*/g, (m) => " ".repeat(m.length));
	let m: RegExpExecArray | null;
	while ((m = re.exec(stripped))) {
		if (/\bfunc\s+$/.test(stripped.slice(Math.max(0, m.index - 8), m.index))) continue;
		const open = m.index + m[0].length - 1;
		const close = matchParen(stripped, open);
		if (close < 0) continue;
		const inner = stripped.slice(open + 1, close);
		const args = inner.trim() === "" ? [] : splitTopLevel(inner);
		out.push({ open, close, line: text.slice(0, m.index).split("\n").length, args });
	}
	return out;
}

/** Split a parenthesised list on top-level commas. */
function splitTopLevel(list: string): string[] {
	const parts: string[] = [];
	let depth = 0;
	let cur = "";
	for (const c of list) {
		if (c === "(" || c === "[" || c === "{") depth++;
		if (c === ")" || c === "]" || c === "}") depth--;
		if (c === "," && depth === 0) {
			parts.push(cur);
			cur = "";
		} else cur += c;
	}
	if (cur.trim() !== "") parts.push(cur);
	return parts;
}

/** Required and total parameter counts from a GDScript parameter list (params with = defaults are optional). */
function paramArity(list: string): { required: number; total: number } {
	const parts = list.trim() === "" ? [] : splitTopLevel(list);
	return { required: parts.filter((p) => !p.includes("=")).length, total: parts.length };
}

/** True when project.godot sets run/main_scene. Without it Godot refuses to run and shows an error dialog in the editor. */
function hasMainScene(root: string): boolean {
	const file = join(root, "project.godot");
	if (!existsSync(file)) return false;
	return /^run\/main_scene\s*=\s*"[^"]+"/m.test(readFileSync(file, "utf8"));
}

/** Every .gd file under root, project-relative, sorted. */
function listGdFiles(root: string): string[] {
	return findGodotFiles(root);
}

/** Run the headless Godot harness on the given project-relative .gd files. Returns one result per file. */
function runHarness(root: string, rels: string[], timeoutMs: number): Promise<CheckResult> {
	return new Promise((resolvePromise) => {
		if (!existsSync(HARNESS)) {
			resolvePromise({ ok: false, errors: [`gdcheck harness missing: ${HARNESS}`], warnings: [] });
			return;
		}
		const child = spawn("godot", ["--headless", "--path", root, "--script", HARNESS, "--", ...rels.map((r) => `res://${r}`)], {
			cwd: root,
			stdio: ["ignore", "pipe", "pipe"],
		});
		let out = "";
		let killed = false;
		child.stdout.on("data", (d) => (out += d.toString()));
		child.stderr.on("data", (d) => (out += d.toString()));
		const timer = setTimeout(() => {
			killed = true;
			child.kill("SIGKILL");
		}, timeoutMs);
		const finish = (code: number | null) => {
			clearTimeout(timer);
			const verdicts = new Map<string, boolean>();
			for (const line of out.split("\n")) {
				const m = /^GDCHECK_(OK|FAIL) res:\/\/(.+)$/.exec(line.trim());
				if (m) verdicts.set(m[2], m[1] === "OK");
			}
			const attributed = attributeErrors(out);
			const errors: string[] = [];
			if (killed) errors.push(`godot check timed out after ${timeoutMs / 1000}s`);
			for (const rel of rels) {
				const own = [...new Set(attributed.get(rel) ?? [])];
				if (verdicts.get(rel) === true && own.length === 0) continue;
				if (own.length === 0) own.push(verdicts.get(rel) === undefined ? "no result from godot harness" : "failed to load (see godot output)");
				errors.push(...own.map((e) => `${rel}: ${e}`));
			}
			resolvePromise({ ok: code === 0 && !killed && errors.length === 0, errors: [...new Set(errors)], warnings: [] });
		};
		child.on("close", finish);
		child.on("error", (err) => {
			clearTimeout(timer);
			resolvePromise({ ok: false, errors: [`could not run godot: ${err.message}`], warnings: [] });
		});
	});
}

/** Attach each SCRIPT ERROR / Parse Error to the file named by the `at: GDScript::reload (res://file:line)` line that follows it. */
export function attributeErrors(output: string): Map<string, string[]> {
	const byFile = new Map<string, string[]>();
	let pending: string[] = [];
	for (const raw of output.split("\n")) {
		const line = raw.trim();
		if (line.startsWith("SCRIPT ERROR") || line.startsWith("Parse Error")) {
			pending.push(line.replace(/^SCRIPT ERROR: /, ""));
			continue;
		}
		const at = /^at: GDScript::reload \(res:\/\/([^:)]+)/.exec(line);
		if (at && pending.length) {
			const list = byFile.get(at[1]) ?? [];
			list.push(...pending);
			byFile.set(at[1], list);
			pending = [];
		}
	}
	return byFile;
}

const RUN_TAIL_LINES = 20;
const RUN_MAX_PROBLEMS = 60;

/** Group a headless Godot run into errors (first) plus a raw tail, so debugging output stays readable and nothing is hidden. */
export function summariseGodotRun(out: string, timedOut: boolean): { failed: boolean; text: string } {
	const lines = out.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim() !== "");
	const problems: string[] = [];
	const seen = new Set<string>();
	const push = (l: string) => {
		if (!seen.has(l) && problems.length < RUN_MAX_PROBLEMS) {
			seen.add(l);
			problems.push(l);
		}
	};
	for (const line of lines) {
		const t = line.trim();
		if (/^GDTEST_FAIL\b|^GDCHECK_FAIL\b|^SCRIPT ERROR|Parse Error|Compile Error/.test(t)) push(t);
		else if (/^at: |^ERROR:|Exception|Invalid (call|access|get|set|type|operation)|crash/i.test(t)) push(t);
	}
	for (const [file, errs] of attributeErrors(out)) {
		for (const e of errs) push(`[${file}] ${e}`);
	}
	const tail = lines.slice(-RUN_TAIL_LINES);
	const failed = timedOut || problems.length > 0;
	const head = timedOut ? "TIMED OUT" : failed ? "FAILED" : "OK";
	const errBlock = problems.length ? problems.join("\n") : "(no error lines)";
	return { failed, text: `${head}\n${errBlock}\n--- last ${tail.length} lines ---\n${tail.join("\n")}` };
}

const GDTEST_OK = /^GDTEST_OK(?:[ \t]+(\S+))?/;
const GDTEST_FAIL = /^GDTEST_FAIL(?:[ \t]+(\S+))?(?:[ \t]+(.*))?$/;

interface OneTest {
	name: string;
	ok: boolean;
	reason: string;
	timedOut: boolean;
	output: string;
}

/** Run one SceneTree test in its own headless Godot process, with a sandboxed user-data dir and a watchdog. */
function runOneTest(root: string, rel: string, timeoutMs: number): Promise<OneTest> {
	const name = basename(rel, ".gd");
	return new Promise((resolvePromise) => {
		const userDir = mkdtempSync(join(tmpdir(), "gd-test-userdata-"));
		const child = spawn("godot", ["--headless", "--path", root, "--script", `res://${rel}`], {
			cwd: root,
			env: { ...process.env, XDG_DATA_HOME: userDir },
			stdio: ["ignore", "pipe", "pipe"],
		});
		let out = "";
		let killed = false;
		let scriptError: string | undefined;
		const stop = () => {
			child.kill("SIGTERM");
			setTimeout(() => child.kill("SIGKILL"), 5_000).unref();
		};
		const timer = setTimeout(() => {
			killed = true;
			stop();
		}, timeoutMs);
		const watch = (chunk: string) => {
			if (scriptError) return;
			const line = chunk.split("\n").find((l) => /SCRIPT ERROR|Parse Error/.test(l));
			if (line) {
				scriptError = line.trim().replace(/^SCRIPT ERROR: /, "");
				stop();
			}
		};
		child.stdout.on("data", (d: Buffer) => {
			const t = d.toString();
			out += t;
			watch(t);
		});
		child.stderr.on("data", (d: Buffer) => {
			const t = d.toString();
			out += t;
			watch(t);
		});
		const finish = (code: number | null) => {
			clearTimeout(timer);
			rmSync(userDir, { recursive: true, force: true });
			if (scriptError) return resolvePromise({ name, ok: false, reason: `script error: ${scriptError}`, timedOut: false, output: out });
			if (killed) return resolvePromise({ name, ok: false, reason: `timed out after ${timeoutMs / 1000}s; the test never reached quit()`, timedOut: true, output: out });
			let ok = false;
			let reason = "no GDTEST_OK / GDTEST_FAIL line printed";
			for (const line of out.split("\n")) {
				if (GDTEST_OK.test(line)) {
					ok = true;
					reason = "";
					break;
				}
				const m = GDTEST_FAIL.exec(line);
				if (m) {
					reason = m[2] || m[1] || "test failed without reason";
					break;
				}
			}
			if (ok && code !== 0) return resolvePromise({ name, ok: false, reason: `printed GDTEST_OK but exited ${code}`, timedOut: false, output: out });
			resolvePromise({ name, ok, reason, timedOut: false, output: out });
		};
		child.on("close", finish);
		child.on("error", (err) => {
			clearTimeout(timer);
			rmSync(userDir, { recursive: true, force: true });
			resolvePromise({ name, ok: false, reason: `could not run godot: ${err.message}`, timedOut: false, output: "" });
		});
	});
}

function findGodotFiles(root: string): string[] {
	const out: string[] = [];
	const stack = [root];
	const skip = new Set([".godot", ".git", "addons_disabled"]);
	while (stack.length) {
		const dir = stack.pop()!;
		let entries;
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const ent of entries) {
			if (skip.has(ent.name)) continue;
			const full = join(dir, ent.name);
			if (ent.isDirectory()) stack.push(full);
			else if (extname(ent.name) === ".gd") out.push(relative(root, full).split(sep).join("/"));
		}
	}
	return out.sort();
}

export const gdscriptAdapter: LanguageAdapter = {
	id: "gdscript",
	extensions: [".gd"],
	projectMarkers: ["project.godot"],
	coderRules: [
		"You write exactly ONE top-level GDScript 4.x function or declaration.",
		"Use TAB indentation and static types on locals and parameters.",
		"Return ONLY the requested code: no imports, no markdown fences, no prose, no example usage.",
		"Array has no sorted(), join() or has_method() in Godot 4. Array.sort() is in place and returns void.",
		"Use clamp(value, low, high) with all three arguments, or max()/min() for one-sided bounds.",
		"Call autoloads by the name the project uses. Do not redeclare or stub them.",
	].join("\n"),

	async listSymbols(_filePath: string, source: string): Promise<FileOutline> {
		const lines = source.split(/\r?\n/);
		const header = lines.filter((l) => /^extends\s+|^class_name\s+/.test(l)).join("\n");
		const symbols: SymbolInfo[] = listFuncSpans(lines).map((s) => {
			const sig = lines[s.start].trim().replace(/\s*:\s*$/, "");
			return {
				name: s.name,
				kind: "func" as const,
				signature: sig,
				startLine: s.start + 1,
				endLine: s.end,
			};
		});
		return { header, symbols };
	},

	fastLint(_filePath: string, source: string) {
		const errors: string[] = [];
		const warnings: string[] = [];
		const lines = source.split(/\r?\n/);
		lines.forEach((line, i) => {
			if (i > 0 && /^ +\S/.test(line) && !/^\s*#/.test(line)) errors.push(`line ${i + 1} is indented with spaces; use tabs`);
		});
		if (/\b(eval|OS\.execute)\s*\(/.test(source)) warnings.push("OS.execute() or eval-style call: confirm no untrusted input reaches it");
		return { errors, warnings };
	},

	async check(projectRoot: string, files?: string[]): Promise<CheckResult> {
		const root = resolve(projectRoot);
		const rels = files && files.length ? files : findGodotFiles(root);
		if (rels.length === 0) return { ok: true, errors: [], warnings: [] };
		return runHarness(root, rels, CHECK_TIMEOUT_MS);
	},

	async test(projectRoot: string, opts = {}): Promise<TestResult> {
		const started = Date.now();
		const root = resolve(projectRoot);
		const timeoutMs = opts.timeoutMs ?? TEST_TIMEOUT_MS;
		const testDir = join(root, "tests");
		const files = existsSync(testDir)
			? readdirSync(testDir)
					.filter((f) => /^test_.*\.gd$/.test(f) && (!opts.target || f.includes(opts.target)))
					.sort()
			: [];
		if (files.length === 0) {
			return { ok: true, passed: 0, failed: 0, skipped: 0, output: "no tests/test_*.gd files found", ms: Date.now() - started, timedOut: false };
		}
		const results: OneTest[] = [];
		for (const f of files) results.push(await runOneTest(root, `tests/${f}`, timeoutMs));
		const failed = results.filter((r) => !r.ok);
		const output = results
			.map((r) => (r.ok ? `PASS ${r.name}` : `FAIL ${r.name}: ${r.reason}`))
			.join("\n");
		return {
			ok: failed.length === 0,
			passed: results.length - failed.length,
			failed: failed.length,
			skipped: 0,
			output,
			ms: Date.now() - started,
			timedOut: results.some((r) => r.timedOut),
		};
	},

	scaffoldTest(_projectRoot: string, target: string) {
		const base = basename(target, ".gd");
		const path = `tests/test_${base}.gd`;
		const content = [
			"extends SceneTree",
			"",
			"func _init() -> void:",
			`\tprint("GDTEST_FAIL ${base} not implemented")`,
			"\tquit(1)",
			"",
		].join("\n");
		return { path, content };
	},

	async run(projectRoot: string, opts = {}): Promise<RunResult> {
		const started = Date.now();
		const root = resolve(projectRoot);
		const frames = Math.max(1, Math.min(3000, Math.floor(opts.frames ?? 120)));
		const timeoutMs = opts.timeoutMs ?? RUN_TIMEOUT_MS;
		if (!opts.script && !hasMainScene(root)) {
			return {
				ok: false,
				output: "",
				errors: ["no main scene: project.godot has no run/main_scene. Pass script to run a SceneTree test instead."],
				ms: Date.now() - started,
			};
		}
		const args = ["--headless", "--path", root];
		if (opts.script) {
			const target = opts.script.startsWith("res://") || isAbsolute(opts.script) ? opts.script : `res://${opts.script}`;
			args.push("--script", target);
		} else {
			args.push("--quit-after", String(frames));
		}
		const userDir = mkdtempSync(join(tmpdir(), "gd-run-"));
		try {
			const r = await runGodot(root, args, timeoutMs, { XDG_DATA_HOME: userDir, XDG_CONFIG_HOME: userDir });
			const out = `${r.stdout}\n${r.stderr}`;
			const errors = [
				...new Set(
					out
						.split("\n")
						.map((l) => l.trimEnd())
						.filter((l) => /ERROR|Parse Error|Compile Error|Invalid|Exception|crash|at: /i.test(l) && !/Godot Engine v/.test(l)),
			),
		].slice(0, 60);
			const ok = !r.killed && errors.length === 0 && (r.code === 0 || opts.script !== undefined);
			return { ok, output: out.trim(), errors, ms: Date.now() - started };
		} finally {
			rmSync(userDir, { recursive: true, force: true });
		}
	},

	async changeSignature(projectRoot: string, file: string, funcName: string, newParams: string, opts = {}): Promise<SignatureChangeResult> {
		const root = resolve(projectRoot);
		const defAbs = resolve(root, file.replace(/^res:\/\//, ""));
		const defRel = relative(root, defAbs).split(sep).join("/");
		if (!existsSync(defAbs)) throw new Error(`file not found: ${file}`);
		const defRelPath = relative(root, defAbs);
		if (defRelPath.startsWith("..") || isAbsolute(defRelPath)) {
			throw new Error(`path traversal detected: ${file} is outside project root`);
		}

		const files = new Map<string, { abs: string; original: string; eol: string; text: string }>();
		const load = (rel: string) => {
			if (!files.has(rel)) {
				const abs = resolve(root, rel);
				const absRelPath = relative(root, abs);
				if (absRelPath.startsWith("..") || isAbsolute(absRelPath)) {
					throw new Error(`path traversal detected: ${rel} is outside project root`);
				}
				const original = readFileSync(abs, "utf8");
				const eol = original.includes("\r\n") ? "\r\n" : "\n";
				files.set(rel, { abs, original, eol, text: original.replace(/\r\n/g, "\n") });
			}
			return files.get(rel)!;
		};

		const defFile = load(defRel);
		const defRe = new RegExp(`^(static\\s+)?func\\s+${funcName}\\s*\\(`, "m");
		const defMatch = defRe.exec(defFile.text);
		if (!defMatch) throw new Error(`func '${funcName}' not found in ${defRel}`);
		const arity = paramArity(newParams);

		const callers = new Map<string, number>();
		for (const rel of listGdFiles(root)) {
			const n = findCalls(load(rel).text, funcName).length;
			if (n > 0) callers.set(rel, n);
		}

		for (const edit of opts.callEdits ?? []) {
			const rel = edit.file.replace(/\\/g, "/");
			const f = load(rel);
			const onLine = findCalls(f.text, funcName).filter((c) => c.line === edit.line);
			if (onLine.length !== 1) throw new Error(`call_edits: expected one call of ${funcName} on ${rel}:${edit.line}, found ${onLine.length}`);
			const c = onLine[0];
			f.text = f.text.slice(0, c.open + 1) + edit.args + f.text.slice(c.close);
		}

		const defMatchRefresh = defRe.exec(defFile.text);
		if (!defMatchRefresh) throw new Error(`func '${funcName}' not found after editing calls`);
		const open = defMatchRefresh.index + defMatchRefresh[0].length - 1;
		const close = matchParen(defFile.text, open);
		if (close < 0) throw new Error(`could not find the end of the parameter list for ${funcName}`);
		defFile.text = defFile.text.slice(0, open + 1) + newParams + defFile.text.slice(close);

		const bad: string[] = [];
		for (const rel of callers.keys()) {
			for (const c of findCalls(load(rel).text, funcName)) {
				const n = c.args.length;
				if (n < arity.required || n > arity.total) bad.push(`${rel}:${c.line} passes ${n}, new list takes ${arity.required}-${arity.total}`);
			}
		}
		if (bad.length) {
			throw new Error(`call sites do not fit the new signature, nothing changed:\n${bad.join("\n")}\nPass call_edits for each one.`);
		}

		const touched = new Set<string>([defRel, ...callers.keys()]);
		const changed = [...files.entries()].filter(([, f]) => f.text.replace(/\n/g, f.eol) !== f.original);
		for (const [, f] of changed) writeFileSync(f.abs, f.text.replace(/\n/g, f.eol), "utf8");
		try {
			const check = await this.check(root, [...touched]);
			if (!check.ok) {
				for (const [, f] of changed) writeFileSync(f.abs, f.original, "utf8");
				throw new Error(`compile failed, change reverted:\n${check.errors.join("\n")}`);
			}
			return {
				file: defRel,
				funcName,
				callsUpdated: [...callers.values()].reduce((a, b) => a + b, 0),
				check,
			};
		} catch (err) {
			for (const [, f] of changed) writeFileSync(f.abs, f.original, "utf8");
			throw err;
		}
	},

	async secScan(): Promise<SecScanResult> {
		return { ok: true, findings: [], toolsRun: [], skippedTools: ["gdscript: no security scanner wired"], ms: 0 };
	},
};
