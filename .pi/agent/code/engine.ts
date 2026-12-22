import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
	callLocalCoder,
	DEFAULT_CODER_MODEL,
	ESCALATION_CODER_MODEL,
	isHybridCoderEnabled,
	logRouting,
	type ChatMessage,
	type CoderFetch,
} from "./coder.ts";
import { cAdapter } from "./c-adapter.ts";
import { gdscriptAdapter, lintGdFunction } from "./gdscript-adapter.ts";
import { goAdapter } from "./go-adapter.ts";
import { stripCodeFences } from "./lint.ts";
import { pythonAdapter } from "./python-adapter.ts";
import { shAdapter } from "./sh-adapter.ts";
import { tsAdapter } from "./ts-adapter.ts";
import type {
	CallEdit,
	CheckResult,
	FileOutline,
	LanguageAdapter,
	RunOptions,
	RunResult,
	SecScanResult,
	SignatureChangeResult,
	SymbolInfo,
	TestResult,
} from "./types.ts";

export function gdClassFields(source: string): string[] {
	return [...source.matchAll(/^(?:@\w+(?:\([^)]*\))?\s+)*(?:var|const)\s+(\w+)/gm)].map((m) => m[1]);
}

// shAdapter last: its ".git" marker is generic, so language markers (project.godot, go.mod, ...) must win first.
const ADAPTERS: LanguageAdapter[] = [goAdapter, pythonAdapter, tsAdapter, cAdapter, gdscriptAdapter, shAdapter];

export function registerAdapter(adapter: LanguageAdapter) {
	const idx = ADAPTERS.findIndex((a) => a.id === adapter.id);
	if (idx >= 0) ADAPTERS[idx] = adapter;
	else ADAPTERS.push(adapter);
}

export function getAdapters(): LanguageAdapter[] {
	return [...ADAPTERS];
}

function insideRoot(root: string, target: string): boolean {
	const rel = relative(root, target);
	return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel) && !rel.split(sep).includes(".."));
}

export function findProjectRoot(cwd: string, markers: string[]): string | undefined {
	for (let d = resolve(cwd); ; d = dirname(d)) {
		if (markers.some((m) => existsSync(join(d, m)))) return d;
		if (dirname(d) === d) return undefined;
	}
}

export function adapterForFile(filePath: string): LanguageAdapter {
	const ext = extname(filePath).toLowerCase();
	const found = ADAPTERS.find((a) => a.extensions.includes(ext));
	if (!found) {
		const supported = ADAPTERS.flatMap((a) => a.extensions).join(", ");
		throw new Error(`No code_* adapter registered for '${ext || filePath}'. Supported extensions: ${supported}`);
	}
	return found;
}

export function adapterForProject(cwd: string): { adapter: LanguageAdapter; root: string } {
	for (const adapter of ADAPTERS) {
		const root = findProjectRoot(cwd, adapter.projectMarkers);
		if (root) return { adapter, root };
	}
	const markers = ADAPTERS.flatMap((a) => a.projectMarkers).join(", ");
	throw new Error(`No supported project root found from ${cwd}. Expected one of: ${markers}`);
}

function resolveProjectFile(cwd: string, rawFile: string, adapter: LanguageAdapter): { root: string; abs: string; rel: string } {
	const root = findProjectRoot(cwd, adapter.projectMarkers);
	if (!root) {
		throw new Error(
			`No project root found from ${resolve(cwd)} (expected one of: ${adapter.projectMarkers.join(", ")}). Refusing to scan an unbounded directory.`,
		);
	}
	const abs = resolve(root, rawFile.replace(/^@/, ""));
	if (!insideRoot(root, abs)) {
		throw new Error(`${rawFile} is outside project root ${root}`);
	}
	return { root, abs, rel: relative(root, abs) };
}

function findSymbol(symbols: SymbolInfo[], name: string): SymbolInfo | undefined {
	const ptrForm = name.replace(/^(\w+)\./, "(*$1).");
	const exactQual = symbols.filter((s) => s.qualifiedName === name || (ptrForm !== name && s.qualifiedName === ptrForm));
	if (exactQual.length === 1) return exactQual[0];
	const byName = symbols.filter((s) => s.name === name);
	if (byName.length === 1) return byName[0];
	if (byName.length > 1) {
		const choices = byName.map((s) => s.qualifiedName || s.name).join(", ");
		throw new Error(`Ambiguous symbol '${name}'. Use a qualified name: ${choices}`);
	}
	return undefined;
}

