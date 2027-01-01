import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import {tmpdir} from "node:os";
import {basename, join, resolve} from "node:path";
import {test} from "node:test";

import {diffLines, diffWords, hunkPatch, signs} from "../src/diff.ts";
import {Editor, type Host} from "../src/editor.ts";
import * as Folding from "../src/folding.ts";
import {Git, searchPattern} from "../src/git.ts";
import * as Plugging from "../src/plugging.ts";
import {git as gitPlugin, type Source} from "../src/plugins/git.ts";
import * as Screen from "../src/screen.ts";
import * as Sidebar from "../src/sidebar.ts";

test("diffLines finds added, changed and deleted lines", () => {
	const hunks = diffLines(["a", "b", "c", "d"], ["a", "B", "c", "new", "d"]);
	assert.deepEqual(hunks, [
		{oldStart: 1, oldCount: 1, newStart: 1, newCount: 1},
		{oldStart: 3, oldCount: 0, newStart: 3, newCount: 1},
	]);
	assert.deepEqual([...signs(hunks)], [[1, "change"], [3, "add"]]);
	assert.deepEqual(
		[...signs(diffLines(["a", "b", "c"], ["a", "c"]))],
		[[0, "delete"]],
	);
	assert.deepEqual(
		[...signs(diffLines(["a", "b"], ["b"]))],
		[[0, "delete-above"]],
	);
});

test("search patterns are the text as typed, in either case unless it has capitals", () => {
	assert.deepEqual(searchPattern("fld"), {source: "fld", ignoreCase: true});
	assert.deepEqual(searchPattern(" a.b Cd "), {
		source: "a\\.b Cd",
		ignoreCase: false,
	});
	assert.equal(searchPattern("  "), undefined);
});

function repo(): {dir: string; git: Git; run: (...args: string[]) => string} {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "dim-git-")));
	const run = (...args: string[]): string =>
		execFileSync("git", args, {cwd: dir, encoding: "utf8"});
	run("init", "-q", "-b", "main");
	run("config", "user.email", "dim@example.com");
	run("config", "user.name", "Dim");
	writeFileSync(join(dir, "a.txt"), "one\ntwo\nthree\n");
	run("add", "a.txt");
	run("commit", "-q", "-m", "first");
	return {dir, git: new Git(() => dir), run};
}

test("Git reads the staged text, the branch and the status", async () => {
	const {dir, git} = repo();
	try {
		assert.equal(await git.base("a.txt"), "one\ntwo\nthree\n");
		assert.equal(await git.branch(), "main");
		writeFileSync(join(dir, "a.txt"), "one\n2\nthree\n");
		writeFileSync(join(dir, "b.txt"), "new\n");
		assert.deepEqual(
			[...(await git.status())],
			[[join(dir, "a.txt"), " M"], [join(dir, "b.txt"), "??"]],
		);
		// Against a commit, what's changed since counts, written down or not.
		assert.deepEqual(
			[...(await git.status("HEAD"))],
			[[join(dir, "a.txt"), " M"], [join(dir, "b.txt"), "??"]],
		);
		assert.match(
			git.blame("a.txt", 0),
			/^[0-9a-f]{8} Dim, \d{4}-\d\d-\d\d: first$/,
		);
		assert.equal(git.blame("a.txt", 1), "Not committed yet");
	} finally {
		rmSync(dir, {recursive: true, force: true});
	}
});

test("a branch is compared with where it left another", async () => {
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
		// A worktree inside this one is another's files, not new ones here.
		run("worktree", "add", "-q", join(dir, "inside"), "-b", "other");
		writeFileSync(join(dir, "d.txt"), "untracked\n");
		assert.deepEqual([...(await git.status())], [[join(dir, "d.txt"), "??"]]);
		assert.equal(await git.base("a.txt"), "one\n2\nthree\n");

		// Where the branch left main, which is what a review compares with.
		const fork = git.fork();
		assert.equal(fork.name, "main");
		assert.equal(
			git.run(["show", `${fork.commit}:a.txt`]).output,
			"one\ntwo\nthree\n",
		);
		assert.equal(git.fork("main").commit, fork.commit);
		assert.deepEqual([...(await git.status(fork.commit))].sort(), [
			[join(dir, "a.txt"), " M"],
			[join(dir, "b.txt"), "??"],
			[join(dir, "d.txt"), "??"],
		]);
		assert.throws(() => git.fork("nowhere"), /Can't compare with nowhere/);
		assert.equal(git.read("d.txt"), "untracked\n");
		assert.equal(git.read("none.txt"), undefined);
		// Nothing else is changed by asking: what's staged is still what
		// files are compared with.
		assert.equal(await git.base("a.txt"), "one\n2\nthree\n");
		assert.deepEqual([...(await git.status())], [[join(dir, "d.txt"), "??"]]);
	} finally {
		rmSync(dir, {recursive: true, force: true});
	}
});

test("git says which files it ignores, and a tracked one isn't", async () => {
	const {dir, git, run} = repo();
	try {
		writeFileSync(join(dir, ".gitignore"), "dist/\n*.log\n");
		writeFileSync(join(dir, "kept.log"), "tracked\n");
		run("add", "-f", "kept.log");
		run("commit", "-q", "-m", "log");
		mkdirSync(join(dir, "dist"));
		writeFileSync(join(dir, "dist", "out.js"), "built\n");
		writeFileSync(join(dir, "new.log"), "log\n");
		const paths = ["dist/out.js", "new.log", "kept.log", "a.txt"]
			.map((name) => join(dir, name));
		assert.deepEqual([...(await git.ignored(paths))].sort(), [
			join(dir, "dist", "out.js"),
			join(dir, "new.log"),
		]);
		assert.deepEqual([...(await git.ignored([join(dir, "a.txt")]))], []);
	} finally {
		rmSync(dir, {recursive: true, force: true});
	}
});

