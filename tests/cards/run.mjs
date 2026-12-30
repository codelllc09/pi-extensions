// Exercise the single extension with real Pi sessions, file tools and terminal input.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { cliPath, sandbox } from "./terminal.mjs";

const cli = cliPath(process.argv.slice(2));
for (const test of [
	threeReplies, mixedDelivery, deliveryByIntent, historicalCards, interruption,
	regularMode, queuedFollowUp, independentSessions, installedPackage,
]) {
	const t = sandbox(cli);
	try {
		if (test === threeReplies) console.log("Pi " + t.versions().join(" / "));
		await test(t);
		console.log("ok " + test.name);
	} catch (error) {
		console.error("Failed " + test.name);
		try { console.error(t.text().split("\n").filter(s => s.trim()).slice(-42).join("\n")); } catch {}
		throw error;
	} finally {
		t.dispose();
	}
}

// Ten outputs, then five interleaved with prose, then five creations and five edits in the same chat.
async function threeReplies(t) {
	t.start();
	const first = ["hello.txt", "notes.md", "data.json", "table.csv", "page.html",
		"logo.svg", "config.yaml", "script.py", "run.sh", "access.log"];
	const extra = ["poem.txt", "todo.md", "users.xml", "style.css", "query.sql"];
	const last = ["diary.txt", "playlist.json", "recipe.md", "inventory.tsv", "hello.js", ...first.slice(0, 5)];
	const questions = [
		"请生成十份不同格式的小文件，完成后再说两句。",
		"再做五份，每个文件前后分别插一句闲话。",
		"再新建五份，修改第一批的五份。每个文件前后也请加上说明。",
	];
	const expected = new Map();
	for (const [turn, names] of [first, extra, last].entries()) {
		const actions = names.map((name, i) => {
			const path = join(t.cwd, name);
			return turn === 2 && i >= 5 ? edit(path, "first", "revised") : write(path, "first\n");
		});
		const prose = names.map((name, i) => {
			// Deliberately contradict the actual action for two rows.
			const label = turn !== 2 ? "" : i === 0 ? "已修改：日记" : i === 5 ? "新建：问候" : "说明 " + i;
			const line = declaration(join(t.cwd, name), label);
			return turn ? "上文 " + i + "。\n\n" + line + "\n\n下文 " + i + "。" : line;
		});
		const reply = "本轮已备好。\n\n" + prose.join(turn ? "\n\n" : "\n") + "\n\n以上是本轮的文件。";
		await submit(t, { question: questions[turn], tools: batch(actions), reply });
		t.expectText("▸ " + (names.length - 3) + " more", "--after-text", "以上是本轮的文件。", "--after-match", "last");
		const folded = t.text();
		const body = folded.slice(folded.lastIndexOf("本轮已备好。"), folded.lastIndexOf("╭─ Files"));
		assert.equal(body.replace(/\s/g, ""), reply.split("\n").filter(s => !s.startsWith(":artifact")).join("").replace(/\s/g, ""));
		assert.doesNotMatch(folded, /:artifact|╭─ Changes/);
		assert.equal(filesPanel(t).rows.length, 3);
		t.click("▸ " + (names.length - 3) + " more", "--match", "last");
		t.expectText("Show less", "--after-text", "以上是本轮的文件。", "--after-match", "last");
		const panel = filesPanel(t);
		assert.equal(panel.rows.length, names.length);
		assert.doesNotMatch(panel.text, /新建：|已修改：/);
		const branch = entries(sessionFile(t));
		const cards = branch.filter(e => e.customType === "pi-artifacts");
		assert.equal(cards.length, turn + 1);
		assert.ok(!branch.some(e => e.customType === "pi-changes"));
		const tools = branch.filter(e => e.message?.role === "toolResult");
		assert.equal(tools.length, turn + 1);
		const result = tools.at(-1).message;
		assert.equal(result.toolName, "codemode");
		assert.equal(result.isError, false);
		const calls = result.details.calls;
		assert.equal(calls.length, names.length);
		assert.ok(calls.every(call => call.status === "ok"));
		assert.equal(calls.filter(call => call.name === "edit").length, turn === 2 ? 5 : 0);
		for (const [i, name] of names.entries()) {
			const modified = turn === 2 && i >= 5;
			expected.set(name, modified ? "revised\n" : "first\n");
			const row = panel.rows[i];
			assert.ok(row.includes(name));
			assert.ok(row.trimEnd().endsWith(Buffer.byteLength(expected.get(name)) + " B │"));
			assert.ok(row.startsWith(modified ? "│ MOD  " : "│ NEW  "));
			assert.deepEqual([cards[turn].data[i].path, cards[turn].data[i].status],
				[join(t.cwd, name), modified ? "modified" : "new"]);
		}
		assert.equal(readdirSync(t.cwd).length, expected.size);
		for (const [name, content] of expected) assert.equal(readFileSync(join(t.cwd, name), "utf8"), content);
		t.click("Show less", "--match", "last");
		assert.equal(filesPanel(t).rows.length, 3);
	}

	// Reopen and click immediately. A stale three-row cache used to outlive the first click.
	t.stop();
	const file = sessionFile(t);
	const original = readFileSync(file);
	const requests = t.log("events");
	t.start({ session: file });
	t.click("▸ 7 more", "--match", "last");
	t.expectText("Show less", "--after-text", "以上是本轮的文件。", "--after-match", "last");
	const panel = filesPanel(t);
	assert.equal(panel.rows.length, 10);
	assert.equal(panel.rows.filter(row => row.startsWith("│ MOD")).length, 5);
	assert.doesNotMatch(t.text(), /:artifact|╭─ Changes/);
	t.tui("submit", "/artifacts");
	t.expectText("Files · newest first");
	t.key("Escape");
	t.stop();
	t.start({ session: file, mode: "regular" });
	t.expectText("MOD  HTML");
	const restored = filesPanel(t);
	assert.deepEqual(restored.rows, panel.rows);
	assert.doesNotMatch(restored.text, /Show less|more/);
	t.stop();
	assert.deepEqual(t.log("events"), requests);
	assert.deepEqual(readFileSync(file), original);
}

