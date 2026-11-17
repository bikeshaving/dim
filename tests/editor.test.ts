import assert from "node:assert/strict";
import {test} from "node:test";

import {Editor, type Host} from "../src/editor.ts";
import {detectIndent} from "../src/text.ts";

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
	editor.setText(text);
	editor.feedKeys(keys);
	return editor;
}

function check(text: string, keys: string, expected: string, cursor?: [number, number]): void {
	const editor = edit(text, keys);
	assert.equal(editor.lines.join("\n"), expected);
	if (cursor) {
		assert.deepEqual([editor.cursor.line, editor.cursor.col], cursor);
	}
}

test("motions", () => {
	assert.deepEqual(edit("foo bar.baz qux", "w").cursor, {line: 0, col: 4});
	assert.deepEqual(edit("foo bar.baz qux", "ww").cursor, {line: 0, col: 7});
	assert.deepEqual(edit("foo bar.baz qux", "W").cursor, {line: 0, col: 4});
	assert.deepEqual(edit("foo bar.baz qux", "WW").cursor, {line: 0, col: 12});
	assert.deepEqual(edit("foo bar", "e").cursor, {line: 0, col: 2});
	assert.deepEqual(edit("foo bar", "$b").cursor, {line: 0, col: 4});
	assert.deepEqual(edit("foo bar", "$ge").cursor, {line: 0, col: 2});
	assert.deepEqual(edit("foo\n\nbar", "w").cursor, {line: 1, col: 0});
	assert.deepEqual(edit("  foo", "$^").cursor, {line: 0, col: 2});
	assert.deepEqual(edit("a\nb\nc\nd", "G").cursor, {line: 3, col: 0});
	assert.deepEqual(edit("a\nb\nc\nd", "G2gg").cursor, {line: 1, col: 0});
	assert.deepEqual(edit("a\nb\nc\nd", "3G").cursor, {line: 2, col: 0});
	assert.deepEqual(edit("a,b,c,d", "f,;").cursor, {line: 0, col: 3});
	assert.deepEqual(edit("a,b,c,d", "t,;").cursor, {line: 0, col: 2});
	assert.deepEqual(edit("a,b,c,d", "$F,,").cursor, {line: 0, col: 5});
	assert.deepEqual(edit("if (a(b)) {", "%").cursor, {line: 0, col: 8});
	assert.deepEqual(edit("one\ntwo\n\nthree", "}").cursor, {line: 2, col: 0});
});

test("j and k remember the column", () => {
	const editor = edit("long line\nab\nlong line", "$jj");
	assert.deepEqual(editor.cursor, {line: 2, col: 8});
	assert.deepEqual(edit("long line\nab\nlong line", "5ljj").cursor, {line: 2, col: 5});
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
	assert.equal(editor.modified, true);
	editor.feedKeys("u");
	assert.equal(editor.modified, false);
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
	editor.setSize(40, 10);
	editor.setText(Array.from({length: 50}, (_, i) => `line ${i}`).join("\n"));
	editor.feedKeys("V<C-d>");
	assert.equal(editor.mode, "visual-line");
	assert.equal(editor.cursor.line, 9);
	editor.feedKeys("d");
	assert.equal(editor.lines[0], "line 10");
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
	assert.deepEqual(edit("foo bar foo", "/foo<CR>").cursor, {line: 0, col: 8});
	assert.deepEqual(edit("foo\nbar\nfoo", "/foo<CR>").cursor, {line: 2, col: 0});
	assert.deepEqual(edit("foo\nbar\nfoo", "/foo<CR>n").cursor, {line: 0, col: 0});
	assert.deepEqual(edit("foo\nbar\nfoo", "?bar<CR>").cursor, {line: 1, col: 0});
	assert.deepEqual(edit("foo\nbar\nfoo", "/foo<CR>N").cursor, {line: 0, col: 0});
	assert.deepEqual(edit("foo foobar foo", "*").cursor, {line: 0, col: 11});
	assert.deepEqual(edit("a(b) a(c)", "/a(c<CR>").cursor, {line: 0, col: 5});
	assert.deepEqual(edit("ab abc", "/\\<abc\\><CR>").cursor, {line: 0, col: 3});
	const missing = edit("foo", "/zzz<CR>");
	assert.equal(missing.message?.text, "E486: Pattern not found: zzz");
});

