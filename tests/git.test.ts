import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync, realpathSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";

import {diffLines, hunkPatch, signs} from "../src/diff.ts";
import {Editor, type GitHost, type Host} from "../src/editor.ts";
import {Git, searchPattern} from "../src/git.ts";

test("diffLines finds added, changed and deleted lines", () => {
	const hunks = diffLines(["a", "b", "c", "d"], ["a", "B", "c", "new", "d"]);
	assert.deepEqual(hunks, [
		{oldStart: 1, oldCount: 1, newStart: 1, newCount: 1},
		{oldStart: 3, oldCount: 0, newStart: 3, newCount: 1},
	]);
	assert.deepEqual([...signs(hunks)], [[1, "change"], [3, "add"]]);
	assert.deepEqual([...signs(diffLines(["a", "b", "c"], ["a", "c"]))], [[0, "delete"]]);
	assert.deepEqual([...signs(diffLines(["a", "b"], ["b"]))], [[0, "delete-above"]]);
});

test("search patterns are fuzzy, and a quote makes a word exact", () => {
	assert.deepEqual(searchPattern("fld"), {source: "f.*l.*d", ignoreCase: true});
	assert.deepEqual(searchPattern("'a.b Cd"), {source: "a\\.b.*C.*d", ignoreCase: false});
	assert.equal(searchPattern("  "), undefined);
});

function repo(): {dir: string; git: Git; run: (...args: string[]) => string} {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "dim-git-")));
	const run = (...args: string[]): string => execFileSync("git", args, {cwd: dir, encoding: "utf8"});
	run("init", "-q", "-b", "main");
	run("config", "user.email", "dim@example.com");
	run("config", "user.name", "Dim");
	writeFileSync(join(dir, "a.txt"), "one\ntwo\nthree\n");
	run("add", "a.txt");
	run("commit", "-q", "-m", "first");
	return {dir, git: new Git(() => dir), run};
}

test("Git reads the staged text, the branch and the status", () => {
	const {dir, git} = repo();
	try {
		assert.equal(git.base("a.txt"), "one\ntwo\nthree\n");
		assert.equal(git.branch(), "main");
		writeFileSync(join(dir, "a.txt"), "one\n2\nthree\n");
		writeFileSync(join(dir, "b.txt"), "new\n");
		assert.deepEqual([...git.status()], [[join(dir, "a.txt"), " M"], [join(dir, "b.txt"), "??"]]);
		assert.match(git.blame("a.txt", 0), /^[0-9a-f]{8} Dim, \d{4}-\d\d-\d\d: first$/);
		assert.equal(git.blame("a.txt", 1), "Not committed yet");
	} finally {
		rmSync(dir, {recursive: true, force: true});
	}
});

