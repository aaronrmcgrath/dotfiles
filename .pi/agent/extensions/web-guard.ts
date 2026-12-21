import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { promises as dns } from "node:dns";
import { isIP } from "node:net";

// Respectful fetch_content guard. Blocks non-public targets (SSRF), honours robots.txt,
// and spaces requests to the same host. Pure helpers are exported for unit tests.

const ROBOTS_TTL_MS = 10 * 60 * 1000;
const ROBOTS_TIMEOUT_MS = 3000;
export const HOST_MIN_GAP_MS = 2000;

type RobotsRule = { allow: boolean; path: string };
export type RobotsRules = RobotsRule[];

const robotsCache = new Map<string, { expires: number; rules: RobotsRules }>();
const lastHostRequest = new Map<string, number>();

function ipv4ToInt(ip: string): number {
	return ip.split(".").reduce((acc, octet) => acc * 256 + Number(octet), 0);
}

function inCidr4(ip: string, base: string, bits: number): boolean {
	const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
	return ((ipv4ToInt(ip) & mask) >>> 0) === ((ipv4ToInt(base) & mask) >>> 0);
}

const PRIVATE_V4: ReadonlyArray<[string, number]> = [
	["127.0.0.0", 8],
	["10.0.0.0", 8],
	["172.16.0.0", 12],
	["192.168.0.0", 16],
	["169.254.0.0", 16],
	["0.0.0.0", 8],
];

function isPrivateIPv6(ip: string): boolean {
	const lower = ip.toLowerCase();
	if (lower === "::1" || lower === "::") return true;
	if (/^f[cd][0-9a-f]{2}:/.test(lower)) return true; // fc00::/7
	if (/^fe[89ab][0-9a-f]:/.test(lower)) return true; // fe80::/10
	const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
	if (mapped) return isPrivateIPv4(mapped[1]);
	return false;
}

function isPrivateIPv4(ip: string): boolean {
	return PRIVATE_V4.some(([base, bits]) => inCidr4(ip, base, bits));
}

/** True when the host is loopback, private, link-local, or a local-only name. Expects the URL hostname form. */
export function isBlockedHost(hostname: string): boolean {
	const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
	if (host === "" || host === "localhost" || host.endsWith(".localhost")) return true;
	if (host === "local" || host.endsWith(".local")) return true;
	const version = isIP(host);
	if (version === 4) return isPrivateIPv4(host);
	if (version === 6) return isPrivateIPv6(host);
	return false;
}

/** Parses the `User-agent: *` group of a robots.txt body. Returns rules in file order. */
export function parseRobotsTxt(body: string): RobotsRules {
	const rules: RobotsRules = [];
	let appliesToAll = false;
	for (const rawLine of body.split(/\r?\n/)) {
		const line = rawLine.replace(/#.*$/, "").trim();
		if (line === "") continue;
		const sep = line.indexOf(":");
		if (sep === -1) continue;
		const field = line.slice(0, sep).trim().toLowerCase();
		const value = line.slice(sep + 1).trim();
		if (field === "user-agent") {
			appliesToAll = value === "*";
			continue;
		}
		if (!appliesToAll) continue;
		if (field === "disallow" && value !== "") rules.push({ allow: false, path: value });
		else if (field === "allow" && value !== "") rules.push({ allow: true, path: value });
	}
	return rules;
}

/** Longest matching rule wins; on a tie Allow beats Disallow (RFC 9309). No match means allowed. */
export function isPathAllowed(rules: RobotsRules, path: string): boolean {
	let best: RobotsRule | undefined;
	for (const rule of rules) {
		if (!path.startsWith(rule.path)) continue;
		if (
			!best ||
			rule.path.length > best.path.length ||
			(rule.path.length === best.path.length && rule.allow)
		) {
			best = rule;
		}
	}
	return best ? best.allow : true;
}

/** Returns a block reason when the host was requested too recently, otherwise records the request and returns undefined. */
export function checkRateLimit(
	hostname: string,
	now: number,
	state: Map<string, number> = lastHostRequest,
	minGapMs: number = HOST_MIN_GAP_MS,
): { retryAfterMs: number } | undefined {
	const key = hostname.toLowerCase();
	const last = state.get(key);
	if (last !== undefined && now - last < minGapMs) {
		return { retryAfterMs: minGapMs - (now - last) };
	}
	state.set(key, now);
	return undefined;
}

/** Returns a block reason for a URL string, or undefined when it is an allowed public http(s) URL. */
export function checkUrlScheme(raw: string): string | undefined {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return `web-guard blocked: invalid URL ${JSON.stringify(raw)}.`;
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		return `web-guard blocked: scheme ${url.protocol} is not allowed (http/https only).`;
	}
	if (isBlockedHost(url.hostname)) {
		return `web-guard blocked: ${url.hostname} is a loopback, private, or local address. fetch_content is for public web only.`;
	}
	return undefined;
}