test("staging one change leaves the others unstaged", async () => {
	const {dir, git, run} = repo();
	try {
		const base = ["one", "two", "three"];
		const lines = ["zero", "one", "2", "three"];
		writeFileSync(join(dir, "a.txt"), `${lines.join("\n")}\n`);
		const [first, second] = diffLines(base, lines);
		assert.equal(
			git.stage("a.txt", (name) => hunkPatch(name, base, lines, second)),
			undefined,
		);
		assert.equal(await git.base("a.txt"), "one\n2\nthree\n");
		assert.equal(
			git.stage("a.txt", (name) =>
				hunkPatch(name, ["one", "2", "three"], lines, first)),
			undefined,
		);
		assert.equal(run("diff"), "");
	} finally {
		rmSync(dir, {recursive: true, force: true});
	}
});

test("git grep search finds lines in tracked and new files", async () => {
	const {dir, git} = repo();
	try {
		writeFileSync(join(dir, "b.txt"), "a throw here\n");
		const hits = await new Promise<unknown>((done) =>
			git.grep("thr", () => [], done));
		assert.deepEqual(hits, [
			{path: "a.txt", line: 2, col: 0, text: "three"},
			{path: "b.txt", line: 0, col: 2, text: "a throw here"},
		]);
	} finally {
		rmSync(dir, {recursive: true, force: true});
	}
});

const shown = (editor: Editor): string[] =>
	Screen.screenRows(editor)
		.filter((row) => row.line <= editor.buffer.last)
		.map((row) =>
			row.between === undefined
				? editor.buffer.lines[row.line].slice(row.from, row.to)
				: `-${row.between.text}`);

function gitEditor(
	base: string,
	text: string,
): {editor: Editor; staged: string[]} {
	const staged: string[] = [];
	const git: Source = {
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
	};
	const editor = new Editor(host);
	Screen.setSize(editor, 80, 23);
	Plugging.plug(editor, {git: gitPlugin(git)});
	editor.open("a.ts");
	return {editor, staged};
}

test("the gutter marks changed lines and ]c [c move between them", () => {
	const {editor} = gitEditor("a\nb\nc\nd\ne\n", "a\nB\nc\nd\nnew\ne\n");
	assert.equal(Plugging.pluginStatus(editor), "main");
	assert.equal(Plugging.fileTone(editor, "/p/a.ts"), "changed");
	assert.equal(Plugging.fileTone(editor, "/p"), "changed");
	assert.equal(Plugging.fileTone(editor, "/p/b.ts"), undefined);
	assert.equal(Plugging.sign(editor, 1), "change");
	assert.equal(Plugging.sign(editor, 4), "add");
	assert.equal(Plugging.sign(editor, 0), undefined);
	editor.feedKeys("]c");
	assert.equal(editor.window.cursor.line, 1);
	editor.feedKeys("]c");
	assert.equal(editor.window.cursor.line, 4);
	editor.feedKeys("[c");
	assert.equal(editor.window.cursor.line, 1);
	editor.feedKeys("ggd]c");
	assert.deepEqual(editor.buffer.lines, ["c", "d", "new", "e"]);
	editor.feedKeys("u");
	editor.feedKeys("ggOtop<Esc>");
	assert.equal(Plugging.sign(editor, 0), "add");
	assert.equal(Plugging.sign(editor, 2), "change");
});

test("one change is shown, undone and staged", () => {
	const {editor, staged} = gitEditor("a\nb\nc\n", "a\nB\nc\n");
	editor.feedKeys("j:diff<CR>");
	assert.deepEqual(shown(editor), ["a", "-b", "B", "c"]);
	editor.feedKeys(":diffoff<CR>");
	assert.deepEqual(shown(editor), ["a", "B", "c"]);
	editor.feedKeys(":stage<CR>");
	assert.deepEqual(staged, [
		"diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -2,1 +2,1 @@\n-b\n+B\n",
	]);
	editor.feedKeys(":revert<CR>");
	assert.deepEqual(editor.buffer.lines, ["a", "b", "c"]);
	assert.equal(Plugging.sign(editor, 1), undefined);
	editor.feedKeys("u");
	assert.deepEqual(editor.buffer.lines, ["a", "B", "c"]);
	editor.feedKeys(":revert<CR>");
	assert.deepEqual(editor.buffer.lines, ["a", "b", "c"]);
	editor.feedKeys("u");
	editor.feedKeys(":blame<CR>");
	assert.equal(editor.ui.message?.text, "abc Dim: first");
});

test(":diff shows deleted lines in place, and the cursor steps over them", () => {
	const {editor} = gitEditor("a\nb\nc\nd\ne\n", "a\nB\nc\n");
	editor.feedKeys(":diff<CR>");
	assert.deepEqual(shown(editor), ["a", "-b", "B", "c", "-d", "-e"]);
	assert.equal(editor.ui.message?.text, "Diff on: 2 changes vs staged");
	editor.feedKeys("j");
	assert.deepEqual(
		[editor.window.cursor.line, Screen.cursorRow(editor)],
		[1, 2],
	);
	editor.feedKeys("j");
	assert.deepEqual(
		[editor.window.cursor.line, Screen.cursorRow(editor)],
		[2, 3],
	);
	editor.feedKeys("gk");
	assert.deepEqual(
		[editor.window.cursor.line, Screen.cursorRow(editor)],
		[1, 2],
	);
	editor.feedKeys(":revert<CR>");
	assert.deepEqual(shown(editor), ["a", "b", "c", "-d", "-e"]);
	editor.feedKeys(":diffoff<CR>");
	assert.deepEqual(shown(editor), ["a", "b", "c"]);
});

