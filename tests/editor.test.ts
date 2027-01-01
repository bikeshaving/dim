import assert from "node:assert/strict";
import {test} from "node:test";

import * as Commands from "../src/commands.ts";
import {Editor, type Host} from "../src/editor.ts";
import * as Follow from "../src/follow.ts";
import * as Language from "../src/language.ts";
import * as Plugging from "../src/plugging.ts";
import {git as gitPlugin} from "../src/plugins/git.ts";
import * as Screen from "../src/screen.ts";
import * as Sidebar from "../src/sidebar.ts";
import {detectIndent} from "../src/text.ts";
import * as Visual from "../src/visual.ts";

interface FakeHost extends Host {
	files: Map<string, string>;
	quitCount: number;
}

function fakeHost(files: Record<string, string> = {}): FakeHost {
	const host: FakeHost = {
		files: new Map(Object.entries(files)),
		quitCount: 0,
		read: (path) => host.files.get(path),
		write: (path, text) => {
			host.files.set(path, text);
		},
		exists: (path) => host.files.has(path),
		quit: () => {
			host.quitCount++;
		},
	};
	return host;
}

function edit(text: string, keys: string, host = fakeHost()): Editor {
	const editor = new Editor(host);
	editor.load(text);
	editor.feedKeys(keys);
	return editor;
}

function check(
	text: string,
	keys: string,
	expected: string,
	cursor?: [number, number],
): void {
	const editor = edit(text, keys);
	assert.equal(editor.buffer.lines.join("\n"), expected);
	if (cursor) {
		assert.deepEqual([
			editor.window.cursor.line,
			editor.window.cursor.col,
		], cursor);
	}
}

test("motions", () => {
	assert.deepEqual(edit("foo bar.baz qux", "w").window.cursor, {
		line: 0,
		col: 4,
	});
	assert.deepEqual(edit("foo bar.baz qux", "ww").window.cursor, {
		line: 0,
		col: 7,
	});
	assert.deepEqual(edit("foo bar.baz qux", "W").window.cursor, {
		line: 0,
		col: 4,
	});
	assert.deepEqual(edit("foo bar.baz qux", "WW").window.cursor, {
		line: 0,
		col: 12,
	});
	assert.deepEqual(edit("foo bar", "e").window.cursor, {line: 0, col: 2});
	assert.deepEqual(edit("foo bar", "$b").window.cursor, {line: 0, col: 4});
	assert.deepEqual(edit("foo bar", "$ge").window.cursor, {line: 0, col: 2});
	assert.deepEqual(edit("foo\n\nbar", "w").window.cursor, {line: 1, col: 0});
	assert.deepEqual(edit("  foo", "$^").window.cursor, {line: 0, col: 2});
	assert.deepEqual(edit("a\nb\nc\nd", "G").window.cursor, {line: 3, col: 0});
	assert.deepEqual(edit("a\nb\nc\nd", "G2gg").window.cursor, {line: 1, col: 0});
	assert.deepEqual(edit("a\nb\nc\nd", "3G").window.cursor, {line: 2, col: 0});
	assert.deepEqual(edit("a,b,c,d", "f,;").window.cursor, {line: 0, col: 3});
	assert.deepEqual(edit("a,b,c,d", "t,;").window.cursor, {line: 0, col: 2});
	assert.deepEqual(edit("a,b,c,d", "$F,,").window.cursor, {line: 0, col: 5});
	assert.deepEqual(edit("if (a(b)) {", "%").window.cursor, {line: 0, col: 8});
	assert.deepEqual(edit("one\ntwo\n\nthree", "}").window.cursor, {
		line: 2,
		col: 0,
	});
});

test("j and k remember the column", () => {
	const editor = edit("long line\nab\nlong line", "$jj");
	assert.deepEqual(editor.window.cursor, {line: 2, col: 8});
	assert.deepEqual(edit("long line\nab\nlong line", "5ljj").window.cursor, {
		line: 2,
		col: 5,
	});
});

test("delete, change and yank with motions", () => {
	check("foo bar baz", "dw", "bar baz", [0, 0]);
	check("foo bar baz", "2dw", "baz");
	check("foo bar baz", "d2w", "baz");
	check("foo bar\nnext", "wdw", "foo \nnext");
	check("foo bar baz", "cwqux<Esc>", "qux bar baz", [0, 2]);
	check("foo bar baz", "wcwqux<Esc>", "foo qux baz");
	check("foo bar baz", "dt ", " bar baz");
	check("foo bar baz", "df ", "bar baz");
	check("foo bar baz", "wD", "foo ");
	check("foo bar baz", "wC!<Esc>", "foo !");
	check("a\nb\nc\nd", "dd", "b\nc\nd");
	check("a\nb\nc\nd", "2dd", "c\nd");
	check("a\nb\nc\nd", "jdj", "a\nd");
	check("a\nb\nc\nd", "dG", "");
	check("a\nb\nc\nd", "jjdgg", "d");
	check("  a\n  b", "ccx<Esc>", "  x\n  b");
	check("one\ntwo\n\nthree", "d}", "\nthree");
	check("abc", "x", "bc");
	check("abc", "3x", "");
	check("abc", "$X", "ac");
	check("abc", "sz<Esc>", "zbc");
	check("abc def", "yeP", "abcabc def");
	check("abc", "yyp", "abc\nabc", [1, 0]);
	check("a\nb", "yjGp", "a\nb\na\nb");
	check("abc", "xp", "bac");
	check("a\nb", "ddp", "b\na");
});

test("text objects", () => {
	check("foo bar baz", "wdiw", "foo  baz");
	check("foo bar baz", "wdaw", "foo baz");
	check("foo bar", "wdaw", "foo");
	check('say "hello there" ok', "fhci\"x<Esc>", 'say "x" ok');
	check('say "hello there" ok', "fhda\"", "say ok");
	check("call(a, (b), c)", "fbdi(", "call(a, (), c)");
	check("call(a, (b), c)", "f,di(", "call()");
	check("call(a, (b), c)", "f,da(", "call");
	check("if {\n  a\n  b\n}", "jdi{", "if {\n}");
	check("one\ntwo\n\nthree", "dap", "three");
	check("one\ntwo\n\nthree", "yipGp", "one\ntwo\n\nthree\none\ntwo");
});

test("insert commands", () => {
	check("abc", "ix<Esc>", "xabc", [0, 0]);
	check("abc", "ax<Esc>", "axbc");
	check("  abc", "Ix<Esc>", "  xabc");
	check("abc", "Ax<Esc>", "abcx");
	check("  abc", "onext<Esc>", "  abc\n  next", [1, 5]);
	check("abc", "Oabove<Esc>", "above\nabc");
	check("abc", "3ix<Esc>", "xxxabc");
	check("abc", "2oz<Esc>", "abc\nz\nz");
	check("ab", "a<CR><Esc>", "a\nb");
	check("  ab", "A<CR>c<Esc>", "  ab\n  c");
	check("abc", "A<BS><BS>x<Esc>", "ax");
	check("a\nb", "jI<BS><Esc>", "ab");
	check("foo bar", "A<C-w><Esc>", "foo ");
	check("abc", "Rxy<Esc>", "xyc");
	check("abc", "Rxyzw<Esc>", "xyzw");
	check("abc", "Rxy<BS><BS><Esc>", "abc");
	check("abc", "yiwA <C-r>\"<Esc>", "abc abc");
});

test("other normal commands", () => {
	check("a\n  b\nc", "J", "a b\nc", [0, 1]);
	check("a\nb\nc", "3J", "a b c");
	check("a\n  b", "gJ", "a  b");
	check("abc", "rx", "xbc");
	check("abc", "2rx", "xxc");
	check("abc", "4rx", "abc");
	check("aBc", "3~", "AbC");
	check("abc", "g~~", "ABC");
	check("abc def", "gUiw", "ABC def");
	check("ABC", "guu", "abc");
	check("a", ">>", "  a");
	check("  a", "<<", "a");
	check("a\nb", ">j", "  a\n  b");
	check("x = 41;", "<C-a>", "x = 42;", [0, 5]);
	check("x = 41;", "10<C-x>", "x = 31;");
	check("x = -1;", "2<C-a>", "x = 1;");
});

test("undo and redo", () => {
	check("abc", "xxu", "bc");
	check("abc", "xxuu", "abc");
	check("abc", "xxuu<C-r>", "bc");
	check("abc", "ifoo bar<Esc>u", "abc");
	check("abc", "cwxyz<Esc>u", "abc");
	const editor = edit("abc", "x");
	assert.equal(editor.buffer.modified, true);
	editor.feedKeys("u");
	assert.equal(editor.buffer.modified, false);
});

test("dot repeats the last change", () => {
	check("a b c d", "x..", " c d");
	check("a\nb\nc\nd", "dd.", "c\nd");
	check("foo foo foo", "cwbar<Esc>w.w.", "bar bar bar");
	check("a\nb\nc", "A;<Esc>j.j.", "a;\nb;\nc;");
	check("abcdef", "2x.", "ef");
	check("abcdef", "2x3.", "f");
	check("x", "ofoo<Esc>.", "x\nfoo\nfoo");
});

test("dot repeats a visual change on the same amount of text", () => {
	check("a\nb\nc", "Vj>.", "    a\n    b\nc");
	check("a\nb\nc\nd", "Vj>jj.", "  a\n  b\n  c\n  d");
	check("    a\n    b", "Vj<.", "a\nb");
	check("abcdef", "vld.", "ef");
	check("abc def ghi", "vlUw.", "ABc DEf ghi");
	check("abc def", "vlcX<Esc>w.", "Xc Xf");
	check("a\nb\nc\nd", "VjJj.", "a b\nc d");
	check("abcd\nefgh\nijkl\nmnop", "lvjd.", "akl\nmnop");
	check("a b", "vy.", "a b");
});

test("scrolling keys work in visual mode and grow the selection", () => {
	const editor = new Editor(fakeHost());
	Screen.setSize(editor, 40, 10);
	editor.load(Array.from({length: 50}, (_, i) => `line ${i}`).join("\n"));
	editor.feedKeys("V<C-d>");
	assert.equal(editor.mode, "visual-line");
	assert.equal(editor.window.cursor.line, 9);
	editor.feedKeys("d");
	assert.equal(editor.buffer.lines[0], "line 10");
	editor.feedKeys("v<C-f><C-b><C-e>zz");
	assert.equal(editor.mode, "visual");
});

test("visual mode", () => {
	check("foo bar baz", "wvlld", "foo  baz");
	check("foo bar baz", "wviwd", "foo  baz");
	check("a\nb\nc", "Vjd", "c");
	check("a\nb\nc", "Vj>", "  a\n  b\nc");
	check("a\nb\nc", "VjJ", "a b\nc");
	check("abc def", "veU", "ABC def");
	check("abc def", "veyP", "abcabc def");
	check("abc def", "vecxyz<Esc>", "xyz def");
	check("abc def", "yiwwviwp", "abc abc");
	check("a\nb\nc", "VG:s/$/!/<CR>", "a!\nb!\nc!");
	check("abc", "vlrx", "xxc");
	check("abc def", "vlo<Esc>", "abc def", [0, 0]);
	check("a\nb", "vjd", "");
});

test("search", () => {
	assert.deepEqual(edit("foo bar foo", "/foo<CR>").window.cursor, {
		line: 0,
		col: 8,
	});
	assert.deepEqual(edit("foo\nbar\nfoo", "/foo<CR>").window.cursor, {
		line: 2,
		col: 0,
	});
	assert.deepEqual(edit("foo\nbar\nfoo", "/foo<CR>n").window.cursor, {
		line: 0,
		col: 0,
	});
	assert.deepEqual(edit("foo\nbar\nfoo", "?bar<CR>").window.cursor, {
		line: 1,
		col: 0,
	});
	assert.deepEqual(edit("foo\nbar\nfoo", "/foo<CR>N").window.cursor, {
		line: 0,
		col: 0,
	});
	assert.deepEqual(edit("foo foobar foo", "*").window.cursor, {
		line: 0,
		col: 11,
	});
	assert.deepEqual(edit("a(b) a(c)", "/a(c<CR>").window.cursor, {
		line: 0,
		col: 5,
	});
	assert.deepEqual(edit("ab abc", "/\\<abc\\><CR>").window.cursor, {
		line: 0,
		col: 3,
	});
	const missing = edit("foo", "/zzz<CR>");
	assert.equal(missing.ui.message?.text, "E486: Pattern not found: zzz");
});

test("substitute", () => {
	check("foo foo\nfoo", ":s/foo/bar/<CR>", "bar foo\nfoo");
	check("foo foo\nfoo", ":s/foo/bar/g<CR>", "bar bar\nfoo");
	check("foo foo\nfoo", ":%s/foo/bar/g<CR>", "bar bar\nbar");
	check("a,b", ":s/,/\\r/<CR>", "a\nb");
	check(
		"hello world",
		":s/\\(\\w\\+\\) \\(\\w\\+\\)/\\2 \\1/<CR>",
		"world hello",
	);
	check("abc", ":s/b/[&]/<CR>", "a[b]c");
	check("a\nb\nc\nd", ":2,3s/^/-/<CR>", "a\n-b\n-c\nd");
	check("FOO", ":s/foo/x/i<CR>", "x");
	check("a/b", ":s#/#-#<CR>", "a-b");
	check("aa\naa", ":s/a/b/<CR>j:&&<CR>", "ba\nba");
});

