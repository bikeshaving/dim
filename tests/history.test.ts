import assert from "node:assert/strict";
import {test} from "node:test";

import {Editor, type Host} from "../src/editor.ts";
import {lineEdit, replay} from "../src/text.ts";

const host: Host = {
	read: () => undefined,
	write() {},
	exists: () => false,
	quit() {},
};

function edit(text: string, keys: string): Editor {
	const editor = new Editor(host);
	editor.load(text);
	editor.feedKeys(keys);
	return editor;
}

test("one vim change is one undo step", () => {
	assert.deepEqual(edit("abc def", "ccfoo<Esc>u").buffer.lines, ["abc def"]);
	assert.deepEqual(edit("abc def", "cwxy<Esc>wcwzz<Esc>u").buffer.lines, [
		"xy def",
	]);
	assert.deepEqual(edit("a", "3ofoo<Esc>u").buffer.lines, ["a"]);
	assert.deepEqual(edit("a\nb\nc", "qqA!<Esc>jq2@qu").buffer.lines, [
		"a!",
		"b!",
		"c",
	]);
	assert.deepEqual(edit("a b c", "x..uu").buffer.lines, [" b c"]);
});

test("an insert that changes nothing leaves the buffer unmodified", () => {
	const editor = edit("abc", "i<Esc>");
	assert.equal(editor.buffer.modified, false);
	assert.equal(editor.buffer.undoHistory.canUndo(), false);
	editor.feedKeys("ix<BS><Esc>");
	assert.equal(editor.buffer.modified, false);
});

test("undo returns to where the change was", () => {
	const editor = edit("one\ntwo\nthree\nfour", "jjdwgg");
	editor.feedKeys("u");
	assert.deepEqual(editor.window.cursor, {line: 2, col: 0});
	editor.feedKeys("G$<C-r>");
	assert.deepEqual(editor.buffer.lines, ["one", "two", "", "four"]);
	assert.equal(editor.window.cursor.line, 2);
});

test("modified follows undo and redo across a write", () => {
	const editor = edit("abc", "x");
	assert.equal(editor.buffer.modified, true);
	editor.feedKeys("u");
	assert.equal(editor.buffer.modified, false);
	editor.feedKeys("<C-r>");
	assert.equal(editor.buffer.modified, true);
});

test("lineEdit describes line changes as one text edit", () => {
	const cases: Array<[string[], string[]]> = [
		[["a"], ["a", "b"]],
		[["a", "b"], ["a"]],
		[["a", "b"], ["b"]],
		[["a", "b", "c"], ["a", "c"]],
		[["a", "b"], ["ab"]],
		[["ab"], ["a", "b"]],
		[[""], ["x"]],
		[["x"], [""]],
		[["a", "a", "a"], ["a", "a"]],
		[["foo", "bar", "baz"], ["foo", "BAR", "baz", "qux"]],
	];
	for (const [before, after] of cases) {
		const result = lineEdit(before, after);
		assert.ok(result, JSON.stringify([before, after]));
		assert.equal(result.apply(before.join("\n")), after.join("\n"));
		assert.equal(result.invert().apply(after.join("\n")), before.join("\n"));
	}
	assert.equal(lineEdit(["a", "b"], ["a", "b"]), undefined);
});

const KEYS = [
	"j",
	"k",
	"w",
	"b",
	"$",
	"0",
	"G",
	"gg",
	"x",
	"dd",
	"dw",
	"cwnew<Esc>",
	"ihi<Esc>",
	"Atail<Esc>",
	"oopen<Esc>",
	"Oabove<Esc>",
	"A<CR>  in<Esc>",
	"a<BS><BS><Esc>",
	"J",
	"p",
	"P",
	"yy",
	"u",
	"u",
	"<C-r>",
	".",
	"3x",
	"vjd",
	"Vjd",
	">>",
	"<<",
	"~",
	"rZ",
	":s/e/E/g<CR>",
	":%s/a/[a]/g<CR>",
	"2dd",
	"Rxy<Esc>",
	"i<CR><Esc>",
	"D",
	"C!<Esc>",
	"S<Esc>",
	"xp",
	"ddp",
	"<C-a>",
	"guu",
	"gUiw",
];

test("replaying the edit log rebuilds the text, and undoing everything restores it", () => {
	for (let seed = 1; seed <= 40; seed++) {
		let state = seed;
		const random = () => ((state = (state * 1103515245 + 12345) % 2147483648) /
			2147483648);
		const editor = new Editor(host);
		editor.load("alpha beta 1\n\tgamma delta\n\nepsilon zeta 42\neta theta");
		const sequence: string[] = [];
		for (let i = 0; i < 80; i++) {
			const key = KEYS[Math.floor(random() * KEYS.length)];
			sequence.push(key);
			editor.feedKeys(key);
			assert.equal(
				replay(editor.buffer.initialText, editor.buffer.editLog),
				editor.buffer.lines.join("\n"),
				`seed ${seed} after ${JSON.stringify(sequence)}`,
			);
		}
		editor.feedKeys("<Esc>");
		while (editor.buffer.undoHistory.canUndo()) {
			editor.feedKeys("u");
		}
		assert.equal(
			editor.buffer.lines.join("\n"),
			editor.buffer.initialText,
			`seed ${seed} undo all`,
		);
		assert.equal(editor.buffer.modified, false, `seed ${seed} modified`);
	}
});
