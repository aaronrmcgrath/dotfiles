import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const here = import.meta.dirname;
const extDir = mkdtempSync(join(tmpdir(), "api-secrets-ext-"));
cpSync(join(here, "stubs", "node_modules"), join(extDir, "node_modules"), { recursive: true });
mkdirSync(join(extDir, "extensions"));
mkdirSync(join(extDir, "lib"));
copyFileSync(join(here, "..", "extensions", "api-call.ts"), join(extDir, "extensions", "api-call.ts"));
copyFileSync(join(here, "..", "lib", "api-secrets.ts"), join(extDir, "lib", "api-secrets.ts"));
const secrets = await import(join(extDir, "lib", "api-secrets.ts"));
const api = await import(join(extDir, "extensions", "api-call.ts"));

// Stub secret only. Never a real key.
const STUB_SECRET = "STUB-SECRET-VALUE-9f8e7d";

function stubLookup(calls, value = STUB_SECRET) {
	return async (args) => {
		calls.push(args);
		return value;
	};
}

function failingLookup() {
	return async () => {
		throw new Error(`secret-tool exploded with ${STUB_SECRET}`);
	};
}

describe("keychain lookup", () => {
	it("passes service and account as an args array", async () => {
		const calls = [];
		await secrets.resolveSecret("svc", { keychain: { service: "openrouter", account: "aaron" } }, {}, stubLookup(calls));
		assert.deepEqual(calls, [["service", "openrouter", "account", "aaron"]]);
	});
	it("omits account when not configured", async () => {
		const calls = [];
		await secrets.resolveSecret("svc", { keychain: { service: "openrouter" } }, {}, stubLookup(calls));
		assert.deepEqual(calls, [["service", "openrouter"]]);
	});
	it("a failed lookup names the service and never the value", async () => {
		await assert.rejects(
			secrets.resolveSecret("mysvc", { keychain: { service: "mysvc" } }, {}, failingLookup()),
			(err) => /keychain lookup for service "mysvc" failed/.test(err.message) && !err.message.includes(STUB_SECRET),
		);
	});
	it("an empty lookup result fails closed", async () => {
		await assert.rejects(
			secrets.resolveSecret("mysvc", { keychain: { service: "mysvc" } }, {}, stubLookup([], "")),
			/keychain lookup for service "mysvc" failed/,
		);
	});
});

describe("source selection", () => {
	it("rejects keychain and envVar set together", async () => {
		await assert.rejects(
			secrets.resolveSecret("both", { keychain: { service: "x" }, envVar: "X_KEY" }, { X_KEY: STUB_SECRET }, stubLookup([])),
			/exactly one auth source/,
		);
	});
	it("rejects a legacy authEnv alongside auth", () => {
		const dir = mkdtempSync(join(tmpdir(), "api-secrets-cfg-"));
		const file = join(dir, "list.json");
		writeFileSync(file, JSON.stringify({ services: { x: { baseUrl: "https://x.test", auth: { envVar: "A" }, authEnv: "B" } } }));
		assert.throws(() => api.loadAllowlist(file), /either auth or authEnv/);
	});
	it("envVar reads from the passed env at request time", async () => {
		const secret = await secrets.resolveSecret("e", { envVar: "STUB_VAR" }, { STUB_VAR: STUB_SECRET }, stubLookup([]));
		assert.equal(secret, STUB_SECRET);
	});
	it("envVar missing names the variable and the service, not a value", async () => {
		await assert.rejects(
			secrets.resolveSecret("e", { envVar: "STUB_VAR" }, {}, stubLookup([])),
			/env var STUB_VAR is not set for service "e"/,
		);
	});
	it("no auth configured yields no secret", async () => {
		assert.equal(await secrets.resolveSecret("n", undefined, {}, stubLookup([])), undefined);
		assert.equal(await secrets.resolveSecret("n", { none: true }, {}, stubLookup([])), undefined);
	});
});

describe("header injection", () => {
	it("defaults to Authorization with a Bearer prefix", async () => {
		const headers = await secrets.authHeaders("h", { keychain: { service: "s" } }, {}, stubLookup([]));
		assert.deepEqual(headers, { Authorization: `Bearer ${STUB_SECRET}` });
	});
	it("honours a custom header and prefix", async () => {
		const headers = await secrets.authHeaders(
			"h",
			{ envVar: "STUB_VAR", header: "X-Api-Key", prefix: "" },
			{ STUB_VAR: STUB_SECRET },
			stubLookup([]),
		);
		assert.deepEqual(headers, { "X-Api-Key": STUB_SECRET });
	});
	it("returns no headers when there is no auth", async () => {
		assert.deepEqual(await secrets.authHeaders("h", undefined, {}, stubLookup([])), {});
	});
});

describe("legacy authEnv mapping", () => {
	it("maps authEnv/authHeader/authPrefix onto the auth object", () => {
		const auth = api.authConfigOf({ baseUrl: "https://x.test", authEnv: "K", authHeader: "X-K", authPrefix: "Token " });
		assert.deepEqual(auth, { envVar: "K", header: "X-K", prefix: "Token " });
	});
	it("returns undefined when no auth is configured", () => {
		assert.equal(api.authConfigOf({ baseUrl: "https://x.test" }), undefined);
	});
});
