// Run: ~/.pi/agent/tests/run.sh (pure function test, no Godot needed)
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
const { summariseGodotRun } = await import(join(import.meta.dirname, "..", "code", "gdscript-adapter.ts"));

describe("summariseGodotRun", () => {
	it("reports OK with a tail when nothing went wrong", () => {
		const out = "Godot Engine v4.3\nhello\nworld";
		const r = summariseGodotRun(out, false);
		assert.equal(r.failed, false);
		assert.match(r.text, /^OK\n\(no error lines\)/);
		assert.match(r.text, /--- last 3 lines ---/);
	});

	it("lists a script error attributed to its file", () => {
		const out = [
			"Godot Engine v4.3",
			"SCRIPT ERROR: Parse Error: Unexpected indent.",
			"   at: GDScript::reload (res://scripts/player.gd:12)",
		].join("\n");
		const r = summariseGodotRun(out, false);
		assert.equal(r.failed, true);
		assert.match(r.text, /^FAILED/);
		assert.match(r.text, /\[scripts\/player\.gd\] Parse Error: Unexpected indent\./);
	});

	it("lists GDTEST_FAIL lines", () => {
		const r = summariseGodotRun("GDTEST_OK one\nGDTEST_FAIL two expected 3 got 4", false);
		assert.equal(r.failed, true);
		assert.match(r.text, /GDTEST_FAIL two expected 3 got 4/);
		assert.doesNotMatch(r.text, /GDTEST_OK one\n.*GDTEST_OK one/);
	});

	it("reports a timeout as failed even with no error lines", () => {
		const r = summariseGodotRun("loading", true);
		assert.equal(r.failed, true);
		assert.match(r.text, /^TIMED OUT/);
	});

	it("dedupes repeated error lines", () => {
		const out = "ERROR: boom\nERROR: boom\nERROR: boom";
		const r = summariseGodotRun(out, false);
		assert.equal(r.text.split("ERROR: boom").length - 1, 1 + 3, "one problem line plus three tail lines");
	});

	it("caps the raw tail at 20 lines", () => {
		const out = Array.from({ length: 50 }, (_, i) => `line ${i}`).join("\n");
		const r = summariseGodotRun(out, false);
		assert.match(r.text, /--- last 20 lines ---/);
		assert.match(r.text, /line 49/);
		assert.doesNotMatch(r.text, /line 29\n/);
	});
});
