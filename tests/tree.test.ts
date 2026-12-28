import assert from "node:assert/strict";
import {test} from "node:test";

import {Editor, type Host} from "../src/editor.ts";
import * as Sidebar from "../src/sidebar.ts";
import * as Tabs from "../src/tabs.ts";
import type {Entry} from "../src/tree.ts";
import * as Windows from "../src/windows.ts";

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
		listFiles: () =>
			[...files.keys()]
				.filter((path) => !path.includes("/."))
				.map((path) => path.slice(3)),
		isDirectory: (path) =>
			dirs.has(path.startsWith("/") ? path : `/p/${path}`.replace(/\/$/, "")),
		list(path) {
			if (!dirs.has(path)) {
				throw new Error("ENOENT");
			}
			const names = new Map<string, Entry>();
			for (const name of [...files.keys(), ...dirs]) {
				if (name.startsWith(path === "/" ? "/" : `${path}/`) && name !== path) {
					const rest = name.slice(path === "/" ? 1 : path.length + 1);
					const [first] = rest.split("/");
					names.set(first, {
						name: first,
						directory: rest.includes("/") || dirs.has(`${path}/${first}`),
					});
				}
			}
			return [...names.values()];
		},
	};
}

function labels(editor: Editor): string[] {
	return editor.sidebar.tree!.rows.flatMap((row) =>
		row.kind === "node"
			? [
				`${"  ".repeat(row.node.depth)}${row.node.name}${row.node.directory && !row.node.more ? "/" : ""}`,
			]
			: []);
}

test("the tree lists folders first and hides dotfiles", () => {
	const editor = new Editor(host());
	editor.feedKeys(":tree<CR>");
	assert.equal(editor.sidebar.open, true);
	assert.equal(editor.layout.focus, "tree");
	assert.deepEqual(labels(editor), ["src/", "package.json", "README.md"]);
	editor.feedKeys("I");
	assert.deepEqual(labels(editor), [
		"src/",
		".env",
		"package.json",
		"README.md",
	]);
});

test("the root's row shows the home folder as ~", () => {
	const root = (editor: Editor): string => {
		const tree = editor.sidebar.tree!;
		return tree.rowText(tree.rows[tree.rootIndex()]).text;
	};
	const editor = new Editor({...host(), home: "/p"});
	editor.feedKeys(":tree<CR>");
	assert.equal(root(editor), "~/");
	editor.feedKeys(":tree src<CR>");
	assert.equal(root(editor), "~/src/");
	const elsewhere = new Editor({...host(), home: "/pp"});
	elsewhere.feedKeys(":tree<CR>");
	assert.equal(root(elsewhere), "/p/");
});

test("o opens folders and files", () => {
	const editor = new Editor(host());
	editor.feedKeys(":tree<CR>");
	assert.equal(editor.sidebar.tree!.selected()?.name, "src");
	editor.feedKeys("o");
	assert.deepEqual(labels(editor), [
		"src/",
		"  util/",
		"  main.ts",
		"package.json",
		"README.md",
	]);
	editor.feedKeys("jjo");
	assert.equal(editor.buffer.filename, "src/main.ts");
	assert.deepEqual(editor.buffer.lines, ["main"]);
	assert.equal(editor.layout.focus, "editor");
	editor.feedKeys("<C-w>w");
	assert.equal(editor.layout.focus, "tree");
	editor.feedKeys("x");
	assert.deepEqual(labels(editor), ["src/", "package.json", "README.md"]);
	assert.equal(editor.sidebar.tree!.selected()?.name, "src");
});

test("go previews, O opens everything, X closes everything", () => {
	const editor = new Editor(host());
	editor.feedKeys(":tree<CR>O");
	assert.deepEqual(labels(editor), [
		"src/",
		"  util/",
		"    a.ts",
		"  main.ts",
		"package.json",
		"README.md",
	]);
	editor.feedKeys("jjgo");
	assert.equal(editor.buffer.filename, "src/util/a.ts");
	assert.equal(editor.layout.focus, "tree");
	editor.feedKeys("PjX");
	assert.deepEqual(labels(editor), ["src/", "package.json", "README.md"]);
});

