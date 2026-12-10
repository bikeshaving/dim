// Pictures shown under the lines of Markdown that link them.

// The files a line of Markdown shows as images, as written: `![alt](path)`,
// with or without angle brackets and a title. What's on another machine
// isn't fetched.
export function imageLinks(line: string): string[] {
	const found: string[] = [];
	for (const match of line.matchAll(
		/!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^)\s]+))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g,
	)) {
		const path = match[1] ?? match[2];
		if (!/^[a-z][a-z0-9+.-]*:/i.test(path)) {
			found.push(path);
		}
	}
	return found;
}

// How many pixels across and down an image is, from the start of its file:
// PNG, GIF, BMP or JPEG.
export function imageSize(
	bytes: Uint8Array,
): {width: number; height: number} | undefined {
	const at = (i: number): number => bytes[i] ?? 0;
	const big = (i: number): number => (at(i) << 8) | at(i + 1);
	const little = (i: number): number => at(i) | (at(i + 1) << 8);
	if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) {
		return {
			width: ((big(16) << 16) | big(18)) >>> 0,
			height: ((big(20) << 16) | big(22)) >>> 0,
		};
	}
	if (at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46) {
		return {width: little(6), height: little(8)};
	}
	if (at(0) === 0x42 && at(1) === 0x4d) {
		const height = (little(22) | (little(24) << 16)) | 0;
		return {width: little(18) | (little(20) << 16), height: Math.abs(height)};
	}
	if (at(0) === 0xff && at(1) === 0xd8) {
		// The frame's size is in the first start-of-frame marker; the
		// markers before it are skipped by their lengths.
		let i = 2;
		while (i + 9 < bytes.length) {
			if (at(i) !== 0xff) {
				return undefined;
			}
			const marker = at(i + 1);
			if (
				marker >= 0xc0 &&
				marker <= 0xcf &&
				marker !== 0xc4 &&
				marker !== 0xc8 &&
				marker !== 0xcc
			) {
				return {width: big(i + 7), height: big(i + 5)};
			}
			i += 2 + big(i + 2);
		}
	}
	return undefined;
}

// A cell is about this many pixels across and down, so an image is shown
// at about its own size, and no bigger.
const CELL_WIDTH = 8;
const CELL_HEIGHT = 16;

// The cells an image takes: its own size, made smaller to fit as many
// columns and rows as there are, and kept the shape it is.
export function imageCells(
	size: {width: number; height: number},
	columns: number,
	rows: number,
): {columns: number; rows: number} {
	const scale = Math.min(
		1,
		columns / (size.width / CELL_WIDTH),
		rows / (size.height / CELL_HEIGHT),
	);
	return {
		columns: Math.max(1, Math.round(size.width / CELL_WIDTH * scale)),
		rows: Math.max(1, Math.round(size.height / CELL_HEIGHT * scale)),
	};
}
