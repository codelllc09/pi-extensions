// An older pi-changes installed from another checkout can win Pi's first-renderer lookup.
// Answer only that renderer's requests. Neither built-in card emits or relies on these events.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Clicks } from "./card.ts";
import { entryType, type Transcript } from "./history.ts";

export function supportLegacyRenderer(
	events: ExtensionAPI["events"], session: ExtensionContext["sessionManager"], transcript: Transcript, clicks: Clicks,
) {
	const offPaths = events.on("pi-artifacts:card-paths", request => {
		if (!request || typeof request !== "object" || !("sessionId" in request) ||
			request.sessionId !== session.getSessionId() || !("cardId" in request) ||
			typeof request.cardId !== "string" || !("paths" in request) || !(request.paths instanceof Set)) return;
		const entry = session.getEntry(request.cardId);
		if (entry?.type !== "custom" || entry.customType !== entryType) return;
		for (const file of transcript.savedCard(entry.id) ?? []) request.paths.add(file.path);
	});
	const offToggle = events.on("pi-changes:toggle", event => {
		if (!event || typeof event !== "object" || !("sessionId" in event) ||
			event.sessionId !== session.getSessionId() || !("x" in event) || !("y" in event) ||
			typeof event.x !== "number" || typeof event.y !== "number") return;
		clicks.last = { x: event.x, y: event.y, time: Date.now() };
	});
	return () => { offPaths(); offToggle(); };
}