test("with nohidden, a modified buffer isn't replaced", () => {
	const editor = new Editor(host());
	editor.open("README.md");
	editor.feedKeys(":set nohidden<CR>x:Tree<CR>jo");
	assert.equal(editor.buffer.filename, "README.md");
	assert.equal(
		editor.ui.message?.text,
		"E37: No write since last change (add ! to override)",
	);
});

test("C, u, - and the up row change the root", () => {
	const editor = new Editor(host());
	editor.feedKeys(":tree<CR>C");
	assert.equal(editor.sidebar.tree!.root, "/p/src");
	// u is NERDTree's, and - netrw's.
	editor.feedKeys("u");
	assert.equal(editor.sidebar.tree!.root, "/p");
	assert.equal(editor.sidebar.tree!.selected()?.name, "src");
	editor.feedKeys("C-");
	assert.equal(editor.sidebar.tree!.root, "/p");
	assert.equal(editor.sidebar.tree!.selected()?.name, "src");
	editor.feedKeys("Pko");
	assert.equal(editor.sidebar.tree!.root, "/");
});

test("a list with files outside the folder the tree shows shows where Dim is", () => {
	const editor = new Editor(host());
	editor.feedKeys(":e src<CR>");
	assert.equal(editor.sidebar.tree!.root, "/p/src");
	Sidebar.showInTree(editor, "mine", [
		{label: "README.md", path: "README.md"},
		{label: "src/main.ts", path: "src/main.ts"},
	]);
	assert.equal(editor.sidebar.tree!.root, "/p");
	// One that's all in the folder leaves it be.
	editor.feedKeys(":e src<CR>");
	Sidebar.showInTree(editor, "mine", [
		{label: "src/main.ts", path: "src/main.ts"},
	]);
	assert.equal(editor.sidebar.tree!.root, "/p/src");
});

test("p, K and J move around the tree", () => {
	const editor = new Editor(host());
	editor.feedKeys(":tree<CR>ojJ");
	assert.equal(editor.sidebar.tree!.selected()?.name, "main.ts");
	editor.feedKeys("K");
	assert.equal(editor.sidebar.tree!.selected()?.name, "util");
	editor.feedKeys("p");
	assert.equal(editor.sidebar.tree!.selected()?.name, "src");
});

test("TreeFind reveals the current file", () => {
	const editor = new Editor(host());
	editor.open("src/util/a.ts");
	editor.feedKeys(":treefind<CR>");
	assert.equal(editor.sidebar.tree!.selected()?.path, "/p/src/util/a.ts");
});

test("toggling, closing and quitting the tree", () => {
	const editor = new Editor(host());
	editor.feedKeys(":treetoggle<CR>");
	assert.equal(editor.sidebar.open, true);
	editor.feedKeys(":q<CR>");
	assert.equal(editor.sidebar.open, false);
	editor.feedKeys(":treetoggle<CR>q");
	assert.equal(editor.sidebar.open, false);
	editor.feedKeys(":e src<CR>");
	assert.equal(editor.sidebar.open, true);
	assert.equal(editor.sidebar.tree!.root, "/p/src");
});

test("double-clicking a file opens it", () => {
	const editor = new Editor(host());
	editor.feedKeys(":tree<CR>");
	const row = editor.sidebar.tree!.rows.findIndex(
		(r) => r.kind === "node" && r.node.name === "README.md",
	);
	Sidebar.clickTree(editor, row, 3, 2);
	assert.equal(editor.buffer.filename, "README.md");
});

