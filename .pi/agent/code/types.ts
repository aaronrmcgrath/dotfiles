export interface SymbolInfo {
	name: string;
	qualifiedName?: string;
	kind: "func" | "method" | "type" | "class" | "var" | "const";
	signature: string;
	startLine: number; // 1-based inclusive (includes doc comment if attached)
	endLine: number; // 1-based inclusive
}

export interface FileOutline {
	header: string;
	symbols: SymbolInfo[];
}

export interface CheckResult {
	ok: boolean;
	errors: string[];
	warnings: string[];
}

export interface TestResult {
	ok: boolean;
	passed: number;
	failed: number;
	skipped: number;
	output: string;
	ms: number;
	timedOut: boolean;
}

export interface SecFinding {
	tool: string;
	severity: "high" | "medium" | "low" | "info";
	file?: string;
	line?: number;
	message: string;
}

export interface SecScanResult {
	ok: boolean;
	findings: SecFinding[];
	toolsRun: string[];
	skippedTools: string[];
	ms: number;
}

export interface LanguageAdapter {
	id: string;
	extensions: string[];
	templateExtensions?: string[];
	projectMarkers: string[];
	coderRules: string;
	listSymbols(filePath: string, source: string): Promise<FileOutline>;
	fastLint(filePath: string, source: string): { errors: string[]; warnings: string[] };
	check(projectRoot: string, files?: string[]): Promise<CheckResult>;
	test(projectRoot: string, opts?: { filter?: string; target?: string; timeoutMs?: number }): Promise<TestResult>;
	scaffoldTest(projectRoot: string, target: string, opts?: { httpHandler?: boolean }): { path: string; content: string };
	secScan(projectRoot: string, opts?: { timeoutMs?: number }): Promise<SecScanResult>;
	/** Optional capability: run the project (e.g. headless main scene). Absent means not supported. */
	run?(projectRoot: string, opts?: RunOptions): Promise<RunResult>;
	/** Optional: declarations from sibling files the local coder must see to reference the package correctly. */
	siblingContext?(projectRoot: string, file: string): Promise<string>;
	/** Optional capability: rewrite a function's signature and its call sites. Absent means not supported. */
	changeSignature?(projectRoot: string, file: string, funcName: string, newParams: string, opts?: { callEdits?: CallEdit[] }): Promise<SignatureChangeResult>;
}

export interface RunOptions {
	frames?: number;
	script?: string;
	timeoutMs?: number;
}

export interface RunResult {
	ok: boolean;
	output: string;
	errors: string[];
	ms: number;
}

export interface CallEdit {
	file: string;
	line: number;
	args: string;
}

export interface SignatureChangeResult {
	file: string;
	funcName: string;
	callsUpdated: number;
	check: CheckResult;
}
