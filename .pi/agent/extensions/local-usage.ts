import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

interface Reply {
  ts: number;
  model: string;
  input: number;
  output: number;
}

interface Tally {
  replies: number;
  input: number;
  output: number;
}

const SESSIONS_DIR = join(process.env.HOME ?? "", ".pi", "agent", "sessions");
const TIME_ZONE = "America/Chicago";
const DAY_MS = 86_400_000;

function toReply(message: any, ts: number): Reply | null {
  if (message?.role !== "assistant" || message.provider !== "ollama" || !message.usage) return null;
  return { ts, model: String(message.model), input: message.usage.input ?? 0, output: message.usage.output ?? 0 };
}

function listSessionFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files.push(...listSessionFiles(path));
    else if (name.endsWith(".jsonl")) files.push(path);
  }
  return files;
}

function loadDiskReplies(): Reply[] {
  const replies: Reply[] = [];
  for (const file of listSessionFiles(SESSIONS_DIR)) {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const record = JSON.parse(line);
        if (record.type !== "message") continue;
        const reply = toReply(record.message, Date.parse(record.timestamp));
        if (reply) replies.push(reply);
      } catch {}
    }
  }
  return replies;
}

function branchReplies(entries: any[]): Reply[] {
  const replies: Reply[] = [];
  for (const entry of entries) {
    if (entry.type !== "message") continue;
    const reply = toReply(entry.message, Date.parse(entry.timestamp));
    if (reply) replies.push(reply);
  }
  return replies;
}

function chicagoWallTime(ms: number): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: TIME_ZONE,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(ms)
      .map((p) => [p.type, p.value]),
  );
  return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
}

function chicagoMidnight(year: number, month: number, day: number): number {
  const guess = Date.UTC(year, month, day);
  return guess - (chicagoWallTime(guess) - guess);
}

function tally(replies: Reply[]): Map<string, Tally> {
  const tallies = new Map<string, Tally>();
  for (const r of replies) {
    const t = tallies.get(r.model) ?? { replies: 0, input: 0, output: 0 };
    t.replies += 1;
    t.input += r.input;
    t.output += r.output;
    tallies.set(r.model, t);
  }
  return tallies;
}

function formatSection(title: string, replies: Reply[]): string {
  let output = `${title}\n${"-".repeat(title.length)}\n`;
  const tallies = tally(replies);
  if (tallies.size === 0) return output + "No Ollama usage recorded.\n";
  const total: Tally = { replies: 0, input: 0, output: 0 };
  for (const [model, t] of tallies) {
    output += `${model.padEnd(15)} replies=${t.replies.toString().padStart(4)}.  input=${t.input.toLocaleString().padStart(8)}.  output=${t.output.toLocaleString().padStart(8)}\n`;
    total.replies += t.replies;
    total.input += t.input;
    total.output += t.output;
  }
  output += `${"TOTAL".padEnd(15)} replies=${total.replies.toString().padStart(4)}.  input=${total.input.toLocaleString().padStart(8)}.  output=${total.output.toLocaleString().padStart(8)}\n`;
  return output;
}

export default function (pi: ExtensionAPI) {
  pi.registerCommand("local-usage", {
    description: "Token usage for local Ollama models (session, today, 24hr, month, last month, all time)",
    handler: async (_args, ctx) => {
      const now = Date.now();
      const wall = new Date(chicagoWallTime(now));
      const year = wall.getUTCFullYear();
      const month = wall.getUTCMonth();
      const day = wall.getUTCDate();

      const todayStart = chicagoMidnight(year, month, day);
      const monthStart = chicagoMidnight(year, month, 1);
      const lastMonthStart = chicagoMidnight(year, month - 1, 1);

      const session = branchReplies(ctx.sessionManager.getBranch());
      const disk = loadDiskReplies();

      const sections: [string, Reply[]][] = [
        ["Current session", session],
        ["Today (since midnight CST)", disk.filter((r) => r.ts >= todayStart)],
        ["Last 24 hours", disk.filter((r) => r.ts >= now - DAY_MS)],
        ["Month to date", disk.filter((r) => r.ts >= monthStart)],
        ["Last month", disk.filter((r) => r.ts >= lastMonthStart && r.ts < monthStart)],
        ["All time", disk],
      ];

      const output =
        "Auto Agent Token Usage\n======================\n\n" +
        sections.map(([title, replies]) => formatSection(title, replies)).join("\n");

      ctx.ui.notify(output, "info");
    },
  });
}