test("reviewing compares with where the branch left another, not with the index", () => {
	const {dir, git, run} = repo();
	try {
		run("checkout", "-q", "-b", "feature");
		writeFileSync(join(dir, "a.txt"), "one\n2\nthree\n");
		writeFileSync(join(dir, "b.txt"), "new\n");
		run("add", ".");
		run("commit", "-q", "-m", "second");
		run("checkout", "-q", "main");
		writeFileSync(join(dir, "c.txt"), "elsewhere\n");
		run("add", ".");
		run("commit", "-q", "-m", "on main");
		run("checkout", "-q", "feature");
		writeFileSync(join(dir, "d.txt"), "untracked\n");
		assert.deepEqual([...git.status()], [[join(dir, "d.txt"), "??"]]);
		assert.equal(git.base("a.txt"), "one\n2\nthree\n");

		assert.equal(git.review(), "main");
		assert.equal(git.reviewing(), "main");
		assert.equal(git.base("a.txt"), "one\ntwo\nthree\n");
		assert.equal(git.base("b.txt"), undefined);
		assert.deepEqual([...git.status()].sort(), [[join(dir, "a.txt"), " M"], [join(dir, "b.txt"), "??"], [join(dir, "d.txt"), "??"]]);
		assert.match(git.stage("a.txt", () => "") ?? "", /review off/);
		assert.throws(() => git.review("nowhere"), /Can't compare with nowhere/);

		const later = new Git(() => dir);
		assert.equal(later.base("a.txt"), "one\ntwo\nthree\n");
		assert.equal(later.reviewing(), "main");

		git.stopReview();
		assert.equal(new Git(() => dir).reviewing(), undefined);
		assert.equal(git.base("a.txt"), "one\n2\nthree\n");
		assert.deepEqual([...git.status()], [[join(dir, "d.txt"), "??"]]);
	} finally {
		rmSync(dir, {recursive: true, force: true});
	}
});

test("staging one change leaves the others unstaged", () => {
	const {dir, git, run} = repo();
	try {
		const base = ["one", "two", "three"];
		const lines = ["zero", "one", "2", "three"];
		writeFileSync(join(dir, "a.txt"), `${lines.join("\n")}\n`);
		const [first, second] = diffLines(base, lines);
		assert.equal(git.stage("a.txt", (name) => hunkPatch(name, base, lines, second)), undefined);
		assert.equal(git.base("a.txt"), "one\n2\nthree\n");
		assert.equal(git.stage("a.txt", (name) => hunkPatch(name, ["one", "2", "three"], lines, first)), undefined);
		assert.equal(run("diff"), "");
	} finally {
		rmSync(dir, {recursive: true, force: true});
	}
});

test("git grep search finds lines in tracked and new files", async () => {
	const {dir, git} = repo();
	try {
		writeFileSync(join(dir, "b.txt"), "a throw here\n");
		const hits = await new Promise<unknown>((done) => git.grep("thr", () => [], done));
		assert.deepEqual(hits, [
			{path: "a.txt", line: 2, col: 0, text: "three"},
			{path: "b.txt", line: 0, col: 2, text: "a throw here"},
		]);
	} finally {
		rmSync(dir, {recursive: true, force: true});
	}
});

function gitEditor(base: string, text: string): {editor: Editor; staged: string[]} {
	const staged: string[] = [];
	const git: GitHost = {
		base: () => base,
		branch: () => "main",
		status: () => new Map([["/p/a.ts", " M"]]),
		stage(_path, patch) {
			staged.push(patch("a.ts"));
			return undefined;
		},
		blame: () => "abc Dim: first",
		run: () => ({output: "", ok: true}),
	};
	const host: Host = {
		read: () => text,
		write: () => {},
		exists: () => true,
		quit: () => {},
		cwd: () => "/p",
		git,
	};
	const editor = new Editor(host);
	editor.setSize(80, 23);
	editor.open("a.ts");
	return {editor, staged};
}

test("the gutter marks changed lines and ]c [c move between them", () => {
	const {editor} = gitEditor("a\nb\nc\nd\ne\n", "a\nB\nc\nd\nnew\ne\n");
	assert.equal(editor.gitBranch, "main");
	assert.equal(editor.gitSign(1), "change");
	assert.equal(editor.gitSign(4), "add");
	assert.equal(editor.gitSign(0), undefined);
	editor.feedKeys("]c");
	assert.equal(editor.cursor.line, 1);
	editor.feedKeys("]c");
	assert.equal(editor.cursor.line, 4);
	editor.feedKeys("[c");
	assert.equal(editor.cursor.line, 1);
	editor.feedKeys("ggOtop<Esc>");
	assert.equal(editor.gitSign(0), "add");
	assert.equal(editor.gitSign(2), "change");
});

test("<C-g> shows, undoes and stages one change", () => {
	const {editor, staged} = gitEditor("a\nb\nc\n", "a\nB\nc\n");
	editor.feedKeys("j<C-g>p");
	assert.equal(editor.popup, "```diff\n-b\n+B\n```");
	editor.feedKeys("<Esc><C-g>a");
	assert.deepEqual(staged, ["diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -2,1 +2,1 @@\n-b\n+B\n"]);
	editor.feedKeys("<C-g>r");
	assert.deepEqual(editor.lines, ["a", "b", "c"]);
	assert.equal(editor.gitSign(1), undefined);
	editor.feedKeys("u");
	assert.deepEqual(editor.lines, ["a", "B", "c"]);
	editor.feedKeys("<C-g>b");
	assert.equal(editor.message?.text, "abc Dim: first");
});

test("<C-s> searches as you type, shows lines under their files, and picks one", async () => {
	const queries: string[] = [];
	const host: Host = {
		read: (path) => (path === "b.ts" ? "x\nconst thing = 1\n" : "a\n"),
		write: () => {},
		exists: () => true,
		quit: () => {},
		search(query, done) {
			queries.push(query);
			setImmediate(() => done([{path: "b.ts", line: 1, col: 6, text: "  const thing = 1"}]));
			return () => {};
		},
	};
	const editor = new Editor(host);
	editor.setSize(80, 23);
	editor.feedKeys("<C-s>thi");
	assert.equal(editor.tree?.field, ":grep thi");
	await new Promise((done) => setTimeout(done, 100));
	assert.deepEqual(queries, ["thi"]);
	assert.equal(editor.tree?.finder?.matches[0].item.label, "2  const thing = 1");
	assert.deepEqual(editor.tree?.selected()?.positions, [9, 10, 11]);
	editor.feedKeys("<CR>");
	assert.equal(editor.filename, "b.ts");
	assert.deepEqual(editor.cursor, {line: 1, col: 6});
});
