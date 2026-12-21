import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

// Guards against the driver writing into other projects, leaking secrets, or overwriting files it never read.
// (Incident 2026-10-20: a test run from /tmp searched $HOME and rewrote a file in another project.)
// Rules:
//   1. write/edit must stay inside the session's working directory.
//   1b. Scratch exception: write/edit may go to the OS temp dir (/tmp) for non-.gd files, outside the working directory.
//   2. write may not replace an existing file the session has not read first.
//   3. write and edit may not touch any .gd file inside a Godot project, new or existing: that bypasses the code_* compile
//      check and revert-on-failure.
//   4. bash may not write to or delete a .gd file inside a Godot project: redirects (> >>), rm, mv, cp (destination),
//      tee, truncate, sed -i. Reads (cat, grep, godot) are allowed.
//   4b. bash may not run git checkout, restore, reset, clean or stash inside a detected project (godot, go, python, node, c).
//       stash list/show stay allowed. Read-only git (status, diff, log) is fine.
//   5. Privacy: read, write, edit, and bash may not access secret files (.env, .env.* except example/sample/template/dist,
//      *.pem, *.key, *.p12, *.pfx, private SSH keys, credentials.json, .npmrc, .pypirc, .netrc).
//      Use code_env_keys to inspect .env variable names safely without exposing values.

const PROTECTED = [/(^|\/)\.git(\/|$)/];
const SAFE_ENV_SUFFIX = /^\.env\.(example|sample|template|dist)$/i;

export type ProjectKind = "godot" | "go" | "python" | "node" | "c";

const PROJECT_MARKERS: Record<ProjectKind, string[]> = {
	godot: ["project.godot"],
	go: ["go.mod"],
	python: ["pyproject.toml"],
	node: ["package.json", "tsconfig.json"],
	c: ["CMakeLists.txt", "Makefile"],
};

/** True when target is a secret/credential file whose contents must never enter LLM context. */
export function isSecretFile(target: string): boolean {
	const name = basename(target.replace(/\/+$/, ""));
	if (!name) return false;
	const lower = name.toLowerCase();
	if (SAFE_ENV_SUFFIX.test(name)) return false;
	if (lower === ".env" || lower.startsWith(".env.")) return true;
	if (/\.(pem|key|p12|pfx)$/.test(lower)) return true;
	if (/^id_(rsa|ed25519|ecdsa|dsa)(\..+)?$/.test(lower) && !lower.endsWith(".pub")) return true;
	if (lower === "credentials.json" || /^service[-_]?account.*\.json$/.test(lower)) return true;
	if (lower === ".npmrc" || lower === ".pypirc" || lower === ".netrc") return true;
	return false;
}

/** First secret-looking path token referenced in a bash command, if any. */
export function bashSecretTarget(command: string): string | undefined {
	for (const raw of command.split(/[\s;&|<>()'"`]+/)) {
		if (!raw) continue;
		const token = raw.includes("=") && !raw.startsWith(".") ? raw.slice(raw.indexOf("=") + 1) : raw;
		if (!token || token.startsWith("-")) continue;
		if (isSecretFile(token)) return token;
	}
	return undefined;
}

/** Detected project kinds by walking up from dir to filesystem root. */
export function detectProjectKinds(dir: string): ProjectKind[] {
	const found = new Set<ProjectKind>();
	for (let d = resolve(dir); ; d = dirname(d)) {
		for (const [kind, markers] of Object.entries(PROJECT_MARKERS) as [ProjectKind, string[]][]) {
			if (markers.some((m) => existsSync(join(d, m)))) found.add(kind);
		}
		if (dirname(d) === d) break;
	}
	return [...found];
}

export function insideRoot(root: string, target: string): boolean {
	const rel = relative(root, target);
	return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel) && !rel.split(sep).includes(".."));
}