test(":diff marks the words a changed line gained, and hides the sign of lines shown deleted", () => {
	const {editor} = gitEditor(
		"const text = reg.text;\nb\nc\nd\n",
		"const end = reg.text;\nb\nd\n",
	);
	assert.deepEqual(Plugging.marksOn(editor, 0), []);
	assert.equal(Plugging.sign(editor, 0), "change");
	assert.equal(Plugging.sign(editor, 1), "delete");
	editor.feedKeys(":diff<CR>");
	assert.deepEqual(Plugging.marksOn(editor, 0), [["diff-added", 6, 9]]);
	assert.equal(Plugging.sign(editor, 1), undefined);
	assert.deepEqual(Screen.screenRows(editor)[0].between?.marks, [
		["diff-removed", 6, 10],
	]);
});

test(":diff saved and :diff opened compare with the buffer's own history", () => {
	const {editor} = gitEditor("a\nb\nc\n", "a\nb\nc\n");
	editor.feedKeys("ddix<Esc>:w<CR>jdd:diff saved<CR>");
	assert.deepEqual(editor.buffer.lines, ["xb"]);
	assert.deepEqual(shown(editor), ["xb", "-c"]);
	assert.equal(editor.ui.message?.text, "Diff on: 1 change vs last save");
	assert.equal(Plugging.pluginStatus(editor), "main, since last save");
	editor.feedKeys(":diff opened<CR>");
	assert.deepEqual(shown(editor), ["-a", "-b", "-c", "xb"]);
	assert.equal(Plugging.pluginStatus(editor), "main, since opened");
	editor.feedKeys("ccnew<Esc>");
	assert.deepEqual(shown(editor), ["-a", "-b", "-c", "new"]);
	editor.feedKeys(":diff 1h<CR>");
	assert.deepEqual(shown(editor), ["-a", "-b", "-c", "new"]);
	assert.match(Plugging.pluginStatus(editor), /^main, since \d\d:\d\d$/);
	editor.feedKeys(":diff<CR>");
	assert.deepEqual(shown(editor), ["-a", "-b", "-c", "new"]);
	assert.equal(Plugging.pluginStatus(editor), "main");
	editor.feedKeys(":w<CR>:diff saved<CR>");
	assert.deepEqual(shown(editor), ["new"]);
});

test("the cursor stays on its own row while deleted lines show, however the view moves", () => {
	const base = Array.from(
		{length: 120},
		(_, i) => `line ${i} ${"word ".repeat(i % 9)}`,
	);
	const now = base
		.filter((_, i) => i % 7 > 2)
		.map((line, i) => (i % 5 ? line : `${line} changed`));
	for (const [start, wrap] of Array.from({length: 6}, (_, i) => [
		i + 1,
		i % 2 ? "wrap" : "nowrap",
	] as const)) {
		const {editor} = gitEditor(`${base.join("\n")}\n`, `${now.join("\n")}\n`);
		Screen.setSize(editor, 30, 12);
		editor.feedKeys(`:set ${wrap}<CR>:diff<CR>`);
		let seed: number = start;
		const keys = [
			"j",
			"k",
			"<C-d>",
			"<C-u>",
			"<C-e>",
			"<C-y>",
			"gj",
			"gk",
			"G",
			"gg",
			"zt",
			"zb",
			"zz",
			"]c",
			"[c",
			"5j",
			"dd",
			"u",
			"L",
			"H",
		];
		for (let i = 0; i < 600; i++) {
			seed = (seed * 1103515245 + 12345) % 2147483648;
			const key = keys[seed % keys.length];
			editor.feedKeys(key);
			const row = Screen.screenRows(editor)[Screen.cursorRow(editor)];
			assert.ok(
				row &&
				row.between === undefined &&
				row.line === editor.window.cursor.line,
				`${wrap} seed ${start} step ${i} after ${key}`,
			);
		}
	}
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
			setImmediate(() =>
				done([{path: "b.ts", line: 1, col: 6, text: "  const thing = 1"}]));
			return () => {};
		},
	};
	const editor = new Editor(host);
	Screen.setSize(editor, 80, 23);
	editor.feedKeys("<C-s>thi");
	assert.equal(editor.sidebar.tree?.query, "thi");
	await new Promise((done) => setTimeout(done, 100));
	assert.deepEqual(queries, ["thi"]);
	assert.equal(
		editor.sidebar.tree!.finder?.matches[0].item.label,
		"2  const thing = 1",
	);
	assert.deepEqual(editor.sidebar.tree!.selected()?.positions, [9, 10, 11]);
	editor.feedKeys("<CR><CR>");
	assert.equal(editor.buffer.filename, "b.ts");
	assert.deepEqual(editor.window.cursor, {line: 1, col: 6});
});

test(":grep text lists what it finds once, and the box narrows those lines as any list's", async () => {
	const queries: string[] = [];
	const host: Host = {
		read: () => "a\n",
		write: () => {},
		exists: () => true,
		quit: () => {},
		search(query, done) {
			queries.push(query);
			setImmediate(() =>
				done([
					{path: "b.ts", line: 1, col: 6, text: "  const thing = 1"},
					{path: "c.ts", line: 4, col: 0, text: "thing()"},
				]));
			return () => {};
		},
	};
	const editor = new Editor(host);
	Screen.setSize(editor, 80, 23);
	editor.feedKeys(":grep thing<CR>");
	await new Promise((done) => setTimeout(done, 50));
	const tree = editor.sidebar.tree!;
	assert.equal(tree.query, "");
	assert.equal(tree.finder?.matches.length, 2);
	// What was looked for is marked in each line.
	assert.deepEqual(tree.finder?.matches.map((match) => match.positions), [
		[9, 10, 11, 12, 13],
		[3, 4, 5, 6, 7],
	]);
	// The box narrows the lines found, and nothing's looked for again.
	editor.feedKeys("/const");
	assert.deepEqual(tree.finder?.matches.map((match) => match.item.label), [
		"2  const thing = 1",
	]);
	assert.deepEqual(queries, ["thing"]);
	// Enter with nothing to choose leaves the box for the list.
	editor.feedKeys("<C-u>zzz<CR>");
	assert.equal(tree.typing, false);
	assert.equal(editor.treeFocused, true);
});

