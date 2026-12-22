import { basename } from "node:path";

export interface LintResult {
	errors: string[];
	warnings: string[];
}

const PRIVATE_KEY_RE = /-----BEGIN\s+(?:RSA|EC|OPENSSH|DSA|PGP)?\s*PRIVATE KEY-----/;
const HIGH_CONFIDENCE_SECRET_PATTERNS: Array<{ name: string; re: RegExp }> = [
	{ name: "AWS access key", re: /\bAKIA[0-9A-Z]{16}\b/ },
	{ name: "GitHub token", re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
	{ name: "OpenAI/OpenRouter key", re: /\bsk-(?:or-v1-|proj-|live-)?[A-Za-z0-9_-]{20,}\b/ },
	{ name: "Slack token", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
];
const HARDCODED_ASSIGN_RE = /\b(?:api_?key|secret_?key|client_?secret|session_?secret|private_?key|db_?password|password)\s*(?::=|=|:)\s*["']([^"'\n]{8,})["']/i;
const PLACEHOLDER_RE = /^(?:changeme|replace[-_]?me|example|dummy|test|fake|placeholder|your[-_]|xxx+|\*+|\$\{.+|\{\{.+)$/i;
const SANCTIONED_TEMPLATE_CONVERSIONS = ["internal/module/rss/summary.go"];

function isTestFile(filePath: string): boolean {
	const name = basename(filePath).toLowerCase();
	return name.endsWith("_test.go") || name.startsWith("test_") || name.endsWith("_test.py") || name.includes(".test.");
}

/** Fast (<50ms) deterministic security & hygiene lint shared across languages and HTML templates. */
export function runFastLint(filePath: string, source: string): LintResult {
	const errors: string[] = [];
	const warnings: string[] = [];
	const lines = source.split(/\r?\n/);
	const inTest = isTestFile(filePath);
	const lower = filePath.toLowerCase();
	const isGo = lower.endsWith(".go");
	const isPy = lower.endsWith(".py");
	const isTsJs = /\.(?:ts|mts|js|mjs)$/.test(lower);
	const isTemplate = lower.endsWith(".html") || lower.endsWith(".tmpl") || lower.endsWith(".gohtml");
	const isC = /\.(?:c|h|cpp|hpp|cc|cxx|hh)$/.test(lower);

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const ln = i + 1;

		if (PRIVATE_KEY_RE.test(line)) {
			errors.push(`${filePath}:${ln}: hardcoded private key material detected`);
		}
		for (const pat of HIGH_CONFIDENCE_SECRET_PATTERNS) {
			if (pat.re.test(line)) {
				errors.push(`${filePath}:${ln}: hardcoded ${pat.name} detected`);
			}
		}
		if (!inTest) {
			const m = HARDCODED_ASSIGN_RE.exec(line);
			if (m && !PLACEHOLDER_RE.test(m[1].trim())) {
				errors.push(`${filePath}:${ln}: possible hardcoded secret literal (use environment variables instead)`);
			}
		}

		if (isGo && !inTest) {
			if (/\btemplate\.(HTML|JS|CSS|URL|HTMLAttr)\s*\(/.test(line) && !SANCTIONED_TEMPLATE_CONVERSIONS.some((p) => filePath === p || filePath.endsWith(`/${p}`))) {
				errors.push(`${filePath}:${ln}: unescaped template conversion (${line.trim()}) risks XSS; rely on html/template auto-escaping`);
			}
			if (/\bhttp\.ListenAndServe\s*\(/.test(line)) {
				warnings.push(`${filePath}:${ln}: http.ListenAndServe has no timeouts; prefer &http.Server{ReadHeaderTimeout: ...}`);
			}
		}

		if (isPy && !inTest) {
			if (/\bMarkup\s*\(/.test(line)) {
				errors.push(`${filePath}:${ln}: Markup() bypasses Jinja2 auto-escaping and risks XSS`);
			}
			if (/\bshell\s*=\s*True\b/.test(line)) {
				errors.push(`${filePath}:${ln}: subprocess shell=True risks command injection; pass an argument list instead`);
			}
		}

		if (isTsJs && !inTest) {
			if (/\beval\s*\(/.test(line) || /\bnew\s+Function\s*\(/.test(line)) {
				errors.push(`${filePath}:${ln}: eval()/new Function() risks arbitrary code execution`);
			}
			if (/\.innerHTML\s*=/.test(line)) {
				errors.push(`${filePath}:${ln}: direct innerHTML assignment risks XSS`);
			}
		}

		if (isC && !inTest) {
			if (/\b(?:gets|strcpy|strcat|sprintf)\s*\(/.test(line)) {
				errors.push(`${filePath}:${ln}: unsafe C call (${line.trim()}) risks buffer overflow; use fgets/snprintf/std::string`);
			}
			if (/\bsystem\s*\(/.test(line)) {
				warnings.push(`${filePath}:${ln}: system() risks command injection; prefer execv-family with an argument array`);
			}
		}

		if (isTemplate) {
			if (/\|\s*safe\b/.test(line)) {
				errors.push(`${filePath}:${ln}: Jinja '| safe' filter bypasses auto-escaping and risks XSS`);
			}
			if (/\bhx-on[:\-][a-z]+\s*=\s*["'][^"']*\{\{/.test(line)) {
				errors.push(`${filePath}:${ln}: template interpolation inside hx-on* attribute risks XSS`);
			}
			if (/\.innerHTML\s*=/.test(line)) {
				errors.push(`${filePath}:${ln}: direct innerHTML assignment risks XSS`);
			}
		}
	}

	return { errors, warnings };
}

/** Strip markdown code fences if a local coder wrapped its response. */
export function stripCodeFences(raw: string): string {
	const trimmed = raw.trim();
	const m = /^```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n```\s*$/.exec(trimmed);
	return m ? m[1] : trimmed;
}
