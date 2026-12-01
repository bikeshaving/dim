import assert from "node:assert/strict";
import {test} from "node:test";

import {ModuleGraph, parseModule, resolveImport} from "../src/deps.ts";
import {Editor, type Host} from "../src/editor.ts";

const FILES: Record<string, string> = {
	"src/main.ts": [
		'import {Editor, type Mode as M} from "./editor.ts";',
		'import * as text from "./text.js";',
		'import {join} from "node:path";',
		"const editor: Editor = new Editor();",
		"let mode: M = editor.mode;",
		"text.width(join(mode));",
	].join("\n"),
	"src/editor.ts": 'import {width} from "./text";\nimport "./main.ts";\nexport class Editor {}\nexport type Mode = string;\nwidth;',
	"src/text.ts": "export function width() {}",
	"README.md": "# Dim",
};

function host(): Host {
	return {
		read: (path) => FILES[path],
		write() {},
		exists: (path) => path in FILES,
		quit() {},
		cwd: () => "/work",
		list: () => [],
		listFiles: () => Object.keys(FILES),
	};
}

const shown = (dim: Editor): string[] => dim.sidebar.tree!.rows.flatMap((row) =>
	(row.kind === "node" ? [dim.sidebar.tree!.rowText(row).text] : []));

test("a module's imports are read with their names and where each is used", () => {
	const module = parseModule(
		"a.tsx",
		[
			'import a, {b as c, type D} from "./x";',
			'export {f, g as h} from "./re";',
			'export * from "./all";',
			'const later = await import("./dyn"), old = require("./req");',
			"const o = {c, key: a.c}; // c",
			"let d: D = <a.b c={c} />;",
		].join("\n"),
	);
	assert.deepEqual(
		module.imports.map((each) => [
			each.spec,
			each.names.map((name) => `${name.name}:${name.local ?? ""}`).join(" "),
		]),
		[
			["./x", "default:a b:c D:D"],
			["./re", "f: g:"],
			["./all", "*:"],
			["./dyn", ""],
			["./req", ""],
		],
	);
	assert.deepEqual(module.uses.get("c"), [
		{line: 4, col: 11},
		{line: 5, col: 19},
	]);
	assert.deepEqual(module.uses.get("a"), [
		{line: 4, col: 19},
		{line: 5, col: 12},
	]);
	assert.deepEqual(module.uses.get("D"), [{line: 5, col: 7}]);
});

test("an import finds its file by trying endings, a compiled name's source, and an index", () => {
	const files = new Set(["a/b.ts", "a/c/index.tsx", "a/d.js", "a/e.tsx"]);
	const found = (spec: string): string | undefined =>
		resolveImport({
			read: () => "",
			exists: (path) => files.has(path) || path === "a/c",
			isDirectory: (path) => path === "a/c",
		}, "a/from.ts", spec);
	assert.equal(found("./b"), "a/b.ts");
	assert.equal(found("./b.js"), "a/b.ts");
	assert.equal(found("./c"), "a/c/index.tsx");
	assert.equal(found("./d.js"), "a/d.js");
	assert.equal(found("./e.jsx"), "a/e.tsx");
	assert.equal(found("../a/b.ts"), "a/b.ts");
	assert.equal(found("react"), undefined);
	assert.equal(found("./missing"), undefined);
});

test("the graph knows who imports a file", () => {
	const graph = new ModuleGraph(host());
	assert.deepEqual(
		graph.imports("src/main.ts").map((edge) => edge.to ?? edge.spec),
		["src/editor.ts", "src/text.ts", "node:path"],
	);
	assert.deepEqual(graph.importers("src/text.ts").map((edge) => edge.from), [
		"src/main.ts",
		"src/editor.ts",
	]);
});

test(":deps shows what a file imports, and each row opens to names, then to the lines that use them", () => {
	const editor = new Editor(host());
	editor.open("src/main.ts");
	editor.feedKeys(":deps<CR>");
	assert.equal(editor.layout.focus, "tree");
	assert.equal(editor.sidebar.tree?.field, ":deps src/main.ts");
	assert.deepEqual(shown(editor), [
		"▾ src/main.ts",
		"  ▸ src/editor.ts  Editor, Mode as M",
		"  ▸ src/text.ts  * as text",
		"  ▸ node:path  join",
	]);
	editor.feedKeys("j<CR>");
	assert.deepEqual(shown(editor).slice(1, 6), [
		"  ▾ src/editor.ts  Editor, Mode as M",
		"    ▸ Editor  2",
		"    ▸ Mode as M  1",
		"    ▸ src/text.ts  width",
		"    ▸ src/main.ts  (cycle)",
	]);
	editor.feedKeys("j<CR>");
	assert.deepEqual(shown(editor).slice(2, 5), [
		"    ▾ Editor  2",
		"        4  const editor: Editor = new Editor();",
		"        4  const editor: Editor = new Editor();",
	]);
	editor.feedKeys("jj<CR>");
	assert.equal(editor.layout.focus, "editor");
	assert.deepEqual(editor.window.cursor, {line: 3, col: 27});
	// The list is still there, and x closes the row above.
	editor.feedKeys("<C-w>hx");
	assert.equal(shown(editor)[2], "    ▸ Editor  2");
});

test("go on a file in :deps opens it, and a cycle goes no further", () => {
	const editor = new Editor(host());
	editor.open("src/main.ts");
	editor.feedKeys(":deps<CR>j<CR>jjjj<CR>");
	assert.deepEqual(shown(editor).slice(5), [
		"    ▾ src/main.ts  (cycle)",
		"  ▸ src/text.ts  * as text",
		"  ▸ node:path  join",
	]);
	editor.feedKeys("kgo");
	assert.equal(editor.buffer.filename, "src/text.ts");
	assert.equal(editor.layout.focus, "tree");
});

test(":dependents shows who imports a file, and takes a name", () => {
	const editor = new Editor(host());
	editor.open("src/main.ts");
	editor.feedKeys(":dependents src/text.ts<CR>");
	assert.deepEqual(shown(editor), [
		"▾ src/text.ts",
		"  ▸ src/main.ts  * as text",
		"  ▸ src/editor.ts  width",
	]);
	editor.feedKeys("jj<CR>");
	assert.deepEqual(shown(editor).slice(2), [
		"  ▾ src/editor.ts  width",
		"    ▸ width  1",
		"    ▸ src/main.ts  Editor, Mode as M",
	]);
	editor.feedKeys(":deps README.md<CR>");
	assert.match(
		editor.ui.message?.text ?? "",
		/^Imports are only read in JavaScript and TypeScript files: README.md/,
	);
	editor.feedKeys(":deps %<CR>");
	assert.equal(editor.sidebar.tree?.field, ":deps src/main.ts");
});