test("two versions of a line are compared by words, unless they share too little", () => {
	assert.deepEqual(
		diffWords("const text = reg.text;", "const end = reg.text;"),
		{kept: [[0, 6], [10, 22]], added: [[6, 9]]},
	);
	assert.deepEqual(
		diffWords(
			"\tthis.insertText(start, text);",
			"\tconst end = this.insertText(start, text);",
		),
		{kept: [[0, 30]], added: [[1, 13]]},
	);
	assert.equal(
		diffWords("return undefined;", "for (const each of list) {"),
		undefined,
	);
	assert.equal(diffWords("", "anything"), undefined);
});

test(":diff {branch} compares with the file in the worktree that has the branch out, and do and dp take and give a change", () => {
	const {dir, git, run} = repo();
	const wt = `${dir}-agent`;
	try {
		run("worktree", "add", "-q", "-b", "agent", wt);
		assert.deepEqual(git.worktrees(), [
			{path: dir, branch: "main"},
			{path: wt, branch: "agent"},
		]);
		run("worktree", "add", "-q", "--detach", `${dir}-loose`);
		// The agent's change isn't committed: it's there all the same.
		writeFileSync(join(wt, "a.txt"), "ONE\ntwo\nthree\n");
		const host: Host = {
			read: (path) => readFileSync(resolve(dir, path), "utf8"),
			write: (path, text) => writeFileSync(resolve(dir, path), text),
			exists: () => true,
			quit: () => {},
			cwd: () => dir,
		};
		const editor = new Editor(host);
		Screen.setSize(editor, 80, 23);
		Plugging.plug(editor, {git: gitPlugin(git)});
		editor.open("a.txt");
		editor.feedKeys("G");
		editor.feedKeys("A!<Esc>");
		editor.feedKeys(":diff agent<CR>");
		assert.match(
			editor.ui.message?.text ?? "",
			/2 changes vs agent, as its worktree has it/,
		);
		assert.match(Plugging.pluginStatus(editor), /vs agent$/);
		assert.equal(Plugging.pluginName(editor), "");
		// A file in the agent's worktree is called by where it is in that
		// worktree, and its branch, which the status doesn't say again.
		editor.feedKeys(`:w<CR>:e ${join(wt, "a.txt")}<CR>`);
		assert.equal(Plugging.pluginName(editor), "a.txt [worktree agent]");
		assert.equal(Plugging.pluginStatus(editor), "vs agent");
		// One with no branch out is called by its folder.
		editor.feedKeys(`:e ${join(`${dir}-loose`, "a.txt")}<CR>`);
		assert.equal(
			Plugging.pluginName(editor),
			`a.txt [worktree ${basename(dir)}-loose]`,
		);
		editor.feedKeys(":b1<CR>");
		// do takes the agent's line.
		editor.feedKeys("ggdo");
		assert.deepEqual(editor.buffer.lines, ["ONE", "two", "three!"]);
		// dp puts this one in the agent's file, and writes it there.
		editor.feedKeys("3Gdp");
		assert.equal(readFileSync(join(wt, "a.txt"), "utf8"), "ONE\ntwo\nthree!\n");
		assert.match(editor.ui.message?.text ?? "", /Put this change in agent/);
		// Against what's staged, dp stages, as :stage does; against the
		// file's own past there's nothing to put it in.
		editor.feedKeys(":diff saved<CR>dp");
		assert.match(
			editor.ui.message?.text ?? "",
			/Can't put a change into the file's past/,
		);
	} finally {
		rmSync(dir, {recursive: true, force: true});
		rmSync(wt, {recursive: true, force: true});
		rmSync(`${dir}-loose`, {recursive: true, force: true});
	}
});

test(":worktrees lists the worktrees, goes to one, and adds and removes them", () => {
	const {dir, run} = repo();
	const beside = `${dir}-feat`;
	let cwd = dir;
	const git = new Git(() => cwd);
	try {
		const editor = new Editor({
			read: (path) => readFileSync(resolve(cwd, path), "utf8"),
			write: (path, text) => writeFileSync(resolve(cwd, path), text),
			exists: () => true,
			quit: () => {},
			cwd: () => cwd,
			chdir: (path) => {
				cwd = path;
			},
		});
		Screen.setSize(editor, 80, 23);
		Plugging.plug(editor, {git: gitPlugin(git)});
		// Added beside the repository, the branch made for it.
		editor.feedKeys(":worktree add feat<CR>");
		assert.match(
			editor.ui.message?.text ?? "",
			/^Made feat at \.\.\/.*-feat: :worktree feat to go there$/,
		);
		assert.match(run("branch", "--list", "feat"), /feat/);
		editor.feedKeys(":worktrees<CR>");
		assert.equal(editor.buffer.page, "Worktrees");
		assert.equal(editor.buffer.lines.length, 2);
		assert.match(editor.buffer.lines[0], /^\* main +\. +clean$/);
		assert.match(editor.buffer.lines[1], /^ {2}feat +\.\.\/.*-feat +clean$/);
		// Enter goes there.
		editor.feedKeys("j<CR>");
		assert.equal(cwd, beside);
		// The one Dim is in isn't removed, nor one with work not committed.
		editor.feedKeys(":worktree remove feat<CR>");
		assert.match(editor.ui.message?.text ?? "", /Dim is in that worktree/);
		editor.feedKeys(":worktree main<CR>");
		assert.equal(cwd, dir);
		writeFileSync(join(beside, "a.txt"), "changed\n");
		editor.feedKeys(":worktree<CR>");
		assert.match(editor.buffer.lines[1], /1 changed$/);
		// dd asks, on the command line, to remove the one on the line.
		editor.feedKeys("jdd");
		assert.equal(editor.command.line.text, "worktree remove feat");
		editor.feedKeys("<CR>");
		assert.match(editor.ui.message?.text ?? "", /feat has work not committed/);
		run("-C", beside, "checkout", "--", "a.txt");
		editor.feedKeys(":worktree remove feat<CR>");
		assert.match(
			editor.ui.message?.text ?? "",
			/^Removed .*-feat; the branch feat stays$/,
		);
		assert.equal(editor.buffer.lines.length, 1);
		editor.feedKeys(":worktree nope<CR>");
		assert.match(editor.ui.message?.text ?? "", /No worktree has nope out/);
	} finally {
		rmSync(dir, {recursive: true, force: true});
		rmSync(beside, {recursive: true, force: true});
	}
});

