// Exercise Pi's real extension loader, message components and in-memory branch selection.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	AssistantMessageComponent, DefaultResourceLoader, ExtensionRunner, initTheme,
	ModelRegistry, ModelRuntime, SessionManager, SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { expect, it, vi } from "vitest";
import artifacts from "../artifacts.ts";

it("binds retries to separate Pi components and recovers links when branching before a card", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-artifacts-host-"));
	vi.stubEnv("PI_CODING_AGENT_DIR", dir);
	try {
		const loader = new DefaultResourceLoader({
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
		runner.setUIContext(undefined, "tui");
		await runner.emit({ type: "session_start", reason: "startup" });
		initTheme("dark", false);

		const path = join(dir, "手冊 [1]#%.md");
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
		expect(recovered).toContain("手冊 [1]#%.md");
		expect(recovered).toMatch(/Ready[\s\S]+手冊[\s\S]+Closing note\./);
		expect(recovered).not.toContain(":artifact");
	} finally {
		vi.unstubAllEnvs();
		rmSync(dir, { recursive: true, force: true });
	}
});