test("Ctrl-n toggles the tree from the file and from the tree", () => {
	const editor = new Editor(host());
	editor.feedKeys("<C-n>");
	assert.equal(editor.sidebar.open, true);
	assert.equal(editor.layout.focus, "tree");
	editor.feedKeys("o<C-n>");
	assert.equal(editor.sidebar.open, false);
	assert.equal(editor.layout.focus, "editor");
	editor.feedKeys("<C-n>");
	assert.deepEqual(labels(editor), [
		"src/",
		"  util/",
		"  main.ts",
		"package.json",
		"README.md",
	]);
	editor.feedKeys("<C-w>w<C-n>");
	assert.equal(editor.sidebar.open, false);
});

test("Ctrl-n still moves down in visual mode", () => {
	const editor = new Editor(host());
	editor.load("a\nb\nc");
	editor.feedKeys("V<C-n>d");
	assert.deepEqual(editor.buffer.lines, ["c"]);
});

test("<C-p> opens the tree with a search, and the tree sorts itself to show the best match first", () => {
	const editor = new Editor(host());
	editor.open("package.json");
	editor.feedKeys("<C-p>");
	assert.equal(editor.sidebar.open, true);
	assert.equal(editor.sidebar.tree!.typing, true);
	assert.deepEqual(labels(editor), ["src/", "package.json", "README.md"]);
	editor.feedKeys("ats");
	assert.deepEqual(labels(editor), [
		"src/",
		"  util/",
		"    a.ts",
		"  main.ts",
		"… 2 more",
	]);
	assert.equal(editor.sidebar.tree!.selected()?.name, "a.ts");
	assert.deepEqual(editor.sidebar.tree!.selected()?.positions, [0, 2, 3]);
	editor.feedKeys("<Down>");
	assert.equal(editor.sidebar.tree!.selected()?.name, "main.ts");
	editor.feedKeys("<CR>");
	assert.equal(editor.buffer.filename, "src/main.ts");
	assert.equal(editor.sidebar.open, false);
	assert.deepEqual(editor.buffer.lines, ["main"]);
	editor.feedKeys("<C-o>");
	assert.equal(editor.buffer.filename, "package.json");
});

test("recent files come first, and the file you're in comes last", () => {
	const editor = new Editor(host());
	editor.open("src/main.ts");
	editor.open("README.md");
	editor.feedKeys("<C-p>.");
	assert.deepEqual(labels(editor), [
		"src/",
		"  main.ts",
		"  util/",
		"    a.ts",
		"package.json",
		"README.md",
	]);
});

test("Esc leaves the box with what was found, and a second puts the tree back", () => {
	const editor = new Editor(host());
	editor.open("README.md");
	editor.feedKeys("<C-p>ts<Esc>");
	// What was found stays, and the tree's own keys move through it.
	assert.equal(editor.sidebar.open, true);
	assert.equal(editor.sidebar.tree!.typing, false);
	assert.equal(editor.sidebar.tree!.finder?.query, "ts");
	assert.equal(editor.sidebar.tree!.selected()?.name, "main.ts");
	editor.feedKeys("jj");
	assert.equal(editor.sidebar.tree!.selected()?.name, "a.ts");
	// The second closes the tree, since the search opened it.
	editor.feedKeys("<Esc>");
	assert.equal(editor.sidebar.open, false);
	assert.deepEqual(editor.buffer.lines, ["# Hi"]);
	editor.feedKeys(":tree<CR>/main<Esc><Esc>");
	assert.equal(editor.sidebar.open, true);
	assert.equal(editor.sidebar.tree!.finder, undefined);
	assert.deepEqual(labels(editor), ["src/", "package.json", "README.md"]);
	// Deleting backwards stops at the start of the box; Esc leaves it.
	editor.feedKeys("/a<BS><BS><BS>");
	assert.equal(editor.sidebar.tree!.typing, true);
	assert.equal(editor.sidebar.tree!.query, "");
	editor.feedKeys("<Esc>");
	// With nothing typed there's nothing to keep.
	editor.feedKeys("/<Esc>");
	assert.equal(editor.sidebar.tree!.finder, undefined);
});

