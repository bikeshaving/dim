import assert from "node:assert/strict";
import {test} from "node:test";

import {Edit} from "@b9g/revise/edit.js";

import {Editor, type Host} from "../src/editor.ts";
import type {Anchor, Buffer, Dim, Plugin} from "../src/plugin.ts";
import check, {read} from "../src/plugins/check.ts";
import {git as gitPlugin} from "../src/plugins/git.ts";
import github from "../src/plugins/github.ts";
import {graph, log as logPlugin} from "../src/plugins/log.ts";

function editorWith(plugins: Record<string, Plugin>, files: Record<string, string> = {"a.txt": "one\ntwo\nthree\n"}, more: Partial<Host> = {}): Editor {
	const host: Host = {
		read: (path) => files[path],
		write: (path, text) => void (files[path] = text),
		exists: (path) => path in files,
		quit: () => {},
		cwd: () => "/p",
		...more,
	};
	const editor = new Editor(host);
	editor.setSize(80, 23);
	editor.plug(plugins);
	editor.open(Object.keys(files)[0]);
	return editor;
}

const shown = (editor: Editor): string[] =>
	editor.screenRows().filter((row) => row.line <= editor.last).map((row) =>
		row.between ? `| ${row.between.text}` : editor.lines[row.line].slice(row.from, row.to));

// A row of the log in a pane 80 across: the hash ends it at the pane's edge.
const logged = (lead: string, subject: string, end: string): string => lead + subject.padEnd(80 - lead.length - end.length) + end;

const settled = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

test("a plugin's commands run by name, complete, and can't take a name Dim has", () => {
	const said: string[] = [];
	const editor = editorWith({});
	const wrong = editor.plug({
		greeter: (dim) => ({
			commands: {
				hello: (arg) => dim.say(`Hello, ${arg || "world"}`),
				grep: () => void said.push("never"),
			},
		}),
	});
	assert.deepEqual(wrong, ["greeter: :grep is Dim's own, and stays so"]);
	editor.feedKeys(":hello there<CR>");
	assert.equal(editor.message?.text, "Hello, there");
	editor.feedKeys(":hel<Tab><CR>");
	assert.equal(editor.message?.text, "Hello, world");
	assert.deepEqual(said, []);
});

test("rows a plugin gives are drawn between lines, and the cursor steps over them", () => {
	const editor = editorWith({
		notes: () => ({
			rows: (buffer) => [{line: 1, below: [{text: `${buffer.lines[1]} has a note`}], above: [{text: "above two"}]}],
		}),
	});
	assert.deepEqual(shown(editor), ["one", "| above two", "two", "| two has a note", "three"]);
	assert.equal(editor.lineHeight(1), 3);
	editor.feedKeys("jj");
	assert.equal(editor.cursor.line, 2);
	editor.feedKeys("ggjdd");
	assert.deepEqual(shown(editor), ["one", "| above two", "three", "| three has a note"]);
});

test("a plugin's notes live on the buffer, and its rows are asked for again only when something changed", () => {
	let asked = 0;
	const editor = editorWith({
		counter: (dim) => ({
			commands: {
				pin() {
					dim.current().data.at = dim.current().anchor(1);
				},
			},
			rows(buffer) {
				asked++;
				const at = buffer.data.at as Anchor | undefined;
				return at && [{line: at.line, below: [{text: "here"}]}];
			},
		}),
		other: () => ({rows: (buffer) => (buffer.data.at ? [{line: 0, above: [{text: "never"}]}] : undefined)}),
	});
	editor.feedKeys(":pin<CR>");
	assert.deepEqual(shown(editor), ["one", "two", "| here", "three"]);
	const before = asked;
	shown(editor);
	editor.feedKeys("j");
	shown(editor);
	assert.equal(asked, before);
	// The line it marked keeps its note as lines come and go above it.
	editor.feedKeys("ggOzero<Esc>");
	assert.deepEqual(shown(editor), ["zero", "one", "two", "| here", "three"]);
	editor.feedKeys("ggdd");
	assert.deepEqual(shown(editor), ["one", "two", "| here", "three"]);
	editor.feedKeys("u");
	assert.deepEqual(shown(editor), ["zero", "one", "two", "| here", "three"]);
});

