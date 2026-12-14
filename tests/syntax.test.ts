import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";

import {grammarModule, target} from "../scripts/grammars.ts";
import {detectFiletype, FILETYPES, Syntax} from "../src/syntax.ts";

function groups(filetype: string, lines: string[]): string[] {
	const syntax = new Syntax();
	syntax.setFiletype(filetype);
	syntax.update(lines, 1);
	return syntax
		.spans(0, lines.length - 1)
		.map((span) =>
			`${span.line}:${lines[span.line].slice(span.from, span.to)}=${span.group}`,
		);
}

test("the module naming each grammar's file is up to date with the grammars folder", async () => {
	assert.equal(
		readFileSync(target, "utf8"),
		await grammarModule(),
		"Run `bun scripts/grammars.ts`",
	);
});

test("detects file types", () => {
	assert.equal(detectFiletype("a.ts", ""), "typescript");
	assert.equal(detectFiletype("a.tsx", ""), "typescriptreact");
	assert.equal(detectFiletype("README.md", ""), "markdown");
	assert.equal(detectFiletype("bin/tool", "#!/usr/bin/env node"), "javascript");
	assert.equal(detectFiletype("notes.txt", ""), "");
});

test("highlights JavaScript", () => {
	const result = groups("javascript", [
		"const x = \"hi\"; // note",
		"function f() {}",
	]);
	assert.ok(result.includes("0:const=statement"));
	assert.ok(result.includes("0:\"hi\"=string"));
	assert.ok(result.includes("0:// note=comment"));
	assert.ok(result.includes("1:f=identifier"));
});

test("splits spans that cross lines", () => {
	const result = groups("javascript", ["/* one", "two */ x"]);
	assert.deepEqual(result.filter((r) => r.endsWith("comment")), [
		"0:/* one=comment",
		"1:two */=comment",
	]);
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
	const editor = new Editor({
		read: () => undefined,
		write() {},
		exists: () => false,
		quit() {},
	});
	editor.load("let a = 1;");
	const seen = new Set([editor.buffer.revisionCounter]);
	for (const key of ["O", "c", "o", "n", "s", "t", "<Esc>", "u", "<C-r>"]) {
		const before = editor.buffer.revisionCounter;
		editor.feed(key);
		if (key !== "O" && key !== "<Esc>") {
			assert.notEqual(
				editor.buffer.revisionCounter,
				before,
				`revision after ${key}`,
			);
		}
		seen.add(editor.buffer.revisionCounter);
	}
	const syntax = new Syntax();
	syntax.setFiletype("javascript");
	syntax.update(editor.buffer.lines, editor.buffer.revisionCounter);
	const spans = syntax.spans(0, 1).map((s) =>
		`${s.line}:${editor.buffer.lines[s.line].slice(s.from, s.to)}=${s.group}`);
	assert.ok(spans.includes("0:const=statement"), JSON.stringify(spans));
	assert.ok(spans.includes("1:1=constant"), JSON.stringify(spans));
});

test("editing highlights the same as a fresh parse", () => {
	const samples: Record<string, string[]> = {
		typescript: [
			"const a: number = 1; // note",
			"function f(x: string) {",
			"\treturn `${x}`;",
			"}",
			"/* block",
			"more */",
			"class C {}",
		],
		python: [
			"def f(x):",
			"    return \"hi\"",
			"",
			"# note",
			"class C:",
			"    pass",
		],
		markdown: ["# Title", "", "some *text*", "- item", "```", "code", "```"],
		css: [".a { color: red; }", "/* note */", "b { margin: 0 }"],
		html: [
			"<div class=\"a\">",
			"<script>let x = 1;</script>",
			"<!-- note -->",
			"</div>",
		],
		json: ["{", "  \"a\": 1,", "  \"b\": [true, null]", "}"],
	};
	const inserts = [
		"",
		"x",
		"\"",
		"`",
		"/*",
		"*/",
		"{",
		"}",
		"# ",
		"😀",
		"<",
		">",
		" ",
	];
	let seed = 7;
	const random = (n: number): number => {
		seed = (seed * 1103515245 + 12345) % 2147483648;
		return Math.floor((seed / 2147483648) * n);
	};
	const read = (syntax: Syntax, lines: string[]): string[] =>
		syntax
			.spans(0, lines.length - 1)
			.map((span) => `${span.line}:${span.from}-${span.to}=${span.group}`);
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
			assert.deepEqual(
				read(syntax, lines),
				read(fresh, lines),
				`${filetype} version ${version}: ${JSON.stringify(lines)}`,
			);
		}
	}
});