test("Tab goes from the search into the tree, where tree keys work, and / goes back", () => {
	const editor = new Editor(host());
	editor.feedKeys(":tree<CR>/ts<Tab>");
	assert.equal(editor.sidebar.tree!.typing, false);
	assert.deepEqual(labels(editor), [
		"src/",
		"  main.ts",
		"  util/",
		"    a.ts",
		"… 2 more",
	]);
	assert.equal(editor.sidebar.tree!.selected()?.name, "main.ts");
	editor.feedKeys("jj");
	assert.equal(editor.sidebar.tree!.selected()?.name, "a.ts");
	editor.feedKeys("/x");
	assert.equal(editor.sidebar.tree!.finder?.query, "tsx");
	editor.feedKeys("<BS><C-l>");
	assert.equal(editor.layout.focus, "editor");
	editor.feedKeys("<C-w>h");
	assert.equal(editor.sidebar.tree!.typing, true);
	editor.feedKeys("<Down><CR>");
	assert.equal(editor.buffer.filename, "src/util/a.ts");
	assert.equal(editor.sidebar.open, true);
	assert.equal(editor.sidebar.tree!.finder, undefined);
	assert.equal(editor.sidebar.tree!.selected()?.name, "a.ts");
});

test("with nohidden, the search keeps unsaved changes safe", () => {
	const editor = new Editor(host());
	editor.open("README.md");
	editor.feedKeys(":set nohidden<CR>x<C-p>main<CR>");
	assert.equal(editor.buffer.filename, "README.md");
	assert.equal(editor.ui.message?.text.startsWith("E37"), true);
});

test("* finds the next row with the same name, and the pattern carries to the editor", () => {
	const editor = new Editor(host());
	editor.feedKeys(":tree<CR>Gk*");
	assert.equal(editor.sidebar.tree!.selected()?.name, "package.json");
	editor.feedKeys("/README<CR>");
	assert.equal(editor.layout.focus, "editor");
	editor.feedKeys("/Hi<CR>");
	assert.deepEqual(editor.window.cursor, {line: 0, col: 2});
	assert.equal(editor.search.last?.pattern, "Hi");
});

test("s opens a file beside the current one, and gi opens one below and stays in the tree", () => {
	const editor = new Editor(host());
	editor.open("package.json");
	editor.feedKeys(":tree<CR>ojjgi");
	assert.equal(editor.windowCount, 2);
	assert.equal(editor.layout.focus, "tree");
	assert.equal(editor.buffer.filename, "src/main.ts");
	editor.feedKeys("Gs");
	assert.equal(editor.windowCount, 3);
	assert.equal(editor.layout.focus, "editor");
	assert.equal(editor.buffer.filename, "README.md");
	const files = Windows.windowIds(editor)
		.map((id) => Windows.withWindow(editor, id, () => editor.buffer.filename));
	assert.deepEqual(files, ["README.md", "src/main.ts", "package.json"]);
});

