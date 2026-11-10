import assert from "node:assert/strict";
import {test} from "node:test";

import {Editor, type Host} from "../src/editor.ts";
import {fuzzyMatch, matchWords, Picker} from "../src/picker.ts";

const items = ["src/editor.ts", "src/view.ts", "tests/editor.test.ts", "README.md"].map((path) => ({label: path, path}));

test("fuzzyMatch finds letters in order and rejects the rest", () => {
	assert.ok(fuzzyMatch("edt", "src/editor.ts"));
	assert.equal(fuzzyMatch("xyz", "src/editor.ts"), undefined);
	assert.equal(fuzzyMatch("tde", "editor"), undefined);
	assert.deepEqual(fuzzyMatch("", "a"), {score: 0, positions: []});
});

test("capital letters match exactly", () => {
	assert.ok(fuzzyMatch("rm", "README.md"));
	assert.equal(fuzzyMatch("Rm", "readme.md"), undefined);
});

test("a match at a word start or file name ranks first", () => {
	const picker = new Picker("Files", items);
	picker.insert("view");
	assert.equal(picker.current?.path, "src/view.ts");
	const names = new Picker("Files", ["a/view/other.ts", "b/view.ts"].map((label) => ({label})));
	names.insert("view");
	assert.equal(names.current?.label, "b/view.ts");
});

test("words match in any order, each one fuzzy", () => {
	const picker = new Picker("Files", items);
	picker.insert("editor src");
	assert.deepEqual(picker.matches.map((match) => match.item.path), ["src/editor.ts"]);
	picker.insert(" zzz");
	assert.equal(picker.matches.length, 0);
});

test("the letters are matched where they fit best, not where they first appear", () => {
	assert.deepEqual(fuzzyMatch("ts", "src/editor.test.ts")?.positions, [16, 17]);
	assert.deepEqual(fuzzyMatch("view", "src/views/view.ts")?.positions, [10, 11, 12, 13]);
});

test("recent files come first, the current file last, and recency breaks ties", () => {
	const files = new Map([["a.ts", ""], ["b.ts", ""], ["c.ts", ""], ["d.ts", ""]]);
	const dim = new Editor({
		read: (path) => files.get(path),
		write: () => {},
		exists: (path) => files.has(path),
		quit: () => {},
		listFiles: () => [...files.keys()],
		cwd: () => "/p",
	});
	dim.open("c.ts");
	dim.open("b.ts");
	dim.feedKeys(" f");
	assert.deepEqual(dim.picker?.matches.map((match) => match.item.path), ["c.ts", "a.ts", "d.ts", "b.ts"]);
	dim.feedKeys("ts");
	assert.equal(dim.picker?.current?.path, "c.ts");
	assert.equal(dim.picker?.matches.at(-1)?.item.path, "b.ts");
});

test("keys edit the query and move the selection", () => {
	const picker = new Picker("Files", items);
	assert.equal(picker.matches.length, 4);
	picker.key("<C-n>");
	assert.equal(picker.selected, 1);
	picker.key("<C-p>");
	picker.key("<C-p>");
	assert.equal(picker.selected, 3);
	picker.key("e");
	picker.key("d");
	assert.equal(picker.query, "ed");
	assert.equal(picker.selected, 0);
	picker.key("<BS>");
	assert.equal(picker.query, "e");
	picker.key("<C-u>");
	assert.equal(picker.query, "");
	assert.equal(picker.key("<Esc>"), "close");
	assert.equal(picker.key("<CR>"), "pick");
	picker.insert("zzzz");
	assert.equal(picker.key("<CR>"), undefined);
});

function editor(): Editor {
	const files = new Map([["a.ts", "one\ntwo\n"], ["b.ts", "x\ny\n"]]);
	const host: Host = {
		read: (path) => files.get(path),
		write: (path, text) => void files.set(path, text),
		exists: (path) => files.has(path),
		quit: () => {},
		listFiles: () => [...files.keys()],
	};
	const result = new Editor(host);
	result.open("a.ts");
	return result;
}