/** True when target is a .gd file and a project.godot sits between target and root (inclusive). */
export function isGodotScript(root: string, target: string): boolean {
	if (!target.endsWith(".gd")) return false;
	let dir = dirname(target);
	while (insideRoot(root, dir)) {
		if (existsSync(join(dir, "project.godot"))) return true;
		if (dir === root) break;
		dir = dirname(dir);
	}
	return false;
}

/** Paths a bash command would write to or delete. Heuristic: redirects, and the target args of common write verbs. */
export function bashWriteTargets(command: string): string[] {
	const targets: string[] = [];
	for (const m of command.matchAll(/(?:^|[\s;&|])\d*>>?\s*([^\s;&|<>]+)/g)) targets.push(m[1]);
	for (const segment of command.split(/[;&|]+/)) {
		const words = segment.trim().split(/\s+/).map((w) => w.replace(/^["']|["']$/g, "")).filter(Boolean);
		const [verb, ...args] = words;
		if (!verb) continue;
		if (verb === "rm" || verb === "tee" || verb === "truncate" || verb === "mv") targets.push(...args.filter((a) => !a.startsWith("-")));
		else if (verb === "cp" && args.length) targets.push(args[args.length - 1]);
		else if (verb === "sed" && args.some((a) => /^-[a-zA-Z]*i/.test(a))) targets.push(...args.slice(-1));
	}
	return targets;
}

/** The working-tree-discarding git verb in a command (checkout, restore, reset, clean, stash), if any. */
export function gitDiscardVerb(command: string): string | undefined {
	for (const segment of command.split(/[;&|]+/)) {
		const words = segment.trim().split(/\s+/).filter(Boolean);
		if (words[0] !== "git") continue;
		let i = 1;
		while (i < words.length && words[i].startsWith("-")) i += words[i] === "-C" || words[i] === "-c" ? 2 : 1;
		const verb = words[i];
		if (verb === "stash" && ["list", "show"].includes(words[i + 1])) continue;
		if (["checkout", "restore", "reset", "clean", "stash"].includes(verb)) return verb;
	}
	return undefined;
}

/** True when a project.godot sits in dir or any parent. */
export function inGodotProject(dir: string): boolean {
	return detectProjectKinds(dir).includes("godot");
}

/** True when target is a .go file and a go.mod sits between target and root (inclusive). */
/** True when target lives in pi's own code tooling (~/.pi/agent/code). Those files have no project marker, so they are always gated. */
export function isToolingCodeFile(target: string, agentDir = join(homedir(), ".pi", "agent")): boolean {
	return (target.endsWith(".go") || target.endsWith(".py")) && insideRoot(resolve(agentDir, "code"), resolve(target));
}

export function isGoSource(root: string, target: string): boolean {
	if (!target.endsWith(".go")) return false;
	if (isToolingCodeFile(target)) return true;
	let dir = dirname(target);
	while (insideRoot(root, dir)) {
		if (existsSync(join(dir, "go.mod"))) return true;
		if (dir === root) break;
		dir = dirname(dir);
	}
	return false;
}

/** True when target is a .py file and a pyproject.toml sits between target and root (inclusive). */
export function isPythonSource(root: string, target: string): boolean {
	if (!target.endsWith(".py")) return false;
	if (isToolingCodeFile(target)) return true;
	let dir = dirname(target);
	while (insideRoot(root, dir)) {
		if (existsSync(join(dir, "pyproject.toml"))) return true;
		if (dir === root) break;
		dir = dirname(dir);
	}
	return false;
}

/** True when a command invokes `pytest` (directly or via `uv run pytest` / `python -m pytest`) inside a Python project. */
export function runsPytestCli(command: string): boolean {
	for (const segment of command.split(/[;&|]+/)) {
		const words = segment.trim().split(/\s+/).filter(Boolean);
		let i = 0;
		while (i < words.length && (/^[A-Za-z_]\w*=/.test(words[i]) || words[i] === "env" || words[i] === "timeout")) {
			if (words[i] === "timeout") i += 2;
			else i += 1;
		}
		const bin = words[i]?.split("/").pop();
		if (bin === "pytest") return true;
		if (bin === "uv" && words[i + 1] === "run" && words.slice(i + 2).some((w) => w === "pytest" || w.endsWith("/pytest"))) return true;
		if ((bin === "python" || bin === "python3") && words[i + 1] === "-m" && words[i + 2] === "pytest") return true;
	}
	return false;
}

/** True when a command invokes `go test` directly inside a Go project. */
export function runsGoTestCli(command: string): boolean {
	for (const segment of command.split(/[;&|]+/)) {
		const words = segment.trim().split(/\s+/).filter(Boolean);
		let i = 0;
		while (i < words.length && (/^[A-Za-z_]\w*=/.test(words[i]) || words[i] === "env" || words[i] === "timeout")) {
			if (words[i] === "timeout") i += 2;
			else i += 1;
		}
		const bin = words[i]?.split("/").pop();
		if (bin === "go" && words[i + 1] === "test") return true;
	}
	return false;
}

/** True when a command invokes the godot CLI (other than --version/--help). */
export function runsGodotCli(command: string): boolean {
	for (const segment of command.split(/[;&|]+/)) {
		const words = segment.trim().split(/\s+/).filter(Boolean);
		let i = 0;
		while (i < words.length && (/^[A-Za-z_]\w*=/.test(words[i]) || words[i] === "env" || words[i] === "timeout")) {
			if (words[i] === "timeout") i += 2;
			else i += 1;
		}
		const bin = words[i]?.split("/").pop();
		if (bin === "godot" || bin === "godot4") {
			const args = words.slice(i + 1);
			if (args.length === 1 && (args[0] === "--version" || args[0] === "--help" || args[0] === "-h")) continue;
			return true;
		}
	}
	return false;
}

/** True when a bash command reads or dumps keyring secrets (secret-tool, gnome-keyring, kwallet, pass). */
export function bashKeychainAccess(command: string): boolean {
	if (/\bsecret-tool\b/.test(command)) return true;
	if (/\b(?:kwallet-query|kwalletcli|pass)\s+(?:show|-c|--clip|ls|find|grep)\b/.test(command)) return true;
	if (/\.local\/share\/(?:keyrings|kwalletd)/.test(command)) return true;
	if (/\.gnupg\b|\.password-store\b/.test(command)) return true;
	return false;
}

export function decideBash(cwd: string, command: string): { block: true; reason: string } | undefined {
	const root = resolve(cwd);
	if (bashKeychainAccess(command)) {
		return {
			block: true,
			reason: `bash blocked: keychain or password-store access. Secret values must not enter context. Ask the user to run it in their own terminal, or use api_call (the keychain is read inside the tool, never returned).`,
		};
	}
	const secret = bashSecretTarget(command);
	if (secret) {
		const envHint = /^\.env(\.|$)/i.test(basename(secret)) ? " Use code_env_keys for .env variable names only." : "";
		return {
			block: true,
			reason: `bash blocked: references secret file ${secret} (values must not enter context or be modified via bash).${envHint}`,
		};
	}
	const kinds = detectProjectKinds(root);
	const gitVerb = gitDiscardVerb(command);
	if (gitVerb && kinds.length > 0) {
		return {
			block: true,
			reason: `bash blocked: git ${gitVerb} can discard uncommitted changes with no verification. Read-only git (status, diff, log) is fine. Ask the user before discarding work.`,
		};
	}
	const godot = kinds.includes("godot");
	const isGo = kinds.includes("go");
	const isPy = kinds.includes("python");
	for (const raw of bashWriteTargets(command)) {
		const target = resolve(root, raw.replace(/^@/, "").replace(/^~(?=\/)/, homedir()));
		if (isPiExtensionEntry(target)) {
			return {
				block: true,
				reason: `bash blocked: writes or deletes ${raw}, a pi extension entry. Shell writes skip the startup-contract check and automatic revert. Use write/edit instead (or ask the user to delete).`,
			};
		}
		if (isGodotScript(root, target)) {
			return {
				block: true,
				reason: `bash blocked: writes or deletes ${raw}, a GDScript file. Shell writes skip the compile check and the automatic revert. Use code_new_file, code_write_symbol, code_patch_symbol or code_delete_symbol (gd_* is the deprecated fallback). Deleting a script: ask the user.`,
			};
		}
		if (isGoSource(root, target)) {
			return {
				block: true,
				reason: `bash blocked: writes or deletes ${raw}, a Go source file. Shell writes skip fast security lint, go vet/build, and automatic revert. Use code_new_file, code_write_symbol, code_patch_symbol, or code_delete_symbol.`,
			};
		}
		if (isPythonSource(root, target)) {
			return {
				block: true,
				reason: `bash blocked: writes or deletes ${raw}, a Python source file. Shell writes skip fast security lint, ruff/pyright, and automatic revert. Use code_new_file, code_write_symbol, code_patch_symbol, or code_delete_symbol.`,
			};
		}
	}
	if (godot && /\b(?:python3?|node|perl|ruby)\b/.test(command) && /\.gd\b/.test(command)) {
		return {
			block: true,
			reason: `bash blocked: inline script runners (python/node/perl/ruby) may not touch .gd files inside a Godot project. Use code_* tools instead.`,
		};
	}
	if (/\b(?:python3?|node|perl|ruby)\b/.test(command) && /(?:^|[\s"'=~\/])extensions\/\S*\.(?:ts|js)\b/.test(command) && !/^\s*node\s+\S*check-extensions\.mjs\b/.test(command) && !/^\s*node\s+--test\b/.test(command)) {
		return {
			block: true,
			reason: `bash blocked: inline script runners (python/node/perl/ruby) may not touch pi extension entries under extensions/. Shell writes skip the startup-contract check and automatic revert. Use write/edit instead.`,
		};
	}
	if (isGo && /\b(?:python3?|node|perl|ruby)\b/.test(command) && /\.go\b/.test(command)) {
		return {
			block: true,
			reason: `bash blocked: inline script runners (python/node/perl/ruby) may not touch .go files inside a Go project. Use code_* tools instead.`,
		};
	}
	if (isPy && /\b(?:python3?|node|perl|ruby)\b/.test(command) && /\.py\b/.test(command) && !/^\s*(?:python3?)\s+[^\s-]+\.py\b/.test(command)) {
		return {
			block: true,
			reason: `bash blocked: inline script runners may not mutate .py files inside a Python project. Use code_* tools instead.`,
		};
	}
	if (godot && runsGodotCli(command)) {
		return {
			block: true,
			reason: `bash blocked: do not run godot directly in bash inside a Godot project (unbounded runs can hang the session). Use gd_e2e (tests), gd_run (scene/script run), or gd_check (compile check).`,
		};
	}
	if (isGo && runsGoTestCli(command)) {
		return {
			block: true,
			reason: `bash blocked: do not run 'go test' directly in bash inside a Go project. Use code_test (sandboxed TMPDIR, race detector, hard timeout).`,
		};
	}
	if (isPy && runsPytestCli(command)) {
		return {
			block: true,
			reason: `bash blocked: do not run pytest directly in bash inside a Python project. Use code_test (sandboxed TMPDIR, hard timeout).`,
		};
	}
	return undefined;
}

export function decideRead(rawPath: string, cwd: string): { block: true; reason: string } | undefined {
	const root = resolve(cwd);
	const target = resolve(root, rawPath.replace(/^@/, ""));
	if (isSecretFile(target)) {
		const envHint = /^\.env(\.|$)/i.test(basename(target)) ? " For .env variable names only, use code_env_keys." : "";
		return {
			block: true,
			reason: `read blocked: ${rawPath} is a secret file (values must not enter context).${envHint}`,
		};
	}
	return undefined;
}

export function decide(
	toolName: string,
	rawPath: string,
	cwd: string,
	readSet: Set<string>,
): { block: true; reason: string } | undefined {
	const root = resolve(cwd);
	const target = resolve(root, rawPath.replace(/^@/, ""));

	const scratch = !target.endsWith(".gd") && insideRoot(resolve(tmpdir()), target);
	if (!insideRoot(root, target) && !scratch) {
		return { block: true, reason: `${toolName} blocked: ${rawPath} is outside the working directory ${root}. Work from that directory or ask the user. Scratch files may go in ${resolve(tmpdir())}.` };
	}
	if (PROTECTED.some((re) => re.test(target)) || isSecretFile(target)) {
		return { block: true, reason: `${toolName} blocked: ${rawPath} is a protected or secret path.` };
	}
	if (toolName === "write" && existsSync(target) && !readSet.has(target)) {
		return { block: true, reason: `write blocked: ${rawPath} exists and was not read in this session. Call read on it first, then use edit (or code_* for .gd files). Do not rewrite it blind.` };
	}
	if ((toolName === "write" || toolName === "edit") && isGodotScript(root, target)) {
		return {
			block: true,
			reason: `${toolName} blocked: ${rawPath} is a GDScript file. ${toolName} skips the compile check and the automatic revert. Use code_new_file (new file), code_write_symbol (coder), code_patch_symbol (stateful fallback), or code_delete_symbol. gd_* is the deprecated fallback.`,
		};
	}
	if ((toolName === "write" || toolName === "edit") && isGoSource(root, target)) {
		return {
			block: true,
			reason: `${toolName} blocked: ${rawPath} is a Go source file. ${toolName} skips fast security lint, go vet/build, and automatic revert. Use code_new_file, code_write_symbol (local coder), code_patch_symbol (stateful fallback), or code_delete_symbol.`,
		};
	}
	if ((toolName === "write" || toolName === "edit") && isPythonSource(root, target)) {
		return {
			block: true,
			reason: `${toolName} blocked: ${rawPath} is a Python source file. ${toolName} skips fast security lint, ruff/pyright, and automatic revert. Use code_new_file, code_write_symbol (local coder), code_patch_symbol (stateful fallback), or code_delete_symbol.`,
		};
	}
	return undefined;
}

export type ExtensionSnapshot = { path: string; existed: boolean; content: Buffer | null };

const CHECK_TIMEOUT_MS = 5000;

// True for a file pi auto-loads from extensions/: top-level .ts or .js, or index.ts or index.js one folder down. node_modules is never an entry.
export function isPiExtensionEntry(targetPath: string, agentDir = join(homedir(), ".pi", "agent")): boolean {
	const extDir = resolve(agentDir, "extensions");
	const target = resolve(targetPath);
	const rel = relative(extDir, target);
	if (rel.startsWith("..") || isAbsolute(rel)) return false;
	const parts = rel.split(sep);
	if (parts.includes("node_modules")) return false;
	if (parts.length === 1) return /\.(ts|js)$/.test(parts[0]);
	if (parts.length === 2) return /^index\.(ts|js)$/.test(parts[1]);
	return false;
}

export function snapshotExtension(targetPath: string): ExtensionSnapshot {
	const path = resolve(targetPath);
	if (!existsSync(path)) return { path, existed: false, content: null };
	return { path, existed: true, content: readFileSync(path) };
}

type CheckRunner = (script: string) => string;

const defaultCheckRunner: CheckRunner = (script) =>
	execFileSync(process.execPath, [script], { encoding: "utf8", timeout: CHECK_TIMEOUT_MS, stdio: ["ignore", "pipe", "pipe"] });

/** Runs the startup contract after an extensions/ edit. On failure restores the snapshot and returns the reason. */
export function revertIfBroken(
	snapshot: ExtensionSnapshot,
	agentDir = join(homedir(), ".pi", "agent"),
	runner: CheckRunner = defaultCheckRunner,
): { ok: true } | { ok: false; reason: string } {
	try {
		runner(join(agentDir, "scripts", "check-extensions.mjs"));
		return { ok: true };
	} catch (err) {
		const e = err as { stdout?: string; stderr?: string; signal?: string; message?: string };
		const output = `${e.stderr ?? ""}${e.stdout ?? ""}`.trim();
		const reason = e.signal ? `startup check timed out after ${CHECK_TIMEOUT_MS}ms` : output || e.message || "startup check failed";
		if (snapshot.existed && snapshot.content) writeFileSync(snapshot.path, snapshot.content);
		else if (!snapshot.existed && existsSync(snapshot.path)) unlinkSync(snapshot.path);
		return { ok: false, reason };
	}
}

let sessionId: string | undefined;
const extensionSnapshots = new Map<string, ExtensionSnapshot>();

function logGuard(entry: Record<string, unknown>) {
	try {
		const dir = process.env.PI_AGENT_LOG_DIR || join(homedir(), ".pi", "agent", "logs");
		mkdirSync(dir, { recursive: true });
		appendFileSync(join(dir, "local-routing.jsonl"), `${JSON.stringify({ ts: new Date().toISOString(), session: sessionId ?? process.env.PI_SESSION_ID, role: "guard", ...entry })}\n`);
	} catch {
		// Logging must never break a tool call.
	}
}

export default function (pi: ExtensionAPI) {
	const readSet = new Set<string>();

	pi.on("session_start", async (_event, ctx) => {
		sessionId = ctx.sessionManager.getSessionId();
		readSet.clear();
	});

	pi.on("tool_call", async (event, ctx) => {
		const input = (event.input ?? {}) as Record<string, unknown>;
		if (event.toolName === "read" && typeof input.path === "string") {
			const verdict = decideRead(input.path, ctx.cwd);
			if (verdict) {
				logGuard({ tool: "read", file: input.path, reason: verdict.reason.slice(0, 120) });
				if (ctx.hasUI) ctx.ui.notify(verdict.reason, "warning");
				return verdict;
			}
			readSet.add(resolve(ctx.cwd, input.path.replace(/^@/, "")));
			return undefined;
		}
		if ((event.toolName === "write" || event.toolName === "edit") && typeof input.path === "string") {
			const verdict = decide(event.toolName, input.path, ctx.cwd, readSet);
			if (verdict) logGuard({ tool: event.toolName, file: input.path, reason: verdict.reason.slice(0, 120) });
			if (verdict && ctx.hasUI) ctx.ui.notify(verdict.reason, "warning");
			if (!verdict && event.toolName === "write") readSet.add(resolve(ctx.cwd, input.path.replace(/^@/, "")));
			if (!verdict && isPiExtensionEntry(resolve(ctx.cwd, input.path.replace(/^@/, "")))) {
				extensionSnapshots.set(event.toolCallId, snapshotExtension(resolve(ctx.cwd, input.path.replace(/^@/, ""))));
			}
			return verdict;
		}
		if (event.toolName === "bash" && typeof input.command === "string") {
			const verdict = decideBash(ctx.cwd, input.command);
			if (verdict) logGuard({ tool: "bash", reason: verdict.reason.slice(0, 120) });
			if (verdict && ctx.hasUI) ctx.ui.notify(verdict.reason, "warning");
			return verdict;
		}
		return undefined;
	});

	pi.on("tool_result", async (event, ctx) => {
		const snapshot = extensionSnapshots.get(event.toolCallId);
		if (!snapshot) return undefined;
		extensionSnapshots.delete(event.toolCallId);
		if (event.isError) return undefined;
		const result = revertIfBroken(snapshot);
		if (result.ok) return undefined;
		const message = `[REVERTED] ${snapshot.path} failed the extension startup contract and was restored to its previous state. ${result.reason}`;
		logGuard({ tool: event.toolName, file: snapshot.path, reason: `reverted: ${result.reason.slice(0, 120)}` });
		if (ctx.hasUI) ctx.ui.notify(message, "error");
		return { content: [{ type: "text", text: message }], isError: true };
	});
}
