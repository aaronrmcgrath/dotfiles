import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import { authHeaders, type AuthConfig, type LookupFn } from "../lib/api-secrets.ts";

// Scoped API tool. Only services listed in ~/.pi/agent/api-allowlist.json are callable.
// Credentials come from env vars at request time and are never echoed back to the model.

export const DEFAULT_TIMEOUT_MS = 15000;
export const DEFAULT_MAX_BYTES = 16384;
const DEFAULT_METHODS = ["GET"];
const BODY_METHODS = ["POST", "PUT", "PATCH"];

export type ServiceConfig = {
	baseUrl: string;
	allowedMethods?: string[];
	auth?: AuthConfig;
	oauth?: { authorizeUrl?: string; tokenUrl?: string; redirectUri?: string; scopes?: string[] };
	notes?: string;
	authEnv?: string;
	authHeader?: string;
	authPrefix?: string;
	timeoutMs?: number;
	maxBytes?: number;
};

export type AllowlistConfig = { services: Record<string, ServiceConfig> };

export type ApiCallInput = {
	service: string;
	method?: string;
	path: string;
	query?: Record<string, string>;
	body?: unknown;
};

export function defaultAllowlistPath(): string {
	return join(homedir(), ".pi", "agent", "api-allowlist.json");
}

export const SETUP_MESSAGE = (file: string) =>
	`api_call is not configured. Create ${file} with a "services" map (see ~/.pi/agent/docs or the plan for the schema).`;

function isHttpUrl(raw: string): boolean {
	try {
		const { protocol } = new URL(raw);
		return protocol === "https:" || protocol === "http:";
	} catch {
		return false;
	}
}

/** Reads and validates the allowlist. Throws a readable error for missing or malformed config. */
export function loadAllowlist(file: string = defaultAllowlistPath()): AllowlistConfig {
	if (!existsSync(file)) throw new Error(SETUP_MESSAGE(file));
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(file, "utf8"));
	} catch (err) {
		throw new Error(`api_call: ${file} is not valid JSON (${(err as Error).message}).`);
	}
	const services = (parsed as { services?: unknown })?.services;
	if (!services || typeof services !== "object" || Array.isArray(services)) {
		throw new Error(`api_call: ${file} must contain a "services" object.`);
	}
	for (const [name, svc] of Object.entries(services as Record<string, unknown>)) {
		const base = (svc as { baseUrl?: unknown })?.baseUrl;
		if (typeof base !== "string") throw new Error(`api_call: service "${name}" needs a string baseUrl.`);
		if (!isHttpUrl(base)) throw new Error(`api_call: service "${name}" baseUrl must be an http(s) URL.`);
		if ((svc as { auth?: unknown; authEnv?: unknown }).auth && (svc as { authEnv?: unknown }).authEnv) {
			throw new Error(`api_call: service "${name}" must use either auth or authEnv, not both.`);
		}
	}
	return parsed as AllowlistConfig;
}

/** Builds the request URL. Rejects absolute URLs, traversal, and anything that escapes the baseUrl path prefix. */
export function buildUrl(service: ServiceConfig, path: string, query?: Record<string, string>): URL {
	if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("//")) {
		throw new Error("api_call: path must be relative to the service baseUrl, not an absolute URL.");
	}
	for (const segment of path.split(/[\\/]/)) {
		let decoded: string;
		try {
			decoded = decodeURIComponent(segment);
		} catch {
			throw new Error("api_call: malformed percent-encoding in path.");
		}
		if (decoded === ".." || /[\\/]/.test(decoded)) {
			throw new Error("api_call: path traversal ('..') is not allowed.");
		}
	}
	const base = new URL(service.baseUrl);
	const basePrefix = base.pathname.endsWith("/") ? base.pathname : `${base.pathname}/`;
	const url = new URL(path.replace(/^\/+/, ""), basePrefix === "/" ? base.origin + "/" : base.origin + basePrefix);
	if (url.origin !== base.origin || !url.pathname.startsWith(basePrefix)) {
		throw new Error("api_call: resolved URL escapes the service baseUrl.");
	}
	for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, String(v));
	return url;
}

/** Legacy configs use authEnv/authHeader/authPrefix at the top level. Map them onto the auth object. */
export function authConfigOf(service: ServiceConfig): AuthConfig | undefined {
	if (service.auth) return service.auth;
	if (service.authEnv) return { envVar: service.authEnv, header: service.authHeader, prefix: service.authPrefix };
	return undefined;
}

