import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { existsSync, readFileSync, renameSync, writeFileSync, chmodSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { Type } from "typebox";
import { defaultAllowlistPath, loadAllowlist, type AllowlistConfig, type ServiceConfig } from "./api-call.ts";
import type { AuthConfig } from "../lib/api-secrets.ts";

// Manages entries in api-allowlist.json. Stores lookup pointers only. Secret values are rejected at input and never written.

export const NAME_PATTERN = /^[a-z][a-z0-9_-]{0,39}$/;
const SERVICE_ATTR = /^[A-Za-z0-9_.-]{1,64}$/;
const ADDABLE_METHODS = ["GET", "POST", "PUT", "PATCH"];
const SECRET_PATTERNS = [
	/(^|[^A-Za-z])sk[-_]/i,
	/ghp_/,
	/xox[a-z]-/i,
	/AKIA[0-9A-Z]{16}/,
	/[A-Za-z0-9+/_-]{32,}={0,2}/,
	/bearer\s/i,
];
const SECRET_MESSAGE = "looks like a secret; store it in the keychain and pass a lookup pointer.";

export type ManageEntry = {
	name: string;
	baseUrl: string;
	allowedMethods?: string[];
	auth?: { type: "none" | "keychain" | "envVar"; service?: string; account?: string; envVar?: string; header?: string; prefix?: string };
	oauth?: { authorizeUrl?: string; tokenUrl?: string; redirectUri?: string; scopes?: string[] };
	timeoutMs?: number;
	maxBytes?: number;
	notes?: string;
};

export type ManageAction = { action: "list" } | { action: "add"; entry: ManageEntry } | { action: "remove"; name: string };

export function looksLikeSecret(value: string): boolean {
	return SECRET_PATTERNS.some((p) => p.test(value));
}

function assertNoSecret(field: string, value: unknown): void {
	if (typeof value === "string" && looksLikeSecret(value)) {
		throw new Error(`api_manage: ${field} ${SECRET_MESSAGE}`);
	}
}

function parseUrl(field: string, raw: string): URL {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new Error(`api_manage: ${field} is not a valid URL.`);
	}
	return url;
}

function validateBaseUrl(raw: string): void {
	assertNoSecret("baseUrl", raw);
	const url = parseUrl("baseUrl", raw);
	if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("api_manage: baseUrl must be http(s).");
	if (url.username || url.password) throw new Error("api_manage: baseUrl must not contain credentials.");
	if (url.search || url.hash) throw new Error("api_manage: baseUrl must not contain a query or fragment.");
}

function validateOAuth(oauth: NonNullable<ManageEntry["oauth"]>): void {
	for (const field of ["authorizeUrl", "tokenUrl"] as const) {
		const raw = oauth[field];
		if (raw === undefined) continue;
		assertNoSecret(`oauth.${field}`, raw);
		if (parseUrl(`oauth.${field}`, raw).protocol !== "https:") throw new Error(`api_manage: oauth.${field} must be https.`);
	}
	if (oauth.redirectUri !== undefined) {
		assertNoSecret("oauth.redirectUri", oauth.redirectUri);
		const url = parseUrl("oauth.redirectUri", oauth.redirectUri);
		const localhost = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
		if (url.protocol !== "https:" && !(url.protocol === "http:" && localhost)) {
			throw new Error("api_manage: oauth.redirectUri must be https, or http on localhost.");
		}
	}
	for (const scope of oauth.scopes ?? []) assertNoSecret("oauth.scopes", scope);
}

function validateAuth(auth: NonNullable<ManageEntry["auth"]>): void {
	if (!["none", "keychain", "envVar"].includes(auth.type)) throw new Error("api_manage: auth.type must be none, keychain, or envVar.");
	if (auth.type === "keychain") {
		if (!auth.service || !SERVICE_ATTR.test(auth.service)) throw new Error("api_manage: keychain auth needs a service attribute name.");
		if (auth.account !== undefined && !SERVICE_ATTR.test(auth.account)) throw new Error("api_manage: keychain account is not a valid attribute value.");
	}
	if (auth.type === "envVar" && (!auth.envVar || !/^[A-Z_][A-Z0-9_]*$/.test(auth.envVar))) {
		throw new Error("api_manage: envVar auth needs an uppercase env var name.");
	}
	for (const [field, value] of Object.entries({ service: auth.service, account: auth.account, envVar: auth.envVar, header: auth.header, prefix: auth.prefix })) {
		assertNoSecret(`auth.${field}`, value);
	}
}

