#!/usr/bin/env node
// Scaffolds a new code_* language adapter, test file, and optional stack skill.
// Never edits existing files; prints the registration snippet for code/engine.ts.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const AGENT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

function usage(exitCode = 0) {
	console.log(
		`Usage: node ~/.pi/agent/scripts/new-language.mjs --id <lang> --ext <.ext,...> --marker <file,...> [--skill <stack>] [--dry-run]

Options:
  --id <name>        Adapter id (lowercase, e.g. rust, php, lua)
  --ext <.a,.b>      Comma-separated file extensions (leading dot added if omitted)
  --marker <a,b>     Comma-separated project root markers (e.g. Cargo.toml)
  --skill <name>     Optional stack skill to scaffold under skills/<name>/SKILL.md
  --dry-run          Print what would be created without writing files
  -h, --help         Show this help`,
	);
	process.exit(exitCode);
}

function parseArgs(argv) {
	const out = { id: "", ext: [], marker: [], skill: "", dryRun: false };
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === "-h" || a === "--help") usage(0);
		else if (a === "--dry-run") out.dryRun = true;
		else if (a === "--id") out.id = (argv[++i] || "").trim().toLowerCase();
		else if (a === "--ext") {
			out.ext = (argv[++i] || "")
				.split(",")
				.map((s) => s.trim().toLowerCase())
				.filter(Boolean)
				.map((s) => (s.startsWith(".") ? s : `.${s}`));
		} else if (a === "--marker") {
			out.marker = (argv[++i] || "")
				.split(",")
				.map((s) => s.trim())
				.filter(Boolean);
		} else if (a === "--skill") out.skill = (argv[++i] || "").trim().toLowerCase();
		else {
			console.error(`Unknown argument: ${a}`);
			usage(1);
		}
	}
	if (!out.id || !/^[a-z][a-z0-9_-]*$/.test(out.id)) {
		console.error("Error: --id is required and must match /^[a-z][a-z0-9_-]*$/");
		usage(1);
	}
	if (!out.ext.length) {
		console.error("Error: --ext is required (e.g. --ext .rs)");
		usage(1);
	}
	if (!out.marker.length) {
		console.error("Error: --marker is required (e.g. --marker Cargo.toml)");
		usage(1);
	}
	return out;
}

function toCamel(id) {
	return id.replace(/[-_]([a-z0-9])/g, (_, c) => c.toUpperCase());
}

function adapterTemplate({ id, ext, marker }) {
	const varName = `${toCamel(id)}Adapter`;
	return `import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { runFastLint } from "./lint.ts";
import type { CheckResult, FileOutline, LanguageAdapter, SecScanResult, SymbolInfo, TestResult } from "./types.ts";

const DEFAULT_CHECK_TIMEOUT_MS = 30_000;
const DEFAULT_TEST_TIMEOUT_MS = 60_000;
const DEFAULT_SEC_TIMEOUT_MS = 60_000;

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
			resolvePromise({ code: 1, stdout, stderr: \`\${stderr}\\n\${err.message}\`.trim(), timedOut });
		});
	});
}

export const ${varName}: LanguageAdapter = {
	id: ${JSON.stringify(id)},
	extensions: ${JSON.stringify(ext)},
	projectMarkers: ${JSON.stringify(marker)},
	coderRules: [
		"Match the existing file style and idioms.",
		"Return complete, compilable symbol source with no markdown fences.",
	].join("\\n"),

	async listSymbols(_filePath: string, source: string): Promise<FileOutline> {
		const lines = source.split("\\n");
		const symbols: SymbolInfo[] = [];
		// TODO: parse top-level symbols (1-based inclusive startLine/endLine, include attached doc comments).
		void lines;
		return { header: "", symbols };
	},

	fastLint(filePath: string, source: string) {
		return runFastLint(filePath, source);
	},

	async check(_projectRoot: string, _files?: string[]): Promise<CheckResult> {
		// TODO: run compiler/typechecker with DEFAULT_CHECK_TIMEOUT_MS.
		void resolveBin;
		void runCmd;
		void DEFAULT_CHECK_TIMEOUT_MS;
		return { ok: true, errors: [], warnings: [] };
	},

	async test(_projectRoot: string, opts?: { filter?: string; target?: string; timeoutMs?: number }): Promise<TestResult> {
		const started = Date.now();
		void opts;
		void DEFAULT_TEST_TIMEOUT_MS;
		// TODO: run test runner in a sandboxed temp env and parse counts.
		return {
			ok: false,
			passed: 0,
			failed: 0,
			skipped: 0,
			output: "${id}Adapter.test() is not implemented yet.",
			ms: Date.now() - started,
			timedOut: false,
		};
	},

	scaffoldTest(_projectRoot: string, target: string) {
		const path = target.replace(/(\\.[^.]+)$/, "_test$1");
		return {
			path,
			content: "// TODO: failing TDD test stub\\n",
		};
	},

	async secScan(_projectRoot: string, opts?: { timeoutMs?: number }): Promise<SecScanResult> {
		const started = Date.now();
		void opts;
		void DEFAULT_SEC_TIMEOUT_MS;
		// TODO: run installed security scanners; report missing binaries in skippedTools.
		return {
			ok: true,
			findings: [],
			toolsRun: [],
			skippedTools: [],
			ms: Date.now() - started,
		};
	},
};
`;
}

