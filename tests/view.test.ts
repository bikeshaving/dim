import assert from "node:assert/strict";
import {test} from "node:test";

import {TermDOM} from "@b9g/termdom";

import {Editor, type Host} from "../src/editor.ts";
import type {Entry} from "../src/tree.ts";
import {mountView} from "../src/view.ts";

// The view itself, on a terminal that's only a size: keys and the mouse
// reach it as the events a terminal's would be, and the screen is read
// back as its rows of text.
const COLS = 80;
const ROWS = 24;

const FILES: Record<string, string> = {
	"/p/README.md": "# Hi\n",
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

function host(): Host {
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
	// The rows of the screen, as text.
	screen(): string[];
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

function mount(file = "notes.txt"): Mounted {
	const term = new TermDOM({
		transport: {
			cols: COLS,
			rows: ROWS,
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
	const editor = new Editor(host());
	editor.open(file);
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
		screen,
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