/** Validates one entry for add. Throws a readable error naming the offending field, never echoing the value. */
export function validateEntry(entry: ManageEntry): ManageEntry {
	if (typeof entry.name !== "string" || !NAME_PATTERN.test(entry.name)) {
		throw new Error("api_manage: name must match ^[a-z][a-z0-9_-]{0,39}$.");
	}
	validateBaseUrl(entry.baseUrl);
	for (const method of entry.allowedMethods ?? []) {
		const upper = method.toUpperCase();
		if (upper === "DELETE") throw new Error("api_manage: DELETE is not implemented.");
		if (!ADDABLE_METHODS.includes(upper)) throw new Error(`api_manage: method ${upper} is not supported (allowed: GET, POST, PUT, PATCH).`);
	}
	if (entry.auth) validateAuth(entry.auth);
	if (entry.oauth) validateOAuth(entry.oauth);
	if (entry.timeoutMs !== undefined && (!Number.isInteger(entry.timeoutMs) || entry.timeoutMs < 1 || entry.timeoutMs > 60000)) {
		throw new Error("api_manage: timeoutMs must be an integer from 1 to 60000.");
	}
	if (entry.maxBytes !== undefined && (!Number.isInteger(entry.maxBytes) || entry.maxBytes < 1 || entry.maxBytes > 1048576)) {
		throw new Error("api_manage: maxBytes must be an integer from 1 to 1048576.");
	}
	if (entry.notes !== undefined) {
		if (entry.notes.length > 500) throw new Error("api_manage: notes must be 500 characters or fewer.");
		assertNoSecret("notes", entry.notes);
	}
	return entry;
}

/** Converts a validated entry into the on-disk service shape. */
export function toServiceConfig(entry: ManageEntry): ServiceConfig {
	const svc: ServiceConfig = { baseUrl: entry.baseUrl };
	if (entry.allowedMethods) svc.allowedMethods = entry.allowedMethods.map((m) => m.toUpperCase());
	if (entry.auth && entry.auth.type !== "none") {
		const auth: AuthConfig =
			entry.auth.type === "keychain"
				? { keychain: { service: entry.auth.service!, ...(entry.auth.account ? { account: entry.auth.account } : {}) } }
				: { envVar: entry.auth.envVar! };
		if (entry.auth.header) auth.header = entry.auth.header;
		if (entry.auth.prefix !== undefined) auth.prefix = entry.auth.prefix;
		svc.auth = auth;
	}
	if (entry.oauth) svc.oauth = entry.oauth;
	if (entry.timeoutMs !== undefined) svc.timeoutMs = entry.timeoutMs;
	if (entry.maxBytes !== undefined) svc.maxBytes = entry.maxBytes;
	if (entry.notes !== undefined) svc.notes = entry.notes;
	return svc;
}

export function applyAdd(config: AllowlistConfig, entry: ManageEntry): AllowlistConfig {
	const valid = validateEntry(entry);
	if (Object.hasOwn(config.services, valid.name)) throw new Error(`api_manage: service "${valid.name}" already exists.`);
	return { ...config, services: { ...config.services, [valid.name]: toServiceConfig(valid) } };
}

export function applyRemove(config: AllowlistConfig, name: string): AllowlistConfig {
	if (!Object.hasOwn(config.services, name)) throw new Error(`api_manage: service "${name}" does not exist.`);
	const services = { ...config.services };
	delete services[name];
	return { ...config, services };
}

/** Lists services with name, baseUrl, methods, and auth type only. No pointers, no oauth, no notes. */
export function listEntries(config: AllowlistConfig): string {
	const rows = Object.entries(config.services).map(([name, svc]) => {
		const methods = (svc.allowedMethods ?? ["GET"]).join(",");
		return `- ${name}  ${svc.baseUrl}  methods=${methods}  auth=${authTypeOf(svc)}`;
	});
	return rows.length ? rows.join("\n") : "(no services configured)";
}

export function authTypeOf(svc: ServiceConfig): string {
	if (svc.auth?.keychain) return "keychain";
	if (svc.auth?.envVar || svc.authEnv) return "envVar";
	return "none";
}

export function summarizeEntry(entry: ManageEntry): string {
	return `name=${entry.name} baseUrl=${entry.baseUrl} methods=${(entry.allowedMethods ?? ["GET"]).join(",")} auth=${entry.auth?.type ?? "none"}`;
}

/** Loads the allowlist file, or an empty config when it does not exist yet. */
export function readConfigOrEmpty(file: string): AllowlistConfig {
	if (!existsSync(file)) return { services: {} };
	return loadAllowlist(file);
}

/** Writes via temp file + rename. Creates the file with mode 0600, and keeps the mode when rewriting. */
export function writeAtomic(file: string, config: AllowlistConfig): void {
	mkdirSync(dirname(file), { recursive: true });
	const tmp = join(dirname(file), `.${Math.random().toString(36).slice(2)}.tmp`);
	writeFileSync(tmp, `${JSON.stringify(config, null, "\t")}\n`, { mode: 0o600 });
	chmodSync(tmp, 0o600);
	renameSync(tmp, file);
}