test("substitute", () => {
	check("foo foo\nfoo", ":s/foo/bar/<CR>", "bar foo\nfoo");
	check("foo foo\nfoo", ":s/foo/bar/g<CR>", "bar bar\nfoo");
	check("foo foo\nfoo", ":%s/foo/bar/g<CR>", "bar bar\nbar");
	check("a,b", ":s/,/\\r/<CR>", "a\nb");
	check("hello world", ":s/\\(\\w\\+\\) \\(\\w\\+\\)/\\2 \\1/<CR>", "world hello");
	check("abc", ":s/b/[&]/<CR>", "a[b]c");
	check("a\nb\nc\nd", ":2,3s/^/-/<CR>", "a\n-b\n-c\nd");
	check("FOO", ":s/foo/x/i<CR>", "x");
	check("a/b", ":s#/#-#<CR>", "a-b");
	check("aa\naa", ":s/a/b/<CR>j:&&<CR>", "ba\nba");
});

test("ex commands", () => {
	assert.deepEqual(edit("a\nb\nc", ":3<CR>").cursor, {line: 2, col: 0});
	assert.deepEqual(edit("a\nb\nc", ":$<CR>").cursor, {line: 2, col: 0});
	check("a\nb\nc", ":2d<CR>", "a\nc");
	check("a\nb\nc", ":%d<CR>", "");
	check("a\nb\nc", ":1,2y<CR>Gp", "a\nb\nc\na\nb");
	check("a\nb\nc", ":%j<CR>", "a b c");
	check("a\nb", ":%><CR>", "  a\n  b");
	const editor = edit("a", ":set nu ts=4<CR>");
	assert.equal(editor.options.number, true);
	assert.equal(editor.options.tabstop, 4);
	assert.equal(edit("a", ":set bogus<CR>").message?.text, "E518: Unknown option: bogus");
	assert.equal(edit("a", ":frob<CR>").message?.text, "E492: Not an editor command: frob");
});

test("files: write, quit and edit", () => {
	const host = fakeHost({"a.txt": "one\ntwo\n"});
	const editor = new Editor(host);
	editor.open("a.txt");
	assert.deepEqual(editor.lines, ["one", "two"]);
	assert.equal(editor.message?.text, '"a.txt" 2L, 8B');

	editor.feedKeys("x:q<CR>");
	assert.equal(host.quitCount, 0);
	assert.equal(editor.message?.text, "E37: No write since last change (add ! to override)");

	editor.feedKeys(":w<CR>");
	assert.equal(host.files.get("a.txt"), "ne\ntwo\n");
	assert.equal(editor.modified, false);

	editor.feedKeys(":q<CR>");
	assert.equal(host.quitCount, 1);

	editor.feedKeys("dd:q!<CR>");
	assert.equal(host.quitCount, 2);

	editor.feedKeys(":e!<CR>");
	assert.deepEqual(editor.lines, ["ne", "two"]);

	editor.feedKeys("x:wq<CR>");
	assert.equal(host.files.get("a.txt"), "e\ntwo\n");
	assert.equal(host.quitCount, 3);

	editor.feedKeys("ZZ");
	assert.equal(host.quitCount, 4);

	editor.feedKeys(":w a.txt.bak<CR>");
	assert.equal(host.files.get("a.txt.bak"), "e\ntwo\n");
	editor.feedKeys(":w a.txt.bak<CR>");
	assert.equal(editor.message?.text, "E13: File exists (add ! to override)");
});

test("files: new files, no name and line endings", () => {
	const host = fakeHost({"dos.txt": "a\r\nb\r\n", "noeol.txt": "a\nb"});
	const editor = new Editor(host);
	editor.feedKeys(":w<CR>");
	assert.equal(editor.message?.text, "E32: No file name");
	editor.feedKeys("ihi<Esc>:w new.txt<CR>");
	assert.equal(host.files.get("new.txt"), "hi\n");
	assert.equal(editor.filename, "new.txt");

	editor.open("dos.txt");
	assert.deepEqual(editor.lines, ["a", "b"]);
	editor.feedKeys("x:w<CR>");
	assert.equal(host.files.get("dos.txt"), "\r\nb\r\n");

	editor.open("noeol.txt");
	editor.feedKeys("Ax<Esc>:w<CR>");
	assert.equal(host.files.get("noeol.txt"), "ax\nb");

	editor.open("missing.txt");
	assert.equal(editor.message?.text, '"missing.txt" [New]');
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
	assert.deepEqual(edit("a\nb\nc", "majjmb'a").cursor, {line: 0, col: 0});
	assert.deepEqual(edit("a\nb\nc", "G''").cursor, {line: 0, col: 0});
	check("a\nb\nc\nd", "majjd'a", "d");
});