// Only the five declared deliveries are visible, even with unrelated writes and a failed edit.
async function mixedDelivery(t) {
	const dir = join(t.cwd, "交付 目录");
	mkdirSync(dir);
	const files = ["项目简介.docx", "项目简报.pptx", "原始笔记.txt", "手册 #1% (定稿).md", "价格.csv"].map(n => join(dir, n));
	for (const file of files.slice(0, 3)) writeFileSync(file, "original\n");
	const aux = ["source.md", "style.css", "config.json", "extra.txt", "updated.js"].map(n => join(t.cwd, n));
	writeFileSync(aux[4], "old\n");
	const labels = ["项目简介（docx）", "新建：项目简报", "已修改：原始笔记", "手册", "价格"];
	const deliveries = files.map((path, i) => i % 2 ? linkDeclaration(path, labels[i]) : declaration(path, labels[i]));
	deliveries.push(declaration(files[3], "Duplicate"));
	t.start();
	await submit(t, {
		question: "整理五个交付文件，另修改项目文件。",
		tools: [
			write(files[1], "replacement\n"), write(files[2], "original\n"), write(files[3], "guide\n"),
			write(files[4], "item,cost\n"), ...aux.slice(0, 4).map(path => write(path, "data\n")),
			edit(aux[4], "old", "changed"), edit(join(t.cwd, "absent.txt"), "no", "yes"),
		],
		reply: "整理完成。\n\n" + deliveries.join("\n") + "\n\n以上五份可直接打开。",
	});
	t.expectText("Files · 5");
	const saved = entries(sessionFile(t));
	assert.equal(saved.filter(e => e.message?.isError).length, 1);
	assert.deepEqual(saved.map(e => e.customType).filter(name => ["pi-artifacts", "pi-changes"].includes(name)),
		["pi-artifacts"]);
	assert.deepEqual(saved.find(e => e.customType === "pi-artifacts").data.map(f => f.status),
		[undefined, "modified", undefined, "new", "new"]);
	const listed = saved.find(e => e.customType === "pi-artifacts").data;
	assert.deepEqual(listed.map(f => f.path), files);
	assert.equal(listed[3].label, labels[3]);
	assert.ok(listed.every(f => !("counts" in f)));
	const visible = count => {
		t.expectText(count === 3 ? "▸ 2 more" : "▴ Show less", "--after-text", "Files · 5");
		assert.equal(filesPanel(t).rows.length, count);
		assert.doesNotMatch(t.text(), /Changes ·|:artifact/);
		assert.doesNotMatch(filesPanel(t).text, /updated\.js|style\.css|source\.md|config\.json|extra\.txt|\+\d+ −\d+/);
	};
	visible(3);
	t.click("▸ 2 more", "--after-text", "Files · 5", "--match", "unique");
	visible(5);
	const panel = filesPanel(t);
	assert.match(panel.rows[1], /MOD +PPTX +项目简报/);
	assert.equal(panel.text.match(/项目简介/g).length, 1);
	assert.doesNotMatch(panel.text, /已修改：|新建：/);
	for (const state of ["expanded", "collapsed"]) {
		t.tui("key", "press", "Ctrl+o");
		t.tui("expect", "text", "Tool output: " + state, "--timeout", "2500");
		visible(5);
	}
	t.tui("resize", "18", "92");
	t.expectText("价格.csv", "--link", pathToFileURL(files[4]).href, "--after-text", "Files · 5");
	const narrow = t.text();
	assert.equal(narrow.match(/Show less/g)?.length, 1);
	assert.doesNotMatch(narrow, /Changes ·/);
	t.tui("resize", "112", "104");
	t.expectText("╭─ Files · 5");
	t.expectText(basename(files[3]), "--after-text", "Files · 5");
	visible(5);
	assert.deepEqual(t.log("opened"), []);
	const fileURL = pathToFileURL(files[3]).href;
	const dirURL = pathToFileURL(dir).href;
	for (const [label, url] of [[basename(files[3]), fileURL], [join("~", "project", basename(dir)), dirURL]]) {
		const inside = ["--after-text", "以上五份可直接打开。", "--match", "unique"];
		t.expectText(label, "--link", url, ...inside);
		t.click(label, "--link", url, ...inside);
	}
	await t.until(() => t.log("opened").length >= 2, "Missing launch request");
	assert.deepEqual(t.log("opened"), [fileURL, dirURL]);

	t.tui("submit", "/artifacts");
	t.expectText("Files · newest first");
	t.key("Enter");
	t.expectText("Open folder");
	t.key("Down");
	t.key("Enter");
	await t.until(() => t.log("opened").length >= 3, "Picker did not open folder");
	assert.deepEqual(t.log("opened"), [fileURL, dirURL, dirURL]);
	rmSync(files[3]);
	t.click("Show less");
	visible(3);
	t.click("▸ 2 more");
	visible(5);
	assert.match(filesPanel(t).rows[3], /NEW .*Unavailable/);
	t.expectText(basename(files[3]), "--link", "", "--after-text", "Files · 5");
	t.click(basename(files[3]), "--after-text", "Files · 5");
	const nextURL = pathToFileURL(files[4]).href;
	t.click(basename(files[4]), "--link", nextURL, "--after-text", "Files · 5");
	await t.until(() => t.log("opened").length >= 4, "Next file did not open");
	assert.deepEqual(t.log("opened"), [fileURL, dirURL, dirURL, nextURL]);
}

