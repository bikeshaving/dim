import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {test} from "node:test";
import {fileURLToPath} from "node:url";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));

// Dim runs on Bun whichever runtime runs the tests.
function dim(...args: string[]): {
	status: number | null;
	out: string;
	err: string;
} {
	const {status, stdout, stderr} = spawnSync(
		"bun",
		[MAIN, ...args],
		{encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]},
	);
	return {status, out: stdout, err: stderr};
}

test("what isn't one of Dim's options is said, not opened as a file", () => {
	const missing = dim("-c");
	assert.equal(missing.status, 2);
	assert.match(missing.err, /^dim: -c needs a command\nusage: dim/);
	const unknown = dim("-x", "a.txt");
	assert.equal(unknown.status, 2);
	assert.match(unknown.err, /^dim: unknown option -x\n/);
	const help = dim("--help");
	assert.equal(help.status, 0);
	assert.match(help.out, /^usage: dim /);
});
