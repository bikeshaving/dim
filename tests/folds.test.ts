import assert from "node:assert/strict";
import {test} from "node:test";

import {Editor, type Host} from "../src/editor.ts";
import * as Folding from "../src/folding.ts";
import {Folds, indentFolds, patchLines} from "../src/folds.ts";
import * as Screen from "../src/screen.ts";

const host: Host = {
	read: () => undefined,
	write: () => {},
	exists: () => false,
	quit: () => {},
};

function edit(text: string, keys: string, height = 23): Editor {
	const editor = new Editor(host);
	Screen.setSize(editor, 80, height);
	editor.load(text);
	editor.feedKeys(keys);
	return editor;
}

const CODE = [
	"function a() {",
	"  one",
	"  two",
	"  three",
	"}",
	"",
	"function b() {",
	"  four",
	"    five",
	"    six",
	"  seven",
	"}",
].join("\n");
const DEEP = CODE.replace("    six\n", "    six\n    more\n");
const PLAIN = Array.from({length: 40}, (_, i) => `line ${i}`).join("\n");

function rows(editor: Editor, count: number): number[] {
	const out: number[] = [];
	for (let i = 0, line = editor.window.top;
		i < count && line <= editor.buffer.last;
		i++) {
		out.push(line);
		line = Folding.nextRow(editor.buffer, line);
	}
	return out;
}

test("indent folds nest and leave out the lines that open and close a block", () => {
	const folds = new Folds();
	folds.set(indentFolds(CODE.split("\n"), 2, 4));
	folds.set(indentFolds(DEEP.split("\n"), 2, 4));
	assert.deepEqual(folds.list.map((fold) => [fold.from, fold.to, fold.depth]), [
		[1, 3, 1],
		[7, 11, 1],
		[8, 10, 2],
	]);
});

test("a fold that would hide only one line is left out", () => {
	assert.deepEqual(
		indentFolds(CODE.split("\n"), 2, 4).map((fold) => [fold.from, fold.to]),
		[[1, 3], [7, 10]],
	);
});

test("a blank line takes the lower level of its neighbors", () => {
	assert.deepEqual(
		indentFolds(["a", "  b", "", "  c", "", "d"], 2, 4).map((fold) => [
			fold.from,
			fold.to,
		]),
		[[1, 3]],
	);
});

test("a tab indent counts by tabstop", () => {
	assert.deepEqual(
		indentFolds(["a", "\tb", "\tc", "\td"], 4, 4).map((fold) => [
			fold.from,
			fold.to,
		]),
		[[1, 3]],
	);
});

