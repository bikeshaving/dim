import assert from "node:assert/strict";
import {test} from "node:test";

import {Editor, type Host} from "../src/editor.ts";

const files: Record<string, string> = {
	"a.txt": "a1\na2\na3\n",
	"b.txt": "b1\nb2\nb3\n",
	"src/c.txt": "c1\n",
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
	dim.setSize(80, 23);
	dim.open("a.txt");
	return {dim, written, quits};
}

const names = (dim: Editor): string[] =>
	dim.bufferList().map((buffer) => buffer.name);

test("opening another file keeps the first in the buffer list, with its cursor", () => {
	const {dim} = editor();
	dim.feedKeys("jj:e b.txt<CR>");
	assert.deepEqual(names(dim), ["a.txt", "b.txt"]);
	assert.equal(dim.cursor.line, 0);
	dim.feedKeys(":b1<CR>");
	assert.equal(dim.filename, "a.txt");
	assert.equal(dim.cursor.line, 2);
});

test("<C-^> and :e # go back and forth between the last two buffers", () => {
	const {dim} = editor();
	dim.feedKeys(":e b.txt<CR>:e src/c.txt<CR><C-^>");
	assert.equal(dim.filename, "b.txt");
	dim.feedKeys("<C-^>");
	assert.equal(dim.filename, "src/c.txt");
	dim.feedKeys(":e #<CR>");
	assert.equal(dim.filename, "b.txt");
	dim.feedKeys("1<C-^>");
	assert.equal(dim.filename, "a.txt");
});

test(":bn and :bp go around the list, and :b finds a buffer by part of its name", () => {
	const {dim} = editor();
	dim.feedKeys(":e b.txt<CR>:e src/c.txt<CR>:bn<CR>");
	assert.equal(dim.filename, "a.txt");
	dim.feedKeys(":bp<CR>");
	assert.equal(dim.filename, "src/c.txt");
	dim.feedKeys(":b b.t<CR>");
	assert.equal(dim.filename, "b.txt");
	dim.feedKeys(":b txt<CR>");
	assert.match(dim.message?.text ?? "", /E93/);
	dim.feedKeys(":b zzz<CR>");
	assert.match(dim.message?.text ?? "", /E94/);
});

