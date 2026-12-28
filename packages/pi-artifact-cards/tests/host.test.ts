// Exercise Pi's real extension loader, message components and in-memory branch selection.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	AssistantMessageComponent, createEventBus, DefaultResourceLoader, ExtensionRunner, initTheme,
	ModelRegistry, ModelRuntime, SessionManager, SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { expect, it, vi } from "vitest";
import artifacts from "../artifacts.ts";

it("binds retries to separate Pi components and recovers links when branching before a card", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-artifacts-host-"));
	vi.stubEnv("PI_CODING_AGENT_DIR", dir);
	try {
		const eventBus = createEventBus();
		const loader = new DefaultResourceLoader({
			eventBus,
			cwd: dir, agentDir: dir, settingsManager: SettingsManager.inMemory(),
			extensionFactories: [artifacts], noExtensions: true, noContextFiles: true,
			noPromptTemplates: true, noSkills: true, noThemes: true,
		});
		await loader.reload();
		const { extensions, runtime, errors } = loader.getExtensions();
		expect(errors).toEqual([]);
		const models = await ModelRuntime.create({
			authPath: join(dir, "auth.json"), modelsStorePath: join(dir, "models"),
			modelsPath: null, allowModelNetwork: false, refreshOnCreate: false,
		});
		const session = SessionManager.inMemory(dir);
		const runner = new ExtensionRunner(extensions, runtime, dir, session, new ModelRegistry(models));
		const onError = vi.fn();
		runner.onError(onError);
		runner.setUIContext(undefined, "tui");
		await runner.emit({ type: "session_start", reason: "startup" });
		initTheme("dark", false);

		const path = join(dir, "手冊 [1]#%$x^2$.md");
		const text = 'Ready\n\n:artifact{path="' + path + '"}\n\nClosing note.';
		const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
		const message = {
			role: "assistant", provider: "test", api: "test", model: "fixture", timestamp: 1,
			stopReason: "stop", usage: { ...zero, totalTokens: 0, cost: { ...zero, total: 0 } },
			content: [{ type: "text" as const, text }],
		} as const;
		const component = (id?: string) => new AssistantMessageComponent(
			undefined, false, undefined, undefined, 0, runner.getMarkdownTransformers(), id,
		);
		const render = (view: AssistantMessageComponent) => view.render(92).map(stripTerminalSequences).join("\n");
		async function deliver(stopReason: "aborted" | "stop") {
			const reply = { ...message, content: [...message.content], stopReason };
			await runner.emit({ type: "message_start", message: reply });
			const view = component();
			view.updateContent(reply, true);
			expect(render(view)).not.toContain(":artifact");
			await runner.emitMessageEnd({ type: "message_end", message: reply });
			view.updateContent(reply, false);
			return view;
		}

		const interrupted = await deliver("aborted");
		const completed = await deliver("stop");
		expect(render(interrupted)).toContain(":artifact");
		expect(render(completed)).toContain("Closing note.");
		expect(render(completed)).not.toContain(":artifact");

		const reply = { ...message, content: [...message.content] };
		const id = session.appendMessage(reply);
		session.appendCustomEntry("pi-artifacts", [{ path, label: "" }]);
		const replay = () => {
			const view = component(id);
			view.updateContent(reply);
			return render(view);
		};
		expect(replay()).not.toContain("手冊");
		session.branch(id);
		const recovered = replay();
		expect(recovered).toContain("手冊 [1]#%$x^2$.md");
		expect(recovered).toMatch(/Ready[\s\S]+手冊[\s\S]+Closing note\./);
		expect(recovered).not.toContain(":artifact");

		const second = join(dir, "second.jpg");
		const interleaved = text + '\n:artifact{path="' + second + '"}';
		const earlier = session.appendMessage({ ...message, content: [{ type: "text", text: interleaved }] });
		const cardId = session.appendCustomEntry("pi-artifacts", [{ path: second, label: "" }]);
		expect(runner.getEntryRenderer("pi-changes")).toBeUndefined();
		const renderFiles = runner.getEntryRenderer("pi-artifacts")!;
		const entry = session.getEntry(cardId)!;
		if (entry.type !== "custom") throw Error("Missing Files entry");
		const saved = structuredClone(entry);
		session.appendCustomEntry("pi-changes", [{ path: "source.ts", counts: { added: 4, removed: 1 } }]);
		const rows = () => renderFiles(entry, { expanded: false, keyText: () => "", keyHint: () => "" },
			runner.getUIContext().theme)?.render(92).map(stripTerminalSequences).join("\n");
		expect(rows()).toContain("手冊");
		expect(rows()).toContain("second.jpg");
		expect(rows()).not.toContain("source.ts");
		expect(entry).toEqual(saved);
		session.branch(earlier);
		const partial = component(earlier);
		partial.updateContent({ ...message, content: [{ type: "text", text: interleaved }] });
		expect(render(partial)).toContain("手冊");
		expect(render(partial)).toContain("second.jpg");
		await runner.emit({ type: "session_shutdown", reason: "quit" });
		expect(onError).not.toHaveBeenCalled();
	} finally {
		vi.unstubAllEnvs();
		rmSync(dir, { recursive: true, force: true });
	}
});
