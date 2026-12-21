import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { cpSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const here = import.meta.dirname;
const extDir = mkdtempSync(join(tmpdir(), "api-call-ext-"));
cpSync(join(here, "stubs", "node_modules"), join(extDir, "node_modules"), { recursive: true });
mkdirSync(join(extDir, "extensions"));
mkdirSync(join(extDir, "lib"));
copyFileSync(join(here, "..", "extensions", "api-call.ts"), join(extDir, "extensions", "api-call.ts"));
copyFileSync(join(here, "..", "lib", "api-secrets.ts"), join(extDir, "lib", "api-secrets.ts"));
const api = await import(join(extDir, "extensions", "api-call.ts"));

const SECRET = "sk-test-SECRET-123";
const seen = [];
let server;
let base;

const dir = mkdtempSync(join(tmpdir(), "api-call-"));
const allowlist = join(dir, "api-allowlist.json");

function writeConfig(services) {
	writeFileSync(allowlist, JSON.stringify({ services }));
}

before(async () => {
	server = createServer((req, res) => {
		let body = "";
		req.on("data", (c) => (body += c));
		req.on("end", () => {
			seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, contentType: req.headers["content-type"], body });
			if (req.url.startsWith("/v1/big")) {
				res.writeHead(200, { "content-type": "text/plain" });
				res.end("x".repeat(50_000));
				return;
			}
			if (req.url.startsWith("/v1/slow")) {
				setTimeout(() => {
					res.writeHead(200);
					res.end("late");
				}, 500);
				return;
			}
			if (req.url.startsWith("/v1/redirect")) {
				res.writeHead(302, { location: "/elsewhere" });
				res.end();
				return;
			}
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ ok: true, url: req.url }));
		});
	});
	await new Promise((r) => server.listen(0, "127.0.0.1", r));
	base = `http://127.0.0.1:${server.address().port}/v1`;
	writeConfig({
		mock: {
			baseUrl: base,
			allowedMethods: ["GET", "POST"],
			authEnv: "MOCK_API_KEY",
			timeoutMs: 2000,
			maxBytes: 1024,
		},
		readonly: { baseUrl: base, authEnv: "MOCK_API_KEY" },
		writable: { baseUrl: base, allowedMethods: ["GET", "POST", "PUT", "PATCH", "DELETE"], auth: { envVar: "MOCK_API_KEY" } },
		slow: { baseUrl: base, timeoutMs: 100 },
	});
});

after(() => server.close());

const env = { MOCK_API_KEY: SECRET };

describe("loadAllowlist", () => {
	it("missing file returns a setup message, not a crash", () => {
		assert.throws(() => api.loadAllowlist(join(dir, "nope.json")), /not configured/);
	});
	it("malformed JSON is reported", () => {
		const bad = join(dir, "bad.json");
		writeFileSync(bad, "{ nope");
		assert.throws(() => api.loadAllowlist(bad), /not valid JSON/);
	});
	it("a service without baseUrl is rejected", () => {
		const f = join(dir, "nourl.json");
		writeFileSync(f, JSON.stringify({ services: { x: {} } }));
		assert.throws(() => api.loadAllowlist(f), /needs a string baseUrl/);
	});
	it("a non-http baseUrl is rejected", () => {
		const f = join(dir, "ftp.json");
		writeFileSync(f, JSON.stringify({ services: { x: { baseUrl: "file:///etc" } } }));
		assert.throws(() => api.loadAllowlist(f), /must be an http\(s\) URL/);
	});
});

describe("buildUrl and validation", () => {
	const svc = { baseUrl: "https://api.example.com/v1" };
	it("joins a relative path under the baseUrl prefix", () => {
		assert.equal(api.buildUrl(svc, "/items/42").toString(), "https://api.example.com/v1/items/42");
	});
	it("adds query parameters", () => {
		assert.equal(api.buildUrl(svc, "items", { q: "a b" }).searchParams.get("q"), "a b");
	});
	it("rejects absolute URLs and protocol-relative paths", () => {
		assert.throws(() => api.buildUrl(svc, "https://evil.test/x"), /not an absolute URL/);
		assert.throws(() => api.buildUrl(svc, "//evil.test/x"), /not an absolute URL/);
	});
	it("rejects path traversal", () => {
		assert.throws(() => api.buildUrl(svc, "../admin"), /traversal/);
		assert.throws(() => api.buildUrl(svc, "a/..\\..\\b"), /traversal/);
	});
	it("rejects percent-encoded traversal and encoded separators", () => {
		assert.throws(() => api.buildUrl(svc, "/items/%2e%2e/secret"), /traversal/);
		assert.throws(() => api.buildUrl(svc, "/%2E%2E/x"), /traversal/);
		assert.throws(() => api.buildUrl(svc, "/a%2f..%2fb"), /traversal/);
	});
	it("rejects malformed percent-encoding", () => {
		assert.throws(() => api.buildUrl(svc, "/%zz"), /malformed percent-encoding/);
	});
	it("accepts valid encoding without traversal", () => {
		assert.equal(api.buildUrl(svc, "/items/42").toString(), "https://api.example.com/v1/items/42");
		assert.equal(api.buildUrl(svc, "/items/a%20b").toString(), "https://api.example.com/v1/items/a%20b");
	});
});