type DnsLookup = (hostname: string, options: { all: true; verbatim: true }) => Promise<{ address: string }[]>;

/** True when any address the hostname resolves to is blocked. Lookup failures return false so the fetch fails on its own. */
export async function resolvesToBlockedAddress(
	hostname: string,
	lookup: DnsLookup = dns.lookup,
): Promise<boolean> {
	let addresses: { address: string }[];
	try {
		addresses = await lookup(hostname, { all: true, verbatim: true });
	} catch {
		return false;
	}
	return addresses.some(({ address }) => isBlockedHost(address));
}

async function loadRobots(origin: string, now: number): Promise<RobotsRules> {
	const cached = robotsCache.get(origin);
	if (cached && cached.expires > now) return cached.rules;
	let rules: RobotsRules = [];
	try {
		const res = await fetch(`${origin}/robots.txt`, {
			signal: AbortSignal.timeout(ROBOTS_TIMEOUT_MS),
			redirect: "error",
		});
		if (res.ok) rules = parseRobotsTxt(await res.text());
	} catch {
		// Unreachable robots.txt means no restrictions (standard convention).
	}
	robotsCache.set(origin, { expires: now + ROBOTS_TTL_MS, rules });
	return rules;
}

/**
 * Full check for one URL: scheme/literal-IP SSRF pre-filter, DNS resolution SSRF check, robots.txt,
 * then per-host rate limit. Redirects are refused for robots.txt; fetch_content's own redirects are
 * checked by pi-web-access. The rate slot is only consumed once robots.txt allows the URL.
 */
export async function checkUrl(
	raw: string,
	now: number = Date.now(),
	lookup?: DnsLookup,
): Promise<string | undefined> {
	const schemeReason = checkUrlScheme(raw);
	if (schemeReason) return schemeReason;
	const url = new URL(raw);
	if (isIP(url.hostname.replace(/^\[|\]$/g, "")) === 0 && (await resolvesToBlockedAddress(url.hostname, lookup))) {
		return `web-guard blocked: ${url.hostname} resolves to a loopback, private, or local address.`;
	}
	const rules = await loadRobots(url.origin, now);
	if (!isPathAllowed(rules, url.pathname + url.search)) {
		return `web-guard blocked: robots.txt disallows ${url.pathname} on ${url.hostname}.`;
	}
	const limit = checkRateLimit(url.hostname, now);
	if (limit) {
		return `web-guard blocked: rate limit for ${url.hostname}. Retry after ${limit.retryAfterMs}ms.`;
	}
	return undefined;
}

export function clearWebGuardState(): void {
	robotsCache.clear();
	lastHostRequest.clear();
}

export const NO_BYPASS_GUIDELINE =
	"If fetch_content is blocked by web-guard, do not retry the same target through bash (curl, wget, or similar). The block is intentional. Report it to the user and ask how to proceed.";

export default function (pi: ExtensionAPI) {
	pi.on("before_agent_start", (event) => {
		const guidelines = event.systemPromptOptions?.promptGuidelines;
		if (!Array.isArray(guidelines) || guidelines.includes(NO_BYPASS_GUIDELINE)) return undefined;
		guidelines.push(NO_BYPASS_GUIDELINE);
		return undefined;
	});
	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName !== "fetch_content") return undefined;
		const input = (event.input ?? {}) as Record<string, unknown>;
		const urls: string[] = [];
		if (typeof input.url === "string") urls.push(input.url);
		if (Array.isArray(input.urls)) for (const u of input.urls) if (typeof u === "string") urls.push(u);
		for (const u of urls) {
			const reason = await checkUrl(u);
			if (reason) {
				if (ctx.hasUI) ctx.ui.notify(reason, "warning");
				return { block: true, reason };
			}
		}
		return undefined;
	});
}
