// Loads the Godot extension tools with a stub pi API and runs them against a temp copy of the fixture project.
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, copyFileSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const EXT = join(here, "..", "extensions");

export function exec(cmd, args, opts = {}) {
	return new Promise((resolve) => {
		const child = spawn(cmd, args, { cwd: opts.cwd });
		let stdout = "";
		let stderr = "";
		let killed = false;
		child.stdout.on("data", (d) => (stdout += d));
		child.stderr.on("data", (d) => (stderr += d));
		const timer = opts.timeout ? setTimeout(() => { killed = true; child.kill("SIGKILL"); }, opts.timeout) : null;
		child.on("error", (e) => (stderr += String(e)));
		child.on("close", (code) => {
			clearTimeout(timer);
			resolve({ stdout, stderr, code, killed });
		});
	});
}

/** Fresh copy of the extension files plus stub packages, so each run imports a clean module instance. */
export async function loadTools(logDir) {
	const dir = mkdtempSync(join(tmpdir(), "gdtools-ext-"));
	cpSync(join(here, "stubs", "node_modules"), join(dir, "node_modules"), { recursive: true });
	mkdirSync(join(dir, "extensions"), { recursive: true });
	for (const f of ["godot-tools.ts", "guard.ts"]) copyFileSync(join(EXT, f), join(dir, "extensions", f));
	mkdirSync(join(dir, "code"), { recursive: true });
	for (const f of ["gdscript-adapter.ts", "types.ts"]) copyFileSync(join(here, "..", "code", f), join(dir, "code", f));
	process.env.PI_AGENT_LOG_DIR = logDir;
	const tools = {};
	const pi = {
		registerTool: (t) => (tools[t.name] = t),
		on: () => {},
		exec,
	};
	const mod = await import(join(dir, "extensions", "godot-tools.ts"));
	mod.default(pi);
	return tools;
}

/** Temp copy of tests/fixture with an optional extra file set. Returns the project root. */
export function makeProject(extra = {}) {
	const root = mkdtempSync(join(tmpdir(), "gdproj-"));
	cpSync(join(here, "fixture"), root, { recursive: true });
	for (const [rel, text] of Object.entries(extra)) {
		mkdirSync(dirname(join(root, rel)), { recursive: true });
		writeFileSync(join(root, rel), text);
	}
	return root;
}

export const ctxFor = (cwd) => ({ cwd, hasUI: false });

export function readText(path) {
	return readFileSync(path, "utf8");
}

/** Run one tool call and return { isError, text }. */
export async function call(tools, name, params, cwd) {
	const r = await tools[name].execute("t", params, undefined, undefined, ctxFor(cwd));
	return { isError: !!r.isError, text: r.content.map((c) => c.text ?? "").join("\n") };
}
