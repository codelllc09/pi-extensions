// Replay a fixed model response through Pi's real loader, terminal, mouse and session history.
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cliPath, sandbox } from "../cards/terminal.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..");
const load = name => readFileSync(join(here, name), "utf8").trim().replaceAll("\r\n", "\n");
const reply = load("reply.md");
const caption = "现有卡片选择器界面参考";
const cli = cliPath(process.argv.slice(2));

for (const prompt of ["prompt.md", "prompt.en.md"]) {
	const t = sandbox(cli);
	try {
		if (prompt === "prompt.md") console.log("Pi " + t.versions().join(" / "));
		await replay(t, load(prompt));
		console.log("ok " + prompt + " — proposal, preview, zoom, resize, draft, resume and history");
	} finally {
		t.dispose();
	}
}

async function replay(t, question) {
	const settings = join(t.home, "agent", "settings.json");
	writeFileSync(settings, JSON.stringify({
		...JSON.parse(readFileSync(settings, "utf8")),
		packages: [join(repo, "packages", "pi-tui-md-renderer")],
	}));
	const image = join("packages", "pi-artifact-cards", "docs", "images", "picker.png");
	mkdirSync(dirname(join(t.cwd, image)), { recursive: true });
	copyFileSync(join(repo, image), join(t.cwd, image));
	writeFileSync(join(t.home, "step.json"), JSON.stringify({ question, reply }));
	t.start({ installed: true });
	t.tui("resize", "112", "164");
	t.tui("write", "\x1b[200~" + question + "\x1b[201~");
	t.key("Enter");
	await t.until(() => t.log("events").some(e => e.settled), "The proposal did not finish");
	t.idle();
	assert.equal(t.log("events")[0].input, question);
	t.expectText(caption);
	const rendered = t.text();
	for (const text of ["设计提案", "焦点状态", "│ Sidebar", "│ Overlay", "│ 独立窗口",
		"[x] 默认折叠工具结果", "每一条用户提问对应一个入口", "collapseOnNarrowScreens", "返回正文"]) {
		assert.ok(rendered.includes(text), "Missing in rendered proposal: " + text);
	}
	assert.equal(rendered.split("⧉ Copy").length - 1, 5);
	assert.doesNotMatch(rendered, /pi-md-|picker\.png|###### 焦点状态/);
	const files = readdirSync(t.logs).filter(name => name.endsWith(".jsonl"));
	assert.equal(files.length, 1);
	const session = join(t.logs, files[0]);
	const before = readFileSync(session, "utf8");
	const messages = before.trim().split("\n").map(JSON.parse).map(e => e.message).filter(Boolean);
	const answer = messages.find(m => m.role === "assistant");
	assert.equal(answer.content.map(c => c.text).join(""), reply);

	// The PTY doesn't paint pixels. Click a blank row occupied by the Kitty image.
	const full = locate(t);
	assert.equal(full.column, 20);
	t.tui("mouse", "click", "90", String(full.row - 2));
	t.idle();
	assert.doesNotMatch(t.text(), /Esc to close/);
	t.tui("mouse", "click", "16", String(full.row - 2));
	t.expectText("Esc to close");
	t.expectText("1004×436");
	t.tui("write", "=");
	t.expectText("125%");
	t.tui("write", "0");
	t.expectText("100%");
	t.key("Escape");
	assert.deepEqual(locate(t), full);
	assert.doesNotMatch(t.text(), /Esc to close/);

	t.tui("resize", "46", "44");
	t.idle();
	t.expectText(caption);
	t.tui("type", "keep this draft");
	t.idle();
	const narrow = locate(t);
	assert.ok(narrow.column > 1 && narrow.column < full.column);
	t.click(caption);
	t.expectText("Esc to close");
	t.tui("mouse", "click", "0", "0");
	t.idle();
	assert.deepEqual(locate(t), narrow);
	assert.ok(t.text().includes("keep this draft"));
	assert.doesNotMatch(t.text(), /Esc to close/);
	t.start({ installed: true, session });
	t.expectText(caption);
	t.click(caption);
	t.expectText("Esc to close");
	t.key("Escape");
	t.expectText("返回正文");
	assert.equal(readFileSync(session, "utf8"), before);
	assert.deepEqual(t.log("opened"), []);
}

function locate(t) {
	return JSON.parse(t.tui("resolve", "text", caption, "--json")).data.matches[0].start;
}
