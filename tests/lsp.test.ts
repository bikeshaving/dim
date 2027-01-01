import assert from "node:assert/strict";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";
import {test} from "node:test";
import {fileURLToPath} from "node:url";

import {Lsp} from "../src/lsp.ts";

const SERVER = fileURLToPath(new URL("fake-lsp.mjs", import.meta.url));

function start(t: {after(fn: () => void): void}): {lsp: Lsp; file: string} {
	const dir = mkdtempSync(join(tmpdir(), "dim-lsp-"));
	const lsp = new Lsp({
		".x": {
			commands: [[process.execPath, SERVER]],
			markers: [],
			languageId: () => "x",
		},
	});
	t.after(() => {
		lsp.stop();
		rmSync(dir, {recursive: true, force: true});
	});
	return {lsp, file: join(dir, "a.x")};
}

test("asks a server and reads a Location", async (t) => {
	const {lsp, file} = start(t);
	const [location] = await lsp.definition(file, "one\ntwo", 1, 2);
	assert.deepEqual(location, {path: file, line: 2, col: 2});
});

test("sends the new text when the buffer changes", async (t) => {
	const {lsp, file} = start(t);
	await lsp.definition(file, "one", 0, 0);
	const [location] = await lsp.definition(file, "one\ntwo\nthree\nfour", 0, 0);
	assert.equal(location.line, 4);
});

test("reads a LocationLink, an empty answer, and an error", async (t) => {
	const {lsp, file} = start(t);
	assert.deepEqual(await lsp.definition(file, "link", 0, 0), [
		{path: file, line: 2, col: 3},
	]);
	assert.deepEqual(await lsp.definition(file, "none", 0, 0), []);
	await assert.rejects(lsp.definition(file, "error", 0, 0), /it broke/);
});

test("keeps UTF-8 message lengths right", async (t) => {
	const {lsp, file} = start(t);
	const [location] = await lsp.definition(file, "漢😀\nb", 1, 0);
	assert.equal(location.line, 2);
});

test("a server that dies fails the request and restarts next time", async (t) => {
	const {lsp, file} = start(t);
	await assert.rejects(lsp.definition(file, "die", 0, 0), /stopped/);
	await new Promise((done) => setImmediate(done));
	const [location] = await lsp.definition(file, "fine", 0, 0);
	assert.equal(location.line, 1);
});

test("waits for a server that is still loading", async (t) => {
	const {lsp, file} = start(t);
	const [location] = await lsp.definition(file, "slow", 0, 0);
	assert.equal(location.line, 7);
});

test("reads hover, references and nested symbols", async (t) => {
	const {lsp, file} = start(t);
	assert.equal(await lsp.hover(file, "a", 0, 0), "**bold** docs");
	assert.deepEqual(await lsp.references(file, "a", 0, 0), [
		{path: file, line: 3, col: 1},
	]);
	assert.deepEqual(await lsp.symbols(file, "a"), [
		{name: "outer", kind: "class", detail: undefined, line: 1, col: 2},
		{name: "outer.inner", kind: "method", detail: undefined, line: 2, col: 4},
	]);
});

test("sends edits while running and passes on diagnostics", async (t) => {
	const {lsp, file} = start(t);
	lsp.update(file, () => "ignored");
	await lsp.hover(file, "a", 0, 0);
	const notes = new Promise<unknown[]>((done) => {
		lsp.onDiagnostics = (_path, items) => done(items);
	});
	lsp.update(file, () => "broken");
	assert.deepEqual(await notes, [
		{
			line: 0,
			col: 1,
			endLine: 0,
			endCol: 2,
			severity: "error",
			message: "broken",
		},
	]);
});