function countChangedLines(oldText: string, newText: string): number {
	const a = oldText.split(/\r?\n/);
	const b = newText.split(/\r?\n/);
	let prefix = 0;
	while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
	let suffix = 0;
	while (
		suffix < a.length - prefix &&
		suffix < b.length - prefix &&
		a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
	) {
		suffix++;
	}
	return Math.max(a.length - prefix - suffix, b.length - prefix - suffix);
}

const coderFailedSymbols = new Set<string>();
const coderFailuresByFile = new Map<string, number>();

export function resetCoderFailureTracking() {
	coderFailedSymbols.clear();
	coderFailuresByFile.clear();
}

// Read-only: parses one file, so it does not need a project marker. Writes still do.
function resolveReadFile(cwd: string, rawFile: string, adapter: LanguageAdapter): { abs: string; rel: string } {
	const root = findProjectRoot(cwd, adapter.projectMarkers) ?? resolve(cwd);
	const abs = resolve(root, rawFile.replace(/^@/, ""));
	return { abs, rel: relative(root, abs) };
}

export async function listSymbols(cwd: string, rawFile: string): Promise<{ file: string; outline: FileOutline }> {
	const adapter = adapterForFile(rawFile);
	const { abs, rel } = resolveReadFile(cwd, rawFile, adapter);
	if (!existsSync(abs)) throw new Error(`File not found: ${rel}`);
	const source = readFileSync(abs, "utf8");
	const outline = await adapter.listSymbols(abs, source);
	return { file: rel, outline };
}

export async function readSymbol(
	cwd: string,
	rawFile: string,
	symbolName: string,
): Promise<{ file: string; symbol: SymbolInfo; source: string; numbered: string }> {
	const adapter = adapterForFile(rawFile);
	const { abs, rel } = resolveReadFile(cwd, rawFile, adapter);
	if (!existsSync(abs)) throw new Error(`File not found: ${rel}`);
	const text = readFileSync(abs, "utf8");
	const outline = await adapter.listSymbols(abs, text);
	const sym = findSymbol(outline.symbols, symbolName);
	if (!sym) {
		const avail = outline.symbols.map((s) => s.qualifiedName || s.name).join(", ") || "(none)";
		throw new Error(`Symbol '${symbolName}' not found in ${rel}. Available: ${avail}`);
	}
	const lines = text.split(/\r?\n/);
	const slice = lines.slice(sym.startLine - 1, sym.endLine);
	const numbered = slice.map((l, idx) => `${sym.startLine + idx}: ${l}`).join("\n");
	return { file: rel, symbol: sym, source: slice.join("\n"), numbered };
}

