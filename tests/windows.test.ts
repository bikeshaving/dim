import assert from "node:assert/strict";
import {test} from "node:test";

import {Editor, type Host} from "../src/editor.ts";
import * as Screen from "../src/screen.ts";
import * as Windows from "../src/windows.ts";

const files: Record<string, string> = {
	"a.txt": "a1\na2\na3\n",
	"b.txt": "b1\nb2\nb3\n",
};

function editor(): {dim: Editor; written: string[]; quits: number[]} {
	const written: string[] = [];
	const quits: number[] = [];
	const host: Host = {
		read: (path) => files[path],
		write: (path) => {
			written.push(path);
		},
		exists: (path) => path in files,
		quit: () => {
			quits.push(1);
		},
		list: () => [],
		cwd: () => "/p",
	};
	const dim = new Editor(host);
	Screen.setSize(dim, 80, 23);
	dim.open("a.txt");
	return {dim, written, quits};
}

const shown = (dim: Editor, id: number): string | undefined =>
	Windows.withWindow(dim, id, () => dim.buffer.filename);

test(":vsplit opens a file beside the current one, and <C-w>l and <C-w>h move between them", () => {
	const {dim} = editor();
	dim.feedKeys(":vsplit b.txt<CR>");
	assert.equal(dim.windowCount, 2);
	assert.equal(dim.buffer.filename, "b.txt");
	const [left, right] = Windows.windowIds(dim);
	assert.equal(dim.layout.current, left);
	assert.equal(shown(dim, right), "a.txt");
	dim.feedKeys("jj<C-w>l");
	assert.equal(dim.layout.current, right);
	assert.equal(dim.buffer.filename, "a.txt");
	assert.equal(dim.window.cursor.line, 0);
	dim.feedKeys("<C-w>h");
	assert.equal(dim.buffer.filename, "b.txt");
	assert.equal(dim.window.cursor.line, 2);
});

test("windows split the space, with a separator column between side-by-side ones", () => {
	const {dim} = editor();
	dim.feedKeys(":vsplit<CR>:split<CR>");
	const rects = Windows.windowRects(dim, 81, 24);
	assert.deepEqual(
		rects.map(({x, y, width, height}) => [x, y, width, height]),
		[[0, 0, 40, 12], [0, 12, 40, 12], [41, 0, 40, 24]],
	);
});

test("<C-w>j and <C-w>k move between stacked windows", () => {
	const {dim} = editor();
	dim.feedKeys("<C-w>s");
	const [top, bottom] = Windows.windowIds(dim);
	assert.equal(dim.layout.current, top);
	dim.feedKeys("<C-w>j");
	assert.equal(dim.layout.current, bottom);
	dim.feedKeys("<C-w>k");
	assert.equal(dim.layout.current, top);
	dim.feedKeys("<C-w>p");
	assert.equal(dim.layout.current, bottom);
});

test("two windows on one file share its text and undo, but not the cursor", () => {
	const {dim} = editor();
	dim.feedKeys("<C-w>v");
	const [left, right] = Windows.windowIds(dim);
	dim.feedKeys("Gdd");
	assert.deepEqual(Windows.withWindow(dim, right, () => dim.buffer.lines), [
		"a1",
		"a2",
	]);
	dim.feedKeys("<C-w>l");
	assert.equal(dim.layout.current, right);
	assert.equal(dim.window.cursor.line, 0);
	assert.equal(dim.buffer.modified, true);
	dim.feedKeys("u");
	assert.deepEqual(Windows.withWindow(dim, left, () => dim.buffer.lines), [
		"a1",
		"a2",
		"a3",
	]);
	assert.equal(Windows.withWindow(dim, left, () => dim.buffer.modified), false);
});

test("editing another file in one window leaves the other window alone", () => {
	const {dim} = editor();
	dim.feedKeys("<C-w>vx:e b.txt<CR>");
	const [, right] = Windows.windowIds(dim);
	assert.equal(dim.buffer.filename, "b.txt");
	assert.equal(shown(dim, right), "a.txt");
	assert.deepEqual(Windows.withWindow(dim, right, () => dim.buffer.lines), [
		"1",
		"a2",
		"a3",
	]);
	dim.feedKeys(":e a.txt<CR>");
	assert.deepEqual(dim.buffer.lines, ["1", "a2", "a3"]);
});

