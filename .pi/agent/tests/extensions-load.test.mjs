import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkAll, checkExtension, discoverExtensions, makeStubPi } from "../scripts/check-extensions.mjs";

const here = import.meta.dirname;
const EXT_DIR = join(here, "..", "extensions");

describe("extension startup contract (real extensions)", () => {
	it("discovers the top-level extension entry files", () => {
		const files = discoverExtensions(EXT_DIR);
		assert.ok(files.length > 0);
		for (const f of files) assert.ok(/\.(ts|js)$/.test(f), f);
		assert.ok(!files.some((f) => f.includes("node_modules")));
	});

	it("every discovered extension imports, exports a default function, and registers without throwing", async () => {
		const { checked, failures } = await checkAll(EXT_DIR);
		assert.ok(checked > 0);
		assert.deepEqual(failures, [], `failing extensions: ${JSON.stringify(failures)}`);
	});

	it("no helper module lives in extensions/ (helpers belong in lib/)", () => {
		assert.deepEqual(
			discoverExtensions(EXT_DIR).filter((f) => f.endsWith("api-secrets.ts")),
			[],
		);
	});
});

describe("extension startup contract (negative cases)", () => {
	const dir = mkdtempSync(join(tmpdir(), "ext-contract-"));
	const write = (name, body) => {
		const p = join(dir, name);
		writeFileSync(p, body);
		return p;
	};

	it("rejects a module with no default export", async () => {
		const file = write("no-default.mjs", "export const x = 1;\n");
		const res = await checkExtension(file);
		assert.equal(res.ok, false);
		assert.match(res.reason, /no default export/);
	});

	it("rejects a module whose default export is not a function", async () => {
		const file = write("object-default.mjs", "export default { register() {} };\n");
		const res = await checkExtension(file);
		assert.equal(res.ok, false);
		assert.match(res.reason, /default export is object, not a function/);
	});

	it("rejects a factory that throws on registration", async () => {
		const file = write("throws.mjs", 'export default function () { throw new Error("boom on register"); }\n');
		const res = await checkExtension(file);
		assert.equal(res.ok, false);
		assert.match(res.reason, /factory threw on registration: boom on register/);
	});

	it("rejects a module that fails to import (syntax error or broken relative import)", async () => {
		const file = write("broken-import.mjs", 'import "./does-not-exist.mjs";\nexport default function () {}\n');
		const res = await checkExtension(file);
		assert.equal(res.ok, false);
		assert.match(res.reason, /import failed/);
	});

	it("accepts a well-formed extension that records its registrations on the stub API", async () => {
		const file = write("good.mjs", 'export default function (pi) { pi.registerTool({ name: "t" }); }\n');
		const res = await checkExtension(file);
		assert.deepEqual(res, { ok: true });
	});

	it("stub API exposes the ExtensionAPI surface and records calls", () => {
		const pi = makeStubPi();
		for (const m of ["registerTool", "registerCommand", "registerShortcut", "registerFlag", "on", "appendEntry", "sendMessage", "exec"]) {
			assert.equal(typeof pi[m], "function", m);
		}
		pi.registerFlag("x");
		assert.deepEqual(pi.calls, [["registerFlag", ["x"]]]);
	});

	it("discovers index.ts in a subdirectory and skips node_modules", () => {
		const root = mkdtempSync(join(tmpdir(), "ext-discover-"));
		mkdirSync(join(root, "pkg"));
		mkdirSync(join(root, "node_modules"));
		writeFileSync(join(root, "pkg", "index.ts"), "export default function () {}\n");
		writeFileSync(join(root, "node_modules", "index.ts"), "export default 1;\n");
		writeFileSync(join(root, "top.js"), "export default function () {}\n");
		writeFileSync(join(root, "readme.md"), "x");
		const found = discoverExtensions(root).map((f) => f.slice(root.length + 1));
		assert.deepEqual(found, ["pkg/index.ts", "top.js"]);
	});

	it("checkAll reports each failing file with its reason", async () => {
		const root = mkdtempSync(join(tmpdir(), "ext-all-"));
		writeFileSync(join(root, "ok.js"), "export default function () {}\n");
		writeFileSync(join(root, "bad.js"), "export const x = 1;\n");
		const { checked, failures } = await checkAll(root);
		assert.equal(checked, 2);
		assert.equal(failures.length, 1);
		assert.match(failures[0].file, /bad\.js$/);
		assert.match(failures[0].reason, /no default export/);
	});
});