test("ex commands", () => {
	assert.deepEqual(edit("a\nb\nc", ":3<CR>").window.cursor, {line: 2, col: 0});
	assert.deepEqual(edit("a\nb\nc", ":$<CR>").window.cursor, {line: 2, col: 0});
	check("a\nb\nc", ":2d<CR>", "a\nc");
	check("a\nb\nc", ":%d<CR>", "");
	check("a\nb\nc", ":1,2y<CR>Gp", "a\nb\nc\na\nb");
	check("a\nb\nc", ":%j<CR>", "a b c");
	check("a\nb", ":%><CR>", "  a\n  b");
	const editor = edit("a", ":set nu ts=4<CR>");
	assert.equal(editor.options.number, true);
	assert.equal(editor.options.tabstop, 4);
	assert.equal(
		edit("a", ":set bogus<CR>").ui.message?.text,
		"E518: Unknown option: bogus",
	);
	assert.equal(
		edit("a", ":frob<CR>").ui.message?.text,
		"E492: Not an editor command: frob",
	);
});

test("files: write, quit and edit", () => {
	const host = fakeHost({"a.txt": "one\ntwo\n"});
	const editor = new Editor(host);
	editor.open("a.txt");
	assert.deepEqual(editor.buffer.lines, ["one", "two"]);
	assert.equal(editor.ui.message?.text, '"a.txt" 2L, 8B');

	editor.feedKeys("x:q<CR>");
	assert.equal(host.quitCount, 0);
	assert.equal(
		editor.ui.message?.text,
		"E37: No write since last change (add ! to override)",
	);

	editor.feedKeys(":w<CR>");
	assert.equal(host.files.get("a.txt"), "ne\ntwo\n");
	assert.equal(editor.buffer.modified, false);

	editor.feedKeys(":q<CR>");
	assert.equal(host.quitCount, 1);

	editor.feedKeys("dd:q!<CR>");
	assert.equal(host.quitCount, 2);

	editor.feedKeys(":e!<CR>");
	assert.deepEqual(editor.buffer.lines, ["ne", "two"]);

	editor.feedKeys("x:wq<CR>");
	assert.equal(host.files.get("a.txt"), "e\ntwo\n");
	assert.equal(host.quitCount, 3);

	editor.feedKeys("ZZ");
	assert.equal(host.quitCount, 4);

	editor.feedKeys(":w a.txt.bak<CR>");
	assert.equal(host.files.get("a.txt.bak"), "e\ntwo\n");
	editor.feedKeys(":w a.txt.bak<CR>");
	assert.equal(editor.ui.message?.text, "E13: File exists (add ! to override)");
});

test("files: new files, no name and line endings", () => {
	const host = fakeHost({"dos.txt": "a\r\nb\r\n", "noeol.txt": "a\nb"});
	const editor = new Editor(host);
	editor.feedKeys(":w<CR>");
	assert.equal(editor.ui.message?.text, "E32: No file name");
	editor.feedKeys("ihi<Esc>:w new.txt<CR>");
	assert.equal(host.files.get("new.txt"), "hi\n");
	assert.equal(editor.buffer.filename, "new.txt");

	editor.open("dos.txt");
	assert.deepEqual(editor.buffer.lines, ["a", "b"]);
	editor.feedKeys("x:w<CR>");
	assert.equal(host.files.get("dos.txt"), "\r\nb\r\n");

	editor.open("noeol.txt");
	editor.feedKeys("Ax<Esc>:w<CR>");
	assert.equal(host.files.get("noeol.txt"), "ax\nb");

	editor.open("missing.txt");
	assert.equal(editor.ui.message?.text, '"missing.txt" [New]');
});

test("registers and macros", () => {
	check("a\nb", '"ayyj"ap', "a\nb\na");
	check("a\nb", '"ayyj"Ayy"aP', "a\na\nb\nb");
	check("abc", '"_ddP', "", [0, 0]);
	check("1\n2\n3", "qaA!<Esc>jq2@a", "1!\n2!\n3!");
	check("1\n2\n3\n4", "qaA!<Esc>jq@a@@", "1!\n2!\n3!\n4");
	check("x", "qaA<lt>b><Esc>q", "x<b>");
});

test("marks and jumps", () => {
	assert.deepEqual(edit(
		"a\nb\nc",
		"majjmb'a",
	).window.cursor, {line: 0, col: 0});
	assert.deepEqual(edit("a\nb\nc", "G''").window.cursor, {line: 0, col: 0});
	check("a\nb\nc\nd", "majjd'a", "d");
});

test("scrolling keeps the cursor in view", () => {
	const text = Array.from({length: 100}, (_, i) => `line ${i + 1}`).join("\n");
	const editor = edit(text, "");
	Screen.setSize(editor, 80, 20);
	editor.feedKeys("50G");
	assert.ok(
		editor.window.cursor.line >= editor.window.top &&
		editor.window.cursor.line < editor.window.top + 20,
	);
	editor.feedKeys("zt");
	assert.equal(editor.window.top, 49 - 5);
	editor.feedKeys("<C-d>");
	assert.equal(editor.window.cursor.line, 59);
	editor.feedKeys("gg");
	assert.equal(editor.window.top, 0);
	editor.feedKeys("<C-e><C-e><C-e><C-e><C-e><C-e>");
	assert.equal(editor.window.top, 6);
	assert.equal(editor.window.cursor.line, 11);
	editor.feedKeys("G");
	assert.equal(editor.window.top, 80);
	assert.equal(Screen.ruler(editor).percent, "Bot");
});

test("ruler", () => {
	const editor = edit("\tab\n\n", ":set ts=8<CR>");
	assert.equal(Screen.ruler(editor).position, "1,1-8");
	editor.feedKeys("l");
	assert.equal(Screen.ruler(editor).position, "1,2-9");
	editor.feedKeys("j");
	assert.equal(Screen.ruler(editor).position, "2,0-1");
});

test("j and k keep the display column across tabs", () => {
	assert.deepEqual(
		edit("function f\n\treturn x", ":set ts=8<CR>wj").window.cursor,
		{line: 1, col: 2},
	);
});

test("a short file never scrolls above the first line", () => {
	const editor = edit("a\nb\nc\nd\ne", "");
	Screen.setSize(editor, 80, 7);
	editor.feedKeys("G");
	assert.equal(editor.window.top, 0);
	editor.feedKeys("ox<Esc>");
	assert.equal(editor.window.top, 0);
});

function openFile(text: string, keys: string): Editor {
	const editor = new Editor(fakeHost({"file.ts": text}));
	editor.open("file.ts");
	editor.feedKeys(keys);
	return editor;
}

test("indentation follows the file", () => {
	assert.deepEqual(
		detectIndent(["f() {", "\tif (x) {", "\t\ty();", "\t}", "}"]),
		{expandtab: false, shiftwidth: 0},
	);
	assert.deepEqual(
		detectIndent(["f() {", "    if (x) {", "        y();", "    }", "}"]),
		{expandtab: true, shiftwidth: 4},
	);
	assert.deepEqual(detectIndent(["/**", " * doc", " */", "a", "  b"]), {
		expandtab: true,
		shiftwidth: 2,
	});
	assert.equal(detectIndent(["a", "b"]), undefined);
	assert.deepEqual(
		openFile("f() {\n\treturn 1;\n}", "j>>o2<Esc>").buffer.lines,
		["f() {", "\t\treturn 1;", "\t\t2", "}"],
	);
	assert.deepEqual(
		openFile("f() {\n    return 1;\n}", "j>>A<Tab>x<Esc>").buffer.lines,
		["f() {", "        return 1;   x", "}"],
	);
});

test("backspace deletes spaces back to the last indent stop", () => {
	assert.deepEqual(
		openFile("a\n    b\n        c", "jjI<BS><Esc>").buffer.lines,
		["a", "    b", "    c"],
	);
	assert.deepEqual(openFile("a\n    b\n      c", "jjI<BS><Esc>").buffer.lines, [
		"a",
		"    b",
		"    c",
	]);
	assert.deepEqual(
		openFile("a\n    b", ":set sts=0<CR>jI<BS><Esc>").buffer.lines,
		["a", "   b"],
	);
	assert.deepEqual(openFile("a\n    b", "jA <BS><BS>c<Esc>").buffer.lines, [
		"a",
		"    c",
	]);
});

test(":retab converts tabs and spaces", () => {
	check("\ta\n  \tb", ":set ts=8 et<CR>:retab<CR>", "        a\n        b");
	check("        a\n    b", ":set ts=8 noet<CR>:retab!<CR>", "\ta\n    b");
	check("\ta\n\t\tb", ":set ts=8 noet<CR>:retab 4<CR>", "\t\ta\n\t\t\t\tb");
	check("\ta\n\tb", ":set ts=8 et<CR>:2retab<CR>", "\ta\n        b");
	check("\ta", ":set ts=8 et<CR>:retab<CR>u", "\ta");
});

test("scrolling back to a tab shows the whole tab", () => {
	const editor = edit(`\t${"x".repeat(100)}`, "");
	Screen.setSize(editor, 40, 10);
	editor.feedKeys("$0");
	assert.equal(editor.window.left, 0);
});

test("dragging the mouse selects text", () => {
	const editor = edit("one two three\nfour five", "");
	editor.click(0, 4);
	editor.drag(1, 3);
	assert.equal(editor.mode, "visual");
	editor.feed("d");
	assert.deepEqual(editor.buffer.lines, ["one  five"]);
});

test("double-click selects a word and triple-click a line", () => {
	const editor = edit("one two three\nfour", "");
	editor.selectAt(0, 5, 2);
	editor.feed("d");
	assert.deepEqual(editor.buffer.lines, ["one  three", "four"]);
	editor.selectAt(1, 0, 3);
	assert.equal(editor.mode, "visual-line");
	editor.feed("d");
	assert.deepEqual(editor.buffer.lines, ["one  three"]);
});

test("edits treat an emoji as one character", () => {
	check("a😀b", "lx", "ab", [0, 1]);
	check("a😀b", "$X", "ab", [0, 1]);
	check("a😀b", "$dh", "ab", [0, 1]);
	check("a😀b", "lsz<Esc>", "azb", [0, 1]);
	check("a😀b", "lrz", "azb", [0, 1]);
	check("😀😀c", "2rz", "zzc", [0, 1]);
	check("😀a", "~", "😀a", [0, 2]);
	check("😀a", "2~", "😀A", [0, 2]);
	check("😀b", "vd", "b", [0, 0]);
	check("😀😀 b", "de", " b", [0, 0]);
	check("😀b", "ylP", "😀😀b", [0, 0]);
	check("z😀b", "xp", "😀zb", [0, 2]);
});

test("insert and replace keep an emoji whole", () => {
	check("a😀", "A<BS><Esc>", "a", [0, 0]);
	check("😀b", "i<Del><Esc>", "b", [0, 0]);
	check("a😀", "A<Left>z<Esc>", "az😀", [0, 1]);
	check("😀b", "i<Right>z<Esc>", "😀zb", [0, 2]);
	check("😀b", "az<Esc>", "😀zb", [0, 2]);
	check("a😀", "A<Esc>", "a😀", [0, 1]);
	check("😀b", "Rz<Esc>", "zb", [0, 0]);
	check("😀b", "Rz<BS><Esc>", "😀b", [0, 0]);
	check("ab", "R😀<BS><Esc>", "ab", [0, 0]);
});

test("the cursor never rests inside an emoji", () => {
	assert.equal(edit("😀😀", "l").window.cursor.col, 2);
	assert.equal(edit("😀😀", "ll").window.cursor.col, 2);
	assert.equal(edit("😀😀", "lh").window.cursor.col, 0);
	assert.equal(edit("😀😀", "$").window.cursor.col, 2);
	assert.equal(edit("😀😀b", "2l").window.cursor.col, 4);
	assert.equal(edit("a😀b", "tb").window.cursor.col, 1);
	assert.equal(edit("a😀b", "$T😀").window.cursor.col, 3);
	assert.deepEqual(Visual.visualRange(edit("a😀b", "lv")), {
		linewise: false,
		start: {line: 0, col: 1},
		end: {line: 0, col: 3},
	});
	assert.equal(edit("😀", "").window.cursor.col, 0);
});

test("an existing lone surrogate is still one character", () => {
	check("a\ud83db", "lx", "ab", [0, 1]);
	check("a\ude00b", "lx", "ab", [0, 1]);
});

test("patterns match an emoji as one character", () => {
	check("😀b", ":s/./x/g<CR>", "xx");
	check("😀b", ":s/.//<CR>", "b");
	check("a😀b", "/.b<CR>x", "ab");
});

function lspEditor(
	files: Record<string, string>,
	definition: Host["definition"],
): {editor: Editor; redraws: () => number} {
	const host = fakeHost(files);
	let redraws = 0;
	host.definition = definition;
	host.redraw = () => {
		redraws++;
	};
	const editor = new Editor(host);
	editor.open(Object.keys(files)[0]);
	return {editor, redraws: () => redraws};
}

test("gd goes to the definition in the same file and <C-o> comes back", async () => {
	const {editor, redraws} = lspEditor(
		{"a.ts": "one\ntwo\nthree\n"},
		async () => [{path: "a.ts", line: 2, col: 1}],
	);
	editor.feedKeys("jgd");
	assert.equal(editor.ui.message?.text, "Looking for the definition...");
	await new Promise((done) => setImmediate(done));
	assert.deepEqual(editor.window.cursor, {line: 2, col: 1});
	assert.equal(editor.ui.message, undefined);
	assert.equal(redraws(), 1);
	editor.feedKeys("<C-o>");
	assert.deepEqual(editor.window.cursor, {line: 1, col: 0});
	editor.feedKeys("<C-i>");
	assert.deepEqual(editor.window.cursor, {line: 2, col: 1});
});

