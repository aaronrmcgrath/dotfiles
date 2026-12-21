// DEPRECATED: Godot-specific gd_* tools. Use the agnostic code_* tools (code/gdscript-adapter.ts) for .gd files.
// Kept as a fallback in case code_* does not work for a task. Guard messages route .gd writes to code_*.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { withFileMutationQueue } from "@earendil-works/pi-coding-agent";
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Type } from "typebox";

const TOP_FUNC = /^(static\s+)?func\s+([A-Za-z_]\w*)\s*\(/;
const CHECK_TIMEOUT_MS = 60_000;
const E2E_TIMEOUT_MS = Number(process.env.PI_E2E_TIMEOUT_MS) || 120_000;

export interface FuncSpan {
	name: string;
	start: number;
	end: number;
}

/** Top-level function spans. A span runs from its `func` line to the last non-blank indented line before the next column-0 line. */
export function listFuncs(lines: string[]): FuncSpan[] {
	const spans: FuncSpan[] = [];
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

/** Index of the bracket that closes the one opened at `open`, skipping strings and comments. -1 if unclosed. */
export function matchParen(text: string, open: number): number {
	let depth = 0;
	let quote = "";
	for (let i = open; i < text.length; i++) {
		const c = text[i];
		if (quote) {
			if (c === "\\") i++;
			else if (c === quote) quote = "";
		} else if (c === '"' || c === "'") quote = c;
		else if (c === "#") while (i < text.length && text[i] !== "\n") i++;
		else if ("([{".includes(c)) depth++;
		else if (")]}".includes(c)) {
			depth--;
			if (depth === 0) return i;
		}
	}
	return -1;
}

/** Comma-separated items at bracket depth 0, comments removed. Trailing commas are ignored. */
export function splitTopLevel(text: string): string[] {
	const parts: string[] = [];
	let depth = 0;
	let quote = "";
	let cur = "";
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (quote) {
			cur += c;
			if (c === "\\") cur += text[++i] ?? "";
			else if (c === quote) quote = "";
			continue;
		}
		if (c === "#") {
			while (i < text.length && text[i] !== "\n") i++;
			i--;
			continue;
		}
		if (c === '"' || c === "'") quote = c;
		else if ("([{".includes(c)) depth++;
		else if (")]}".includes(c)) depth--;
		else if (c === "," && depth === 0) {
			parts.push(cur);
			cur = "";
			continue;
		}
		cur += c;
	}
	parts.push(cur);
	return parts.map((p) => p.trim()).filter((p) => p !== "");
}

/** Accepted argument counts for a parameter list: parameters with a default may be omitted. */
export function paramArity(list: string): { required: number; total: number } {
	const parts = splitTopLevel(list);
	return { required: parts.filter((p) => !p.includes("=")).length, total: parts.length };
}

/** Every call of `name` in `text` (not the `func name(` declaration), with its 1-based line and argument texts. */
export function findCalls(text: string, name: string): { open: number; close: number; line: number; args: string[] }[] {
	const out: { open: number; close: number; line: number; args: string[] }[] = [];
	const re = new RegExp(`\\b${name}\\s*\\(`, "g");
	let m: RegExpExecArray | null;
	while ((m = re.exec(text))) {
		if (/\bfunc\s+$/.test(text.slice(Math.max(0, m.index - 8), m.index))) continue;
		const open = m.index + m[0].length - 1;
		const close = matchParen(text, open);
		if (close < 0) continue;
		out.push({ open, close, line: text.slice(0, m.index).split("\n").length, args: splitTopLevel(text.slice(open + 1, close)) });
	}
	return out;
}

/** Functions next to `anchor` (or the last ones when appending), for files too long to send in full. */
export function nearbyFuncs(lines: string[], spans: FuncSpan[], anchor: FuncSpan | undefined, radius = 2, cap = 160): string {
	const at = anchor ? spans.indexOf(anchor) : spans.length - 1;
	const picked = spans.slice(Math.max(0, at - radius), at + radius + 1).filter((f) => f !== anchor);
	if (picked.length === 0) return "";
	const body = picked.map((f) => lines.slice(f.start, f.end).join("\n")).join("\n\n").split("\n").slice(0, cap).join("\n");
	return `Nearby functions (style and helper names to follow):\n${body}`;
}

/** Enforce tab indentation and return the lines to insert. Converts 4-space indents when the file uses tabs. */
export function normalizeFuncSource(source: string, name: string | undefined, fileUsesTabs: boolean): string[] {
	let text = source.replace(/\r\n/g, "\n").replace(/\s+$/, "");
	if (fileUsesTabs && !text.includes("\t")) {
		text = text
			.split("\n")
			.map((l) => l.replace(/^( {4})+/, (m) => "\t".repeat(m.length / 4)))
			.join("\n");
	}
	const lines = text.split("\n");
	const head = lines.find((l) => l.trim() !== "");
	if (!head) throw new Error("source is empty");
	const m = TOP_FUNC.exec(head);
	if (!m || head !== head.trimStart()) {
		throw new Error(`source must start with a top-level 'func' line, got: ${head.trim()}`);
	}
	if (name !== undefined && m[2] !== name) {
		throw new Error(`source defines func '${m[2]}' but func_name is '${name}'`);
	}
	const firstIdx = lines.indexOf(head);
	for (let i = firstIdx + 1; i < lines.length; i++) {
		if (lines[i].trim() !== "" && !/^[ \t]/.test(lines[i])) {
			throw new Error(`line ${i + 1} of source is not indented; source must be a single function`);
		}
	}
	return lines.slice(firstIdx);
}

/** Other scripts named in parse errors, so feedback can say "this file is broken, not yours". */
export function foreignSources(errors: string[], rel: string): string[] {
	const out = new Set<string>();
	for (const e of errors) {
		for (const m of e.matchAll(/"(res:\/\/[^"]+\.gd)"/g)) {
			const name = m[1].slice("res://".length);
			if (name !== rel) out.add(name);
		}
	}
	return [...out];
}

export function detectEol(text: string): string {
	return text.includes("\r\n") ? "\r\n" : "\n";
}

export function usesTabs(lines: string[]): boolean {
	return lines.some((l) => /^\t/.test(l));
}