test("a buffer hands plugins its changes as edits, and takes edits back as one undo", () => {
	const seen: string[] = [];
	let dim!: Dim;
	let buffer!: Buffer;
	const editor = editorWith({
		watcher: (given) => {
			dim = given;
			return {
				changed: (_buffer, edit) => void seen.push(`${edit.deleted}>${edit.inserted}`),
				opened: (opened) => void (buffer = opened),
				saved: (saved) => void seen.push(`saved ${saved.path}`),
			};
		},
	});
	assert.equal(buffer.path, "/p/a.txt");
	const start = buffer.version;
	editor.feedKeys("xix<Esc>");
	assert.deepEqual(seen, ["o>", ">x"]);
	assert.equal(buffer.version, start + 2);
	assert.equal(buffer.since(start)?.apply("one\ntwo\nthree"), "xne\ntwo\nthree");
	assert.equal(buffer.since(start - 1), undefined);

	// An answer worked out against older text lands where that line is now.
	editor.feedKeys("ggOnew<Esc>");
	assert.equal(buffer.anchor(2, start).line, 3);

	const text = buffer.text();
	buffer.apply(Edit.builder(text).retain(text.length).insert("\nfour").build());
	assert.deepEqual(editor.lines, ["new", "xne", "two", "three", "four"]);
	editor.feedKeys("u");
	assert.deepEqual(editor.lines, ["new", "xne", "two", "three"]);

	editor.feedKeys(":w<CR>");
	assert.equal(seen.at(-1), "saved /p/a.txt");
	assert.equal(dim.buffers().length, 1);
});

test("a plugin that throws says so once and is left out, and the rest carry on", () => {
	let asked = 0;
	const plugins: Record<string, Plugin> = {
		broken: () => ({
			rows() {
				asked++;
				throw new Error("no rows today");
			},
		}),
		fine: () => ({rows: () => [{line: 0, below: [{text: "fine"}]}], status: () => "ok"}),
		worse: () => {
			throw new Error("won't start");
		},
	};
	const editor = editorWith({});
	assert.deepEqual(editor.plug(plugins), ["worse: won't start"]);
	assert.deepEqual(shown(editor), ["one", "| fine", "two", "three"]);
	assert.equal(editor.message?.text, "broken: no rows today");
	editor.feedKeys("x");
	shown(editor);
	assert.equal(asked, 1);
	assert.equal(editor.pluginStatus(), "ok");
});