test("a change to a file with no server to hear it is let go", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "dim-lsp-"));
	const lsp = new Lsp({
		".x": {
			commands: [[process.execPath, SERVER]],
			markers: [],
			languageId: () => "x",
		},
		".y": {
			commands: [[join(dir, "not-installed")]],
			markers: [],
			languageId: () => "y",
		},
	});
	t.after(() => {
		lsp.stop();
		rmSync(dir, {recursive: true, force: true});
	});
	const failed: unknown[] = [];
	const caught = (error: unknown): void => {
		failed.push(error);
	};
	process.on("uncaughtException", caught);
	t.after(() => process.off("uncaughtException", caught));
	await lsp.hover(join(dir, "a.x"), "a", 0, 0);
	lsp.update(join(dir, "b.y"), () => "b");
	await new Promise((done) => setTimeout(done, 500));
	assert.deepEqual(failed, []);
	assert.equal(await lsp.hover(join(dir, "a.x"), "a", 0, 0), "**bold** docs");
});

test("asks for declarations, type definitions, and implementations", async (t) => {
	const {lsp, file} = start(t);
	assert.equal(
		(await lsp.definition(file, "a", 0, 0, "declaration"))[0].line,
		11,
	);
	assert.equal(
		(await lsp.definition(file, "a", 0, 0, "typeDefinition"))[0].line,
		12,
	);
	assert.equal(
		(await lsp.definition(file, "a", 0, 0, "implementation"))[0].line,
		13,
	);
});

test("reads renames across files, and formatting for the file or some lines", async (t) => {
	const {lsp, file} = start(t);
	const edit = {line: 0, col: 0, endLine: 0, endCol: 3, text: "new"};
	assert.deepEqual(await lsp.rename(file, "old", 0, 0, "new"), [
		{path: file, edits: [edit]},
		{path: join(dirname(file), "other.x"), edits: [edit]},
	]);
	assert.deepEqual(
		await lsp.format(file, "a", undefined, {tabSize: 2, insertSpaces: false}),
		[{line: 0, col: 0, endLine: 0, endCol: 0, text: "// formatted\n"}],
	);
	assert.equal(
		(await lsp.format(
			file,
			"a\nb\nc",
			[1, 2],
			{tabSize: 2, insertSpaces: false},
		))[0].text,
		"// lines 1-3\n",
	);
});

test("code actions bring edits directly, by command, or once resolved, with the line's errors", async (t) => {
	const {lsp, file} = start(t);
	const notes = new Promise((done) => {
		lsp.onDiagnostics = done;
	});
	await lsp.hover(file, "a", 0, 0);
	lsp.update(file, () => "broken");
	await notes;
	const actions = await lsp.codeActions(file, "broken", 0, 0);
	assert.deepEqual(actions.map((action) => [action.title, action.preferred]), [
		["Fix 1", true],
		["Command", false],
		["Bare", false],
		["Resolve", false],
	]);
	const texts = [];
	for (const action of actions) {
		const [change] = await action.run();
		assert.equal(change.path, file);
		texts.push(change.edits[0].text);
	}
	assert.deepEqual(texts, ["fixed ", "go ", "bare ", "resolved "]);
});

test("uses the project's TypeScript 7 server when it has one", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "dim-ts7-"));
	mkdirSync(join(dir, "node_modules", "typescript"), {recursive: true});
	mkdirSync(join(dir, "node_modules", ".bin"), {recursive: true});
	writeFileSync(join(dir, "package.json"), "{}");
	writeFileSync(
		join(dir, "node_modules", "typescript", "package.json"),
		JSON.stringify({version: "7.0.1"}),
	);
	const tsc = join(dir, "node_modules", ".bin", "tsc");
	writeFileSync(tsc, `#!/bin/sh\nexec "${process.execPath}" "${SERVER}"\n`);
	chmodSync(tsc, 0o755);
	const lsp = new Lsp();
	t.after(() => {
		lsp.stop();
		rmSync(dir, {recursive: true, force: true});
	});
	const file = join(dir, "a.ts");
	assert.equal((await lsp.definition(file, "one\ntwo", 0, 0))[0].line, 2);
});

test("says when it has no server", async () => {
	await assert.rejects(
		new Lsp().definition("/tmp/a.unknown", "", 0, 0),
		/No language server/,
	);
	const missing = new Lsp({
		".x": {
			commands: [["no-such-server-dim"]],
			markers: [],
			languageId: () => "x",
		},
	});
	await assert.rejects(
		missing.definition("/tmp/a.x", "", 0, 0),
		/install no-such-server-dim/,
	);
});
