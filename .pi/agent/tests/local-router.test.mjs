import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "localrouter-home-"));
const realHome = process.env.HOME;
const agentDir = join(home, ".pi", "agent");
const logFile = join(agentDir, "logs", "local-routing.jsonl");
const DRIVER = { provider: "ollama", id: "qwen35-ext" };
const FALLBACK = { provider: "openrouter", id: "anthropic/claude-haiku-5.5" };

let route, commands = {}, resolveModelArg;
const setModelCalls = [];
before(async () => {
	process.env.HOME = home;
	mkdirSync(agentDir, { recursive: true });
	writeFileSync(join(agentDir, "local-auto.json"), JSON.stringify({ driver: DRIVER, fallback: FALLBACK, aliases: { neon: { provider: "openrouter", id: "x-ai/neon" } } }));
	const mod = await import(join(import.meta.dirname, "..", "extensions", "local-router.ts"));
	resolveModelArg = mod.resolveModelArg;
	let def;
	mod.default({
		registerVirtualModel: (d) => (def = d),
		registerCommand: (name, cmd) => (commands[name] = cmd),
		on: () => {},
		setModel: async (m) => (setModelCalls.push(m), true),
	});
	route = def.route;
});
after(() => {
	process.env.HOME = realHome;
	rmSync(home, { recursive: true, force: true });
});

const SESSION = "01a1dd2a-fdb0-7466-ba06-258c790ae721";
const ctx = { modelRegistry: { find: (provider, id) => ({ provider, id }) }, sessionManager: { getSessionId: () => SESSION } };
const logRows = () => (existsSync(logFile) ? readFileSync(logFile, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
const messages = [{ role: "user", content: "hi" }];

describe("local router retry logging", () => {
	it("records the failed model, stop reason and error text on a driver retry", () => {
		const failed = { model: { provider: "ollama", id: "qwen35-ext" }, message: { stopReason: "error", errorMessage: "stream ended without finish_reason" } };
		const out = route({ reason: "retry", failed, messages }, ctx);
		assert.deepEqual(out.model, { provider: FALLBACK.provider, id: FALLBACK.id });
		const row = logRows().at(-1);
		assert.equal(row.reason, "retry");
		assert.equal(row.role, "fallback");
		assert.equal(row.failedModel, "ollama/qwen35-ext");
		assert.equal(row.stopReason, "error");
		assert.equal(row.error, "stream ended without finish_reason");
	});

	it("truncates long error text to 300 characters", () => {
		const failed = { model: DRIVER, message: { stopReason: "error", errorMessage: "x".repeat(1000) } };
		route({ reason: "retry", failed, messages }, ctx);
		assert.equal(logRows().at(-1).error.length, 300);
	});

	it("tags every row with the session id, including sticky turns", () => {
		route({ reason: "user", messages }, ctx);
		route({ reason: "continuation", previous: { model: DRIVER }, messages }, ctx);
		const [user, sticky] = logRows().slice(-2);
		assert.equal(user.session, SESSION);
		assert.equal(sticky.session, SESSION);
		assert.equal(sticky.role, "sticky");
	});

	it("leaves error fields out of normal driver rows", () => {
		route({ reason: "user", messages }, ctx);
		const row = logRows().at(-1);
		assert.equal(row.role, "driver");
		assert.equal("error" in row, false);
		assert.equal("failedModel" in row, false);
	});
});

describe("/mode command and model resolution", () => {
	const catalog = [
		{ provider: "ollama", id: "qwen35-ext" },
		{ provider: "ollama", id: "coder14-godot" },
		{ provider: "openrouter", id: "anthropic/claude-haiku-5.5" },
		{ provider: "openrouter", id: "anthropic/claude-sonnet-4" },
		{ provider: "local", id: "auto" },
	];
	const modeCtx = {
		modelRegistry: {
			find: (p, id) => catalog.find((m) => m.provider === p && m.id === id),
			getAll: () => catalog,
		},
		ui: { notify: () => {} },
	};

	it("resolves aliases, provider/id, and substring matches", () => {
		const aliases = { neon: { provider: "openrouter", id: "x-ai/neon" } };
		assert.deepEqual(resolveModelArg("neon", "openrouter", aliases, modeCtx.modelRegistry), { provider: "openrouter", id: "x-ai/neon" });
		assert.deepEqual(resolveModelArg("sonnet", "openrouter", aliases, modeCtx.modelRegistry), { provider: "openrouter", id: "anthropic/claude-sonnet-4" });
		assert.deepEqual(resolveModelArg("coder14", "ollama", aliases, modeCtx.modelRegistry), { provider: "ollama", id: "coder14-godot" });
	});

	it("switches between hybrid, cloud, and local modes in local-auto.json", async () => {
		await commands.mode.handler("hybrid neon", modeCtx);
		let cfg = JSON.parse(readFileSync(join(agentDir, "local-auto.json"), "utf8"));
		assert.equal(cfg.mode, "hybrid");
		assert.equal(cfg.coder, true);
		assert.deepEqual(cfg.driver, { provider: "openrouter", id: "x-ai/neon" });

		await commands.mode.handler("cloud sonnet", modeCtx);
		cfg = JSON.parse(readFileSync(join(agentDir, "local-auto.json"), "utf8"));
		assert.equal(cfg.mode, "cloud");
		assert.equal(cfg.coder, false);
		assert.deepEqual(cfg.driver, { provider: "openrouter", id: "anthropic/claude-sonnet-4" });

		await commands.mode.handler("local", modeCtx);
		cfg = JSON.parse(readFileSync(join(agentDir, "local-auto.json"), "utf8"));
		assert.equal(cfg.mode, "local");
		assert.equal(cfg.coder, true);
		assert.deepEqual(cfg.driver, DRIVER);
	});

	it("returns the session to local/auto on /mode when another model is active", async () => {
		setModelCalls.length = 0;
		const notes = [];
		const ctxElsewhere = { ...modeCtx, model: { provider: "openrouter", id: "anthropic/claude-sonnet-4" }, ui: { notify: (m, l) => notes.push({ m, l }) } };
		await commands.mode.handler("local", ctxElsewhere);
		assert.deepEqual(setModelCalls, [{ provider: "local", id: "auto" }]);
		assert.match(notes.at(-1).m, /switched back to local\/auto/);
	});

	it("does not re-set the model when already on local/auto", async () => {
		setModelCalls.length = 0;
		await commands.mode.handler("local", { ...modeCtx, model: { provider: "local", id: "auto" } });
		assert.equal(setModelCalls.length, 0);
	});

	it("warns when the session cannot be switched back to local/auto", async () => {
		const notes = [];
		const failCtx = { ...modeCtx, model: { provider: "openrouter", id: "x" }, ui: { notify: (m, l) => notes.push({ m, l }) }, modelRegistry: { ...modeCtx.modelRegistry, find: () => undefined } };
		await commands.mode.handler("local", failCtx);
		assert.equal(notes.at(-1).l, "warning");
		assert.match(notes.at(-1).m, /could not switch/);
	});
});