test(":changes lists what's changed in every worktree, each other one under its own folder", async () => {
	const {dir, git, run} = repo();
	const wt = `${dir}-agent`;
	try {
		run("worktree", "add", "-q", "-b", "agent", wt);
		writeFileSync(join(dir, "a.txt"), "changed\n");
		mkdirSync(join(wt, "src"));
		writeFileSync(join(wt, "src", "new.ts"), "made\n");
		const editor = new Editor({
			read: (path) => readFileSync(resolve(dir, path), "utf8"),
			write: () => {},
			exists: () => true,
			quit: () => {},
			cwd: () => dir,
			list: (path) =>
				readdirSync(path, {withFileTypes: true}).map((each) => ({
					name: each.name,
					directory: each.isDirectory(),
				})),
		});
		Screen.setSize(editor, 60, 30);
		Plugging.plug(editor, {git: gitPlugin(git)});
		editor.feedKeys(":changes<CR>");
		// git is asked in the background: the list comes when it answers.
		for (let waited = 0; !editor.sidebar.tree && waited < 5000; waited += 50) {
			await new Promise((done) => setTimeout(done, 50));
		}
		const tree = editor.sidebar.tree!;
		const names = tree.rows.map((row) => tree.rowText(row).text.trim());
		assert.deepEqual(names.slice(2), [
			`▾ ${basename(wt)}/`,
			"▾ src/",
			"new.ts",
			"… 1 unmodified",
			"a.txt",
		]);
		assert.equal(Plugging.fileTone(editor, join(wt, "src", "new.ts")), "new");
		assert.equal(Plugging.fileTone(editor, join(dir, "a.txt")), "changed");
		tree.cursor = names.indexOf("new.ts");
		editor.feedKeys("<CR>");
		assert.equal(editor.buffer.path, join(wt, "src", "new.ts"));
	} finally {
		rmSync(dir, {recursive: true, force: true});
		rmSync(wt, {recursive: true, force: true});
	}
});

test("the main branch is the one the remote says it has, whatever either is called", () => {
	const {dir, git, run} = repo();
	const away = realpathSync(mkdtempSync(join(tmpdir(), "dim-git-")));
	try {
		// With no remote, it's the local branch of a usual name.
		assert.equal(git.main(), "main");
		// A remote called upstream whose main branch is master.
		run("branch", "-m", "master");
		execFileSync("git", ["clone", "-q", "-o", "upstream", dir, away]);
		const there = new Git(() => away);
		assert.equal(there.main(), "upstream/master");
		assert.equal(there.fork().name, "upstream/master");
		// A name git is set to give first branches is tried before the usual ones.
		run("branch", "trunk");
		run("config", "init.defaultBranch", "trunk");
		assert.equal(git.main(), "trunk");
	} finally {
		rmSync(dir, {recursive: true, force: true});
		rmSync(away, {recursive: true, force: true});
	}
});

