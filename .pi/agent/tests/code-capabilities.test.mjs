import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const engine = await import(join(import.meta.dirname, "..", "code", "engine.ts"));

function projectOf(marker, files = {}) {
	const root = mkdtempSync(join(tmpdir(), "code-cap-"));
	writeFileSync(join(root, marker), "");
	for (const [rel, text] of Object.entries(files)) writeFileSync(join(root, rel), text);
	return root;
}

describe("code_run: unsupported languages return an explicit error", () => {
	it("refuses a Go project with a not-supported message, not a crash", async () => {
		const root = projectOf("go.mod", { "main.go": "package main\n" });
		await assert.rejects(() => engine.runProject(root), /not supported.*go/i);
	});
	it("refuses a Python project", async () => {
		const root = projectOf("pyproject.toml", { "app.py": "print(1)\n" });
		await assert.rejects(() => engine.runProject(root), /not supported.*python/i);
	});
});

describe("code_change_signature: unsupported languages return an explicit error", () => {
	it("refuses a Go file with a not-supported message", async () => {
		const root = projectOf("go.mod", { "main.go": "package main\n\nfunc add(a int) int { return a }\n" });
		await assert.rejects(
			() => engine.changeSignature(root, "main.go", "add", "a int, b int"),
			/not supported.*go/i,
		);
	});
});
