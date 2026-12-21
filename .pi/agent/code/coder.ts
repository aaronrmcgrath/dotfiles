import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_CODER_MODEL = process.env.PI_WEB_CODER_MODEL || "coder14-ext";
// Escalation off by default: coder32-ext (19GB) spills off 16GB VRAM onto CPU (0/4 rescues, up to 275s stall in shakeout).
// Opt in with PI_WEB_CODER_ESCALATION=coder32-ext if desired.
export const ESCALATION_CODER_MODEL = process.env.PI_WEB_CODER_ESCALATION || "";
export const OLLAMA_URL = process.env.PI_OLLAMA_URL || "http://localhost:11434/api/chat";
export const CODER_NUM_CTX = 16384;
export const CODER_TIMEOUT_MS = 300_000;

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };
export type CoderFetch = typeof fetch;

let activeSessionId: string | undefined;

export function setCodeSessionId(id: string | undefined) {
	activeSessionId = id;
}

export function isHybridCoderEnabled(): boolean {
	try {
		const autoPath = join(homedir(), ".pi", "agent", "local-auto.json");
		if (existsSync(autoPath)) {
			const data = JSON.parse(readFileSync(autoPath, "utf8"));
			return data.coder !== false;
		}
	} catch {
		// default true
	}
	return true;
}

export function logRouting(entry: Record<string, unknown>) {
	try {
		const dir = process.env.PI_AGENT_LOG_DIR || join(homedir(), ".pi", "agent", "logs");
		mkdirSync(dir, { recursive: true });
		appendFileSync(
			join(dir, "local-routing.jsonl"),
			`${JSON.stringify({ ts: new Date().toISOString(), session: activeSessionId ?? process.env.PI_SESSION_ID, ...entry })}\n`,
		);
	} catch {
		// Logging must never break a tool call.
	}
}

let coderQueue: Promise<unknown> = Promise.resolve();

/** Serialize local Ollama coder calls 1-at-a-time so parallel tool calls never contend on the GPU. */
function enqueueCoder<T>(fn: () => Promise<T>): Promise<T> {
	const next = coderQueue.then(fn, fn);
	coderQueue = next.then(
		() => undefined,
		() => undefined,
	);
	return next;
}

export async function callLocalCoder(
	messages: ChatMessage[],
	opts: { model?: string; signal?: AbortSignal; fetchFn?: CoderFetch } = {},
): Promise<string> {
	return enqueueCoder(async () => {
		const model = opts.model ?? DEFAULT_CODER_MODEL;
		const fetchFn = opts.fetchFn ?? fetch;
		const started = Date.now();
		const timeout = AbortSignal.timeout(CODER_TIMEOUT_MS);
		const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;

		const res = await fetchFn(OLLAMA_URL, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				model,
				messages,
				stream: false,
				options: { num_ctx: CODER_NUM_CTX, temperature: 0.2 },
			}),
			signal,
		});

		if (!res.ok) {
			const body = await res.text().catch(() => "");
			logRouting({ role: "coder", model, ms: Date.now() - started, ok: false, error: `HTTP ${res.status}` });
			throw new Error(`Ollama coder HTTP ${res.status}: ${body.slice(0, 200)}`);
		}

		const data = (await res.json()) as { message?: { content?: string }; prompt_eval_count?: number; eval_count?: number };
		const content = data.message?.content ?? "";
		logRouting({
			role: "coder",
			model,
			ms: Date.now() - started,
			ok: content.trim().length > 0,
			promptTokens: data.prompt_eval_count,
			evalTokens: data.eval_count,
		});
		return content;
	});
}
