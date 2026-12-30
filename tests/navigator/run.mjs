// Offline end-to-end checks against a real Pi CLI in a private terminal.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cliPath, sandbox } from "../cards/terminal.mjs";

const cli = cliPath(process.argv.slice(2));
const extraExtensions = ["pi-turn-navigator", "pi-tui-md-renderer", "pi-reply-actions"].map(name =>
	fileURLToPath(new URL("../../packages/" + name, import.meta.url)));
const draft = "草稿先留在这里。";

for (const [test, side] of [[live], [live, "left"], [history], [history, "left"], [controls], [controls, "left"], [regular]]) {
	const t = sandbox(cli, side ? { PI_TURN_NAVIGATOR_SIDE: side } : {});
	try {
		if (test === live) console.log(t.versions().join(" / "));
		await test(t, side ?? "right");
		console.log("ok", test.name, side ?? "default");
	} catch (error) {
		try { console.error(t.text().split("\n").slice(-32).join("\n")); } catch {}
		throw error;
	} finally {
		t.dispose();
	}
}

function matchingRows(t, pattern) {
	return t.text().split("\n").flatMap((line, y) => pattern.test(line.trimEnd()) ? [y] : []);
}

function marks(t, side) {
	return matchingRows(t, side === "left" ? /^ (?:━━━━|─(?: |$))/ : /(?:━━━━| ─)$/);
}

function expectPosition(t, side, row) {
	assert.deepEqual(matchingRows(t, side === "left" ? /^ ━━━━/ : /━━━━$/), [row]);
}

function mouse(t, kind, x, y) {
	t.tui("mouse", kind, String(x), String(y));
	t.idle();
}

async function live(t, side) {
	const x = side === "left" ? 2 : 101;
	t.start({ extraExtensions });
	t.tui("resize", "104", "30");
	for (let n = 1; n <= 4; n++) {
		const step = { question: "同样的问题", reply: "Live answer " + n + "\n\n" + "这是一段需要自动换行的文字。".repeat(16) };
		writeFileSync(join(t.home, "step.json"), JSON.stringify(step));
		t.tui("submit", step.question);
		await t.until(() => t.log("events").filter(e => e.settled).length === n, "No settled turn " + n);
		t.idle();
		assert.equal(marks(t, side).length, n === 1 ? 0 : n);
		// Pi pads answers by one column. Only a left strip should offset the text.
		const answer = t.text().split("\n").find(line => line.includes("Live answer " + n));
		assert.equal(answer?.indexOf("Live answer "), side === "left" ? 8 : 1, "answer column at turn " + n);
	}
	t.tui("type", draft);
	t.idle();
	const row = marks(t, side)[1];
	mouse(t, "move", x, row);
	t.expectText("Turn 2 / 4");
	assert.match(t.text(), /Turn 2 \/ 4 +\d\d:\d\d/);
	t.expectText("Live answer 2");
	mouse(t, "move", side === "left" ? 68 : 15, 15);
	assert.doesNotMatch(t.text(), /Turn 2 \/ 4|Live answer 2/);
	mouse(t, "click", x, row);
	assert.match(t.text().split("\n").slice(0, 6).join("\n"), /Live answer 2/);
	t.expectText(draft);
	t.tui("resize", "48", "24");
	t.idle();
	assert.equal(marks(t, side).length, 0);
	t.tui("resize", "104", "30");
	t.idle();
	assert.equal(marks(t, side).length, 4);
	mouse(t, "click", x, marks(t, side).at(-1));
	t.expectText("Live answer 4");
	t.expectText(draft);
	assert.equal(t.log("events").filter(e => e.input).length, 4);
}

