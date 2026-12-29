// Only standalone, bounded raster files under the current project are eligible.
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { getCapabilities, getImageDimensions, Image } from "@earendil-works/pi-tui";

const limit = 3 * 1024 * 1024;
const formats = new Map([[".png", "image/png"], [".jpg", "image/jpeg"], [".jpeg", "image/jpeg"]]);

export function localImage(root: string, href: string, width: number, maxWidth: number) {
	if (!getCapabilities().images || width < 8 || maxWidth < 1 || href.length > 4096) return;
	try {
		const path = decodeURIComponent(href);
		const type = formats.get(extname(path).toLowerCase());
		if (!type || /^[\\/]{2}|[\x00-\x1f]/.test(path)) return;
		// Accept native drive letters, reject URLs, UNC shares and alternate data streams.
		const local = process.platform === "win32" ? path.replace(/^[a-z]:[\\/]/i, "") : path;
		if (local.includes(":")) return;
		const candidate = resolve(root, path);
		if (!inside(root, candidate)) return;
		const file = realpathSync(candidate);
		if (!inside(realpathSync(root), file)) return;

		const bytes = readRaster(file);
		if (!bytes) return;
		const data = bytes.toString("base64");
		const size = getImageDimensions(data, type);
		if (!size || !size.widthPx || !size.heightPx || size.widthPx * size.heightPx > 12_000_000) return;
		const image = new Image(data, type, { fallbackColor: () => "" },
			{ maxWidthCells: maxWidth, maxHeightCells: 14 }, size);
		const rows = image.render(width);
		// Pi may narrow tall images and correct for cell aspect ratio. Use its final placement.
		const header = rows.find(Boolean)?.slice(0, 160) ?? "";
		const columns = Number(/[,;](?:c|width)=(\d+)[,;]/.exec(header)?.[1]);
		if (columns > 0 && columns <= width) return { rows, columns };
	} catch {
		// A missing file or unsupported terminal leaves the original Markdown in place.
	}
}

function inside(root: string, file: string) {
	const rel = relative(root, file);
	return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
}

function readRaster(file: string) {
	const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
	try {
		const stat = fstatSync(fd);
		if (!stat.isFile() || stat.size < 24 || stat.size > limit) return;
		const bytes = Buffer.alloc(stat.size);
		if (readSync(fd, bytes) === stat.size) return bytes;
	} finally {
		closeSync(fd);
	}
}