test("the github plugin lists pull requests and shows a review's threads under their lines", async () => {
	const ran: string[] = [];
	const threads = {data: {repository: {pullRequest: {reviewThreads: {nodes: [
		{isResolved: false, isOutdated: false, path: "a.txt", line: 2, originalLine: 2, comments: {nodes: [
			{author: {login: "ada"}, body: "Why two?"},
			{author: {login: "brian"}, body: "It follows one."},
		]}},
		{isResolved: true, isOutdated: false, path: "a.txt", line: 1, originalLine: 1, comments: {nodes: [{author: {login: "ada"}, body: "Done"}]}},
	]}}}}};
	const editor = editorWith({github}, undefined, {
		async run(program, args) {
			ran.push([program, ...args.slice(0, 2)].join(" "));
			const output = program === "git" ? "/p\n"
				: args[1] === "list" ? JSON.stringify([{number: 12, title: "Add two", author: {login: "ada"}, isDraft: false, headRefName: "two", updatedAt: "2026-11-20T10:00:00Z", reviewDecision: "APPROVED"}])
				: args[1] === "checkout" ? ""
				: args[1] === "view" ? "12\n"
				: JSON.stringify(threads);
			return {output, ok: true};
		},
		list: () => [{name: "a.txt", directory: false}],
	});
	editor.feedKeys(":prs<CR>");
	await settled();
	assert.equal(editor.displayName, "[Pull requests]");
	assert.deepEqual(editor.lines, ["#12 Add two  ada, two, approved, 2026-11-20"]);
	editor.feedKeys("<CR>");
	await settled();
	assert.deepEqual(ran.splice(0), ["gh pr list", "gh pr view", "gh pr checkout", "git fetch --quiet", "git rev-parse --verify"]);
	editor.feedKeys("<C-o>");
	assert.equal(editor.displayName, "a.txt");

	editor.feedKeys(":threads<CR>");
	await settled();
	assert.deepEqual(ran, ["gh pr view", "git rev-parse --show-toplevel", "gh api graphql"]);
	assert.deepEqual(shown(editor), ["one", "two", "| │ ada", "| │ Why two?", "| │ brian", "| │ It follows one.", "three"]);
	assert.equal(editor.pluginStatus(), "#12");
	assert.equal(editor.treeFocused, true);

	editor.feedKeys(":threads all<CR>");
	await settled();
	assert.equal(shown(editor)[1], "| │ ada (resolved)");

	editor.feedKeys(":threads off<CR>");
	await settled();
	assert.deepEqual(shown(editor), ["one", "two", "three"]);
	assert.equal(editor.pluginStatus(), "");
});

test(":review with a number checks out that pull request and compares with its base", async () => {
	const ran: string[] = [];
	const reviewed: Array<string | undefined> = [];
	const source = {
		base: () => undefined,
		branch: () => "feature",
		status: () => new Map<string, string>(),
		stage: () => undefined,
		blame: () => "",
		run: () => ({output: "", ok: true}),
		review: (name?: string) => (reviewed.push(name), name),
		stopReview: () => {},
		reviewing: () => reviewed.at(-1)?.replace("origin/", ""),
	};
	const editor = editorWith({git: gitPlugin(source), github}, undefined, {
		async run(program, args) {
			ran.push([program, ...args.slice(0, 3)].join(" "));
			return {output: "main\n", ok: true};
		},
	});
	editor.feedKeys("x:review #12<CR>");
	await settled();
	assert.match(editor.message?.text ?? "", /Write or drop your changes/);
	assert.deepEqual(ran, []);

	editor.feedKeys("u:review #12<CR>");
	await settled();
	assert.deepEqual(ran, ["gh pr view 12", "gh pr checkout 12", "git fetch --quiet origin", "git rev-parse --verify --quiet"]);
	assert.deepEqual(reviewed, ["origin/main"]);
	assert.equal(editor.pluginStatus(), "main...feature");
});

test("a plugin's keys and motions run, a key that changes text repeats, and a motion works under an operator", () => {
	const editor = editorWith({
		mine: (dim) => ({
			keys: {
				"<C-g>x": (count) => dim.say(`x ${count ?? "none"}`),
				"gz": () => {
					const buffer = dim.current();
					buffer.apply(Edit.builder(buffer.text()).insert("!").retain(buffer.text().length).build());
				},
			},
			motions: {
				"]q": (buffer, from, count) => (from.line + count < buffer.lines.length ? {line: from.line + count} : undefined),
				"]w": (_buffer, from) => ({line: from.line, col: from.col + 2}),
			},
			signs: () => new Map([[1, "add" as const]]),
			marks: () => [[0, "strong", 0, 2]],
			file: (path) => (path.endsWith("a.txt") ? "new" : undefined),
		}),
	});
	editor.feedKeys("3<C-g>x");
	assert.equal(editor.message?.text, "x 3");
	editor.feedKeys("gz.");
	assert.equal(editor.lines[0], "!!one");
	editor.feedKeys("uu]q");
	assert.equal(editor.cursor.line, 1);
	editor.feedKeys("ggd]q");
	assert.deepEqual(editor.lines, ["three"]);
	editor.feedKeys("d]w");
	assert.deepEqual(editor.lines, ["ree"]);
	editor.feedKeys("g~~>><<");
	assert.deepEqual(editor.lines, ["REE"]);
	assert.equal(editor.sign(1), "add");
	assert.deepEqual(editor.marksOn(0), [["strong", 0, 2]]);
	assert.equal(editor.fileTone("/p/a.txt"), "new");
});

