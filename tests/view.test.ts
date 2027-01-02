import assert from "node:assert/strict";
import {test} from "node:test";

import {TermDOM} from "@b9g/termdom";

import {Editor, type Host} from "../src/editor.ts";
import {MOTION_TIME} from "../src/motion.ts";
import type {Entry} from "../src/tree.ts";
import {mountView} from "../src/view.ts";

// The view itself, on a terminal that's only a size: keys and the mouse
// reach it as the events a terminal's would be, and the screen is read
// back as its rows of text.
const COLS = 80;
const ROWS = 24;

const FILES: Record<string, string> = {
	"/p/README.md": "# Hi\n",
	"/p/long.txt": `${"word ".repeat(40)}\nshort\n`,
	"/p/long.ts": `${"word ".repeat(40)}\nshort\n`,
	"/p/notes.txt":
		Array.from({length: 60}, (_, index) => `line ${index + 1} of the notes`)
			.join("\n") + "\n",
	...Object.fromEntries(
		Array.from(
			{length: 40},
			(_, index) => [`/p/src/f${String(index + 1).padStart(2, "0")}.ts`, "x\n"],
		),
	),
};

function host(ops: string[]): Host {
	const files = new Map(Object.entries(FILES));
	const dirs = new Set<string>(["/", "/p", "/p/src"]);
	const full = (path: string): string =>
		(path.startsWith("/") ? path : `/p/${path}`);
	return {
		read: (path) => files.get(full(path)),
		write: (path, text) => {
			files.set(full(path), text);
		},
		exists: (path) => files.has(full(path)),
		quit: () => {},
		cwd: () => "/p",
		disk: {
			mkdir(path) {
				ops.push(`mkdir ${path}`);
				dirs.add(full(path));
			},
			rename(from, to) {
				ops.push(`rename ${from} ${to}`);
				const text = files.get(full(from));
				files.delete(full(from));
				if (text !== undefined && !to.startsWith("/trash")) {
					files.set(full(to), text);
				}
			},
			copy(from, to) {
				ops.push(`copy ${from} ${to}`);
				files.set(full(to), files.get(full(from)) ?? "");
			},
			trash: "/trash",
		},
		listFiles: () => [...files.keys()].map((path) => path.slice(3)),
		isDirectory: (path) => dirs.has(full(path).replace(/\/$/, "")),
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

interface Mounted {
	editor: Editor;
	// What was done to the files on disk.
	ops: string[];
	// The rows of the screen, as text.
	screen(): string[];
	// The rows with their colours and styles, as a terminal is sent them.
	styled(): string[];
	// Where the terminal's own cursor is.
	caret(): {x: number; y: number};
	// The first row of the screen with the text, and where in it.
	find(text: string): {x: number; y: number};
	// A key by its name in a keydown: "j", "Enter", "Escape".
	key(key: string, held?: {ctrlKey?: boolean}): void;
	// Each character as its own key.
	type(text: string): void;
	press(x: number, y: number, detail?: number): void;
	drag(from: [number, number], to: [number, number]): void;
	wheel(x: number, y: number, lines: number): void;
}

function mount(
	file: string | null = "notes.txt",
	cols = COLS,
	rows = ROWS,
): Mounted {
	const term = new TermDOM({
		transport: {
			cols,
			rows,
			readable: new ReadableStream<string>(),
			writable: new WritableStream<string>(),
			resizes: new ReadableStream(),
			sharesScreen: false,
			interactive: true,
			ready: Promise.resolve(),
			closed: new Promise(() => {}),
		} as unknown as NonNullable<
			ConstructorParameters<typeof TermDOM>[0]
		>["transport"],
	});
	const ops: string[] = [];
	const editor = new Editor(host(ops));
	// Each screen is read as it ends up, not as it's on the way there.
	editor.options.animate = false;
	if (file !== null) {
		editor.open(file);
	}
	mountView(term, editor);
	const {document, window} = term;
	const mouse = (
		type: string,
		x: number,
		y: number,
		more: MouseEventInit = {},
	): void => {
		(document.elementFromPoint(x, y) ?? document).dispatchEvent(
			new window.MouseEvent(type, {
				clientX: x,
				clientY: y,
				bubbles: true,
				cancelable: true,
				...more,
			}),
		);
	};
	const screen = (): string[] =>
		// eslint-disable-next-line no-control-regex
		term.renderANSI().replace(/\x1b\[[0-9;:]*m/g, "").split("\n");
	return {
		editor,
		ops,
		screen,
		styled: () => term.renderANSI().split("\n"),
		caret() {
			const selection = document.getSelection()!;
			const range = document.createRange();
			range.setStart(selection.focusNode!, selection.focusOffset);
			range.collapse(true);
			const {left, top} = range.getBoundingClientRect();
			return {x: Math.floor(left), y: Math.floor(top)};
		},
		find(text) {
			const rows = screen();
			const y = rows.findIndex((row) => row.includes(text));
			assert.notEqual(y, -1, `"${text}" isn't on the screen`);
			return {x: rows[y].indexOf(text), y};
		},
		key(key, held = {}) {
			document.dispatchEvent(
				new window.KeyboardEvent("keydown", {
					key,
					bubbles: true,
					cancelable: true,
					...held,
				}),
			);
		},
		type(text) {
			for (const key of text) {
				this.key(key);
			}
		},
		press(x, y, detail = 1) {
			mouse("mousedown", x, y, {detail, buttons: 1});
			mouse("mouseup", x, y, {detail});
		},
		drag([x, y], [toX, toY]) {
			mouse("mousedown", x, y, {detail: 1, buttons: 1});
			mouse("mousemove", toX, toY, {buttons: 1});
			mouse("mouseup", toX, toY);
		},
		wheel(x, y, lines) {
			(document.elementFromPoint(x, y) ?? document).dispatchEvent(
				new window.WheelEvent("wheel", {
					clientX: x,
					clientY: y,
					deltaY: lines,
					bubbles: true,
					cancelable: true,
				}),
			);
		},
	};
}

// The tree, open and in hand, beside the file.
function withTree(file?: string): Mounted {
	const view = mount(file);
	view.type(":tree");
	view.key("Enter");
	return view;
}

test("the screen is the file under its line, and the command line", () => {
	const view = mount();
	const rows = view.screen();
	assert.equal(rows.length, ROWS + 1);
	assert.match(rows[0], /^notes\.txt .* 1,1 +Top$/);
	assert.match(rows[1], /^ +1 line 1 of the notes/);
	assert.match(rows[ROWS - 2], /^ +22 line 22 of the notes/);
});

test("a click in a file puts the cursor there", () => {
	const view = mount();
	const {x, y} = view.find("line 3 of");
	view.press(x + 5, y);
	assert.deepEqual(view.editor.window.cursor, {line: 2, col: 5});
});

test("two clicks select a word, and a drag selects to where it ends", () => {
	const view = mount();
	const {x, y} = view.find("line 3 of");
	view.press(x + 7, y, 2);
	assert.equal(view.editor.mode, "visual");
	view.key("Escape");
	view.drag([x, y], [x + 4, y + 2]);
	assert.equal(view.editor.mode, "visual");
	assert.deepEqual(view.editor.window.cursor, {line: 4, col: 4});
});

test("the wheel scrolls the file under it, and the next key moves freely", () => {
	const view = mount();
	view.wheel(10, 10, 1);
	assert.equal(view.editor.window.top, 3);
	view.type("G");
	assert.equal(view.editor.window.cursor.line, 59);
	view.find("line 60 of");
});

test("a click in the tree takes its row, and two open the file", () => {
	const view = withTree("README.md");
	const {x, y} = view.find("notes.txt");
	view.press(x, y);
	assert.equal(view.editor.treeFocused, true);
	assert.equal(view.editor.sidebar.tree!.selected()?.name, "notes.txt");
	view.press(x, y, 2);
	assert.equal(view.editor.buffer.filename, "notes.txt");
});

test("after the wheel scrolls the tree, G goes to its last row", () => {
	const view = withTree();
	const tree = view.editor.sidebar.tree!;
	const {x, y} = view.find("src");
	view.press(x, y, 2);
	assert.ok(tree.rows.length > ROWS);
	view.wheel(x, y + 3, 1);
	view.type("G");
	assert.equal(tree.cursor, tree.rows.length - 1);
	view.find("README.md");
	view.type("gg");
	assert.equal(tree.cursor, 0);
	view.find(".. (up a dir)");
});

test("a click on a tab goes to it", () => {
	const view = mount();
	view.type(":tabnew README.md");
	view.key("Enter");
	assert.equal(view.editor.layout.tabIndex, 1);
	const {x, y} = view.find("1 notes.txt");
	view.press(x, y);
	assert.equal(view.editor.layout.tabIndex, 0);
});

test("a click in another pane takes it in hand", () => {
	const view = mount();
	view.type(":vsplit");
	view.key("Enter");
	const first = view.editor.layout.current;
	// The new pane is on the left; the one it came from is on the right.
	view.press(COLS - 10, 5);
	assert.notEqual(view.editor.layout.current, first);
	view.press(10, 5);
	assert.equal(view.editor.layout.current, first);
});

test("a long command wraps, and the cursor's line stays in view over it", () => {
	const view = mount();
	view.type("G");
	view.type(`:echo ${"x".repeat(200)}`);
	const rows = view.screen().slice(0, ROWS);
	// 206 characters and the cursor's place, in rows as wide as the screen.
	assert.equal(rows[ROWS - 3], `:echo ${"x".repeat(COLS - 6)}`);
	assert.equal(rows[ROWS - 2], "x".repeat(COLS));
	assert.match(rows[ROWS - 1], /^x{46} *$/);
	view.find("line 60 of");
	view.key("Escape");
	assert.doesNotMatch(view.screen()[ROWS - 2], /xxx/);
	view.find("line 60 of");
});

test("the tree's menu is shown under the panes, which keep the cursor's row", () => {
	const view = withTree("README.md");
	const {x, y} = view.find("notes.txt");
	view.press(x, y);
	view.type("m");
	view.find("notes.txt:");
	view.find("(a)dd a file or folder");
	view.find("(d)elete");
	assert.ok(view.find("notes.txt").y < view.find("notes.txt:").y);
	view.key("Escape");
	assert.throws(() => view.find("(d)elete"));
});

test("dragging the tree's edge makes it wider", () => {
	const view = withTree();
	const edge = view.screen()[3].indexOf("│");
	view.drag([edge, 5], [edge + 8, 5]);
	assert.equal(view.screen()[3].indexOf("│"), edge + 8);
});

test("the terminal's cursor is on the editor's, in a file, the tree and a command", () => {
	const view = withTree("README.md");
	const row = view.find("notes.txt");
	view.press(row.x, row.y);
	assert.deepEqual(view.caret(), row);
	view.press(row.x, row.y, 2);
	view.type("jll");
	const line = view.find("line 2 of");
	assert.deepEqual(view.caret(), {x: line.x + 2, y: line.y});
	view.type(":ab");
	assert.deepEqual(view.caret(), {x: 3, y: ROWS - 1});
	view.key("ArrowLeft");
	assert.deepEqual(view.caret(), {x: 2, y: ROWS - 1});
	view.key("Escape");
	assert.deepEqual(view.caret(), {x: line.x + 2, y: line.y});
});

test("the cursor of a command that wraps is on its last row", () => {
	const view = mount();
	view.type(`:echo ${"x".repeat(200)}`);
	assert.deepEqual(view.caret(), {x: 206 - 2 * COLS, y: ROWS - 1});
	for (let count = 0; count < 100; count++) {
		view.key("ArrowLeft");
	}
	assert.deepEqual(view.caret(), {x: 106 - COLS, y: ROWS - 2});
});

test("what's typed is drawn, and the mode is named under it", () => {
	const view = mount();
	view.type("iabc ");
	assert.match(view.screen()[1], /^ +1 abc line 1 of the notes/);
	assert.match(view.screen()[ROWS - 1], /^-- INSERT --/);
	assert.match(view.screen()[0], /^notes\.txt \[\+\]/);
	view.key("Escape");
	assert.doesNotMatch(view.screen()[ROWS - 1], /INSERT/);
	view.type("vj");
	assert.match(view.screen()[ROWS - 1], /^-- VISUAL --/);
	view.key("Escape");
	view.type("u");
	assert.match(view.screen()[1], /^ +1 line 1 of the notes/);
});

test("a split halves the screen, each half under its own line", () => {
	const view = mount();
	view.type(":split");
	view.key("Enter");
	const rows = view.screen();
	const lines = rows.flatMap((row, y) =>
		(row.startsWith("notes.txt") ? [y] : []),
	);
	assert.deepEqual(lines, [0, 12]);
	view.type(":vsplit");
	view.key("Enter");
	assert.match(view.screen()[0], /^notes\.txt .*│notes\.txt/);
});

test("tabs are listed over the panes, and the line goes with the last of them", () => {
	const view = mount();
	assert.match(view.screen()[0], /^notes\.txt/);
	view.type(":tabnew README.md");
	view.key("Enter");
	assert.match(view.screen()[0], /^ 1 notes\.txt +2 README\.md/);
	assert.match(view.screen()[1], /^ +1 # Hi/);
	view.type(":q");
	view.key("Enter");
	assert.match(view.screen()[0], /^notes\.txt/);
	assert.match(view.screen()[1], /^ +1 line 1 of/);
});

test("writing wraps at blanks, code at the edge till :set linebreak, and :set says for the buffer", () => {
	const view = mount("long.txt");
	// A page's words are kept whole.
	assert.match(view.screen()[2], /^ +word word/);
	view.type(":set linebreak?");
	view.key("Enter");
	assert.ok(view.screen().includes("linebreak"));
	view.type(":set nolinebreak");
	view.key("Enter");
	assert.doesNotMatch(view.screen()[2], /^ +word word/);
	// Code goes by the option, and :set lbr in it says for code after.
	view.type(":e long.ts");
	view.key("Enter");
	assert.doesNotMatch(view.screen()[2], /^ +word word/);
	view.type(":set lbr");
	view.key("Enter");
	assert.match(view.screen()[2], /^ +word word/);
	view.type(":e long.txt");
	view.key("Enter");
	assert.doesNotMatch(view.screen()[2], /^ +word word/);
});

test("a long line wraps into rows, and with nowrap it's one", () => {
	const view = mount("long.ts");
	// A row is cut at the window's edge, as Vim's are, and with linebreak
	// words are kept whole.
	assert.match(view.screen()[1], /^ +1 word word/);
	assert.doesNotMatch(view.screen()[2], /^ +word word/);
	view.type(":set linebreak");
	view.key("Enter");
	assert.match(view.screen()[2], /^ +word word/);
	const short = view.find("short");
	assert.ok(short.y > 2);
	// A click on a row a line wrapped onto is at that row's part of it.
	view.press(short.x + 3, 2);
	assert.equal(view.editor.window.cursor.line, 0);
	assert.ok(view.editor.window.cursor.col > COLS - 10);
	view.type(":set nowrap");
	view.key("Enter");
	// The view has gone sideways after the cursor, far along its line.
	assert.throws(() => view.find("short"));
	view.type("0");
	assert.equal(view.find("short").y, 2);
});

test("a click under the file's end goes to its last line", () => {
	const view = mount("README.md");
	view.press(10, 15);
	assert.equal(view.editor.window.cursor.line, 0);
	assert.equal(view.screen()[2], "~");
});

test("lines folded away are one row that says how many", () => {
	const view = mount();
	view.type("jzf4j");
	// A fold shows its first line, and the next with how many more.
	assert.match(view.screen()[2], /^ +2 line 2 of/);
	assert.match(view.screen()[3], /^ +line 3 of the notes ··· 3 more lines/);
	assert.match(view.screen()[4], /^ +7 line 7 of/);
	view.type("zo");
	assert.match(view.screen()[3], /^ +3 line 3 of/);
	assert.match(view.screen()[4], /^ +4 line 4 of/);
});

test("a jump and a fold are drawn moving, and end where they were going", async () => {
	const view = mount();
	view.editor.options.animate = true;
	const settle = (): Promise<void> =>
		new Promise((done) => setTimeout(done, MOTION_TIME + 50));
	view.type("G");
	// It sets off from where it was.
	assert.throws(() => view.find("line 60 of"));
	view.find("line 5 of");
	await settle();
	view.find("line 60 of");
	view.type("ggjzf9j");
	await settle();
	view.type("zo");
	// Opening, it shows the first of what it holds, and the rest after.
	assert.match(view.screen()[3], /^ *3 line 3 of/);
	assert.doesNotMatch(view.screen()[11], /^ *11 line 11 of/);
	await settle();
	assert.match(view.screen()[11], /^ *11 line 11 of/);
});

test("a key pressed again soon after goes straight there, as one held down repeats", async () => {
	const view = mount();
	view.editor.options.animate = true;
	const settle = (): Promise<void> =>
		new Promise((done) => setTimeout(done, MOTION_TIME + 50));
	const at = (): RegExp =>
		new RegExp(
			`^ *${view.editor.window.top + 1} line ${view.editor.window.top + 1} of`,
		);
	view.screen();
	view.key("d", {ctrlKey: true});
	assert.doesNotMatch(view.screen()[1], at());
	view.key("d", {ctrlKey: true});
	assert.match(view.screen()[1], at());
	view.key("d", {ctrlKey: true});
	assert.match(view.screen()[1], at());
	await settle();
	view.key("u", {ctrlKey: true});
	assert.doesNotMatch(view.screen()[1], at());
	await settle();
	assert.match(view.screen()[1], at());
});

test("the wheel scrolls as it's turned, not drawn moving", () => {
	const view = mount();
	view.editor.options.animate = true;
	view.screen();
	view.wheel(10, 10, 1);
	assert.match(view.screen()[1], /^ *4 line 4 of/);
	view.wheel(10, 10, 1);
	assert.match(view.screen()[1], /^ *7 line 7 of/);
});

test("the tree's cursor row is underlined, and only that row", () => {
	const view = withTree("README.md");
	const {x, y} = view.find("notes.txt");
	view.press(x, y);
	const underlined = (): number[] => view.styled().flatMap((row, at) =>
		// eslint-disable-next-line no-control-regex
		(/\x1b\[[0-9;:]*\b4m/.test(row.slice(0, 60)) ? [at] : []));
	assert.deepEqual(underlined(), [y]);
	view.type("k");
	assert.deepEqual(underlined(), [y - 1]);
});

test("C-p finds a file by letters of its name, and Enter opens it", () => {
	const view = mount();
	view.key("p", {ctrlKey: true});
	view.type("f07");
	view.find("f07.ts");
	assert.throws(() => view.find("f08.ts"));
	view.key("Enter");
	assert.equal(view.editor.buffer.filename, "src/f07.ts");
});

test("the tree's box shows only once it's typed in", () => {
	const view = withTree("README.md");
	assert.match(view.screen()[0], /^\.\. \(up a dir\)/);
	view.type("/f3");
	assert.equal(view.editor.sidebar.tree!.typing, true);
	assert.match(view.screen()[0], /^\/f3/);
	assert.deepEqual(view.caret(), {x: 3, y: 0});
	view.find("f30.ts");
	view.key("Enter");
	assert.match(view.editor.buffer.filename ?? "", /^src\/f3\d?\.ts$/);
});

test("the tree's menu adds a file where it's asked for", () => {
	const view = withTree("README.md");
	const {x, y} = view.find("notes.txt");
	view.press(x, y);
	view.type("ma");
	const asked = view.find("Add a file, or a folder");
	assert.deepEqual(view.caret(), {x: 0, y: asked.y + 1});
	view.type("docs/new.txt");
	assert.equal(view.screen()[asked.y + 1].trimEnd(), "docs/new.txt");
	view.key("Enter");
	assert.deepEqual(view.ops, ["mkdir docs"]);
	view.find("new.txt");
});

test("the tree's menu asks before it deletes, and No leaves the file and the line clear", () => {
	const view = withTree("README.md");
	const {x, y} = view.find("notes.txt");
	view.press(x, y);
	view.type("ma");
	view.type("extra.txt");
	view.key("Enter");
	view.find("Added extra.txt");
	const at = view.find("notes.txt");
	view.press(at.x, at.y);
	view.type("md");
	view.find("Delete notes.txt? (y/N)");
	view.type("n");
	assert.equal(view.screen()[ROWS - 1].trim(), "");
	view.find("notes.txt");
	view.type("md");
	view.type("y");
	view.find("Deleted notes.txt");
	assert.equal(view.find("notes.txt").y, ROWS - 1);
	assert.match(view.ops.at(-1)!, /^rename notes\.txt \/trash\//);
});

test("a message too long for the screen keeps both its ends", () => {
	const view = mount();
	view.type(`:echo "${"a".repeat(60)}${"b".repeat(60)}"`);
	view.key("Enter");
	const row = view.screen()[ROWS - 1].trimEnd();
	assert.ok(row.length <= COLS);
	assert.match(row, /^a+\.\.\.b+$/);
});

test("the wheel takes the cursor with the view, and stops at the file's ends", () => {
	const view = mount();
	view.wheel(10, 10, 1);
	assert.equal(view.editor.window.top, 3);
	assert.ok(view.editor.window.cursor.line >= 3);
	for (let count = 0; count < 40; count++) {
		view.wheel(10, 10, 1);
	}
	view.find("line 60 of");
	for (let count = 0; count < 40; count++) {
		view.wheel(10, 10, -1);
	}
	assert.equal(view.editor.window.top, 0);
	assert.match(view.screen()[1], /^ +1 line 1 of/);
});

test("dragging the line between two panes moves it", () => {
	const view = mount();
	view.type(":vsplit");
	view.key("Enter");
	const edge = view.screen()[3].indexOf("│");
	view.drag([edge, 5], [edge + 6, 5]);
	assert.equal(view.screen()[3].indexOf("│"), edge + 6);
});

test("the line of a pane under another is their edge, and dragging it moves it", () => {
	const view = mount();
	view.type(":split");
	view.key("Enter");
	const lines = (): number[] =>
		view.screen().flatMap((row, y) => (row.startsWith("notes.txt") ? [y] : []));
	assert.deepEqual(lines(), [0, 12]);
	view.drag([5, 12], [5, 15]);
	assert.deepEqual(lines(), [0, 15]);
});

test("while a command is typed, a click in the tree does nothing", () => {
	const view = withTree("README.md");
	const {x, y} = view.find("notes.txt");
	view.type("k:ec");
	const before = view.editor.sidebar.tree!.cursor;
	view.press(x, y);
	assert.equal(view.editor.mode, "cmdline");
	assert.equal(view.editor.sidebar.tree!.cursor, before);
});

test("with no file the screen greets, and the first thing typed takes its place", () => {
	const view = mount(null);
	view.find("batteries included vim");
	view.type("ihello");
	assert.throws(() => view.find("batteries included vim"));
	assert.match(view.screen()[1], /^ +1 hello/);
});

test("on a small screen a long command leaves the panes a row, and its cursor shows", () => {
	const view = mount("notes.txt", 30, 8);
	view.type("3j");
	view.type(`:echo ${"x".repeat(300)}`);
	const rows = view.screen().slice(0, 8);
	assert.match(rows[0], /^notes\.txt/);
	assert.match(rows[2], /^ +4 line 4 of/);
	// 306 characters in rows of 30: the last four rows of eleven, and the
	// cursor after the last character.
	assert.equal(rows[4], "x".repeat(30));
	assert.equal(rows[7].trimEnd(), "x".repeat(6));
	assert.deepEqual(view.caret(), {x: 6, y: 7});
	for (let count = 0; count < 290; count++) {
		view.key("ArrowLeft");
	}
	assert.equal(view.screen()[4], `:echo ${"x".repeat(24)}`);
	assert.deepEqual(view.caret(), {x: 16, y: 4});
	view.key("Escape");
	assert.match(view.screen()[6], /^ +\d line \d of/);
});

test("on a small screen the tree's menu leaves its cursor's row showing", () => {
	const view = mount("README.md", 40, 10);
	view.type(":tree");
	view.key("Enter");
	const {x, y} = view.find("notes.txt");
	view.press(x, y);
	view.type("m");
	view.find("(d)elete");
	assert.equal(view.editor.sidebar.tree!.selected()?.name, "notes.txt");
	assert.ok(view.find("notes.txt").y < view.find("notes.txt:").y);
});

test("what a command lists is shown over the command line", () => {
	const view = mount();
	view.type(":e README.md");
	view.key("Enter");
	view.type(":ls");
	view.key("Enter");
	const notes = view.find('"notes.txt"');
	const readme = view.find('"README.md"');
	assert.equal(readme.y, notes.y + 1);
	assert.ok(readme.y < ROWS - 1);
	view.key("Escape");
	assert.throws(() => view.find('"notes.txt"'));
});

test("keys that wait for more are shown, and what may follow them after a moment", async () => {
	const view = mount();
	view.type("g");
	assert.match(view.screen()[ROWS - 1], /g *$/);
	assert.throws(() => view.find("gg"));
	await new Promise((resolve) => setTimeout(resolve, 500));
	view.find("gg");
	view.type("g");
	assert.throws(() => view.find("gg"));
	assert.doesNotMatch(view.screen()[ROWS - 1], /g/);
});

test("a recording says so until it's done", () => {
	const view = mount();
	view.type("qa");
	view.find("recording @a");
	view.type("q");
	assert.throws(() => view.find("recording @a"));
});

test("nonumber takes the numbers away, and the text their place", () => {
	const view = mount();
	assert.match(view.screen()[1], /^ +1 line 1 of/);
	view.type(":set nonumber");
	view.key("Enter");
	assert.match(view.screen()[1], /^line 1 of/);
	const {x, y} = view.find("line 3 of");
	view.press(x + 2, y);
	assert.deepEqual(view.editor.window.cursor, {line: 2, col: 2});
	assert.deepEqual(view.caret(), {x: 2, y});
});

test("a selection, and what a search found, are drawn apart from the rest", () => {
	const view = mount();
	view.type("j");
	const plain = view.styled()[2];
	view.type("vl");
	const selected = view.styled()[2];
	assert.notEqual(selected, plain);
	view.key("Escape");
	assert.equal(view.styled()[2], plain);
	view.type("/line 2 of");
	view.key("Enter");
	assert.notEqual(view.styled()[2], plain);
	assert.notEqual(view.styled()[2], selected);
	view.type(":nohlsearch");
	view.key("Enter");
	assert.equal(view.styled()[2], plain);
});

test("a search moves the view to what it finds, as it's typed", () => {
	const view = mount();
	view.type("/line 45");
	view.find("line 45 of");
	assert.deepEqual(view.caret(), {x: 8, y: ROWS - 1});
	view.key("Escape");
	assert.throws(() => view.find("line 45 of"));
	assert.match(view.screen()[1], /^ +1 line 1 of/);
});

test("a click on a folder's arrow opens and shuts it, and elsewhere on its row only takes it", () => {
	const view = withTree("README.md");
	const {x, y} = view.find("▸ src");
	view.press(x + 3, y);
	assert.throws(() => view.find("f01.ts"));
	assert.equal(view.editor.sidebar.tree!.selected()?.name, "src");
	view.press(x, y);
	view.find("▾ src");
	view.find("f01.ts");
	view.press(x, y);
	view.find("▸ src");
	assert.throws(() => view.find("f01.ts"));
});

test("the wheel scrolls what's under it, whichever has the keys", () => {
	const view = withTree();
	const tree = view.editor.sidebar.tree!;
	const {x, y} = view.find("▸ src");
	view.press(x, y, 2);
	assert.equal(view.editor.treeFocused, true);
	view.wheel(50, 10, 1);
	assert.equal(view.editor.window.top, 3);
	view.find(".. (up a dir)");
	view.wheel(5, 10, 1);
	assert.throws(() => view.find(".. (up a dir)"));
	assert.equal(view.editor.window.top, 3);
	assert.equal(view.editor.treeFocused, true);
	assert.ok(tree.cursor >= 3);
});

test("? shows the tree's keys over its rows, and again takes them away", () => {
	const view = withTree("README.md");
	view.type("?");
	const rows = view.screen().length;
	assert.equal(view.screen().length, rows);
	const help = view.screen().slice(2, 6).join("\n");
	view.type("?");
	assert.notEqual(view.screen().slice(2, 6).join("\n"), help);
});

test("Esc in the tree's search keeps what's found, and again puts the tree back", () => {
	const view = withTree("README.md");
	view.type("/f1");
	view.find("f10.ts");
	assert.throws(() => view.find("long.txt"));
	view.key("Escape");
	view.find("f10.ts");
	assert.equal(view.editor.sidebar.tree!.typing, false);
	view.key("Escape");
	view.find("▸ src");
	assert.throws(() => view.find("f10.ts"));
});

test("C-l draws everything again, the same", () => {
	const view = withTree();
	view.type(":vsplit");
	view.key("Enter");
	const before = view.styled().join("\n");
	view.key("l", {ctrlKey: true});
	assert.equal(view.styled().join("\n"), before);
});

test("the tree shut gives its columns to the panes, and opened takes them back", () => {
	const view = withTree();
	assert.match(view.screen()[0], /^\.\. \(up a dir\) +│notes\.txt/);
	view.key("n", {ctrlKey: true});
	assert.match(view.screen()[0], /^notes\.txt/);
	view.key("n", {ctrlKey: true});
	assert.match(view.screen()[0], /^\.\. \(up a dir\) +│notes\.txt/);
});