test("m in the tree shows a menu, as NERDTree's does, and each choice asks on the command line", () => {
	const fake = host();
	const full = (path: string): string =>
		(path.startsWith("/") ? path : `/p/${path}`);
	fake.exists = (path) => fake.files.has(full(path));
	fake.disk = {
		mkdir() {},
		rename(from, to) {
			fake.files.set(full(to), fake.files.get(full(from))!);
			fake.files.delete(full(from));
		},
		copy(from, to) {
			fake.files.set(full(to), fake.files.get(full(from))!);
		},
		trash: "/trash",
	};
	const editor = new Editor(fake);
	editor.feedKeys(":tree<CR>");
	editor.feedKeys("jjm");
	assert.deepEqual(editor.command.choice?.lines.slice(1), [
		"  (a)dd a file or folder",
		"  (m)ove or rename",
		"  (c)opy",
		"  (d)elete",
	]);
	editor.feedKeys("a");
	assert.equal(editor.mode, "cmdline");
	assert.equal(editor.command.line.type, "@");
	assert.equal(editor.command.line.text, "");
	editor.feedKeys("notes.txt<CR>");
	assert.equal(fake.files.get("/p/notes.txt"), "");
	assert.deepEqual(labels(editor), [
		"src/",
		"notes.txt",
		"package.json",
		"README.md",
	]);
	// The path to change is filled in.
	editor.feedKeys("mm");
	assert.deepEqual(editor.command.asked?.lines, ["Move notes.txt to:"]);
	assert.equal(editor.command.line.text, "notes.txt");
	editor.feedKeys("<BS><BS><BS>md<CR>");
	assert.deepEqual(labels(editor), [
		"src/",
		"notes.md",
		"package.json",
		"README.md",
	]);
	editor.feedKeys("mc");
	assert.equal(editor.command.line.text, "notes.md");
	editor.feedKeys("<C-u>copy.md<CR>");
	assert.equal(fake.files.has("/p/copy.md"), true);
	// The copy is the row in hand.
	editor.feedKeys("md");
	assert.deepEqual(editor.command.choice?.lines, ["Delete copy.md? (y/N)"]);
	editor.feedKeys("n");
	assert.equal(fake.files.has("/p/copy.md"), true);
	// Moving onto a file that's there asks before writing over it.
	editor.feedKeys("mm<C-u>package.json<CR>");
	assert.match(
		editor.command.choice?.lines[0] ?? "",
		/package\.json is there already/,
	);
	editor.feedKeys("<Esc>");
	assert.equal(fake.files.get("/p/package.json"), "{}\n");
	editor.feedKeys("mdy");
	assert.equal(fake.files.has("/p/copy.md"), false);
	editor.feedKeys(":treemove README.md package.json<CR>");
	assert.match(editor.ui.message?.text ?? "", /exists/);
});

test("each folder of a list ends with a row that opens to what the list leaves out", () => {
	const editor = new Editor(host());
	editor.feedKeys(":tree<CR>/main<Tab>");
	const tree = editor.sidebar.tree!;
	assert.deepEqual(labels(editor), [
		"src/",
		"  main.ts",
		"  … 1 more",
		"… 2 more",
	]);
	tree.cursor = tree.rows.length - 2;
	editor.feedKeys("o");
	assert.deepEqual(labels(editor), [
		"src/",
		"  main.ts",
		"  util/",
		"… 2 more",
	]);
	assert.equal(tree.selected()?.name, "util");
	assert.equal(tree.selected()?.rest, true);
	editor.feedKeys("o");
	assert.deepEqual(labels(editor), [
		"src/",
		"  main.ts",
		"  util/",
		"    a.ts",
		"… 2 more",
	]);
	editor.feedKeys("x");
	assert.deepEqual(labels(editor), [
		"src/",
		"  main.ts",
		"  … 1 more",
		"… 2 more",
	]);
	assert.equal(tree.selected()?.more, true);
	editor.feedKeys("Go");
	assert.deepEqual(labels(editor).slice(-2), ["package.json", "README.md"]);
});