test("a plugin's notes show as a language server's do, and :check reads them from what a program prints", async () => {
	assert.deepEqual([...read("src/a.ts(3,7): error TS2322: Not a number.\nb.c:4:2: warning: unused\nb.c:9: wrong\nFound 3 errors.\n", "/p")], [
		["/p/src/a.ts", [{line: 2, col: 6, severity: "error", message: "TS2322: Not a number."}]],
		["/p/b.c", [{line: 3, col: 1, severity: "warning", message: "unused"}, {line: 8, col: 0, severity: "error", message: "wrong"}]],
	]);

	const ran: string[] = [];
	const editor = editorWith({check}, undefined, {
		async run(program, args) {
			ran.push([program, ...args].join(" "));
			return {output: "a.txt:2:1: error: no twos\nother.txt:1:1: warning: hm\n", ok: false};
		},
		list: () => [{name: "a.txt", directory: false}],
	});
	editor.setDiagnostics("a.txt", [{line: 0, col: 0, endLine: 0, endCol: 3, severity: "warning", message: "from the server"}]);
	assert.equal(editor.fileDiagnostics.length, 1);
	editor.feedKeys(":check lint .<CR>");
	await settled();
	assert.deepEqual(ran, ["sh -c lint . 2>&1"]);
	assert.equal(editor.message?.text, "2 found by lint .");
	assert.deepEqual(editor.fileDiagnostics.map((note) => note.message), ["from the server", "no twos"]);
	assert.equal(editor.fileDiagnostics, editor.fileDiagnostics);
	assert.deepEqual(editor.lineDiagnostics(1), [{line: 1, col: 0, endLine: 1, endCol: 1, severity: "error", message: "no twos"}]);
	assert.deepEqual(editor.tree?.finder?.matches.map((match) => match.item.label), ["1  warning: from the server", "2  error: no twos", "1  warning: hm"]);
	editor.feedKeys("<C-w>l]d");
	assert.equal(editor.cursor.line, 1);

	editor.feedKeys(":check off<CR>");
	await settled();
	assert.deepEqual(editor.fileDiagnostics.map((note) => note.message), ["from the server"]);
});

test("a plugin's words are offered beside a language server's", async () => {
	const editor = editorWith({
		words: () => ({
			complete: (_buffer, at, typed) => (at.line === 0 ? [{label: `${typed}ward`}, {label: "other"}] : undefined),
		}),
		late: () => ({
			complete: async (_buffer, _at, typed) => [{label: `${typed}wards`, insert: `${typed}wards!`}],
		}),
	}, {"a.txt": "on\n"});
	editor.feedKeys("A<C-x><C-o>");
	await settled();
	assert.equal(editor.lines[0], "onward");
	editor.feedKeys("<C-n>");
	assert.equal(editor.lines[0], "onwards!");
});

test("the log draws a line down the page for each line of history", () => {
	// A branch of two commits merged, beside a commit on another branch.
	assert.deepEqual(
		graph([
			{hash: "m", parents: ["a2", "b2"]},
			{hash: "x", parents: ["a1"]},
			{hash: "b2", parents: ["b1"]},
			{hash: "a2", parents: ["a1"]},
			{hash: "b1", parents: ["a1"]},
			{hash: "a1", parents: ["a0"]},
			{hash: "a0", parents: []},
		]),
		[
			"●─╮",
			"│ │ ●",
			"│ ● │",
			"● │ │",
			"│ ● │",
			"●─┴─╯",
			"●",
		],
	);
});

