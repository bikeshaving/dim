import assert from "node:assert/strict";
import {test} from "node:test";

import {Editor, type Host} from "../src/editor.ts";
import type {Entry} from "../src/tree.ts";

const FILES: Record<string, string> = {
	"/p/README.md": "# Hi\n",
	"/p/src/main.ts": "main\n",
	"/p/src/util/a.ts": "a\n",
	"/p/.env": "SECRET=1\n",
	"/p/package.json": "{}\n",
};

function host(): Host & {files: Map<string, string>} {
	const files = new Map(Object.entries(FILES));
	const dirs = new Set<string>(["/", "/p"]);
	for (const path of files.keys()) {
		const parts = path.split("/");
		for (let i = 2; i < parts.length; i++) {
			dirs.add(parts.slice(0, i).join("/"));
		}
	}
	return {
		files,
		read: (path) => files.get(path.startsWith("/") ? path : `/p/${path}`),
		write: (path, text) => {
			files.set(path.startsWith("/") ? path : `/p/${path}`, text);
		},
		exists: (path) => files.has(path),
		quit: () => {},
		cwd: () => "/p",
		isDirectory: (path) => dirs.has(path.startsWith("/") ? path : `/p/${path}`.replace(/\/$/, "")),
		list(path) {
			if (!dirs.has(path)) {
				throw new Error("ENOENT");
			}
			const names = new Map<string, Entry>();
			for (const name of [...files.keys(), ...dirs]) {
				if (name.startsWith(path === "/" ? "/" : `${path}/`) && name !== path) {
					const rest = name.slice(path === "/" ? 1 : path.length + 1);
					const [first] = rest.split("/");
					names.set(first, {name: first, directory: rest.includes("/") || dirs.has(`${path}/${first}`)});
				}
			}
			return [...names.values()];
		},
	};
}

function labels(editor: Editor): string[] {
	return editor.tree!.rows.flatMap((row) =>
		row.kind === "node" ? [`${"  ".repeat(row.node.depth)}${row.node.name}${row.node.directory ? "/" : ""}`] : [],
	);
}

test("the tree lists folders first and hides dotfiles", () => {
	const editor = new Editor(host());
	editor.feedKeys(":Tree<CR>");
	assert.equal(editor.treeOpen, true);
	assert.equal(editor.focus, "tree");
	assert.deepEqual(labels(editor), ["src/", "package.json", "README.md"]);
	editor.feedKeys("I");
	assert.deepEqual(labels(editor), ["src/", ".env", "package.json", "README.md"]);
});

test("o opens folders and files", () => {
	const editor = new Editor(host());
	editor.feedKeys(":Tree<CR>");
	assert.equal(editor.tree!.selected()?.name, "src");
	editor.feedKeys("o");
	assert.deepEqual(labels(editor), ["src/", "  util/", "  main.ts", "package.json", "README.md"]);
	editor.feedKeys("jjo");
	assert.equal(editor.filename, "src/main.ts");
	assert.deepEqual(editor.lines, ["main"]);
	assert.equal(editor.focus, "editor");
	editor.feedKeys("<C-w>w");
	assert.equal(editor.focus, "tree");
	editor.feedKeys("x");
	assert.deepEqual(labels(editor), ["src/", "package.json", "README.md"]);
	assert.equal(editor.tree!.selected()?.name, "src");
});

test("go previews, O opens everything, X closes everything", () => {
	const editor = new Editor(host());
	editor.feedKeys(":Tree<CR>O");
	assert.deepEqual(labels(editor), ["src/", "  util/", "    a.ts", "  main.ts", "package.json", "README.md"]);
	editor.feedKeys("jjgo");
	assert.equal(editor.filename, "src/util/a.ts");
	assert.equal(editor.focus, "tree");
	editor.feedKeys("PjX");
	assert.deepEqual(labels(editor), ["src/", "package.json", "README.md"]);
});

test("with nohidden, a modified buffer isn't replaced", () => {
	const editor = new Editor(host());
	editor.open("README.md");
	editor.feedKeys(":set nohidden<CR>x:Tree<CR>jo");
	assert.equal(editor.filename, "README.md");
	assert.equal(editor.message?.text, "E37: No write since last change (add ! to override)");
});

test("C, u and the up row change the root", () => {
	const editor = new Editor(host());
	editor.feedKeys(":Tree<CR>C");
	assert.equal(editor.tree!.root, "/p/src");
	editor.feedKeys("u");
	assert.equal(editor.tree!.root, "/p");
	assert.equal(editor.tree!.selected()?.name, "src");
	editor.feedKeys("Pko");
	assert.equal(editor.tree!.root, "/");
});

