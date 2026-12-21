import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { withFileMutationQueue } from "@earendil-works/pi-coding-agent";
import { resolve } from "node:path";
import { Type } from "typebox";
import { logRouting, setCodeSessionId } from "../code/coder.ts";
import {
	changeSignature,
	checkProject,
	deleteSymbol,
	listSymbols,
	moveSymbol,
	newFile,
	newTest,
	patchSymbol,
	readSymbol,
	resetCoderFailureTracking,
	runProject,
	secScanProject,
	testProject,
	writeSymbol,
} from "../code/engine.ts";
import { readEnvKeys } from "../code/env-keys.ts";

function ok(text: string, details?: unknown) {
	return { content: [{ type: "text" as const, text }], details };
}

function fail(text: string) {
	return { isError: true, content: [{ type: "text" as const, text }] };
}

export default function (pi: ExtensionAPI) {
	pi.on("session_start", async (_event, ctx) => {
		setCodeSessionId(ctx.sessionManager.getSessionId());
		resetCoderFailureTracking();
	});

	function registerLogged(tool: {
		name: string;
		label: string;
		description: string;
		parameters: unknown;
		execute: (id: string, params: any, signal: AbortSignal | undefined, onUpdate: unknown, ctx: { cwd: string }) => Promise<any>;
	}) {
		pi.registerTool({
			...tool,
			execute: async (id: string, params: any, signal: AbortSignal | undefined, onUpdate: unknown, ctx: { cwd: string }) => {
				const started = Date.now();
				let isErr = false;
				try {
					const res = await tool.execute(id, params, signal, onUpdate, ctx);
					isErr = res?.isError === true;
					return res;
				} catch (err: any) {
					isErr = true;
					return fail(`${tool.name} error: ${err?.message ?? String(err)}`);
				} finally {
					logRouting({
						role: "call",
						tool: tool.name,
						file: params?.file ?? params?.target,
						symbol: params?.symbol_name ?? params?.after_symbol,
						ms: Date.now() - started,
						ok: !isErr,
					});
				}
			},
		} as any);
	}

	registerLogged({
		name: "code_env_keys",
		label: "List .env variable names",
		description:
			"Privacy-safe reader for .env files: returns ONLY sorted variable names (never values), plus an optional diff against .env.example.",
		parameters: Type.Object({
			file: Type.Optional(Type.String({ description: "Project-relative .env path (default: .env)" })),
			example_file: Type.Optional(Type.String({ description: "Optional example file to diff against (default: .env.example)" })),
			compare_example: Type.Optional(Type.Boolean({ description: "Set false to skip .env.example diff" })),
		}),
		execute: async (_id, params, _signal, _u, ctx) => {
			const res = readEnvKeys(ctx.cwd, params.file ?? ".env", {
				exampleFile: params.example_file,
				compareExample: params.compare_example,
			});
			const lines = [`${res.file} (${res.count} keys):`, ...res.keys.map((k) => `  ${k}`)];
			if (res.example_file) {
				lines.push(
					`diff vs ${res.example_file}:`,
					`  missing_in_env: ${res.missing_in_env?.length ? res.missing_in_env.join(", ") : "(none)"}`,
					`  extra_in_env: ${res.extra_in_env?.length ? res.extra_in_env.join(", ") : "(none)"}`,
				);
			}
			return ok(lines.join("\n"), res);
		},
	});

	registerLogged({
		name: "code_list_symbols",
		label: "List code symbols",
		description:
			"List a source file's header (package/imports) and top-level symbols (functions, methods, types/classes) with 1-based line ranges via real AST. Use before code_read_symbol / code_write_symbol. (For .gd files use gd_list_funcs.)",
		parameters: Type.Object({
			file: Type.String({ description: "Project-relative path, e.g. internal/server/handlers.go" }),
		}),
		execute: async (_id, params, _signal, _u, ctx) => {
			const { file, outline } = await listSymbols(ctx.cwd, params.file);
			const symLines = outline.symbols.map(
				(s) => `  [${s.kind}] ${s.qualifiedName || s.name} (L${s.startLine}-L${s.endLine}): ${s.signature}`,
			);
			const text = [
				`File: ${file}`,
				"Header:",
				outline.header || "(none)",
				`Symbols (${outline.symbols.length}):`,
				...(symLines.length ? symLines : ["  (none)"]),
			].join("\n");
			return ok(text, outline);
		},
	});

	registerLogged({
		name: "code_read_symbol",
		label: "Read code symbol",
		description: "Read the exact source lines of one symbol (function, method, or type) with 1-based line numbers.",
		parameters: Type.Object({
			file: Type.String({ description: "Project-relative path, e.g. internal/server/handlers.go" }),
			symbol_name: Type.String({ description: "Bare name or qualified name (e.g. HandleIndex or (*Server).HandleIndex)" }),
		}),
		execute: async (_id, params, _signal, _u, ctx) => {
			const res = await readSymbol(ctx.cwd, params.file, params.symbol_name);
			return ok(`${res.file} :: ${res.symbol.qualifiedName || res.symbol.name} (L${res.symbol.startLine}-L${res.symbol.endLine})\n${res.numbered}`, res);
		},
	});

	registerLogged({
		name: "code_new_file",
		label: "Create verified source file",
		description:
			"Create a new source file, run fast security/hygiene lint and compiler check, and delete it automatically if verification fails. Pass spec (preferred in hybrid mode—local GPU coder writes the file) or source (exact text), not both.",
		parameters: Type.Object({
			file: Type.String({ description: "Project-relative path for the new file, e.g. internal/server/health.go" }),
			source: Type.Optional(Type.String({ description: "Complete file source (pass this or spec, not both)" })),
			spec: Type.Optional(Type.String({ description: "Plain-language spec for the local GPU coder to write the whole file" })),
		}),
		execute: async (_id, params, signal, _u, ctx) => {
			const res = await withFileMutationQueue(resolve(ctx.cwd, params.file.replace(/^@/, "")), () =>
				newFile(ctx.cwd, params.file, params.source, { spec: params.spec, signal }),
			);
			const via = res.model ? ` via ${res.model} (attempt ${res.attempts})` : "";
			const warn = res.check.warnings.length ? `\nWarnings:\n${res.check.warnings.join("\n")}` : "";
			return ok(`Created and verified ${res.file}${via}.${warn}`, res);
		},
	});

	registerLogged({
		name: "code_write_symbol",
		label: "Write symbol with local coder",
		description:
			"DEFAULT tool for writing or updating any function/method/type in supported languages (.go, etc.) using the local GPU coder (coder14-ext; optional escalation via PI_WEB_CODER_ESCALATION), with automatic lint, compile check, retry, and revert on failure.",
		parameters: Type.Object({
			file: Type.String({ description: "Project-relative source path" }),
			spec: Type.String({ description: "Plain-language specification: signature, inputs, outputs, error handling, edge cases." }),
			symbol_name: Type.Optional(Type.String({ description: "Existing symbol to replace (omit to insert a new symbol)" })),
			after_symbol: Type.Optional(Type.String({ description: "Insert after this existing symbol (when symbol_name is omitted)" })),
		}),
		execute: async (_id, params, signal, _u, ctx) => {
			const res = await withFileMutationQueue(resolve(ctx.cwd, params.file.replace(/^@/, "")), () =>
				writeSymbol(ctx.cwd, {
					file: params.file,
					spec: params.spec,
					symbol_name: params.symbol_name,
					after_symbol: params.after_symbol,
					signal,
				}),
			);
			const esc = res.escalated ? " (escalated)" : "";
			return ok(
				`Local coder ${res.action} symbol in ${res.file} via ${res.model}${esc} (attempt ${res.attempts}).\n\n${res.source}`,
				res,
			);
		},
	});

	registerLogged({
		name: "code_patch_symbol",
		label: "Patch symbol directly (fallback)",
		description:
			"Fallback tool to replace or insert one symbol using exact source, verified with auto-revert. In hybrid mode, requires stateful: true and is gated to <=5 changed lines for replacements and <=15 lines for inserts, or fallback after code_write_symbol fails. Includes shrink-guard.",
		parameters: Type.Object({
			file: Type.String({ description: "Project-relative source path" }),
			source: Type.String({ description: "Complete symbol source" }),
			symbol_name: Type.Optional(Type.String({ description: "Existing symbol to replace (omit to insert)" })),
			after_symbol: Type.Optional(Type.String({ description: "Insert after this symbol (when symbol_name is omitted)" })),
			allow_shrink: Type.Optional(Type.Boolean({ description: "Set true only if intentionally shrinking a >=20-line symbol by >50%" })),
			allow_signature_change: Type.Optional(Type.Boolean({ description: "Set true only if intentionally changing a Go func/method signature; update the call sites too" })),
			stateful: Type.Optional(Type.Boolean({ description: "Required true in hybrid mode for surgical <=5-line edits or coder fallback" })),
		}),
		execute: async (_id, params, _signal, _u, ctx) => {
			const res = await withFileMutationQueue(resolve(ctx.cwd, params.file.replace(/^@/, "")), () =>
				patchSymbol(ctx.cwd, params),
			);
			const warn = res.check.warnings.length ? `\nWarnings:\n${res.check.warnings.join("\n")}` : "";
			return ok(`Patched (${res.action}) and verified ${res.file}.${warn}`, res);
		},
	});

	registerLogged({
		name: "code_delete_symbol",
		label: "Delete symbol",
		description: "Remove one symbol from a source file and verify the project still compiles (auto-reverts on failure).",
		parameters: Type.Object({
			file: Type.String({ description: "Project-relative source path" }),
			symbol_name: Type.String({ description: "Symbol name or qualified name to delete" }),
		}),
		execute: async (_id, params, _signal, _u, ctx) => {
			const res = await withFileMutationQueue(resolve(ctx.cwd, params.file.replace(/^@/, "")), () =>
				deleteSymbol(ctx.cwd, params.file, params.symbol_name),
			);
			return ok(`Deleted ${res.removed.qualifiedName || res.removed.name} from ${res.file} and verified.`, res);
		},
	});

	registerLogged({
		name: "code_move_symbol",
		label: "Move symbol between files atomically",
		description:
			"Atomically move one symbol (func, method, type, var, const) from one file to another in the same language, verify the project once, and revert both files on failure. Solves two-file redeclared/undefined catch-22s.",
		parameters: Type.Object({
			from_file: Type.String({ description: "Source project-relative path" }),
			to_file: Type.String({ description: "Destination project-relative path" }),
			symbol_name: Type.String({ description: "Symbol name or qualified name to move" }),
			after_symbol: Type.Optional(Type.String({ description: "Optional symbol in to_file to insert after" })),
		}),
		execute: async (_id, params, _signal, _u, ctx) => {
			const [first, second] = [
				resolve(ctx.cwd, params.from_file.replace(/^@/, "")),
				resolve(ctx.cwd, params.to_file.replace(/^@/, "")),
			].sort();
			const res = await withFileMutationQueue(first, () =>
				withFileMutationQueue(second, () =>
					moveSymbol(ctx.cwd, params.from_file, params.to_file, params.symbol_name, params.after_symbol),
				),
			);
			return ok(`Moved ${res.moved.qualifiedName || res.moved.name} from ${res.fromFile} -> ${res.toFile} and verified.`, res);
		},
	});

	registerLogged({
		name: "code_check",
		label: "Verify code, templates & fast security lint",
		description:
			"Run fast (<50ms) security/XSS/secret lint, template syntax validation (html/template), and compiler/vet checks on the project.",
		parameters: Type.Object({
			files: Type.Optional(Type.Array(Type.String(), { description: "Optional project-relative files to lint (compiler checks project)" })),
		}),
		execute: async (_id, params, _signal, _u, ctx) => {
			const res = await checkProject(ctx.cwd, params.files);
			const parts = [res.ok ? "code_check: OK" : "code_check: FAILED"];
			if (res.errors.length) parts.push("Errors:\n" + res.errors.join("\n"));
			if (res.warnings.length) parts.push("Warnings:\n" + res.warnings.join("\n"));
			return res.ok ? ok(parts.join("\n"), res) : fail(parts.join("\n"));
		},
	});

	registerLogged({
		name: "code_run",
		label: "Run project",
		description:
			"Run the project for a bounded number of frames (Godot: main scene, or a SceneTree script via script) and report error lines. Not supported for every language; returns an error when the language has no run capability.",
		parameters: Type.Object({
			frames: Type.Optional(Type.Number({ description: "Frames to run for the main scene (default 120, max 3000)" })),
			script: Type.Optional(Type.String({ description: "Optional script to run instead of the main scene (Godot: a SceneTree .gd file)" })),
		}),
		execute: async (_id, params, _signal, _u, ctx) => {
			const res = await runProject(ctx.cwd, { frames: params.frames, script: params.script });
			const head = res.ok ? "OK" : "FAILED";
			const detail = res.errors.length ? `\n${res.errors.join("\n")}` : "\n(no error lines)";
			const text = `code_run ${head}: ${res.ms}ms${detail}`;
			return res.ok ? ok(text, res) : fail(text);
		},
	});

	registerLogged({
		name: "code_change_signature",
		label: "Change function signature",
		description:
			"Change one function's parameter list and update its call sites in one step. Every project call is checked by argument count against the new list; pass call_edits for calls that do not fit. Any compile failure reverts every touched file. Not supported for every language.",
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
		execute: async (_id, params, _signal, _u, ctx) => {
			const res = await withFileMutationQueue(resolve(ctx.cwd, params.file.replace(/^@/, "")), () =>
				changeSignature(ctx.cwd, params.file, params.func_name, params.params, { callEdits: params.call_edits }),
			);
			return ok(
				`Changed ${res.funcName} in ${res.file} to (${params.params}). Call sites updated: ${res.callsUpdated}. Compile check: OK`,
				res,
			);
		},
	});

	registerLogged({
		name: "code_test",
		label: "Run sandboxed tests",
		description: "Run project tests in a sandboxed temp directory with race detection and a hard timeout.",
		parameters: Type.Object({
			filter: Type.Optional(Type.String({ description: "Optional test name regex (e.g. TestHandler)" })),
			target: Type.Optional(Type.String({ description: "Optional package/file target (default: ./...)" })),
			timeout_ms: Type.Optional(Type.Number({ description: "Hard timeout in milliseconds (default: 60000)" })),
		}),
		execute: async (_id, params, _signal, _u, ctx) => {
			const res = await testProject(ctx.cwd, {
				filter: params.filter,
				target: params.target,
				timeoutMs: params.timeout_ms,
			});
			const status = res.timedOut ? "TIMED OUT" : res.ok ? "PASS" : "FAIL";
			const summary = `code_test: ${status} (passed=${res.passed}, failed=${res.failed}, skipped=${res.skipped}, ${res.ms}ms)`;
			const text = `${summary}\n${res.output}`.trim();
			return res.ok ? ok(text, res) : fail(text);
		},
	});

	registerLogged({
		name: "code_new_test",
		label: "Scaffold TDD test file",
		description:
			"Scaffold a failing TDD test file (unit test or HTTP handler test using httptest) so you can follow Red -> Green -> Refactor.",
		parameters: Type.Object({
			target: Type.String({ description: "Target source file or package dir, e.g. internal/server/handlers.go" }),
			http_handler: Type.Optional(Type.Boolean({ description: "Set true to scaffold an HTTP handler test (httptest)" })),
		}),
		execute: async (_id, params, _signal, _u, ctx) => {
			const res = await newTest(ctx.cwd, params.target, { httpHandler: params.http_handler });
			return ok(`Scaffolded failing TDD test: ${res.file}\n\n${res.content}`, res);
		},
	});

	registerLogged({
		name: "sec_scan",
		label: "Run security audit (SAST, vulns, secrets)",
		description:
			"Run on-demand security scanners (gosec, govulncheck, gitleaks) against the project and report findings.",
		parameters: Type.Object({
			timeout_ms: Type.Optional(Type.Number({ description: "Hard timeout in milliseconds per tool (default: 120000)" })),
		}),
		execute: async (_id, params, _signal, _u, ctx) => {
			const res = await secScanProject(ctx.cwd, { timeoutMs: params.timeout_ms });
			const lines = [
				`sec_scan: ${res.ok ? "CLEAN" : "FINDINGS"} (${res.findings.length} findings, ${res.ms}ms)`,
				`tools run: ${res.toolsRun.join(", ") || "(none)"}`,
			];
			if (res.skippedTools.length) lines.push(`skipped (not installed): ${res.skippedTools.join(", ")}`);
			for (const f of res.findings) {
				const loc = f.file ? `${f.file}${f.line ? `:${f.line}` : ""} ` : "";
				lines.push(`  [${f.severity.toUpperCase()}] (${f.tool}) ${loc}${f.message}`);
			}
			return res.ok ? ok(lines.join("\n"), res) : fail(lines.join("\n"));
		},
	});
}