export async function newFile(
	cwd: string,
	rawFile: string,
	source?: string,
	opts: { spec?: string; signal?: AbortSignal; _fetchFn?: CoderFetch; _model?: string; _escalationModel?: string } = {},
): Promise<{ file: string; check: CheckResult; model?: string; attempts?: number; escalated?: boolean }> {
	const adapter = adapterForFile(rawFile);
	const { root, abs, rel } = resolveProjectFile(cwd, rawFile, adapter);
	if (existsSync(abs)) throw new Error(`File already exists: ${rel}. Use code_write_symbol or code_patch_symbol.`);

	if (source !== undefined && opts.spec !== undefined) {
		throw new Error("Pass either source or spec to code_new_file, not both.");
	}
	if (source === undefined && !opts.spec) {
		throw new Error("code_new_file requires either source or spec.");
	}

	if (source !== undefined) {
		const lint = adapter.fastLint(rel, source);
		if (lint.errors.length > 0) {
			throw new Error(`Fast lint failed (file not created):\n${lint.errors.join("\n")}`);
		}
		mkdirSync(dirname(abs), { recursive: true });
		writeFileSync(abs, source.endsWith("\n") ? source : `${source}\n`, "utf8");
		try {
			const checkRes = await adapter.check(root, [rel]);
			if (!checkRes.ok) {
				unlinkSync(abs);
				throw new Error(`Verification failed (new file removed):\n${checkRes.errors.join("\n")}`);
			}
			return { file: rel, check: checkRes };
		} catch (err) {
			if (existsSync(abs)) unlinkSync(abs);
			throw err;
		}
	}

	// spec mode: generate whole file with local GPU coder (coder14-ext -> coder32-ext)
	const baseModel = opts._model ?? DEFAULT_CODER_MODEL;
	const escModel = opts._escalationModel ?? ESCALATION_CODER_MODEL;
	const models = escModel && escModel !== baseModel ? [baseModel, escModel] : [baseModel];
	const systemPrompt = [
		`You are a focused ${adapter.id} implementation coder creating a complete new source file.`,
		adapter.coderRules,
		"Return ONLY the complete file source code (including package/imports). No markdown fences, no prose.",
	].join("\n\n");
	const userBase = `New file path: ${rel}\n\nSpecification:\n${opts.spec}\n\nReply with ONLY the complete ${adapter.id} file source.`;

	let attempts = 0;
	let lastError = "";
	for (let mIdx = 0; mIdx < models.length; mIdx++) {
		const model = models[mIdx];
		const maxTries = mIdx === 0 ? 2 : 1;
		let feedback = "";
		for (let t = 1; t <= maxTries; t++) {
			attempts++;
			const raw = await callLocalCoder(
				[
					{ role: "system", content: systemPrompt },
					{ role: "user", content: feedback ? `${userBase}\n\nPrevious attempt failed:\n${feedback}` : userBase },
				],
				{ model, signal: opts.signal, fetchFn: opts._fetchFn },
			);
			const generated = stripCodeFences(raw);
			if (!generated.trim()) {
				lastError = "Coder returned empty output.";
				feedback = lastError;
				continue;
			}
			try {
				const res = await newFile(cwd, rawFile, generated);
				const escalated = mIdx > 0;
				logRouting({ role: "coder", outcome: true, tool: "code_new_file", file: rel, ok: true, attempts, model, escalated });
				return { ...res, model, attempts, escalated };
			} catch (err: any) {
				lastError = err?.message ?? String(err);
				feedback = lastError;
			}
		}
	}
	logRouting({ role: "coder", outcome: true, tool: "code_new_file", file: rel, ok: false, attempts, model: models.at(-1), escalated: models.length > 1 });
	throw new Error(`Local coder failed to create ${rel} after ${attempts} attempts. Last error:\n${lastError}`);
}

/** Declaration text of a Go func or method: everything before the body's opening brace, whitespace-normalised. Null when there is no body. */
export function goSignatureOf(source: string): string | null {
	const start = source.search(/\bfunc\b/);
	if (start < 0) return null;
	const brace = source.indexOf("{", start);
	if (brace < 0) return null;
	return source.slice(start, brace).replace(/\s+/g, " ").trim();
}

export interface PatchSymbolParams {
	file: string;
	source: string;
	symbol_name?: string;
	after_symbol?: string;
	allow_signature_change?: boolean;
	allow_shrink?: boolean;
	stateful?: boolean;
	/** Internal flag set by writeSymbol to bypass hybrid direct-patch gate. */
	_internal?: boolean;
	/** Test override for hybrid coder mode. */
	_coderOnOverride?: boolean;
}

