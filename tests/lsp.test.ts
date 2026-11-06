import assert from "node:assert/strict";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {fileURLToPath} from "node:url";

import {Lsp} from "../src/lsp.ts";

const SERVER = fileURLToPath(new URL("fake-lsp.mjs", import.meta.url));

function start(t: {after(fn: () => void): void}): {lsp: Lsp; file: string} {
	const dir = mkdtempSync(join(tmpdir(), "dim-lsp-"));
	const lsp = new Lsp({
		".x": {commands: [[process.execPath, SERVER]], markers: [], languageId: () => "x"},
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
	assert.deepEqual(await lsp.definition(file, "link", 0, 0), [{path: file, line: 2, col: 3}]);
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

test("says when it has no server", async () => {
	await assert.rejects(new Lsp().definition("/tmp/a.unknown", "", 0, 0), /no language server/);
	const missing = new Lsp({".x": {commands: [["no-such-server-dim"]], markers: [], languageId: () => "x"}});
	await assert.rejects(missing.definition("/tmp/a.x", "", 0, 0), /install no-such-server-dim/);
});