// The same file types can be project sources or the deliverables the user asked to open.
async function deliveryByIntent(t) {
	const [source, template, notes, script, preview] =
		["helper.py", "template.html", "internal.md", "export.py", "preview.html"].map(n => join(t.cwd, n));
	t.start();
	await submit(t, {
		question: "Update the source and take notes for yourself.",
		tools: batch([write(source, "old\n"), write(template, "<main>Draft</main>"), write(notes, "draft")]),
		reply: "Updated " + source + " and [the template](./template.html).",
	});
	assert.doesNotMatch(t.text(), /╭─ (Files|Changes)/);
	t.tui("submit", "/artifacts");
	t.expectText("No files in this branch.");
	await submit(t, {
		question: "Deliver a standalone script and an HTML preview. Update the helper too.",
		tools: batch([write(script, "print('export')\n"), write(preview, "<main>Ready</main>"), edit(source, "old", "new")]),
		reply: ["Ready to use.", declaration(script, "Standalone exporter"), declaration(preview, "Report")].join("\n"),
	});
	t.expectText("Files · 2");
	const card = filesPanel(t);
	assert.equal(card.rows.length, 2);
	assert.doesNotMatch(card.text, /helper\.py|template\.html|internal\.md/);
	for (const path of [script, preview]) {
		t.expectText(basename(path), "--after-text", "Files · 2", "--link", pathToFileURL(path).href);
	}
	assert.deepEqual(entries(sessionFile(t)).filter(e => e.customType === "pi-artifacts").map(e => e.data), [[
		{ path: script, label: "Standalone exporter", status: "new" },
		{ path: preview, label: "Report", status: "new" },
	]]);
	t.tui("submit", "/artifacts");
	t.expectText("Files · newest first");
	const picker = t.text().split("Files · newest first").at(-1);
	assert.match(picker, /export\.py/);
	assert.match(picker, /preview\.html/);
	assert.doesNotMatch(picker, /helper\.py|template\.html|internal\.md/);
	t.key("Escape");
	assert.deepEqual(t.log("opened"), []);
}