test("p, K and J move around the tree", () => {
	const editor = new Editor(host());
	editor.feedKeys(":Tree<CR>ojJ");
	assert.equal(editor.tree!.selected()?.name, "main.ts");
	editor.feedKeys("K");
	assert.equal(editor.tree!.selected()?.name, "util");
	editor.feedKeys("p");
	assert.equal(editor.tree!.selected()?.name, "src");
});

test("TreeFind reveals the current file", () => {
	const editor = new Editor(host());
	editor.open("src/util/a.ts");
	editor.feedKeys(":TreeFind<CR>");
	assert.equal(editor.tree!.selected()?.path, "/p/src/util/a.ts");
});

test("toggling, closing and quitting the tree", () => {
	const editor = new Editor(host());
	editor.feedKeys(":TreeToggle<CR>");
	assert.equal(editor.treeOpen, true);
	editor.feedKeys(":q<CR>");
	assert.equal(editor.treeOpen, false);
	editor.feedKeys(":TreeToggle<CR>q");
	assert.equal(editor.treeOpen, false);
	editor.feedKeys(":e src<CR>");
	assert.equal(editor.treeOpen, true);
	assert.equal(editor.tree!.root, "/p/src");
});

test("double-clicking a file opens it", () => {
	const editor = new Editor(host());
	editor.feedKeys(":Tree<CR>");
	const row = editor.tree!.rows.findIndex((r) => r.kind === "node" && r.node.name === "README.md");
	editor.clickTree(row, 3, 2);
	assert.equal(editor.filename, "README.md");
});

test("Ctrl-n toggles the tree from the file and from the tree", () => {
	const editor = new Editor(host());
	editor.feedKeys("<C-n>");
	assert.equal(editor.treeOpen, true);
	assert.equal(editor.focus, "tree");
	editor.feedKeys("o<C-n>");
	assert.equal(editor.treeOpen, false);
	assert.equal(editor.focus, "editor");
	editor.feedKeys("<C-n>");
	assert.deepEqual(labels(editor), ["src/", "  util/", "  main.ts", "package.json", "README.md"]);
	editor.feedKeys("<C-w>w<C-n>");
	assert.equal(editor.treeOpen, false);
});

test("Ctrl-n still moves down in visual mode", () => {
	const editor = new Editor(host());
	editor.setText("a\nb\nc");
	editor.feedKeys("V<C-n>d");
	assert.deepEqual(editor.lines, ["c"]);
});

test("/ searches names in the tree, and n and N repeat it", () => {
	const editor = new Editor(host());
	editor.feedKeys(":Tree<CR>O/\\.ts<CR>");
	assert.equal(editor.focus, "tree");
	assert.equal(editor.tree!.selected()?.name, "a.ts");
	editor.feedKeys("n");
	assert.equal(editor.tree!.selected()?.name, "main.ts");
	editor.feedKeys("n");
	assert.equal(editor.tree!.selected()?.name, "a.ts");
	assert.equal(editor.message?.text, "search hit BOTTOM, continuing at TOP");
	editor.feedKeys("N");
	assert.equal(editor.tree!.selected()?.name, "main.ts");
	editor.feedKeys("/^p<CR>");
	assert.equal(editor.tree!.selected()?.name, "package.json");
	editor.feedKeys("/nothing<CR>");
	assert.equal(editor.message?.text, "E486: Pattern not found: nothing");
	assert.equal(editor.tree!.selected()?.name, "package.json");
});

test("* finds the next row with the same name, and the pattern carries to the editor", () => {
	const editor = new Editor(host());
	editor.feedKeys(":Tree<CR>Gk*");
	assert.equal(editor.tree!.selected()?.name, "package.json");
	editor.feedKeys("/README<CR>o");
	assert.equal(editor.focus, "editor");
	editor.feedKeys("/Hi<CR>");
	assert.deepEqual(editor.cursor, {line: 0, col: 2});
	assert.equal(editor.lastSearch?.pattern, "Hi");
});

test("s opens a file beside the current one, and gi opens one below and stays in the tree", () => {
	const editor = new Editor(host());
	editor.open("package.json");
	editor.feedKeys(":Tree<CR>ojjgi");
	assert.equal(editor.windowCount, 2);
	assert.equal(editor.focus, "tree");
	assert.equal(editor.filename, "src/main.ts");
	editor.feedKeys("Gs");
	assert.equal(editor.windowCount, 3);
	assert.equal(editor.focus, "editor");
	assert.equal(editor.filename, "README.md");
	const files = editor.windowIds().map((id) => editor.withWindow(id, () => editor.filename));
	assert.deepEqual(files, ["README.md", "src/main.ts", "package.json"]);
});