test("with nohidden, :q closes the window, and only refuses when its changes would be lost", () => {
	const {dim, quits} = editor();
	dim.feedKeys(":set nohidden<CR>:vsplit b.txt<CR>x:q<CR>");
	assert.equal(dim.windowCount, 2);
	assert.match(dim.ui.message?.text ?? "", /E37/);
	dim.feedKeys("u<C-w>vx:q<CR>");
	assert.equal(dim.windowCount, 2);
	assert.equal(dim.buffer.filename, "b.txt");
	dim.feedKeys(":q!<CR>");
	assert.equal(dim.windowCount, 1);
	assert.equal(dim.buffer.filename, "a.txt");
	assert.equal(quits.length, 0);
	dim.feedKeys(":q<CR>");
	assert.equal(quits.length, 1);
});

test("with nohidden, :only closes the other windows unless they hold changes", () => {
	const {dim} = editor();
	dim.feedKeys(":set nohidden<CR>:vsplit b.txt<CR>x<C-w>l:split<CR><C-w>o");
	assert.equal(dim.windowCount, 2);
	assert.match(dim.ui.message?.text ?? "", /E445/);
	dim.feedKeys(":only!<CR>");
	assert.equal(dim.windowCount, 1);
	assert.equal(dim.buffer.filename, "a.txt");
});

test(":qa refuses while any window has changes, and :wqa writes them all", () => {
	const {dim, written, quits} = editor();
	dim.feedKeys(":vsplit b.txt<CR>x<C-w>lx:qa<CR>");
	assert.equal(quits.length, 0);
	assert.match(dim.ui.message?.text ?? "", /E162/);
	dim.feedKeys(":wqa<CR>");
	assert.deepEqual(written.sort(), ["a.txt", "b.txt"]);
	assert.equal(quits.length, 1);
});

test("<C-w>c can't close the last window, and <C-w>n opens an empty one", () => {
	const {dim} = editor();
	dim.feedKeys("<C-w>c");
	assert.match(dim.ui.message?.text ?? "", /E444/);
	dim.feedKeys("<C-w>n");
	assert.equal(dim.windowCount, 2);
	assert.equal(dim.buffer.filename, undefined);
	assert.deepEqual(dim.buffer.lines, [""]);
	dim.feedKeys("<C-w>c");
	assert.equal(dim.windowCount, 1);
	assert.equal(dim.buffer.filename, "a.txt");
});

test("<C-w>w goes through the tree, each window, and the terminal", () => {
	const {dim} = editor();
	dim.feedKeys("<C-w>v:Tree<CR>");
	const [left, right] = Windows.windowIds(dim);
	const seen: string[] = [];
	for (let i = 0; i < 3; i++) {
		dim.feedKeys("<C-w>w");
		seen.push(
			dim.layout.focus === "editor"
				? String(dim.layout.current)
				: dim.layout.focus,
		);
	}
	assert.deepEqual(seen, [String(left), String(right), "tree"]);
	dim.feedKeys("<C-w>l");
	assert.equal(dim.layout.current, left);
});

test("<C-v> in the finder opens the pick beside the current file", () => {
	const {dim} = editor();
	dim.openPicker("Files", [{label: "b.txt", path: "b.txt"}]);
	dim.feedKeys("<C-v>");
	assert.equal(dim.windowCount, 2);
	assert.equal(dim.buffer.filename, "b.txt");
	assert.equal(shown(dim, Windows.windowIds(dim)[1]), "a.txt");
});

