/** Check local configuration without requesting Pi tokens or contacting providers. */
import type { ModelRegistry } from "@earendil-works/pi-coding-agent";
import { profile } from "./catalog.ts";
import { credentials, keyVariable, type Service } from "./providers.ts";
import { CloudError, required } from "../cloud/cloud-http.ts";

export function credentialStatus(service: Service, auth: (id: string, baseUrl?: string) => ReturnType<typeof piKeyStatus>) {
	const { provider, id, apiKey, baseUrl } = service;
	const share = !apiKey && provider !== "stepfun" && profile(provider).api;
	const pi = share && auth(id ?? provider, baseUrl) === "key";
	// Custom origins never inherit the public OpenAI environment key.
	if (!pi && ((!apiKey && baseUrl) || !present(keyVariable(provider), apiKey))) {
		return { configured: false, hint: "API key required" };
	}
	const fields = credentials[provider];
	if (fields) {
		for (const field of Object.keys(fields) as (keyof typeof fields)[]) {
			if (field !== "apiKey" && !present(fields[field]!, service[field])) {
				return { configured: false, hint: "Missing " + field };
			}
		}
	}
	return { configured: true, hint: pi ? "Pi API key" : apiKey ? "Configured key" : "Env API key" };
}

function present(name: string, template?: string) {
	if (template === undefined) return !!process.env[name]?.trim();
	try {
		return !!required(name, template);
	} catch (error) {
		if (error instanceof CloudError) return false;
		throw error;
	}
}

export function piKeyStatus(registry: ModelRegistry | undefined, id: string, baseUrl?: string) {
	if (!registry?.getProviderAuthStatus(id).configured) return;
	// Only share with a custom endpoint when Pi also uses that origin for this ID.
	const origin = baseUrl && new URL(baseUrl).origin;
	const model = registry.getAll().find(m => m.provider === id &&
		(!origin || (URL.canParse(m.baseUrl) && new URL(m.baseUrl).origin === origin)));
	if (!model) return;
	return registry.isUsingOAuth(model) ? "oauth" : "key";
}

export async function lookupPiKey(registry: ModelRegistry, id: string, baseUrl?: string) {
	if (piKeyStatus(registry, id, baseUrl) !== "key") return;
	// Login can change after the snapshot. Pi also puts OAuth tokens in auth.apiKey.
	const result = await registry.getProviderAuth(id);
	if (result?.source !== "OAuth") return result?.auth.apiKey;
}