test("contextRanges lists the blocks a line is inside, counting a block's closing line", () => {
	const syntax = new Syntax();
	const inside = (line: number): number[] =>
		syntax.contextRanges(line).map((range) => range.from);
	syntax.setFiletype("typescript");
	const lines = ["class A {", "  m() {", "    x();", "  }", "}", "y();"];
	syntax.update(lines, 1);
	assert.deepEqual(inside(2), [0, 1]);
	assert.deepEqual(inside(1), [0]);
	assert.deepEqual(inside(3), [0, 1]);
	assert.deepEqual(inside(4), [0]);
	assert.deepEqual(inside(5), []);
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
	assert.ok(
		groups("rust", ["fn main() { let x = 1; } // hi"]).includes(
			"0:fn=statement",
		),
	);
	assert.ok(groups("go", ["package main // hi"]).includes("0:// hi=comment"));
	assert.ok(
		groups("c", ["int main() { return 0; } // hi"]).includes(
			"0:return=statement",
		),
	);
	assert.ok(
		groups("java", ["class A { } // hi"]).includes("0:class=statement"),
	);
	assert.ok(groups("yaml", ["a: 1 # hi"]).includes("0:# hi=comment"));
	assert.ok(
		groups("xml", ["<a b=\"c\"><!-- hi --></a>"]).includes(
			"0:<!-- hi -->=comment",
		),
	);
	assert.equal(detectFiletype("a.rs", ""), "rust");
	assert.equal(detectFiletype("a.yml", ""), "yaml");
	const page = groups("html", [
		"<script>",
		"const x = 1; // js",
		"</script>",
		"<style>",
		"a { color: red; } /* css */",
		"</style>",
	]);
	assert.ok(page.includes("1:const=statement"));
	assert.ok(page.includes("1:// js=comment"));
	assert.ok(page.includes("4:/* css */=comment"));
	const doc = groups("markdown", [
		"# Title",
		"",
		"```ts",
		"const x = 1;",
		"```",
	]);
	assert.ok(doc.includes("3:const=statement"));
});

test("a Python template string doesn't throw off what follows it", () => {
	const syntax = new Syntax();
	syntax.setFiletype("python");
	const lines = ['x = jsx(t"""', "<a>{b}</a>", '""")', "def f():", "    pass"];
	syntax.update(lines, 1);
	assert.deepEqual(
		syntax.spans(3, 3).map((span) => [span.group, span.from, span.to]),
		[["statement", 0, 3], ["identifier", 4, 5]],
	);
});

test("every filetype has a grammar that loads and reads text", () => {
	assert.ok(FILETYPES.length >= 165, String(FILETYPES.length));
	for (const filetype of FILETYPES) {
		const syntax = new Syntax();
		syntax.setFiletype(filetype);
		assert.ok(syntax.parses, filetype);
		syntax.update(["x = 1 # a", "// b {", "\"s\"", "}"], 1);
		syntax.spans(0, 3);
		syntax.foldRanges();
		syntax.contextRanges(2);
	}
});

test("files are known by name and by the program that runs them", () => {
	assert.equal(detectFiletype("Dockerfile", ""), "dockerfile");
	assert.equal(detectFiletype("src/Makefile", ""), "make");
	assert.equal(detectFiletype("a.sh", ""), "sh");
	assert.equal(detectFiletype("Cargo.toml", ""), "toml");
	assert.equal(detectFiletype("run", "#!/bin/bash"), "sh");
	assert.equal(
		detectFiletype("run", "#!/usr/bin/env -S bun --hot"),
		"javascript",
	);
	assert.equal(detectFiletype("run", "#!/usr/bin/env python3"), "python");
	assert.equal(detectFiletype("run", "#!/usr/bin/awk -f"), "");
});

