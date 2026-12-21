import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const engine = await import(join(import.meta.dirname, "..", "code", "engine.ts"));

function makeShFixture() {
	const dir = mkdtempSync(join(tmpdir(), "code-sh-fixture-"));
	mkdirSync(join(dir, ".git"), { recursive: true });
	writeFileSync(
		join(dir, "helper.sh"),
		[
			"#!/usr/bin/env bash",
			"set -euo pipefail",
			"",
			"# Print a greeting",
			"greet() {",
			'  echo "hello $1"',
			"}",
			"",
			"goodbye() {",
			'  echo "bye $1"',
			"}",
			"",
		].join("\n"),
	);
	return dir;
}

describe("code_* engine + Bash adapter", () => {
	let dir;
	beforeEach(() => {
		engine.resetCoderFailureTracking();
		dir = makeShFixture();
	});

	it("lists and reads bash functions with doc comments", async () => {
		try {
			const { outline } = await engine.listSymbols(dir, "helper.sh");
			assert.deepEqual(
				outline.symbols.map((s) => s.name),
				["greet", "goodbye"],
			);
			const read = await engine.readSymbol(dir, "helper.sh", "greet");
			assert.match(read.numbered, /# Print a greeting/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("checks syntax via bash -n and auto-reverts invalid shell", async () => {
		try {
			const ok = await engine.checkProject(dir, ["helper.sh"]);
			assert.equal(ok.ok, true);

			const before = readFileSync(join(dir, "helper.sh"), "utf8");
			await assert.rejects(
				() =>
					engine.patchSymbol(dir, {
						file: "helper.sh",
						symbol_name: "goodbye",
						source: 'goodbye() {\n  if [ "$1" = "x" ]; then\n    echo "unclosed"\n}',
						stateful: true,
						_coderOnOverride: true,
					}),
				/reverted/,
			);
			assert.equal(readFileSync(join(dir, "helper.sh"), "utf8"), before);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("scaffolds and runs bash tests", async () => {
		try {
			const scaffold = await engine.newTest(dir, "helper.sh");
			assert.equal(scaffold.file, "tests/test_helper.sh");

			const red = await engine.testProject(dir, { target: scaffold.file });
			assert.equal(red.ok, false);

			writeFileSync(
				join(dir, scaffold.file),
				'#!/usr/bin/env bash\nset -euo pipefail\nsource ./helper.sh\n[ "$(greet world)" = "hello world" ]\n',
			);
			const green = await engine.testProject(dir, { target: scaffold.file });
			assert.equal(green.ok, true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