// Reproduce old entries using copies of a real transcript. Never read personal sessions.
async function historicalCards(t) {
	const files = ["咖啡冲煮指南.md", "工作计划.txt", "读书笔记.md", "旅行清单.md", "运维备忘.txt"].map(n => join(t.cwd, n));
	for (const path of files) writeFileSync(path, "note\n");
	t.start();
	await submit(t, {
		question: "请交付这五份文档，格式随意。",
		reply: ["正文前。", ...files.flatMap((path, i) => [
			"第 " + i + " 项。", i % 2 ? linkDeclaration(path, "文档 " + i) : declaration(path),
		]), "正文后。"].join("\n"),
	});
	t.stop();
	const source = entries(sessionFile(t));
	const cardIndex = source.findIndex(e => e.customType === "pi-artifacts");
	assert.ok(cardIndex > 0);
	const before = t.log("events");
	for (const variant of ["last-only", "full", "missing"]) {
		const history = structuredClone(source.slice(0, cardIndex + 1));
		const card = history.at(-1);
		const summary = files.map(path => ({ path: relative(t.cwd, path), counts: { added: 1, removed: 0 } }));
		if (variant === "missing") history.pop();
		else {
			if (variant === "last-only") {
				card.data = card.data.slice(-1);
				summary.push({ path: "other.txt", counts: { added: 2, removed: 1 } });
			}
			history.push({ ...card, parentId: card.id, id: "oldstats", customType: "pi-changes", data: summary });
		}
		const copy = join(t.home, variant + ".jsonl");
		writeFileSync(copy, history.map(e => JSON.stringify(e)).join("\n") + "\n");
		const original = readFileSync(copy);
		t.start({ session: copy });
		t.expectText("正文后。");
		t.idle();
		if (variant !== "missing") {
			const cards = () => t.text().split("\n").filter(line => /^[╭│├╰]/.test(line));
			const restored = cards();
			t.tui("submit", "/reload");
			t.expectText("Reloaded keybindings");
			assert.deepEqual(cards(), restored);
		}
		assert.match(t.text(), /正文前。[\s\S]*正文后。/);
		assert.doesNotMatch(t.text(), /:artifact/);
		if (variant === "missing") {
			assert.doesNotMatch(t.text(), /╭─ Files/);
			for (const [i, path] of files.entries()) {
				t.expectText(basename(path), "--link", pathToFileURL(path).href,
					"--after-text", "第 " + i + " 项。", "--before-text", i === files.length - 1 ? "正文后。" : "第 " + (i + 1) + " 项。");
			}
		} else {
			t.click("▸ 2 more", "--after-text", "Files · 5", "--match", "first");
			t.expectText("Show less", "--after-text", "Files · 5");
			assert.equal(filesPanel(t).rows.length, 5);
			for (const path of files) assert.equal(t.text().split(basename(path)).length - 1, 1);
			assert.doesNotMatch(t.text(), /Changes ·|other\.txt|pi-changes/);
		}
		t.stop();
		assert.deepEqual(readFileSync(copy), original);
		assert.deepEqual(t.log("events"), before);
	}
}

