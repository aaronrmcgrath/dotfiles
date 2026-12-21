import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const here = import.meta.dirname;
const extDir = mkdtempSync(join(tmpdir(), "api-manage-ext-"));
cpSync(join(here, "stubs", "node_modules"), join(extDir, "node_modules"), { recursive: true });
mkdirSync(join(extDir, "extensions"));
mkdirSync(join(extDir, "lib"));
copyFileSync(join(here, "..", "extensions", "api-call.ts"), join(extDir, "extensions", "api-call.ts"));
copyFileSync(join(here, "..", "extensions", "api-manage.ts"), join(extDir, "extensions", "api-manage.ts"));
copyFileSync(join(here, "..", "lib", "api-secrets.ts"), join(extDir, "lib", "api-secrets.ts"));
const manage = await import(join(extDir, "extensions", "api-manage.ts"));

// Fake key shapes only. None is a real credential.
const FAKE_OR = "sk-or-v1-FAKEFAKEFAKEFAKEFAKEFAKE";
const FAKE_GH = "ghp_FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE";
const FAKE_BEARER = "Bearer abcdefghijk";
const FAKE_LONG = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6";

const good = { name: "openrouter", baseUrl: "https://openrouter.ai/api/v1", allowedMethods: ["GET", "POST"], auth: { type: "keychain", service: "openrouter" } };

function emptyConfig() {
	return { services: {} };
}

describe("validateEntry accepts a good entry", () => {
	it("returns the entry unchanged", () => {
		assert.deepEqual(manage.validateEntry(good), good);
	});
});

describe("validateEntry rejects", () => {
	it("a bad name", () => {
		for (const name of ["Upper", "1start", "has space", "x".repeat(41), "", "a.b"]) {
			assert.throws(() => manage.validateEntry({ ...good, name }), /name must match/, name);
		}
	});
	it("credentials in baseUrl", () => {
		assert.throws(() => manage.validateEntry({ ...good, baseUrl: "https://user:pass@x.test/v1" }), /must not contain credentials/);
	});
	it("a query in baseUrl", () => {
		assert.throws(() => manage.validateEntry({ ...good, baseUrl: "https://x.test/v1?k=1" }), /query or fragment/);
	});
	it("a fragment in baseUrl", () => {
		assert.throws(() => manage.validateEntry({ ...good, baseUrl: "https://x.test/v1#frag" }), /query or fragment/);
	});
	it("a non-http baseUrl", () => {
		assert.throws(() => manage.validateEntry({ ...good, baseUrl: "ftp://x.test" }), /must be http\(s\)/);
	});
	it("DELETE in allowedMethods", () => {
		assert.throws(() => manage.validateEntry({ ...good, allowedMethods: ["DELETE"] }), /DELETE is not implemented/);
	});
	it("an unknown method", () => {
		assert.throws(() => manage.validateEntry({ ...good, allowedMethods: ["TRACE"] }), /TRACE is not supported/);
	});
	it("secret-looking values in auth fields", () => {
		assert.throws(
			() => manage.validateEntry({ ...good, auth: { type: "envVar", envVar: "X", prefix: FAKE_BEARER } }),
			/looks like a secret/,
		);
		assert.throws(() => manage.validateEntry({ ...good, auth: { type: "keychain", service: FAKE_OR } }), /looks like a secret/);
	});
	it("secret-looking values in notes", () => {
		for (const notes of [`key is ${FAKE_OR}`, `token ${FAKE_GH}`, FAKE_BEARER, `hex ${FAKE_LONG}`]) {
			assert.throws(() => manage.validateEntry({ ...good, notes }), /looks like a secret/);
		}
	});
	it("an http non-localhost oauth redirectUri", () => {
		assert.throws(
			() => manage.validateEntry({ ...good, oauth: { redirectUri: "http://example.com/cb" } }),
			/must be https, or http on localhost/,
		);
	});
	it("an http oauth authorizeUrl", () => {
		assert.throws(() => manage.validateEntry({ ...good, oauth: { authorizeUrl: "http://x.test/auth" } }), /must be https/);
	});
	it("notes over 500 chars", () => {
		assert.throws(() => manage.validateEntry({ ...good, notes: "n".repeat(501) }), /500 characters/);
	});
	it("timeoutMs above 60000", () => {
		assert.throws(() => manage.validateEntry({ ...good, timeoutMs: 60001 }), /timeoutMs/);
	});
});

describe("validateEntry accepts localhost oauth redirect", () => {
	it("allows http on localhost", () => {
		assert.doesNotThrow(() => manage.validateEntry({ ...good, oauth: { redirectUri: "http://localhost:8080/cb" } }));
		assert.doesNotThrow(() => manage.validateEntry({ ...good, oauth: { redirectUri: "http://127.0.0.1/cb" } }));
	});
});