test("the tree's rows are a buffer: counts, motions, search and scrolling are the editor's", () => {
	const editor = new Editor(host());
	editor.feedKeys(":tree<CR>");
	const tree = editor.sidebar.tree!;
	const name = (): string | undefined => tree.selected()?.name;
	// Rows: up, root, src/, package.json, README.md.
	editor.feedKeys("gg");
	assert.equal(tree.cursor, 0);
	editor.feedKeys("3j");
	assert.equal(name(), "package.json");
	editor.feedKeys("G");
	assert.equal(name(), "README.md");
	editor.feedKeys("3G");
	assert.equal(name(), "src");
	// A folder opened by the tree's own key, then moved about in.
	editor.feedKeys("oj");
	assert.equal(name(), "util");
	editor.feedKeys("oG2k");
	assert.equal(name(), "main.ts");
	// * looks for the row's name, and n and N go on from it.
	editor.feedKeys("*ggn");
	assert.equal(name(), "main.ts");
	editor.feedKeys("GN");
	assert.equal(name(), "main.ts");
	// The window keeps the cursor in view, a few rows from its edge.
	Sidebar.setTreeSize(editor, 30, 3);
	editor.feedKeys("G");
	assert.equal(Sidebar.treeView(editor).top, tree.rows.length - 3);
	editor.feedKeys("gg");
	assert.equal(Sidebar.treeView(editor).top, 0);
	// A scroll moves the cursor with the view; the next key moves it freely.
	Sidebar.scrollTree(editor, 1);
	editor.feedKeys("G");
	assert.equal(tree.cursor, tree.rows.length - 1);
	editor.feedKeys("gg");
	// Nothing typed there changes the rows, and the file in hand is as it was.
	const before = tree.rows.length;
	editor.feedKeys("ddvjdyyZZ<Esc>");
	assert.equal(tree.rows.length, before);
	assert.equal(editor.mode, "normal");
	assert.equal(editor.treeFocused, true);
});

test("an open folder is a fold: Enter, h, l and the fold keys open and shut it", () => {
	const editor = new Editor(host());
	editor.feedKeys(":tree<CR>");
	const tree = editor.sidebar.tree!;
	const name = (): string | undefined => tree.selected()?.name;
	// l opens a folder that's shut, as zo and Enter do.
	editor.feedKeys("3Gl");
	assert.deepEqual(labels(editor), [
		"src/",
		"  util/",
		"  main.ts",
		"package.json",
		"README.md",
	]);
	assert.deepEqual(tree.folds(), [{from: 2, to: 4, whole: true, open: true}]);
	editor.feedKeys("jzo");
	assert.deepEqual(labels(editor), [
		"src/",
		"  util/",
		"    a.ts",
		"  main.ts",
		"package.json",
		"README.md",
	]);
	// h shuts the folder the cursor is in, and leaves the cursor on it.
	editor.feedKeys("jh");
	assert.equal(name(), "util");
	assert.deepEqual(labels(editor), [
		"src/",
		"  util/",
		"  main.ts",
		"package.json",
		"README.md",
	]);
	// On a file it's the folder the file is in.
	editor.feedKeys("jh");
	assert.equal(name(), "src");
	assert.deepEqual(labels(editor), ["src/", "package.json", "README.md"]);
	// Enter opens it and shuts it, as za does.
	editor.feedKeys("<CR>");
	assert.equal(labels(editor).length, 5);
	editor.feedKeys("<CR>");
	assert.equal(labels(editor).length, 3);
	editor.feedKeys("zajza");
	assert.equal(labels(editor).length, 6);
	// zc shuts the one the cursor is in, and zM all of them.
	editor.feedKeys("jzc");
	assert.equal(name(), "util");
	assert.equal(labels(editor).length, 5);
	editor.feedKeys("lGzM");
	assert.deepEqual(labels(editor), ["src/", "package.json", "README.md"]);
	assert.equal(name(), "README.md");
	// Enter on a file still opens it.
	editor.feedKeys("3Gljj<CR>");
	assert.equal(editor.buffer.filename, "src/main.ts");
});