export async function patchSymbol(
	cwd: string,
	params: PatchSymbolParams,
): Promise<{ file: string; action: "replaced" | "inserted"; check: CheckResult }> {
	const adapter = adapterForFile(params.file);
	const { root, abs, rel } = resolveProjectFile(cwd, params.file, adapter);
	if (!existsSync(abs)) throw new Error(`File not found: ${rel}`);

	const coderOn = params._coderOnOverride ?? isHybridCoderEnabled();
	if (!params._internal && coderOn) {
		if (params.stateful !== true) {
			throw new Error(
				"In hybrid mode, use code_write_symbol (local coder) by default. code_patch_symbol requires stateful: true and is limited to <=5 changed lines for replacements and <=15 lines for inserts, or fallback after code_write_symbol fails.",
			);
		}
	}

	const original = readFileSync(abs, "utf8");
	const outline = await adapter.listSymbols(abs, original);
	const lines = original.split(/\r?\n/);
	const cleanSource = stripCodeFences(params.source).replace(/\r\n/g, "\n").trimEnd();
	const newLines = cleanSource.split("\n");

	let updated: string;
	let action: "replaced" | "inserted";

	if (params.symbol_name) {
		const sym = findSymbol(outline.symbols, params.symbol_name);
		if (!sym) {
			const avail = outline.symbols.map((s) => s.qualifiedName || s.name).join(", ") || "(none)";
			throw new Error(`Symbol '${params.symbol_name}' not found in ${rel}. Available: ${avail}`);
		}
		const oldSlice = lines.slice(sym.startLine - 1, sym.endLine);
		const oldCount = oldSlice.length;
		if (adapter.id === "go" && !params.allow_signature_change) {
			const before = goSignatureOf(oldSlice.join("\n"));
			const after = goSignatureOf(cleanSource);
			if (before !== null && after !== null && before !== after) {
				throw new Error(
					`Signature change blocked for '${params.symbol_name}': was "${before}", new is "${after}". Keep the signature, or pass allow_signature_change: true if the change is intentional and you will update the call sites.`,
				);
			}
		}
		if (oldCount >= 20 && newLines.length < oldCount * 0.5 && !params.allow_shrink) {
			throw new Error(
				`Shrink-guard blocked replacing '${params.symbol_name}' (${oldCount} lines -> ${newLines.length} lines). Pass allow_shrink: true if intentional.`,
			);
		}
		if (!params._internal && coderOn) {
			const changed = countChangedLines(oldSlice.join("\n"), cleanSource);
			const key = `${rel}::${sym.qualifiedName || sym.name}`;
			const bareKey = `${rel}::${sym.name}`;
			const hadFailure = coderFailedSymbols.has(key) || coderFailedSymbols.has(bareKey) || coderFailedSymbols.has(`${rel}::*`);
			if (changed > 5 && !hadFailure) {
				throw new Error(
					`Hybrid gate blocked code_patch_symbol (${changed} changed lines > 5, and code_write_symbol has not failed on '${params.symbol_name}'). Use code_write_symbol instead.`,
				);
			}
		}

		const nextLines = [...lines.slice(0, sym.startLine - 1), ...newLines, ...lines.slice(sym.endLine)];
		updated = nextLines.join("\n");
		action = "replaced";
	} else {
		if (!params._internal && coderOn) {
			const hadFailure = coderFailedSymbols.has(`${rel}::*`);
			if (newLines.length > 15 && !hadFailure) {
				throw new Error(
					`Hybrid gate blocked inserting ${newLines.length} lines via code_patch_symbol. Use code_write_symbol to write new symbols with the local coder.`,
				);
			}
		}
		if (params.after_symbol) {
			const anchor = findSymbol(outline.symbols, params.after_symbol);
			if (!anchor) throw new Error(`after_symbol '${params.after_symbol}' not found in ${rel}`);
			const nextLines = [...lines.slice(0, anchor.endLine), "", ...newLines, ...lines.slice(anchor.endLine)];
			updated = nextLines.join("\n");
		} else {
			updated = `${original.trimEnd()}\n\n${cleanSource}\n`;
		}
		action = "inserted";
	}

	if (!updated.endsWith("\n")) updated += "\n";

	const lint = adapter.fastLint(rel, updated);
	if (lint.errors.length > 0) {
		throw new Error(`Fast lint failed (file unchanged):\n${lint.errors.join("\n")}`);
	}

	writeFileSync(abs, updated, "utf8");
	try {
		const checkRes = await adapter.check(root, [rel]);
		if (!checkRes.ok) {
			writeFileSync(abs, original, "utf8");
			throw new Error(`Verification failed (reverted ${rel}):\n${checkRes.errors.join("\n")}`);
		}
		return { file: rel, action, check: checkRes };
	} catch (err) {
		writeFileSync(abs, original, "utf8");
		throw err;
	}
}

export interface WriteSymbolParams {
	file: string;
	spec: string;
	symbol_name?: string;
	after_symbol?: string;
	signal?: AbortSignal;
	_fetchFn?: CoderFetch;
	_model?: string;
	_escalationModel?: string;
}

