import assert from "node:assert/strict";
import {test} from "node:test";

import {detectFiletype, Syntax} from "../src/syntax.ts";

function groups(filetype: string, lines: string[]): string[] {
	const syntax = new Syntax();
	syntax.setFiletype(filetype);
	syntax.update(lines, 1);
	return syntax.spans(0, lines.length - 1).map(
		(span) => `${span.line}:${lines[span.line].slice(span.from, span.to)}=${span.group}`,
	);
}

test("detects file types", () => {
	assert.equal(detectFiletype("a.ts", ""), "typescript");
	assert.equal(detectFiletype("a.tsx", ""), "typescriptreact");
	assert.equal(detectFiletype("README.md", ""), "markdown");
	assert.equal(detectFiletype("bin/tool", "#!/usr/bin/env node"), "javascript");
	assert.equal(detectFiletype("notes.txt", ""), "");
});

test("highlights JavaScript", () => {
	const result = groups("javascript", ["const x = \"hi\"; // note", "function f() {}"]);
	assert.ok(result.includes("0:const=statement"));
	assert.ok(result.includes("0:\"hi\"=constant"));
	assert.ok(result.includes("0:// note=comment"));
	assert.ok(result.includes("1:f=identifier"));
});

test("splits spans that cross lines", () => {
	const result = groups("javascript", ["/* one", "two */ x"]);
	assert.deepEqual(result.filter((r) => r.endsWith("comment")), ["0:/* one=comment", "1:two */=comment"]);
});

test("reparses after edits", () => {
	const syntax = new Syntax();
	syntax.setFiletype("typescript");
	syntax.update(["let a: number = 1;"], 1);
	syntax.update(["let a: string = 1;"], 2);
	const spans = syntax.spans(0, 0).map((s) => `${s.from}-${s.to}=${s.group}`);
	assert.ok(spans.includes("7-13=type"));
});

test("the editor's revision changes with every edit inside one insert", async () => {
	const {Editor} = await import("../src/editor.ts");
	const editor = new Editor({read: () => undefined, write() {}, exists: () => false, quit() {}});
	editor.setText("let a = 1;");
	const seen = new Set([editor.revision]);
	for (const key of ["O", "c", "o", "n", "s", "t", "<Esc>", "u", "<C-r>"]) {
		const before = editor.revision;
		editor.feed(key);
		if (key !== "O" && key !== "<Esc>") {
			assert.notEqual(editor.revision, before, `revision after ${key}`);
		}
		seen.add(editor.revision);
	}
	const syntax = new Syntax();
	syntax.setFiletype("javascript");
	syntax.update(editor.lines, editor.revision);
	const spans = syntax.spans(0, 1).map((s) => `${s.line}:${editor.lines[s.line].slice(s.from, s.to)}=${s.group}`);
	assert.ok(spans.includes("0:const=statement"), JSON.stringify(spans));
	assert.ok(spans.includes("1:let=statement"), JSON.stringify(spans));
});