test("scrolling keeps the cursor in view", () => {
	const text = Array.from({length: 100}, (_, i) => `line ${i + 1}`).join("\n");
	const editor = edit(text, "");
	editor.setSize(80, 20);
	editor.feedKeys("50G");
	assert.ok(editor.cursor.line >= editor.top && editor.cursor.line < editor.top + 20);
	editor.feedKeys("zt");
	assert.equal(editor.top, 49 - 5);
	editor.feedKeys("<C-d>");
	assert.equal(editor.cursor.line, 59);
	editor.feedKeys("gg");
	assert.equal(editor.top, 0);
	editor.feedKeys("<C-e><C-e><C-e><C-e><C-e><C-e>");
	assert.equal(editor.top, 6);
	assert.equal(editor.cursor.line, 11);
	editor.feedKeys("G");
	assert.equal(editor.top, 80);
	assert.equal(editor.ruler().percent, "Bot");
});

test("ruler", () => {
	const editor = edit("\tab\n\n", ":set ts=8<CR>");
	assert.equal(editor.ruler().position, "1,1-8");
	editor.feedKeys("l");
	assert.equal(editor.ruler().position, "1,2-9");
	editor.feedKeys("j");
	assert.equal(editor.ruler().position, "2,0-1");
});

test("j and k keep the display column across tabs", () => {
	assert.deepEqual(edit("function f\n\treturn x", ":set ts=8<CR>wj").cursor, {line: 1, col: 2});
});

test("a short file never scrolls above the first line", () => {
	const editor = edit("a\nb\nc\nd\ne", "");
	editor.setSize(80, 7);
	editor.feedKeys("G");
	assert.equal(editor.top, 0);
	editor.feedKeys("ox<Esc>");
	assert.equal(editor.top, 0);
});

function openFile(text: string, keys: string): Editor {
	const editor = new Editor(fakeHost({"file.ts": text}));
	editor.open("file.ts");
	editor.feedKeys(keys);
	return editor;
}

test("indentation follows the file", () => {
	assert.deepEqual(detectIndent(["f() {", "\tif (x) {", "\t\ty();", "\t}", "}"]), {expandtab: false, shiftwidth: 0});
	assert.deepEqual(detectIndent(["f() {", "    if (x) {", "        y();", "    }", "}"]), {expandtab: true, shiftwidth: 4});
	assert.deepEqual(detectIndent(["/**", " * doc", " */", "a", "  b"]), {expandtab: true, shiftwidth: 2});
	assert.equal(detectIndent(["a", "b"]), undefined);
	assert.deepEqual(openFile("f() {\n\treturn 1;\n}", "j>>o2<Esc>").lines, ["f() {", "\t\treturn 1;", "\t\t2", "}"]);
	assert.deepEqual(openFile("f() {\n    return 1;\n}", "j>>A<Tab>x<Esc>").lines, ["f() {", "        return 1;   x", "}"]);
});

test("backspace deletes spaces back to the last indent stop", () => {
	assert.deepEqual(openFile("a\n    b\n        c", "jjI<BS><Esc>").lines, ["a", "    b", "    c"]);
	assert.deepEqual(openFile("a\n    b\n      c", "jjI<BS><Esc>").lines, ["a", "    b", "    c"]);
	assert.deepEqual(openFile("a\n    b", ":set sts=0<CR>jI<BS><Esc>").lines, ["a", "   b"]);
	assert.deepEqual(openFile("a\n    b", "jA <BS><BS>c<Esc>").lines, ["a", "    c"]);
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
	editor.setSize(40, 10);
	editor.feedKeys("$0");
	assert.equal(editor.left, 0);
});

test("dragging the mouse selects text", () => {
	const editor = edit("one two three\nfour five", "");
	editor.click(0, 4);
	editor.drag(1, 3);
	assert.equal(editor.mode, "visual");
	editor.feed("d");
	assert.deepEqual(editor.lines, ["one  five"]);
});

