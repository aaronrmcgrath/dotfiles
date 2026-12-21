import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const envKeys = await import(join(import.meta.dirname, "..", "code", "env-keys.ts"));

describe("parseEnvKeys", () => {
	it("extracts sorted unique variable names and never returns values", () => {
		const text = [
			"# database config",
			"DATABASE_URL=postgres://user:supersecret@localhost/db?sslmode=disable",
			"export SESSION_SECRET='ultra-secret-value=123'",
			"",
			"API_KEY=sk-live-999999",
			"API_KEY=sk-live-duplicate",
			"not-a-valid-key=oops",
			"NO_EQUALS_LINE",
		].join("\n");

		const keys = envKeys.parseEnvKeys(text);
		assert.deepEqual(keys, ["API_KEY", "DATABASE_URL", "SESSION_SECRET"]);
		const serialized = JSON.stringify(keys);
		assert.equal(serialized.includes("supersecret"), false);
		assert.equal(serialized.includes("ultra-secret"), false);
		assert.equal(serialized.includes("sk-live"), false);
	});
});

describe("readEnvKeys", () => {
	it("reads .env and diffs against .env.example without leaking values", () => {
		const dir = mkdtempSync(join(tmpdir(), "env-keys-"));
		writeFileSync(join(dir, ".env"), "DATABASE_URL=secret1\nEXTRA_TOKEN=secret2\n");
		writeFileSync(join(dir, ".env.example"), "DATABASE_URL=\nSMTP_HOST=\n");

		const res = envKeys.readEnvKeys(dir);
		assert.equal(res.file, ".env");
		assert.deepEqual(res.keys, ["DATABASE_URL", "EXTRA_TOKEN"]);
		assert.equal(res.count, 2);
		assert.equal(res.example_file, ".env.example");
		assert.deepEqual(res.missing_in_env, ["SMTP_HOST"]);
		assert.deepEqual(res.extra_in_env, ["EXTRA_TOKEN"]);
		assert.equal(JSON.stringify(res).includes("secret1"), false);
		assert.equal(JSON.stringify(res).includes("secret2"), false);
	});

	it("rejects paths outside cwd and non-.env files", () => {
		const dir = mkdtempSync(join(tmpdir(), "env-keys-err-"));
		writeFileSync(join(dir, "config.yaml"), "KEY=val\n");

		assert.throws(() => envKeys.readEnvKeys(dir, "../.env"), /outside the working directory/);
		assert.throws(() => envKeys.readEnvKeys(dir, "config.yaml"), /not a \.env file/);
		assert.throws(() => envKeys.readEnvKeys(dir, ".env"), /does not exist/);
	});
});
