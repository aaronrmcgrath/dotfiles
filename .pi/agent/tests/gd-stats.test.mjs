import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const script = join(import.meta.dirname, "..", "scripts", "gd-stats.mjs");
const dir = mkdtempSync(join(tmpdir(), "gdstats-"));
const log = join(dir, "routing.jsonl");
const rows = [
	{ ts: "2026-11-15T01:00:00Z", reason: "user", model: "ollama/qwen35-ext", role: "driver", messages: 2, session: "s1" },
	{ ts: "2026-11-15T01:01:00Z", reason: "retry", model: "openrouter/anthropic/claude-haiku-5.5", role: "fallback", messages: 9, failedModel: "ollama/qwen35-ext", stopReason: "error", error: "stream ended without finish_reason", session: "s1" },
	{ ts: "2026-11-15T01:02:00Z", reason: "retry", model: "openrouter/anthropic/claude-haiku-5.5", role: "fallback", messages: 9, session: "s2" },
];
writeFileSync(log, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
const run = (...args) => execFileSync(process.execPath, [script, ...args], { encoding: "utf8" });

describe("gd-stats driver retries", () => {
	it("reads a log path given as the first argument", () => {
		const out = run(log);
		assert.match(out, new RegExp(`log: ${log.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
		assert.match(out, /retry: 2 {2}failed: ollama\/qwen35-extx1 {2}\(no detail\)x1/);
	});
	it("summarises failure text for rows that have it", () => {
		const out = run(log);
		assert.match(out, /with error text: 1 of 2/);
		assert.match(out, /1x error: stream ended without finish_reason/);
	});
	it("filters by session when --session is given", () => {
		const out = run(log, "--session", "s2");
		assert.match(out, /retry: 1 {2}failed: \(no detail\)x1/);
	});
});

after(() => rmSync(dir, { recursive: true, force: true }));