test("double-click selects a word and triple-click a line", () => {
	const editor = edit("one two three\nfour", "");
	editor.selectAt(0, 5, 2);
	editor.feed("d");
	assert.deepEqual(editor.lines, ["one  three", "four"]);
	editor.selectAt(1, 0, 3);
	assert.equal(editor.mode, "visual-line");
	editor.feed("d");
	assert.deepEqual(editor.lines, ["one  three"]);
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
	assert.equal(edit("😀😀", "l").cursor.col, 2);
	assert.equal(edit("😀😀", "ll").cursor.col, 2);
	assert.equal(edit("😀😀", "lh").cursor.col, 0);
	assert.equal(edit("😀😀", "$").cursor.col, 2);
	assert.equal(edit("😀😀b", "2l").cursor.col, 4);
	assert.equal(edit("a😀b", "tb").cursor.col, 1);
	assert.equal(edit("a😀b", "$T😀").cursor.col, 3);
	assert.deepEqual(edit("a😀b", "lv").visualRange(), {linewise: false, start: {line: 0, col: 1}, end: {line: 0, col: 3}});
	assert.equal(edit("😀", "").cursor.col, 0);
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

function lspEditor(files: Record<string, string>, definition: Host["definition"]): {editor: Editor; redraws: () => number} {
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
	const {editor, redraws} = lspEditor({"a.ts": "one\ntwo\nthree\n"}, async () => [{path: "a.ts", line: 2, col: 1}]);
	editor.feedKeys("jgd");
	assert.equal(editor.message?.text, "Looking for the definition...");
	await new Promise((done) => setImmediate(done));
	assert.deepEqual(editor.cursor, {line: 2, col: 1});
	assert.equal(editor.message, undefined);
	assert.equal(redraws(), 1);
	editor.feedKeys("<C-o>");
	assert.deepEqual(editor.cursor, {line: 1, col: 0});
	editor.feedKeys("<C-i>");
	assert.deepEqual(editor.cursor, {line: 2, col: 1});
});

test("gd opens another file and <C-o> returns to the first", async () => {
	const {editor} = lspEditor({"a.ts": "one\ntwo\n", "b.ts": "x\ny\nz\n"}, async () => [{path: "b.ts", line: 1, col: 0}]);
	editor.feedKeys("j<C-]>");
	await new Promise((done) => setImmediate(done));
	assert.equal(editor.filename, "b.ts");
	assert.equal(editor.cursor.line, 1);
	editor.feedKeys("<C-o>");
	assert.equal(editor.filename, "a.ts");
	assert.equal(editor.cursor.line, 1);
});

test("with nohidden, gd will not leave a file with unsaved changes", async () => {
	const {editor} = lspEditor({"a.ts": "one\n", "b.ts": "x\n"}, async () => [{path: "b.ts", line: 0, col: 0}]);
	editor.feedKeys(":set nohidden<CR>x");
	editor.feedKeys("gd");
	await new Promise((done) => setImmediate(done));
	assert.equal(editor.filename, "a.ts");
	assert.equal(editor.message?.error, true);
	assert.equal(editor.message?.text.startsWith("E37"), true);
});

test("gd ignores an answer after the cursor has moved", async () => {
	const {editor} = lspEditor({"a.ts": "one\ntwo\nthree\n"}, async () => [{path: "a.ts", line: 2, col: 0}]);
	editor.feedKeys("gdj");
	await new Promise((done) => setImmediate(done));
	assert.equal(editor.cursor.line, 1);
	assert.equal(editor.message, undefined);
});

test("gd reports no definition, a failure, and a missing host", async () => {
	const none = lspEditor({"a.ts": "one\n"}, async () => []).editor;
	none.feedKeys("gd");
	await new Promise((done) => setImmediate(done));
	assert.equal(none.message?.text, "No definition found");
	const failed = lspEditor({"a.ts": "one\n"}, async () => {
		throw new Error("Language server not found");
	}).editor;
	failed.feedKeys("gd");
	await new Promise((done) => setImmediate(done));
	assert.equal(failed.message?.text, "Language server not found");
	assert.equal(edit("one", "gd").message?.error, true);
});

test("gd opens a closed fold it lands in", async () => {
	const {editor} = lspEditor({"a.ts": "a\n  b\n  c\n  e\nd\n"}, async () => [{path: "a.ts", line: 2, col: 2}]);
	editor.feedKeys("jzcgg");
	assert.equal(editor.folds.hasClosed, true);
	editor.feedKeys("gd");
	await new Promise((done) => setImmediate(done));
	assert.equal(editor.cursor.line, 2);
	assert.equal(editor.folds.hasClosed, false);
});

test("wrap keeps the view at the left edge and nowrap scrolls sideways", () => {
	const long = "x".repeat(200);
	const wrapped = edit(long, "$");
	assert.equal(wrapped.left, 0);
	const sideways = edit(long, ":set nowrap<CR>$");
	assert.ok(sideways.left > 0);
	sideways.feedKeys(":set wrap<CR>");
	assert.equal(sideways.left, 0);
});

test("gj and gk move by line when there is no screen to ask", () => {
	assert.equal(edit("a\nb\nc", "gjgj").cursor.line, 2);
	assert.equal(edit("a\nb\nc", "Ggk").cursor.line, 1);
});

test("K opens a popup with the docs and any key closes it", async () => {
	const {editor} = lspEditor({"a.ts": "one\ntwo\n"}, async () => []);
	editor.host.hover = async () => "docs";
	editor.feedKeys("K");
	await new Promise((done) => setImmediate(done));
	assert.equal(editor.popup, "docs");
	editor.feedKeys("<Esc>");
	assert.equal(editor.popup, undefined);
	assert.equal(editor.message, undefined);
});

test("K includes the errors on the line", async () => {
	const {editor} = lspEditor({"a.ts": "one\n"}, async () => []);
	editor.host.hover = async () => undefined;
	editor.setDiagnostics("a.ts", [{line: 0, col: 0, endLine: 0, endCol: 1, severity: "error", message: "bad"}]);
	editor.feedKeys("K");
	await new Promise((done) => setImmediate(done));
	assert.equal(editor.popup, "**error:** bad");
});

const shown = (dim: Editor): string[] => dim.tree!.rows.flatMap((row) => (row.kind === "node" ? [dim.tree!.rowText(row).text.trim()] : []));

test("gr lists references in the tree, under their file, and Enter goes there", async () => {
	const {editor} = lspEditor({"a.ts": "one\ntwo\nthree\n"}, async () => []);
	editor.host.references = async () => [{path: "a.ts", line: 2, col: 1}, {path: "a.ts", line: 1, col: 0}];
	editor.feedKeys("gr");
	await new Promise((done) => setImmediate(done));
	assert.deepEqual(shown(editor), ["▾ a.ts", "3  three", "2  two"]);
	editor.feedKeys("<CR>");
	assert.deepEqual(editor.cursor, {line: 2, col: 1});
	assert.equal(editor.focus, "editor");
	assert.equal(editor.tree?.field, ":refs one");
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
	assert.equal(editor.tree?.field, ":refs two");
	editor.feedKeys("<Esc><C-w>l:Refs<CR>");
	await new Promise((done) => setImmediate(done));
	assert.deepEqual(asked, [[1, 0], [0, 0]]);
	assert.equal(editor.tree?.field, ":refs one");
	editor.feedKeys("<Esc><C-w>l:Refs three<CR>");
	assert.equal(editor.message?.text, "three isn't in this file");
});

test("a list in the tree follows the root up and down", async () => {
	const {editor} = lspEditor({"src/a.ts": "one\ntwo\n", "b.ts": "one\n"}, async () => []);
	editor.host.references = async () => [{path: "src/a.ts", line: 1, col: 0}, {path: "b.ts", line: 0, col: 0}];
	editor.feedKeys("gr");
	await new Promise((done) => setImmediate(done));
	const before = shown(editor);
	assert.deepEqual(before, ["▾ src/", "▾ a.ts", "2  two", "▾ b.ts", "1  one"]);
	editor.tree!.setRoot("/src");
	assert.deepEqual(shown(editor), ["▾ a.ts", "2  two"]);
	editor.feedKeys("u");
	assert.equal(editor.tree!.root, "/");
	assert.deepEqual(shown(editor), before);
});

test("the tree's field holds the command, and editing it there runs another", async () => {
	const {editor} = lspEditor({"a.ts": "one\ntwo\n", "b.ts": "one\n"}, async () => []);
	editor.host.symbols = async () => [{name: "one", kind: "function", line: 0, col: 0}, {name: "two", kind: "function", line: 1, col: 0}];
	editor.feedKeys(":symbols tw<CR>");
	await new Promise((done) => setImmediate(done));
	assert.equal(editor.tree?.field, ":symbols tw");
	assert.equal(editor.tree?.typing, false);
	assert.deepEqual(shown(editor), ["▾ a.ts", "2  two  function"]);
	editor.feedKeys("/<BS><BS>");
	assert.equal(editor.tree?.field, ":symbols ");
	assert.equal(shown(editor).length, 3);
	editor.feedKeys(":e b.ts<CR>");
	editor.feedKeys("<C-w>h/<C-u>:buffers a<CR>");
	assert.equal(editor.tree?.field, ":buffers a");
	assert.equal(editor.tree?.typing, false);
	assert.deepEqual(shown(editor), ["a.ts"]);
	editor.feedKeys("<CR>");
	assert.equal(editor.filename, "a.ts");
});

test("gO lists symbols", async () => {
	const {editor} = lspEditor({"a.ts": "one\ntwo\n"}, async () => []);
	editor.host.symbols = async () => [{name: "two", kind: "function", line: 1, col: 0}];
	editor.feedKeys("gO");
	await new Promise((done) => setImmediate(done));
	editor.feedKeys("<CR>");
	assert.equal(editor.cursor.line, 1);
});

test("]d and [d go through errors and wrap", () => {
	const {editor} = lspEditor({"a.ts": "one\ntwo\nthree\n"}, async () => []);
	editor.setDiagnostics("a.ts", [
		{line: 2, col: 1, endLine: 2, endCol: 2, severity: "error", message: "x"},
		{line: 1, col: 0, endLine: 1, endCol: 1, severity: "warning", message: "y"},
	]);
	editor.feedKeys("]d");
	assert.equal(editor.cursor.line, 1);
	editor.feedKeys("]d");
	assert.equal(editor.cursor.line, 2);
	editor.feedKeys("]d");
	assert.equal(editor.cursor.line, 1);
	editor.feedKeys("[d");
	assert.equal(editor.cursor.line, 2);
	assert.equal(editor.lineDiagnostics(1).length, 1);
	editor.setDiagnostics("a.ts", []);
	assert.equal(editor.fileDiagnostics.length, 0);
});

test("g! lists errors from every file", () => {
	const {editor} = lspEditor({"a.ts": "one\n"}, async () => []);
	editor.setDiagnostics("a.ts", [{line: 0, col: 0, endLine: 0, endCol: 1, severity: "error", message: "first\nmore"}]);
	editor.setDiagnostics("b.ts", [{line: 4, col: 0, endLine: 4, endCol: 1, severity: "warning", message: "second"}]);
	editor.feedKeys("g!");
	assert.deepEqual(shown(editor), ["▾ a.ts", "1  error: first", "▾ b.ts", "5  warning: second"]);
});

test("<M-o> grows a selection by syntax and <M-i> steps back", () => {
	const dim = edit("const a = foo(1 + 2);", ":set ft=typescript<CR>");
	dim.feedKeys("fb".replace("b", "1"));
	dim.feedKeys("<M-o>");
	assert.equal(dim.mode, "visual");
	assert.deepEqual([dim.anchor.col, dim.cursor.col], [14, 14]);
	dim.feedKeys("<M-o>");
	assert.deepEqual([dim.anchor.col, dim.cursor.col], [14, 18]);
	dim.feedKeys("<M-o>");
	assert.deepEqual([dim.anchor.col, dim.cursor.col], [13, 19]);
	dim.feedKeys("<M-i>");
	assert.deepEqual([dim.anchor.col, dim.cursor.col], [14, 18]);
	dim.feedKeys("d");
	assert.equal(dim.lines[0], "const a = foo();");
});

test("<M-i> back past the first step returns to normal mode", () => {
	const dim = edit("foo(1);", ":set ft=typescript<CR>f1<M-o><M-i>");
	assert.equal(dim.mode, "normal");
	assert.equal(dim.cursor.col, 4);
});

test("<M-o> says when a file has no tree", () => {
	assert.equal(edit("a", "<M-o>").message?.error, true);
});