test("<Space>f opens the finder and Enter opens the file", () => {
	const dim = editor();
	dim.feedKeys(" f");
	assert.equal(dim.picker?.title, "Files");
	dim.feedKeys("b<CR>");
	assert.equal(dim.picker, undefined);
	assert.equal(dim.filename, "b.ts");
	dim.feedKeys("<C-o>");
	assert.equal(dim.filename, "a.ts");
});

test("Esc closes the finder without moving, and keys don't reach the buffer", () => {
	const dim = editor();
	dim.feedKeys(":Files<CR>dd<Esc>");
	assert.equal(dim.picker, undefined);
	assert.equal(dim.filename, "a.ts");
	assert.equal(dim.lines.length, 2);
});

test("with nohidden, the finder keeps unsaved changes safe", () => {
	const dim = editor();
	dim.feedKeys(":set nohidden<CR>x f");
	dim.feedKeys("b<CR>");
	assert.equal(dim.filename, "a.ts");
	assert.equal(dim.message?.text.startsWith("E37"), true);
});

test("space still moves after an operator", () => {
	const dim = editor();
	dim.feedKeys("d ");
	assert.equal(dim.lines[0], "ne");
});

test("clicking selects and a double-click opens", () => {
	const dim = editor();
	dim.feedKeys(" f");
	dim.clickPicker(0, 1);
	assert.equal(dim.picker?.current?.path, "b.ts");
	dim.clickPicker(1, 1);
	dim.clickPicker(0, 2);
	assert.equal(dim.picker, undefined);
	assert.equal(dim.filename, "b.ts");
});

test("an image never replaces the file, and any key closes it", () => {
	const dim = editor();
	dim.host.imageData = () => "data:image/png;base64,";
	dim.feedKeys("x:e pic.png<CR>");
	assert.equal(dim.viewing, "pic.png");
	assert.equal(dim.filename, "a.ts");
	assert.equal(dim.lines[0], "ne");
	dim.feedKeys("x");
	assert.equal(dim.viewing, undefined);
	assert.equal(dim.lines[0], "ne");
});

test("each word uses its own letters", () => {
	assert.equal(matchWords("internal painter", "types/internal.d.ts"), undefined);
	const picker = new Picker("Files", ["website/pagefind/types/internal.d.ts", "src/internal/painter.ts"].map((label) => ({label})));
	picker.insert("internal painter");
	assert.equal(picker.current?.label, "src/internal/painter.ts");
});

test("a tree finder groups matches under their folders, the best folder first, and moves in that order", () => {
	const labels = ["README.md", "src/view.ts", "src/editor.ts", "tests/editor.test.ts", "src/lib/deep/tree.ts"];
	const picker = new Picker("Files", labels.map((label) => ({label, path: label})), true);
	const shown = (): string[] => picker.rows.map((row) => `${"  ".repeat(row.depth)}${row.name}`);
	assert.deepEqual(shown(), ["README.md", "src/", "  view.ts", "  editor.ts", "  lib/deep/", "    tree.ts", "tests/", "  editor.test.ts"]);
	picker.insert("edit");
	assert.deepEqual(shown(), ["src/", "  editor.ts", "tests/", "  editor.test.ts"]);
	assert.equal(picker.current?.label, "src/editor.ts");
	picker.key("<Down>");
	assert.equal(picker.current?.label, "tests/editor.test.ts");
	picker.key("<C-u>");
	picker.insert("tree");
	assert.deepEqual(shown(), ["src/lib/deep/", "  tree.ts"]);
	assert.deepEqual(picker.rows.map((row) => row.from), [0, 13]);
});

test("<C-l> leaves the file finder open and goes to the file, and <C-w>h comes back to the search", () => {
	const dim = editor();
	dim.setSize(80, 23);
	dim.feedKeys(" fb<C-l>");
	assert.equal(dim.picker?.query, "b");
	assert.equal(dim.pickerFocused, false);
	dim.feedKeys("dd");
	assert.deepEqual(dim.lines, ["two"]);
	dim.feedKeys("<C-w>h");
	assert.equal(dim.pickerFocused, true);
	dim.feedKeys("<CR>");
	assert.equal(dim.filename, "b.ts");
	assert.equal(dim.picker, undefined);
});
