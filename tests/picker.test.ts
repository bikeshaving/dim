import assert from "node:assert/strict";
import {test} from "node:test";

import {Editor, type Host} from "../src/editor.ts";
import {fuzzyMatch, matchWords, Picker} from "../src/picker.ts";

const items = [
	"src/editor.ts",
	"src/view.ts",
	"tests/editor.test.ts",
	"README.md",
].map((path) => ({label: path, path}));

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
	const names = new Picker(
		"Files",
		["a/view/other.ts", "b/view.ts"].map((label) => ({label})),
	);
	names.insert("view");
	assert.equal(names.current?.label, "b/view.ts");
});

test("words match in any order, each one fuzzy", () => {
	const picker = new Picker("Files", items);
	picker.insert("editor src");
	assert.deepEqual(picker.matches.map((match) => match.item.path), [
		"src/editor.ts",
	]);
	picker.insert(" zzz");
	assert.equal(picker.matches.length, 0);
});

test("the letters are matched where they fit best, not where they first appear", () => {
	assert.deepEqual(fuzzyMatch("ts", "src/editor.test.ts")?.positions, [16, 17]);
	assert.deepEqual(fuzzyMatch("view", "src/views/view.ts")?.positions, [
		10,
		11,
		12,
		13,
	]);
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
		write(path, text) {
			files.set(path, text);
		},
		exists: (path) => files.has(path),
		quit: () => {},
		listFiles: () => [...files.keys()],
	};
	const result = new Editor(host);
	result.open("a.ts");
	return result;
}

test("space still moves after an operator", () => {
	const dim = editor();
	dim.feedKeys("d ");
	assert.equal(dim.buffer.lines[0], "ne");
});

test("an image never replaces the file, and any key closes it", () => {
	const dim = editor();
	dim.host.imageData = () => "data:image/png;base64,";
	dim.feedKeys("x:e pic.png<CR>");
	assert.equal(dim.ui.viewing, "pic.png");
	assert.equal(dim.buffer.filename, "a.ts");
	assert.equal(dim.buffer.lines[0], "ne");
	dim.feedKeys("x");
	assert.equal(dim.ui.viewing, undefined);
	assert.equal(dim.buffer.lines[0], "ne");
});

test("each word uses its own letters", () => {
	assert.equal(
		matchWords("internal painter", "types/internal.d.ts"),
		undefined,
	);
	const picker = new Picker(
		"Files",
		["website/pagefind/types/internal.d.ts", "src/internal/painter.ts"].map(
			(label) => ({label}),
		),
	);
	picker.insert("internal painter");
	assert.equal(picker.current?.label, "src/internal/painter.ts");
});

test("a list shows only the lines that hold what's typed, when any do; a finder of paths is fuzzy", () => {
	const listed = [
		"src/tree.ts",
		"tests/editor.test.ts",
		"tests/buffers.test.ts",
	]
		.map((path) => ({label: path, path}));
	const list = new Picker("review", listed, true);
	list.exact = true;
	list.setQuery("tre");
	assert.deepEqual(list.matches.map((match) => match.item.label), [
		"src/tree.ts",
	]);
	// With nothing that holds it, what matches loosely shows.
	list.setQuery("edts");
	assert.deepEqual(list.matches.map((match) => match.item.label), [
		"tests/editor.test.ts",
	]);
	const finder = new Picker("files", listed, true);
	finder.setQuery("tre");
	assert.ok(finder.matches.length > 1);
});