export async function writeSymbol(
	cwd: string,
	params: WriteSymbolParams,
): Promise<{ file: string; action: "replaced" | "inserted"; model: string; attempts: number; escalated: boolean; source: string }> {
	const adapter = adapterForFile(params.file);
	const { root, abs, rel } = resolveProjectFile(cwd, params.file, adapter);
	if (!existsSync(abs)) throw new Error(`File not found: ${rel}`);

	const original = readFileSync(abs, "utf8");
	const outline = await adapter.listSymbols(abs, original).catch((err: any) => {
		throw new Error(`Pre-flight failed: ${rel} does not parse, so the coder was not called. Fix it first.\n${err?.message ?? String(err)}`);
	});
	const existingSym = params.symbol_name ? findSymbol(outline.symbols, params.symbol_name) : undefined;
	const existingSource = existingSym
		? original.split(/\r?\n/).slice(existingSym.startLine - 1, existingSym.endLine).join("\n")
		: undefined;

	const baseModel = params._model ?? DEFAULT_CODER_MODEL;
	const escModel = params._escalationModel ?? ESCALATION_CODER_MODEL;
	const models = escModel && escModel !== baseModel ? [baseModel, escModel] : [baseModel];

	const systemPrompt = [
		`You are a focused ${adapter.id} implementation coder.`,
		adapter.coderRules,
	].join("\n\n");

	const outlineSummary = outline.symbols.map((s) => `- ${s.signature} (lines ${s.startLine}-${s.endLine})`).join("\n") || "(none)";
	const siblings = adapter.siblingContext ? await adapter.siblingContext(root, rel).catch(() => "") : "";
	const userBase = [
		`File: ${rel}`,
		`Header:\n${outline.header}`,
		`Existing symbols:\n${outlineSummary}`,
		...(siblings ? [`Other files in the same package (use these exact names and signatures; do not invent others):\n${siblings}`] : []),
		existingSource ? `Current implementation of '${params.symbol_name}':\n${existingSource}` : `Task: write a new symbol to insert${params.after_symbol ? ` after '${params.after_symbol}'` : ""}.`,
		`Specification:\n${params.spec}`,
		`Reply with ONLY the ${adapter.id} symbol code. No markdown fences, no commentary.`,
	].join("\n\n");

	let attempts = 0;
	let lastError = "";

	for (let mIdx = 0; mIdx < models.length; mIdx++) {
		const model = models[mIdx];
		const maxCompileAttempts = mIdx === 0 ? 2 : 1;
		let feedback = "";

		for (let compileTry = 1; compileTry <= maxCompileAttempts; compileTry++) {
			let lintRetries = 0;
			while (true) {
				attempts++;
				const messages: ChatMessage[] = [
					{ role: "system", content: systemPrompt },
					{ role: "user", content: feedback ? `${userBase}\n\nPrevious attempt failed:\n${feedback}` : userBase },
				];

				const raw = await callLocalCoder(messages, { model, signal: params.signal, fetchFn: params._fetchFn });
				const source = stripCodeFences(raw);
				if (!source.trim()) {
					lastError = "Coder returned empty output.";
					feedback = lastError;
					break;
				}

				const lint = adapter.fastLint(rel, source);
				const semantic = adapter.id === "gdscript" ? lintGdFunction(source, gdClassFields(original)) : [];
				if (lint.errors.length > 0 || semantic.length > 0) {
					lastError = `Fast lint rejected output:\n${[...lint.errors, ...semantic].join("\n")}`;
					feedback = lastError;
					if (lintRetries < 2) {
						lintRetries++;
						continue;
					}
					break;
				}

				try {
					const res = await patchSymbol(cwd, {
						file: params.file,
						source,
						symbol_name: params.symbol_name,
						after_symbol: params.after_symbol,
						allow_shrink: true,
						stateful: true,
						_internal: true,
					});
					const escalated = mIdx > 0;
					logRouting({
						role: "coder",
						outcome: true,
						tool: "code_write_symbol",
						file: rel,
						symbol: params.symbol_name ?? params.after_symbol ?? "",
						ok: true,
						attempts,
						model,
						escalated,
					});
					return { file: rel, action: res.action, model, attempts, escalated, source };
				} catch (err: any) {
					lastError = err?.message ?? String(err);
					feedback = lastError;
					break;
				}
			}
		}
	}

	coderFailedSymbols.add(`${rel}::${params.symbol_name ?? "*"}`);
	const failures = (coderFailuresByFile.get(rel) ?? 0) + 1;
	coderFailuresByFile.set(rel, failures);
	logRouting({
		role: "coder",
		outcome: true,
		tool: "code_write_symbol",
		file: rel,
		symbol: params.symbol_name ?? params.after_symbol ?? "",
		ok: false,
		attempts,
		model: models.at(-1),
		escalated: models.length > 1,
	});
	const hint = failures >= 2
		? `\nThe local coder has now failed ${failures} times on ${rel} this session. Decide how to proceed (split the task, or write it by hand) instead of retrying.`
		: "";
	throw new Error(`Local coder failed after ${attempts} attempts (${models.join(" -> ")}). Last error:\n${lastError}${hint}`);
}

