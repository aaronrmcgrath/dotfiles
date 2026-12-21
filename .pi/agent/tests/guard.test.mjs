import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { makeProject } from "./harness.mjs";

const guard = await import(join(import.meta.dirname, "..", "extensions", "guard.ts"));
const root = makeProject();
const blocked = (cmd) => guard.decideBash(root, cmd)?.block === true;

describe("bash guard (rule 4)", () => {
	it("blocks redirects into a Godot script", () => {
		assert.ok(blocked("echo x > scripts/stats.gd"));
		assert.ok(blocked("cat /tmp/a >> scripts/stats.gd"));
		assert.ok(blocked("printf x 2> scripts/stats.gd"));
	});
	it("blocks rm, mv, tee, truncate, sed -i and cp destinations on .gd files", () => {
		assert.ok(blocked("rm scripts/stats.gd"));
		assert.ok(blocked("rm -f tests/../scripts/stats.gd"));
		assert.ok(blocked("mv scripts/stats.gd /tmp/x.gd"));
		assert.ok(blocked("echo x | tee scripts/stats.gd"));
		assert.ok(blocked("truncate -s 0 scripts/stats.gd"));
		assert.ok(blocked("sed -i 's/a/b/' scripts/stats.gd"));
		assert.ok(blocked("cp /tmp/new.gd scripts/stats.gd"));
		assert.ok(blocked("python3 -c \"open('scripts/stats.gd','w').write('pass')\""));
		assert.ok(blocked("node -e \"require('fs').writeFileSync('scripts/stats.gd', 'pass')\""));
	});
	it("allows reads and writes to non-script files", () => {
		assert.equal(blocked("cat scripts/stats.gd"), false);
		assert.equal(blocked("grep -n func scripts/stats.gd"), false);
		assert.equal(blocked("echo x > notes.md"), false);
		assert.equal(blocked("rm /tmp/scratch.txt"), false);
		assert.equal(blocked("cp scripts/stats.gd /tmp/copy.gd"), false);
		assert.equal(blocked("echo 'a -> b'"), false);
	});
	it("does not apply outside a Godot project", () => {
		assert.equal(guard.decideBash("/tmp", "rm scripts/stats.gd")?.block, undefined);
	});
});

describe("bash git guard (rule 4b)", () => {
	it("blocks git commands that discard working-tree changes", () => {
		assert.ok(blocked("git checkout HEAD -- scripts/planet.gd"));
		assert.ok(blocked("git -C . checkout HEAD -- scripts/game.gd"));
		assert.ok(blocked("git restore scripts/game.gd"));
		assert.ok(blocked("git reset --hard"));
		assert.ok(blocked("git clean -fd"));
		assert.ok(blocked("git stash"));
		assert.ok(blocked("git status && git checkout ."));
	});
	it("allows read-only git and stash list/show", () => {
		assert.equal(blocked("git status"), false);
		assert.equal(blocked("git diff HEAD -- scripts/game.gd"), false);
		assert.equal(blocked("git log --oneline -5"), false);
		assert.equal(blocked("git stash list"), false);
		assert.equal(blocked("git show HEAD:scripts/game.gd"), false);
	});
	it("does not apply outside a Godot project", () => {
		assert.equal(guard.decideBash("/tmp", "git checkout HEAD -- x.gd")?.block, undefined);
	});
});

describe("write/edit guard (rule 1b, scratch)", () => {
	it("allows non-.gd scratch files in the OS temp dir from a project", () => {
		assert.equal(guard.decide("write", "/tmp/orbit_check/notes.txt", root, new Set())?.block, undefined);
		assert.equal(guard.decide("edit", "/tmp/orbit_check/notes.txt", root, new Set())?.block, undefined);
	});
	it("still blocks .gd files in the OS temp dir", () => {
		assert.equal(guard.decide("write", "/tmp/orbit_check/check.gd", root, new Set())?.block, true);
	});
	it("still blocks other directories outside the project", () => {
		assert.equal(guard.decide("write", "/home/armcgrath/other.txt", root, new Set())?.block, true);
	});
});