test("editing highlights the same as a fresh parse", () => {
	const samples: Record<string, string[]> = {
		typescript: ["const a: number = 1; // note", "function f(x: string) {", "\treturn `${x}`;", "}", "/* block", "more */", "class C {}"],
		python: ["def f(x):", "    return \"hi\"", "", "# note", "class C:", "    pass"],
		markdown: ["# Title", "", "some *text*", "- item", "```", "code", "```"],
		css: [".a { color: red; }", "/* note */", "b { margin: 0 }"],
		html: ["<div class=\"a\">", "<script>let x = 1;</script>", "<!-- note -->", "</div>"],
		json: ["{", "  \"a\": 1,", "  \"b\": [true, null]", "}"],
	};
	const inserts = ["", "x", "\"", "`", "/*", "*/", "{", "}", "# ", "😀", "<", ">", " "];
	let seed = 7;
	const random = (n: number): number => {
		seed = (seed * 1103515245 + 12345) % 2147483648;
		return Math.floor((seed / 2147483648) * n);
	};
	const read = (syntax: Syntax, lines: string[]): string[] =>
		syntax.spans(0, lines.length - 1).map((span) => `${span.line}:${span.from}-${span.to}=${span.group}`);
	for (const [filetype, sample] of Object.entries(samples)) {
		const lines = [...sample];
		const syntax = new Syntax();
		syntax.setFiletype(filetype);
		for (let version = 1; version <= 400; version++) {
			const line = random(lines.length);
			const text = lines[line];
			const col = random(text.length + 1);
			const insert = inserts[random(inserts.length)];
			switch (random(6)) {
				case 0:
					lines[line] = text.slice(0, col) + insert + text.slice(col);
					break;
				case 1:
					lines[line] = text.slice(0, col) + text.slice(col + 1 + random(4));
					break;
				case 2:
					lines.splice(line, 1, text.slice(0, col), text.slice(col));
					break;
				case 3:
					if (lines.length > 1) {
						lines.splice(line, 1 + random(Math.min(3, lines.length - line)));
						if (!lines.length) {
							lines.push("");
						}
					}
					break;
				case 4:
					lines.splice(line, 0, ...sample.slice(0, 1 + random(sample.length)));
					break;
				default:
					if (line + 1 < lines.length) {
						lines.splice(line, 2, text + lines[line + 1]);
					}
			}
			if (lines.length > 200) {
				lines.length = 50;
			}
			syntax.update(lines, version);
			const fresh = new Syntax();
			fresh.setFiletype(filetype);
			fresh.update(lines, 1);
			assert.deepEqual(read(syntax, lines), read(fresh, lines), `${filetype} version ${version}: ${JSON.stringify(lines)}`);
		}
	}
});

test("contextLines lists the blocks a line is inside, counting a block's closing line", () => {
	const syntax = new Syntax();
	syntax.setFiletype("typescript");
	const lines = ["class A {", "  m() {", "    x();", "  }", "}", "y();"];
	syntax.update(lines, 1);
	assert.deepEqual(syntax.contextLines(2), [0, 1]);
	assert.deepEqual(syntax.contextLines(1), [0]);
	assert.deepEqual(syntax.contextLines(3), [0, 1]);
	assert.deepEqual(syntax.contextLines(4), [0]);
	assert.deepEqual(syntax.contextLines(5), []);
});

test("an empty list of lines, like a binary file's preview, parses as one empty line", () => {
	const syntax = new Syntax();
	syntax.setFiletype("typescript");
	syntax.update(["const a = 1;"], 1);
	syntax.update([], 2);
	assert.deepEqual(syntax.spans(0, 0), []);
	syntax.update(["let b;"], 3);
	assert.ok(syntax.spans(0, 0).length > 0);
});

test("highlights more languages, and the languages inside HTML and Markdown", () => {
	assert.ok(groups("rust", ["fn main() { let x = 1; } // hi"]).includes("0:fn=statement"));
	assert.ok(groups("go", ["package main // hi"]).includes("0:// hi=comment"));
	assert.ok(groups("c", ["int main() { return 0; } // hi"]).includes("0:return=statement"));
	assert.ok(groups("java", ["class A { } // hi"]).includes("0:class=statement"));
	assert.ok(groups("yaml", ["a: 1 # hi"]).includes("0:# hi=comment"));
	assert.ok(groups("xml", ["<a b=\"c\"><!-- hi --></a>"]).includes("0:<!-- hi -->=comment"));
	assert.equal(detectFiletype("a.rs", ""), "rust");
	assert.equal(detectFiletype("a.yml", ""), "yaml");
	const page = groups("html", ["<script>", "const x = 1; // js", "</script>", "<style>", "a { color: red; } /* css */", "</style>"]);
	assert.ok(page.includes("1:const=statement"));
	assert.ok(page.includes("1:// js=comment"));
	assert.ok(page.includes("4:/* css */=comment"));
	const doc = groups("markdown", ["# Title", "", "```ts", "const x = 1;", "```"]);
	assert.ok(doc.includes("3:const=statement"));
});
