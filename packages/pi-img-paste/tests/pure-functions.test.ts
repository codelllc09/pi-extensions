import { describe, expect, it } from "vitest";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { setCellDimensions } from "@earendil-works/pi-tui";
import { draftFigureNumbers, figureLabelAtColumn, figureViewport, upgradePastePaths } from "../img-paste";

// The matcher must treat spaces and regex metacharacters in the directory literally.
const TMP = join(tmpdir(), "paste [1]");
const U = "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0";
const PNG = `pi-clipboard-${U}.png`;
const CLIP = join(TMP, PNG);
const CLIP_JPG = join(TMP, `pi-clipboard-${U}.jpg`);
const ok = (p: string) => (p.endsWith(".png") || p.endsWith(".jpg") ? Buffer.from("x") : null);

describe("upgradePastePaths", () => {
	it("attaches the image and wraps the path reference", () => {
		const r = upgradePastePaths(`check this ${CLIP} please`, TMP, ok);
		expect(r?.text).toBe(`check this [image: ${CLIP}] please`);
		expect(r?.images).toEqual([{ data: Buffer.from("x").toString("base64"), mimeType: "image/png" }]);
		expect(upgradePastePaths(CLIP, TMP + sep, ok)?.text).toBe(`[image: ${CLIP}]`);
	});

	it("dedups repeated mentions and maps extensions to MIME types", () => {
		const r = upgradePastePaths(`${CLIP_JPG} and ${CLIP} and ${CLIP_JPG}`, TMP, ok);
		expect(r?.images.map((i) => i.mimeType).sort()).toEqual(["image/jpeg", "image/png"]);
		// both occurrences wrapped
		expect(r?.text.split(`[image: ${CLIP_JPG}]`).length).toBe(3);
	});

	it("ignores unreadable, missing, foreign, or non-image paths", () => {
		expect(upgradePastePaths(CLIP, TMP, () => null)).toBeUndefined();
		expect(upgradePastePaths("no artifacts here", TMP, ok)).toBeUndefined();
		// Outside tmpdir or wrong prefix/short-uuid: not matched.
		expect(upgradePastePaths(join(tmpdir(), "other", PNG), TMP, ok)).toBeUndefined();
		expect(upgradePastePaths(join(TMP, "pi-clipboard-short.png"), TMP, ok)).toBeUndefined();
		// Non-image extension of the same prefix: not matched.
		expect(upgradePastePaths(join(TMP, `pi-clipboard-${U}.txt`), TMP, ok)).toBeUndefined();
		// Artifacts of the retired pi-look takeover are no longer matched.
		expect(upgradePastePaths(join(TMP, `pi-look-${U}.png`), TMP, ok)).toBeUndefined();
	});

	it("never double-wraps a reference; a bare second occurrence still is", () => {
		const r = upgradePastePaths(`[image: ${CLIP}] again ${CLIP}`, TMP, ok);
		expect(r?.text).toBe(`[image: ${CLIP}] again [image: ${CLIP}]`);
	});

	it("ignores substrings of other paths", () => {
		// A real path in the same message cannot cause a substring elsewhere to be wrapped.
		const r = upgradePastePaths(`${CLIP}. prefix${CLIP} ${CLIP}.bak`, TMP, ok);
		expect(r?.text).toBe(`[image: ${CLIP}]. prefix${CLIP} ${CLIP}.bak`);
	});
});

describe("figureLabelAtColumn", () => {
	const renderedDraft = "\x1b[36m看 [fig1] [fig2]\x1b[0m";

	it("resolves the label under the cursor column, styled text and wide characters included", () => {
		expect(figureLabelAtColumn(renderedDraft, 2)).toBeUndefined();
		expect(figureLabelAtColumn(renderedDraft, 3)).toEqual({ number: 1, column: 3 });
		expect(figureLabelAtColumn(renderedDraft, 8)).toEqual({ number: 1, column: 3 });
		expect(figureLabelAtColumn(renderedDraft, 9)).toBeUndefined();
		expect(figureLabelAtColumn(renderedDraft, 10)).toEqual({ number: 2, column: 10 });
	});
});

describe("draftFigureNumbers", () => {
	it("keeps first appearance order, dedups, and ignores unknown figure numbers", () => {
		expect(draftFigureNumbers("See [fig2] and [fig1] then [fig2] and [fig9]", 2)).toEqual([2, 1]);
		expect(draftFigureNumbers("no labels [fig0] [fig10]", 2)).toEqual([]);
		expect(draftFigureNumbers("", 3)).toEqual([]);
	});
});

describe("figureViewport", () => {
	const picture = { width: 1200, height: 600 };
	const center = { x: 0.5, y: 0.5 };

	it("fits at zoom 1 and crops around the center when zoomed", () => {
		setCellDimensions({ widthPx: 10, heightPx: 20 });
		expect(figureViewport(picture, 80, 30, 1, center)).toEqual({
			cropX: 0, cropY: 0, cropWidth: 1200, cropHeight: 600, columns: 80, rows: 20,
		});
		expect(figureViewport(picture, 80, 30, 2, center)).toEqual({
			cropX: 300, cropY: 75, cropWidth: 600, cropHeight: 450, columns: 80, rows: 30,
		});
		expect(figureViewport(picture, 80, 30, 2, { x: 1, y: 0 })).toEqual({
			cropX: 600, cropY: 0, cropWidth: 600, cropHeight: 450, columns: 80, rows: 30,
		});
	});
});
