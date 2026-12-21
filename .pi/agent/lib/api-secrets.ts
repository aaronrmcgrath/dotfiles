import { execFile } from "node:child_process";

// Secret sources for api_call. A keychain lookup lives in the OS keyring (secret-tool, libsecret).
// Config only holds the lookup pointer. The value is returned to the caller that builds the header and nowhere else.

export const KEYCHAIN_TIMEOUT_MS = 3000;

export type AuthConfig = {
	keychain?: { service: string; account?: string };
	envVar?: string;
	none?: boolean;
	header?: string;
	prefix?: string;
};

export type LookupFn = (args: string[]) => Promise<string>;

export const defaultLookup: LookupFn = (args) =>
	new Promise((resolve, reject) => {
		execFile("secret-tool", ["lookup", ...args], { timeout: KEYCHAIN_TIMEOUT_MS }, (err, stdout) => {
			if (err) return reject(err);
			resolve(stdout.replace(/\r?\n$/, ""));
		});
	});

/** Returns the secret for a service's auth config, or undefined when the service needs no auth. Throws without ever including the value. */
export async function resolveSecret(
	label: string,
	auth: AuthConfig | undefined,
	env: NodeJS.ProcessEnv = process.env,
	runLookup: LookupFn = defaultLookup,
): Promise<string | undefined> {
	const sources = [auth?.keychain, auth?.envVar, auth?.none].filter((s) => s !== undefined && s !== false);
	if (sources.length > 1) throw new Error(`api_call: service "${label}" must use exactly one auth source.`);
	if (auth?.keychain) {
		const { service, account } = auth.keychain;
		const args = ["service", service];
		if (account) args.push("account", account);
		try {
			const secret = await runLookup(args);
			if (!secret) throw new Error("empty");
			return secret;
		} catch {
			throw new Error(`api_call: keychain lookup for service "${label}" failed (secret-tool service=${service}).`);
		}
	}
	if (auth?.envVar) {
		const secret = env[auth.envVar];
		if (!secret) throw new Error(`api_call: env var ${auth.envVar} is not set for service "${label}".`);
		return secret;
	}
	return undefined;
}

/** Builds the auth header for a service, or an empty object when no auth is configured. */
export async function authHeaders(
	label: string,
	auth: AuthConfig | undefined,
	env: NodeJS.ProcessEnv = process.env,
	runLookup: LookupFn = defaultLookup,
): Promise<Record<string, string>> {
	const secret = await resolveSecret(label, auth, env, runLookup);
	if (secret === undefined) return {};
	return { [auth?.header ?? "Authorization"]: `${auth?.prefix ?? "Bearer "}${secret}` };
}