const REFERENCE_SKIP_DIRS = new Set([".git", "vendor", "node_modules", ".godot", "bin"]);

// Approximate: a bare-name text search over the adapter's source files. Misses dynamic calls, reports comments and strings as hits.
function findReferences(root: string, exts: string[], name: string, defRel: string, sym: SymbolInfo): string[] {
	const re = new RegExp(`\\b${name}\\b`);
	const hits: string[] = [];
	const stack = [root];
	while (stack.length && hits.length < 20) {
		const dir = stack.pop()!;
		for (const ent of readdirSync(dir, { withFileTypes: true })) {
			if (ent.name.startsWith(".") || REFERENCE_SKIP_DIRS.has(ent.name)) continue;
			const full = join(dir, ent.name);
			if (ent.isDirectory()) {
				stack.push(full);
				continue;
			}
			if (!exts.includes(extname(ent.name).toLowerCase())) continue;
			const rel = relative(root, full);
			const lines = readFileSync(full, "utf8").split(/\r?\n/);
			lines.forEach((line, idx) => {
				if (rel === defRel && idx + 1 >= sym.startLine && idx + 1 <= sym.endLine) return;
				if (re.test(line)) hits.push(`${rel}:${idx + 1}`);
			});
		}
	}
	return hits;
}

export async function deleteSymbol(
	cwd: string,
	rawFile: string,
	symbolName: string,
): Promise<{ file: string; removed: SymbolInfo; check: CheckResult }> {
	const adapter = adapterForFile(rawFile);
	const { root, abs, rel } = resolveProjectFile(cwd, rawFile, adapter);
	if (!existsSync(abs)) throw new Error(`File not found: ${rel}`);

	const original = readFileSync(abs, "utf8");
	const outline = await adapter.listSymbols(abs, original);
	const sym = findSymbol(outline.symbols, symbolName);
	if (!sym) throw new Error(`Symbol '${symbolName}' not found in ${rel}`);

	const refs = findReferences(root, adapter.extensions, sym.name, rel, sym);
	if (refs.length > 0) {
		throw new Error(
			`Refusing to delete '${symbolName}': still referenced (nothing changed). Remove or update these first:\n${refs.join("\n")}`,
		);
	}

	const lines = original.split(/\r?\n/);
	const nextLines = [...lines.slice(0, sym.startLine - 1), ...lines.slice(sym.endLine)];
	const updated = nextLines.join("\n").replace(/\n{3,}/g, "\n\n");

	writeFileSync(abs, updated.endsWith("\n") ? updated : `${updated}\n`, "utf8");
	try {
		const checkRes = await adapter.check(root, [rel]);
		if (!checkRes.ok) {
			writeFileSync(abs, original, "utf8");
			throw new Error(`Verification failed after deleting '${symbolName}' (reverted ${rel}):\n${checkRes.errors.join("\n")}`);
		}
		return { file: rel, removed: sym, check: checkRes };
	} catch (err) {
		writeFileSync(abs, original, "utf8");
		throw err;
	}
}