export function checkMethod(service: ServiceConfig, method: string): string {
	const upper = method.toUpperCase();
	if (upper === "DELETE") throw new Error("api_call: DELETE is not implemented.");
	const allowed = (service.allowedMethods ?? DEFAULT_METHODS).map((m) => m.toUpperCase());
	if (!allowed.includes(upper)) {
		throw new Error(`api_call: method ${upper} is not allowed for this service (allowed: ${allowed.join(", ")}).`);
	}
	return upper;
}

/** Reads at most maxBytes from a response and reports whether it was cut short. */
export async function readCapped(res: Response, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
	if (!res.body) return { text: "", truncated: false };
	const reader = res.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	let truncated = false;
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		const remaining = maxBytes - total;
		if (value.byteLength > remaining) {
			chunks.push(value.subarray(0, Math.max(0, remaining)));
			total += Math.max(0, remaining);
			truncated = true;
			await reader.cancel();
			break;
		}
		chunks.push(value);
		total += value.byteLength;
	}
	const text = Buffer.concat(chunks).toString("utf8");
	return { text, truncated };
}

export async function callApi(
	input: ApiCallInput,
	file: string = defaultAllowlistPath(),
	env: NodeJS.ProcessEnv = process.env,
	runLookup?: LookupFn,
): Promise<string> {
	const config = loadAllowlist(file);
	if (!Object.hasOwn(config.services, input.service)) {
		const known = Object.keys(config.services).join(", ") || "(none)";
		throw new Error(`api_call: unknown service "${input.service}". Known services: ${known}.`);
	}
	const service = config.services[input.service];
	const method = checkMethod(service, input.method ?? "GET");
	const url = buildUrl(service, input.path, input.query);

	const headers: Record<string, string> = {
		Accept: "application/json",
		...(await authHeaders(input.service, authConfigOf(service), env, runLookup)),
	};
	let body: string | undefined;
	if (input.body !== undefined && BODY_METHODS.includes(method)) {
		headers["Content-Type"] = "application/json";
		body = JSON.stringify(input.body);
	}

	const timeoutMs = service.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const maxBytes = service.maxBytes ?? DEFAULT_MAX_BYTES;
	let res: Response;
	try {
		res = await fetch(url, {
			method,
			headers,
			body,
			redirect: "error",
			signal: AbortSignal.timeout(timeoutMs),
		});
	} catch (err) {
		const name = (err as Error).name;
		if (name === "TimeoutError" || name === "AbortError") {
			throw new Error(`api_call: ${input.service} timed out after ${timeoutMs}ms.`);
		}
		throw new Error(`api_call: request to ${input.service} failed (${(err as Error).name}).`);
	}
	const { text, truncated } = await readCapped(res, maxBytes);
	const note = truncated ? `\n[truncated at ${maxBytes} bytes]` : "";
	return `HTTP ${res.status} ${method} ${url.pathname}\n${text}${note}`;
}

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "api_call",
		label: "API call",
		description:
			"Call a pre-approved API service listed in ~/.pi/agent/api-allowlist.json. Not for public web search or fetch (use fetch_content for that). Credentials are injected by the harness and never shown.",
		parameters: Type.Object({
			service: Type.String({ description: "Service name from the allowlist" }),
			method: Type.Optional(
				Type.String({ description: "HTTP method: GET, POST, PUT, or PATCH (default GET, must be allowed for the service). DELETE is not implemented." }),
			),
			path: Type.String({ description: "Path relative to the service baseUrl, e.g. /items/42" }),
			query: Type.Optional(Type.Record(Type.String(), Type.String(), { description: "Query string parameters" })),
			body: Type.Optional(Type.Any({ description: "JSON body for POST/PUT/PATCH" })),
		}),
		async execute(_id, params) {
			try {
				const text = await callApi(params as ApiCallInput);
				return { content: [{ type: "text", text }], details: {} };
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				return { content: [{ type: "text", text: message }], details: {}, isError: true };
			}
		},
	});
}

/** Factory for api_call extension. */
export const api_call: () => { readonly create: (ctx: { hasUI?: boolean; ui?: any }) => typeof callApi } = () => ({
	create(ctx) {
		return callApi.bind(undefined);
	},
});
