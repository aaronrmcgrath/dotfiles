import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const engine = await import(join(import.meta.dirname, "..", "code", "engine.ts"));

function makeTsFixture() {
	const dir = mkdtempSync(join(tmpdir(), "code-ts-fixture-"));
	writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "ts-demo", type: "module" }, null, 2));
	writeFileSync(
		join(dir, "math.ts"),
		[
			'import { basename } from "node:path";',
			"",
			"export interface CalcConfig {",
			"\tscale: number;",
			"}",
			"",
			"export const double = (n: number): number => {",
			"\treturn n * 2;",
			"};",
			"",
			"export class Calc {",
			"\tadd(a: number, b: number): number {",
			"\t\treturn a + b;",
			"\t}",
			"}",
			"",
			"export function label(p: string): string {",
			"\treturn basename(p);",
			"}",
			"",
		].join("\n"),
	);
	return dir;
}

describe("code_* engine + TypeScript/Node adapter", () => {
	let dir;
	beforeEach(() => {
		engine.resetCoderFailureTracking();
		dir = makeTsFixture();
	});

	it("lists and reads TS symbols via TypeScript Compiler API", async () => {
		try {
			const { outline } = await engine.listSymbols(dir, "math.ts");
			assert.match(outline.header, /import \{ basename \}/);
			assert.deepEqual(
				outline.symbols.map((s) => s.qualifiedName),
				["CalcConfig", "double", "Calc", "Calc.add", "label"],
			);

			const method = await engine.readSymbol(dir, "math.ts", "Calc.add");
			assert.equal(method.symbol.kind, "method");
			assert.match(method.numbered, /return a \+ b/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("rejects eval() via fast lint and auto-reverts syntax errors", async () => {
		try {
			await assert.rejects(
				() => engine.newFile(dir, "bad.ts", "export function x(s: string) { return eval(s); }\n"),
				/Fast lint failed/,
			);
			assert.equal(existsSync(join(dir, "bad.ts")), false);

			const before = readFileSync(join(dir, "math.ts"), "utf8");
			await assert.rejects(
				() =>
					engine.patchSymbol(dir, {
						file: "math.ts",
						symbol_name: "label",
						source: "export function label(p: string { return p; }",
						stateful: true,
						_coderOnOverride: true,
					}),
				/reverted/,
			);
			assert.equal(readFileSync(join(dir, "math.ts"), "utf8"), before);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("scaffolds node:test and runs sandboxed tests + sec_scan", async () => {
		try {
			const scaffold = await engine.newTest(dir, "math.ts");
			assert.equal(scaffold.file, "tests/math.test.mjs");

			const red = await engine.testProject(dir, { target: scaffold.file });
			assert.equal(red.ok, false);

			writeFileSync(
				join(dir, scaffold.file),
				'import { it } from "node:test";\nimport assert from "node:assert/strict";\nimport { double } from "../math.ts";\nit("doubles", () => assert.equal(double(3), 6));\n',
			);
			const green = await engine.testProject(dir, { target: scaffold.file });
			assert.equal(green.ok, true);
			assert.equal(green.passed, 1);

			const sec = await engine.secScanProject(dir);
			assert.ok(sec.toolsRun.includes("gitleaks"));
			assert.equal(sec.ok, true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
