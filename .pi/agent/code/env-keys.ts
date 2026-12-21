import { existsSync, readFileSync } from "node:fs";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";

const VALID_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

function insideRoot(root: string, target: string): boolean {
	const rel = relative(root, target);
	return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel) && !rel.split(sep).includes(".."));
}

function isEnvFilename(target: string): boolean {
	const name = basename(target).toLowerCase();
	return name === ".env" || name.startsWith(".env.");
}

/** Extract sorted, unique variable names from .env text. Values are never read or returned. */
export function parseEnvKeys(text: string): string[] {
	const keys = new Set<string>();
	for (const rawLine of text.split(/\r?\n/)) {
		const trimmed = rawLine.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;
		const line = trimmed.startsWith("export ") ? trimmed.slice(7).trim() : trimmed;
		const eq = line.indexOf("=");
		if (eq <= 0) continue;
		const key = line.slice(0, eq).trim();
		if (VALID_KEY.test(key)) keys.add(key);
	}
	return [...keys].sort();
}

export interface EnvKeysResult {
	file: string;
	keys: string[];
	count: number;
	example_file?: string;
	missing_in_env?: string[];
	extra_in_env?: string[];
}

export function readEnvKeys(
	cwd: string,
	rawFile = ".env",
	opts: { exampleFile?: string; compareExample?: boolean } = {},
): EnvKeysResult {
	const root = resolve(cwd);
	const target = resolve(root, rawFile.replace(/^@/, ""));
	if (!insideRoot(root, target)) {
		throw new Error(`${rawFile} is outside the working directory ${root}`);
	}
	if (!isEnvFilename(target)) {
		throw new Error(`${rawFile} is not a .env file (expected .env or .env.*)`);
	}
	if (!existsSync(target)) {
		throw new Error(`${rawFile} does not exist`);
	}

	const keys = parseEnvKeys(readFileSync(target, "utf8"));
	const result: EnvKeysResult = {
		file: relative(root, target) || basename(target),
		keys,
		count: keys.length,
	};

	const shouldCompare = opts.compareExample !== false;
	const exampleCandidate = opts.exampleFile
		? resolve(root, opts.exampleFile.replace(/^@/, ""))
		: shouldCompare && basename(target) === ".env"
			? resolve(root, ".env.example")
			: undefined;

	if (exampleCandidate && insideRoot(root, exampleCandidate) && isEnvFilename(exampleCandidate) && existsSync(exampleCandidate)) {
		const exampleKeys = parseEnvKeys(readFileSync(exampleCandidate, "utf8"));
		const envSet = new Set(keys);
		const exampleSet = new Set(exampleKeys);
		result.example_file = relative(root, exampleCandidate);
		result.missing_in_env = exampleKeys.filter((k) => !envSet.has(k));
		result.extra_in_env = keys.filter((k) => !exampleSet.has(k));
	}

	return result;
}
