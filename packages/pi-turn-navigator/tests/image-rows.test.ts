import { encodeKitty } from "@earendil-works/pi-tui";
import { expect, it } from "vitest";
import { clippedImage } from "../image-rows.ts";

// Pi reads dimensions from the first 24 PNG bytes. Use a non-divisible height to exercise rounding.
function upload(length = 24) {
	const bytes = Buffer.alloc(length);
	bytes.write("89504e470d0a1a0a", "hex");
	bytes.writeUInt32BE(320, 16);
	bytes.writeUInt32BE(101, 20);
	return encodeKitty(bytes.toString("base64"), { columns: 30, rows: 10, imageId: 19, moveCursor: false });
}

it.each([24, 16000])("keeps the original %i-byte upload and crops at both viewport edges", length => {
	const image = upload(length);
	const cropped = clippedImage(["   " + image], 2, 3);
	expect(cropped).toBe("   " + image.replace(",r=10", "").replace(";", ",y=20,h=31,r=3;"));
	expect(clippedImage([image], 10, 3)).toBeUndefined();
	expect(clippedImage([image, "  ", image], 5, 20)).toBe(image.replace(",r=10", "").replace(";", ",y=30,h=71,r=7;"));
});

it("does not replay surrounding escapes, arbitrary commands or incomplete transmissions", () => {
	const image = upload();
	const extra = "\x1b]52;c;YQ==\x07";
	const clean = clippedImage([image], 1, 10);
	expect(clean).toBeDefined();
	expect(clippedImage([extra + image + extra], 1, 10)).toBe(clean);
	for (const input of ["text", image.slice(0, -2), image.replace("a=T", "a=d"), image.replace("iVBOR", "00000"),
		image.replace(";", ",m=1;"), image.replace(";", ";" + extra), upload(12000).split("\x1b_Gm=0;")[0]]) {
		expect(clippedImage([input], 1, 10)).toBeUndefined();
	}
});