describe("bash godot CLI guard", () => {
	it("blocks raw godot invocations inside a Godot project", () => {
		assert.equal(guard.decideBash(root, "godot --headless --path . -s res://tests/test_a.gd")?.block, true);
		assert.equal(guard.decideBash(root, "cd /tmp && godot --headless --quit")?.block, true);
		assert.equal(guard.decideBash(root, "timeout 10 godot4 --headless")?.block, true);
	});
	it("allows godot --version and non-godot commands mentioning godot", () => {
		assert.equal(guard.decideBash(root, "godot --version")?.block, undefined);
		assert.equal(guard.decideBash(root, "rg godot README.md")?.block, undefined);
	});
});

describe("privacy / secret-file guard (rule 5)", () => {
	it("blocks read on secret files", () => {
		for (const p of [".env", ".env.local", ".env.production", "certs/server.key", "ca.pem", "id_rsa", "id_ed25519", "credentials.json", ".npmrc", ".netrc"]) {
			assert.equal(guard.decideRead(p, root)?.block, true, `expected read blocked: ${p}`);
		}
		assert.match(guard.decideRead(".env", root).reason, /code_env_keys/);
	});
	it("allows read on example env files and public keys", () => {
		for (const p of [".env.example", ".env.sample", ".env.template", ".env.dist", "id_ed25519.pub", "README.md"]) {
			assert.equal(guard.decideRead(p, root)?.block, undefined, `expected read allowed: ${p}`);
		}
	});
	it("blocks write/edit on secret files", () => {
		assert.equal(guard.decide("edit", ".env.local", root, new Set())?.block, true);
		assert.equal(guard.decide("write", "server.key", root, new Set())?.block, true);
		assert.equal(guard.decide("write", ".env.example", root, new Set())?.block, undefined);
	});
	it("blocks bash commands referencing secret files", () => {
		assert.ok(blocked("cat .env"));
		assert.ok(blocked("grep API_KEY .env.local"));
		assert.ok(blocked("source .env"));
		assert.ok(blocked("cat ~/.ssh/id_ed25519"));
		assert.ok(blocked("base64 certs/tls.pem"));
		assert.equal(blocked("cat .env.example"), false);
		assert.equal(blocked("cat ~/.ssh/id_ed25519.pub"), false);
		assert.equal(blocked("git status"), false);
	});
});

describe("project-kind detection (godot, go, python)", () => {
	it("detects go and python projects and blocks destructive git inside them", () => {
		const goDir = mkdtempSync(join(tmpdir(), "guard-go-"));
		writeFileSync(join(goDir, "go.mod"), "module example.com/app\n");
		assert.deepEqual(guard.detectProjectKinds(goDir), ["go"]);
		assert.equal(guard.decideBash(goDir, "git reset --hard")?.block, true);
		assert.equal(guard.decideBash(goDir, "git status")?.block, undefined);

		const pyDir = mkdtempSync(join(tmpdir(), "guard-py-"));
		writeFileSync(join(pyDir, "pyproject.toml"), "[project]\nname = 'app'\n");
		assert.deepEqual(guard.detectProjectKinds(pyDir), ["python"]);
		assert.equal(guard.decideBash(pyDir, "git checkout -- app.py")?.block, true);

		const nodeDir = mkdtempSync(join(tmpdir(), "guard-node-"));
		writeFileSync(join(nodeDir, "package.json"), '{"name":"app"}\n');
		assert.deepEqual(guard.detectProjectKinds(nodeDir), ["node"]);
		assert.equal(guard.decideBash(nodeDir, "git reset --hard")?.block, true);
		assert.equal(guard.decideBash(nodeDir, "git status")?.block, undefined);
	});

	it("enforces code_* on .go files and blocks raw go test inside a go.mod project", () => {
		const goDir = mkdtempSync(join(tmpdir(), "guard-go-enforce-"));
		writeFileSync(join(goDir, "go.mod"), "module example.com/app\n");
		assert.equal(guard.decide("write", "main.go", goDir, new Set())?.block, true);
		assert.equal(guard.decide("edit", "main.go", goDir, new Set())?.block, true);
		// HTML templates stay editable via normal write/edit
		assert.equal(guard.decide("write", "templates/index.html", goDir, new Set())?.block, undefined);
		assert.equal(guard.decideBash(goDir, "echo x > main.go")?.block, true);
		assert.equal(guard.decideBash(goDir, "go test ./...")?.block, true);
		assert.equal(guard.decideBash(goDir, "go version")?.block, undefined);
	});

	it("enforces code_* on .py files and blocks raw pytest inside a pyproject.toml project", () => {
		const pyDir = mkdtempSync(join(tmpdir(), "guard-py-enforce-"));
		writeFileSync(join(pyDir, "pyproject.toml"), "[project]\nname = 'app'\n");
		assert.equal(guard.decide("write", "app.py", pyDir, new Set())?.block, true);
		assert.equal(guard.decide("edit", "app.py", pyDir, new Set())?.block, true);
		// HTML/Jinja templates stay editable via normal write/edit
		assert.equal(guard.decide("write", "templates/index.html", pyDir, new Set())?.block, undefined);
		assert.equal(guard.decideBash(pyDir, "echo x > app.py")?.block, true);
		assert.equal(guard.decideBash(pyDir, "pytest -q")?.block, true);
		assert.equal(guard.decideBash(pyDir, "uv run pytest")?.block, true);
		assert.equal(guard.decideBash(pyDir, "python3 -m pytest")?.block, true);
		assert.equal(guard.decideBash(pyDir, "uv --version")?.block, undefined);
	});

	describe("bash keychain access", () => {
		it("blocks secret-tool reads and password-store dumps", () => {
			assert.equal(guard.bashKeychainAccess("secret-tool lookup service openrouter"), true);
			assert.equal(guard.bashKeychainAccess("secret-tool search --all service openrouter"), true);
			assert.equal(guard.bashKeychainAccess("pass show work/api"), true);
			assert.equal(guard.bashKeychainAccess("cat ~/.local/share/keyrings/login.keyring"), true);
			assert.equal(guard.bashKeychainAccess("ls ~/.gnupg"), true);
			assert.equal(blocked("secret-tool lookup service openrouter"), true);
		});

		it("does not block unrelated commands that mention similar words", () => {
			assert.equal(guard.bashKeychainAccess("echo passport"), false);
			assert.equal(guard.bashKeychainAccess("npm run secrets-scan"), false);
			assert.equal(guard.bashKeychainAccess("git status"), false);
		});

		it("blocks any secret-tool invocation, even --version (simple and strict)", () => {
			assert.equal(guard.bashKeychainAccess("secret-tool --version"), true);
		});
	});
});