export function summarizeService(name: string, svc: ServiceConfig): string {
	return `name=${name} baseUrl=${svc.baseUrl} methods=${(svc.allowedMethods ?? ["GET"]).join(",")} auth=${authTypeOf(svc)}`;
}

export type ManageResult = { text: string; isError?: boolean };

/** Runs one api_manage action against an allowlist file. The tool wrapper and tests both call this. */
export async function runManage(
	params: Record<string, unknown> & { action: string },
	ctx: ConfirmCtx,
	file: string = defaultAllowlistPath(),
): Promise<ManageResult> {
	try {
		const config = readConfigOrEmpty(file);
		if (params.action === "list") return { text: listEntries(config) };
		if (params.action === "remove") {
			const name = String(params.name ?? "");
			if (!Object.hasOwn(config.services, name)) throw new Error(`api_manage: service "${name}" does not exist.`);
			await confirm(ctx, `Remove API service?\n${summarizeService(name, config.services[name])}`);
			writeAtomic(file, applyRemove(config, name));
			return { text: `Removed ${name}.` };
		}
		if (params.action === "add") {
			const entry = validateEntry({ ...(params as unknown as ManageEntry) });
			const next = applyAdd(config, entry);
			await confirm(ctx, `Add API service?\n${summarizeEntry(entry)}`);
			writeAtomic(file, next);
			return { text: `Added ${entry.name}.` };
		}
		throw new Error("api_manage: action must be list, add, or remove.");
	} catch (err) {
		return { text: err instanceof Error ? err.message : String(err), isError: true };
	}
}

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "api_manage",
		label: "API manage",
		description:
			"Manage API services in ~/.pi/agent/api-allowlist.json: list, add, or remove. Stores keychain or env var lookup pointers only, never secret values. add and remove ask the user to confirm.",
		parameters: Type.Object({
			action: Type.String({ description: "list, add, or remove" }),
			name: Type.Optional(Type.String({ description: "Service name for add or remove: ^[a-z][a-z0-9_-]{0,39}$" })),
			baseUrl: Type.Optional(Type.String({ description: "Base URL for add (http(s), no credentials, query, or fragment)" })),
			allowedMethods: Type.Optional(Type.Array(Type.String(), { description: "Subset of GET, POST, PUT, PATCH (default GET)" })),
			auth: Type.Optional(
				Type.Object({
					type: Type.String({ description: "none, keychain, or envVar" }),
					service: Type.Optional(Type.String({ description: "keychain attribute value, e.g. openrouter" })),
					account: Type.Optional(Type.String({ description: "keychain account attribute (optional)" })),
					envVar: Type.Optional(Type.String({ description: "env var name for envVar auth" })),
					header: Type.Optional(Type.String({ description: "Auth header name (default Authorization)" })),
					prefix: Type.Optional(Type.String({ description: "Auth header prefix (default 'Bearer ')" })),
				}),
			),
			oauth: Type.Optional(
				Type.Object({
					authorizeUrl: Type.Optional(Type.String()),
					tokenUrl: Type.Optional(Type.String()),
					redirectUri: Type.Optional(Type.String({ description: "https, or http on localhost" })),
					scopes: Type.Optional(Type.Array(Type.String())),
				}),
			),
			timeoutMs: Type.Optional(Type.Number({ description: "Default 15000, max 60000" })),
			maxBytes: Type.Optional(Type.Number({ description: "Default 16384, max 1048576" })),
			notes: Type.Optional(Type.String({ description: "Free text, max 500 chars" })),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			const res = await runManage(params as Record<string, unknown> & { action: string }, ctx);
			return { content: [{ type: "text", text: res.text }], details: {}, ...(res.isError ? { isError: true } : {}) };
		},
	});
}

type ConfirmCtx = { hasUI?: boolean; ui?: { confirm: (title: string, message: string) => Promise<boolean> } };

async function confirm(ctx: ConfirmCtx, message: string): Promise<void> {
	if (!ctx?.hasUI || !ctx.ui) throw new Error("api_manage: confirmation needs an interactive UI; refusing to change the allowlist.");
	const ok = await ctx.ui.confirm("api_manage", message);
	if (!ok) throw new Error("api_manage: change cancelled by user.");
}

/** Factory for api_manage extension. */
export const api_manage: () => { readonly create: (ctx: ConfirmCtx) => typeof runManage } = () => ({
	create(ctx) {
		return runManage.bind(undefined);
	},
});