test(":log shows every branch's commits as a page, and Enter on one shows what it changed", () => {
	const ran: string[][] = [];
	const source = {
		run(args: string[]) {
			// With no main branch to measure against, the log is the branch's history.
			ran.push(args);
			return args[0] === "log"
				? {ok: true, output: ["bbbbbbbb\x00aaaaaaaa\x00bbbbbbb\x00HEAD -> main\x00Ann\x002026-11-24\x00Second", "aaaaaaaa\x00\x00aaaaaaa\x00\x00Bo\x002026-11-23\x00First"].join("\n")}
				: {ok: true, output: "commit aaaaaaaa\n\n    First\n"};
		},
	};
	const editor = editorWith({log: logPlugin(source)});
	editor.feedKeys("j<CR>");
	assert.equal(editor.cursor.line, 2);
	editor.feedKeys(":log<CR>");
	assert.deepEqual(ran[0].slice(-1), ["HEAD"]);
	assert.equal(editor.displayName, "[Log]");
	// Who made a commit is said only where it isn't who made most of them.
	// A branch's name has the line over its commit.
	assert.deepEqual(editor.lines, ["  main", logged("● Nov 24  ", "Second", "bbbbbbb"), logged("● Nov 23  ", "First", "Bo  aaaaaaa")]);
	assert.deepEqual(editor.marksOn(0), [["match", 2, 6]]);
	assert.deepEqual(editor.marksOn(1), [["lane-0", 0, 2], ["faint", 2, 8], ["faint", 73, 80]]);
	// It's a table: no line is wrapped or numbered.
	editor.feedKeys(":set number<CR>");
	assert.equal(editor.gutterWidth(), 0);
	assert.equal(editor.wraps, false);
	// A page is read, not written: nothing typed changes it.
	editor.feedKeys("xddiz<Esc>:s/Second/Third/<CR>u");
	assert.equal(editor.message?.text, "E21: [Log] can't be changed");
	assert.equal(editor.lines[0], "  main");
	assert.equal(editor.mode, "normal");
	assert.deepEqual(editor.marksOn(0).length, 1);
	editor.feedKeys("yyjj");
	assert.equal(editor.modified, false);
	editor.feedKeys("<CR>");
	assert.deepEqual(ran[1], ["show", "--stat", "--patch", "--first-parent", "aaaaaaaa"]);
	assert.equal(editor.displayName, "[Commit]");
	assert.equal(editor.lines[0], "commit aaaaaaaa");
	editor.feedKeys("<C-o>");
	assert.equal(editor.displayName, "[Log]");
	assert.equal(editor.cursor.line, 2);
	editor.feedKeys("<C-o>");
	assert.equal(editor.displayName, "a.txt");
	editor.feedKeys(":log main..<CR>");
	assert.deepEqual(ran[2].slice(-1), ["main.."]);
	assert.equal(editor.lines.length, 3);
});