describe("extension edit guard (auto-revert)", () => {
	const { isPiExtensionEntry, snapshotExtension, revertIfBroken } = guard;
	// Fake agent dir with the real extensions/ layout and a checker that fails when a file has no default export.
	function fakeAgent() {
		const dir = mkdtempSync(join(tmpdir(), "guard-agent-"));
		mkdirSync(join(dir, "extensions", "pkg"), { recursive: true });
		mkdirSync(join(dir, "scripts"), { recursive: true });
		writeFileSync(
			join(dir, "scripts", "check-extensions.mjs"),
			`import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
const dir = join(import.meta.dirname, "..", "extensions");
const files = [];
for (const n of readdirSync(dir)) {
	const p = join(dir, n);
	if (statSync(p).isDirectory()) continue;
	if (/\\.ts$/.test(n)) files.push(p);
}
for (const f of files) {
	if (!/export default/.test(readFileSync(f, "utf8"))) {
		console.error("FAIL " + f + ": no default export");
		process.exit(1);
	}
}
console.log("OK");
`,
		);
		return dir;
	}

	it("isPiExtensionEntry matches top-level and index entries and ignores everything else", () => {
		const agent = "/home/u/.pi/agent";
		const ext = join(agent, "extensions");
		assert.equal(isPiExtensionEntry(join(ext, "foo.ts"), agent), true);
		assert.equal(isPiExtensionEntry(join(ext, "foo.js"), agent), true);
		assert.equal(isPiExtensionEntry(join(ext, "pkg", "index.ts"), agent), true);
		assert.equal(isPiExtensionEntry(join(ext, "pkg", "index.js"), agent), true);
		assert.equal(isPiExtensionEntry(join(agent, "lib", "foo.ts"), agent), false);
		assert.equal(isPiExtensionEntry(join(ext, "node_modules", "x", "index.ts"), agent), false);
		assert.equal(isPiExtensionEntry(join(ext, "readme.md"), agent), false);
		assert.equal(isPiExtensionEntry(join(ext, "pkg", "deep", "index.ts"), agent), false);
		assert.equal(isPiExtensionEntry(join(ext, "pkg", "helper.ts"), agent), false);
	});

	it("editing an extension to drop its default export reverts to the original and returns the reason", () => {
		const agent = fakeAgent();
		const file = join(agent, "extensions", "good.ts");
		const original = "export default function () {}\n";
		writeFileSync(file, original);
		const snap = snapshotExtension(file);
		writeFileSync(file, "export const x = 1;\n");
		const res = revertIfBroken(snap, agent);
		assert.equal(res.ok, false);
		assert.match(res.reason, /no default export/);
		assert.equal(readFileSync(file, "utf8"), original);
	});

	it("writing a brand-new broken extension deletes the new file on failure", () => {
		const agent = fakeAgent();
		const file = join(agent, "extensions", "new-broken.ts");
		const snap = snapshotExtension(file);
		assert.equal(snap.existed, false);
		writeFileSync(file, "export const x = 1;\n");
		const res = revertIfBroken(snap, agent);
		assert.equal(res.ok, false);
		assert.equal(existsSync(file), false);
	});

	it("writing a valid extension leaves it in place and passes cleanly", () => {
		const agent = fakeAgent();
		const file = join(agent, "extensions", "valid.ts");
		const snap = snapshotExtension(file);
		const body = "export default function () {}\n";
		writeFileSync(file, body);
		const res = revertIfBroken(snap, agent);
		assert.deepEqual(res, { ok: true });
		assert.equal(readFileSync(file, "utf8"), body);
	});

	it("reports a timeout as a failure with the timeout reason", () => {
		const agent = fakeAgent();
		const file = join(agent, "extensions", "slow.ts");
		writeFileSync(file, "export default function () {}\n");
		const snap = snapshotExtension(file);
		const slow = () => {
			const err = Object.assign(new Error("timed out"), { signal: "SIGTERM" });
			throw err;
		};
		const res = revertIfBroken(snap, agent, slow);
		assert.equal(res.ok, false);
		assert.match(res.reason, /timed out after 5000ms/);
	});
});