export async function moveSymbol(
	cwd: string,
	rawFromFile: string,
	rawToFile: string,
	symbolName: string,
	afterSymbol?: string,
): Promise<{ fromFile: string; toFile: string; moved: SymbolInfo; check: CheckResult }> {
	const fromAdapter = adapterForFile(rawFromFile);
	const toAdapter = adapterForFile(rawToFile);
	if (fromAdapter.id !== toAdapter.id) {
		throw new Error(`Cannot move symbol across different languages (${fromAdapter.id} -> ${toAdapter.id})`);
	}
	const from = resolveProjectFile(cwd, rawFromFile, fromAdapter);
	const to = resolveProjectFile(cwd, rawToFile, toAdapter);
	if (from.abs === to.abs) throw new Error("from_file and to_file must be different files");
	if (!existsSync(from.abs)) throw new Error(`Source file not found: ${from.rel}`);
	if (!existsSync(to.abs)) throw new Error(`Destination file not found: ${to.rel}`);

	const fromOrig = readFileSync(from.abs, "utf8");
	const toOrig = readFileSync(to.abs, "utf8");
	const fromOutline = await fromAdapter.listSymbols(from.abs, fromOrig);
	const sym = findSymbol(fromOutline.symbols, symbolName);
	if (!sym) throw new Error(`Symbol '${symbolName}' not found in ${from.rel}`);

	const fromLines = fromOrig.split(/\r?\n/);
	const symLines = fromLines.slice(sym.startLine - 1, sym.endLine);
	const nextFrom = [...fromLines.slice(0, sym.startLine - 1), ...fromLines.slice(sym.endLine)]
		.join("\n")
		.replace(/\n{3,}/g, "\n\n");

	let nextTo: string;
	if (afterSymbol) {
		const toOutline = await toAdapter.listSymbols(to.abs, toOrig);
		const anchor = findSymbol(toOutline.symbols, afterSymbol);
		if (!anchor) throw new Error(`after_symbol '${afterSymbol}' not found in ${to.rel}`);
		const toLines = toOrig.split(/\r?\n/);
		nextTo = [...toLines.slice(0, anchor.endLine), "", ...symLines, ...toLines.slice(anchor.endLine)].join("\n");
	} else {
		nextTo = `${toOrig.trimEnd()}\n\n${symLines.join("\n")}\n`;
	}

	writeFileSync(from.abs, nextFrom.endsWith("\n") ? nextFrom : `${nextFrom}\n`, "utf8");
	writeFileSync(to.abs, nextTo.endsWith("\n") ? nextTo : `${nextTo}\n`, "utf8");
	try {
		const checkRes = await fromAdapter.check(from.root, [from.rel, to.rel]);
		if (!checkRes.ok) {
			writeFileSync(from.abs, fromOrig, "utf8");
			writeFileSync(to.abs, toOrig, "utf8");
			throw new Error(`Verification failed after moving '${symbolName}' (reverted both files):\n${checkRes.errors.join("\n")}`);
		}
		return { fromFile: from.rel, toFile: to.rel, moved: sym, check: checkRes };
	} catch (err) {
		writeFileSync(from.abs, fromOrig, "utf8");
		writeFileSync(to.abs, toOrig, "utf8");
		throw err;
	}
}

export async function checkProject(cwd: string, files?: string[]): Promise<CheckResult> {
	const { adapter, root } = adapterForProject(cwd);
	return adapter.check(root, files);
}

export function unsupportedCapability(adapter: LanguageAdapter, capability: string): Error {
	return new Error(`${capability} is not supported for ${adapter.id} projects (not implemented).`);
}

export async function runProject(cwd: string, opts?: RunOptions): Promise<RunResult> {
	const { adapter, root } = adapterForProject(cwd);
	if (!adapter.run) throw unsupportedCapability(adapter, "code_run");
	return adapter.run(root, opts);
}

export async function changeSignature(
	cwd: string,
	rawFile: string,
	funcName: string,
	newParams: string,
	opts?: { callEdits?: CallEdit[] },
): Promise<SignatureChangeResult> {
	const adapter = adapterForFile(rawFile);
	if (!adapter.changeSignature) throw unsupportedCapability(adapter, "code_change_signature");
	const { root } = resolveProjectFile(cwd, rawFile, adapter);
	return adapter.changeSignature(root, rawFile, funcName, newParams, opts);
}

export async function testProject(
	cwd: string,
	opts?: { filter?: string; target?: string; timeoutMs?: number },
): Promise<TestResult> {
	const { adapter, root } = adapterForProject(cwd);
	return adapter.test(root, opts);
}

export async function newTest(
	cwd: string,
	target: string,
	opts?: { httpHandler?: boolean },
): Promise<{ file: string; content: string }> {
	const { adapter, root } = adapterForProject(cwd);
	const scaffold = adapter.scaffoldTest(root, target, opts);
	const abs = resolve(root, scaffold.path);
	if (!insideRoot(root, abs)) throw new Error(`Test path outside project root: ${scaffold.path}`);
	if (existsSync(abs)) throw new Error(`Test file already exists: ${scaffold.path}`);
	mkdirSync(dirname(abs), { recursive: true });
	writeFileSync(abs, scaffold.content, "utf8");
	return { file: relative(root, abs), content: scaffold.content };
}

export async function secScanProject(cwd: string, opts?: { timeoutMs?: number }): Promise<SecScanResult> {
	const { adapter, root } = adapterForProject(cwd);
	return adapter.secScan(root, opts);
}