test("<C-w>> and <C-w>+ grow the window, taking room from its neighbor", () => {
	const {dim} = editor();
	dim.feedKeys("<C-w>v<C-w>s");
	Windows.windowRects(dim, 81, 24);
	dim.feedKeys("5<C-w>>3<C-w>+");
	const sizes = () =>
		Windows.windowRects(dim, 81, 24).map(({width, height}) => [width, height]);
	assert.deepEqual(sizes(), [[45, 15], [45, 9], [35, 24]]);
	dim.feedKeys("<C-w><<C-w>-");
	assert.deepEqual(sizes(), [[44, 14], [44, 10], [36, 24]]);
	dim.feedKeys("<C-w>=");
	assert.deepEqual(sizes(), [[40, 12], [40, 12], [40, 24]]);
});

test(":resize and :vertical resize set a size, and <C-w>_ and <C-w>| take all the room", () => {
	const {dim} = editor();
	dim.feedKeys("<C-w>v<C-w>s");
	Windows.windowRects(dim, 81, 24);
	dim.feedKeys(":resize 5<CR>:vertical resize 20<CR>");
	const sizes = () =>
		Windows.windowRects(dim, 81, 24).map(({width, height}) => [width, height]);
	assert.deepEqual(sizes(), [[20, 6], [20, 18], [60, 24]]);
	dim.feedKeys(":res +2<CR>:vert res -4<CR>");
	assert.deepEqual(sizes(), [[16, 8], [16, 16], [64, 24]]);
	dim.feedKeys("<C-w>_<C-w>|");
	assert.deepEqual(sizes(), [[79, 22], [79, 2], [1, 24]]);
	dim.feedKeys("<C-w>j:q<CR>");
	assert.deepEqual(sizes(), [[40, 24], [40, 24]]);
});

test("yanks also go to the system clipboard, deletes don't, and :set clipboard= turns it off", () => {
	const copied: string[] = [];
	const dim = new Editor({
		read: () => "one\ntwo\n",
		write: () => {},
		exists: () => true,
		quit: () => {},
		copy: (text) => copied.push(text),
	});
	dim.open("a.txt");
	dim.feedKeys("yyjvy");
	assert.deepEqual(copied, ["one\n", "t"]);
	dim.feedKeys("dd");
	assert.equal(copied.length, 2);
	dim.feedKeys(":set clipboard=<CR>uyy");
	assert.equal(copied.length, 2);
	dim.feedKeys('G"+yy');
	assert.deepEqual(copied.at(-1), "two\n");
});

test("the first delete is put back by p, not what was copied before it", () => {
	let system = "copied before";
	let read = 0;
	const dim = new Editor({
		read: () => "one\ntwo\n",
		write: () => {},
		exists: () => true,
		quit: () => {},
		copy: (text) => {
			system = text;
		},
		clipboard: () => {
			read++;
			return system;
		},
	});
	dim.feedKeys(":e a.txt<CR>ddp");
	assert.deepEqual(dim.buffer.lines.slice(0, 2), ["two", "one"]);
	// Copied after it, it's the text p puts.
	system = "after";
	dim.feedKeys("p");
	assert.equal(dim.buffer.lines[1], "oafterne");
	// The clipboard is read once for the first delete, and not again for
	// the next.
	const before = read;
	dim.feedKeys("x");
	assert.equal(read, before);
});

test("p puts what another program copied, until dim yanks or deletes something itself", () => {
	let system = "outside";
	const dim = new Editor({
		read: () => "one\ntwo\n",
		write: () => {},
		exists: () => true,
		quit: () => {},
		copy: (text) => {
			system = text;
		},
		clipboard: () => system,
	});
	dim.feedKeys(":e a.txt<CR>p");
	assert.equal(dim.buffer.lines[0], "ooutsidene");
	dim.feedKeys("x");
	dim.feedKeys("p");
	assert.equal(dim.buffer.lines[0], "ooutsidnee");
	system = "line\n";
	dim.feedKeys("p");
	assert.deepEqual(dim.buffer.lines.slice(0, 2), ["ooutsidnee", "line"]);
	dim.feedKeys("yiwj");
	system = "other";
	dim.feedKeys('"+P');
	assert.equal(dim.buffer.lines[2], "othertwo");
	dim.feedKeys(":set clipboard=<CR>yiw");
	system = "again";
	dim.feedKeys("P");
	assert.equal(dim.buffer.lines[2], "othertwoothertwo");
});