function testTemplate({ id, ext, marker }) {
	const sampleFile = `sample${ext[0]}`;
	const firstMarker = marker[0];
	return `import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const engine = await import(join(import.meta.dirname, "..", "code", "engine.ts"));

function makeFixture() {
	const dir = mkdtempSync(join(tmpdir(), "code-${id}-fixture-"));
	writeFileSync(join(dir, ${JSON.stringify(firstMarker)}), "");
	writeFileSync(join(dir, ${JSON.stringify(sampleFile)}), "// sample ${id} file\\n");
	return dir;
}

describe("code_* engine + ${id} adapter", () => {
	let dir;
	beforeEach(() => {
		engine.resetCoderFailureTracking();
		dir = makeFixture();
	});

	it("routes ${ext[0]} files to the ${id} adapter", async () => {
		try {
			const adapter = engine.adapterForFile(${JSON.stringify(sampleFile)});
			assert.equal(adapter.id, ${JSON.stringify(id)});
			const { outline } = await engine.listSymbols(dir, ${JSON.stringify(sampleFile)});
			assert.ok(Array.isArray(outline.symbols));
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("runs checkProject without crashing", async () => {
		try {
			const res = await engine.checkProject(dir, [${JSON.stringify(sampleFile)}]);
			assert.equal(typeof res.ok, "boolean");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
`;
}

function skillTemplate({ skill, id, marker }) {
	return `---
name: ${skill}
description: ${id} / ${skill} rules: code_* symbol edits, TDD workflow, and security defaults. Load when working in ${id} projects (${marker.join(", ")}).
---

# ${skill}

## Editing
- Prefer \`code_list_symbols\`, \`code_read_symbol\`, \`code_write_symbol\` (fallback: \`code_patch_symbol\`), and \`code_delete_symbol\` over raw \`write\`/\`edit\`.
- Run \`code_check\` after any manual edit.

## Testing (Soft TDD)
- Scaffold with \`code_new_test\`, confirm Red, implement, confirm Green with \`code_test\`.

## Security
- Run \`sec_scan\` before finishing web or auth changes.
`;
}

function writeOnce(filePath, content, dryRun) {
	if (existsSync(filePath)) {
		console.error(`Refusing to overwrite existing file: ${filePath}`);
		process.exit(1);
	}
	if (dryRun) {
		console.log(`[dry-run] would create ${filePath}`);
		return;
	}
	mkdirSync(dirname(filePath), { recursive: true });
	writeFileSync(filePath, content, "utf8");
	console.log(`Created ${filePath}`);
}

const opts = parseArgs(process.argv.slice(2));
const varName = `${toCamel(opts.id)}Adapter`;

const adapterPath = join(AGENT_DIR, "code", `${opts.id}-adapter.ts`);
const testPath = join(AGENT_DIR, "tests", `code-${opts.id}.test.mjs`);
const skillPath = opts.skill ? join(AGENT_DIR, "skills", opts.skill, "SKILL.md") : "";

writeOnce(adapterPath, adapterTemplate(opts), opts.dryRun);
writeOnce(testPath, testTemplate(opts), opts.dryRun);
if (skillPath) {
	writeOnce(skillPath, skillTemplate(opts), opts.dryRun);
}

console.log(`
Next steps:
  1. Register in ~/.pi/agent/code/engine.ts (before shAdapter):
       import { ${varName} } from "./${opts.id}-adapter.ts";
       // add ${varName} to ADAPTERS before shAdapter
  2. Fill in the TODOs in ${adapterPath}
  3. Run tests:
       node --test ${testPath}
       ~/.pi/agent/tests/run.sh
  4. Full runbook: ~/.pi/agent/code/ADDING_A_LANGUAGE.md`);
