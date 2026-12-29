// Exercise real Pi rendering, mouse dispatch, the provider boundary and session files offline.
import assert from "node:assert/strict";
import { appendFileSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { cliPath, sandbox } from "../cards/terminal.mjs";

const cli = cliPath(process.argv.slice(2));
const actions = fileURLToPath(new URL("../../packages/pi-reply-actions", import.meta.url));
const extraExtensions = [actions];
const sessions = t => readdirSync(t.logs).filter(f => f.endsWith(".jsonl")).map(f => join(t.logs, f));
const entries = file => readFileSync(file, "utf8").trim().split("\n").map(JSON.parse);
const bars = file => entries(file).filter(e => e.customType === "pi-reply-actions");
const body = m => m.content.filter(p => p.type === "text").map(p => p.text).join("");

for (const test of [longReference, selectedPhrase, forkAndReplay, interruptions, regularMode]) {
	const t = sandbox(cli);
	try {
		if (test === longReference) console.log(t.versions().join(" / "));
		await test(t);
		console.log("ok " + test.name);
	} catch (error) {
		try { console.error(t.text().split("\n").filter(s => s.trim()).slice(-16).join("\n")); } catch {}
		throw error;
	} finally {
		t.dispose();
	}
}

// Keep the bar's whole-reply reference separate from a real pi-quote-blocks selection.
async function selectedPhrase(t) {
	const quotes = fileURLToPath(new URL("../../packages/pi-quote-blocks", import.meta.url));
	t.start({ extraExtensions: [...extraExtensions, quotes] });
	await submit(t, { question: "路线", reply: "沿湖向西走。\n\n09:30 到曲院风荷，找个长椅歇一会儿。" });
	await submit(t, { question: "万一下雨呢？", reply: "可以去博物馆。" });
	const source = entries(sessions(t)[0]).find(e => e.message?.role === "assistant");
	const ref = "[reply:" + source.id + "]";
	t.click("↩ Reply", "--match", "first");
	t.expectText(ref);
	const phrase = "09:30 到曲院风荷";
	const match = JSON.parse(t.tui("resolve", "text", phrase, "--json")).data.matches[0];
	const { start, end, row } = match.spans[0];
	t.tui("mouse", "drag", String(start), String(row), String(end - 1), String(row));
	t.key(process.platform === "win32" ? "alt+r" : "alt+q");
	t.expectText("[Q1]");
	t.tui("type", "能否晚半小时？");
	const [messages] = await submit(t, {
		question: ref + " \n\n> " + phrase + "\n\n能否晚半小时？", reply: "可以。", captureContext: true,
	}, true);
	assert.ok(body(messages.find(m => m.role === "assistant")).endsWith(ref));
	assert.equal(JSON.stringify(messages).split("沿湖向西走。").length, 2);
}

async function submit(t, step, fromDraft = false) {
	const offset = t.log("events").length;
	const events = () => t.log("events").slice(offset);
	writeFileSync(join(t.home, "step.json"), JSON.stringify(step));
	if (fromDraft) t.key("Enter");
	else t.tui("submit", step.question);
	if (step.interrupt) {
		await t.until(() => events().some(e => e.waitingForEscape), "No partial reply");
		assert.doesNotMatch(t.text(), /↩ Reply/);
		t.key("Escape");
	}
	await t.until(() => events().some(e => e.settled), "Pi did not settle");
	t.idle();
	assert.equal(events().find(e => e.input)?.input, step.question);
	return events().filter(e => e.messages).map(e => e.messages);
}

async function longReference(t) {
	t.start({ extraExtensions, tools: null });
	const long = "山".repeat(9999) + "川";
	await submit(t, { question: "请给一万字。", reply: long });
	const [file] = sessions(t);
	const id = entries(file).find(e => e.message?.role === "assistant").id;
	const marker = "[reply:" + id + "]";
	await submit(t, { question: "还有呢？", reply: "另一条回复。" });
	t.tui("type", "接着讨论 ");
	t.click("↩ Reply", "--match", "first");
	t.expectText("接着讨论 " + marker);
	t.click("⑂ Fork", "--match", "first");
	t.expectText("Your draft is still here");
	t.expectText("接着讨论 " + marker);
	t.tui("type", "的结尾。");
	const question = "接着讨论 " + marker + " 的结尾。";
	const [messages, afterTool] = await submit(t, {
		question, reply: "已定位。", captureContext: true, tools: [["read_reply", { id, offset: 9998 }]],
	}, true);
	const answers = messages.filter(m => m.role === "assistant");
	assert.equal(body(answers[0]), long + "\n\n" + marker);
	assert.equal(body(answers[1]), "另一条回复。");
	assert.equal(body(messages.findLast(m => m.role === "user")), question);
	assert.equal(JSON.stringify(messages).split(long).length, 2);
	assert.equal(body(afterTool.findLast(m => m.role === "toolResult")), "山川");
	assert.equal(bars(file).length, 3);
	assert.equal(body(entries(file).find(e => e.id === id).message), long);
	console.log("provider: " + long.length + " original characters once, " + question.length + " follow-up characters");

	// Replay a compaction checkpoint without calling a summarization model. The source
	// stays on disk but must not be restored to the outgoing prompt in full.
	t.stop();
	const history = entries(file);
	const keep = history.filter(e => e.message?.role === "user")[1];
	appendFileSync(file, JSON.stringify({
		type: "compaction", id: "checkpoint", parentId: history.at(-1).id, timestamp: new Date().toISOString(),
		firstKeptEntryId: keep.id, tokensBefore: 3000, summary: "The first response was very long.",
	}) + "\n");
	t.start({ extraExtensions, session: file, tools: null });
	t.expectText("Session compacted");
	const [compacted, reread] = await submit(t, {
		question: marker + " 再读一遍末尾。", reply: "找到了。", captureContext: true,
		tools: [["read_reply", { id, offset: 9998 }]],
	});
	assert.ok(!JSON.stringify(compacted).includes(long));
	assert.equal(body(reread.findLast(m => m.role === "toolResult")), "山川");
	console.log("compacted: recovered last two characters from the cited reply");
}

async function forkAndReplay(t) {
	t.start({ extraExtensions });
	const path = join(t.cwd, "route.md");
	writeFileSync(path, "A walk");
	const declaration = ':artifact[Walk]{path="' + path.split(sep).join("/") + '"}';
	await submit(t, { question: "First", reply: "The first answer.\n\n" + declaration });
	t.expectText("Files · 1");
	await submit(t, { question: "Second", reply: "Another answer." });
	const [file] = sessions(t);
	const before = readFileSync(file);
	assert.doesNotMatch(t.text(), /✎|Annotate|Plannotator/);
	t.click("⑂ Fork", "--match", "first");
	t.expectText("Fork after this reply?");
	t.key("Escape");
	assert.equal(sessions(t).length, 1);
	t.click("⑂ Fork", "--match", "first");
	t.expectText("Fork after this reply?");
	t.key("Enter");
	t.expectText("Forked to new session");
	t.expectText("The first answer.");
	assert.match(t.text(), /Files · 1/);
	t.expectText("route.md");
	assert.doesNotMatch(t.text(), /Another answer/);
	assert.equal((t.text().match(/↩ Reply/g) ?? []).length, 1);
	const fork = sessions(t).find(path => path !== file);
	assert.ok(fork);
	assert.equal(bars(fork).length, 1);
	assert.equal(bars(fork)[0].id, bars(file)[0].id);
	const cards = path => entries(path).filter(e => e.customType === "pi-artifacts");
	assert.deepEqual(cards(fork), cards(file));
	assert.deepEqual(readFileSync(file), before);
	t.start({ extraExtensions, session: file });
	t.expectText("Another answer.");
	assert.doesNotMatch(t.text(), /✎|Annotate|Plannotator/);
	assert.equal((t.text().match(/↩ Reply/g) ?? []).length, 2);
	t.tui("click", "text", "↩ Reply", "--match", "first");
	t.tui("click", "text", "↩ Reply", "--match", "first");
	const answer = entries(file).find(e => e.message?.role === "assistant");
	t.expectText("[reply:" + answer.id + "]");
	t.idle();
	assert.equal((t.text().match(/\[reply:/g) ?? []).length, 1);
	// Separate clicks can arrive outside the terminal's double-click window.
	const second = entries(file).findLast(e => e.message?.role === "assistant");
	t.click("↩ Reply", "--match", "last");
	t.expectText("[reply:" + second.id + "]");
	t.click("↩ Reply", "--match", "first");
	t.idle();
	assert.equal((t.text().match(/\[reply:/g) ?? []).length, 2);
	t.expectText("[reply:" + answer.id + "] [reply:" + second.id + "]");
	assert.deepEqual(readFileSync(file), before);
}

async function interruptions(t) {
	t.start({ extraExtensions });
	await submit(t, { question: "Stop", reply: "Unfinished.", interrupt: true });
	const [file] = sessions(t);
	assert.equal(bars(file).length, 0);
	await submit(t, {
		question: "Write", tools: [["write", { path: join(t.cwd, "file.txt"), content: "text" }]],
		reply: "Done.", followUp: { question: "And now?", reply: "Ready." },
	});
	assert.equal(bars(file).length, 2);
	assert.equal((t.text().match(/↩ Reply/g) ?? []).length, 2);
}

async function regularMode(t) {
	t.start({ extraExtensions, mode: "regular" });
	await submit(t, { question: "Hello", reply: "Hi." });
	assert.equal(bars(sessions(t)[0]).length, 0);
	assert.doesNotMatch(t.text(), /↩ Reply/);
}