async function history(t, side) {
	const file = seed(t, 120);
	t.start({ session: file, extraExtensions });
	t.tui("resize", "104", "30");
	t.expectText("Answer 120.");
	t.tui("type", draft);
	t.idle();
	const before = readFileSync(file, "utf8");
	const rows = marks(t, side);
	assert.ok(rows.length >= 10 && rows.length < 120);
	const x = side === "left" ? 2 : 101;
	const y = rows[6];
	expectPosition(t, side, rows.at(-1));
	mouse(t, "move", x, rows.at(-1));
	t.expectText("Turn 120 / 120");
	expectPosition(t, side, rows.at(-1));
	const index = 1 + Math.round(6 * 119 / (rows.length - 1));
	mouse(t, "move", x, y);
	t.expectText("Turn " + index + " / 120");
	expectPosition(t, side, rows.at(-1));
	// tui-test 0.1.2's scroll command targets (0,0). Supply the actual SGR wheel coordinates.
	t.tui("write", "\x1b[<65;" + (x + 1) + ";" + (y + 1) + "M");
	t.expectText("Turn " + (index + 1) + " / 120");
	expectPosition(t, side, rows.at(-1));
	mouse(t, "click", x, y);
	expectPosition(t, side, y);
	assert.match(t.text().split("\n").slice(0, 4).join("\n"), new RegExp("Question " + (index + 1) + "\\."));
	mouse(t, "move", x, y);
	t.expectText("Turn " + (index + 1) + " / 120");
	mouse(t, "click", x, y);
	assert.match(t.text().split("\n").slice(0, 4).join("\n"), new RegExp("Question " + (index + 1) + "\\."));
	mouse(t, "click", x, rows[0]);
	t.expectText("Question 1.");
	expectPosition(t, side, rows[0]);
	mouse(t, "click", x, rows.at(-1));
	t.expectText("Answer 120.");
	expectPosition(t, side, rows.at(-1));
	t.expectText(draft);
	assert.equal(readFileSync(file, "utf8"), before);
}

function controls(t, side) {
	const caption = "Existing selector";
	const image = fileURLToPath(new URL("../../packages/pi-artifact-cards/docs/images/picker.png", import.meta.url));
	copyFileSync(image, join(t.cwd, "example.png"));
	t.start({ session: seed(t, 2), extraExtensions });
	t.expectText("Answer 2.");
	const step = { question: "Show the selector", reply: "![" + caption + "](./example.png)" };
	writeFileSync(join(t.home, "step.json"), JSON.stringify(step));
	t.tui("submit", step.question);
	t.expectText("↩ Reply");
	t.idle();
	assert.equal(marks(t, side).length, 3);
	t.click(caption);
	t.expectText("Esc to close");
	t.key("Escape");
	t.click("↩ Reply");
	t.expectText("[reply:");
	t.tui("type", draft);
	t.idle();
	mouse(t, "move", side === "left" ? 2 : 109, marks(t, side)[0]);
	t.expectText("Turn 1 / 3");
	t.tui("type", " continue");
	t.idle();
	assert.doesNotMatch(t.text(), /Turn 1 \/ 3/);
	t.expectText(draft + " continue");
}

function regular(t, side) {
	t.start({ session: seed(t, 5), extraExtensions, mode: "regular" });
	t.expectText("Answer 5.");
	assert.equal(marks(t, side).length, 0);
	t.tui("resize", "104", "38");
	t.tui("submit", "/settings");
	t.expectText("Auto-compact");
	t.tui("type", "TUI mode");
	t.idle();
	for (const mode of ["fullscreen", "regular", "fullscreen"]) {
		t.key("Enter");
		t.expectText("TUI mode: " + mode);
		assert.equal(marks(t, side).length, mode === "regular" ? 0 : 5);
	}
	t.key("Escape");
	assert.equal(marks(t, side).length, 5);
	mouse(t, "move", side === "left" ? 2 : 101, marks(t, side)[1]);
	t.expectText("Turn 2 / 5");
}

function seed(t, count) {
	const file = join(t.logs, "history.jsonl");
	const start = Date.UTC(2026, 0, 1);
	const entries = [{ type: "session", version: 3, id: randomUUID(), timestamp: new Date(start).toISOString(), cwd: t.cwd }];
	let parentId = null;
	for (let n = 1; n <= count; n++) {
		for (const role of ["user", "assistant"]) {
			const timestamp = start + entries.length * 1000;
			const id = entries.length.toString(16).padStart(8, "0");
			const text = role === "user" ? "Question " + n + "." : "Answer " + n + ".";
			const message = { role, content: [{ type: "text", text }], timestamp };
			if (role === "assistant") {
				const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
				Object.assign(message, {
					provider: "local-cards", model: "cards-fixture", api: "cards-test", stopReason: "stop",
					usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } },
				});
			}
			entries.push({ type: "message", id, parentId, timestamp: new Date(timestamp).toISOString(), message });
			parentId = id;
		}
	}
	writeFileSync(file, entries.map(row => JSON.stringify(row)).join("\n") + "\n");
	return file;
}