describe("bash guard on pi extension entries", () => {
	const agent = join(homedir(), ".pi", "agent");
	const blocked = (cwd, cmd) => assert.ok(guard.decideBash(cwd, cmd), `expected block: ${cmd}`);
	const allowed = (cwd, cmd) => assert.equal(guard.decideBash(cwd, cmd), undefined, `expected allow: ${cmd}`);

	it("blocks redirects, rm, mv, tee and inline runners that write extension entries", () => {
		blocked(agent, "echo x > extensions/foo.ts");
		blocked("/tmp", "rm ~/.pi/agent/extensions/foo.ts");
		blocked("/tmp", "mv /tmp/a.ts ~/.pi/agent/extensions/foo.ts");
		blocked("/tmp", "tee ~/.pi/agent/extensions/pkg/index.ts");
		blocked("/tmp", `node -e 'require("fs").writeFileSync("x","")' ~/.pi/agent/extensions/foo.ts`);
	});

	it("allows read-only commands and writes outside extensions/", () => {
		allowed("/tmp", "ls ~/.pi/agent/extensions");
		allowed("/tmp", 'rg "export default" ~/.pi/agent/extensions');
		allowed("/tmp", "node ~/.pi/agent/scripts/check-extensions.mjs");
		allowed("/tmp", "echo x > /tmp/foo.ts");
	});
});

describe("tooling code gate (marker-less pi code/ files)", () => {
	const agentDir = mkdtempSync(join(tmpdir(), "guard-agent-"));
	mkdirSync(join(agentDir, "code"), { recursive: true });
	const inCode = (name) => join(agentDir, "code", name);

	it("treats .go and .py under agentDir/code as gated code without a go.mod", () => {
		assert.equal(guard.isToolingCodeFile(inCode("go-ast.go"), agentDir), true);
		assert.equal(guard.isToolingCodeFile(inCode("py-ast.py"), agentDir), true);
	});

	it("does not gate other extensions or files outside the code directory", () => {
		assert.equal(guard.isToolingCodeFile(inCode("README.md"), agentDir), false);
		assert.equal(guard.isToolingCodeFile(join(agentDir, "extensions", "x.go"), agentDir), false);
		assert.equal(guard.isToolingCodeFile(join(agentDir, "code", "..", "evil.go"), agentDir), false);
	});

	it("isGoSource and isPythonSource report the real tooling files as code", () => {
		const real = join(homedir(), ".pi", "agent", "code");
		assert.equal(guard.isGoSource(root, join(real, "go-ast.go")), true);
		assert.equal(guard.isPythonSource(root, join(real, "py-ast.py")), true);
	});
});
