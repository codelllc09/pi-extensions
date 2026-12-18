/** Check Pi's credential type without resolving secrets when opening /asr. */
import type { ModelRegistry } from "@earendil-works/pi-coding-agent";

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
