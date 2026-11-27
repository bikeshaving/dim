import assert from "node:assert/strict";
import {test} from "node:test";

import * as Buffers from "../src/buffers.ts";
import {Editor, type Host} from "../src/editor.ts";
import type {LocationKind, TextEdit} from "../src/lsp.ts";
import * as Screen from "../src/screen.ts";

const settle = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

function editor(): {
	dim: Editor;
	kinds: Array<LocationKind | undefined>;
	started: string[];
	formats: unknown[];
} {
	const files: Record<string, string> = {
		"a.ts": "const old = 1;\nold;\n",
		"b.ts": "import {old} from './a';\n",
		"notes.txt": "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen\n",
	};
	const kinds: Array<LocationKind | undefined> = [];
	const started: string[] = [];
	const formats: unknown[] = [];
	const word = (from: number, text: string): TextEdit => ({
		line: 0,
		col: from,
		endLine: 0,
		endCol: from + 3,
		text,
	});
	const host: Host = {
		read: (path) => files[path],
		write: (path, text) => {
			files[path] = text;
		},
		exists: (path) => path in files,
		quit: () => {},
		cwd: () => "/p",
		hasLanguageServer: (path) => path.endsWith(".ts"),
		startLanguageServer: (path) => {
			started.push(path);
		},
		definition: async (_path, _text, _line, _col, kind) => {
			kinds.push(kind);
			return [{path: "a.ts", line: 1, col: 0}];
		},
		rename: async (_path, _text, _line, _col, name) => [
			{
				path: "a.ts",
				edits: [
					word(6, name),
					{line: 1, col: 0, endLine: 1, endCol: 3, text: name},
				],
			},
			{path: "b.ts", edits: [word(8, name)]},
		],
		format: async (_path, _text, lines, options) => {
			formats.push([lines, options]);
			return [{line: 0, col: 0, endLine: 0, endCol: 0, text: "// tidy\n"}];
		},
		codeActions: async () => [
			{
				title: "Add a comment",
				preferred: false,
				run: async () => [
					{
						path: "a.ts",
						edits: [{line: 0, col: 0, endLine: 0, endCol: 0, text: "// c\n"}],
					},
				],
			},
			{
				title: "Fix it",
				preferred: true,
				run: async () => [{path: "a.ts", edits: [word(6, "fix")]}],
			},
		],
	};
	const dim = new Editor(host);
	Screen.setSize(dim, 80, 23);
	dim.open("a.ts");
	return {dim, kinds, started, formats};
}

test("opening a file starts its language server", () => {
	const {dim, started} = editor();
	dim.feedKeys(":e b.ts<CR><C-^>");
	assert.deepEqual(started, ["a.ts", "b.ts", "a.ts"]);
});

test("gD, gy, and gi ask for the declaration, the type, and the implementation", async () => {
	const {dim, kinds} = editor();
	for (const keys of ["gd", "gD", "gy", "gi"]) {
		dim.feedKeys(`gg${keys}`);
		await settle();
		assert.equal(dim.window.cursor.line, 1);
	}
	assert.deepEqual(kinds, [
		"definition",
		"declaration",
		"typeDefinition",
		"implementation",
	]);
});

test("cr asks for a new name, then renames in this file and in others, which stay unsaved", async () => {
	const {dim} = editor();
	dim.feedKeys("wcr");
	assert.equal(dim.mode, "cmdline");
	assert.equal(dim.command.line?.text, "rename old");
	dim.feedKeys("<C-w>fresh<CR>");
	await settle();
	assert.deepEqual(dim.buffer.lines, ["const fresh = 1;", "fresh;"]);
	assert.match(dim.ui.message?.text ?? "", /Renamed 3 places in 2 files/);
	const b = Buffers.bufferList(dim).find((buffer) => buffer.name === "b.ts");
	assert.equal(b?.modified, true);
	dim.feedKeys(":b b.ts<CR>");
	assert.deepEqual(dim.buffer.lines, ["import {fresh} from './a';"]);
	dim.feedKeys("u");
	assert.deepEqual(dim.buffer.lines, ["import {old} from './a';"]);
	dim.feedKeys("<C-^>u");
	assert.deepEqual(dim.buffer.lines, ["const old = 1;", "old;"]);
});

test("ga lists fixes, the server's preferred one first, and applies the one you pick", async () => {
	const {dim} = editor();
	dim.feedKeys("ga");
	await settle();
	assert.deepEqual(dim.ui.picker?.matches.map((match) => match.item.label), [
		"Fix it",
		"Add a comment",
	]);
	dim.feedKeys("<CR>");
	await settle();
	assert.equal(dim.buffer.lines[0], "const fix = 1;");
});

test("gq formats with the server when there is one, and wraps text when there isn't", async () => {
	const {dim, formats} = editor();
	dim.feedKeys("gqj");
	await settle();
	assert.deepEqual(dim.buffer.lines, ["// tidy", "const old = 1;", "old;"]);
	dim.feedKeys(":format<CR>");
	await settle();
	assert.deepEqual(formats.map((each) => (each as unknown[])[0]), [
		[0, 1],
		undefined,
	]);
	dim.feedKeys(":e notes.txt<CR>gqq");
	assert.deepEqual(dim.buffer.lines, [
		"one two three four five six seven eight nine ten eleven twelve thirteen",
		"fourteen fifteen sixteen",
	]);
	dim.feedKeys(":format<CR>");
	assert.match(dim.ui.message?.text ?? "", /No language server/);
});