// Interrupt between a complete and a partial declaration, then start a clean turn.
async function interruption(t) {
	const old = join(t.cwd, "未完成.txt");
	const next = join(t.cwd, "最终.txt");
	const example = join(t.cwd, "example.txt");
	const plain = join(t.cwd, "ordinary.txt");
	writeFileSync(plain, "ordinary\n");
	const partial = "开始。\n\n" + linkDeclaration(old, "草稿") + "\n\n等待中断\n\n:artifact[第二份](";
	t.start();
	await submit(t, {
		question: "先写一份文件，等我打断。",
		tools: [write(old, "draft\n")],
		reply: partial,
		interrupt: true,
	});
	assert.equal(readFileSync(old, "utf8"), "draft\n");
	assert.doesNotMatch(t.text(), /╭─ (Files|Changes)/);
	const aborted = entries(sessionFile(t)).find(e => e.message?.stopReason === "aborted");
	assert.equal(aborted.message.content.map(c => c.text).join(""), partial);
	await submit(t, {
		question: "只交付最后一份，另给一个语法示例。",
		tools: [write(next, "final\n")],
		reply: ["本次交付。", plain, "~~~text\n    ~~~\n" + linkDeclaration(example, "示例") + "\n~~~",
			declaration(next), "正文结束。"].join("\n\n"),
	});
	const screen = t.text();
	const body = screen.slice(screen.lastIndexOf("本次交付。"), screen.lastIndexOf("╭─ Files"));
	t.expectText(basename(plain), "--link", "", "--after-text", "本次交付。", "--before-text", "正文结束。");
	assert.equal(body.match(/:artifact/g)?.length, 1);
	assert.ok(body.includes(basename(example)));
	assert.ok(body.includes("正文结束。"));
	const cards = entries(sessionFile(t)).filter(e => ["pi-artifacts", "pi-changes"].includes(e.customType));
	assert.equal(cards.length, 1);
	assert.equal(cards[0].customType, "pi-artifacts");
	assert.deepEqual(cards[0].data, [{ path: next, label: "", status: "new" }]);
	assert.match(filesPanel(t).rows[0], /NEW +TXT +最终\.txt/);
	t.tui("submit", "/artifacts");
	t.expectText("Open file");
	t.key("Escape");
	assert.deepEqual(t.log("opened"), []);
}

// Regular mode shows all rows. A second run knows only its own mutations.
async function regularMode(t) {
	const paths = ["one.md", "two.md", "three.md", "four.md", "five.md"].map(n => join(t.cwd, n));
	writeFileSync(paths[4], "old\n");
	t.start({ mode: "regular" });
	await submit(t, {
		question: "修改一份文件，再生成四份。",
		tools: [...paths.slice(0, 4).map(p => write(p, "plain\n")), edit(paths[4], "old", "new"),
			edit(join(t.cwd, "missing.md"), "absent", "later")],
		reply: "五份文件已准备好。",
	});
	assert.doesNotMatch(t.text(), /╭─ (Files|Changes)/);
	assert.equal(entries(sessionFile(t)).filter(e => e.customType === "pi-artifacts").length, 0);
	for (const path of paths) assert.equal(readFileSync(path, "utf8"), path === paths[4] ? "new\n" : "plain\n");
	t.stop();
	t.start({ mode: "regular" });
	await submit(t, {
		question: "交付这五份文件。",
		tools: [edit(paths[0], "plain", "latest")],
		reply: paths.map(p => declaration(p, "新建：文档")).join("\n"),
	});
	const files = filesPanel(t);
	assert.equal(files.rows.length, 5);
	assert.match(files.rows[0], /MOD +MD +one\.md/);
	assert.doesNotMatch(files.rows.slice(1).join(""), /MOD /);
	assert.doesNotMatch(files.text, /NEW |新建|more|Show less/);
	assert.doesNotMatch(t.text(), /:artifact|╭─ Changes/);
	assert.equal(readFileSync(paths[0], "utf8"), "latest\n");
}

