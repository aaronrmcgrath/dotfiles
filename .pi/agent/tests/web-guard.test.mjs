import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";

const wg = await import(join(import.meta.dirname, "..", "extensions", "web-guard.ts"));

describe("isBlockedHost: loopback, private, and local names", () => {
	it("blocks localhost and local-only suffixes", () => {
		for (const h of ["localhost", "LOCALHOST", "app.localhost", "printer.local", "nas.local", "local"]) {
			assert.equal(wg.isBlockedHost(h), true, h);
		}
	});
	it("blocks IPv4 loopback, private, and link-local ranges", () => {
		for (const h of ["127.0.0.1", "127.255.0.9", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.50", "169.254.10.10", "0.0.0.0"]) {
			assert.equal(wg.isBlockedHost(h), true, h);
		}
	});
	it("does not block public IPv4 addresses next to private ranges", () => {
		for (const h of ["172.15.0.1", "172.32.0.1", "11.0.0.1", "8.8.8.8"]) {
			assert.equal(wg.isBlockedHost(h), false, h);
		}
	});
	it("blocks IPv6 loopback, unique-local, link-local, and mapped private IPv4", () => {
		for (const h of ["::1", "[::1]", "fc00::1", "fd12:3456::1", "fe80::1", "febf::1", "::ffff:192.168.0.1"]) {
			assert.equal(wg.isBlockedHost(h), true, h);
		}
	});
	it("passes public domains and public IPv6", () => {
		for (const h of ["example.com", "docs.python.org", "localhost.example.com", "2606:4700:4700::1111"]) {
			assert.equal(wg.isBlockedHost(h), false, h);
		}
	});
});

describe("checkUrlScheme: scheme and SSRF", () => {
	it("rejects non-http schemes", () => {
		assert.match(wg.checkUrlScheme("file:///etc/passwd"), /scheme file:/);
		assert.match(wg.checkUrlScheme("ftp://example.com/x"), /scheme ftp:/);
	});
	it("rejects private targets over http and https", () => {
		assert.match(wg.checkUrlScheme("http://127.0.0.1:8080/"), /loopback, private/);
		assert.match(wg.checkUrlScheme("https://192.168.1.1/admin"), /loopback, private/);
	});
	it("rejects unparseable input", () => {
		assert.match(wg.checkUrlScheme("not a url"), /invalid URL/);
	});
	it("passes public https URLs", () => {
		assert.equal(wg.checkUrlScheme("https://example.com/page"), undefined);
	});
});

describe("parseRobotsTxt and isPathAllowed", () => {
	it("Disallow: / blocks everything", () => {
		const rules = wg.parseRobotsTxt("User-agent: *\nDisallow: /\n");
		assert.equal(wg.isPathAllowed(rules, "/"), false);
		assert.equal(wg.isPathAllowed(rules, "/anything/deep"), false);
	});
	it("prefix Disallow blocks only matching paths", () => {
		const rules = wg.parseRobotsTxt("User-agent: *\nDisallow: /private\n");
		assert.equal(wg.isPathAllowed(rules, "/private/data"), false);
		assert.equal(wg.isPathAllowed(rules, "/privateer"), false);
		assert.equal(wg.isPathAllowed(rules, "/public"), true);
	});
	it("longer Allow overrides a shorter Disallow", () => {
		const rules = wg.parseRobotsTxt("User-agent: *\nDisallow: /docs\nAllow: /docs/public\n");
		assert.equal(wg.isPathAllowed(rules, "/docs/secret"), false);
		assert.equal(wg.isPathAllowed(rules, "/docs/public/page"), true);
	});
	it("equal-length Allow beats Disallow", () => {
		const rules = wg.parseRobotsTxt("User-agent: *\nDisallow: /a\nAllow: /a\n");
		assert.equal(wg.isPathAllowed(rules, "/a/x"), true);
	});
	it("ignores groups for other user agents", () => {
		const rules = wg.parseRobotsTxt("User-agent: badbot\nDisallow: /\n\nUser-agent: *\nDisallow: /tmp\n");
		assert.equal(wg.isPathAllowed(rules, "/page"), true);
		assert.equal(wg.isPathAllowed(rules, "/tmp/x"), false);
	});
	it("strips comments, handles CRLF and case-insensitive fields", () => {
		const rules = wg.parseRobotsTxt("# hi\r\nuser-agent: *  # all\r\nDISALLOW: /skip # note\r\n");
		assert.equal(wg.isPathAllowed(rules, "/skip/x"), false);
	});
	it("empty body allows everything", () => {
		assert.deepEqual(wg.parseRobotsTxt(""), []);
		assert.equal(wg.isPathAllowed([], "/anything"), true);
	});
	it("empty Disallow value means allow all", () => {
		const rules = wg.parseRobotsTxt("User-agent: *\nDisallow:\n");
		assert.equal(wg.isPathAllowed(rules, "/x"), true);
	});
});

describe("checkUrl: robots.txt fetch fallback", () => {
	const realFetch = globalThis.fetch;
	const stub = (impl) => {
		globalThis.fetch = impl;
	};
	const reset = () => {
		globalThis.fetch = realFetch;
		wg.clearWebGuardState();
	};

	it("404 robots.txt allows the page", async () => {
		reset();
		stub(async () => new Response("nope", { status: 404 }));
		try {
			assert.equal(await wg.checkUrl("https://404.example.test/page", 1_000_000), undefined);
		} finally {
			reset();
		}
	});
	it("unreachable robots.txt allows the page", async () => {
		reset();
		stub(async () => {
			throw new TypeError("fetch failed");
		});
		try {
			assert.equal(await wg.checkUrl("https://down.example.test/page", 1_000_000), undefined);
		} finally {
			reset();
		}
	});
	it("robots.txt Disallow blocks the page", async () => {
		reset();
		stub(async () => new Response("User-agent: *\nDisallow: /secret\n", { status: 200 }));
		try {
			const reason = await wg.checkUrl("https://rules.example.test/secret/doc", 2_000_000);
			assert.match(reason, /robots\.txt disallows/);
		} finally {
			reset();
		}
	});
	it("a robots-blocked URL does not consume the host's rate slot", async () => {
		reset();
		stub(async () => new Response("User-agent: *\nDisallow: /no\n", { status: 200 }));
		try {
			await wg.checkUrl("https://order.example.test/no", 4_000_000);
			assert.equal(await wg.checkUrl("https://order.example.test/yes", 4_000_100), undefined);
		} finally {
			reset();
		}
	});
	it("caches robots.txt per origin within the TTL", async () => {
		reset();
		let calls = 0;
		stub(async () => {
			calls++;
			return new Response("", { status: 404 });
		});
		try {
			await wg.checkUrl("https://cache.example.test/a", 3_000_000);
			await wg.checkUrl("https://cache.example.test/b", 3_000_000 + 5 * 60 * 1000);
			assert.equal(calls, 1);
		} finally {
			reset();
		}
	});
});

describe("resolvesToBlockedAddress: DNS rebinding", () => {
	const stubLookup = (result) => async () => result;
	it("blocks a hostname resolving to loopback", async () => {
		assert.equal(await wg.resolvesToBlockedAddress("evil.example", stubLookup([{ address: "127.0.0.1", family: 4 }])), true);
	});
	it("allows a hostname resolving to a public address", async () => {
		assert.equal(await wg.resolvesToBlockedAddress("example.com", stubLookup([{ address: "93.184.216.34", family: 4 }])), false);
	});
	it("blocks when any one of several addresses is private", async () => {
		const mixed = [{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.5", family: 4 }];
		assert.equal(await wg.resolvesToBlockedAddress("mixed.example", stubLookup(mixed)), true);
	});
	it("returns false when the lookup fails", async () => {
		const failing = async () => {
			throw new Error("ENOTFOUND");
		};
		assert.equal(await wg.resolvesToBlockedAddress("nope.example", failing), false);
	});
});

describe("checkUrl: DNS and literal-IP regression", () => {
	const realFetch = globalThis.fetch;
	const noNetwork = async () => {
		throw new Error("no network in tests");
	};
	it("blocks a public-looking hostname that resolves to a private address", async () => {
		wg.clearWebGuardState();
		const reason = await wg.checkUrl(
			"https://rebind.example.test/page",
			1_000_000,
			async () => [{ address: "192.168.1.9", family: 4 }],
		);
		assert.match(reason, /resolves to a loopback, private, or local address/);
	});
	it("still blocks localhost and literal private IPs without a DNS lookup", async () => {
		wg.clearWebGuardState();
		const noLookup = async () => {
			throw new Error("lookup should not run for blocked or literal hosts");
		};
		assert.match(await wg.checkUrl("http://localhost:8080/", 1_000_000, noLookup), /loopback, private/);
		assert.match(await wg.checkUrl("http://10.0.0.1/", 1_000_000, noLookup), /loopback, private/);
	});
	it("skips the DNS lookup for literal public IPs", async () => {
		wg.clearWebGuardState();
		globalThis.fetch = noNetwork;
		try {
			let looked = false;
			const reason = await wg.checkUrl("http://93.184.216.34/", 1_000_000, async () => {
				looked = true;
				return [];
			});
			assert.equal(looked, false);
			assert.equal(reason, undefined);
		} finally {
			globalThis.fetch = realFetch;
			wg.clearWebGuardState();
		}
	});
});

describe("loadRobots: redirects are refused", () => {
	const realFetch = globalThis.fetch;
	const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];
	it("requests robots.txt with redirect: error", async () => {
		wg.clearWebGuardState();
		let init;
		globalThis.fetch = async (_url, opts) => {
			init = opts;
			return new Response("", { status: 404 });
		};
		try {
			await wg.checkUrl("https://redir.example.test/page", 1_000_000, publicLookup);
			assert.equal(init.redirect, "error");
		} finally {
			globalThis.fetch = realFetch;
			wg.clearWebGuardState();
		}
	});
	it("a redirect error is treated as unreachable, so the page is allowed", async () => {
		wg.clearWebGuardState();
		globalThis.fetch = async () => {
			throw new TypeError("redirect mode is set to error");
		};
		try {
			assert.equal(await wg.checkUrl("https://redir2.example.test/page", 1_000_000, publicLookup), undefined);
		} finally {
			globalThis.fetch = realFetch;
			wg.clearWebGuardState();
		}
	});
});

describe("checkRateLimit: per-host gap", () => {
	it("allow, then block inside the window, then allow after it", () => {
		const state = new Map();
		assert.equal(wg.checkRateLimit("example.com", 10_000, state), undefined);
		const blocked = wg.checkRateLimit("example.com", 10_500, state);
		assert.deepEqual(blocked, { retryAfterMs: 1500 });
		assert.equal(wg.checkRateLimit("example.com", 12_000, state), undefined);
	});
	it("tracks hosts independently and case-insensitively", () => {
		const state = new Map();
		assert.equal(wg.checkRateLimit("a.test", 0, state), undefined);
		assert.equal(wg.checkRateLimit("b.test", 0, state), undefined);
		assert.ok(wg.checkRateLimit("A.TEST", 100, state));
	});
});

describe("no-bypass guideline (before_agent_start)", () => {
	it("appends the guideline once to promptGuidelines and does not duplicate it", () => {
		const handlers = {};
		wg.default({ on: (name, fn) => (handlers[name] = fn) });
		const options = { promptGuidelines: ["existing rule"] };
		handlers.before_agent_start({ systemPromptOptions: options });
		handlers.before_agent_start({ systemPromptOptions: options });
		assert.deepEqual(options.promptGuidelines, ["existing rule", wg.NO_BYPASS_GUIDELINE]);
	});
	it("mentions bash and the block so the model can recognise it", () => {
		assert.match(wg.NO_BYPASS_GUIDELINE, /bash/);
		assert.match(wg.NO_BYPASS_GUIDELINE, /blocked/);
	});
});