test("gd opens another file and <C-o> returns to the first", async () => {
	const {editor} = lspEditor(
		{"a.ts": "one\ntwo\n", "b.ts": "x\ny\nz\n"},
		async () => [{path: "b.ts", line: 1, col: 0}],
	);
	editor.feedKeys("j<C-]>");
	await new Promise((done) => setImmediate(done));
	assert.equal(editor.buffer.filename, "b.ts");
	assert.equal(editor.window.cursor.line, 1);
	editor.feedKeys("<C-o>");
	assert.equal(editor.buffer.filename, "a.ts");
	assert.equal(editor.window.cursor.line, 1);
});

test("with nohidden, gd will not leave a file with unsaved changes", async () => {
	const {editor} = lspEditor(
		{"a.ts": "one\n", "b.ts": "x\n"},
		async () => [{path: "b.ts", line: 0, col: 0}],
	);
	editor.feedKeys(":set nohidden<CR>x");
	editor.feedKeys("gd");
	await new Promise((done) => setImmediate(done));
	assert.equal(editor.buffer.filename, "a.ts");
	assert.equal(editor.ui.message?.error, true);
	assert.equal(editor.ui.message?.text.startsWith("E37"), true);
});

test("gd ignores an answer after the cursor has moved", async () => {
	const {editor} = lspEditor(
		{"a.ts": "one\ntwo\nthree\n"},
		async () => [{path: "a.ts", line: 2, col: 0}],
	);
	editor.feedKeys("gdj");
	await new Promise((done) => setImmediate(done));
	assert.equal(editor.window.cursor.line, 1);
	assert.equal(editor.ui.message, undefined);
});

test("gd reports no definition, a failure, and a missing host", async () => {
	const none = lspEditor({"a.ts": "one\n"}, async () => []).editor;
	none.feedKeys("gd");
	await new Promise((done) => setImmediate(done));
	assert.equal(none.ui.message?.text, "No definition found");
	const failed = lspEditor({"a.ts": "one\n"}, async () => {
		throw new Error("Language server not found");
	}).editor;
	failed.feedKeys("gd");
	await new Promise((done) => setImmediate(done));
	assert.equal(failed.ui.message?.text, "Language server not found");
	assert.equal(edit("one", "gd").ui.message?.error, true);
});

test("gd opens a closed fold it lands in", async () => {
	const {editor} = lspEditor(
		{"a.ts": "a\n  b\n  c\n  e\nd\n"},
		async () => [{path: "a.ts", line: 2, col: 2}],
	);
	editor.feedKeys("jzcgg");
	assert.equal(editor.buffer.folds.hasClosed, true);
	editor.feedKeys("gd");
	await new Promise((done) => setImmediate(done));
	assert.equal(editor.window.cursor.line, 2);
	assert.equal(editor.buffer.folds.hasClosed, false);
});

test("wrap keeps the view at the left edge and nowrap scrolls sideways", () => {
	const long = "x".repeat(200);
	const wrapped = edit(long, "$");
	assert.equal(wrapped.window.left, 0);
	const sideways = edit(long, ":set nowrap<CR>$");
	assert.ok(sideways.window.left > 0);
	sideways.feedKeys(":set wrap<CR>");
	assert.equal(sideways.window.left, 0);
});

test("gj and gk move by line when there is no screen to ask", () => {
	assert.equal(edit("a\nb\nc", "gjgj").window.cursor.line, 2);
	assert.equal(edit("a\nb\nc", "Ggk").window.cursor.line, 1);
});

test("K opens a popup with the docs and any key closes it", async () => {
	const {editor} = lspEditor({"a.ts": "one\ntwo\n"}, async () => []);
	editor.host.hover = async () => "docs";
	editor.feedKeys("K");
	await new Promise((done) => setImmediate(done));
	assert.equal(editor.ui.popup, "docs");
	editor.feedKeys("<Esc>");
	assert.equal(editor.ui.popup, undefined);
	assert.equal(editor.ui.message, undefined);
});

test("K includes the errors on the line", async () => {
	const {editor} = lspEditor({"a.ts": "one\n"}, async () => []);
	editor.host.hover = async () => undefined;
	Language.setDiagnostics(editor, "a.ts", [
		{line: 0, col: 0, endLine: 0, endCol: 1, severity: "error", message: "bad"},
	]);
	editor.feedKeys("K");
	await new Promise((done) => setImmediate(done));
	assert.equal(editor.ui.popup, "**error:** bad");
});

const shown = (dim: Editor): string[] => dim.sidebar.tree!.rows.flatMap((row) =>
	(row.kind === "node" ? [dim.sidebar.tree!.rowText(row).text.trim()] : []));

test("gr lists references in the tree, under their file, and Enter goes there", async () => {
	const {editor} = lspEditor({"a.ts": "one\ntwo\nthree\n"}, async () => []);
	editor.host.references = async () => [
		{path: "a.ts", line: 2, col: 1},
		{path: "a.ts", line: 1, col: 0},
	];
	editor.feedKeys("gr");
	await new Promise((done) => setImmediate(done));
	assert.deepEqual(shown(editor), ["▾ a.ts", "3  three", "2  two"]);
	// A file of the list is a fold over its places: h shuts it from one of
	// them, and l opens it again.
	const at = editor.sidebar.tree!.cursor;
	editor.feedKeys("h");
	assert.deepEqual(shown(editor), ["▸ a.ts"]);
	editor.feedKeys("l");
	assert.deepEqual(shown(editor), ["▾ a.ts", "3  three", "2  two"]);
	editor.feedKeys("zcza");
	assert.deepEqual(shown(editor), ["▾ a.ts", "3  three", "2  two"]);
	editor.sidebar.tree!.cursor = at;
	editor.feedKeys("<CR>");
	assert.deepEqual(editor.window.cursor, {line: 2, col: 1});
	assert.equal(editor.layout.focus, "editor");
	assert.equal(editor.sidebar.tree?.title, "refs one");
});

test(":refs shows imports faint, and files that only import after those that use", async () => {
	const {editor} = lspEditor(
		{
			"a.ts": "export const one = 1;\n",
			"b.ts": "import {\n\tzero,\n\tone,\n} from \"./a.ts\";\n",
			"c.ts": "import {one} from \"./a.ts\";\nconsole.log(one);\n",
		},
		async () => [],
	);
	editor.host.references = async () => [
		{path: "a.ts", line: 0, col: 13},
		{path: "b.ts", line: 2, col: 1},
		{path: "c.ts", line: 0, col: 8},
		{path: "c.ts", line: 1, col: 12},
	];
	editor.feedKeys("gr");
	await new Promise((done) => setImmediate(done));
	const rows = editor.sidebar.tree!.rows.flatMap((row) =>
		(row.kind === "node" ? [editor.sidebar.tree!.rowText(row)] : []));
	assert.deepEqual(
		rows.map((row) => `${row.faint ? "faint " : ""}${row.text.trim()}`),
		[
			"▾ a.ts",
			"1  export const one = 1;",
			"▾ c.ts",
			"faint 1  import {one} from \"./a.ts\";",
			"2  console.log(one);",
			"▾ b.ts",
			"faint 3  one,",
		],
	);
	assert.equal(editor.ui.message?.text, "2 uses, 2 imports");
	// The row in hand is still in hand when the list is read again, though
	// its file's row and the rows under it are all of one path.
	const tree = editor.sidebar.tree!;
	tree.cursor = tree.rows.findIndex(
		(row) => row.kind === "node" && row.node.line === 1,
	);
	const at = tree.cursor;
	tree.refreshAll();
	assert.equal(tree.cursor, at);
});

test(":refs with a name asks about that word, and :refs alone about the cursor's", async () => {
	const {editor} = lspEditor({"a.ts": "one\ntwo one\n"}, async () => []);
	const asked: number[][] = [];
	editor.host.references = async (_path, _text, line, col) => {
		asked.push([line, col]);
		return [{path: "a.ts", line, col}];
	};
	editor.feedKeys(":refs two<CR>");
	await new Promise((done) => setImmediate(done));
	assert.deepEqual(asked, [[1, 0]]);
	assert.equal(editor.sidebar.tree?.title, "refs two");
	editor.feedKeys("<Esc><C-w>l:Refs<CR>");
	await new Promise((done) => setImmediate(done));
	assert.deepEqual(asked, [[1, 0], [0, 0]]);
	assert.equal(editor.sidebar.tree?.title, "refs one");
	editor.feedKeys("<Esc><C-w>l:Refs three<CR>");
	assert.equal(editor.ui.message?.text, "three isn't in this file");
});

test("a list in the tree follows the root up and down", async () => {
	const {editor} = lspEditor(
		{"src/a.ts": "one\ntwo\n", "b.ts": "one\n"},
		async () => [],
	);
	editor.host.references = async () => [
		{path: "src/a.ts", line: 1, col: 0},
		{path: "b.ts", line: 0, col: 0},
	];
	editor.feedKeys("gr");
	await new Promise((done) => setImmediate(done));
	const before = shown(editor);
	assert.deepEqual(before, ["▾ src/", "▾ a.ts", "2  two", "▾ b.ts", "1  one"]);
	editor.sidebar.tree!.setRoot("/src");
	assert.deepEqual(shown(editor), ["▾ a.ts", "2  two"]);
	editor.feedKeys("-");
	assert.equal(editor.sidebar.tree!.root, "/");
	assert.deepEqual(shown(editor), before);
});

test("the tree's box narrows its list, and the lists there were are made again", async () => {
	const {editor} = lspEditor(
		{"a.ts": "one\ntwo\n", "b.ts": "one // b\n"},
		async () => [],
	);
	editor.host.symbols = async () => [
		{name: "one", kind: "function", line: 0, col: 0},
		{name: "two", kind: "function", line: 1, col: 0},
	];
	editor.feedKeys(":symbols tw<CR>");
	await new Promise((done) => setImmediate(done));
	const tree = editor.sidebar.tree!;
	assert.equal(tree.title, "symbols");
	assert.equal(tree.query, "tw");
	assert.equal(tree.typing, false);
	assert.deepEqual(shown(editor), ["▾ a.ts", "2  two  function"]);
	// The box holds only what narrows the list: a command typed there is
	// more of that, and Backspace stops at its start.
	editor.feedKeys("/<BS><BS><BS>");
	assert.equal(tree.query, "");
	assert.equal(tree.typing, true);
	assert.equal(shown(editor).length, 3);
	editor.feedKeys("tw");
	assert.deepEqual(shown(editor), ["▾ a.ts", "2  two  function"]);
	// Esc leaves the box and the list is still there.
	editor.feedKeys("<Esc>");
	assert.equal(tree.typing, false);
	assert.equal(tree.title, "symbols");
	// Another list takes its place, and it's the one before that.
	editor.host.references = async () => [
		{path: "a.ts", line: 0, col: 0},
		{path: "b.ts", line: 0, col: 0},
	];
	editor.feedKeys("<C-w>l:refs one<CR>");
	await new Promise((done) => setImmediate(done));
	assert.equal(tree.title, "refs one");
	assert.equal(tree.position, "2/2");
	// A list asked about a word is narrowed as any other is.
	editor.feedKeys("/b<Esc>");
	assert.deepEqual(shown(editor), ["▾ b.ts", "1  one // b"]);
	// Going back to a list is running its command again, so it's found as
	// things are now, narrowed as it was if its command says how.
	const tick = (): Promise<void> => new Promise((done) => setImmediate(done));
	editor.feedKeys(":colder<CR>");
	await tick();
	assert.equal(tree.title, "symbols");
	assert.equal(tree.query, "tw");
	assert.equal(tree.position, "1/2");
	assert.deepEqual(shown(editor), ["▾ a.ts", "2  two  function"]);
	// Back from the first of them is the tree, and :cnewer the list again.
	editor.feedKeys(":col<CR>");
	assert.equal(tree.finder, undefined);
	editor.feedKeys(":cnewer 2<CR>");
	await tick();
	assert.equal(tree.title, "refs one");
	assert.equal(tree.position, "2/2");
	// A line is found by its file's name as by its own text.
	editor.feedKeys("/a.ts<Esc>");
	assert.deepEqual(shown(editor), ["▾ a.ts", "1  one"]);
	editor.feedKeys("/<C-u><Esc>");
	// Blanks narrow nothing, and leaving the box with only those clears it.
	const all = shown(editor);
	editor.feedKeys("/   ");
	assert.deepEqual(shown(editor), all);
	editor.feedKeys("<CR>");
	assert.equal(tree.query, "");
	assert.equal(tree.typing, false);
	assert.deepEqual(shown(editor), all);
	// Hiding the tree loses nothing.
	editor.feedKeys("/b<Esc><C-n>");
	assert.equal(editor.sidebar.open, false);
	editor.feedKeys("<C-n>");
	assert.equal(tree.title, "refs one");
	assert.deepEqual(shown(editor), ["▾ b.ts", "1  one // b"]);
	// q ends the list, and its command is a step ahead.
	editor.feedKeys("q");
	assert.equal(tree.finder, undefined);
	assert.equal(editor.sidebar.open, true);
	editor.feedKeys(":cnewer<CR>");
	await tick();
	assert.equal(tree.title, "refs one");
	assert.equal(tree.position, "2/2");
});

test("gO lists symbols", async () => {
	const {editor} = lspEditor({"a.ts": "one\ntwo\n"}, async () => []);
	editor.host.symbols = async () => [
		{name: "two", kind: "function", line: 1, col: 0},
	];
	editor.feedKeys("gO");
	await new Promise((done) => setImmediate(done));
	editor.feedKeys("<CR>");
	assert.equal(editor.window.cursor.line, 1);
});