test("nothing is folded when a file opens", () => {
	const editor = edit(CODE, "");
	assert.equal(editor.buffer.folds.hasClosed, false);
	assert.deepEqual(rows(editor, 99), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
});

test("zc closes the fold and leaves the cursor on its count row", () => {
	const editor = edit(CODE, "jjzc");
	assert.equal(editor.window.cursor.line, 2);
	assert.equal(Folding.isFoldMarker(editor.buffer, 2), true);
	assert.deepEqual(rows(editor, 99), [0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11]);
	assert.equal(Folding.isFoldMarker(editor.buffer, 2), true);
	assert.equal(Folding.isFoldMarker(editor.buffer, 1), false);
	assert.equal(Folding.foldPreview(editor.buffer, 2), 2);
	assert.equal(Folding.foldText(editor.buffer, 1), "··· 1 more line");
	assert.equal(Folding.foldText(editor.buffer, 0), "");
});

test("zc on a line in no fold is an error", () => {
	const editor = edit(CODE, "zc");
	assert.equal(editor.ui.message?.text, "E490: No fold found");
});

test("zc closes one level at a time and zo opens one", () => {
	const editor = edit(DEEP, "8Gjzc");
	assert.equal(editor.buffer.folds.closedAt(9)?.from, 8);
	editor.feedKeys("zc");
	assert.equal(editor.window.cursor.line, 8);
	assert.deepEqual(rows(editor, 99).slice(7), [7, 8, 12]);
	editor.feedKeys("zo");
	assert.equal(editor.buffer.folds.closedAt(9)?.from, 8);
	assert.equal(editor.buffer.folds.closedAt(7), undefined);
	editor.feedKeys("jzo");
	assert.equal(editor.buffer.folds.hasClosed, false);
});

test("za toggles, zM closes all, zR opens all", () => {
	const editor = edit(CODE, "jza");
	assert.equal(editor.buffer.folds.closedAt(2)?.from, 1);
	editor.feedKeys("za");
	assert.equal(editor.buffer.folds.hasClosed, false);
	editor.feedKeys("zM");
	assert.deepEqual(rows(editor, 99), [0, 1, 2, 4, 5, 6, 7, 8, 11]);
	editor.feedKeys("zR");
	assert.deepEqual(rows(editor, 99).length, 12);
});

test("zm and zr step through levels", () => {
	const editor = edit(DEEP, "zm");
	assert.equal(editor.buffer.folds.closedAt(9)?.from, 8);
	assert.equal(editor.buffer.folds.closedAt(2), undefined);
	editor.feedKeys("zm");
	assert.deepEqual(rows(editor, 99), [0, 1, 2, 4, 5, 6, 7, 8, 12]);
	editor.feedKeys("zr");
	assert.equal(editor.buffer.folds.closedAt(9)?.from, 8);
	assert.equal(editor.buffer.folds.closedAt(7), undefined);
});

test("j and k stop on the count row and then step past the fold", () => {
	const editor = edit(CODE, "jzcj");
	assert.equal(editor.window.cursor.line, 2);
	assert.equal(editor.buffer.folds.hasClosed, true);
	editor.feedKeys("j");
	assert.equal(editor.window.cursor.line, 4);
	editor.feedKeys("k");
	assert.equal(editor.window.cursor.line, 2);
	editor.feedKeys("kk");
	assert.equal(editor.window.cursor.line, 0);
	editor.feedKeys("3j");
	assert.equal(editor.window.cursor.line, 4);
});

test("on the count row, h and l move through the indent, l past it opens the fold, and dd takes the whole fold", () => {
	const moving = edit(CODE, "jzcjl");
	assert.equal(moving.buffer.folds.hasClosed, true);
	assert.equal(Folding.markerColumn(moving), 1);
	moving.feedKeys("l");
	assert.equal(Folding.markerColumn(moving), 2);
	moving.feedKeys("hh");
	assert.equal(Folding.markerColumn(moving), 0);
	moving.feedKeys("^");
	assert.equal(Folding.markerColumn(moving), 2);
	moving.feedKeys("kj");
	assert.equal(Folding.markerColumn(moving), 2);
	moving.feedKeys("l");
	assert.equal(moving.buffer.folds.hasClosed, false);
	assert.deepEqual(moving.window.cursor, {line: 2, col: 2});
	assert.equal(edit(CODE, "jzcjzo").window.cursor.line, 2);
	const deleted = edit(CODE, "jzcjdd");
	assert.deepEqual(deleted.buffer.lines.slice(0, 2), ["function a() {", "}"]);
	const typed = edit(CODE, "jzcjix<Esc>");
	assert.equal(typed.buffer.lines[2], "x  two");
});

test("zc from the count row closes the outer fold and goes to that fold's count row", () => {
	const editor = edit(DEEP, "10Gzc");
	assert.equal(editor.window.cursor.line, 9);
	assert.equal(editor.buffer.folds.closedAt(9)?.from, 8);
	editor.feedKeys("zc");
	assert.equal(editor.window.cursor.line, 8);
	assert.equal(editor.buffer.folds.closedAt(8)?.from, 7);
});

test("h and l open a closed fold, and a jump into one lands on its count row", () => {
	assert.equal(edit(CODE, "jzcl").buffer.folds.hasClosed, false);
	const editor = edit(PLAIN, ":5,30fold<CR>:1<CR>:20<CR>");
	assert.equal(editor.window.cursor.line, 5);
	assert.equal(editor.buffer.folds.hasClosed, true);
});

test("a search opens the fold it lands in", () => {
	const editor = edit(CODE, "jzcgg/two<CR>");
	assert.equal(editor.window.cursor.line, 2);
	assert.equal(editor.buffer.folds.hasClosed, false);
});

test("entering insert mode opens the fold", () => {
	const editor = edit(CODE, "jzcix");
	assert.equal(editor.buffer.folds.hasClosed, false);
	assert.equal(editor.buffer.lines[1], "x  one");
});

test("dd deletes a closed fold whole and u brings it back", () => {
	const editor = edit(CODE, "jzcdd");
	assert.deepEqual(editor.buffer.lines.slice(
		0,
		3,
	), ["function a() {", "}", ""]);
	editor.feedKeys("u");
	assert.equal(editor.buffer.lines.join("\n"), CODE);
});

test("any operator takes the whole closed fold", () => {
	assert.equal(edit(CODE, "jzcx").buffer.lines.length, 9);
	const editor = edit(CODE, "jzcyyGp");
	assert.deepEqual(editor.buffer.lines.slice(-3), [
		"  one",
		"  two",
		"  three",
	]);
});

test("a count on dd counts rows", () => {
	assert.deepEqual(edit(CODE, "jzc2dd").buffer.lines.slice(0, 2), [
		"function a() {",
		"}",
	]);
	assert.deepEqual(edit(CODE, "jzc3dd").buffer.lines.slice(0, 2), [
		"function a() {",
		"",
	]);
});

test("o and p go below a closed fold", () => {
	const opened = edit(CODE, "jzcofresh<Esc>");
	assert.equal(opened.buffer.lines[4], "  fresh");
	const put = edit(CODE, "yyjzcp");
	assert.equal(put.buffer.lines[4], "function a() {");
});

test("zf makes a closed fold from a motion and shifts over edits above", () => {
	const editor = edit(PLAIN, "10Gzf4j");
	assert.equal(editor.buffer.foldmethod, "manual");
	assert.deepEqual(
		editor.buffer.folds.list.map((fold) => [fold.from, fold.to]),
		[[9, 13]],
	);
	editor.feedKeys("ggOnew<Esc>");
	assert.deepEqual(
		editor.buffer.folds.list.map((fold) => [fold.from, fold.to]),
		[[10, 14]],
	);
	editor.feedKeys("dd");
	assert.deepEqual(
		editor.buffer.folds.list.map((fold) => [fold.from, fold.to]),
		[[9, 13]],
	);
});

test("zF, visual zf, zfip and :fold make folds", () => {
	assert.deepEqual(
		edit(PLAIN, "3zF").buffer.folds.list.map((fold) => [fold.from, fold.to]),
		[[0, 2]],
	);
	assert.deepEqual(
		edit(PLAIN, "Vjjzf").buffer.folds.list.map((fold) => [fold.from, fold.to]),
		[[0, 2]],
	);
	assert.equal(edit(CODE, "zfip").buffer.folds.closedAt(2)?.to, 4);
	assert.deepEqual(
		edit(PLAIN, ":2,4fold<CR>").buffer.folds.list.map((fold) => [
			fold.from,
			fold.to,
		]),
		[[1, 3]],
	);
});

test("a fold that overlaps another grows to hold it", () => {
	const editor = edit(PLAIN, ":3,6fold<CR>:5,9fold<CR>");
	assert.deepEqual(
		editor.buffer.folds.list.map((fold) => [fold.from, fold.to]),
		[[2, 8], [2, 5]],
	);
});

test("zd removes one fold and keeps what is inside, zD removes all of it", () => {
	const nested = ":2,4fold<CR>:1,6fold<CR>";
	const one = edit(PLAIN, `${nested}zd`);
	assert.deepEqual(one.buffer.folds.list.map((fold) => [fold.from, fold.to]), [
		[1, 3],
	]);
	assert.deepEqual(edit(PLAIN, `${nested}zD`).buffer.folds.list, []);
	assert.deepEqual(edit(PLAIN, `${nested}zE`).buffer.folds.list, []);
});

test("zn turns folding off and zN turns it back on", () => {
	const editor = edit(CODE, "jzczn");
	assert.equal(editor.buffer.folds.hasClosed, false);
	editor.feedKeys("zN");
	assert.equal(editor.buffer.folds.closedAt(2)?.from, 1);
});

test("zj, zk, [z and ]z move between fold edges", () => {
	assert.equal(edit(CODE, "zj").window.cursor.line, 1);
	assert.equal(edit(DEEP, "Gzk").window.cursor.line, 11);
	assert.equal(edit(DEEP, "9G]z").window.cursor.line, 10);
	assert.equal(edit(DEEP, "10G[z").window.cursor.line, 8);
});

test("closed indent folds stay closed through edits above them", () => {
	const editor = edit(CODE, "8Gzcgg");
	assert.equal(editor.buffer.folds.closedAt(8)?.from, 7);
	editor.feedKeys("Onew<Esc>");
	assert.equal(editor.buffer.folds.closedAt(9)?.from, 8);
	editor.feedKeys("u");
	assert.equal(editor.buffer.lines.join("\n"), CODE);
});

test(":set foldmethod and foldlevel apply at once", () => {
	const editor = edit(DEEP, ":set fdl=0<CR>");
	assert.deepEqual(rows(editor, 99), [0, 1, 2, 4, 5, 6, 7, 8, 12]);
	editor.feedKeys(":set fdl=1<CR>");
	assert.equal(editor.buffer.folds.closedAt(9)?.from, 8);
	assert.equal(editor.buffer.folds.closedAt(2), undefined);
	const manual = edit(CODE, ":set fdm=manual<CR>jzc");
	assert.equal(manual.ui.message?.text, "E490: No fold found");
	assert.equal(edit(CODE, ":set fdm=marker<CR>").ui.message?.error, true);
});

test("the view scrolls by rows", () => {
	const editor = edit(PLAIN, ":3,30fold<CR>:1<CR>", 10);
	editor.feedKeys("<C-e>");
	assert.equal(editor.window.top, 1);
	editor.feedKeys("<C-e>");
	assert.equal(editor.window.top, 2);
	editor.feedKeys("<C-e>");
	assert.equal(editor.window.top, 3);
	editor.feedKeys("<C-e>");
	assert.equal(editor.window.top, 30);
	editor.feedKeys("<C-y>");
	assert.equal(editor.window.top, 3);
	editor.feedKeys("G");
	assert.equal(editor.window.cursor.line, 39);
	assert.equal(editor.window.top, 30);
	editor.feedKeys("gg<C-d>");
	assert.equal(editor.window.cursor.line, 34);
});

test("H, M and L count rows", () => {
	const editor = edit(PLAIN, ":3,30fold<CR>:1<CR>:set so=0<CR>", 10);
	editor.feedKeys("L");
	assert.equal(editor.window.cursor.line, 35);
	editor.feedKeys("M");
	assert.equal(editor.window.cursor.line, 30);
	editor.feedKeys("H");
	assert.equal(editor.window.cursor.line, 0);
});

test("the ruler counts rows", () => {
	const editor = edit(PLAIN, ":3,35fold<CR>:1<CR>", 10);
	assert.equal(Screen.ruler(editor).percent, "All");
});

test("a new file drops the old folds", () => {
	const editor = edit(CODE, "jzc");
	editor.load("a\n  b\n  c");
	assert.equal(editor.buffer.folds.hasClosed, false);
});

test("random edits keep folds in bounds and the cursor on a visible row", () => {
	let seed = 7;
	const random = (n: number): number => {
		seed = (seed * 1103515245 + 12345) & 0x7fffffff;
		return seed % n;
	};
	const keys = [
		"j",
		"k",
		"G",
		"gg",
		"zc",
		"zo",
		"za",
		"zM",
		"zR",
		"zm",
		"zr",
		"dd",
		"ofoo<Esc>",
		"O  bar<Esc>",
		">>",
		"<<",
		"u",
		"<C-r>",
		"zfj",
		"zd",
		"zE",
		"x",
		"p",
		"J",
		"<C-d>",
		"<C-u>",
		":set fdm=indent<CR>",
		"L",
		"H",
		"M",
		"zj",
		"zk",
		"Vjd",
		"3dd",
	];
	for (let round = 0; round < 20; round++) {
		const editor = edit(`${CODE}\n${CODE}`, "", 8);
		for (let step = 0; step < 200; step++) {
			const key = keys[random(keys.length)];
			editor.feedKeys(key);
			editor.feedKeys("<Esc>");
			for (const fold of editor.buffer.folds.list) {
				assert.ok(
					fold.from >= 0 &&
					fold.from < fold.to &&
					fold.to <= editor.buffer.last,
					`${key}: fold ${fold.from}-${fold.to} of ${editor.buffer.last}`,
				);
			}
			assert.equal(
				Folding.rowStart(editor.buffer, editor.window.cursor.line),
				editor.window.cursor.line,
				key,
			);
			assert.equal(
				Folding.rowStart(editor.buffer, editor.window.top),
				editor.window.top,
				key,
			);
			assert.ok(editor.window.cursor.line >= editor.window.top, key);
			assert.ok(
				Folding.rowCount(
					editor.buffer,
					editor.window.top,
					editor.window.cursor.line,
				) < editor.window.height,
				key,
			);
		}
	}
});

test("patchLines keeps a copy equal to the lines", () => {
	const saved = ["a", "b", "c", "d"];
	assert.deepEqual(patchLines(saved, ["a", "x", "y", "c", "d"]), {
		first: 1,
		oldLast: 1,
		nextLast: 2,
	});
	assert.deepEqual(saved, ["a", "x", "y", "c", "d"]);
	assert.deepEqual(patchLines(saved, ["a", "d"]), {
		first: 1,
		oldLast: 3,
		nextLast: 0,
	});
	assert.deepEqual(saved, ["a", "d"]);
	assert.equal(patchLines(saved, ["a", "d"]), undefined);
});

function typed(text: string, keys: string, filetype = "typescript"): Editor {
	return edit(text, `:set ft=${filetype}<CR>${keys}`);
}

test("syntax folds close from the line that opens a block and leave its closer", () => {
	const editor = typed(CODE, "zc");
	assert.equal(editor.buffer.folds.closedAt(0)?.from, 0);
	assert.equal(editor.buffer.folds.closedAt(3)?.to, 3);
	assert.deepEqual(rows(editor, 99).slice(0, 3), [0, 1, 4]);
	assert.equal(Folding.foldPreview(editor.buffer, 1), 1);
	assert.equal(Folding.foldText(editor.buffer, 0), "··· 2 more lines");
});

test("syntax folds nest, and a fold is kept when a line above changes", () => {
	const text = "class A {\n  m() {\n    x();\n    y();\n  }\n}\n";
	const editor = typed(text, "2Gzc");
	assert.equal(editor.buffer.folds.closedAt(2)?.from, 1);
	editor.feedKeys("ggOnew<Esc>");
	assert.equal(editor.buffer.folds.closedAt(3)?.from, 2);
});

test("a parameter's multi-line type folds up to its closing line", () => {
	const editor = typed(
		"function f(message: {\n  a: 1;\n  b: 2;\n  c: 3;\n}): void {\n  x;\n}",
		"jzc",
		"typescript",
	);
	assert.equal(editor.buffer.folds.closedAt(1)?.to, 3);
});

test("syntax folds cover objects, arrays and comments, and python bodies", () => {
	assert.equal(
		typed("const a = [\n  1,\n  2,\n];", "zc").buffer.folds.closedAt(1)?.to,
		2,
	);
	assert.equal(
		typed("/* one\n two\n three */\nx", "zc").buffer.folds.closedAt(2)?.to,
		2,
	);
	assert.equal(
		typed(
			"def f():\n  a = 1\n  b = 2\nx = 1",
			"zc",
			"python",
		).buffer.folds.closedAt(2)?.to,
		2,
	);
});

test("zc on a block's closing line closes that block, not the one around it", () => {
	const text = "function f() {\n  if (x) {\n    a();\n    b();\n  }\n  c();\n}\n";
	const editor = typed(text, "5Gzc");
	assert.equal(editor.buffer.folds.closedAt(2)?.from, 1);
	assert.equal(editor.buffer.folds.closedAt(0), undefined);
	assert.equal(editor.window.cursor.line, 4);
	editor.feedKeys("ix<Esc>");
	assert.equal(editor.buffer.folds.closedAt(2)?.from, 1);
});

test("a block with one line inside has no fold", () => {
	assert.equal(
		typed("if (x) {\n  a();\n}\n", "zc").ui.message?.text,
		"E490: No fold found",
	);
});

test("a file with no syntax folds falls back to indent", () => {
	assert.equal(
		typed("# a\n\ntext", "", "markdown").buffer.foldmethod,
		"syntax",
	);
	assert.equal(edit(CODE, "jzc").buffer.folds.closedAt(2)?.from, 1);
});

test(":set fdm=indent leaves the opening line out again", () => {
	assert.equal(
		typed(CODE, ":set fdm=indent<CR>zc").ui.message?.text,
		"E490: No fold found",
	);
});

test("random edits keep syntax folds in bounds", () => {
	let seed = 11;
	const random = (n: number): number => {
		seed = (seed * 1103515245 + 12345) & 0x7fffffff;
		return seed % n;
	};
	const keys = [
		"j",
		"k",
		"G",
		"gg",
		"zc",
		"zo",
		"za",
		"zM",
		"zR",
		"zm",
		"zr",
		"dd",
		"ofoo() {<Esc>",
		"O}<Esc>",
		">>",
		"u",
		"<C-r>",
		"x",
		"p",
	];
	for (let round = 0; round < 8; round++) {
		const editor = typed(`${CODE}\n${CODE}`, "");
		for (let step = 0; step < 200; step++) {
			const key = keys[random(keys.length)];
			editor.feedKeys(`${key}<Esc>`);
			for (const fold of editor.buffer.folds.list) {
				assert.ok(
					fold.from >= 0 &&
					fold.from < fold.to &&
					fold.to <= editor.buffer.last,
					`${key}: fold ${fold.from}-${fold.to} of ${editor.buffer.last}`,
				);
			}
			assert.equal(
				Folding.rowStart(editor.buffer, editor.window.cursor.line),
				editor.window.cursor.line,
				key,
			);
		}
	}
});

test("the count row shows the fold's first non-empty line, and opening it lands there", () => {
	const text = "function f() {\n\n  first();\n  second();\n  third();\n}\n";
	const editor = typed(text, "zc");
	assert.equal(Folding.foldPreview(editor.buffer, 1), 2);
	assert.equal(Folding.foldText(editor.buffer, 1), "··· 2 more lines");
	editor.feedKeys("jzo");
	assert.equal(editor.window.cursor.line, 2);
	editor.feedKeys("ggzcj^l");
	assert.equal(editor.buffer.folds.hasClosed, false);
	assert.equal(editor.window.cursor.line, 2);
});

test("the header gives a row back as a block's closing line arrives, and its other rows stay put", () => {
	const body = Array.from({length: 30}, (_, i) => `      call${i}();`);
	const text = [
		...Array.from({length: 20}, (_, i) => `const v${i} = ${i};`),
		"export class A {",
		"  method() {",
		"    if (x) {",
		...body,
		"    }",
		"  }",
		"}",
	].join("\n");
	const editor = typed(text, "", "typescript");
	const at = (top: number): number[] => {
		const {lines, skipped} = Screen.stickyLines(editor, top);
		assert.equal(skipped, 0, `top ${top}`);
		return lines;
	};
	for (let top = 20; top <= 56; top++) {
		assert.deepEqual(
			at(top),
			[20, 21, 22].slice(0, at(top).length),
			`top ${top}`,
		);
	}
	assert.deepEqual(
		[20, 21, 22, 49, 50, 51, 52, 53, 54, 55].map((top) => at(top).length),
		[0, 3, 3, 3, 3, 2, 2, 1, 1, 0],
	);
});

test("a full header turns by one block at a time through closing lines", () => {
	const open = ["a {", "  b {", "    c {", "      d {", "        e {"].map(
		(line) => line.replace(/(\w) \{/, "if ($1) {"),
	);
	const body = Array.from({length: 10}, (_, i) => `          call${i}();`);
	const text = [
		...open,
		...body,
		"        }",
		"      }",
		"    }",
		"  }",
		"}",
		"end();",
	].join("\n");
	const editor = typed(text, "", "typescript");
	const seen = [1, 2, 3, 11, 12, 13, 14, 15, 16, 17, 18, 19].map((top) => {
		const {lines, skipped} = Screen.stickyLines(editor, top);
		return `${lines.join(" ")}+${skipped}`;
	});
	assert.deepEqual(seen, [
		"0 2 3+1",
		"0 3 4+2",
		"0 3 4+2",
		"0 3 4+2",
		"0 3 4+2",
		"0 2 3+1",
		"0 1 2+0",
		"0 1+0",
		"0 1+0",
		"0+0",
		"0+0",
		"+0",
	]);
});

test("a shrunken header keeps the outermost line, and the cursor keeps room for its own blocks", () => {
	const body = Array.from({length: 40}, (_, i) => `      call${i}();`);
	const text = [
		"for (const a of x) {",
		"  for (const b of y) {",
		"    for (const c of z) {",
		"      for (const d of w) {",
		...body,
		"      }",
		"    }",
		"  }",
		"}",
	].join("\n");
	const editor = typed(text, "", "typescript");
	editor.window.top = 10;
	assert.deepEqual(Screen.stickyLines(editor, 10, 1).lines, [0]);
	assert.deepEqual(Screen.stickyLines(editor, 10, 2).lines, [0, 3]);
	assert.deepEqual(Screen.stickyLines(editor, 10, 3).lines, [0, 2, 3]);
	editor.feedKeys(`G${"<C-e>".repeat(20)}`);
	editor.feedKeys("k");
	assert.equal(editor.window.cursor.line, 46);
	assert.ok(
		Folding.rowCount(
			editor.buffer,
			editor.window.top,
			editor.window.cursor.line,
		) >= 2,
	);
});
