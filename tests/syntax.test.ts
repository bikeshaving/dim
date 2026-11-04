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
