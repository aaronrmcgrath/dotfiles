import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

// Survives compaction and stalls: the driver records what it is doing. While a task is active,
// (a) the task_state result carries the reminder into history, so it stays a stable prompt prefix (a per-request
//     reminder broke the prompt cache every turn), and it is re-sent once after compaction,
// (b) a turn that ends in prose without a tool call gets one guarded continuation.
// Not for: questions to the user (text ending in "?") and finished work (task_state done).

export interface TaskState {
	active: boolean;
	waiting?: boolean;
	goal: string;
	step: string;
	nextAction: string;
	files: string[];
}

const EMPTY: TaskState = { active: false, goal: "", step: "", nextAction: "", files: [] };
const MAX_AUTO_CONTINUES_PER_PROMPT = 2;

export function reminderText(s: TaskState): string {
	return [
		"[task-state] Active task. Continue it with tools; do not restate the plan.",
		"If the user's message is a new, unrelated request, answer it first and keep this task active.",
		`Goal: ${s.goal}`,
		`Step: ${s.step}`,
		`Next action: ${s.nextAction}`,
		s.files.length ? `Files: ${s.files.join(", ")}` : "",
		'When the whole task is finished: call task_state with action "done", then end your final message with the exact token TASK-DONE.',
	]
		.filter(Boolean)
		.join("\n");
}

export const DONE_MARKER = "TASK-DONE";

/** True when a reply carries the completion marker. */
export function isDoneReply(text: string): boolean {
	return text.includes(DONE_MARKER);
}

export function shouldContinue(text: string, autoCount: number, s: TaskState): boolean {
	if (!s.active || s.waiting) return false;
	if (autoCount >= MAX_AUTO_CONTINUES_PER_PROMPT) return false;
	if (text.trim().endsWith("?")) return false;
	if (/\bWAITING\b/.test(text)) return false;
	return true;
}

/** The reminder is for continuation-style messages only. A new, real request is answered normally. */
export function isContinuation(lastUserText: string | undefined): boolean {
	if (lastUserText === undefined) return true;
	const t = lastUserText.trim();
	return t.length < 40 || /^(continue|resume|go on|keep going|next)\b/i.test(t);
}

/** Read the latest task-state entry from the current session branch. */
export function restoreState(entries: any[]): TaskState {
	for (let i = entries.length - 1; i >= 0; i--) {
		const e = entries[i];
		if (e?.type === "custom" && e.customType === "task-state" && e.data) return e.data as TaskState;
	}
	return { ...EMPTY };
}

function textOf(message: any): string {
	if (!Array.isArray(message?.content)) return "";
	return message.content
		.filter((b: any) => b?.type === "text" && typeof b.text === "string")
		.map((b: any) => b.text)
		.join("\n");
}

export default function (pi: ExtensionAPI) {
	let state: TaskState = { ...EMPTY };
	let autoContinues = 0;

	const publish = () => {
		(globalThis as any).__taskStateActive = state.active;
	};

	pi.on("session_start", async (_event, ctx) => {
		state = restoreState(ctx.sessionManager.getBranch());
		publish();
	});

	pi.on("before_agent_start", async (event: any) => {
		autoContinues = 0;
		// A new, real request means the user has moved on. Close the old task so it can't leak
		// into the new one. "Continue."-style messages keep it open.
		const prompt = typeof event?.prompt === "string" ? event.prompt : undefined;
		if (state.active && prompt !== undefined && !isContinuation(prompt)) {
			state = { ...EMPTY };
			publish();
			pi.appendEntry<TaskState>("task-state", { ...state });
		}
	});

	pi.on("session_compact", async () => {
		if (!state.active) return;
		pi.sendMessage({ customType: "task-state", content: reminderText(state), display: false }, { deliverAs: "nextTurn" });
	});

	pi.on("agent_before_settle", async (event) => {
		if (event.outcome !== "completed") return;
		const lastReply = [...event.context.contextMessages].reverse().find((m: any) => m.role === "assistant") as any;
		if (state.active && lastReply && isDoneReply(textOf(lastReply))) {
			state = { ...EMPTY };
			publish();
			pi.appendEntry<TaskState>("task-state", { ...state });
			return;
		}
		const last = [...event.context.contextMessages].reverse().find((m: any) => m.role === "assistant") as any;
		if (!last || last.stopReason !== "stop") return;
		if (last.content?.some((b: any) => b?.type === "toolCall")) return;
		const text = textOf(last);
		if (!shouldContinue(text, autoContinues, state)) return;

		autoContinues += 1;
		return {
			continue: true,
			entries: [
				{
					type: "custom_message",
					customType: "task-state",
					content: `${reminderText(state)}\nThe last reply had no tool call. Take the next action now.`,
					display: false,
				},
			],
		};
	});

	pi.registerTool({
		name: "task_state",
		label: "Task state",
		description:
			'Track the multi-step task you are working on. Call with action "set" at the start of multi-step work and whenever the step or next action changes. Use action "wait" when you are blocked on something outside your control (for example a file the user must create); no automatic continuation happens while waiting. Call with action "done" when the whole task is finished.',
		parameters: Type.Object({
			action: Type.Union([Type.Literal("set"), Type.Literal("wait"), Type.Literal("done")]),
			goal: Type.Optional(Type.String({ description: "What the whole task achieves" })),
			step: Type.Optional(Type.String({ description: "Current step, e.g. 'phase 3 step 2 of 4'" })),
			next_action: Type.Optional(Type.String({ description: "The very next tool call or change to make" })),
			files: Type.Optional(Type.Array(Type.String(), { description: "Project-relative files involved" })),
		}),
		async execute(_id, params) {
			if (params.action === "done") {
				state = { ...EMPTY };
			} else {
				state = {
					active: true,
					waiting: params.action === "wait",
					goal: params.goal ?? state.goal,
					step: params.step ?? state.step,
					nextAction: params.next_action ?? state.nextAction,
					files: params.files ?? state.files,
				};
			}
			publish();
			pi.appendEntry<TaskState>("task-state", { ...state });
			return {
				content: [
					{
						type: "text" as const,
						text: state.active ? reminderText(state) : "Task marked done.",
					},
				],
				details: undefined,
			};
		},
	} as any);
}