test("the log is an outline told from the branch in hand, with every other branch shut", async () => {
	const {dir, git, run} = repo();
	const {log} = await import("../src/plugins/log.ts");
	const commit = (file: string, subject: string): void => {
		writeFileSync(join(dir, file), `${subject}\n`);
		run("add", file);
		// A year gone, so the date is drawn the same whenever this runs.
		run("commit", "-q", "--date=2025-11-24T12:00:00", "-m", subject);
	};
	try {
		// Two commits on work, one on a branch built on it, one on a branch
		// of its own, and one that main has gained since.
		run("switch", "-q", "-c", "work");
		commit("w1.txt", "Work one");
		commit("w2.txt", "Work two");
		run("switch", "-q", "-c", "upon");
		commit("u.txt", "Upon work");
		run("switch", "-q", "-c", "aside", "main");
		commit("s.txt", "Aside");
		run("switch", "-q", "main");
		commit("m.txt", "Main moves");
		run("switch", "-q", "work");
		const editor = new Editor({
			read: () => "x\n",
			write: () => {},
			exists: () => true,
			quit: () => {},
			cwd: () => dir,
		});
		Screen.setSize(editor, 60, 30);
		Plugging.plug(editor, {log: log(git), git: gitPlugin(git)});
		editor.feedKeys(":log<CR>");
		// Each row ends with its hash, which is no part of what's checked.
		const page = (): string[] =>
			editor.buffer.lines.map((line) => line.replace(/\s+[0-9a-f]{7,}$/, ""));
		assert.deepEqual(
			page(),
			[
				"▾ work      2 ahead of main, 1 behind",
				"     25-11  Work two",
				"     25-11  Work one",
				"",
				"▾ main      1 commit work doesn't have",
				"     25-11  Main moves",
				"  ▾ earlier   the main branch's history",
				"      Nov 24  first",
				"▾ aside     1 ahead of main, 1 behind",
				"     25-11  Aside",
				"▾ upon      1 ahead of work",
				"     25-11  Upon work",
			].map((line) =>
				line.replace(
					"Nov 24  first",
					`${editor.buffer.lines[7].trim().slice(0, 6)}  first`,
				)),
		);
		// All but the branch in hand are shut, each under a bar that says
		// what its heading does.
		assert.deepEqual(
			editor
				.buffer.folds.list.filter((fold) => fold.closed)
				.map((fold) => [fold.from, fold.to]),
			[[4, 7], [6, 7], [8, 9], [10, 11]],
		);
		assert.equal(
			Folding.foldBar(editor, 4)?.count,
			"▸ main      1 commit work doesn't have",
		);
		assert.equal(
			Folding.foldBar(editor, 8)?.count,
			"▸ aside     1 ahead of main, 1 behind",
		);
		// A shut branch is one row: this branch's heading and two commits,
		// an empty line, and a bar each for the main branch and the other two.
		assert.equal(
			Screen.screenRows(editor)
				.filter((row) => row.line <= editor.buffer.last)
				.length,
			7,
		);
		// ]] and [[ go from heading to heading.
		editor.feedKeys("]]");
		assert.equal(editor.window.cursor.line, 4);
		editor.feedKeys("]]]]");
		assert.equal(editor.window.cursor.line, 10);
		editor.feedKeys("[[[[[[");
		assert.equal(editor.window.cursor.line, 0);
		// Enter on a bar opens the branch.
		editor.feedKeys("4j<CR>");
		assert.equal(editor.buffer.displayName, "[Log]");
		const shut = (): boolean[] =>
			editor.buffer.folds.list.map((fold) => fold.closed);
		assert.deepEqual(shut(), [false, false, true, true, true]);
		// Enter on an open heading shuts it, and h does from under it,
		// leaving the cursor on its bar.
		editor.feedKeys("<CR>");
		assert.deepEqual(shut(), [false, true, true, true, true]);
		editor.feedKeys("<CR>jh");
		assert.deepEqual(shut(), [false, true, true, true, true]);
		assert.equal(editor.window.cursor.line, 4);
		editor.feedKeys("ggjh");
		assert.deepEqual(shut(), [true, true, true, true, true]);
		assert.equal(
			Folding.foldBar(editor, 0)?.count,
			"▸ work      2 ahead of main, 1 behind",
		);
		// The fold keys do the same.
		editor.feedKeys("zo4jza");
		assert.deepEqual(shut(), [false, false, true, true, true]);
		// A commit is shown as what it says of itself, with its files in
		// the tree: each as it left it, compared with the file as it found it.
		editor.feedKeys("j<CR>");
		const short = run("rev-parse", "--short", "main").trim();
		assert.equal(editor.buffer.displayName, `[${short}]`);
		assert.match(editor.buffer.lines.join("\n"), /Main moves/);
		assert.equal(Plugging.pluginStatus(editor), `commit ${short}`);
		// Asked for from the log, it's read where the log was.
		assert.equal(editor.layout.focus, "editor");
		assert.equal(editor.sidebar.tree?.name, "show");
		// Each file says what it gained and lost, as a review's do.
		assert.deepEqual(editor.sidebar.tree?.listed.map((item) => item.detail), [
			"new",
		]);
		// Chosen from the line that names it is the file, every line of it new.
		editor.feedKeys("Gk<CR>");
		assert.equal(editor.buffer.displayName, `[${short}:m.txt]`);
		assert.deepEqual(editor.buffer.lines, ["Main moves"]);
		assert.equal(Plugging.sign(editor, 0), "add");
		// It's a copy to read, and the log is a step back.
		editor.feedKeys("x");
		assert.match(editor.ui.message?.text ?? "", /can't be changed/);
		for (let i = 0; i < 4 && editor.buffer.displayName !== "[Log]"; i++) {
			editor.feedKeys("<C-o>");
		}
		assert.equal(editor.buffer.displayName, "[Log]");
	} finally {
		rmSync(dir, {recursive: true, force: true});
	}
});

test("a new file has no marks, every line of it being new", () => {
	const git: Source = {
		base: () => undefined,
		branch: () => "main",
		status: () => new Map([["/p/a.ts", "??"]]),
		stage: () => undefined,
		blame: () => "",
		run: () => ({output: "", ok: true}),
	};
	const host: Host = {
		read: (path) => (path.endsWith("a.ts") ? "one\ntwo\n" : "old\n"),
		write: () => {},
		exists: () => true,
		quit: () => {},
		cwd: () => "/p",
	};
	const editor = new Editor(host);
	Screen.setSize(editor, 80, 23);
	Plugging.plug(editor, {git: gitPlugin(git)});
	editor.open("a.ts");
	assert.equal(Plugging.sign(editor, 0), undefined);
	assert.equal(Plugging.sign(editor, 1), undefined);
	// It's still one change, to go to or to stage.
	editor.feedKeys("G[c");
	assert.equal(editor.window.cursor.line, 0);
	// Nor has a file git doesn't call new, with nothing to compare it with.
	editor.open("b.ts");
	assert.equal(Plugging.sign(editor, 0), undefined);
});

test("git that answers later holds nothing up, and is asked once at a time", async () => {
	let asked = 0;
	let answer: Array<() => void> = [];
	const later = <T>(value: T): Promise<T> =>
		new Promise((done) => answer.push(() => done(value)));
	const settle = async (): Promise<void> => {
		const waiting = answer;
		answer = [];
		for (const each of waiting) {
			each();
		}
		await new Promise((done) => setTimeout(done, 0));
	};
	const git: Source = {
		base: () => later("one\n"),
		branch: () => later("main"),
		status: () => {
			asked++;
			return later(new Map([["/p/a.ts", " M"]]));
		},
		stage: () => undefined,
		blame: () => "",
		run: () => ({output: "", ok: true}),
	};
	const host: Host = {
		read: () => "one\ntwo\n",
		write: () => {},
		exists: () => true,
		quit: () => {},
		cwd: () => "/p",
	};
	const editor = new Editor(host);
	Screen.setSize(editor, 80, 23);
	Plugging.plug(editor, {git: gitPlugin(git)});
	// Opening files asks git, but not again while it's still answering.
	editor.open("a.ts");
	editor.feedKeys(":w<CR>:w<CR>");
	assert.equal(asked, 1);
	assert.equal(Plugging.pluginStatus(editor), "");
	assert.equal(Plugging.sign(editor, 1), undefined);
	// Its answer is taken when it comes, and it's asked the once more.
	await settle();
	assert.equal(asked, 2);
	assert.equal(Plugging.pluginStatus(editor), "main");
	await settle();
	assert.equal(asked, 2);
	// The file's text in git came later too, and the marks with it.
	Plugging.sign(editor, 1);
	await settle();
	assert.equal(Plugging.sign(editor, 1), "add");
	assert.equal(Plugging.sign(editor, 0), undefined);
});

test("a file's text in git, come before git's first status, isn't asked for again at every draw", async () => {
	let based = 0;
	const git: Source = {
		// Asked over and over, it stops answering, so the test ends.
		base: () =>
			(++based < 5 ? Promise.resolve("one\n") : new Promise(() => {})),
		branch: () => new Promise(() => {}),
		status: () => new Promise(() => {}),
		stage: () => undefined,
		blame: () => "",
		run: () => ({output: "", ok: true}),
	};
	const host: Host = {
		read: () => "one\ntwo\n",
		write: () => {},
		exists: () => true,
		quit: () => {},
		cwd: () => "/p",
	};
	const editor = new Editor(host);
	Screen.setSize(editor, 80, 23);
	// Each redraw draws the signs again, as the view does.
	host.redraw = () => {
		Plugging.sign(editor, 1);
	};
	Plugging.plug(editor, {git: gitPlugin(git)});
	editor.open("a.ts");
	Plugging.sign(editor, 1);
	for (let i = 0; i < 5; i++) {
		await new Promise((done) => setTimeout(done, 0));
	}
	assert.equal(based, 1);
	assert.equal(Plugging.sign(editor, 1), "add");
});

test("on a commit's page of a file, % is the file, and :e % opens it where the cursor was", () => {
	const files: Record<string, string> = {"a.ts": "one\ntwo\nthree\nfour\n"};
	const answers: Record<string, string> = {
		"rev-parse --verify --quiet HEAD^{commit}": "abc1234def\n",
		"rev-parse --short abc1234def": "abc1234\n",
		"rev-parse --show-toplevel": "/p\n",
		"show --name-status --no-renames --format= abc1234def": "M\ta.ts\n",
		"show --numstat --no-renames --format= abc1234def": "2\t1\ta.ts\n",
		"show --stat=200 --stat-graph-width=40 --no-renames --format=fuller abc1234def": "commit abc1234def\n",
		"show abc1234def:a.ts": "one\ntwo\nold three\n",
	};
	const git: Source = {
		base: () => undefined,
		branch: () => "main",
		status: () => new Map(),
		stage: () => undefined,
		blame: () => "",
		run: (args) => {
			const output = answers[args.join(" ")];
			return {output: output ?? "", ok: output !== undefined};
		},
	};
	const host: Host = {
		read: (path) => files[path],
		write: () => {},
		exists: (path) => path in files,
		quit: () => {},
		cwd: () => "/p",
	};
	const editor = new Editor(host);
	Screen.setSize(editor, 80, 23);
	Plugging.plug(editor, {git: gitPlugin(git)});
	editor.feedKeys(":show<CR>");
	assert.deepEqual(editor.sidebar.tree?.listed.map((item) => item.detail), [
		"+2 −1",
	]);
	editor.feedKeys("<CR>jj");
	assert.equal(editor.buffer.page, "abc1234:a.ts");
	assert.deepEqual(editor.window.cursor, {line: 2, col: 0});
	editor.feedKeys(":e %<CR>");
	// The file itself, which can be changed, and the page is still a page.
	assert.equal(editor.buffer.filename, "a.ts");
	assert.equal(editor.buffer.page, undefined);
	assert.deepEqual(editor.window.cursor, {line: 2, col: 0});
	editor.feedKeys("x");
	assert.deepEqual(editor.buffer.lines, ["one", "two", "hree", "four"]);
	assert.equal(editor.buffer.modified, true);
	assert.ok(editor.buffers.some((buffer) => buffer.page === "abc1234:a.ts"));
});

test("a commit's page is coloured, and the line naming a file goes to that file", () => {
	const answers: Record<string, string> = {
		"rev-parse --verify --quiet HEAD^{commit}": "abc1234def\n",
		"rev-parse --short abc1234def": "abc1234\n",
		"rev-parse --show-toplevel": "/p\n",
		"show --name-status --no-renames --format= abc1234def":
			"M\tsrc/a.ts\nD\tgone.ts\n",
		"show --stat=200 --stat-graph-width=40 --no-renames --format=fuller abc1234def": [
			"commit abc1234def",
			"Author:     A <a@b.c>",
			"",
			"    A title",
			"",
			" src/a.ts | 3 ++-",
			" gone.ts  | 1 -",
			" 2 files changed, 2 insertions(+), 2 deletions(-)",
			"",
		].join("\n"),
		"show abc1234def:src/a.ts": "one\ntwo\n",
	};
	const git: Source = {
		base: () => undefined,
		branch: () => "main",
		status: () => new Map(),
		stage: () => undefined,
		blame: () => "",
		run: (args) => {
			const output = answers[args.join(" ")];
			return {output: output ?? "", ok: output !== undefined};
		},
	};
	const editor = new Editor({
		read: () => undefined,
		write: () => {},
		exists: () => false,
		quit: () => {},
		cwd: () => "/p",
	});
	Screen.setSize(editor, 80, 23);
	Plugging.plug(editor, {git: gitPlugin(git)});
	editor.feedKeys(":show<CR><C-w>l");
	assert.equal(editor.buffer.page, "abc1234");
	assert.deepEqual(
		[0, 1, 3, 5, 6].map((line) => Plugging.marksOn(editor, line)),
		[
			[["statement", 0, 6], ["identifier", 7, 17]],
			[["statement", 0, 7]],
			[["title", 4, 11]],
			[["underlined", 1, 9], ["diff-add", 14, 16], ["diff-delete", 16, 17]],
			[["underlined", 1, 8], ["diff-delete", 14, 15]],
		],
	);
	// A file the commit deleted has no page to go to.
	editor.feedKeys("7G<CR>");
	assert.equal(editor.buffer.page, "abc1234");
	editor.feedKeys("kgf");
	assert.equal(editor.buffer.page, "abc1234:src/a.ts");
});

test("Enter on commits selected in the log shows what they changed between them, as one", async () => {
	const {dir, git, run} = repo();
	const {log} = await import("../src/plugins/log.ts");
	const commit = (file: string, subject: string): void => {
		writeFileSync(join(dir, file), `${subject}\n`);
		run("add", file);
		run("commit", "-q", "--date=2026-11-24T12:00:00", "-m", subject);
	};
	try {
		commit("b.txt", "Second");
		commit("c.txt", "Third");
		commit("d.txt", "Fourth");
		const editor = new Editor({
			read: () => "x\n",
			write: () => {},
			exists: () => true,
			quit: () => {},
			cwd: () => dir,
		});
		Screen.setSize(editor, 60, 30);
		Plugging.plug(editor, {log: log(git), git: gitPlugin(git)});
		editor.feedKeys(":log HEAD<CR>");
		assert.match(editor.buffer.lines[1], /Fourth/);
		assert.match(editor.buffer.lines[3], /Second/);
		// The top three commits: the page says so, and names their files.
		editor.feedKeys("ggVjjj<CR>");
		assert.equal(editor.mode, "normal");
		assert.match(editor.buffer.lines[0], /^3 commits, \w+\^\.\.\w+$/);
		const text = editor.buffer.lines.join("\n");
		assert.match(text, /Fourth[^]*Third[^]*Second/);
		assert.match(text, /b\.txt[^]*c\.txt[^]*d\.txt/);
		assert.doesNotMatch(text, /a\.txt/);
		assert.equal(Plugging.pluginStatus(editor), "3 commits");
		// Every commit there is, down to the first, which has none before it.
		editor.feedKeys("q:log HEAD<CR>ggVG<CR>");
		assert.match(editor.buffer.lines[0], /^4 commits, /);
		assert.match(editor.buffer.lines.join("\n"), /a\.txt/);
		// Anywhere else the key is Dim's own, and the selection stays.
		editor.feedKeys("q:e a.txt<CR>ggV<CR>");
		assert.equal(editor.mode, "visual-line");
	} finally {
		rmSync(dir, {recursive: true, force: true});
	}
});

test("the tree and its colours follow what other programs do to the files", async () => {
	const {dir, git} = repo();
	let drawn = 0;
	try {
		const editor = new Editor({
			redraw: () => {
				drawn++;
			},
			read: () => "x\n",
			write: () => {},
			exists: () => true,
			quit: () => {},
			cwd: () => dir,
			list: (path) =>
				readdirSync(path, {withFileTypes: true}).map((each) => ({
					name: each.name,
					directory: each.isDirectory(),
				})),
		});
		Screen.setSize(editor, 60, 30);
		Plugging.plug(editor, {git: gitPlugin(git)});
		editor.feedKeys(":tree<CR>");
		const settled = (): Promise<void> =>
			new Promise((done) => setTimeout(done, 300));
		await settled();
		const tree = editor.sidebar.tree!;
		const names = (): string[] =>
			tree.rows.map((row) => tree.rowText(row).text.trim());
		assert.ok(!names().includes("b.txt"));
		// Nothing's changed, so there's nothing to draw again.
		assert.equal(Sidebar.watchTree(editor), false);
		await settled();
		const before = drawn;
		assert.equal(Sidebar.watchTree(editor), false);
		await settled();
		assert.equal(drawn, before);
		// A file another program made is listed, and coloured as new.
		writeFileSync(join(dir, "b.txt"), "new\n");
		writeFileSync(join(dir, "a.txt"), "one\n2\nthree\n");
		assert.equal(Sidebar.watchTree(editor), true);
		assert.ok(names().includes("b.txt"));
		await settled();
		assert.equal(Plugging.fileTone(editor, join(dir, "b.txt")), "new");
		assert.equal(Plugging.fileTone(editor, join(dir, "a.txt")), "changed");
		assert.ok(drawn > before);
		// While a command is typed the tree is left alone.
		editor.feedKeys(":");
		writeFileSync(join(dir, "c.txt"), "new\n");
		assert.equal(Sidebar.watchTree(editor), false);
		editor.feedKeys("<Esc>");
	} finally {
		rmSync(dir, {recursive: true, force: true});
	}
});

test(":revert against the buffer's own history takes back the edits that made the change, and leaves the rest", () => {
	const {editor} = gitEditor(
		"one\ntwo\nthree\nfour\n",
		"one\ntwo\nthree\nfour\n",
	);
	editor.feedKeys("A cat<Esc>bcwdog<Esc>3GccTHREE<Esc>:diff opened<CR>");
	assert.deepEqual(editor.buffer.lines, ["one dog", "two", "THREE", "four"]);
	editor.feedKeys("gg:revert<CR>");
	assert.deepEqual(editor.buffer.lines, ["one", "two", "THREE", "four"]);
	editor.feedKeys("u");
	assert.deepEqual(editor.buffer.lines, ["one dog", "two", "THREE", "four"]);
	editor.feedKeys(":w<CR>:%s/o/0/g<CR>:diff saved<CR>gg:revert<CR>");
	// The substitution changed lines further on too: only this change, of
	// the first two lines, goes back.
	assert.deepEqual(editor.buffer.lines, ["one dog", "two", "THREE", "f0ur"]);
});