// The second delivery in the same run gets fresh evidence. Neither source file is a delivery.
async function queuedFollowUp(t) {
	const shared = join(t.cwd, "手册.md");
	const source = join(t.cwd, "first.js");
	const extra = join(t.cwd, "second.js");
	t.start();
	await submit(t, {
		question: "先交付第一版手册。",
		tools: [write(shared, "draft\n"), write(source, "one\n")],
		reply: "第一版。\n\n" + declaration(shared),
		followUp: {
			question: "继续改成第二版。",
			tools: batch([edit(shared, "draft", "final"), write(extra, "two\n")]),
			reply: "第二版。\n\n" + declaration(shared),
		},
	});
	const verify = () => {
		t.expectText("第二版。");
		const text = t.text();
		assert.equal(text.match(/╭─ Files · 1/g)?.length, 2);
		assert.doesNotMatch(text, /Changes ·/);
		assert.match(text, /第一版。[\s\S]*NEW +MD +手册\.md[\s\S]*第二版。[\s\S]*MOD +MD +手册\.md/);
		assert.doesNotMatch(text, /:artifact/);
	};
	verify();
	const expected = t.log("events");
	t.stop();
	assert.deepEqual(t.log("events"), expected);
	const file = sessionFile(t);
	const before = readFileSync(file);
	const saved = entries(file);
	const timeline = saved.flatMap(e => {
		if (e.message?.role === "user") return ["user"];
		if (e.customType === "pi-artifacts") return e.data.map(item => [item.path, item.status]);
		assert.notEqual(e.customType, "pi-changes");
		return [];
	});
	assert.deepEqual(timeline, ["user", [shared, "new"], "user", [shared, "modified"]]);
	assert.equal(readFileSync(shared, "utf8"), "final\n");
	assert.equal(readFileSync(source, "utf8"), "one\n");
	assert.equal(readFileSync(extra, "utf8"), "two\n");
	t.start({ session: file });
	verify();
	t.stop();
	assert.deepEqual(t.log("events"), expected);
	assert.deepEqual(readFileSync(file), before);
}

// Keep two independent Pi processes alive across a reload and alternating shutdowns.
async function independentSessions(t) {
	const other = sandbox(cli);
	const a = join(t.cwd, "同名.txt");
	const b = join(other.cwd, "同名.txt");
	try {
		writeFileSync(b, "old\n");
		t.start();
		other.start();
		await submit(t, {
			question: "生成甲的报告。",
			tools: [write(a, "alpha\n")],
			reply: "甲报告。\n\n" + declaration(a),
		});
		await submit(other, {
			question: "更新乙的报告。",
			tools: [edit(b, "old", "bravo")],
			reply: "乙报告。\n\n" + declaration(b),
		});
		other.tui("submit", "/reload");
		other.expectText("Reloaded keybindings");
		for (const [ui, path, status] of [[t, a, "NEW"], [other, b, "MOD"]]) {
			assert.ok(filesPanel(ui).rows[0].startsWith("│ " + status));
			assert.equal((ui.text().match(/╭─ Files/g) ?? []).length, 1);
			assert.doesNotMatch(ui.text(), /:artifact|╭─ Changes/);
			ui.expectText(basename(path), "--link", pathToFileURL(path).href, "--after-text", "Files · 1");
		}
		t.stop();
		const before = readFileSync(sessionFile(t));
		await submit(other, {
			question: "修改乙的报告，先不用交付。",
			tools: [edit(b, "bravo", "charlie")],
			reply: "乙已更新。",
		});
		other.expectText("乙已更新。");
		assert.equal(other.text().match(/╭─ Files ·/g)?.length, 1);
		assert.doesNotMatch(other.text(), /Changes ·/);
		other.stop();
		t.start({ session: sessionFile(t) });
		t.expectText("Files · 1");
		assert.doesNotMatch(t.text(), /乙|Changes ·|MOD +TXT/);
		t.stop();
		assert.deepEqual(readFileSync(sessionFile(t)), before);
		assert.equal(readFileSync(a, "utf8"), "alpha\n");
		assert.equal(readFileSync(b, "utf8"), "charlie\n");
	} finally {
		other.dispose();
	}
}