test("unsaved changes stay in their buffer when you leave it, and quitting asks about them", () => {
	const {dim, written, quits} = editor();
	dim.feedKeys("x:e b.txt<CR>");
	assert.equal(dim.filename, "b.txt");
	assert.deepEqual(dim.bufferList().map((buffer) => buffer.modified), [
		true,
		false,
	]);
	dim.feedKeys(":q<CR>");
	assert.equal(quits.length, 0);
	assert.match(dim.message?.text ?? "", /E162.*a\.txt/);
	// The buffer that stopped it is the one in hand now.
	assert.equal(dim.filename, "a.txt");
	dim.feedKeys(":ls<CR>");
	assert.match(dim.popup ?? "", /1 %a \+ "a\.txt"/);
	assert.match(dim.popup ?? "", /2 #h {3}"b\.txt"/);
	dim.feedKeys(":wqa<CR>");
	assert.deepEqual(written, ["a.txt"]);
	assert.equal(dim.filename, "a.txt");
	assert.equal(quits.length, 1);
});

test(":bd removes a buffer and shows another, but not when it has unsaved changes", () => {
	const {dim} = editor();
	dim.feedKeys(":e b.txt<CR>x:bd<CR>");
	assert.match(dim.message?.text ?? "", /E89/);
	dim.feedKeys(":bd!<CR>");
	assert.deepEqual(names(dim), ["a.txt"]);
	assert.equal(dim.filename, "a.txt");
	dim.feedKeys(":bd<CR>");
	assert.deepEqual(names(dim), ["[No Name]"]);
	assert.equal(dim.filename, undefined);
});

const shown = (dim: Editor): string[] => dim.tree!.rows.flatMap((row) =>
	(row.kind === "node" ? [dim.tree!.rowText(row).text.trim()] : []));

test("gb lists the open buffers in the tree, the current one last", () => {
	const {dim} = editor();
	dim.feedKeys(":e b.txt<CR>:e src/c.txt<CR>gb");
	assert.equal(dim.tree?.field, ":buffers");
	assert.deepEqual(shown(dim), ["b.txt", "a.txt", "▾ src/", "c.txt"]);
	dim.feedKeys("<CR>");
	assert.equal(dim.filename, "b.txt");
});

test(":tabnew opens a tab with its own panes, and gt and gT move between tabs", () => {
	const {dim} = editor();
	dim.feedKeys("<C-w>v:tabnew b.txt<CR>");
	assert.equal(dim.tabCount, 2);
	assert.equal(dim.tabIndex, 1);
	assert.equal(dim.windowCount, 1);
	assert.equal(dim.filename, "b.txt");
	dim.feedKeys("gt");
	assert.equal(dim.tabIndex, 0);
	assert.equal(dim.windowCount, 2);
	assert.equal(dim.filename, "a.txt");
	dim.feedKeys("gT");
	assert.equal(dim.filename, "b.txt");
	dim.feedKeys(":tabnew<CR>1gt");
	assert.equal(dim.tabIndex, 0);
	assert.deepEqual(dim.tabLabels().map((tab) => tab.name), [
		"a.txt",
		"b.txt",
		"[No Name]",
	]);
});

test(":q in a tab's last pane closes the tab, and :tabclose won't close the last one", () => {
	const {dim, quits} = editor();
	dim.feedKeys(":tabe b.txt<CR>x:q<CR>");
	assert.equal(dim.tabCount, 1);
	assert.equal(dim.filename, "a.txt");
	assert.equal(dim.tabLabels()[0].modified, false);
	dim.feedKeys(":tabclose<CR>");
	assert.match(dim.message?.text ?? "", /E784/);
	dim.feedKeys(":q<CR>");
	assert.equal(quits.length, 0);
	assert.match(dim.message?.text ?? "", /E162.*b\.txt/);
});

test("<C-w>T moves a pane to a new tab, and :tabmove and :tabonly rearrange tabs", () => {
	const {dim} = editor();
	dim.feedKeys(":vsplit b.txt<CR><C-w>T");
	assert.equal(dim.tabCount, 2);
	assert.equal(dim.windowCount, 1);
	assert.equal(dim.filename, "b.txt");
	dim.feedKeys(":tabmove 0<CR>");
	assert.deepEqual(dim.tabLabels().map((tab) => tab.name), ["b.txt", "a.txt"]);
	assert.equal(dim.tabIndex, 0);
	dim.feedKeys(":tabonly<CR>");
	assert.equal(dim.tabCount, 1);
	assert.equal(dim.filename, "b.txt");
	assert.deepEqual(names(dim), ["a.txt", "b.txt"]);
});

test("tabs showing the same file share its text", () => {
	const {dim} = editor();
	dim.feedKeys(":tabe a.txt<CR>dd");
	dim.feedKeys("gt");
	assert.deepEqual(dim.lines, ["a2", "a3"]);
	assert.equal(dim.tabLabels().every((tab) => tab.modified), true);
});

test("% and # in a file name stand for the current and previous file, with :h, :t, :r, and :e", () => {
	const {dim, written} = editor();
	dim.feedKeys(":e src/c.txt<CR>:w %:r.bak<CR>");
	assert.deepEqual(written, ["src/c.bak"]);
	dim.feedKeys(":e %:h/../b.txt<CR>");
	assert.equal(dim.filename, "b.txt");
	dim.feedKeys(":vsplit #<CR>");
	assert.equal(dim.filename, "src/c.txt");
	dim.feedKeys("x:e %<CR>");
	assert.match(dim.message?.text ?? "", /E37/);
	dim.feedKeys(":e! %<CR>");
	assert.deepEqual(dim.lines, ["c1"]);
	dim.feedKeys(":w \\%<CR>");
	assert.equal(written.at(-1), "%");
	dim.feedKeys(":tabnew<CR>:e %<CR>");
	assert.match(dim.message?.text ?? "", /E499/);
});

test("each buffer keeps its own text, history and marks, whichever is in hand", () => {
	const {dim} = editor();
	dim.feedKeys("xma:e! b.txt<CR>jdd");
	assert.deepEqual(dim.lines, ["b1", "b3"]);
	assert.equal(dim.buffer.filename, "b.txt");
	assert.deepEqual(
		dim.buffers.map((buffer) => [
			buffer.filename,
			buffer.lines.length,
			buffer.version !== buffer.savedVersion,
		]),
		[["a.txt", 3, true], ["b.txt", 2, true]],
	);
	dim.feedKeys(":b! a.txt<CR>");
	assert.deepEqual(dim.lines, ["1", "a2", "a3"]);
	assert.deepEqual(dim.marks.get("a"), {line: 0, col: 0});
	dim.feedKeys("u");
	assert.deepEqual(dim.lines, ["a1", "a2", "a3"]);
	dim.feedKeys(":b! b.txt<CR>u");
	assert.deepEqual(dim.lines, ["b1", "b2", "b3"]);
});

test("an editor from before buffers were objects hands its fields to the buffer in hand", () => {
	const {dim} = editor();
	dim.feedKeys(":e b.txt<CR>:b a.txt<CR>x");
	// As such an editor was: the fields its own, and each buffer a plain record.
	const live = dim as unknown as Record<string, unknown>;
	const records = dim.buffers.map((buffer) => ({...buffer}));
	const shown = records[dim.buffers.indexOf(dim.buffer)];
	for (const key of Object.keys(shown)) {
		if (key !== "number" && key !== "place") {
			Object.defineProperty(live, key, {
				value: (shown as Record<string, unknown>)[key],
				writable: true,
				enumerable: true,
				configurable: true,
			});
		}
	}
	dim.windows[0].buffer = shown as never;
	dim.buffers = records as never;
	dim.rehome();
	assert.equal(Object.hasOwn(live, "lines"), false);
	assert.deepEqual(dim.lines, ["1", "a2", "a3"]);
	dim.feedKeys("u:b b.txt<CR>");
	assert.deepEqual(dim.lines, ["b1", "b2", "b3"]);
	dim.feedKeys(":b a.txt<CR>");
	assert.deepEqual(dim.lines, ["a1", "a2", "a3"]);
});
