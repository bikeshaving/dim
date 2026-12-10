import assert from "node:assert/strict";
import {test} from "node:test";

import {Editor, type Host} from "../src/editor.ts";
import {imageCells, imageLinks, imageSize} from "../src/images.ts";
import * as Screen from "../src/screen.ts";

// The first bytes of an image of each kind, as far as its size.
function png(width: number, height: number): Uint8Array {
	const bytes = new Uint8Array(24);
	bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	new DataView(bytes.buffer).setUint32(16, width);
	new DataView(bytes.buffer).setUint32(20, height);
	return bytes;
}

test("the images a line of Markdown links, and not those on another machine", () => {
	assert.deepEqual(
		imageLinks(
			"![a](one.png) and ![b](<two words.png> \"title\") ![c](https://x.org/c.png)",
		),
		["one.png", "two words.png"],
	);
	assert.deepEqual(imageLinks("[not an image](a.png)"), []);
	assert.deepEqual(imageLinks("![a](100%.png)"), ["100%.png"]);
});

test("an image's size is read from the start of its file", () => {
	assert.deepEqual(imageSize(png(983, 739)), {width: 983, height: 739});
	assert.deepEqual(
		imageSize(
			Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 16, 0, 8, 0]),
		),
		{width: 16, height: 8},
	);
	const bmp = new Uint8Array(26);
	bmp.set([0x42, 0x4d]);
	new DataView(bmp.buffer).setInt32(18, 40, true);
	new DataView(bmp.buffer).setInt32(22, -30, true);
	assert.deepEqual(imageSize(bmp), {width: 40, height: 30});
	// A JPEG's size is in its frame, after whatever comes first.
	const jpeg = Uint8Array.from([
		0xff,
		0xd8,
		0xff,
		0xe0,
		0,
		4,
		0,
		0,
		0xff,
		0xc0,
		0,
		11,
		8,
		0,
		50,
		0,
		120,
		3,
		0,
		0,
		0,
	]);
	assert.deepEqual(imageSize(jpeg), {width: 120, height: 50});
	assert.equal(imageSize(Uint8Array.from([1, 2, 3])), undefined);
});

test("an image takes its own size in cells, made smaller to fit and kept its shape", () => {
	assert.deepEqual(imageCells({width: 80, height: 32}, 100, 30), {
		columns: 10,
		rows: 2,
	});
	assert.deepEqual(imageCells({width: 1600, height: 320}, 100, 30), {
		columns: 100,
		rows: 10,
	});
	assert.deepEqual(imageCells({width: 160, height: 1600}, 100, 30), {
		columns: 6,
		rows: 30,
	});
});

test("an image a Markdown file links is shown under its line, and :set noimages hides it", () => {
	const data = `data:image/png;base64,${btoa(String.fromCharCode(...png(320, 160)))}`;
	const asked: string[] = [];
	const host: Host = {
		read: (path) =>
			(path.endsWith(".md")
				? "# A\n![a picture](pics/a.png)\nafter\n"
				: undefined),
		write: () => {},
		exists: () => true,
		quit: () => {},
		cwd: () => "/p",
		imageData(path) {
			asked.push(path);
			return path.endsWith("a.png") ? data : undefined;
		},
	};
	const editor = new Editor(host);
	Screen.setSize(editor, 80, 30);
	editor.open("doc/notes.md");
	// 320 by 160 pixels is 40 by 10 cells: there's room for all of it.
	const rows = editor.rowsBelow(1);
	assert.equal(rows.length, 10);
	assert.deepEqual(rows[0].picture, {
		src: data,
		part: 0,
		columns: 40,
		rows: 10,
	});
	assert.equal(rows[9].picture?.part, 9);
	assert.deepEqual(asked, ["/p/doc/pics/a.png"]);
	assert.deepEqual(
		Screen.screenRows(editor)
			.slice(0, 4)
			.map(({line, between}) => [
				line,
				between?.picture && between.picture.part,
			]),
		[[0, undefined], [1, undefined], [1, 0], [1, 1]],
	);
	// The cursor steps over it, as over any row between lines.
	editor.feedKeys("jj");
	assert.equal(editor.window.cursor.line, 2);
	editor.feedKeys(":set noimages<CR>");
	assert.deepEqual(editor.rowsBelow(1), []);
	editor.feedKeys(":set images<CR>");
	assert.equal(editor.rowsBelow(1).length, 10);
	// Not as tall as the window can take it, though.
	Screen.setSize(editor, 80, 12);
	assert.equal(editor.rowsBelow(1).length, 4);
});