// Install in an empty user profile. No explicit extension path should be needed after a reload.
async function installedPackage(t) {
	const sources = t.install();
	assert.equal(sources.length, 1);
	assert.equal(basename(sources[0]), "pi-artifact-cards");
	const files = ["第一份.txt", "第二份.md", "三.csv", "四.txt"].map(n => join(t.cwd, n));
	const source = join(t.cwd, "index.js");
	t.start({ installed: true });
	await submit(t, {
		question: "生成四份文档并调整源码。",
		tools: [...files.map(path => write(path, "draft\n")), write(source, "first\n")],
		reply: files.map(path => declaration(path)).join("\n"),
	});
	const validate = () => {
		t.expectText("Files · 4");
		assert.match(filesPanel(t).rows[0], /NEW +TXT +第一份\.txt/);
		assert.doesNotMatch(filesPanel(t).text, /index\.js/);
		assert.doesNotMatch(t.text(), /:artifact|artifacts:[12]|Changes ·/);
	};
	validate();
	t.tui("submit", "/reload");
	t.expectText("Reloaded keybindings");
	validate();
	t.click("▸ 1 more");
	assert.equal(filesPanel(t).rows.length, 4);
	t.tui("submit", "/artifacts");
	t.expectText("Files · newest first");
	t.key("Escape");
	await submit(t, {
		question: "修改第一份，其他文件不动。",
		tools: [edit(files[0], "draft", "final")],
		reply: declaration(files[0]),
	});
	assert.match(filesPanel(t).rows[0], /MOD +TXT +第一份\.txt/);
	const custom = entries(sessionFile(t)).map(e => e.customType).filter(type => ["pi-artifacts", "pi-changes"].includes(type));
	assert.deepEqual(custom, ["pi-artifacts", "pi-artifacts"]);
	assert.deepEqual(t.log("opened"), []);
}

async function submit(t, step) {
	const offset = t.log("events").length;
	writeFileSync(join(t.home, "step.json"), JSON.stringify(step));
	const events = () => t.log("events").slice(offset);
	t.tui("submit", step.question);
	if (step.interrupt) {
		await t.until(() => events().some(e => e.waitingForEscape), "Partial reply never arrived");
		t.expectText("等待中断");
		assert.doesNotMatch(t.text(), /:artifact|╭─ Files/);
		t.key("Escape");
	}
	await t.until(() => events().some(e => e.settled), "Pi did not finish the turn");
	t.idle();
	assert.doesNotMatch(t.text(), /╭─ Changes ·/);
	for (const file of readdirSync(t.logs).filter(f => f.endsWith(".jsonl"))) {
		assert.ok(!entries(join(t.logs, file)).some(e => e.customType === "pi-changes"));
	}
	const expected = [];
	for (const part of [step, step.followUp].filter(Boolean)) {
		const call = { input: part.question, declarations: true, status: true };
		expected.push(call);
		if (part.tools?.length) expected.push(call);
	}
	if (step.interrupt) expected.push({ waitingForEscape: true });
	expected.push({ settled: true, aborted: !!step.interrupt, mode: "tui" });
	assert.deepEqual(events(), expected);
}

function sessionFile(t) {
	const sessions = readdirSync(t.logs).filter(file => file.endsWith(".jsonl"));
	assert.equal(sessions.length, 1);
	return join(t.logs, sessions[0]);
}

function entries(path) {
	return readFileSync(path, "utf8").trim().split("\n").map(JSON.parse);
}

function filesPanel(t) {
	const text = t.text();
	const start = text.lastIndexOf("╭─ Files · ");
	const end = text.indexOf("╰─", start);
	assert.ok(start >= 0 && end > start, "No complete Files card");
	const card = text.slice(start, end);
	const rows = card.split("\n").filter(line => line.startsWith("│ ") && !/^│ [▴▸]/.test(line));
	return { text: card, rows };
}

function declaration(path, label = "") {
	return ":artifact" + (label ? "[" + label + "]" : "") + '{path="' + path.split(sep).join("/") + '"}';
}

function linkDeclaration(path, label) {
	return ":artifact[" + label + "](" + path.split(sep).join("/") + ")";
}

function write(path, content) {
	return ["write", { path, content }];
}

function edit(path, oldText, newText) {
	return ["edit", { path, edits: [{ oldText, newText }] }];
}

function batch(tools) {
	const calls = tools.map(([name, args]) => "tools." + name + "(" + JSON.stringify(args) + ")");
	return [["codemode", { code: "await Promise.all([" + calls.join(",") + "]);" }]];
}