test("]d and [d go through errors and wrap", () => {
	const {editor} = lspEditor({"a.ts": "one\ntwo\nthree\n"}, async () => []);
	Language.setDiagnostics(editor, "a.ts", [
		{line: 2, col: 1, endLine: 2, endCol: 2, severity: "error", message: "x"},
		{line: 1, col: 0, endLine: 1, endCol: 1, severity: "warning", message: "y"},
	]);
	editor.feedKeys("]d");
	assert.equal(editor.window.cursor.line, 1);
	editor.feedKeys("]d");
	assert.equal(editor.window.cursor.line, 2);
	editor.feedKeys("]d");
	assert.equal(editor.window.cursor.line, 1);
	editor.feedKeys("[d");
	assert.equal(editor.window.cursor.line, 2);
	assert.equal(Language.lineDiagnostics(editor, 1).length, 1);
	Language.setDiagnostics(editor, "a.ts", []);
	assert.equal(editor.fileDiagnostics.length, 0);
});

test("an error stays on its text as the file is changed, outside Dim or in it, until it's gone, and the server hears of the change", () => {
	const {editor} = lspEditor({"a.ts": "one\ntwo\nthree\n"}, async () => []);
	Language.setDiagnostics(editor, "a.ts", [
		{line: 2, col: 1, endLine: 2, endCol: 3, severity: "error", message: "x"},
	]);
	const at = (): number[][] => editor.fileDiagnostics.map((note) =>
		[note.line, note.col, note.endLine, note.endCol]);
	const told: string[] = [];
	editor.host.textChanged = (path, text) => {
		told.push(`${path}: ${text()}`);
	};
	editor.fileChanged("a.ts", "zero\none\ntwo\nthree\n");
	assert.deepEqual(at(), [[3, 1, 3, 3]]);
	// The server hears of it, or what it says next is of the old text.
	assert.deepEqual(told, ["a.ts: zero\none\ntwo\nthree"]);
	editor.feedKeys("4GIab<Esc>");
	assert.deepEqual(at(), [[3, 3, 3, 5]]);
	editor.feedKeys("u");
	assert.deepEqual(at(), [[3, 1, 3, 3]]);
	editor.feedKeys("dd");
	assert.deepEqual(at(), []);
});

test("an error whose text is changed goes, rather than landing on letters the new text happens to share", () => {
	const {editor} = lspEditor(
		{"a.ts": "\tlet lane = fn(1);\nkept;\n"},
		async () => [],
	);
	Language.setDiagnostics(editor, "a.ts", [
		{line: 0, col: 5, endLine: 0, endCol: 9, severity: "error", message: "x"},
		{line: 0, col: 12, endLine: 0, endCol: 17, severity: "error", message: "y"},
		{line: 1, col: 0, endLine: 1, endCol: 4, severity: "error", message: "z"},
	]);
	const at = (): number[][] => editor.fileDiagnostics.map((note) =>
		[note.line, note.col, note.endLine, note.endCol]);
	editor.fileChanged("a.ts", "\tthis.clean = false;\nkept;\n");
	assert.deepEqual(at(), [[1, 0, 1, 4]]);
	editor.feedKeys("2Gcwgone<Esc>");
	assert.deepEqual(at(), []);
});

test("g! lists errors from every file", () => {
	const {editor} = lspEditor({"a.ts": "one\n"}, async () => []);
	Language.setDiagnostics(editor, "a.ts", [
		{
			line: 0,
			col: 0,
			endLine: 0,
			endCol: 1,
			severity: "error",
			message: "first\nmore",
		},
	]);
	Language.setDiagnostics(editor, "b.ts", [
		{
			line: 4,
			col: 0,
			endLine: 4,
			endCol: 1,
			severity: "warning",
			message: "second",
		},
	]);
	editor.feedKeys("g!");
	assert.deepEqual(shown(editor), [
		"▾ a.ts",
		"1  error: first",
		"▾ b.ts",
		"5  warning: second",
	]);
});

test("<M-o> grows a selection by syntax and <M-i> steps back", () => {
	const dim = edit("const a = foo(1 + 2);", ":set ft=typescript<CR>");
	dim.feedKeys("fb".replace("b", "1"));
	dim.feedKeys("<M-o>");
	assert.equal(dim.mode, "visual");
	assert.deepEqual([dim.window.anchor.col, dim.window.cursor.col], [14, 14]);
	dim.feedKeys("<M-o>");
	assert.deepEqual([dim.window.anchor.col, dim.window.cursor.col], [14, 18]);
	dim.feedKeys("<M-o>");
	assert.deepEqual([dim.window.anchor.col, dim.window.cursor.col], [13, 19]);
	dim.feedKeys("<M-i>");
	assert.deepEqual([dim.window.anchor.col, dim.window.cursor.col], [14, 18]);
	dim.feedKeys("d");
	assert.equal(dim.buffer.lines[0], "const a = foo();");
});

test("<M-i> back past the first step returns to normal mode", () => {
	const dim = edit("foo(1);", ":set ft=typescript<CR>f1<M-o><M-i>");
	assert.equal(dim.mode, "normal");
	assert.equal(dim.window.cursor.col, 4);
});

test("<M-o> says when a file has no tree", () => {
	assert.equal(edit("a", "<M-o>").ui.message?.error, true);
});

test(":! runs a shell command, filters lines through one, and :r reads its output", () => {
	const host = fakeHost({"a.txt": "c\nb\na\n", "more.txt": "x\ny\n"});
	const ran: string[] = [];
	host.exec = (command, input) => {
		ran.push(command);
		if (command === "sort") {
			return {
				output: (input ?? "").trimEnd().split("\n").sort().join("\n") + "\n",
				ok: true,
			};
		}
		return command === "date"
			? {output: "today\n", ok: true}
			: {output: "sh: nope: not found\n", ok: false};
	};
	const editor = new Editor(host);
	Screen.setSize(editor, 80, 23);
	editor.open("a.txt");
	editor.feedKeys(":%!sort<CR>");
	assert.deepEqual(editor.buffer.lines, ["a", "b", "c"]);
	editor.feedKeys(":2,3!nope<CR>");
	assert.deepEqual(editor.buffer.lines, ["a", "b", "c"]);
	assert.equal(editor.ui.message?.text, "sh: nope: not found");
	editor.feedKeys("u");
	assert.deepEqual(editor.buffer.lines, ["c", "b", "a"]);
	editor.feedKeys(":r !date<CR>");
	assert.deepEqual(editor.buffer.lines, ["c", "today", "b", "a"]);
	assert.equal(editor.window.cursor.line, 1);
	editor.feedKeys(":$r more.txt<CR>:0r!date<CR>");
	assert.deepEqual(editor.buffer.lines, [
		"today",
		"c",
		"today",
		"b",
		"a",
		"x",
		"y",
	]);
	editor.feedKeys(":!wc -l % \\%<CR>");
	assert.equal(editor.term.pane?.command, "wc -l 'a.txt' %");
	assert.deepEqual(ran, ["sort", "nope", "date", "date"]);
});

test(":g and :v run a command on matching lines", () => {
	assert.deepEqual(edit("a1\nb\na2\nc\na3", ":g/a/d<CR>").buffer.lines, [
		"b",
		"c",
	]);
	assert.deepEqual(edit("a1\nb\na2\nc", ":v/a/d<CR>").buffer.lines, [
		"a1",
		"a2",
	]);
	assert.deepEqual(edit("a1\nb\na2", ":g/a/s/a/x/<CR>").buffer.lines, [
		"x1",
		"b",
		"x2",
	]);
	assert.deepEqual(edit("a\nb\na", ":g/a/normal Aq<CR>").buffer.lines, [
		"aq",
		"b",
		"aq",
	]);
	assert.deepEqual(edit("a\nb\na", ":g/a/t.<CR>").buffer.lines, [
		"a",
		"a",
		"b",
		"a",
		"a",
	]);
	const editor = edit("a1\nb\na2", ":g/a/d<CR>u");
	assert.deepEqual(editor.buffer.lines, ["a1", "b", "a2"]);
	assert.match(edit("a", ":g/zzz/d<CR>").ui.message?.text ?? "", /E486/);
});