test("highlights by what a node is, whatever the language", () => {
	assert.deepEqual(groups("sh", ["for f in \"$@\"; do echo hi; done # c"]), [
		"0:for=statement",
		"0:in=statement",
		"0:\"$@\"=string",
		"0:do=statement",
		"0:done=statement",
		"0:# c=comment",
	]);
	assert.deepEqual(
		groups("toml", ["[package]", "name = \"dim\" # c", "ok = true"]),
		["0:package=type", "1:\"dim\"=string", "1:# c=comment", "2:true=constant"],
	);
	assert.deepEqual(groups("json", ["{\"a\": [1, \"s\", null]}"]), [
		"0:1=constant",
		"0:\"s\"=string",
		"0:null=constant",
	]);
	assert.deepEqual(
		groups("python", [
			"@dec",
			"def f(a):",
			"    return f\"x{a}\" if a in b else None",
		]),
		[
			"0:@dec=preproc",
			"1:def=statement",
			"1:f=identifier",
			"2:return=statement",
			"2:f\"x=string",
			"2:\"=string",
			"2:if=statement",
			"2:in=statement",
			"2:else=statement",
			"2:None=constant",
		],
	);
	assert.deepEqual(
		groups("c", ["#include <a.h>", "unsigned long f(void) { return NULL; }"]),
		[
			"0:#include=preproc",
			"0:<a.h>=string",
			"1:unsigned long=type",
			"1:f=identifier",
			"1:void=type",
			"1:return=statement",
			"1:NULL=constant",
		],
	);
	assert.deepEqual(groups("diff", ["@@ -1 +1 @@", "-old", "+new"]), [
		"0:@@ -1 +1 @@=statement",
		"1:-old=diff-delete",
		"2:+new=diff-add",
	]);
	const doc = groups("markdown", [
		"some *soft* and **loud** `code`",
		"```sh",
		"echo \"hi\" # c",
		"```",
	]);
	assert.ok(
		doc.includes("0:soft=emphasis") &&
		doc.includes("0:loud=strong") &&
		doc.includes("0:code=string"),
		JSON.stringify(doc),
	);
	assert.ok(
		doc.includes("2:\"hi\"=string") && doc.includes("2:# c=comment"),
		JSON.stringify(doc),
	);
});

test("languages with keywords as nodes of their own are highlighted", () => {
	const pascal = groups("pascal", ["begin", "  x := 'hi';", "end."]);
	assert.ok(pascal.includes("0:begin=statement"));
	assert.ok(pascal.includes("1:'hi'=string"));
	assert.ok(!pascal.includes("1::==statement"));
	const d = groups("d", ["import std.stdio;", "void main() {}"]);
	assert.ok(d.includes("0:import=statement"));
	const tex = groups("tex", ["\\section{Hi} % note"]);
	assert.ok(tex.includes("0:\\section=statement"));
	assert.ok(tex.includes("0:% note=comment"));
	// A name in a Lisp isn't a constant.
	const scheme = groups("scheme", ["(define x 12)"]);
	assert.deepEqual(scheme, ["0:12=constant"]);
	// A node called constructor has no group of Object's.
	assert.ok(
		groups("haskell", ["data T = A | B"]).every((each) =>
			!each.includes("native code")),
	);
});

test("new kinds of file are known", () => {
	assert.equal(detectFiletype("a.gleam", ""), "gleam");
	assert.equal(detectFiletype("paper.tex", ""), "tex");
	assert.equal(detectFiletype("BUILD.bazel", ""), "bzl");
	assert.equal(detectFiletype("justfile", ""), "just");
	assert.equal(detectFiletype("view.blade.php", ""), "blade");
	assert.equal(detectFiletype("sketch.ino", ""), "cpp");
});

test("lines are coloured the same whichever line the view begins at", () => {
	const lines = [
		"# Title",
		"",
		"Some words and `code` here.",
		"",
		"More words, with nothing to colour before the next line.",
		"",
		"And `more` code.",
	];
	const syntax = new Syntax();
	syntax.setFiletype("markdown");
	syntax.update(lines, 1);
	const whole = syntax.spans(0, lines.length - 1);
	assert.ok(whole.some((span) => span.line === 6));
	for (let from = 0; from < lines.length; from++) {
		assert.deepEqual(
			syntax.spans(from, lines.length - 1),
			whole.filter((span) => span.line >= from),
			`from line ${from}`,
		);
	}
});