describe("checkMethod", () => {
	it("defaults to GET only", () => {
		assert.equal(api.checkMethod({ baseUrl: "https://x.test" }, "get"), "GET");
		assert.throws(() => api.checkMethod({ baseUrl: "https://x.test" }, "POST"), /not allowed/);
	});
	it("honours allowedMethods case-insensitively", () => {
		assert.equal(api.checkMethod({ baseUrl: "https://x.test", allowedMethods: ["post"] }, "POST"), "POST");
		assert.throws(() => api.checkMethod({ baseUrl: "https://x.test", allowedMethods: ["post"] }, "DELETE"), /DELETE is not implemented/);
	});
});

describe("callApi end to end against a local mock", () => {
	it("rejects an unknown service", async () => {
		await assert.rejects(api.callApi({ service: "nope", path: "/x" }, allowlist, env), /unknown service "nope"/);
	});
	it("treats Object.prototype keys as unknown services, not as config", async () => {
		for (const name of ["constructor", "__proto__", "toString"]) {
			await assert.rejects(api.callApi({ service: name, path: "/x" }, allowlist, env), /unknown service/);
		}
	});
	it("rejects a disallowed method before any request is sent", async () => {
		seen.length = 0;
		await assert.rejects(
			api.callApi({ service: "readonly", method: "POST", path: "/x" }, allowlist, env),
			/method POST is not allowed/,
		);
		assert.equal(seen.length, 0);
	});
	it("rejects path traversal before any request is sent", async () => {
		seen.length = 0;
		await assert.rejects(api.callApi({ service: "mock", path: "../secret" }, allowlist, env), /traversal/);
		assert.equal(seen.length, 0);
	});
	it("injects the auth header from the env var", async () => {
		seen.length = 0;
		const out = await api.callApi({ service: "mock", path: "/ping", query: { a: "1" } }, allowlist, env);
		assert.equal(seen[0].auth, `Bearer ${SECRET}`);
		assert.match(out, /^HTTP 200 GET/);
		assert.match(out, /"ok":true/);
	});
	it("never leaks the secret into the returned text", async () => {
		const out = await api.callApi({ service: "mock", path: "/ping" }, allowlist, env);
		assert.equal(out.includes(SECRET), false);
	});
	it("errors without leaking when the auth env var is missing", async () => {
		await assert.rejects(
			api.callApi({ service: "mock", path: "/ping" }, allowlist, {}),
			(err) => /MOCK_API_KEY is not set/.test(err.message) && !err.message.includes(SECRET),
		);
	});
	it("sends a JSON body on PUT and PATCH with Content-Type", async () => {
		for (const method of ["PUT", "PATCH"]) {
			seen.length = 0;
			await api.callApi({ service: "writable", method, path: "/items/1", body: { n: 3 } }, allowlist, env);
			assert.equal(seen[0].method, method);
			assert.deepEqual(JSON.parse(seen[0].body), { n: 3 });
			assert.equal(seen[0].contentType, "application/json");
		}
	});
	it("DELETE throws not-implemented before any request, even when allowed", async () => {
		seen.length = 0;
		await assert.rejects(
			api.callApi({ service: "writable", method: "DELETE", path: "/items/1" }, allowlist, env),
			/DELETE is not implemented\./,
		);
		assert.equal(seen.length, 0);
	});
	it("GET stays the default method", async () => {
		seen.length = 0;
		await api.callApi({ service: "mock", path: "/ping" }, allowlist, env);
		assert.equal(seen[0].method, "GET");
	});
	it("sends a JSON body on POST", async () => {
		seen.length = 0;
		await api.callApi({ service: "mock", method: "POST", path: "/items", body: { n: 2 } }, allowlist, env);
		assert.equal(seen[0].method, "POST");
		assert.deepEqual(JSON.parse(seen[0].body), { n: 2 });
	});
	it("truncates the response at maxBytes", async () => {
		const out = await api.callApi({ service: "mock", path: "/big" }, allowlist, env);
		assert.match(out, /\[truncated at 1024 bytes\]/);
		assert.ok(out.length < 1024 + 200, `output too long: ${out.length}`);
	});
	it("times out using the service timeoutMs", async () => {
		await assert.rejects(api.callApi({ service: "slow", path: "/slow" }, allowlist, env), /timed out after 100ms/);
	});
	it("does not follow redirects, so auth cannot leak to another host", async () => {
		await assert.rejects(api.callApi({ service: "mock", path: "/redirect" }, allowlist, env), /failed/);
	});
});