test(":sort, :m, :t and :normal work on line ranges", () => {
	assert.deepEqual(edit("c\nb\na\nb", ":sort<CR>").buffer.lines, [
		"a",
		"b",
		"b",
		"c",
	]);
	assert.deepEqual(edit("c\nb\na\nb", ":sort u<CR>").buffer.lines, [
		"a",
		"b",
		"c",
	]);
	assert.deepEqual(edit("c\nb\na", ":sort!<CR>").buffer.lines, ["c", "b", "a"]);
	assert.deepEqual(edit("x10\nx9\nx100", ":sort n<CR>").buffer.lines, [
		"x9",
		"x10",
		"x100",
	]);
	assert.deepEqual(edit("z\nc\nb\na", ":2,3sort<CR>").buffer.lines, [
		"z",
		"b",
		"c",
		"a",
	]);
	assert.deepEqual(edit("a\nb\nc", ":1m$<CR>").buffer.lines, ["b", "c", "a"]);
	assert.deepEqual(edit("a\nb\nc", ":3m0<CR>").buffer.lines, ["c", "a", "b"]);
	assert.deepEqual(edit("a\nb\nc", ":2,3m0<CR>").buffer.lines, ["b", "c", "a"]);
	assert.deepEqual(edit("a\nb\nc", ":1t.<CR>").buffer.lines, [
		"a",
		"a",
		"b",
		"c",
	]);
	assert.deepEqual(edit("a\nb\nc", ":1,2co$<CR>").buffer.lines, [
		"a",
		"b",
		"c",
		"a",
		"b",
	]);
	assert.deepEqual(edit("a\nb\nc", ":%normal Ax<CR>").buffer.lines, [
		"ax",
		"bx",
		"cx",
	]);
	assert.deepEqual(edit("a\nb\nc", ":2,3normal dd<CR>").buffer.lines, ["a"]);
	const editor = edit("a\nb", "yyma:registers<CR>");
	assert.match(editor.ui.popup ?? "", /"0 {3}a$/m);
	editor.feedKeys("<Esc>:marks<CR>");
	assert.match(editor.ui.popup ?? "", / a {6}1 {4}0 a/);
});

test("gc comments lines out and back in, in the file's own style", () => {
	const ts = (text: string, keys: string): string[] => {
		const editor = new Editor(fakeHost({"a.ts": text}));
		editor.open("a.ts");
		editor.feedKeys(keys);
		return editor.buffer.lines;
	};
	assert.deepEqual(ts("a\n  b\n", "gcc"), ["// a", "  b"]);
	assert.deepEqual(ts("  a\n\n    b\n", "gcG"), ["  // a", "", "  //   b"]);
	assert.deepEqual(ts("  // a\n\n  //   b\n", "gcG"), ["  a", "", "    b"]);
	assert.deepEqual(ts("// a\nb\n", "Vjgc"), ["// // a", "// b"]);
	assert.deepEqual(ts("a\nb\nc\n", "gcj."), ["a", "b", "c"]);
	const other = (name: string): string[] => {
		const editor = new Editor(fakeHost({[name]: "x\n"}));
		editor.open(name);
		editor.feedKeys("gcc");
		return editor.buffer.lines;
	};
	assert.deepEqual(other("a.py"), ["# x"]);
	assert.deepEqual(other("a.html"), ["<!-- x -->"]);
	assert.deepEqual(other("a.css"), ["/* x */"]);
	assert.deepEqual(other("a.lua"), ["-- x"]);
	const html = new Editor(fakeHost({"a.html": "<!-- x -->\n"}));
	html.open("a.html");
	html.feedKeys("gcc");
	assert.deepEqual(html.buffer.lines, ["x"]);
});

test("it and at select a tag pair, and d/ deletes up to a match", () => {
	assert.deepEqual(edit("<a><b>hi</b> x</a>", "fhdit").buffer.lines, [
		"<a><b></b> x</a>",
	]);
	assert.deepEqual(edit("<a><b>hi</b> x</a>", "fhdat").buffer.lines, [
		"<a> x</a>",
	]);
	assert.deepEqual(edit("<a><b>hi</b> x</a>", "fhd2it").buffer.lines, [
		"<a></a>",
	]);
	assert.deepEqual(
		edit('<div class="a>b">\n  one\n</div>', "jcitnew<Esc>").buffer.lines,
		['<div class="a>b">new</div>'],
	);
	assert.deepEqual(edit("<p>a <br/> b</p>", "fadit").buffer.lines, ["<p></p>"]);
	assert.deepEqual(edit("one two three", "d/thr<CR>").buffer.lines, ["three"]);
	assert.deepEqual(edit("one two three", "$d?tw<CR>").buffer.lines, ["one e"]);
	assert.deepEqual(edit("a\nb x\nc x", "d/x<CR>j0.").buffer.lines, ["x", "x"]);
	assert.deepEqual(edit("one two", "c/two<CR>1 <Esc>").buffer.lines, ["1 two"]);
});

test("<C-n> and <C-p> complete the word being typed from the buffer, nearest first", () => {
	const editor = edit("format formula\nx\nfortune", "jA fo<C-n>");
	assert.equal(editor.buffer.lines[1], "x format");
	assert.equal(editor.ui.popup, "```menu\n> format\n  formula\n  fortune\n```");
	editor.feedKeys("<C-n>");
	assert.equal(editor.buffer.lines[1], "x formula");
	editor.feedKeys("<C-n><C-n>");
	assert.equal(editor.buffer.lines[1], "x fo");
	editor.feedKeys("<C-p>");
	assert.equal(editor.buffer.lines[1], "x fortune");
	editor.feedKeys(" fort<C-p><Esc>");
	assert.equal(editor.buffer.lines[1], "x fortune fortune");
	editor.feedKeys("u");
	assert.equal(editor.buffer.lines[1], "x");
	assert.equal(edit("abc", "Azz<C-n>").ui.message?.text, "No matching word");
});

test("mappings turn keys into other keys, per mode", () => {
	assert.deepEqual(edit("a b c", ":nnoremap Q dw<CR>QQ").buffer.lines, ["c"]);
	assert.deepEqual(edit("a b c", ":nmap <lt>Space>x dw<CR> x").buffer.lines, [
		"b c",
	]);
	assert.deepEqual(edit("abc", ":inoremap jk <lt>Esc><CR>Axjk").buffer.lines, [
		"abcx",
	]);
	assert.equal(edit("abc", ":inoremap jk <lt>Esc><CR>Axjk").mode, "normal");
	assert.deepEqual(
		edit("abc", ":inoremap jk <lt>Esc><CR>Ajxjjk").buffer.lines,
		["abcjxj"],
	);
	assert.deepEqual(
		edit("a b", ":nnoremap j dw<CR>:nnoremap Q j<CR>Q").buffer.lines,
		["a b"],
	);
	assert.deepEqual(
		edit("a b", ":nnoremap x dw<CR>:nmap Q x<CR>Q").buffer.lines,
		["b"],
	);
	assert.deepEqual(edit("a b", ":vnoremap Q d<CR>vQ").buffer.lines, [" b"]);
	assert.deepEqual(
		edit("a b", ":nnoremap Q dw<CR>:nunmap Q<CR>Q").buffer.lines,
		["a b"],
	);
	assert.deepEqual(
		edit("a b c", ":nnoremap gz dw<CR>:nnoremap gzz dd<CR>gzx").buffer.lines,
		[" c"],
	);
	assert.deepEqual(edit("abc", ":nnoremap Q x<CR>dQ").buffer.lines, ["abc"]);
});

test(":set nomodifiable keeps a buffer from being changed, and :set readonly keeps :w from writing it without !", () => {
	const host = fakeHost({"a.txt": "one\n", "b.txt": "two\n"});
	host.writable = (path) => path !== "b.txt";
	const editor = new Editor(host);
	editor.open("a.txt");
	editor.feedKeys(":set noma<CR>");
	editor.feedKeys("ddix<Esc>");
	assert.deepEqual(editor.buffer.lines, ["one"]);
	assert.equal(editor.mode, "normal");
	assert.match(
		editor.ui.message?.text ?? "",
		/E21: Cannot make changes, 'modifiable' is off/,
	);
	editor.feedKeys(":set ma?<CR>");
	assert.equal(editor.ui.message?.text, "nomodifiable");
	editor.feedKeys(":set ma<CR>:set ro<CR>dd:w<CR>");
	assert.match(editor.ui.message?.text ?? "", /E45: 'readonly' option is set/);
	assert.equal(host.files.get("a.txt"), "one\n");
	editor.feedKeys(":w!<CR>");
	assert.equal(host.files.get("a.txt"), "");
	// Each buffer has its own; a file that can't be written opens read-only.
	editor.open("b.txt");
	assert.equal(editor.buffer.readonly, true);
	assert.equal(editor.buffer.modifiable, true);
	assert.match(editor.ui.message?.text ?? "", /\[readonly\]/);
	editor.feedKeys(":set ro?<CR>");
	assert.equal(editor.ui.message?.text, "readonly");
});

test("a file changed on disk loads into a buffer with nothing unsaved", () => {
	const host = fakeHost({"a.txt": "one\ntwo\n"});
	const editor = new Editor(host);
	editor.open("a.txt");
	assert.deepEqual(editor.openFiles(), ["a.txt"]);
	editor.fileChanged("a.txt", "one\n2\nthree\n");
	assert.deepEqual(editor.buffer.lines, ["one", "2", "three"]);
	assert.equal(editor.buffer.modified, false);
	// Undo takes back only what was done in Dim.
	editor.feedKeys("u");
	assert.deepEqual(editor.buffer.lines, ["one", "2", "three"]);
	assert.match(editor.ui.message?.text ?? "", /oldest/i);
	editor.feedKeys("Ax<Esc>");
	editor.fileChanged("a.txt", "other\n");
	assert.deepEqual(editor.buffer.lines, ["onex", "2", "three"]);
	assert.match(editor.ui.message?.text ?? "", /on lines you've changed too/);
});

test("a file changed outside Dim comes in a stretch at a time: the cursor and the view stay on their text, and what came in glows", () => {
	const lines = Array.from({length: 40}, (_, i) => `line ${i}`);
	const host = fakeHost({"a.txt": `${lines.join("\n")}\n`});
	const editor = new Editor(host);
	Screen.setSize(editor, 80, 12);
	editor.open("a.txt");
	editor.feedKeys("20Gzt");
	const top = editor.window.top;
	// Two lines come in above, one changes below.
	const next = ["new", "lines", ...lines];
	next[32] = "changed";
	editor.fileChanged("a.txt", `${next.join("\n")}\n`);
	assert.deepEqual(editor.window.cursor, {line: 21, col: 0});
	assert.equal(editor.window.top, top + 2);
	assert.equal(editor.buffer.lines[21], "line 19");
	assert.match(Follow.glow(editor.buffer, 0), /flash/);
	assert.match(Follow.glow(editor.buffer, 32), /flash/);
	assert.equal(Follow.glow(editor.buffer, 21), "");
	// The glow stays on its line as the text is edited above it.
	editor.feedKeys("ggOtop<Esc>");
	assert.match(Follow.glow(editor.buffer, 33), /flash/);
	// Undo takes back what was done in Dim, not the change from outside,
	// and what it changes glows a colour of its own.
	editor.feedKeys("u");
	assert.deepEqual(editor.buffer.lines, next);
	assert.equal(Follow.glow(editor.buffer, 0), " flash undone");
	editor.feedKeys("u");
	assert.deepEqual(editor.buffer.lines, next);
	assert.equal(Follow.glow(editor.buffer, 10), "");
});

test("a stretch that changes glows down its rows a row at a time, settles, and goes", async () => {
	const host = fakeHost({"a.txt": "a\n"});
	const editor = new Editor(host);
	editor.open("a.txt");
	editor.fileChanged("a.txt", "a\nb\nc\nd\n");
	// The first row flashes at once; the rows under it follow.
	assert.equal(Follow.glow(editor.buffer, 1), " flash");
	assert.equal(Follow.glow(editor.buffer, 3), "");
	await new Promise((done) => setTimeout(done, 200));
	assert.equal(Follow.glow(editor.buffer, 1), " arrived");
	assert.equal(Follow.glow(editor.buffer, 3), " arrived");
	// Then it's drawn as before at once, with no fade through black.
	await new Promise((done) => setTimeout(done, 300));
	assert.equal(Follow.glow(editor.buffer, 1), "");
	assert.equal(Follow.glow(editor.buffer, 0), "");
});

test(":follow makes the window in hand go to each file that changed outside Dim, at the change, until :followoff", () => {
	const host = fakeHost({
		"a.txt": "one\ntwo\n",
		"b.txt": "x\ny\nz\n",
		"c.txt": "c\n",
	});
	const editor = new Editor(host);
	Screen.setSize(editor, 80, 20);
	editor.open("a.txt");
	editor.feedKeys(":follow<CR>");
	assert.equal(editor.layout.windows.length, 1);
	assert.equal(Follow.follows(editor, editor.layout.current), true);
	const at = (name: string): string => `${editor.cwd()}/${name}`;
	// A file that isn't open opens, at the change, which glows.
	host.files.set("b.txt", "x\ny\nZED\n");
	Follow.changed(editor, at("b.txt"), "x\ny\nZED\n", "x\ny\nz\n");
	assert.equal(editor.buffer.filename, "b.txt");
	assert.equal(editor.window.cursor.line, 2);
	assert.match(Follow.glow(editor.buffer, 2), /flash/);
	assert.equal(Follow.glow(editor.buffer, 0), "");
	// Moved, it goes on following; a file that's open takes the change
	// and is gone to.
	editor.feedKeys("gg");
	host.files.set("a.txt", "one\ntwo\nthree\n");
	Follow.changed(editor, at("a.txt"), "one\ntwo\nthree\n");
	assert.equal(editor.buffer.filename, "a.txt");
	assert.deepEqual(editor.buffer.lines, ["one", "two", "three"]);
	assert.equal(editor.window.cursor.line, 2);
	// What's being typed isn't taken from under the keys.
	editor.feedKeys("Ax");
	host.files.set("c.txt", "C\n");
	Follow.changed(editor, at("c.txt"), "C\n", "c\n");
	assert.equal(editor.buffer.filename, "a.txt");
	editor.feedKeys("<Esc>:w<CR>");
	// :followoff stops it.
	editor.feedKeys(":followoff<CR>");
	assert.equal(Follow.active(editor), false);
	Follow.changed(editor, at("b.txt"), "x\n", "x\ny\nZED\n");
	assert.equal(editor.buffer.filename, "a.txt");
	editor.feedKeys(":followoff<CR>");
	assert.equal(editor.ui.message?.text, "Not following");
	// Its window closed, it follows no more.
	editor.feedKeys(":follow<CR><C-w>v");
	const other = editor.layout.current;
	editor.feedKeys("<C-w>w:q<CR>");
	assert.equal(editor.layout.current, other);
	assert.equal(Follow.active(editor), false);
});

test("a file changed on disk comes into a buffer with unsaved changes on other lines, and undo takes back only those", () => {
	const host = fakeHost({"a.txt": "one\ntwo\nthree\nfour\n"});
	const editor = new Editor(host);
	editor.open("a.txt");
	editor.feedKeys("jjAX<Esc>");
	editor.fileChanged("a.txt", "ONE\ntwo\nthree\nfour\nfive\n");
	assert.deepEqual(editor.buffer.lines, [
		"ONE",
		"two",
		"threeX",
		"four",
		"five",
	]);
	assert.deepEqual(editor.window.cursor, {line: 2, col: 5});
	assert.equal(editor.buffer.modified, true);
	assert.match(editor.ui.message?.text ?? "", /in with yours/);
	editor.feedKeys("u");
	assert.deepEqual(editor.buffer.lines, [
		"ONE",
		"two",
		"three",
		"four",
		"five",
	]);
	assert.equal(editor.buffer.modified, false);
	editor.feedKeys("<C-r>");
	assert.deepEqual(editor.buffer.lines, [
		"ONE",
		"two",
		"threeX",
		"four",
		"five",
	]);
	assert.equal(editor.buffer.modified, true);
	editor.fileChanged("a.txt", "ONE\ntwo\nthree!\nfour\nfive\n");
	assert.deepEqual(editor.buffer.lines, [
		"ONE",
		"two",
		"threeX",
		"four",
		"five",
	]);
	assert.match(editor.ui.message?.text ?? "", /on lines you've changed too/);
});

test("<C-v> selects a block: delete, change, insert, append, yank and put", () => {
	const text = "abcd\nefgh\nijkl";
	check(text, "l<C-v>jld", "ad\neh\nijkl", [0, 1]);
	check(text, "l<C-v>jjlcX<Esc>", "aXd\neXh\niXl");
	check(text, "l<C-v>jjI- <Esc>", "a- bcd\ne- fgh\ni- jkl");
	check(text, "l<C-v>jjA!<Esc>", "ab!cd\nef!gh\nij!kl");
	check("abcd\nef\nijkl", "<C-v>jj$A;<Esc>", "abcd;\nef;\nijkl;");
	check("abcd\nef\nijkl", "ll<C-v>jjAx<Esc>", "abcxd\nef x\nijkxl");
	check("abcd\ne\nijkl", "ll<C-v>jjIx<Esc>", "abxcd\ne\nijxkl");
	check(text, "l<C-v>jlrx", "axxd\nexxh\nijkl");
	check(text, "l<C-v>jlU", "aBCd\neFGh\nijkl");
	check(text, "<C-v>jly$p", "abcdab\nefghef\nijkl");
	check(text, "<C-v>jyGp", "abcd\nefgh\niajkl\n e");
	check(text, "l<C-v>jdj.", "acd\neh\nikl");
	check(text, "<C-v>jlOd", "cd\ngh\nijkl");
	check(text, "<C-v>jD", "\n\nijkl");
	const editor = edit(text, "<C-v>j");
	assert.equal(editor.mode, "visual-block");
	editor.feedKeys("<C-v>");
	assert.equal(editor.mode, "normal");
	editor.feedKeys("gvd");
	assert.deepEqual(editor.buffer.lines, ["bcd", "fgh", "ijkl"]);
	check(text, "l<C-v>jjIx<Esc>u", text);
});

test("| runs commands one after another, and stops at the first that fails", () => {
	assert.deepEqual(edit("b\na\nc", ":sort | 1d<CR>").buffer.lines, ["b", "c"]);
	assert.deepEqual(edit("b\na\nc", ":nosuch | 1d<CR>").buffer.lines, [
		"b",
		"a",
		"c",
	]);
	assert.deepEqual(edit("a b", ":s/a\\|b/x/g<CR>").buffer.lines, ["x x"]);
	assert.deepEqual(edit("a\nb", ":g/a/s/a/x/ | s/x/y/<CR>").buffer.lines, [
		"y",
		"b",
	]);
});

test("ex addresses take a search, and more commands run on lines", () => {
	assert.deepEqual(edit("a\nb\nc\nd", ":/c/d<CR>").buffer.lines, [
		"a",
		"b",
		"d",
	]);
	assert.deepEqual(edit(
		"a\nb\nc\nd",
		":/b/,/c/d<CR>",
	).buffer.lines, ["a", "d"]);
	assert.equal(edit("a\nb\nc", ":=<CR>").ui.message?.text, "3");
	assert.equal(edit("a\nb\nc", ":2p<CR>").ui.message?.text, "b");
	assert.deepEqual(edit("  a", ":center 9<CR>").buffer.lines, ["    a"]);
	assert.deepEqual(edit("a", ":right 4<CR>").buffer.lines, ["   a"]);
	assert.deepEqual(edit("   a", ":left<CR>").buffer.lines, ["a"]);
	const marked = edit("a\nb\nc", ":2mark x<CR>:'xd<CR>");
	assert.deepEqual(marked.buffer.lines, ["a", "c"]);
	assert.deepEqual(
		edit("a\nb\nc", "jmxgg:delmarks x<CR>:'xd<CR>").buffer.lines,
		["a", "b", "c"],
	);
	assert.deepEqual(
		edit(
			"abc",
			":let mapleader = \",\"<CR>:nnoremap <lt>leader>x dd<CR>,x",
		).buffer.lines,
		[""],
	);
	assert.deepEqual(edit("abc", ":command Wipe %d<CR>:Wipe<CR>").buffer.lines, [
		"",
	]);
	assert.deepEqual(
		edit("b\na", ":command -nargs=* S sort <lt>args><CR>:S u<CR>").buffer.lines,
		["a", "b"],
	);
	assert.deepEqual(edit("", ":iab teh the<CR>iteh cat teh<Esc>").buffer.lines, [
		"the cat teh",
	]);
	assert.deepEqual(edit("a\nb", ":silent 2d<CR>").buffer.lines, ["a"]);
	assert.deepEqual(
		edit("a\nb", ":set nocompatible mouse=a tw=40<CR>:2d<CR>").buffer.lines,
		["a"],
	);
	assert.deepEqual(edit("zz\nb", "yy:@\"<CR>").ui.message?.error, true);
	assert.deepEqual(edit("2d\nb\nc", "yy:@\"<CR>").buffer.lines, ["2d", "c"]);
});

test(":earlier and :later move through the text by the clock", () => {
	const editor = edit("one", "");
	const log = editor.buffer.editLog;
	editor.feedKeys("Atwo<Esc>");
	editor.feedKeys("Athree<Esc>");
	const now = Date.now();
	log[0].time = now - 60000;
	log[log.length - 1].time = now - 10000;
	for (const logged of log.slice(1, -1)) {
		logged.time = now - 60000;
	}
	const text = editor.buffer.lines[0];
	assert.equal(text, "onetwothree");
	editor.feedKeys(":earlier 30s<CR>");
	assert.notEqual(editor.buffer.lines[0], text);
	const middle = editor.buffer.lines[0];
	editor.feedKeys(":earlier 5m<CR>");
	assert.equal(editor.buffer.lines[0], "one");
	editor.feedKeys(":later 290s<CR>");
	assert.equal(editor.buffer.lines[0], middle);
	editor.feedKeys(":later 1h<CR>");
	assert.equal(editor.buffer.lines[0], text);
	editor.feedKeys("u");
	assert.equal(editor.buffer.lines[0], middle);
	assert.equal(edit("a", "xu:earlier 1<CR>").buffer.lines[0], "a");
});

test("files: :saveas, :w with a range, :w >>, :cd, :source, :autocmd and :find", () => {
	let cwd = "/work";
	const host = fakeHost({
		"a.txt": "one\ntwo\n",
		init: "\" a comment\nset tw=30\nnosuch\n",
	});
	host.cwd = () => cwd;
	host.chdir = (path) => {
		cwd = path;
	};
	host.home = "/home/me";
	host.listFiles = () => ["src/deep/b.txt"];
	host.files.set("src/deep/b.txt", "bee\n");
	const editor = new Editor(host);
	editor.open("a.txt");
	editor.feedKeys(":saveas b.txt<CR>");
	assert.equal(editor.buffer.filename, "b.txt");
	assert.equal(host.files.get("b.txt"), "one\ntwo\n");
	assert.equal(editor.buffer.modified, false);
	editor.feedKeys(":2w part.txt<CR>:1w >> part.txt<CR>");
	assert.equal(host.files.get("part.txt"), "two\none\n");
	editor.feedKeys(":cd sub<CR>");
	assert.equal(cwd, "/work/sub");
	// A file outside the directory is shown by its whole path.
	assert.equal(editor.buffer.filename, "/work/b.txt");
	editor.feedKeys(":cd -<CR>");
	assert.equal(editor.buffer.filename, "b.txt");
	editor.feedKeys(":cd<CR>");
	assert.equal(cwd, "/home/me");
	editor.feedKeys(":cd /work<CR>:source init<CR>");
	assert.match(editor.ui.message?.text ?? "", /init line 3: E492/);
	assert.equal(editor.options.textwidth, 30);
	editor.feedKeys(":autocmd BufWritePre *.txt %s/one/1/e<CR>:w<CR>");
	assert.equal(host.files.get("b.txt"), "1\ntwo\n");
	editor.feedKeys(":find deep/b.txt<CR>");
	assert.equal(editor.buffer.filename, "src/deep/b.txt");
});

test("surround: ys adds a pair, cs changes it, ds removes it, S wraps a selection", () => {
	check("one two", "ysiw)", "(one) two");
	check("one two", "ysiw(", "( one ) two");
	check("one two", "ys$\"", "\"one two\"");
	check("  one two", "yss]", "  [one two]");
	check("one two", "wysiw<lt>em>", "one <em>two</em>");
	check("(one) two", "lcs)]", "[one] two");
	check("\"one\" two", "lcs\"'", "'one' two");
	check("(one) two", "lds)", "one two");
	check("a 'one' b", "3lds'", "a one b");
	check("<b>one</b>", "3ldst", "one");
	check("<b>one</b>", "3lcst<lt>i>", "<i>one</i>");
	check("one two", "veS}", "{one} two");
	check("one\ntwo", "VjS{", "{\none\ntwo\n}");
	check("one two", "ysiw)W.", "(one) (two)");
});

test("more operators: = reindents, g? is rot13, gw wraps, ! starts a filter", () => {
	check(
		"if (a) {\nb();\nif (c) {\nd();\n}\n}",
		"=G",
		"if (a) {\n  b();\n  if (c) {\n    d();\n  }\n}",
	);
	check("  a\n      b", "j==", "  a\n  b");
	check("Hello", "g??", "Uryyb");
	check("Hello you", "g?w", "Uryyb you");
	const filter = edit("a\nb\nc", "!j");
	assert.equal(filter.mode, "cmdline");
	assert.equal(filter.command.line.text, ".,.+1!");
	assert.equal(edit("a\nb\nc", "Vj!").command.line.text, "'<,'>!");
	check(
		"x ".repeat(50).trim(),
		":set tw=20<CR>gww",
		("x ".repeat(10).trim() + "\n").repeat(5).trim(),
	);
});

test("more motions and objects: sentences, brackets, arguments, indent, gn", () => {
	check("One two. Three four. Five", ")dw", "One two. four. Five");
	check("One two. Three four. Five", "$(D", "One two. Three four. ");
	check("One two. Three four. Five", "wdas", "Three four. Five");
	check("One two. Three four. Five", "wdis", " Three four. Five");
	check("f(a, (b), c)", "fb])x", "f(a, (b, c)");
	check("f(a, (b), c)", "fb[(x", "f(a, b), c)");
	check("f(one, two, three)", "ftdia", "f(one, , three)");
	check("f(one, two, three)", "ftdaa", "f(one, three)");
	check("f(one, two, three)", "$hdaa", "f(one, two)");
	check("a\n  b\n  c\nd", "jdii", "a\nd");
	check("a\n  b\n  c\nd", "jdai", "d");
	check("a\nb", "yaeGp", "a\nb\na\nb");
	check("foo bar foo baz foo", "/foo<CR>cgnX<Esc>..", "X bar X baz X");
	check("foo bar foo", "/foo<CR>ggdgn", " bar foo");
	check("foo foobar", "g*x", "foo oobar");
	check("abcdef", "3gox", "abdef");
	check("a\nb", "] j[ ", "a\n\n\nb");
	check("  a\nb", "jddk]p", "  a\n  b");
	check("a\nb", "yygpix<Esc>", "a\na\nxb");
	check("1\n1\n1", "VGg<C-a>", "2\n3\n4");
	check("1\n1\n1", "VG2<C-a>", "3\n3\n3");
	check("foo x foo", "viw*x", "foo x oo");
});

test("g; and g, walk the places that changed", () => {
	const editor = edit("a\nb\nc\nd", "xGx");
	editor.feedKeys("ggg;");
	assert.equal(editor.window.cursor.line, 3);
	editor.feedKeys("g;");
	assert.equal(editor.window.cursor.line, 0);
	editor.feedKeys("g,");
	assert.equal(editor.window.cursor.line, 3);
});

test("gf opens the file under the cursor", () => {
	const host = fakeHost({
		"src/a.ts": "import './b.js'\nsee notes.md:2\n",
		"src/b.ts": "bee\n",
		"notes.md": "one\ntwo\n",
	});
	host.cwd = () => "/work";
	const editor = new Editor(host);
	editor.open("src/a.ts");
	editor.feedKeys("fbgf");
	assert.equal(editor.buffer.filename, "src/b.ts");
	editor.feedKeys("<C-o>jfngf");
	assert.equal(editor.buffer.filename, "notes.md");
	assert.equal(editor.window.cursor.line, 1);
});

test("insert mode: <C-o>, <C-v>, <C-e>, brackets indent, pairs and textwidth", () => {
	check("abc", "A<C-o>0x<Esc>", "xabc");
	check("abc", "ix<C-o>$y<Esc>", "xabcy");
	check("", "i<C-v><Tab>x<Esc>", "\tx");
	check("ab\nxyz", "A<C-e><Esc>", "abz\nxyz");
	check("", "if() {<CR>a<CR>}<Esc>", "f() {\n  a\n}");
	check("f {", "ox<Esc>", "f {\n  x");
	check("", ":set autopairs<CR>if(a<Esc>", "f(a)");
	check("", ":set autopairs<CR>if(a)b<Esc>", "f(a)b");
	check("", ":set autopairs<CR>if(<BS>x<Esc>", "fx");
	check("", ":set autopairs<CR>i{<CR>x<Esc>", "{\n  x\n}");
	check("", ":set autopairs<CR>idon't \"a<Esc>", "don't \"a\"");
	check("", ":set tw=10<CR>ione two three four<Esc>", "one two\nthree four");
});

test("the command line: incremental search, <Tab>, and <C-r><C-w>", () => {
	const editor = edit("one\ntwo\nthree", "/t");
	assert.equal(editor.window.cursor.line, 1);
	editor.feedKeys("h");
	assert.equal(editor.window.cursor.line, 2);
	editor.feedKeys("<Esc>");
	assert.equal(editor.window.cursor.line, 0);
	editor.feedKeys("/th<CR>");
	assert.equal(editor.window.cursor.line, 2);
	assert.equal(edit("", ":sor<Tab>").command.line.text, "sort");
	assert.equal(
		edit("", ":set relat<Tab>").command.line.text,
		"set relativenumber",
	);
	assert.equal(
		edit("", ":set norelat<Tab>").command.line.text,
		"set norelativenumber",
	);
	assert.equal(edit("word", ":s/<C-r><C-w>").command.line.text, "s/word");
	const host = fakeHost();
	host.cwd = () => "/work";
	host.list = (path) =>
		(path === "/work"
			? [{name: "src", directory: true}, {name: "set.txt", directory: false}]
			: [{name: "main.ts", directory: false}]);
	const files = new Editor(host);
	files.feedKeys(":e s<Tab>");
	assert.equal(files.command.line.text, "e set.txt");
	files.feedKeys("<Tab>");
	assert.equal(files.command.line.text, "e src/");
	files.feedKeys("m<Tab>");
	assert.equal(files.command.line.text, "e src/main.ts");
});

test("mappings wait only so long for a longer one", async () => {
	const editor = edit(
		"abc",
		":set timeoutlen=20<CR>:nnoremap gz x<CR>:nnoremap gzz dd<CR>",
	);
	editor.feedKeys("gz");
	assert.deepEqual(editor.buffer.lines, ["abc"]);
	await new Promise((done) => setTimeout(done, 60));
	assert.deepEqual(editor.buffer.lines, ["bc"]);
});

test("marks stay on their text as lines are added and removed around them", () => {
	const editor = edit("a\nb\nc\nd", "jjmxggOnew<Esc>");
	editor.feedKeys("'x");
	assert.equal(editor.buffer.lines[editor.window.cursor.line], "c");
	editor.feedKeys("ggdd'x");
	assert.equal(editor.buffer.lines[editor.window.cursor.line], "c");
	editor.feedKeys("uu'x");
	assert.equal(editor.buffer.lines[editor.window.cursor.line], "c");
	check("one two three", "wmxgg0iab <Esc>`xD", "ab one ");
});

test("capital marks name a file, and registers % : / . hold what they should", () => {
	const host = fakeHost({"a.txt": "one\ntwo\n", "b.txt": "bee\n"});
	host.cwd = () => "/work";
	const editor = new Editor(host);
	editor.open("a.txt");
	editor.feedKeys("jmA:e b.txt<CR>'A");
	assert.equal(editor.buffer.filename, "a.txt");
	assert.equal(editor.window.cursor.line, 1);
	editor.feedKeys("\"%p");
	assert.equal(editor.buffer.lines[1], "ta.txtwo");
	editor.feedKeys("ohello<Esc>o<C-r>.<Esc>");
	assert.equal(editor.buffer.lines[3], "hello");
	editor.feedKeys("/one<CR>:s/one/<C-r>//<CR>");
	assert.equal(editor.buffer.lines[0], "one");
});

// An undofile as Dim kept it before Revise held its history: x on the
// second line, dd on the third, u, and :w.
const OLD_UNDOFILE = JSON.stringify({
	length: 12,
	hash: 351931947,
	log: [
		[1798044331574, [4, "t", "", 13]],
		[1798044331576, [6, "\nthree", "", 12]],
		[1798044331576, [6, "", "\nthree", 6]],
	],
	undo: [[4, "t", "", 13]],
	redo: [[6, "\nthree", "", 12]],
});

function withUndofile(undofile: string): Editor {
	const host = fakeHost({"a.txt": "one\nwo\nthree\n"});
	host.cwd = () => "/work";
	host.state = {
		load: (name) => name === "undo/%2Fwork%2Fa.txt" ? undofile : undefined,
		save() {},
		remove() {},
	};
	const editor = new Editor(host);
	editor.feedKeys(":set undofile<CR>");
	editor.open("a.txt");
	return editor;
}

test("an undofile from before Revise kept the history still undoes and redoes", () => {
	const editor = withUndofile(OLD_UNDOFILE);
	editor.feedKeys("u");
	assert.deepEqual(editor.buffer.lines, ["one", "two", "three"]);
	editor.feedKeys("u");
	assert.deepEqual(editor.buffer.lines, ["one", "two", "three"]);
	editor.feedKeys("<C-r>");
	assert.deepEqual(editor.buffer.lines, ["one", "wo", "three"]);
	editor.feedKeys("<C-r>");
	assert.deepEqual(editor.buffer.lines, ["one", "wo"]);
});

test("an undofile of another version, or one that doesn't fit the text, is left behind", () => {
	const old = JSON.parse(OLD_UNDOFILE) as {undo: unknown[][]};
	for (const undofile of [
		JSON.stringify({...old, version: 99}),
		JSON.stringify({...old, undo: [[4, "zz", "", 13]]}),
		JSON.stringify({...old, undo: [[40, "t", "", 13]]}),
		JSON.stringify({...old, version: 2, doc: {id: "x"}}),
		"{not json",
	]) {
		const editor = withUndofile(undofile);
		editor.feedKeys("u");
		assert.deepEqual(editor.buffer.lines, ["one", "wo", "three"], undofile);
		editor.feedKeys("xu");
		assert.deepEqual(editor.buffer.lines, ["one", "wo", "three"], undofile);
	}
});

function unsaved(kept: Map<string, string>): number {
	return [...kept.keys()].filter((name) => name.startsWith("unsaved/")).length;
}

function keeping(
	kept: Map<string, string>,
	files: Map<string, string>,
	pid: number,
	running: number[] = [],
): Editor {
	const host = fakeHost(Object.fromEntries(files));
	host.cwd = () => "/work";
	host.files = files;
	host.pid = pid;
	host.running = (other) => running.includes(other);
	host.state = {
		load: (name) => kept.get(name),
		save(name, text) {
			kept.set(name, text);
		},
		remove(name) {
			kept.delete(name);
		},
	};
	return new Editor(host);
}

test("Ctrl-C twice with nothing to cancel quits, keeping what's unsaved, and dim --resume with the session it names opens it all again", () => {
	const kept = new Map<string, string>();
	const files = new Map([["a.txt", "one\n"], ["b.txt", "two\n"]]);
	const first = keeping(kept, files, 1);
	const host = first.host as FakeHost;
	let farewell: string | undefined;
	host.quit = (said) => {
		farewell = said;
		host.quitCount++;
	};
	first.open("a.txt");
	first.open("b.txt");
	first.feedKeys("Axx<C-c>");
	// The first cancels insert; the next says what another does.
	first.feedKeys("<C-c>");
	assert.equal(host.quitCount, 0);
	assert.match(first.ui.message?.text ?? "", /Ctrl-C again quits/);
	// Another key in between starts it over.
	first.feedKeys("l<C-c>");
	assert.equal(host.quitCount, 0);
	first.feedKeys("<C-c>");
	assert.equal(host.quitCount, 1);
	const id = /dim --resume (\w+)$/.exec(farewell ?? "")?.[1];
	assert.ok(id);
	assert.equal(unsaved(kept), 1);
	const second = keeping(kept, files, 2);
	second.resume(id);
	assert.equal(second.buffer.filename, "b.txt");
	assert.deepEqual(second.buffer.lines, ["twoxx"]);
	assert.deepEqual(second.openFiles().sort(), ["a.txt", "b.txt"]);
	// It keeps its name, :qa says so too, and the last one here is resumed
	// with none.
	farewell = undefined;
	second.host.quit = (said) => {
		farewell = said;
	};
	second.feedKeys(":w<CR>:bd<CR>:qa<CR>");
	assert.match(farewell ?? "", new RegExp(`dim --resume ${id}$`));
	const third = keeping(kept, files, 3);
	third.resume();
	assert.deepEqual(third.openFiles(), ["a.txt"]);
	// :q closing the last file there is lets the session go.
	farewell = "";
	third.host.quit = (said) => {
		farewell = said;
	};
	third.feedKeys(":q<CR>");
	assert.equal(farewell, undefined);
	const gone = keeping(kept, files, 5);
	gone.resume();
	assert.match(gone.ui.message?.text ?? "", /Nothing to resume/);
	gone.resume(id);
	assert.match(gone.ui.message?.text ?? "", new RegExp(`No session "${id}"`));
	const fourth = keeping(new Map(), files, 4);
	fourth.resume();
	assert.match(fourth.ui.message?.text ?? "", /Nothing to resume/);
	fourth.resume("nope");
	assert.match(fourth.ui.message?.text ?? "", /No session "nope"/);
});

test("a session resumed has its tabs and panes back, each on its file where it was", () => {
	const kept = new Map<string, string>();
	const lines = Array.from({length: 50}, (_, i) => `line ${i}`).join("\n");
	const files = new Map([
		["a.txt", `${lines}\n`],
		["b.txt", "b\n"],
		["c.txt", "c\n"],
	]);
	const first = keeping(kept, files, 1);
	let farewell: string | undefined;
	first.host.quit = (said) => {
		farewell = said;
	};
	first.open("a.txt");
	first.feedKeys("30G:vsplit b.txt<CR>:tabnew c.txt<CR>gT");
	first.feedKeys(":qa<CR>");
	const id = /dim --resume (\w+)$/.exec(farewell ?? "")?.[1];
	assert.ok(id);
	const second = keeping(kept, files, 2);
	second.resume(id);
	assert.equal(second.layout.tabs.length, 2);
	assert.equal(second.layout.tabIndex, 0);
	assert.deepEqual(
		second.layout.windows.map((window) => window.buffer.filename).sort(),
		["a.txt", "b.txt"],
	);
	assert.equal(second.buffer.filename, "b.txt");
	assert.equal(
		second.layout.windows.find((window) => window.buffer.filename === "a.txt")
			?.cursor.line,
		29,
	);
	second.feedKeys("gt");
	assert.equal(second.buffer.filename, "c.txt");
});

test("changes a Dim hadn't saved when it stopped come back with the file, and undo goes back to it as saved", () => {
	const kept = new Map<string, string>();
	const files = new Map([["a.txt", "one\ntwo\nthree\n"]]);
	const first = keeping(kept, files, 1);
	first.open("a.txt");
	first.feedKeys("jxjAend");
	first.keepUnsaved();
	assert.equal(unsaved(kept), 1);
	const second = keeping(kept, files, 2);
	second.open("a.txt");
	assert.deepEqual(second.buffer.lines, ["one", "wo", "threeend"]);
	assert.equal(second.buffer.modified, true);
	assert.match(second.ui.message?.text ?? "", /^Restored unsaved changes/);
	second.feedKeys("<Esc>uu");
	assert.deepEqual(second.buffer.lines, ["one", "two", "three"]);
	second.feedKeys("<C-r><C-r>:w<CR>");
	assert.equal(files.get("a.txt"), "one\nwo\nthreeend\n");
	second.keepUnsaved();
	assert.equal(unsaved(kept), 0);
});

test("kept changes aren't taken up while their Dim runs, or once the file has changed, and :e! and :q! give them up", () => {
	const kept = new Map<string, string>();
	const files = new Map([["a.txt", "one\ntwo\nthree\n"]]);
	const first = keeping(kept, files, 1);
	first.open("a.txt");
	first.feedKeys("x");
	first.keepUnsaved();
	const beside = keeping(kept, files, 2, [1]);
	beside.open("a.txt");
	assert.deepEqual(beside.buffer.lines, ["one", "two", "three"]);
	files.set("a.txt", "uno\ntwo\nthree\n");
	const later = keeping(kept, files, 3);
	later.open("a.txt");
	assert.deepEqual(later.buffer.lines, ["uno", "two", "three"]);
	assert.match(later.ui.message?.text ?? "", /:recover puts them back/);
	later.feedKeys(":recover<CR>");
	assert.deepEqual(later.buffer.lines, ["ne", "two", "three"]);
	later.feedKeys("u");
	assert.deepEqual(later.buffer.lines, ["uno", "two", "three"]);
	files.set("a.txt", "one\ntwo\nthree\nfour\n");
	const merged = keeping(kept, files, 5);
	merged.open("a.txt");
	assert.deepEqual(merged.buffer.lines, ["ne", "two", "three", "four"]);
	assert.match(
		merged.ui.message?.text ?? "",
		/merged with the file's own since/,
	);
	files.set("a.txt", "one\ntwo\nthree\n");
	const again = keeping(kept, files, 4);
	again.open("a.txt");
	assert.deepEqual(again.buffer.lines, ["ne", "two", "three"]);
	again.feedKeys(":e!<CR>");
	assert.deepEqual(again.buffer.lines, ["one", "two", "three"]);
	assert.equal(unsaved(kept), 0);
	again.feedKeys("x");
	again.keepUnsaved();
	assert.equal(unsaved(kept), 1);
	again.feedKeys(":q!<CR>");
	assert.equal(unsaved(kept), 0);
});

test("history, places and undo come back in the next run", () => {
	const kept = new Map<string, string>();
	const files = new Map([["a.txt", "one\ntwo\nthree\n"]]);
	const make = (): Editor => {
		const host = fakeHost({"a.txt": "one\ntwo\nthree\n"});
		host.cwd = () => "/work";
		host.state = {
			load: (name) => kept.get(name),
			save(name, text) {
				kept.set(name, text);
			},
			remove(name) {
				kept.delete(name);
			},
		};
		host.files = files;
		const editor = new Editor(host);
		Plugging.plug(editor, {
			git: gitPlugin({
				base: () => undefined,
				branch: () => undefined,
				status: () => new Map(),
				stage: () => undefined,
				blame: () => "",
				run: () => ({output: "", ok: true}),
			}),
		});
		return editor;
	};
	const first = make();
	first.feedKeys(":set undofile<CR>");
	first.open("a.txt");
	first.feedKeys("jx:w<CR>:q<CR>");
	assert.equal(files.get("a.txt"), "one\nwo\nthree\n");
	const second = make();
	second.feedKeys(":set undofile<CR>");
	second.open("a.txt");
	assert.equal(second.window.cursor.line, 1);
	second.feedKeys("u");
	assert.deepEqual(second.buffer.lines, ["one", "two", "three"]);
	second.feedKeys(":<Up>");
	assert.equal(second.command.line.text, "set undofile");
	second.feedKeys("<Esc><C-r>:diff opened<CR>");
	assert.equal(second.ui.message?.text, "Diff on: 0 changes vs file as opened");
	files.set("a.txt", "changed\n");
	const third = make();
	third.feedKeys(":set undofile<CR>");
	third.open("a.txt");
	third.feedKeys("u");
	assert.deepEqual(third.buffer.lines, ["changed"]);
});

test("the completion menu: language server, lines, files, and following the typing", async () => {
	const host = fakeHost({"src/a.ts": "const value = 1;\nval\n"});
	host.cwd = () => "/work";
	host.hasLanguageServer = () => true;
	host.completion = async () => [
		{label: "valueOf", insert: "valueOf", detail: "method"},
		{label: "value", insert: "value", detail: "variable"},
		{label: "other", insert: "other"},
	];
	host.signature = async () => "```\nf(a: number)\n```";
	host.list = () => [
		{name: "a.ts", directory: false},
		{name: "about", directory: true},
	];
	const editor = new Editor(host);
	editor.open("src/a.ts");
	editor.feedKeys("jA<C-x><C-o>");
	await new Promise((done) => setTimeout(done, 0));
	assert.equal(editor.buffer.lines[1], "valueOf");
	assert.match(
		editor.ui.popup ?? "",
		/> valueOf {2}method\n {2}value {2}variable/,
	);
	editor.feedKeys("<C-n>");
	assert.equal(editor.buffer.lines[1], "value");
	editor.feedKeys("<C-e>");
	assert.equal(editor.buffer.lines[1], "val");
	editor.feedKeys("<C-n><C-y>;<Esc>");
	assert.equal(editor.buffer.lines[1], "value;");
	assert.equal(editor.mode, "normal");
	editor.feedKeys("ocon<C-x><C-l><Esc>");
	assert.equal(editor.buffer.lines[2], "const value = 1;");
	editor.feedKeys("o./a<C-x><C-f><C-n><Esc>");
	assert.equal(editor.buffer.lines[3], "./about/");
	editor.feedKeys(":set autocomplete<CR>ova");
	assert.match(editor.ui.popup ?? "", / {2}value/);
	assert.equal(editor.buffer.lines[4], "va");
	editor.feedKeys("<C-n><Esc>");
	assert.equal(editor.buffer.lines[4], "value");
	editor.feedKeys("of(<C-s>");
	await new Promise((done) => setTimeout(done, 0));
	assert.match(editor.ui.popup ?? "", /f\(a: number\)/);
	editor.feedKeys("<Esc>");
	assert.equal(editor.mode, "normal");
});

test("patterns: very magic, \\zs and \\ze, counts, look-arounds and classes", () => {
	check("foo(bar)", ":s/\\v(o+)\\((\\w+)\\)/\\2\\1/<CR>", "fbaroo");
	check("foobar", ":s/foo\\zsbar/X/<CR>", "fooX");
	check("foobar", ":s/foo\\zebar/X/<CR>", "Xbar");
	check("aaaa", ":s/a\\{2}/X/<CR>", "Xaa");
	check("aaaa", ":s/a\\{-1,}/X/<CR>", "Xaaa");
	check("a.b axb", ":s/\\Va.b/X/g<CR>", "X axb");
	check("foobar foobaz", ":s/foo\\(baz\\)\\@=/X/<CR>", "foobar Xbaz");
	check("foobar foobaz", ":s/\\v(foo)@<=baz/X/<CR>", "foobar fooX");
	check("x1 xy", ":s/x\\a/Z/<CR>", "x1 Z");
	check("a{b}", ":s/{b}/X/<CR>", "aX");
	check("a[1] b", ":s/\\[1\\]/X/<CR>", "aX b");
});

test(":s flags: c asks at each match, n counts, e keeps quiet; \\u and \\U change case", () => {
	const editor = edit("a a a\na", ":%s/a/b/gc<CR>");
	assert.match(editor.ui.message?.text ?? "", /replace with b/);
	editor.feedKeys("yny");
	assert.deepEqual(editor.buffer.lines, ["b a b", "a"]);
	editor.feedKeys("q");
	assert.deepEqual(editor.buffer.lines, ["b a b", "a"]);
	editor.feedKeys("u");
	assert.deepEqual(editor.buffer.lines, ["a a a", "a"]);
	editor.feedKeys(":%s/a/b/gc<CR>na");
	assert.deepEqual(editor.buffer.lines, ["a b b", "b"]);
	assert.equal(
		edit("a a\na", ":%s/a//gn<CR>").ui.message?.text,
		"3 matches on 2 lines",
	);
	assert.equal(edit("a", ":s/x/y/e<CR>").ui.message, undefined);
	check("hello world", ":s/\\w\\+/\\u&/g<CR>", "Hello World");
	check(
		"hello world",
		":s/\\(\\w\\+\\) \\(\\w\\+\\)/\\U\\1\\E \\2/<CR>",
		"HELLO world",
	);
});

test("pasting over a selection replaces it", () => {
	const paste = (text: string, keys: string, pasted: string): Editor => {
		const editor = edit(text, keys);
		editor.paste(pasted);
		return editor;
	};
	assert.deepEqual(paste("foo bar baz", "wviw", "XY").buffer.lines, [
		"foo XY baz",
	]);
	assert.deepEqual(paste("a\nb\nc", "jV", "X\nY\n").buffer.lines, [
		"a",
		"X",
		"Y",
		"c",
	]);
	assert.deepEqual(paste("abc\ndef\nghi", "l<C-v>j", "Z").buffer.lines, [
		"aZc",
		"df",
		"ghi",
	]);
	const editor = paste("foo bar", "yiwwviw", "XY");
	assert.equal(editor.mode, "normal");
	editor.feedKeys("P");
	assert.deepEqual(editor.buffer.lines, ["foo XfooY"]);
});

test("a command typed from visual mode keeps its selection showing until it runs", () => {
	const dim = edit("a\nb\nc\nd", "jVj:");
	assert.equal(dim.command.line.text, "'<,'>");
	assert.deepEqual(Visual.shownSelection(dim)?.range, {
		linewise: true,
		from: 1,
		to: 2,
	});
	dim.feedKeys("d<CR>");
	assert.deepEqual(dim.buffer.lines, ["a", "d"]);
	assert.equal(Visual.shownSelection(dim), undefined);
	dim.feedKeys(":");
	assert.equal(Visual.shownSelection(dim), undefined);
});

test("<C-g> says where the cursor is without a second key", () => {
	const editor = edit("one\ntwo", "j<C-g>");
	assert.equal(editor.ui.message?.text, '"[No Name]" 2 lines --100%--');
});

test(":append, :insert and :change take the lines after them as text", () => {
	const run = (text: string, command: string): string[] => {
		const editor = edit(text, "");
		Commands.ex(editor, command);
		return editor.buffer.lines;
	};
	assert.deepEqual(run("a\nb", "1append\nx\ny\n.\n$d"), ["a", "x", "y"]);
	assert.deepEqual(run("a\nb", "0append\ntop"), ["top", "a", "b"]);
	assert.deepEqual(run("a\nb", "2insert\nx"), ["a", "x", "b"]);
	assert.deepEqual(run("a\nb\nc", "1,2change\nX"), ["X", "c"]);
	// Typed alone they open a line, and Esc ends the text.
	assert.deepEqual(edit("a\nb", ":1a<CR>x<Esc>").buffer.lines, ["a", "x", "b"]);
	assert.deepEqual(edit("a\nb", ":2i<CR>x<Esc>").buffer.lines, ["a", "x", "b"]);
	assert.deepEqual(edit("a\nb\nc", ":1,2c<CR>x<Esc>").buffer.lines, ["x", "c"]);
});

test(":sort takes a pattern, and :pu, :k, :* and :l their vim forms", () => {
	assert.deepEqual(edit("a 3\nb 1\nc 2", ":sort /. /<CR>").buffer.lines, [
		"b 1",
		"c 2",
		"a 3",
	]);
	assert.deepEqual(edit("1 c\n2 a\n3 b", ":sort /[a-z]/ r<CR>").buffer.lines, [
		"2 a",
		"3 b",
		"1 c",
	]);
	assert.deepEqual(edit("0x1f\n0xa\n0x2", ":sort x<CR>").buffer.lines, [
		"0x2",
		"0xa",
		"0x1f",
	]);
	assert.deepEqual(edit("a\nb", ":2y<CR>:0pu<CR>").buffer.lines, [
		"b",
		"a",
		"b",
	]);
	assert.deepEqual(edit("a\nb", ":1y<CR>:2pu!<CR>").buffer.lines, [
		"a",
		"a",
		"b",
	]);
	assert.deepEqual(edit(
		"a\nb\nc",
		":2ka<CR>:'ad<CR>",
	).buffer.lines, ["a", "c"]);
	assert.deepEqual(edit("a\nb\nc", "Vj<Esc>G:*d<CR>").buffer.lines, ["c"]);
	assert.equal(edit("a\tb", ":l<CR>").ui.message?.text, "a^Ib$");
	assert.match(
		edit("a\nb\nc\nd", ":2z=3<CR>").ui.popup ?? "",
		/a\n-+\nb\n-+\nc/,
	);
});

test(":undojoin makes the next change one step with the last", () => {
	assert.deepEqual(edit("a\nb\nc", ":d<CR>:undojoin<CR>:d<CR>u").buffer.lines, [
		"a",
		"b",
		"c",
	]);
	assert.deepEqual(edit("a\nb\nc", ":d<CR>:d<CR>u").buffer.lines, ["b", "c"]);
});

test("what needs Vimscript is refused, not misread", () => {
	const said = (keys: string): string => {
		const editor = edit("a", keys);
		assert.deepEqual(editor.buffer.lines, ["a"]);
		return editor.ui.message?.error ? editor.ui.message.text : "";
	};
	assert.match(said(":s/a/\\=1/<CR>"), /no expressions/);
	assert.match(said(":echo 1+1<CR>"), /no expressions/);
	assert.match(said(":execute 'd'<CR>"), /no Vimscript/);
	assert.match(said(":if 1<CR>"), /no Vimscript/);
	assert.equal(edit("a", ":echo 'hi'<CR>").ui.message?.text, "hi");
});

test(":cdo runs a command at each place of a list, and :cfdo in each file", () => {
	const places = [
		{path: "a.ts", line: 1, col: 0, label: "foo"},
		{path: "a.ts", line: 3, col: 0, label: "foo"},
		{path: "b.ts", line: 0, col: 0, label: "foo"},
	];
	const open = (): {editor: Editor; host: FakeHost} => {
		const host = fakeHost({
			"a.ts": "one\nfoo\ntwo\nfoo\n",
			"b.ts": "foo\nbar\n",
		});
		host.listFiles = () => ["a.ts", "b.ts"];
		const editor = new Editor(host);
		Screen.setSize(editor, 80, 24);
		editor.options.hidden = true;
		Commands.ex(editor, "edit a.ts");
		Sidebar.showInTree(editor, ":grep foo", places, {keep: true});
		return {editor, host};
	};
	// A place keeps to its line as the ones above it go.
	const each = open();
	Commands.ex(each.editor, "cdo d");
	assert.deepEqual(each.editor.buffers.map((buffer) => buffer.lines), [
		["one", "two"],
		["bar"],
	]);
	const whole = open();
	Commands.ex(whole.editor, "cfdo %s/foo/X/g | update");
	assert.equal(whole.host.files.get("a.ts"), "one\nX\ntwo\nX\n");
	assert.equal(whole.host.files.get("b.ts"), "X\nbar\n");
	assert.match(edit("a", ":cdo d<CR>").ui.message?.text ?? "", /E42/);
});

test("the language server hears of a change to any buffer, each with its own text", () => {
	const host = fakeHost({"a.ts": "one\n", "b.ts": "two\n"});
	const told = new Map<string, () => string>();
	host.textChanged = (path, text) => told.set(path, text);
	const editor = new Editor(host);
	editor.options.hidden = true;
	editor.open("a.ts");
	told.clear();
	// A change, then another file before the first could be sent.
	editor.feedKeys("x:e b.ts<CR>x");
	assert.equal(told.get("a.ts")?.(), "ne");
	assert.equal(told.get("b.ts")?.(), "wo");
	// Buffers that aren't showing change too.
	told.clear();
	editor.feedKeys(":bufdo normal Ax<CR>:b a.ts<CR>");
	assert.equal(told.get("a.ts")?.(), "nex");
	assert.equal(told.get("b.ts")?.(), "wox");
	told.clear();
	editor.feedKeys("u");
	assert.equal(told.get("a.ts")?.(), "ne");
});

test("<C-]> in insert mode puts a symbol in place of its name, as Tab does, and an abbreviation's text in place of it", () => {
	check("", "ia \\to<C-]> b<Esc>", "a → b");
	// A pair is typed between.
	check("", "i\\<><C-]>x<Esc>", "⟨x⟩");
	// Part of a name is the shortest name beginning so.
	check("", "i\\lam<C-]> \\alp<C-]><Esc>", "λ α");
	// A backslash is itself until the key says otherwise.
	check("", "i\"a\\n\" \\to x<Esc>", "\"a\\n\" \\to x");
	check("", "ix \\to<C-]><Esc>u", "");
	// A dot types the name again, and the key.
	check("", "i\\N<C-]><Esc>.", "ℕℕ");
	// Tab does as much after a symbol's name, and is a tab anywhere else.
	check("", "ia \\to<Tab> b<Esc>", "a → b");
	check("", ":set noexpandtab<CR>ia\\zzzz<Tab>b<Tab>c<Esc>", "a\\zzzz\tb\tc");
	const editor = edit("", ":iabbrev teh the<CR>iteh<C-]>!<Esc>");
	assert.equal(editor.buffer.lines[0], "the!");
	editor.feedKeys("ccno<C-]><Esc>");
	assert.equal(editor.buffer.lines[0], "no");
	assert.equal(editor.ui.message?.text, "Nothing to expand before the cursor");
});

test("with a layout without Latin letters, commands are the keys in their places", () => {
	// Russian: о is j, ц is w, в is d, д is l, ч is x, м is v, Ш is I.
	check("one two\nthree", "о", "one two\nthree", [1, 0]);
	check("one two three", "вц", "two three");
	check("one two three", "ддч", "on two three");
	check("one two", "цч", "one wo");
	check("one two", "Шab<Esc>", "abone two");
	// Visual mode, and Ctrl with the key.
	check("one two", "мцв", "wo");
	check("a\nb\nc", "<C-о>", "a\nb\nc", [1, 0]);
	// Greek, Hebrew, Georgian and Korean.
	check("one\ntwo", "ξ", "one\ntwo", [1, 0]);
	check("one\ntwo", "ח", "one\ntwo", [1, 0]);
	check("one\ntwo", "ჯ", "one\ntwo", [1, 0]);
	check("one\ntwo", "ㅓ", "one\ntwo", [1, 0]);
});

test("a layout's letters are kept as they are where Dim takes text", () => {
	check("слово", "fвx", "слоо");
	check("слово", "tвx", "слво");
	check("abc", "rж", "жbc");
	check("abc", "iжук<Esc>", "жукabc");
	check("abc", "Aы<Esc>", "abcы");
	const editor = edit("abc", ":s/b/ф/<CR>");
	assert.equal(editor.buffer.lines[0], "aфc");
});

test("where the terminal says a key is, that wins over Dim's own tables", () => {
	const editor = edit("one\ntwo", "");
	// ж is ; on a Russian keyboard; the terminal says it was the j key.
	editor.feed("ж", "j");
	assert.deepEqual(editor.window.cursor, {line: 1, col: 0});
});