function escapeRe(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function projectRootFrom(cwd: string): string | undefined {
	const override = process.env.GODOT_PROJECT;
	if (override && existsSync(join(resolve(override), "project.godot"))) return resolve(override);
	let dir = resolve(cwd);
	while (true) {
		if (existsSync(join(dir, "project.godot"))) return dir;
		const parent = dirname(dir);
		if (parent === dir) return undefined;
		dir = parent;
	}
}

/** Resolve a project-relative .gd path, refusing anything outside the project. */
export function resolveGdFile(root: string, file: string): { abs: string; rel: string } {
	if (!file.endsWith(".gd")) throw new Error(`not a .gd file: ${file}`);
	const abs = isAbsolute(file) ? resolve(file) : resolve(root, file.replace(/^res:\/\//, ""));
	const rel = relative(root, abs);
	if (rel.startsWith("..") || isAbsolute(rel) || rel.split(sep).includes("..")) {
		throw new Error(`file is outside the Godot project: ${file}`);
	}
	return { abs, rel: rel.split(sep).join("/") };
}

interface CheckResult {
	rel: string;
	ok: boolean;
	errors: string[];
}

const HARNESS = join(homedir(), ".pi", "agent", "godot", "gdcheck_harness.gd");

/**
 * Parse-check scripts with a headless SceneTree harness. `godot --check-only` is not used because it
 * cannot see autoloads (SaveManager, GameData...) and rejects valid code.
 */
const goodScriptMtime = new Map<string, number>();

/** New class_name globals are not registered until the project is imported, so an undeclared-identifier error can be a stale cache. Import once and check again. */
export async function checkScripts(pi: ExtensionAPI, root: string, rels: string[]): Promise<CheckResult[]> {
	const first = await runCheck(pi, root, rels);
	let results = first;
	if (first.some((c) => !c.ok && c.errors.some((e) => /not declared in the current scope/.test(e)))) {
		await pi.exec("godot", ["--headless", "--path", root, "--import"], { cwd: root, timeout: CHECK_TIMEOUT_MS });
		results = await runCheck(pi, root, rels);
	}
	const autoloads = [...autoloadScripts(root).keys()];
	return results.map((c) => {
		const checked = withTestProblems(root, c, autoloads);
		const abs = join(root, c.rel);
		if (checked.ok && existsSync(abs)) goodScriptMtime.set(abs, statSync(abs).mtimeMs);
		else goodScriptMtime.delete(abs);
		return checked;
	});
}

function withTestProblems(root: string, result: CheckResult, autoloads: string[]): CheckResult {
	if (!result.ok) return result;
	let text: string;
	try {
		text = readFileSync(join(root, result.rel), "utf8");
	} catch {
		return result;
	}
	const problems = testAutoloadProblems(text, autoloads);
	return problems.length ? { ...result, ok: false, errors: problems } : result;
}

/** `--script` parses a test before autoloads are registered, so a bare autoload name in a SceneTree test passes the harness but fails under gd_e2e. */
export function testAutoloadProblems(text: string, autoloads: string[]): string[] {
	if (!/^extends\s+SceneTree\b/m.test(text)) return [];
	const lines = text.split("\n").map((l) => l.replace(/"[^"]*"|'[^']*'/g, "").replace(/#.*$/, ""));
	const problems: string[] = [];
	for (const name of autoloads) {
		const re = new RegExp(`(?<![\\w.])${escapeRe(name)}\\b`);
		const at = lines.findIndex((l) => re.test(l));
		if (at >= 0) problems.push(`line ${at + 1} uses autoload ${name} by name. Test scripts run with --script, which parses before autoloads exist. Use root.get_node_or_null("/root/${name}") after await process_frame.`);
	}
	return problems;
}

async function runCheck(pi: ExtensionAPI, root: string, rels: string[]): Promise<CheckResult[]> {
	if (rels.length === 0) return [];
	const r = await pi.exec(
		"godot",
		["--headless", "--path", root, "--script", HARNESS, "--", ...rels.map((rel) => `res://${rel}`)],
		{ cwd: root, timeout: CHECK_TIMEOUT_MS },
	);
	const out = `${r.stdout}\n${r.stderr}`;
	const verdict = new Map<string, boolean>();
	for (const line of out.split("\n")) {
		const m = /^GDCHECK_(OK|FAIL) res:\/\/(.+)$/.exec(line.trim());
		if (m) verdict.set(m[2], m[1] === "OK");
	}
	const errors = attributeErrors(out);
	return rels.map((rel) => {
		const own = errors.get(rel) ?? [];
		// The harness verdict alone is not enough: script.reload() returns OK when the file's own source
		// parses but a preloaded dependency failed ("Failed to compile depended scripts"), which would
		// report a file that cannot load as passing. Any SCRIPT ERROR attributed to this file counts.
		const ok = verdict.get(rel) === true && r.code === 0 && !r.killed && own.length === 0;
		if (ok) return { rel, ok, errors: [] };
		if (r.killed) own.push(`godot check timed out after ${CHECK_TIMEOUT_MS / 1000}s`);
		if (own.length === 0) own.push(verdict.get(rel) === undefined ? "no result from godot harness" : "failed to load (see godot output)");
		return { rel, ok, errors: [...new Set(own)] };
	});
}

/** Attach each error to the file named by the `at: GDScript::reload (res://file:line)` line that follows it. */
export function attributeErrors(output: string): Map<string, string[]> {
	const byFile = new Map<string, string[]>();
	let pending: string[] = [];
	for (const raw of output.split("\n")) {
		const line = raw.trim();
		if (line.startsWith("SCRIPT ERROR")) {
			pending.push(line);
			continue;
		}
		const at = /^at: GDScript::reload \(res:\/\/([^:)]+)/.exec(line);
		if (at && pending.length) {
			const list = byFile.get(at[1]) ?? [];
			list.push(...pending.map((p) => p.replace(/^SCRIPT ERROR: /, "")), line.replace(/^at: /, "at "));
			byFile.set(at[1], list);
			pending = [];
		}
	}
	return byFile;
}

function formatChecks(results: CheckResult[]): string {
	return results
		.map((r) => (r.ok ? `OK   ${r.rel}` : `FAIL ${r.rel}\n${r.errors.map((e) => `  ${e}`).join("\n")}`))
		.join("\n");
}

const GDTEST_OK = /^GDTEST_OK(?:[ \t]+(\S+))?/;
const GDTEST_FAIL = /^GDTEST_FAIL(?:[ \t]+(\S+))?(?:[ \t]+(.*))?$/;

async function changedGdFiles(pi: ExtensionAPI, root: string): Promise<string[]> {
	const tracked = await pi.exec("git", ["diff", "--name-only", "HEAD", "--", "*.gd"], { cwd: root });
	const untracked = await pi.exec("git", ["ls-files", "-o", "--exclude-standard", "--", "*.gd"], { cwd: root });
	const all = `${tracked.stdout}\n${untracked.stdout}`
		.split("\n")
		.map((s) => s.trim())
		.filter(Boolean);
	return [...new Set(all)];
}

/** Walk a directory and return .gd paths relative to it. Skips hidden dirs and stops at depth 6. */
function walkGdTests(dir: string, depth = 0): string[] {
	if (depth > 6) return [];
	const out: string[] = [];
	if (!existsSync(dir)) return out;
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		if (e.name.startsWith(".")) continue;
		const p = join(dir, e.name);
		if (e.isDirectory()) out.push(...walkGdTests(p, depth + 1));
		else if (e.name.endsWith(".gd")) out.push(p);
	}
	return out;
}

const notInProject = (cwd: string) => ({
	content: [{ type: "text" as const, text: `No project.godot found at or above ${cwd}. Godot tools need a Godot project: run pi inside one, or set GODOT_PROJECT=/path/to/project.` }],
	details: undefined,
	isError: true,
});

// Take the first fenced block if any, then the first top-level `func` line and its indented body.
// Trailing prose, extra functions and comments at column 0 are dropped. A column-0 line inside a
// multi-line string (""" or ''') does not end the body. With `expectedName`, the declared name must match.
/** Problems that GDScript would reject, found without a Godot run: bodyless header, non-ASCII operators, space indentation. */
export function lintFunction(text: string): string[] {
	const lines = text.split("\n");
	const problems: string[] = [];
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
	});
	const stripped = lines.map((l) => l.replace(/"[^"]*"|'[^']*'/g, "").replace(/#.*$/, "")).join("\n");
	for (const name of ["clamp", "clampi", "clampf"]) {
		for (const call of findCalls(stripped, name)) {
			if (call.args.length !== 3) problems.push(`line ${call.line} calls ${name}() with ${call.args.length} argument(s); it takes value, low, high`);
		}
	}
	return problems;
}

export function extractFunction(raw: string, expectedName?: string): string {
	let text = raw.replace(/\r\n/g, "\n").trim();
	const fence = /```[a-zA-Z0-9_-]*[ \t]*\n([\s\S]*?)\n?[ \t]*```/.exec(text);
	if (fence) text = fence[1];
	const lines = text.split("\n");
	const idx = lines.findIndex((l) => TOP_FUNC.test(l));
	if (idx < 0) throw new Error("coder output contained no top-level func line");
	const declared = TOP_FUNC.exec(lines[idx])![2];
	if (expectedName !== undefined && declared !== expectedName) {
		throw new Error(`coder output declared func '${declared}' but '${expectedName}' was requested`);
	}
	const out: string[] = [lines[idx]];
	let quote: string | undefined;
	for (let i = idx + 1; i < lines.length; i++) {
		const line = lines[i];
		if (!quote && line.trim() !== "" && !/^[ \t]/.test(line)) break;
		out.push(line);
		for (const m of line.matchAll(/"""|'''/g)) quote = quote === m[0] ? undefined : (quote ?? m[0]);
	}
	while (out.length > 1 && out[out.length - 1].trim() === "") out.pop();
	const problems = lintFunction(out.join("\n"));
	if (problems.length) throw new Error(problems.join("; "));
	return out.join("\n");
}

function walkGd(dir: string, out: string[], depth = 0) {
	if (depth > 8 || out.length > 2000) return;
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		if (e.name.startsWith(".")) continue;
		const p = join(dir, e.name);
		if (e.isDirectory()) walkGd(p, out, depth + 1);
		else if (e.name.endsWith(".gd")) out.push(p);
	}
}

/** Autoload names from project.godot and class_name declarations from scripts, so the coder uses real symbols. */
// Match `Name=...` even when the value is a quoted path with a `*` autoload prefix.
const AUTOLOAD_ENTRY = /^([A-Za-z_]\w*)\s*=\s*(.+)$/;
const AUTOLOAD_PATH = /^"\*?res:\/\/(.+)"$/;
// Capture func signature on its declaration line: name, params, optional return type.
const FUNC_SIG = /^(?:static\s+)?func\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?:->\s*([^{:\n]+?))?\s*:/;

/** Accept a bare name or a pasted signature (`func foo(x: int) -> void:`) and return the bare name. */
export function bareFuncName(arg: string | undefined): string | undefined {
	if (arg === undefined) return undefined;
	const m = /\bfunc\s+([A-Za-z_]\w*)/.exec(arg) ?? /^\s*([A-Za-z_]\w*)\s*$/.exec(arg);
	return m ? m[1] : undefined;
}

function autoloadScripts(root: string): Map<string, string> {
	const map = new Map<string, string>();
	let inAutoload = false;
	let lines: string[];
	try {
		lines = readFileSync(join(root, "project.godot"), "utf8").split(/\r?\n/);
	} catch {
		return map;
	}
	for (const line of lines) {
		if (line.startsWith("[")) {
			inAutoload = line.trim() === "[autoload]";
			continue;
		}
		if (!inAutoload) continue;
		const eq = AUTOLOAD_ENTRY.exec(line);
		if (!eq) continue;
		const pathMatch = AUTOLOAD_PATH.exec(eq[2].trim());
		if (!pathMatch || !pathMatch[1].endsWith(".gd")) continue;
		try {
			map.set(eq[1], readFileSync(join(root, pathMatch[1]), "utf8"));
		} catch {
			// Unreadable autoload script: skip, do not fail the write.
		}
	}
	return map;
}

function funcSignatures(content: string, limit = 20): string[] {
	const sigs: string[] = [];
	const seen = new Set<string>();
	for (const line of content.split(/\r?\n/)) {
		if (sigs.length >= limit) break;
		const m = FUNC_SIG.exec(line);
		if (!m) continue;
		// Keep only the first declaration per name (overrides share a name).
		if (seen.has(m[1])) continue;
		seen.add(m[1]);
		const params = m[2].trim();
		const ret = m[3] ? ` -> ${m[3].trim()}` : "";
		sigs.push(`${m[1]}(${params})${ret}`);
	}
	return sigs;
}

export function projectSymbols(root: string): string {
	const autoloads = autoloadScripts(root);
	const autoloadLines = [...autoloads.entries()].map(([name, src]) => {
		const sigs = funcSignatures(src);
		return sigs.length ? `  ${name}: ${sigs.join(", ")}` : `  ${name}: (no public funcs)`;
	});
	const classes: string[] = [];
	const files: string[] = [];
	walkGd(root, files);
	for (const f of files) {
		try {
			const m = /^class_name\s+([A-Za-z_]\w*)/m.exec(readFileSync(f, "utf8"));
			if (m) classes.push(m[1]);
		} catch {
			// Unreadable script: skip it.
		}
	}
	const head = autoloads.size
		? `Autoloads (global names): ${[...autoloads.keys()].join(", ")}\n${autoloadLines.join("\n")}`
		: `Autoloads (global names): (none)`;
	return `${head}\nclass_name types: ${classes.slice(0, 200).join(", ") || "(none)"}`;
}

/** Top-level members (var, const, signal, func, enum) of each project class_name that the text mentions. Gives the coder real signatures and fields. */
export function classContext(root: string, text: string, limitPerClass = 30): string {
	const files: string[] = [];
	walkGd(root, files);
	const blocks: string[] = [];
	for (const f of files) {
		let src: string;
		try {
			src = readFileSync(f, "utf8");
		} catch {
			continue;
		}
		const m = /^class_name\s+([A-Za-z_]\w*)/m.exec(src);
		if (!m || !new RegExp(`\\b${m[1]}\\b`).test(text)) continue;
		const members = src.split(/\r?\n/).filter((l) => /^(var|const|signal|enum|func|static func)\b/.test(l)).slice(0, limitPerClass).map((l) => `  ${l.trim().slice(0, 140)}`);
		if (members.length) blocks.push(`${m[1]} (${relative(root, f)}):\n${members.join("\n")}`);
	}
	return blocks.length ? blocks.join("\n") : "(none mentioned)";
}

const CODER_MODEL = process.env.PI_CODER_MODEL || "coder14-godot";
// Design cards cost driver tokens and did not beat plain specs in the 2026-11-14 A/B (/tmp/ab/card), so they are off unless opted in.
const CARDS_ENABLED = process.env.PI_GD_CARDS === "1";
const OLLAMA_URL = "http://localhost:11434/api/chat";
// 32k context; 16k leaves headroom for full-file headers + spec + retry feedback.
const CODER_NUM_CTX = 16384;
const CODER_ATTEMPTS = 2;
// Escalation off (2026-12-14): the coder32-ext retry is disabled. The bench showed no clear quality gain and it runs ~3x slower.
// To re-enable, set ESCALATION_ENABLED to true.
const ESCALATION_ENABLED = false;
const CODER_ESCALATION_MODEL = "coder32-ext";
// Lint-only rejections cost no Godot run, so they get extra tries outside the compile budget.
const CODER_LINT_RETRIES = 2;
const CODER_TIMEOUT_MS = 300_000;

// Tightened to remove the most common failure modes: prose before/after the function,
// markdown fences, stray example functions, and `# comment` lines that escape the body.
const GODOT_RULES = [
	"  7. Godot 4.7 API: Array has no sorted(), join() or has_method(). Array.sort() sorts in place and returns void, so never use its return value. To sort keys: var keys := d.keys(); keys.sort(). To build text from parts, append in a loop with +=.",
	"  8. For bounds, use the bound values: to stop at a minimum use max(value, minimum). clamp(value, low, high) needs real low and high arguments.",
];

const CODER_SYSTEM = [
	"You write exactly ONE top-level GDScript 4.x function.",
	"Output rules (these are mandatory, not suggestions):",
	"  1. Reply with the function only. No prose, no preamble, no postscript, no markdown fences.",
	"  2. Use TAB indentation. Static types on locals and parameters.",
	"  3. Keep the EXACT signature you are given (name, parameter names and types, return type).",
	"  4. Do not emit a second example function, a usage block, or a # comment that explains the function. The user already knows what it does.",
	"  5. Use only names from the Project symbols list, names declared in the file, and built-in Godot names. Call autoloads as written. Do not redeclare or stub them.",
	"  6. If you are unsure, emit a function that compiles against the spec rather than one that demonstrates a clever idea.",
	...GODOT_RULES,
	"Example of CORRECT output (signature will vary):",
	"func take_damage(amount: int) -> void:",
	"\thealth -= amount",
	"\tif health <= 0:",
	"\t\t_on_death()",
].join("\n");

const FILE_SYSTEM = [
	"You write ONE complete GDScript 4.x file.",
	"Output rules (mandatory): reply with the file text only. No prose, no markdown fences.",
	"Use TAB indentation and static types. Start with extends <Base> (add class_name only if the spec asks for one).",
	"Use only names from the Project symbols list, names you declare in the file, and built-in Godot names. Do not invent autoloads.",
	"Each test or function the spec asks for must be a complete, working body. No stubs, no placeholders.",
	...GODOT_RULES,
].join("\n");

function stripFences(raw: string): string {
	return raw.replace(/^\s*```[a-zA-Z]*\s*\n/, "").replace(/\n\s*```\s*$/, "");
}

let sessionId: string | undefined;

function logRoute(entry: Record<string, unknown>) {
	try {
		const dir = process.env.PI_AGENT_LOG_DIR || join(homedir(), ".pi", "agent", "logs");
		mkdirSync(dir, { recursive: true });
		appendFileSync(join(dir, "local-routing.jsonl"), `${JSON.stringify({ ts: new Date().toISOString(), session: sessionId ?? process.env.PI_SESSION_ID, driver: process.env.PI_MODEL, ...entry })}\n`);
	} catch {
		// Logging must never break a tool call.
	}
}

function logCoderCall(entry: Record<string, unknown>) {
	logRoute({ role: "coder", model: CODER_MODEL, ...entry });
}

function logCoderOutcome(entry: Record<string, unknown>) {
	logCoderCall({ outcome: true, ...entry });
}

async function callCoder(messages: { role: string; content: string }[], signal?: AbortSignal, model = CODER_MODEL): Promise<string> {
	const started = Date.now();
	const timeout = AbortSignal.timeout(CODER_TIMEOUT_MS);
	const res = await fetch(OLLAMA_URL, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			model,
			messages,
			stream: false,
			options: { num_ctx: CODER_NUM_CTX, temperature: 0.2 },
		}),
		signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
	});
	if (!res.ok) throw new Error(`ollama ${res.status}: ${await res.text()}`);
	const body = (await res.json()) as { message?: { content?: string }; prompt_eval_count?: number; eval_count?: number };
	logCoderCall({
		model,
		ms: Date.now() - started,
		promptChars: messages.reduce((n, m) => n + m.content.length, 0),
		outChars: (body.message?.content ?? "").length,
		promptTokens: body.prompt_eval_count,
		evalTokens: body.eval_count,
	});
	return body.message?.content ?? "";
}

/** First "Parse/Compile Error" line plus its "at: file:line" line, or a trimmed prefix when neither matches. */
export function firstErrorPair(text: string): string {
	const lines = text.split("\n");
	const idx = lines.findIndex((l) => /Parse Error|Compile Error|SCRIPT ERROR/.test(l));
	if (idx < 0) return text.trim().split("\n").slice(0, 3).join("\n");
	const out = [lines[idx]];
	const at = lines.slice(idx + 1).find((l) => /^\s*at:/.test(l));
	if (at) out.push(at.trim());
	return out.join("\n");
}

/** Family of a Godot error, so the routing log can count failures by cause. */
export function classifyError(text: string): string {
	if (/Identifier "[^"]+" not declared|Identifier not found/.test(text)) return "undeclared_identifier";
	if (/Function "[^"]+" not found|Cannot find member/.test(text)) return "missing_member";
	if (/Cannot infer the type/.test(text)) return "inferred_type";
	if (/Too many arguments|Too few arguments/.test(text)) return "arity";
	if (/Parse Error|Unexpected|Expected/.test(text)) return "parse";
	if (/Compile Error|SCRIPT ERROR/.test(text)) return "compile_other";
	return "other";
}

/** Name of the identifier Godot reports as undeclared, if any. */
export function missingName(text: string): string | undefined {
	return /Identifier "([^"]+)" not declared/.exec(text)?.[1] ?? /Identifier not found: (\w+)/.exec(text)?.[1];
}

function editDistance(a: string, b: string): number {
	let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
	for (let i = 1; i <= a.length; i++) {
		const cur = [i];
		for (let j = 1; j <= b.length; j++) {
			cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
		}
		prev = cur;
	}
	return prev[b.length];
}

/** Candidates close to a misspelled or wrong name: small edit distance, or a long-enough substring match. */
export function similarNames(name: string, candidates: string[], limit = 6): string[] {
	const target = name.toLowerCase();
	const scored = [...new Set(candidates)].map((c) => {
		const lower = c.toLowerCase();
		const substring = lower.length >= 4 && (lower.includes(target) || target.includes(lower));
		return { c, d: editDistance(target, lower), substring };
	});
	return scored
		.filter((s) => s.substring || s.d <= Math.max(2, Math.floor(name.length / 3)))
		.sort((x, y) => x.d - y.d)
		.slice(0, limit)
		.map((s) => s.c);
}

/** Names of top-level var, const, signal, enum and func declarations in a file. */
export function declaredNames(content: string): string[] {
	return content
		.split(/\r?\n/)
		.map((l) => /^(?:@\w+(?:\([^)]*\))?\s+)*(?:static\s+)?(?:var|const|signal|enum|func)\s+([A-Za-z_]\w*)/.exec(l)?.[1])
		.filter((n): n is string => n !== undefined);
}

/** Autoload and class_name names, for suggesting replacements for an undeclared identifier. */
export function projectNames(root: string): string[] {
	const files: string[] = [];
	walkGd(root, files);
	const classes = files.flatMap((f) => {
		try {
			const m = /^class_name\s+([A-Za-z_]\w*)/m.exec(readFileSync(f, "utf8"));
			return m ? [m[1]] : [];
		} catch {
			return [];
		}
	});
	return [...autoloadScripts(root).keys(), ...classes];
}

/** Extra guidance for an undeclared identifier: the closest known names, or a reminder where names can come from. */
export function missingHint(errorText: string, candidates: string[]): string {
	const name = missingName(errorText);
	if (!name) return "";
	const close = similarNames(name, candidates);
	return close.length
		? `\n"${name}" is not declared. Close known names: ${close.join(", ")}.`
		: `\n"${name}" is not declared in this file, the autoloads, or the project classes. Use a name from the Project symbols list or declare it in the file.`;
}

/** SceneTree scripts are not Nodes, so a bare add_child() fails to compile; the fix is root.add_child(). */
export function sceneTreeHint(errorText: string, fileText: string): string {
	if (!/^extends\s+SceneTree\b/m.test(fileText)) return "";
	const name = /Function "(add_child|remove_child)\(\)" not found/.exec(errorText)?.[1];
	return name ? `\n${name}() is not a SceneTree method. This script extends SceneTree, so call root.${name}(...).` : "";
}

/** Top-level var, const, signal and enum declarations of a file. Functions are left to the full file or the nearby list. */
export interface DesignCard {
	signature: string;
	names?: string[];
	steps: string[];
	avoid?: string[];
}

export function cardBlock(card: DesignCard): string {
	return [
		"Design card (the steps are the required behavior):",
		`Signature: ${card.signature.trim()}`,
		card.names?.length ? `Names you may use (spelled exactly): ${card.names.join(", ")}` : "",
		"Steps:",
		...card.steps.map((step, i) => `${i + 1}. ${step}`),
		card.avoid?.length ? `Avoid:\n${card.avoid.map((a) => `- ${a}`).join("\n")}` : "",
	]
		.filter(Boolean)
		.join("\n");
}

export function fileMembers(content: string, limit = 150): string[] {
	return content
		.split(/\r?\n/)
		.filter((l) => /^(@\w+\s+)*(var|const|signal|enum)\b/.test(l))
		.slice(0, limit)
		.map((l) => `  ${l.trim().slice(0, 120)}`);
}

function textOf(result: { content: { type: string; text?: string }[]; isError?: boolean }): string {
	return result.content.map((c) => c.text ?? "").join("\n");
}

/** Logs every Haiku-facing gd_* call (tool, size, mode, ms, ok) without touching the tool's behaviour. */
function withCallLog(api: ExtensionAPI): ExtensionAPI {
	const registerTool = (tool: any) =>
		api.registerTool({
			...tool,
			execute: async (...args: any[]) => {
				const params = (args[1] ?? {}) as Record<string, any>;
				const started = Date.now();
				let result: any;
				try {
					result = await tool.execute(...args);
					return result;
				} finally {
					logRoute({
						role: "call",
						tool: tool.name,
						file: params.file ?? params.script ?? (Array.isArray(params.files) ? params.files.join(",") : undefined),
						func: params.func_name ?? params.after_func ?? params.after_var,
						mode: params.spec !== undefined ? "spec" : params.source !== undefined ? "source" : undefined,
						stateful: params.stateful,
						specChars: params.spec?.length,
						sourceChars: params.source?.length,
						ms: Date.now() - started,
						ok: result ? !result.isError : false,
					});
				}
			},
		});
	return new Proxy(api, {
		get: (target, key, receiver) => (key === "registerTool" ? registerTool : Reflect.get(target, key, receiver)),
	});
}

export default function (realPi: ExtensionAPI) {
	const coderFailedFuncs = new Set<string>();
	realPi.on("session_start", (_event, ctx) => {
		sessionId = ctx.sessionManager.getSessionId();
		coderFailedFuncs.clear();
	});
	const pi = withCallLog(realPi);
	const listTool = {
		name: "gd_list_funcs",
		label: "GDScript outline",
		description:
			"List a .gd file's header (extends/class_name), top-level members (var/const/signal/enum), and top-level function signatures with line ranges. Use this before gd_read_func, gd_write_func, or gd_patch_func.",
		parameters: Type.Object({
			file: Type.String({ description: "Project-relative path, e.g. scripts/main_menu.gd" }),
		}),
		async execute(_id: string, params: { file: string }, _signal: unknown, _onUpdate: unknown, ctx: { cwd: string }) {
			const root = projectRootFrom(ctx.cwd);
			if (!root) return notInProject(ctx.cwd);
			const { abs, rel } = resolveGdFile(root, params.file);
			const content = await readFile(abs, "utf8");
			const lines = content.split(/\r?\n/);
			const funcs = listFuncs(lines);
			const headerLines = lines.filter((l) => /^(extends|class_name)\b/.test(l)).map((l) => l.trim());
			const members = fileMembers(content, 100);
			const funcText = funcs.length
				? funcs.map((f) => `${lines[f.start].trim()}  # lines ${f.start + 1}-${f.end}`).join("\n")
				: "(no top-level functions)";
			const sections = [
				rel,
				headerLines.length ? headerLines.join("\n") : "",
				members.length ? `Members:\n${members.join("\n")}` : "",
				`Functions:\n${funcText}`,
			].filter(Boolean);
			return { content: [{ type: "text" as const, text: sections.join("\n") }], details: undefined };
		},
	};
	pi.registerTool(listTool as any);

	const readFuncTool = {
		name: "gd_read_func",
		label: "Read GDScript function",
		description: "Read the exact source lines of one top-level function in a .gd file with 1-based line numbers.",
		parameters: Type.Object({
			file: Type.String({ description: "Project-relative path, e.g. scripts/main_menu.gd" }),
			func_name: Type.String({ description: "Bare name of the top-level function to read" }),
		}),
		async execute(_id: string, params: { file: string; func_name: string }, _s: unknown, _u: unknown, ctx: { cwd: string }) {
			const root = projectRootFrom(ctx.cwd);
			if (!root) return notInProject(ctx.cwd);
			const { abs, rel } = resolveGdFile(root, params.file);
			const lines = (await readFile(abs, "utf8")).split(/\r?\n/);
			const spans = listFuncs(lines);
			const span = spans.find((f) => f.name === params.func_name);
			if (!span) {
				const names = spans.map((f) => f.name).join(", ") || "(none)";
				return fail(`func '${params.func_name}' not found in ${rel}. Functions: ${names}`);
			}
			const body = lines.slice(span.start, span.end).map((l, i) => `${span.start + i + 1}: ${l}`).join("\n");
			return { content: [{ type: "text" as const, text: `${rel} (${span.start + 1}-${span.end})\n${body}` }], details: undefined };
		},
	};
	pi.registerTool(readFuncTool as any);

	function changedLineCount(oldLines: string[], newLines: string[]): number {
		const counts = new Map<string, number>();
		for (const l of oldLines) {
			const k = l.trim();
			if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
		}
		let added = 0;
		for (const l of newLines) {
			const k = l.trim();
			if (!k) continue;
			const c = counts.get(k) ?? 0;
			if (c > 0) counts.set(k, c - 1);
			else added++;
		}
		let removed = 0;
		for (const c of counts.values()) removed += c;
		return Math.max(added, removed);
	}

	const patchTool = {
		name: "gd_patch_func",
		label: "Patch GDScript function (direct source fallback)",
		description:
			"Fallback tool to replace or insert ONE top-level function using exact tab-indented GDScript source, then compile-check (reverts on failure). In hybrid mode (local coder on), use gd_write_func by default for ALL function writes and rewrites; gd_patch_func is only allowed for tiny surgical edits (<=5 changed lines) or as a fallback after gd_write_func fails on that function. In /mode cloud, unrestricted.",
		parameters: Type.Object({
			file: Type.String({ description: "Project-relative path, e.g. scripts/main_menu.gd" }),
			source: Type.String({ description: "Complete function text, tab-indented, starting with the func line." }),
			stateful: Type.Optional(Type.Boolean({ description: "Required in hybrid mode to confirm a surgical edit or coder fallback." })),
			func_name: Type.Optional(Type.String({ description: "Bare name of an existing function to replace. Omit to insert a new function." })),
			after_func: Type.Optional(Type.String({ description: "Insert after this existing function (only when func_name is omitted)." })),
			allow_shrink: Type.Optional(Type.Boolean({ description: "Set true only if you intentionally shrink a 20+ line function by more than 50%." })),
		}),
		async execute(_id: string, params: { file: string; source: string; stateful?: boolean; func_name?: string; after_func?: string; allow_shrink?: boolean }, _s: unknown, _u: unknown, ctx: { cwd: string }): Promise<any> {
			const internalCoderCall = _id === "gd-write";
			let coderOn = true;
			try {
				const autoPath = join(homedir(), ".pi", "agent", "local-auto.json");
				if (existsSync(autoPath)) coderOn = JSON.parse(readFileSync(autoPath, "utf8")).coder !== false;
			} catch {
				coderOn = true;
			}
			if (!internalCoderCall && coderOn && params.stateful !== true) {
				return fail("In hybrid mode, use gd_write_func (local coder) by default. gd_patch_func requires stateful: true and is limited to <=5-line surgical tweaks or fallback after gd_write_func fails.");
			}
			const root = projectRootFrom(ctx.cwd);
			if (!root) return notInProject(ctx.cwd);
			const { abs, rel } = resolveGdFile(root, params.file);
			logRoute({ role: "source", tool: "gd_patch_func", file: params.file, func: params.func_name ?? params.after_func });
			return withFileMutationQueue(abs, async () => {
				const original = await readFile(abs, "utf8");
				const eol = detectEol(original);
				const lines = original.split(/\r?\n/);
				const spans = listFuncs(lines);
				let next: string[];
				let summary: string;
				if (params.func_name) {
					const span = spans.find((f) => f.name === params.func_name);
					if (!span) {
						const names = spans.map((f) => f.name).join(", ") || "(none)";
						return fail(`func '${params.func_name}' not found in ${rel}. Functions: ${names}`);
					}
					let newLines: string[];
					try {
						newLines = normalizeFuncSource(params.source, params.func_name, usesTabs(lines));
					} catch (e) {
						return fail((e as Error).message);
					}
					const oldSlice = lines.slice(span.start, span.end);
					const oldLen = oldSlice.length;
					if (oldLen >= 20 && newLines.length < Math.floor(oldLen * 0.5) && params.allow_shrink !== true) {
						return fail(`Refused: replacement for '${params.func_name}' shrinks it from ${oldLen} lines to ${newLines.length} lines (>50% shorter). Read the full function with gd_read_func first to avoid accidental truncation, or pass allow_shrink: true if intentional.`);
					}
					if (!internalCoderCall && coderOn && !coderFailedFuncs.has(`${rel}::${params.func_name}`)) {
						const diffLines = changedLineCount(oldSlice, newLines);
						if (diffLines > 5 && params.allow_shrink !== true) {
							return fail(`Refused in hybrid mode: rewriting '${params.func_name}' changes ${diffLines} lines (>5). Delegate this to gd_write_func so the local coder writes it; gd_patch_func is reserved for <=5-line surgical tweaks or fallback after gd_write_func fails.`);
						}
					}
					next = [...lines.slice(0, span.start), ...newLines, ...lines.slice(span.end)];
					summary = `Replaced func ${params.func_name} in ${rel} (lines ${span.start + 1}-${span.end} -> ${span.start + 1}-${span.start + newLines.length}). Compile check: OK`;
				} else {
					let newLines: string[];
					let declaredName = "";
					try {
						const nameMatch = /^(?:static\s+)?func\s+([A-Za-z_]\w*)/.exec(params.source.trimStart());
						declaredName = nameMatch?.[1] ?? "";
						if (declaredName && spans.some((f) => f.name === declaredName)) {
							return fail(`func '${declaredName}' already exists in ${rel}; pass func_name to replace it`);
						}
						newLines = normalizeFuncSource(params.source, undefined, usesTabs(lines));
					} catch (e) {
						return fail((e as Error).message);
					}
					if (!internalCoderCall && coderOn && newLines.length > 5 && !coderFailedFuncs.has(`${rel}::*`) && !coderFailedFuncs.has(`${rel}::${declaredName}`)) {
						return fail(`Refused in hybrid mode: inserting '${declaredName || "new func"}' (${newLines.length} lines > 5) must be delegated to gd_write_func so the local coder writes it. gd_patch_func is only for <=5-line helpers or fallback after gd_write_func fails.`);
					}
					if (params.after_func) {
						const anchor = spans.find((f) => f.name === params.after_func);
						if (!anchor) return fail(`after_func '${params.after_func}' not found in ${rel}`);
						next = [...lines.slice(0, anchor.end), "", ...newLines, ...lines.slice(anchor.end)];
					} else {
						const body = [...lines];
						while (body.length && body[body.length - 1].trim() === "") body.pop();
						next = [...body, "", "", ...newLines, ""];
					}
					summary = `Inserted func into ${rel}. Compile check: OK`;
				}
				await writeFile(abs, next.join(eol), "utf8");
				const [check] = await checkScripts(pi, root, [rel]);
				if (!check.ok) {
					await writeFile(abs, original, "utf8");
					return fail(`compile failed, change reverted:\n${check.errors.join("\n")}`);
				}
				return { content: [{ type: "text" as const, text: summary }], details: undefined };
			});
		},
	};
	pi.registerTool(patchTool as any);

	const deleteFuncTool = {
		name: "gd_delete_func",
		label: "Delete GDScript function",
		description: "Remove one top-level function from a .gd file and compile-check. Reverted automatically if it fails to compile.",
		parameters: Type.Object({
			file: Type.String({ description: "Project-relative path, e.g. scripts/main_menu.gd" }),
			func_name: Type.String({ description: "Bare name of the top-level function to delete" }),
		}),
		async execute(_id: string, params: { file: string; func_name: string }, _s: unknown, _u: unknown, ctx: { cwd: string }) {
			const root = projectRootFrom(ctx.cwd);
			if (!root) return notInProject(ctx.cwd);
			const { abs, rel } = resolveGdFile(root, params.file);
			return withFileMutationQueue(abs, async () => {
				const original = await readFile(abs, "utf8");
				const eol = detectEol(original);
				const lines = original.split(/\r?\n/);
				const spans = listFuncs(lines);
				const span = spans.find((f) => f.name === params.func_name);
				if (!span) {
					const names = spans.map((f) => f.name).join(", ") || "(none)";
					return fail(`func '${params.func_name}' not found in ${rel}. Functions: ${names}`);
				}
				let end = span.end;
				while (end < lines.length && lines[end].trim() === "") end++;
				const next = [...lines.slice(0, span.start), ...lines.slice(end)];
				await writeFile(abs, next.join(eol), "utf8");
				const [check] = await checkScripts(pi, root, [rel]);
				if (!check.ok) {
					await writeFile(abs, original, "utf8");
					return fail(`compile failed, change reverted:\n${check.errors.join("\n")}`);
				}
				return {
					content: [{ type: "text" as const, text: `Deleted func ${params.func_name} from ${rel} (was lines ${span.start + 1}-${span.end}). Compile check: OK` }],
					details: undefined,
				};
			});
		},
	};
	pi.registerTool(deleteFuncTool as any);

	const changeSigTool = {
		name: "gd_change_signature",
		label: "Change GDScript function signature",
		description:
			"Change one function's parameter list and update its call sites in one step. `params` is the new list inside the parentheses, e.g. \"pos: Vector2, drop: bool\". Every project call of the function is checked by argument count against the new list. Pass `call_edits` for each call that does not fit: {file, line, args}, where args is the new argument text for the call on that line. Then all touched files are compile-checked. Any failure reverts every file.",
		parameters: Type.Object({
			file: Type.String({ description: "Project-relative path of the file that defines the function" }),
			func_name: Type.String({ description: "Name of the existing function" }),
			params: Type.String({ description: "New parameter list, without the parentheses" }),
			call_edits: Type.Optional(
				Type.Array(
					Type.Object({
						file: Type.String({ description: "Project-relative path of the file with the call" }),
						line: Type.Number({ description: "1-based line of the call" }),
						args: Type.String({ description: "New argument text for the call, without the parentheses" }),
					}),
				),
			),
		}),
		async execute(
			_id: string,
			params: { file: string; func_name: string; params: string; call_edits?: { file: string; line: number; args: string }[] },
			_s: unknown,
			_u: unknown,
			ctx: { cwd: string },
		): Promise<any> {
			const root = projectRootFrom(ctx.cwd);
			if (!root) return notInProject(ctx.cwd);
			const def = resolveGdFile(root, params.file);
			logRoute({ role: "source", tool: "gd_change_signature", file: params.file, func: params.func_name });
			return withFileMutationQueue(def.abs, async () => {
				const files = new Map<string, { abs: string; original: string; eol: string; text: string }>();
				const load = async (rel: string, abs: string) => {
					if (!files.has(rel)) {
						const original = await readFile(abs, "utf8");
						files.set(rel, { abs, original, eol: detectEol(original), text: original.replace(/\r\n/g, "\n") });
					}
					return files.get(rel)!;
				};
				const defRe = new RegExp(`^(static\\s+)?func\\s+${params.func_name}\\s*\\(`, "m");
				const defFile = await load(def.rel, def.abs);
				const defMatch = defRe.exec(defFile.text);
				if (!defMatch) return fail(`func '${params.func_name}' not found in ${def.rel}`);
				const arity = paramArity(params.params);

				const all: string[] = [];
				walkGd(root, all);
				const callers = new Map<string, number>();
				for (const abs of all) {
					const rel = relative(root, abs);
					const f = await load(rel, abs);
					const n = findCalls(f.text, params.func_name).length;
					if (n > 0) callers.set(rel, n);
				}

				for (const edit of params.call_edits ?? []) {
					const { abs, rel } = resolveGdFile(root, edit.file);
					const f = await load(rel, abs);
					const onLine = findCalls(f.text, params.func_name).filter((c) => c.line === edit.line);
					if (onLine.length !== 1) return fail(`call_edits: expected one call of ${params.func_name} on ${rel}:${edit.line}, found ${onLine.length}`);
					const c = onLine[0];
					f.text = f.text.slice(0, c.open + 1) + edit.args + f.text.slice(c.close);
				}

				const m2 = new RegExp(defRe.source, "m").exec(defFile.text)!;
				const open = m2.index + m2[0].length - 1;
				const close = matchParen(defFile.text, open);
				defFile.text = defFile.text.slice(0, open + 1) + params.params + defFile.text.slice(close);

				const bad: string[] = [];
				const touched = new Set<string>([def.rel]);
				for (const rel of callers.keys()) {
					const f = files.get(rel)!;
					for (const c of findCalls(f.text, params.func_name)) {
						const n = c.args.length;
						if (n < arity.required || n > arity.total) bad.push(`${rel}:${c.line} passes ${n}, new list takes ${arity.required}-${arity.total}`);
					}
					touched.add(rel);
				}
				if (bad.length) return fail(`call sites do not fit the new signature, nothing changed:\n${bad.join("\n")}\nPass call_edits for each one.`);

				const changed = [...files.entries()].filter(([, f]) => f.text.replace(/\n/g, f.eol) !== f.original);
				for (const [, f] of changed) await writeFile(f.abs, f.text.replace(/\n/g, f.eol), "utf8");
				const checked = await checkScripts(pi, root, [...touched]);
				const failed = checked.filter((c) => !c.ok);
				if (failed.length) {
					for (const [, f] of changed) await writeFile(f.abs, f.original, "utf8");
					return fail(`compile failed, change reverted:\n${failed.flatMap((c) => c.errors.map((e) => `${c.rel}: ${e}`)).join("\n")}`);
				}
				return {
					content: [
						{
							type: "text" as const,
							text: `Changed ${params.func_name} in ${def.rel} to (${params.params}). Call sites checked: ${[...callers.values()].reduce((a, b) => a + b, 0)} in ${callers.size} file(s). Changed files: ${changed.map(([r]) => r).join(", ")}. Compile check: OK`,
						},
					],
					details: undefined,
				};
			});
		},
	};
	pi.registerTool(changeSigTool as any);

	pi.registerTool({
		name: "gd_new_script",
		label: "Create GDScript file",
		description:
			"Create a brand-new .gd file in a Godot project. Pass source (full text) for exact code, or spec (plain language) and the local coder writes the whole file, compile-checked with retries. Fails if the file already exists. A file that does not compile is deleted again.",
		parameters: Type.Object({
			file: Type.String({ description: "Project-relative path for the new script, e.g. scripts/ui/hud.gd" }),
			source: Type.Optional(Type.String({ description: "Complete script source, tab-indented. Pass this or spec, not both." })),
			spec: Type.Optional(Type.String({ description: "Plain-language description of the whole file: base class, members, and what each function or test checks. The local coder writes it." })),
		}),
		async execute(_id, params, signal, _u, ctx) {
			const root = projectRootFrom(ctx.cwd);
			if (!root) return notInProject(ctx.cwd);
			const { abs, rel } = resolveGdFile(root, params.file);
			if (existsSync(abs)) return fail(`${rel} already exists; edit it with gd_write_func, gd_patch_func, gd_insert_var, or gd_edit_var`);
			if ((params.source === undefined) === (params.spec === undefined)) return fail("pass exactly one of source (full text) or spec (the local coder writes the file).");
			const writeAndCheck = async (text: string) => {
				await mkdir(dirname(abs), { recursive: true });
				await writeFile(abs, text, "utf8");
				const [check] = await checkScripts(pi, root, [rel]);
				return check;
			};
			if (params.source !== undefined) {
				const check = await writeAndCheck(params.source.endsWith("\n") ? params.source : `${params.source}\n`);
				if (!check.ok) {
					await unlink(abs);
					return fail(`compile failed, file removed:\n${check.errors.join("\n")}`);
				}
				return { content: [{ type: "text" as const, text: `Created ${rel}. Compile check: OK` }], details: undefined };
			}
			const spec = params.spec ?? "";
			if (spec.trim().length < 20) return fail("spec is too short. Describe the base class, the members, and what each function or test checks.");
			const symbols = projectSymbols(root);
			const members = classContext(root, spec);
			const errorClasses: string[] = [];
			let feedback = "";
			let lastErrors: string[] = [];
			for (let attempt = 1; attempt <= CODER_ATTEMPTS; attempt++) {
				const user = [
					`File: ${rel}`,
					`Project symbols (use these names as written; do not invent others):\n${symbols}`,
					`Members of project classes the spec mentions (match these signatures and fields exactly):\n${members}`,
					`Spec: ${spec}`,
					feedback,
				].filter(Boolean).join("\n\n");
				let raw: string;
				try {
					if (ctx.hasUI) ctx.ui.notify(`Coder attempt ${attempt}/${CODER_ATTEMPTS} for ${rel}\u2026`, "info");
					raw = await callCoder([
						{ role: "system", content: FILE_SYSTEM },
						{ role: "user", content: user },
					], signal);
				} catch (e) {
					return fail(`coder call failed: ${(e as Error).message}`);
				}
				const text = stripFences(raw).trim();
				if (!text) {
					lastErrors = ["empty output"];
					feedback = "Your previous output was empty. Reply with the whole file.";
					continue;
				}
				const check = await writeAndCheck(`${text}\n`);
				if (check.ok) {
					logCoderOutcome({ tool: "gd_new_script", file: rel, ok: true, attempts: attempt, errors: errorClasses });
					return { content: [{ type: "text" as const, text: `Coder wrote ${rel} (attempt ${attempt}). Compile check: OK` }], details: undefined };
				}
				lastErrors = check.errors;
				errorClasses.push(classifyError(check.errors.join("\n")));
				const hint = missingHint(check.errors.join("\n"), projectNames(root));
				feedback = `Your previous file failed to compile:\n${firstErrorPair(check.errors.join("\n"))}${hint}\nFix it and reply with the whole file.`;
			}
			await unlink(abs);
			logCoderOutcome({ tool: "gd_new_script", file: rel, ok: false, attempts: CODER_ATTEMPTS, errors: errorClasses });
			return fail(`coder could not produce a compiling file after ${CODER_ATTEMPTS} attempts, file removed. Last error:\n${lastErrors.join("\n")}`);
		},
	} as any);

	pi.registerTool({
		name: "gd_insert_var",
		label: "Insert GDScript class variable",
		description:
			"Insert one class-level declaration (var, const, or an @export/@onready var) into a .gd file. Placed after after_var if given, otherwise after the last class-level declaration above the first function. Fails if the name already exists. Reverted automatically if it fails to compile.",
		parameters: Type.Object({
			file: Type.String({ description: "Project-relative path, e.g. scripts/main_menu.gd" }),
			source: Type.String({ description: "One declaration line at column 0, e.g. var _pairs: Array[Dictionary] = []" }),
			after_var: Type.Optional(Type.String({ description: "Bare name of an existing class variable or constant to insert after" })),
		}),
		async execute(_id, params, _s, _u, ctx) {
			const root = projectRootFrom(ctx.cwd);
			if (!root) return notInProject(ctx.cwd);
			const { abs, rel } = resolveGdFile(root, params.file);
			const decl = params.source.replace(/\r?\n+$/, "");
			const declRe = /^((?:@\w+(?:\([^)]*\))?\s+)*)(var|const)\s+([A-Za-z_]\w*)\b/;
			const m = declRe.exec(decl);
			if (!m || decl.includes("\n") || /\bfunc\b/.test(decl)) {
				return fail("source must be one class-level declaration line, e.g. var _pairs: Array[Dictionary] = []");
			}
			const name = m[3];
			return withFileMutationQueue(abs, async () => {
				const original = await readFile(abs, "utf8");
				const eol = detectEol(original);
				const lines = original.split(/\r?\n/);
				const spans = listFuncs(lines);
				const firstFunc = spans.length ? spans[0].start : lines.length;
				const topDecl = /^(?:@\w+(?:\([^)]*\))?\s+)*(var|const|signal|enum)\s+([A-Za-z_]\w*)/;
				if (lines.some((l) => topDecl.exec(l)?.[2] === name)) {
					return fail(`'${name}' is already declared in ${rel}`);
				}
				let at = -1;
				if (params.after_var) {
					const idx = lines.findIndex((l) => topDecl.exec(l)?.[2] === params.after_var);
					if (idx < 0) return fail(`after_var '${params.after_var}' not found in ${rel}`);
					at = idx + 1;
				} else {
					for (let i = 0; i < firstFunc; i++) {
						if (/^(@|var |const |signal |enum |extends |class_name )/.test(lines[i])) at = i + 1;
					}
					if (at < 0) at = 0;
				}
				const next = [...lines.slice(0, at), decl, ...lines.slice(at)];
				await writeFile(abs, next.join(eol), "utf8");
				const [check] = await checkScripts(pi, root, [rel]);
				if (!check.ok) {
					await writeFile(abs, original, "utf8");
					return fail(`compile failed, change reverted:\n${check.errors.join("\n")}`);
				}
				return {
					content: [{ type: "text" as const, text: `Inserted '${name}' into ${rel} at line ${at + 1}. Compile check: OK` }],
					details: undefined,
				};
			});
		},
	} as any);

	pi.registerTool({
		name: "gd_edit_var",
		label: "Edit or delete GDScript class member",
		description:
			"Replace or delete one class-level declaration (var, const, signal, enum) in a .gd file. Pass source to replace the line, or omit source to delete it. Reverted automatically if it fails to compile.",
		parameters: Type.Object({
			file: Type.String({ description: "Project-relative path, e.g. scripts/main_menu.gd" }),
			name: Type.String({ description: "Bare name of the existing class-level var, const, signal, or enum" }),
			source: Type.Optional(Type.String({ description: "Replacement declaration line at column 0. Omit to delete the declaration." })),
		}),
		async execute(_id, params, _s, _u, ctx) {
			const root = projectRootFrom(ctx.cwd);
			if (!root) return notInProject(ctx.cwd);
			const { abs, rel } = resolveGdFile(root, params.file);
			const topDecl = /^(?:@\w+(?:\([^)]*\))?\s+)*(var|const|signal|enum)\s+([A-Za-z_]\w*)\b/;
			let decl: string | undefined;
			if (params.source !== undefined) {
				decl = params.source.replace(/\r?\n+$/, "");
				if (!topDecl.test(decl) || decl.includes("\n") || /\bfunc\b/.test(decl)) {
					return fail("source must be one class-level declaration line (var, const, signal, or enum)");
				}
			}
			return withFileMutationQueue(abs, async () => {
				const original = await readFile(abs, "utf8");
				const eol = detectEol(original);
				const lines = original.split(/\r?\n/);
				const idx = lines.findIndex((l) => topDecl.exec(l)?.[2] === params.name);
				if (idx < 0) return fail(`'${params.name}' not found as a class-level declaration in ${rel}`);
				const next = decl !== undefined
					? [...lines.slice(0, idx), decl, ...lines.slice(idx + 1)]
					: [...lines.slice(0, idx), ...lines.slice(idx + 1)];
				await writeFile(abs, next.join(eol), "utf8");
				const [check] = await checkScripts(pi, root, [rel]);
				if (!check.ok) {
					await writeFile(abs, original, "utf8");
					return fail(`compile failed, change reverted:\n${check.errors.join("\n")}`);
				}
				const action = decl !== undefined ? `Updated '${params.name}' in ${rel} at line ${idx + 1}` : `Deleted '${params.name}' from ${rel} (was line ${idx + 1})`;
				return { content: [{ type: "text" as const, text: `${action}. Compile check: OK` }], details: undefined };
			});
		},
	} as any);

	const writeTool = {
		name: "gd_write_func",
		label: "Write GDScript function (coder)",
		description:
			"DEFAULT tool for writing or updating ANY GDScript function (both pure AND stateful) with the local coder, then compile-checking it. The parent model plans/reviews and delegates function bodies here. Pass file and a clear spec (behavior, inputs, return value, signals/state/nodes touched). Pass func_name (bare name) to rewrite an existing function; omit it to add a new one (optionally with after_func). Example: {\"file\":\"scripts/player.gd\",\"func_name\":\"take_damage\",\"spec\":\"Subtract amount from health, clamp health to 0, emit died signal and call _on_death() when health reaches 0.\"}. Reverted automatically if it fails to compile. In a SceneTree test, reach an autoload with root.get_node_or_null(\"/root/Name\"), never by its bare name." + (CARDS_ENABLED ? " Optional card: a design you write (exact signature, member names to use, ordered steps, pitfalls to avoid). The coder fills in the body from it, so give steps, not code." : ""),
		parameters: Type.Object({
			file: Type.String({ description: "Project-relative path, e.g. scripts/main_menu.gd" }),
			func_name: Type.Optional(Type.String({ description: "Bare name of an existing function to rewrite, e.g. take_damage (not the signature)" })),
			after_func: Type.Optional(Type.String({ description: "Bare name of the function to insert after, e.g. _ready (not the signature)" })),
			spec: Type.String({ description: "Plain-language behavior, inputs, return value, and any autoload or node used. At least one sentence." }),
			...(CARDS_ENABLED ? { card: Type.Optional(Type.Object({
				signature: Type.String({ description: "Exact func line, e.g. func damage(amount: float) -> bool" }),
				names: Type.Optional(Type.Array(Type.String(), { description: "Members, functions and autoloads the body may use, spelled exactly as declared" })),
				steps: Type.Array(Type.String(), { description: "Ordered behavior, one step per item, in plain language" }),
				avoid: Type.Optional(Type.Array(Type.String(), { description: "Pitfalls for this function" })),
			})) } : {}),
		}),
		async execute(_id, params, signal, _onUpdate, ctx) {
			const root = projectRootFrom(ctx.cwd);
			if (!root) return notInProject(ctx.cwd);
			const { abs, rel } = resolveGdFile(root, params.file);
			if (params.spec.trim().length < 20) {
				return fail("spec is too short. Say what the function does, its inputs and return value, and any autoload or node it uses.");
			}
			const explicitName = bareFuncName(params.func_name);
			if (params.func_name !== undefined && !explicitName) return fail(`func_name must be a bare name like take_damage, got: ${params.func_name}`);
			const afterName = bareFuncName(params.after_func);
			if (params.after_func !== undefined && !afterName) return fail(`after_func must be a bare name like _ready, got: ${params.after_func}`);

			const original = await readFile(abs, "utf8");
			const lines = original.split(/\r?\n/);
			const spans = listFuncs(lines);
			const names = spans.map((f) => f.name).join(", ") || "(none)";
			const target = explicitName ? spans.find((f) => f.name === explicitName) : undefined;
			if (explicitName && !target) return fail(`func '${explicitName}' not found in ${rel}. Functions: ${names}`);
			if (!explicitName && afterName && !spans.some((f) => f.name === afterName)) {
				return fail(`after_func '${afterName}' not found in ${rel}. Functions: ${names}`);
			}
			const card = CARDS_ENABLED ? params.card : undefined;
			const cardName = card ? /^\s*(?:static\s+)?func\s+([A-Za-z_]\w*)\s*\(/.exec(card.signature)?.[1] : undefined;
			if (card && !cardName) return fail(`card signature must be a func line like func damage(amount: float) -> bool, got: ${card.signature}`);
			if (card && explicitName && cardName !== explicitName) return fail(`card signature declares '${cardName}' but func_name is '${explicitName}'.`);
			if (card && card.steps.length === 0) return fail("card needs at least one step.");

			// Refuse before spending coder attempts when the file is already broken: otherwise the coder is
			// blamed for damage it did not cause and cannot recover (incident 2026-10-21, game.gd).
			// Skip the baseline launch if this exact file mtime already passed checkScripts.
			const currentMtime = existsSync(abs) ? statSync(abs).mtimeMs : -1;
			if (goodScriptMtime.get(abs) !== currentMtime) {
				const [baseline] = await checkScripts(pi, root, [rel]);
				if (!baseline.ok) {
					const foreign = foreignSources(baseline.errors, rel);
					const cause = foreign.length
						? ` The break is in ${foreign.join(", ")}; fix that first, then retry.`
						: "";
					return fail(`${rel} does not compile before any change, so gd_write_func cannot verify a new function.${cause}\n${baseline.errors.join("\n")}`);
				}
			}

			// Small files go in full: most coder failures were undeclared identifiers, which only the full file prevents.
			const FULL_FILE_LINES = 400;
			const header = lines.length <= FULL_FILE_LINES
				? `Full file:\n${lines.join("\n")}`
				: `Header (variables and extends, before the first function):\n${lines.slice(0, spans[0]?.start ?? 80).slice(0, 80).join("\n")}`;
			const current = target ? lines.slice(target.start, target.end).join("\n") : "";
			const nearby = lines.length > FULL_FILE_LINES ? nearbyFuncs(lines, spans, target ?? spans.find((f) => f.name === afterName)) : "";
			const symbols = projectSymbols(root);
			const members = classContext(root, `${header}\n${current}\n${params.spec}`);

			let feedback = "";
			let lastErrors: string[] = [];
			let lintFree = 0;
			const errorClasses: string[] = [];
			const coderModels = ESCALATION_ENABLED ? [...new Set([CODER_MODEL, CODER_ESCALATION_MODEL])] : [CODER_MODEL];
			let attemptsMade = 0;
			for (const coderModel of coderModels) {
				for (let attempt = 1; attempt <= CODER_ATTEMPTS + lintFree; attempt++) {
					attemptsMade++;
					const user = [
						`File: ${rel}`,
						`Project symbols (use these names as written; do not invent others):\n${symbols}`,
						header,
						`Members of project classes used here (match these signatures and fields exactly):\n${members}`,
						`Variables, constants, signals and enums declared at top level in this file:\n${fileMembers(original).join("\n") || "(none)"}`,
						nearby,
						target ? `Replace this existing function (keep its signature):\n${current}` : "Write a new function.",
						`Spec: ${params.spec}`,
						card ? cardBlock(card) : "",
						feedback,
					]
						.filter(Boolean)
						.join("\n\n");

					let raw: string;
					try {
						if (ctx.hasUI) ctx.ui.notify(`Coder attempt ${attempt}/${CODER_ATTEMPTS} for ${rel}\u2026`, "info");
						raw = await callCoder([
							{ role: "system", content: CODER_SYSTEM },
							{ role: "user", content: user },
						], signal, coderModel);
					} catch (e) {
						return fail(`coder call failed: ${(e as Error).message}`);
					}

					let source: string;
					try {
						source = extractFunction(raw, target?.name ?? cardName);
					} catch (e) {
						errorClasses.push("lint");
						if (lintFree < CODER_LINT_RETRIES) lintFree++;
						feedback = `Your previous output was rejected: ${(e as Error).message}. Reply with only the function.`;
						lastErrors = [(e as Error).message];
						continue;
					}

					// If the coder wrote a function whose name already exists, replace it rather than refusing a duplicate insert.
					const declared = /^(?:static\s+)?func\s+([A-Za-z_]\w*)/.exec(source)?.[1] ?? "";
					const replaceName = target?.name ?? (spans.some((f) => f.name === declared) ? declared : undefined);
					const applied = await patchTool.execute(
						"gd-write",
						{ file: params.file, source, stateful: true, ...(replaceName ? { func_name: replaceName } : { after_func: afterName }) },
						undefined,
						undefined,
						ctx,
					);

					if (!applied.isError) {
						logCoderOutcome({ tool: "gd_write_func", file: rel, func: declared, ok: true, attempts: attemptsMade, errors: errorClasses, card: card !== undefined, model: coderModel, escalated: coderModel !== CODER_MODEL });
						const note = !target && replaceName ? ` Function '${declared}' already existed, so it was replaced.` : "";
						return {
							content: [{ type: "text" as const, text: `Coder wrote the function (attempt ${attempt}). ${textOf(applied)}${note}\n\n${source}` }],
							details: undefined,
						};
					}
					const rawText = textOf(applied);
					lastErrors = rawText.split("\n");
					const foreign = foreignSources(lastErrors, rel);
					const blame = foreign.length
						? ` Note: some errors name other scripts (${foreign.join(", ")}). They are broken independently of your function; do not try to fix them here.`
						: "";
					const extra = Math.max(0, lastErrors.filter((l) => /Parse Error|Compile Error|SCRIPT ERROR/.test(l)).length - 1);
					const tail = extra > 0 ? ` (${extra} more error line(s) omitted)` : "";
					errorClasses.push(classifyError(rawText));
					const hint = missingHint(rawText, [...declaredNames(original), ...projectNames(root)]) + sceneTreeHint(rawText, original);
					feedback = `Your previous function failed to apply or compile:\n${firstErrorPair(rawText)}${tail}${blame}${hint}\nFix your own function and reply with only the corrected function.`;
				}
			}
			coderFailedFuncs.add(`${rel}::${explicitName ?? cardName ?? "*"}`);
			logCoderOutcome({ tool: "gd_write_func", file: rel, func: explicitName ?? afterName ?? "", ok: false, attempts: attemptsMade, errors: errorClasses, card: card !== undefined, model: coderModels.at(-1), escalated: coderModels.length > 1 });
			return fail(`coder could not produce a compiling function after ${attemptsMade} attempts on ${coderModels.join(" then ")}. Last error:\n${lastErrors.join("\n")}`);
		},
	};
	pi.registerTool(writeTool as any);

	pi.registerTool({
		name: "gd_run",

		label: "Run Godot headless",
		description:
			"Run the Godot project headless for a bounded number of frames to check it loads and runs without script errors. Omit script to run the main scene for `frames` frames (default 120). Pass script (a res:// or absolute path, e.g. a SceneTree test in /tmp) to run that script instead. Returns only error lines. Never opens the editor.",
		parameters: Type.Object({
			frames: Type.Optional(Type.Number({ description: "Frames to run for the main scene (default 120)" })),
			script: Type.Optional(Type.String({ description: "Optional SceneTree test script to run instead of the main scene" })),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			const root = projectRootFrom(ctx.cwd);
			if (!root) return notInProject(ctx.cwd);
			const frames = Math.max(1, Math.min(3000, Math.floor(params.frames ?? 120)));
			const args = ["--headless", "--path", root];
			if (params.script) {
				const s = params.script.startsWith("res://") || isAbsolute(params.script) ? params.script : `res://${params.script}`;
				args.push("--script", s);
			} else {
				args.push("--quit-after", String(frames));
			}
			const r = await pi.exec("godot", args, { cwd: root, timeout: 120_000 });
			const out = `${r.stdout}\n${r.stderr}`;
			const errors = out
				.split("\n")
				.map((l) => l.trimEnd())
				.filter((l) => /ERROR|Parse Error|Compile Error|Invalid|Exception|crash|at: /i.test(l) && !/Godot Engine v/.test(l));
			const problems = [...new Set(errors)].slice(0, 60);
			const failed = r.killed || problems.length > 0 || (r.code !== 0 && !params.script);
			const head = r.killed ? "TIMED OUT (120s)" : failed ? "FAILED" : "OK";
			const detail = problems.length ? `\n${problems.join("\n")}` : "\n(no error lines)";
			return {
				content: [{ type: "text" as const, text: `gd_run ${head}: ${params.script ?? `main scene, ${frames} frames`} exit=${r.code}${detail}` }],
				details: undefined,
				isError: failed,
			};
		},
	} as any);

	pi.registerTool({
		name: "gd_check",
		label: "Godot compile check",
		description:
			"Compile-check GDScript files with the Godot parser (no game run). With no files, checks every .gd file changed relative to HEAD. Run after any manual edit.",
		parameters: Type.Object({
			files: Type.Optional(Type.Array(Type.String(), { description: "Project-relative .gd paths; omit to check changed files" })),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			const root = projectRootFrom(ctx.cwd);
			if (!root) return notInProject(ctx.cwd);
			const rels = params.files?.length
				? params.files.map((f) => resolveGdFile(root, f).rel)
				: await changedGdFiles(pi, root);
			if (rels.length === 0) {
				return { content: [{ type: "text" as const, text: "No .gd files to check (none changed vs HEAD)." }], details: undefined };
			}
			const results = await checkScripts(pi, root, rels);
			const failed = results.some((r) => !r.ok);
			return {
				content: [{ type: "text" as const, text: formatChecks(results) }],
				details: undefined,
				isError: failed,
			};
		},
	} as any);

type E2EProc = { code: number | null; stdout: string; stderr: string; killed: boolean; scriptError?: string };

function runGodotWatched(root: string, rel: string): Promise<E2EProc> {
	return new Promise((resolveRun) => {
		const userDir = mkdtempSync(join(tmpdir(), "gd-e2e-userdata-"));
		const child = spawn("godot", ["--headless", "--path", root, "--script", `res://${rel}`], { cwd: root, env: { ...process.env, XDG_DATA_HOME: userDir } });
		child.on("close", () => rmSync(userDir, { recursive: true, force: true }));
		let stdout = "";
		let stderr = "";
		let killed = false;
		let scriptError: string | undefined;
		const stop = () => {
			child.kill("SIGTERM");
			setTimeout(() => child.kill("SIGKILL"), 5_000).unref();
		};
		const timer = setTimeout(() => { killed = true; stop(); }, E2E_TIMEOUT_MS);
		const watch = (chunk: string) => {
			if (scriptError) return;
			const line = chunk.split("\n").find((l) => /SCRIPT ERROR|Parse Error/.test(l));
			if (line) { scriptError = line.trim(); stop(); }
		};
		child.stdout.on("data", (d: Buffer) => { const t = d.toString(); stdout += t; watch(t); });
		child.stderr.on("data", (d: Buffer) => { const t = d.toString(); stderr += t; watch(t); });
		child.on("close", (code) => {
			clearTimeout(timer);
			resolveRun({ code, stdout, stderr, killed, scriptError });
		});
	});
}

async function runOneE2E(root: string, rel: string): Promise<{ name: string; ok: boolean; reason?: string; killed?: boolean }> {
	const name = rel.replace(/^.*\//, "").replace(/\.gd$/, "");
	const r = await runGodotWatched(root, rel);
	const out = `${r.stdout}\n${r.stderr}`;
	if (r.scriptError) return { name, ok: false, reason: `script error: ${r.scriptError}` };
	if (r.killed) return { name, ok: false, reason: `timed out after ${E2E_TIMEOUT_MS / 1000}s; the test never reached quit()`, killed: true };
	let ok = false;
	let reason = "no GDTEST_OK / GDTEST_FAIL line printed";
	for (const line of out.split("\n")) {
		if (GDTEST_OK.test(line)) { ok = true; reason = ""; break; }
		const m = GDTEST_FAIL.exec(line);
		if (m) { ok = false; reason = m[2] || m[1] || "test failed without reason"; break; }
	}
	const checkLines = out.split("\n").filter((l) => /^\s+FAIL /.test(l)).slice(0, 3).map((l) => l.trim());
	if (!ok && checkLines.length) return { name, ok, reason: `${reason}; ${checkLines.join("; ")}` };
	if (ok && r.code !== 0) return { name, ok: false, reason: `printed GDTEST_OK but exited ${r.code}` };
	return { name, ok, reason };
}

	pi.registerTool({
		name: "gd_new_test",
		label: "Scaffold e2e test",
		description:
			"Scaffold tests/test_<name>.gd from the standard SceneTree template, with one check function per label in checks. Each check starts as a failing stub until its body is written: fill each with gd_write_func (spec). No AI is used for the scaffold. Compile-checked; removed if it does not compile.",
		parameters: Type.Object({
			name: Type.String({ description: "snake_case test name without the test_ prefix, e.g. draft_flow" }),
			checks: Type.Array(Type.String(), { description: "One label per behaviour to test, e.g. 'picked card leaves the bag'" }),
		}),
		async execute(_id, params, _s, _u, ctx) {
			const root = projectRootFrom(ctx.cwd);
			if (!root) return notInProject(ctx.cwd);
			if (!/^[a-z][a-z0-9_]*$/.test(params.name)) return fail(`name must be snake_case, got: ${params.name}`);
			if (params.checks.length === 0) return fail("pass at least one check label");
			const rel = `tests/test_${params.name}.gd`;
			const abs = join(root, rel);
			if (existsSync(abs)) return fail(`${rel} already exists`);
			const fns = params.checks.map((label, i) => ({
				label,
				fn: `_check_${i + 1}_${label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40)}`,
			}));
			const text = [
				"extends SceneTree",
				"",
				`const TEST_NAME := "test_${params.name}"`,
				"const WATCHDOG_SECONDS := 60.0",
				"",
				"func _init() -> void:",
				"\twatchdog()",
				"\tawait process_frame",
				"\tvar failures := 0",
				...fns.map((c) => `\tfailures += expect(${JSON.stringify(c.label)}, ${c.fn})`),
				"\tif failures > 0:",
				"\t\tprint(\"GDTEST_FAIL \", TEST_NAME, \" \", failures, \" check(s) failed\")",
				"\t\tquit(1)",
				"\t\treturn",
				"\tprint(\"GDTEST_OK \", TEST_NAME)",
				"\tquit(0)",
				"",
				"# Fails the run if nothing reaches quit() in time, so a stalled await cannot hang gd_e2e.",
				"func watchdog() -> void:",
				"\tawait create_timer(WATCHDOG_SECONDS).timeout",
				"\tprint(\"GDTEST_FAIL \", TEST_NAME, \" watchdog: no result after \", WATCHDOG_SECONDS, \"s\")",
				"\tquit(1)",
				"",
				"# Autoloads are not registered while --script parses this file, so look them up at run time.",
				"func autoload(node_name: String) -> Node:",
				"\treturn root.get_node_or_null(\"/root/\" + node_name)",
				"",
				"# A check returns \"\" on pass, or a String describing the failure.",
				"func expect(label: String, fn: Callable) -> int:",
				"\tvar result: String = fn.call()",
				"\tif result == \"\":",
				"\t\treturn 0",
				"\tprint(\"  FAIL \", label, \": \", result)",
				"\treturn 1",
				...fns.flatMap((c) => ["", `func ${c.fn}() -> String:`, "\treturn \"not written yet\""]),
				"",
			].join("\n");
			await mkdir(dirname(abs), { recursive: true });
			await writeFile(abs, text, "utf8");
			const [check] = await checkScripts(pi, root, [rel]);
			if (!check.ok) {
				await unlink(abs);
				return fail(`scaffold failed to compile, file removed:\n${check.errors.join("\n")}`);
			}
			return {
				content: [{ type: "text" as const, text: `Scaffolded ${rel} with ${fns.length} stub check(s): ${fns.map((c) => c.fn).join(", ")}. Fill each with gd_write_func (file ${rel}, func_name <stub>, spec). Reach autoloads with autoload("Name"), never by bare name. Then gd_e2e script ${rel}.` }],
				details: undefined,
			};
		},
	} as any);

	pi.registerTool({
		name: "gd_e2e",
		label: "Run GDScript end-to-end tests",
		description:
			"Run end-to-end tests in res://tests/ headlessly. Each test must extend SceneTree and print exactly one of 'GDTEST_OK [name]' or 'GDTEST_FAIL [name] [reason]', then quit. A test that never exits is reported as HANG after 120s. Tests from gd_new_test fail themselves after 60s with a watchdog message, so they never reach HANG. Tests must write only to a temp path (e.g. user://test_tmp/), never to the real save files. Pass script (project-relative path) for a single test, or filter (regex on the bare filename) for a subset. With neither, runs every test_*.gd under res://tests/. Returns a summary.",
		parameters: Type.Object({
			script: Type.Optional(Type.String({ description: "Project-relative .gd path to a single test, e.g. tests/test_ship_loading.gd" })),
			filter: Type.Optional(Type.String({ description: "Regex matched against the test's bare filename (without .gd)" })),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			const root = projectRootFrom(ctx.cwd);
			if (!root) return notInProject(ctx.cwd);
			let rels: string[];
			if (params.script) {
				try { rels = [resolveGdFile(root, params.script).rel]; } catch (e) { return fail((e as Error).message); }
			} else {
				const files = walkGdTests(join(root, "tests")).map((p) => relative(root, p).split(sep).join("/"));
				const re = params.filter ? new RegExp(params.filter) : /^test_/;
				rels = files.filter((f) => re.test(f.replace(/^.*\//, "").replace(/\.gd$/, "")));
			}
			if (rels.length === 0) {
				return { content: [{ type: "text" as const, text: params.filter ? `No tests matched filter ${JSON.stringify(params.filter)} under res://tests/.` : "No test_*.gd files under res://tests/. Create one: extends SceneTree, print GDTEST_OK <name>, quit()." }], details: undefined };
			}
			const results: { name: string; ok: boolean; reason?: string; killed?: boolean; ms: number }[] = new Array(rels.length);
			const concurrency = Math.min(4, rels.length);
			let nextIdx = 0;
			await Promise.all(
				Array.from({ length: concurrency }, async () => {
					while (nextIdx < rels.length) {
						const idx = nextIdx++;
						const started = Date.now();
						const r = await runOneE2E(root, rels[idx]);
						results[idx] = { ...r, ms: Date.now() - started };
					}
				}),
			);
			for (const r of results) logRoute({ role: "e2e", test: r.name, ok: r.ok, hung: r.killed === true, ms: r.ms, reason: r.reason || undefined });
			const passed = results.filter((r) => r.ok).length;
			const failed = results.length - passed;
			const hung = results.filter((r) => r.killed).length;
			const lines = results.map((r) => r.ok ? `  OK   ${r.name}` : `  ${r.killed ? "HANG" : "FAIL"} ${r.name}${r.reason ? " - " + r.reason : ""}`);
			const head = failed === 0 ? `E2E ${passed}/${results.length} passed` : `E2E ${passed}/${results.length} passed, ${failed} failed${hung ? `, ${hung} hung` : ""}`;
			return {
				content: [{ type: "text" as const, text: [head, ...lines].join("\n") }],
				details: undefined,
				isError: failed > 0,
			};
		},
	} as any);

	function fail(text: string) {
		return { content: [{ type: "text" as const, text }], details: undefined, isError: true };
	}
}