test("the log is told from the branch in hand: its work, the main branch, then the other branches folded", () => {
	const row = (name: string, parent: string, refs = ""): string => [name, parent, name, refs, "Ann", "2026-11-24", `Subject ${name}`].join("\x00");
	// Six commits on this branch since it left the main one, which is
	// master on a remote that isn't origin, and two other branches.
	const mine = ["tip", "c5", "c4", "c3", "c2", "c1"].map((name, i, all) => row(name, all[i + 1] ?? "base", i === 0 ? "HEAD -> work" : ""));
	const others = [row("o2", "o1", "other"), row("o1", "old"), row("lone", "base", "single")];
	const asked: string[][] = [];
	const source = {
		main: () => "upstream/master",
		run(args: string[]) {
			asked.push(args);
			const output = args[0] === "rev-list" ? (args.includes("--count") ? "2" : "base\nold")
				: args.includes("--branches") ? others.join("\n")
				: args.includes("-n1") ? row("base", "old", "upstream/master")
				: args.includes("--not") ? mine.join("\n")
				: [...mine, row("base", "old", "upstream/master")].join("\n");
			return {ok: true, output};
		},
	};
	const editor = editorWith({log: logPlugin(source)});
	editor.feedKeys(":log<CR>");
	const logs = asked.filter((args) => args[0] === "log").map((args) => args.slice(args.findIndex((arg) => arg.startsWith("--format")) + 1));
	assert.deepEqual(logs, [["HEAD", "--not", "upstream/master"], ["--branches", "--not", "upstream/master", "HEAD"], ["-n1", "upstream/master"]]);
	assert.deepEqual(editor.lines, [
		"  work",
		logged("● Nov 24  ", "Subject tip", "tip"),
		logged("● Nov 24  ", "Subject c5", "c5"),
		logged("● Nov 24  ", "Subject c4", "c4"),
		logged("● Nov 24  ", "Subject c3", "c3"),
		logged("● Nov 24  ", "Subject c2", "c2"),
		logged("● Nov 24  ", "Subject c1", "c1"),
		// The main branch, joined to the branch that left it there.
		"│ upstream/master  2 commits ahead of this branch",
		logged("◆ Nov 24  ", "Subject base", "base"),
		"",
		"  other",
		logged("● Nov 24  ", "Subject o2", "o2"),
		logged("● Nov 24  ", "Subject o1", "o1"),
		"",
		"  single",
		logged("● Nov 24  ", "Subject lone", "lone"),
	]);
	// A long run shows its first and last commits, and another branch only
	// its newest; a bar stands for the rest of each.
	assert.deepEqual(editor.folds.list.map((fold) => [fold.from, fold.to, fold.closed]), [[1, 5, true], [11, 12, true]]);
	assert.deepEqual(editor.foldBar(2), {count: "┆ ⋯ 4 more commits", scope: ""});
	assert.deepEqual(editor.foldBar(12), {count: "┆ ⋯ 1 more commit", scope: ""});
	// On the bar, Enter opens the run, as zo and l do.
	editor.feedKeys("jj<CR>");
	assert.equal(editor.displayName, "[Log]");
	assert.deepEqual(editor.folds.list.map((fold) => fold.closed), [false, true]);
	editor.feedKeys("zcl");
	assert.deepEqual(editor.folds.list.map((fold) => fold.closed), [false, true]);
	// Asked for something, the log is what git lists for it.
	editor.feedKeys(":log --all<CR>");
	assert.deepEqual(editor.lines.slice(-2), ["│ upstream/master", logged("◆ Nov 24  ", "Subject base", "base")]);
});

test("a review folds away what hasn't changed, and what's opened stays open as the text changes", () => {
	const lines = Array.from({length: 30}, (_, i) => `line ${i}`);
	const before = lines.map((line, i) => (i === 15 ? "as it was" : line));
	let reviewing: string | undefined = "main";
	const source = {
		base: (path: string) => (path.endsWith("a.txt") ? `${before.join("\n")}\n` : `${lines.join("\n")}\n`),
		branch: () => "feature",
		status: () => new Map<string, string>(),
		stage: () => undefined,
		blame: () => "",
		run: () => ({output: "", ok: true}),
		review: (name?: string) => (reviewing = name ?? "main"),
		stopReview: () => void (reviewing = undefined),
		reviewing: () => reviewing,
	};
	const text = `${lines.join("\n")}\n`;
	const editor = editorWith({git: gitPlugin(source)}, {"a.txt": text, "same.txt": text});
	const closed = (): Array<[number, number]> => editor.folds.list.filter((fold) => fold.closed).map((fold) => [fold.from, fold.to]);

	// Three lines stay on each side of the change; a fold's first line shows,
	// and a bar stands for the rest.
	editor.feedKeys("<Esc>");
	assert.deepEqual(closed(), [[0, 11], [18, 29]]);
	assert.deepEqual(editor.foldBar(1), {count: "⋯ 11 lines", scope: ""});
	// What the branch deleted shows in place, without :diff being asked for.
	editor.feedKeys("16G");
	assert.equal(shown(editor).includes("| as it was"), true);
	editor.feedKeys("gg");

	// A change inside an opened fold divides it, and the parts stay open.
	editor.feedKeys("zo5Gx");
	assert.deepEqual(editor.folds.list.map((fold) => [fold.from, fold.to, fold.closed]), [[7, 11, false], [18, 29, true]]);

	editor.feedKeys("<C-g>f");
	assert.equal(editor.folds.hasClosed, false);
	// Folding again shuts every stretch, the opened ones too.
	editor.feedKeys("<C-g>f");
	assert.deepEqual(closed(), [[7, 11], [18, 29]]);

	// A file the branch didn't change is read whole.
	editor.feedKeys(":w<CR>:e same.txt<CR>");
	assert.equal(editor.folds.hasClosed, false);

	editor.feedKeys(":e a.txt<CR>:review off<CR>");
	assert.equal(editor.folds.hasClosed, false);
});

