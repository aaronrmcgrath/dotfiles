#!/usr/bin/env node
// Startup contract for ~/.pi/agent/extensions/. Mirrors pi's discovery: top-level *.ts/*.js and */index.ts.
// Each file must import, export a default function, and run it against a stub ExtensionAPI without throwing.
// Run directly: node scripts/check-extensions.mjs. Checks all files, prints failures, and exits 1 if any fail.

import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { register } from "node:module";

const AGENT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const EXT_DIR = join(AGENT_DIR, "extensions");
const STUB_DIR = join(AGENT_DIR, "tests", "stubs");

const STUB_SPECIFIERS = {
	typebox: pathToFileURL(join(STUB_DIR, "node_modules", "typebox", "index.js")).href,
	"@earendil-works/pi-coding-agent": pathToFileURL(join(STUB_DIR, "node_modules", "@earendil-works", "pi-coding-agent", "index.js")).href,
};

// Pi's loader supplies these packages at runtime. Node has no such install next to extensions/, so map them to the test stubs.
register(
	`data:text/javascript,${encodeURIComponent(`
const map = ${JSON.stringify(STUB_SPECIFIERS)};
export async function resolve(specifier, context, next) {
	if (Object.hasOwn(map, specifier)) return { url: map[specifier], shortCircuit: true };
	return next(specifier, context);
}`)}`,
);

const noop = () => {};

export function makeStubPi() {
	const calls = [];
	const record = (name) => (...args) => {
		calls.push([name, args]);
	};
	const names = [
		"on",
		"registerTool",
		"registerCommand",
		"registerShortcut",
		"registerFlag",
		"registerProvider",
		"registerVirtualModel",
		"appendEntry",
		"sendMessage",
		"sendUserMessage",
		"setModel",
		"setActiveTools",
		"getActiveTools",
		"setThinkingLevel",
		"getFlag",
		"getCommands",
		"getAllTools",
		"getSessionName",
		"setSessionName",
		"setLabel",
		"exec",
		"bind",
	];
	const pi = {};
	for (const n of names) pi[n] = record(n);
	pi.exec = async () => ({ stdout: "", stderr: "", code: 0, killed: false });
	pi.getActiveTools = () => [];
	pi.getAllTools = () => [];
	pi.getCommands = () => [];
	pi.getFlag = () => undefined;
	pi.events = { on: noop, emit: noop, off: noop };
	pi.calls = calls;
	return pi;
}

/** Top-level extension entry files, the same set pi would auto-load. Skips node_modules and anything nested. */
export function discoverExtensions(dir = EXT_DIR) {
	const out = [];
	for (const name of readdirSync(dir).sort()) {
		if (name === "node_modules") continue;
		const full = join(dir, name);
		if (statSync(full).isDirectory()) {
			const index = ["index.ts", "index.js"].map((f) => join(full, f)).find((f) => existsSync(f));
			if (index) out.push(index);
		} else if (/\.(ts|js)$/.test(name)) {
			out.push(full);
		}
	}
	return out;
}

/** Imports one extension and runs its factory with a stub API. Returns { ok, reason }. Never throws. */
export async function checkExtension(file, importer = (f) => import(pathToFileURL(f).href)) {
	let mod;
	try {
		mod = await importer(file);
	} catch (err) {
		return { ok: false, reason: `import failed: ${err.message.split("\n")[0]}` };
	}
	if (!Object.hasOwn(mod, "default")) return { ok: false, reason: "no default export" };
	if (typeof mod.default !== "function") return { ok: false, reason: `default export is ${typeof mod.default}, not a function` };
	try {
		const result = mod.default(makeStubPi());
		if (result && typeof result.then === "function") await result;
	} catch (err) {
		return { ok: false, reason: `factory threw on registration: ${err.message.split("\n")[0]}` };
	}
	return { ok: true };
}

export async function checkAll(dir = EXT_DIR) {
	const failures = [];
	const files = discoverExtensions(dir);
	for (const file of files) {
		const res = await checkExtension(file);
		if (!res.ok) failures.push({ file: relative(AGENT_DIR, file), reason: res.reason });
	}
	return { checked: files.length, failures };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const { checked, failures } = await checkAll();
	for (const f of failures) console.error(`FAIL ${f.file}: ${f.reason}`);
	if (failures.length) {
		console.error(`${failures.length} of ${checked} extension(s) failed the startup contract.`);
		process.exit(1);
	}
	console.log(`OK ${checked} extension(s) pass the startup contract.`);
}
