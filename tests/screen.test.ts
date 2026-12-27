import assert from "node:assert/strict";
import {test} from "node:test";

import {Editor, type Host} from "../src/editor.ts";
import * as Folding from "../src/folding.ts";
import * as Screen from "../src/screen.ts";
import {wrapText} from "../src/text.ts";

const host: Host = {
	read: () => undefined,
	write: () => {},
	exists: () => false,
	quit: () => {},
};

function random(seed: number): () => number {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const WORDS = [
	"poop",
	"name",
	"version",
	"dependencies",
	"@fontsource-variable/inter",
	"^5.3.0",
	"a",
	"scripts",
	"build",
];

function json(next: () => number): string {
	const pick = <T>(list: T[]): T => list[Math.floor(next() * list.length)];
	const lines: string[] = [];
	const object = (depth: number, indent: string): void => {
		const count = 1 + Math.floor(next() * 4);
		for (let i = 0; i < count; i++) {
			const comma = i < count - 1 ? "," : "";
			if (depth < 5 && next() < 0.45) {
				lines.push(`${indent}"${pick(WORDS)}": {`);
				object(depth + 1, `${indent}  `);
				lines.push(`${indent}}${comma}`);
			} else {
				const long = next() < 0.3
					? Array.from({length: 4 + Math.floor(next() * 12)}, () => pick(WORDS),
					).join(" ")
					: pick(WORDS);
				lines.push(`${indent}"${pick(WORDS)}": "${long}"${comma}`);
			}
		}
	};
	lines.push("{");
	object(1, "  ");
	lines.push("}");
	return lines.join("\n");
}

const SIZES = [[36, 12], [24, 8], [50, 20], [30, 6]];

const KEYS = [
	"j",
	"k",
	"j",
	"k",
	"gj",
	"gk",
	"5j",
	"5k",
	"zc",
	"zo",
	"za",
	"zM",
	"zR",
	"zj",
	"zk",
	"zC",
	"zO",
	"<C-e>",
	"<C-y>",
	"<C-d>",
	"<C-u>",
	"<C-f>",
	"<C-b>",
	"G",
	"gg",
	"H",
	"M",
	"L",
	"zt",
	"zz",
	"zb",
	"}",
	"{",
	"w",
	"b",
	"$",
	"0",
	"dd",
	"p",
	"u",
	"<C-r>",
	"x",
	"J",
	"oab<Esc>",
	"O\"c\": {<Esc>",
];

function check(editor: Editor): void {
	const height = editor.window.height;
	const last = editor.buffer.last;
	const rows = Screen.screenRows(editor);
	assert.equal(rows.length, height, "the screen is full");
	assert.equal(
		rows[0].line,
		editor.window.top,
		"the screen starts at the top line",
	);
	for (let i = 1; i < rows.length; i++) {
		const [a, b] = [rows[i - 1], rows[i]];
		if (a.line > last) {
			assert.equal(b.line, a.line + 1, "rows past the end count up");
		} else if (a.part + 1 < Screen.lineHeight(editor, a.line)) {
			assert.deepEqual(
				[b.line, b.part],
				[a.line, a.part + 1],
				"a wrapped line goes on to its next part",
			);
		} else {
			assert.deepEqual(
				[b.line, b.part],
				[Folding.nextRow(editor.buffer, a.line), 0],
				"the next line follows a finished one",
			);
		}
	}
	for (const row of rows) {
		if (row.line <= last) {
			const fold = editor.buffer.folds.closedAt(row.line);
			assert.ok(
				!fold || row.line <= fold.from + 1,
				`line ${row.line} shows though a fold hides it`,
			);
		}
	}
	const cursor = editor.window.cursor.line;
	assert.ok(cursor >= 0 && cursor <= last, "the cursor is in the file");
	const fold = editor.buffer.folds.closedAt(cursor);
	assert.ok(
		!fold || cursor <= fold.from + 1,
		"the cursor isn't hidden in a fold",
	);
	const row = Screen.cursorRow(editor);
	assert.ok(row >= 0 && row < height, `the cursor is on screen (row ${row})`);
	assert.equal(
		rows[row].line,
		cursor,
		"the cursor's row shows the cursor's line",
	);
	const margin = Math.min(3, Math.floor((height - 1) / 2));
	if (
		editor.window.top > 0 &&
		editor.window.skip === 0 &&
		row < margin &&
		rows[margin].line <= last
	) {
		const above = Screen.lineHeight(
			editor,
			Folding.rowStart(editor.buffer, editor.window.top - 1),
		);
		const part = Screen.partAt(editor, cursor, editor.window.cursor.col);
		const fits =
			row - part + above + Screen.lineHeight(editor, cursor) - 1 <= height - 1;
		assert.ok(
			!fits,
			`the cursor is on row ${row}, though the line above the screen would fit`,
		);
	}
	const {lines, skipped} = Screen.header(editor);
	assert.ok(
		row >= lines.length,
		`the header (${lines.length} rows) covers the cursor on row ${row}`,
	);
	const body = rows
		.slice(lines.length)
		.map((each) => each.line)
		.filter((line) => line <= last);
	for (const line of lines) {
		assert.ok(
			!body.includes(line),
			`line ${line} shows in the header and again below it`,
		);
		assert.ok(
			line < (body[0] ?? Infinity),
			`header line ${line} isn't above the first line below the header`,
		);
	}
	for (let i = 1; i < lines.length; i++) {
		assert.ok(lines[i] > lines[i - 1], "header lines go down the file");
	}
	if (lines.length) {
		const first = rows[lines.length].line;
		const all = editor.buffer.parsed.contextRanges(first);
		const onward = all.filter((block) => block.end > first).length;
		const count = lines.length + skipped;
		assert.equal(lines[0], all[0].from, "the header keeps the outermost block");
		assert.ok(
			count >= onward && count <= all.length,
			"the header counts the blocks around the first line below it",
		);
		assert.ok(
			!skipped || count === all.length,
			"a header that skips blocks counts every block around the first line below it",
		);
	}
}

for (const wrap of [true, false]) {
	test(`the screen, the header, and the cursor agree after random keys (${wrap ? "wrap" : "nowrap"})`, () => {
		for (let seed = 1; seed <= Number(process.env.SEEDS ?? 150); seed++) {
			const next = random(seed);
			const editor = new Editor(host);
			Screen.setSize(
				editor,
				SIZES[seed % SIZES.length][0],
				SIZES[seed % SIZES.length][1],
			);
			editor.load(json(next));
			editor.feedKeys(`:set ft=json<CR>:set ${wrap ? "" : "no"}wrap<CR>`);
			const keys: string[] = [];
			for (let step = 0; step < 80; step++) {
				const key = KEYS[Math.floor(next() * KEYS.length)];
				keys.push(key);
				editor.feedKeys(key);
				try {
					check(editor);
				} catch (error) {
					(error as Error).message += `\nseed ${seed}, keys ${keys.join(" ")}`;
					throw error;
				}
			}
		}
	});
}

test("a wrapped line above nested blocks doesn't make the header repeat lines shown below it", () => {
	const editor = new Editor(host);
	Screen.setSize(editor, 40, 12);
	const long = `  "name": "${"a long description that wraps ".repeat(4)}",`;
	const inner = Array.from({length: 30}, (_, i) => `      "k${i}": ${i},`);
	editor.load(
		[
			"{",
			long,
			long,
			"  \"poop\": {",
			"    \"poop\": {",
			...inner,
			"      \"end\": 0",
			"    }",
			"  }",
			"}",
		].join("\n"),
	);
	editor.feedKeys(":set ft=json<CR>6G");
	for (let i = 0; i < 6; i++) {
		editor.feedKeys("k");
		const {lines} = Screen.header(editor);
		const below = Screen.screenRows(editor)
			.slice(lines.length)
			.map((row) => row.line);
		assert.ok(
			lines.every((line) => !below.includes(line)),
			`after ${i + 1} k: header ${lines} repeats a line below it`,
		);
	}
});

test("a word too long for a row is cut after its indent, not sent to the next row", () => {
	// Words are kept whole where they fit.
	assert.deepEqual(wrapText("one two three four", 10, 2), [0, 8]);
	// The indent isn't left on a row of its own.
	assert.deepEqual(wrapText(`\t\t${"x".repeat(20)} yy`, 12, 2), [0, 10, 22]);
	// Without words kept whole, a row is cut at the edge.
	assert.deepEqual(wrapText("one two three four", 10, 2, 0, false), [0, 10]);
});

test("a wrapped line's rows start past its indent, in code a step further, and under a list item's text in writing", () => {
	const files: Record<string, string> = {
		"x.ts": `    call(${"a, ".repeat(20)}end);\n`,
		"n.md": `- ${"word ".repeat(12)}\nplain ${"word ".repeat(12)}\n`,
	};
	const editor = new Editor({
		...host,
		read: (path) => files[path],
		exists: (path) => path in files,
	});
	Screen.setSize(editor, 44, 10);
	editor.open("x.ts");
	const width = Screen.textWidth(editor);
	// Four columns of indent, and four for the step, as the file indents.
	assert.equal(Screen.wrapLead(editor, 0), 8);
	const starts = Screen.wrapStarts(editor, 0);
	assert.ok(starts.length > 1);
	assert.ok(starts[2] - starts[1] <= width - 8);
	// gk goes straight up from the wrapped row, its lead counted.
	editor.window.cursor = {line: 0, col: starts[1] + 1};
	editor.feedKeys("gk");
	assert.equal(editor.window.cursor.col, 9);
	editor.open("n.md");
	assert.equal(Screen.wrapLead(editor, 0), 2);
	assert.equal(Screen.wrapLead(editor, 1), 0);
});