test("rows of the tree are selected as text is, and y copies their paths", () => {
	const editor = new Editor(host());
	editor.feedKeys(":tree<CR>3GVj");
	assert.equal(editor.mode, "visual-line");
	assert.equal(editor.treeFocused, true);
	editor.feedKeys("y");
	assert.equal(editor.mode, "normal");
	assert.equal(editor.sidebar.tree!.selected()?.name, "src");
	editor.feedKeys("<C-w>l\"0p");
	assert.deepEqual(editor.buffer.lines.slice(1, 3), ["src", "package.json"]);
	// A selection left in the tree ends there, and the pane has none.
	editor.feedKeys("u<C-w>hvj<C-w>l");
	assert.equal(editor.mode, "normal");
	assert.equal(editor.layout.focus, "editor");
	// yy copies a row's path, and a folder's files aren't named beside it.
	editor.feedKeys("<C-w>h3GlGyy<C-w>lp");
	assert.equal(editor.buffer.lines[1], "README.md");
	editor.feedKeys("u<C-w>h3GyG<C-w>lp");
	assert.deepEqual(editor.buffer.lines.slice(1, 4), [
		"src",
		"package.json",
		"README.md",
	]);
});

// A host whose files can be moved about, with a trash to move them into.
function disk(): ReturnType<typeof host> {
	const fake = host();
	const full = (path: string): string =>
		(path.startsWith("/") ? path : `/p/${path}`);
	const under = (path: string): string[] =>
		[...fake.files.keys()].filter(
			(name) => name === full(path) || name.startsWith(`${full(path)}/`),
		);
	fake.exists = (path) => under(path).length > 0;
	fake.disk = {
		mkdir() {},
		rename(from, to) {
			for (const name of under(from)) {
				fake.files.set(
					full(to) + name.slice(full(from).length),
					fake.files.get(name)!,
				);
				fake.files.delete(name);
			}
		},
		copy(from, to) {
			for (const name of under(from)) {
				fake.files.set(
					full(to) + name.slice(full(from).length),
					fake.files.get(name)!,
				);
			}
		},
		trash: "/trash",
	};
	return fake;
}

test("deleting from the tree asks first, moves to the trash, and :treeundo and :treeredo take it back and do it again", () => {
	const fake = disk();
	const editor = new Editor(fake);
	const here = (): string[] =>
		[...fake.files.keys()]
			.filter((name) => name.startsWith("/p/") && !name.includes("/."))
			.sort();
	const all = here();
	// dd asks, and y is the answer.
	editor.feedKeys(":tree<CR>Gdd");
	assert.deepEqual(editor.command.choice?.lines, ["Delete README.md? (y/N)"]);
	editor.feedKeys("y");
	assert.equal(fake.files.has("/p/README.md"), false);
	assert.equal(
		[...fake.files.keys()].some(
			(name) => name.startsWith("/trash/") && name.endsWith("/README.md"),
		),
		true,
	);
	assert.deepEqual(labels(editor), ["src/", "package.json"]);
	editor.feedKeys(":treeundo<CR>");
	assert.deepEqual(here(), all);
	assert.deepEqual(labels(editor), ["src/", "package.json", "README.md"]);
	editor.feedKeys(":treeredo<CR>");
	assert.equal(fake.files.has("/p/README.md"), false);
	editor.feedKeys(":treeundo<CR>");
	// A selection is deleted whole, folders with what's in them, as one change.
	editor.feedKeys("3GVjd");
	assert.deepEqual(editor.command.choice?.lines, [
		"Delete 2 files and folders? (y/N)",
	]);
	editor.feedKeys("y");
	assert.deepEqual(here(), ["/p/README.md"]);
	editor.feedKeys(":treeundo<CR>");
	assert.deepEqual(here(), all);
	// Esc at the question changes nothing.
	editor.feedKeys("Gdd<Esc>:treeundo<CR>");
	assert.deepEqual(here(), all);
	assert.match(editor.ui.message?.text ?? "", /No file changes to undo/);
});

