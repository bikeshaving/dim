import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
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

test("an error Dim lets escape is said and kept in :messages, and Dim goes on", () => {
	const dir = mkdtempSync(join(tmpdir(), "dim-main-"));
	try {
		mkdirSync(join(dir, "config/dim/plugins"), {recursive: true});
		writeFileSync(join(dir, "a.txt"), "hi\n");
		writeFileSync(
			join(dir, "config/dim/plugins/loose.ts"),
			`import {writeFileSync} from "node:fs";
export default (dim) => {
	// Before the screen is up, and after.
	queueMicrotask(() => {
		throw new Error("thrown as it starts");
	});
	setTimeout(() => {
		throw new Error("thrown from a timer");
	}, 100);
	setTimeout(() => {
		void Promise.reject(new Error("rejected"));
	}, 200);
	setTimeout(() => {
		writeFileSync("said.txt", dim.run("messages")?.text ?? "");
		dim.run("qa!");
	}, 800);
	return {};
};
`,
		);
		const {status, stderr} = spawnSync(
			"bun",
			[MAIN, "a.txt"],
			{
				cwd: dir,
				encoding: "utf8",
				env: {
					...process.env,
					XDG_CONFIG_HOME: join(dir, "config"),
					XDG_STATE_HOME: join(dir, "state"),
				},
				stdio: ["ignore", "pipe", "pipe"],
				timeout: 20000,
			},
		);
		assert.equal(status, 0, stderr);
		const said = readFileSync(join(dir, "said.txt"), "utf8");
		assert.match(said, /thrown as it starts/);
		assert.match(said, /thrown from a timer/);
		assert.match(said, /rejected/);
	} finally {
		rmSync(dir, {recursive: true, force: true});
	}
});