describe("applyAdd and applyRemove", () => {
	it("applyAdd refuses duplicates", () => {
		const once = manage.applyAdd(emptyConfig(), good);
		assert.throws(() => manage.applyAdd(once, good), /already exists/);
	});
	it("applyAdd preserves existing entries", () => {
		const first = manage.applyAdd(emptyConfig(), { name: "a", baseUrl: "https://a.test" });
		const second = manage.applyAdd(first, { name: "b", baseUrl: "https://b.test" });
		assert.deepEqual(Object.keys(second.services), ["a", "b"]);
	});
	it("applyAdd writes the auth pointer, not a value", () => {
		const cfg = manage.applyAdd(emptyConfig(), good);
		assert.deepEqual(cfg.services.openrouter.auth, { keychain: { service: "openrouter" } });
	});
	it("applyRemove refuses unknown names", () => {
		assert.throws(() => manage.applyRemove(emptyConfig(), "ghost"), /does not exist/);
	});
	it("applyRemove drops only the named entry", () => {
		const cfg = manage.applyAdd(manage.applyAdd(emptyConfig(), { name: "a", baseUrl: "https://a.test" }), { name: "b", baseUrl: "https://b.test" });
		assert.deepEqual(Object.keys(manage.applyRemove(cfg, "a").services), ["b"]);
	});
});

describe("list output", () => {
	it("contains no secret-like values, no account names, no pointers beyond service", () => {
		const cfg = manage.applyAdd(emptyConfig(), {
			...good,
			auth: { type: "keychain", service: "openrouter", account: "ACCT-TOKEN-ZZ" },
		});
		const out = manage.listEntries(cfg);
		assert.match(out, /openrouter/);
		assert.match(out, /auth=keychain/);
		assert.equal(out.includes("ACCT-TOKEN-ZZ"), false);
		assert.equal(manage.looksLikeSecret(out), false);
	});
	it("reports an empty config", () => {
		assert.equal(manage.listEntries(emptyConfig()), "(no services configured)");
	});
	it("reports legacy authEnv as envVar without showing the env var name", () => {
		const out = manage.listEntries({ services: { old: { baseUrl: "https://o.test", authEnv: "OLD_KEY_NAME" } } });
		assert.match(out, /auth=envVar/);
		assert.equal(out.includes("OLD_KEY_NAME"), false);
	});
});

describe("runManage round-trip against a temp allowlist", () => {
	const dir = mkdtempSync(join(tmpdir(), "api-manage-"));
	const file = join(dir, "api-allowlist.json");
	const yes = { hasUI: true, ui: { confirm: async () => true } };
	const no = { hasUI: true, ui: { confirm: async () => false } };
	const run = (params, ctx = yes) => manage.runManage(params, ctx, file);

	it("add without UI refuses and writes nothing", async () => {
		const res = await run({ action: "add", ...good }, { hasUI: false });
		assert.equal(res.isError, true);
		assert.match(res.text, /needs an interactive UI/);
		assert.equal(existsSync(file), false);
	});
	it("add with UI writes a 0600 file that list shows", async () => {
		const res = await run({ action: "add", ...good });
		assert.equal(res.isError, undefined);
		assert.equal(statSync(file).mode & 0o777, 0o600);
		const listed = await run({ action: "list" });
		assert.match(listed.text, /openrouter/);
		assert.match(listed.text, /auth=keychain/);
	});
	it("add keeps existing entries", async () => {
		await run({ action: "add", name: "other", baseUrl: "https://other.test" });
		const cfg = JSON.parse(readFileSync(file, "utf8"));
		assert.deepEqual(Object.keys(cfg.services).sort(), ["openrouter", "other"]);
	});
	it("refuses a duplicate add", async () => {
		const res = await run({ action: "add", ...good });
		assert.equal(res.isError, true);
		assert.match(res.text, /already exists/);
	});
	it("a declined confirm leaves the file unchanged", async () => {
		const before = readFileSync(file, "utf8");
		const res = await run({ action: "add", name: "nope", baseUrl: "https://nope.test" }, no);
		assert.equal(res.isError, true);
		assert.equal(readFileSync(file, "utf8"), before);
	});
	it("remove refuses an unknown name", async () => {
		const res = await run({ action: "remove", name: "ghost" });
		assert.equal(res.isError, true);
		assert.match(res.text, /does not exist/);
	});
	it("remove drops the entry and keeps the rest", async () => {
		const res = await run({ action: "remove", name: "openrouter" });
		assert.equal(res.isError, undefined);
		assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, "utf8")).services), ["other"]);
		assert.equal(statSync(file).mode & 0o777, 0o600);
	});
	it("rejects an invalid action", async () => {
		const res = await run({ action: "update" });
		assert.equal(res.isError, true);
	});
});