test("a selection is moved or copied into a folder, and what's written over comes back", () => {
	const fake = disk();
	const editor = new Editor(fake);
	const all = [...fake.files.entries()].sort().join();
	// Rows: up, root, src/, package.json, README.md.
	editor.feedKeys(":tree<CR>4GVjm");
	assert.equal(editor.command.choice?.lines[0], "2 files and folders:");
	editor.feedKeys("m");
	assert.deepEqual(editor.command.asked?.lines, [
		"Move 2 files and folders into the folder:",
	]);
	assert.equal(editor.command.line.text, "./");
	editor.feedKeys("<BS><BS>src/util<CR>");
	assert.equal(fake.files.get("/p/src/util/README.md"), "# Hi\n");
	assert.equal(fake.files.has("/p/README.md"), false);
	editor.feedKeys(":treeundo<CR>");
	assert.equal([...fake.files.entries()].sort().join(), all);
	// A copy over a file needs !, and undoing brings the old file back.
	editor.feedKeys(":treecopy README.md package.json<CR>");
	assert.match(editor.ui.message?.text ?? "", /exists/);
	editor.feedKeys(":treecopy! README.md package.json<CR>");
	assert.equal(fake.files.get("/p/package.json"), "# Hi\n");
	editor.feedKeys(":treeundo<CR>");
	assert.equal(fake.files.get("/p/package.json"), "{}\n");
	editor.feedKeys(":treeredo<CR>");
	assert.equal(fake.files.get("/p/package.json"), "# Hi\n");
});

test("Enter on a selection in the tree opens every file selected", () => {
	const editor = new Editor(host());
	// Rows: up, root, src/, util/, a.ts, main.ts, package.json, README.md.
	editor.feedKeys(":tree<CR>3Gljl");
	editor.feedKeys("3GVG<CR>");
	assert.equal(editor.mode, "normal");
	assert.equal(editor.layout.focus, "editor");
	// Each is in a tab of its own, and the first is the one in hand. The
	// tab there was had nothing in it, so the first file took it.
	assert.equal(editor.buffer.filename, "src/util/a.ts");
	assert.deepEqual(
		Tabs.tabLabels(editor).map((tab) => [tab.name, tab.current]),
		[
			["a.ts", true],
			["main.ts", false],
			["package.json", false],
			["README.md", false],
		],
	);
	assert.match(editor.ui.message?.text ?? "", /^4 files opened in tabs/);
	// With a file in hand already, every one selected gets a new tab.
	editor.feedKeys("<C-w>hGV<CR>");
	assert.equal(Tabs.tabLabels(editor).length, 5);
	assert.equal(editor.buffer.filename, "README.md");
});

test("Enter opens a folder of a list again after shutting it", () => {
	const editor = new Editor(host());
	editor.feedKeys(":tree<CR>/ts<Tab>k");
	const tree = editor.sidebar.tree!;
	assert.equal(tree.selected()?.name, "src");
	const open = labels(editor);
	editor.feedKeys("<CR>");
	assert.deepEqual(labels(editor), ["src/", "… 2 more"]);
	editor.feedKeys("<CR>");
	assert.deepEqual(labels(editor), open);
});

test("t opens a file in a tab of its own, and T does without leaving the tree", () => {
	const editor = new Editor(host());
	editor.feedKeys(":tree<CR>jt");
	assert.equal(editor.layout.tabs.length, 2);
	assert.equal(editor.layout.tabIndex, 1);
	assert.equal(editor.buffer.filename, "package.json");
	assert.equal(editor.layout.focus, "editor");
	editor.feedKeys("<C-w>hjT");
	assert.equal(editor.layout.tabs.length, 3);
	assert.equal(editor.layout.tabIndex, 1);
	assert.equal(editor.layout.focus, "tree");
	assert.equal(editor.layout.tabs[2].windows[0].buffer.filename, "README.md");
	// The tree is every tab's, and the keys that change tab work in it.
	editor.feedKeys("gt");
	assert.equal(editor.layout.tabIndex, 2);
	editor.feedKeys("gT");
	assert.equal(editor.layout.tabIndex, 1);
	assert.equal(editor.layout.focus, "tree");
	// A folder has no tab to open in.
	editor.feedKeys("ggt");
	assert.equal(editor.layout.tabs.length, 3);
});