test("the files a review changed read as one scroll: each shows under the last, and keys cross between them", () => {
	const lines = Array.from({length: 30}, (_, i) => `line ${i}`);
	const before = lines.map((line, i) => (i === 15 ? "as it was" : line));
	const source = {
		base: (path: string) => (path.endsWith("a.txt") ? `${before.join("\n")}\n` : undefined),
		branch: () => "feature",
		status: () => new Map([["b.txt", "A "], ["a.txt", " M"], ["gone.txt", " D"]]),
		stage: () => undefined,
		blame: () => "",
		run: () => ({output: "", ok: true}),
		review: () => "main",
		stopReview: () => {},
		reviewing: () => "main",
	};
	const editor = editorWith({git: gitPlugin(source)}, {"a.txt": `${lines.join("\n")}\n`, "b.txt": "one\ntwo\nthree\n", "other.txt": "x\n"});
	assert.deepEqual(editor.series, ["a.txt", "b.txt"]);

	// The first file is 11 rows folded, and the next starts under its name.
	editor.feedKeys("<Esc>");
	const glimpsed = (): unknown => {
		const {above, below} = editor.neighbours();
		return [above, below].map((parts) => parts.map(({path, top, rows, named}) => [path, top, rows, named]));
	};
	assert.deepEqual(glimpsed(), [[], [["b.txt", 0, 3, true]]]);
	assert.equal(editor.lead, 0);

	// Past the end is the next file, which stays where it was on the pane.
	editor.feedKeys("Gj");
	assert.equal(editor.filename, "b.txt");
	assert.deepEqual(editor.cursor, {line: 0, col: 0});
	assert.equal(editor.lead, 12);
	assert.equal(editor.height, 11);
	assert.deepEqual(glimpsed(), [[["a.txt", 0, 11, false]], []]);

	// And back: the first file's last row, with the second still under it.
	editor.feedKeys("k");
	assert.equal(editor.filename, "a.txt");
	assert.equal(editor.cursor.line, 19);
	assert.equal(editor.lead, 0);
	assert.deepEqual(glimpsed(), [[], [["b.txt", 0, 3, true]]]);

	// ]f starts the next file at the top of the pane, under its name, and
	// scrolling up from there brings back the end of the one before.
	editor.feedKeys("]f");
	assert.equal(editor.filename, "b.txt");
	assert.equal(editor.lead, 1);
	editor.feedKeys("3<C-y>");
	assert.equal(editor.lead, 4);
	assert.deepEqual(glimpsed(), [[["a.txt", 17, 3, false]], []]);
	editor.feedKeys("4<C-e>");
	assert.equal(editor.lead, 0);
	editor.feedKeys("[f");
	assert.equal(editor.filename, "a.txt");
	assert.deepEqual(editor.cursor, {line: 0, col: 0});

	// A file that's no part of the review is alone in its pane.
	editor.feedKeys(":e other.txt<CR>");
	assert.deepEqual(glimpsed(), [[], []]);
	editor.feedKeys("j");
	assert.equal(editor.filename, "other.txt");
});
