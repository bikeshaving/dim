import assert from "node:assert/strict";
import {test} from "node:test";

import {Edit} from "@b9g/revise/edit.js";

import {Editor, type Host} from "../src/editor.ts";
import * as Folding from "../src/folding.ts";
import * as Language from "../src/language.ts";
import * as Plugging from "../src/plugging.ts";
import type {Anchor, Buffer, Dim, Plugin} from "../src/plugin.ts";
import check, {read} from "../src/plugins/check.ts";
import {git as gitPlugin} from "../src/plugins/git.ts";
import github from "../src/plugins/github.ts";
import {graph, log as logPlugin} from "../src/plugins/log.ts";
import * as Screen from "../src/screen.ts";

function editorWith(
	plugins: Record<string, Plugin>,
	files: Record<string, string> = {"a.txt": "one\ntwo\nthree\n"},
	more: Partial<Host> = {},
): Editor {
	const host: Host = {
		read: (path) => files[path],
		write(path, text) {
			files[path] = text;
		},
		exists: (path) => path in files,
		quit: () => {},
		cwd: () => "/p",
		...more,
	};
	const editor = new Editor(host);
	Screen.setSize(editor, 80, 23);
	Plugging.plug(editor, plugins);
	editor.open(Object.keys(files)[0]);
	return editor;
}

const shown = (editor: Editor): string[] =>
	Screen.screenRows(editor)
		.filter((row) => row.line <= editor.buffer.last)
		.map((row) =>
			row.between
				? `| ${row.between.text}`
				: editor.buffer.lines[row.line].slice(row.from, row.to));

// A row of the log in a pane 80 across: the hash ends it at the pane's edge.
const logged = (lead: string, subject: string, end: string): string => lead +
	subject.padEnd(80 - lead.length - end.length) +
	end;

const settled = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

test("a plugin's commands run by name, complete, and can't take a name Dim has", () => {
	const said: string[] = [];
	const editor = editorWith({});
	const wrong = Plugging.plug(editor, {
		greeter: (dim) => ({
			commands: {
				hello: (arg) => dim.say(`Hello, ${arg || "world"}`),
				grep() {
					said.push("never");
				},
			},
		}),
	});
	assert.deepEqual(wrong, ["greeter: :grep is Dim's own, and stays so"]);
	editor.feedKeys(":hello there<CR>");
	assert.equal(editor.ui.message?.text, "Hello, there");
	editor.feedKeys(":hel<Tab><CR>");
	assert.equal(editor.ui.message?.text, "Hello, world");
	assert.deepEqual(said, []);
});

test("rows a plugin gives are drawn between lines, and the cursor steps over them", () => {
	const editor = editorWith({
		notes: () => ({
			rows: (buffer) => [
				{
					line: 1,
					below: [{text: `${buffer.lines[1]} has a note`}],
					above: [{text: "above two"}],
				},
			],
		}),
	});
	assert.deepEqual(shown(editor), [
		"one",
		"| above two",
		"two",
		"| two has a note",
		"three",
	]);
	assert.equal(Screen.lineHeight(editor, 1), 3);
	editor.feedKeys("jj");
	assert.equal(editor.window.cursor.line, 2);
	editor.feedKeys("ggjdd");
	assert.deepEqual(shown(editor), [
		"one",
		"| above two",
		"three",
		"| three has a note",
	]);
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
		other: () => ({
			rows: (buffer) =>
				(buffer.data.at ? [{line: 0, above: [{text: "never"}]}] : undefined),
		}),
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
				changed(_buffer, edit) {
					seen.push(`${edit.deleted}>${edit.inserted}`);
				},
				opened(opened) {
					buffer = opened;
				},
				saved(saved) {
					seen.push(`saved ${saved.path}`);
				},
			};
		},
	});
	assert.equal(buffer.path, "/p/a.txt");
	const start = buffer.version;
	editor.feedKeys("xix<Esc>");
	assert.deepEqual(seen, ["o>", ">x"]);
	assert.equal(buffer.version, start + 2);
	assert.equal(
		buffer.since(start)?.apply("one\ntwo\nthree"),
		"xne\ntwo\nthree",
	);
	assert.equal(buffer.since(start - 1), undefined);

	// An answer worked out against older text lands where that line is now.
	editor.feedKeys("ggOnew<Esc>");
	assert.equal(buffer.anchor(2, start).line, 3);

	const text = buffer.text();
	buffer.apply(Edit.builder(text).retain(text.length).insert("\nfour").build());
	assert.deepEqual(editor.buffer.lines, ["new", "xne", "two", "three", "four"]);
	editor.feedKeys("u");
	assert.deepEqual(editor.buffer.lines, ["new", "xne", "two", "three"]);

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
		fine: () => ({
			rows: () => [{line: 0, below: [{text: "fine"}]}],
			status: () => "ok",
		}),
		worse: () => {
			throw new Error("won't start");
		},
	};
	const editor = editorWith({});
	assert.deepEqual(Plugging.plug(editor, plugins), ["worse: won't start"]);
	assert.deepEqual(shown(editor), ["one", "| fine", "two", "three"]);
	assert.equal(editor.ui.message?.text, "broken: no rows today");
	editor.feedKeys("x");
	shown(editor);
	assert.equal(asked, 1);
	assert.equal(Plugging.pluginStatus(editor), "ok");
});

test("the github plugin lists pull requests and shows a review's threads under their lines", async () => {
	const ran: string[] = [];
	const threads = {
		data: {
			repository: {
				pullRequest: {
					reviewThreads: {
						nodes: [
							{
								isResolved: false,
								isOutdated: false,
								path: "a.txt",
								line: 2,
								originalLine: 2,
								comments: {
									nodes: [
										{author: {login: "ada"}, body: "Why two?"},
										{author: {login: "brian"}, body: "It follows one."},
									],
								},
							},
							{
								isResolved: true,
								isOutdated: false,
								path: "a.txt",
								line: 1,
								originalLine: 1,
								comments: {nodes: [{author: {login: "ada"}, body: "Done"}]},
							},
						],
					},
				},
			},
		},
	};
	const editor = editorWith(
		{github},
		undefined,
		{
			async run(program, args) {
				ran.push([program, ...args.slice(0, 2)].join(" "));
				const output = program === "git"
					? "/p\n"
					: args[1] === "list"
? JSON.stringify([
	{
		number: 12,
		title: "Add two",
		author: {login: "ada"},
		isDraft: false,
		headRefName: "two",
		updatedAt: "2026-11-20T10:00:00Z",
		reviewDecision: "APPROVED",
	},
])
					: args[1] === "checkout"
? ""
					: args[1] === "view" ? "12\n" : JSON.stringify(threads);
				return {output, ok: true};
			},
			list: () => [{name: "a.txt", directory: false}],
		},
	);
	editor.feedKeys(":prs<CR>");
	await settled();
	assert.equal(editor.buffer.displayName, "[Pull requests]");
	assert.deepEqual(editor.buffer.lines, [
		"#12 Add two  ada, two, approved, 2026-11-20",
	]);
	editor.feedKeys("<CR>");
	await settled();
	assert.deepEqual(ran.splice(0), [
		"gh pr list",
		"gh pr view",
		"gh pr checkout",
		"git fetch --quiet",
		"git rev-parse --verify",
	]);
	editor.feedKeys("<C-o>");
	assert.equal(editor.buffer.displayName, "a.txt");

	editor.feedKeys(":threads<CR>");
	await settled();
	assert.deepEqual(ran, [
		"gh pr view",
		"git rev-parse --show-toplevel",
		"gh api graphql",
	]);
	assert.deepEqual(shown(editor), [
		"one",
		"two",
		"| │ ada",
		"| │ Why two?",
		"| │ brian",
		"| │ It follows one.",
		"three",
	]);
	assert.equal(Plugging.pluginStatus(editor), "#12");
	assert.equal(editor.treeFocused, true);

	editor.feedKeys(":threads all<CR>");
	await settled();
	assert.equal(shown(editor)[1], "| │ ada (resolved)");

	editor.feedKeys(":threads off<CR>");
	await settled();
	assert.deepEqual(shown(editor), ["one", "two", "three"]);
	assert.equal(Plugging.pluginStatus(editor), "");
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
		fork(name?: string) {
			reviewed.push(name);
			return {name: name ?? "main", commit: "abc"};
		},
	};
	const editor = editorWith(
		{git: gitPlugin(source), github},
		undefined,
		{
			async run(program, args) {
				ran.push([program, ...args.slice(0, 3)].join(" "));
				return {output: "main\n", ok: true};
			},
		},
	);
	editor.feedKeys("x:review #12<CR>");
	await settled();
	assert.match(editor.ui.message?.text ?? "", /Save or discard your changes/);
	assert.deepEqual(ran, []);

	editor.feedKeys("u:review #12<CR>");
	await settled();
	assert.deepEqual(ran, [
		"gh pr view 12",
		"gh pr checkout 12",
		"git fetch --quiet origin",
		"git rev-parse --verify --quiet",
	]);
	assert.deepEqual(reviewed, ["origin/main"]);
});

test("a plugin's keys and motions run, a key that changes text repeats, and a motion works under an operator", () => {
	const editor = editorWith({
		mine: (dim) => ({
			keys: {
				"<C-g>x": (count) => dim.say(`x ${count ?? "none"}`),
				gz: () => {
					const buffer = dim.current();
					buffer.apply(
						Edit.builder(buffer.text())
							.insert("!")
							.retain(buffer.text().length)
							.build(),
					);
				},
			},
			motions: {
				"]q": (buffer, from, count) =>
					(from.line + count < buffer.lines.length
						? {line: from.line + count}
						: undefined),
				"]w": (_buffer, from) => ({line: from.line, col: from.col + 2}),
			},
			signs: () => new Map([[1, "add" as const]]),
			marks: () => [[0, "strong", 0, 2]],
			file: (path) => (path.endsWith("a.txt") ? "new" : undefined),
		}),
	});
	editor.feedKeys("3<C-g>x");
	assert.equal(editor.ui.message?.text, "x 3");
	editor.feedKeys("gz.");
	assert.equal(editor.buffer.lines[0], "!!one");
	editor.feedKeys("uu]q");
	assert.equal(editor.window.cursor.line, 1);
	editor.feedKeys("ggd]q");
	assert.deepEqual(editor.buffer.lines, ["three"]);
	editor.feedKeys("d]w");
	assert.deepEqual(editor.buffer.lines, ["ree"]);
	editor.feedKeys("g~~>><<");
	assert.deepEqual(editor.buffer.lines, ["REE"]);
	assert.equal(Plugging.sign(editor, 1), "add");
	assert.deepEqual(Plugging.marksOn(editor, 0), [["strong", 0, 2]]);
	assert.equal(Plugging.fileTone(editor, "/p/a.txt"), "new");
});

test("a plugin's notes show as a language server's do, and :check reads them from what a program prints", async () => {
	assert.deepEqual(
		[
			...read(
				"src/a.ts(3,7): error TS2322: Not a number.\nb.c:4:2: warning: unused\nb.c:9: wrong\nFound 3 errors.\n",
				"/p",
			),
		],
		[
			[
				"/p/src/a.ts",
				[
					{
						line: 2,
						col: 6,
						severity: "error",
						message: "TS2322: Not a number.",
					},
				],
			],
			[
				"/p/b.c",
				[
					{line: 3, col: 1, severity: "warning", message: "unused"},
					{line: 8, col: 0, severity: "error", message: "wrong"},
				],
			],
		],
	);

	const ran: string[] = [];
	const editor = editorWith(
		{check},
		undefined,
		{
			async run(program, args) {
				ran.push([program, ...args].join(" "));
				return {
					output: "a.txt:2:1: error: no twos\nother.txt:1:1: warning: hm\n",
					ok: false,
				};
			},
			list: () => [{name: "a.txt", directory: false}],
		},
	);
	Language.setDiagnostics(editor, "a.txt", [
		{
			line: 0,
			col: 0,
			endLine: 0,
			endCol: 3,
			severity: "warning",
			message: "from the server",
		},
	]);
	assert.equal(editor.fileDiagnostics.length, 1);
	editor.feedKeys(":check lint .<CR>");
	await settled();
	assert.deepEqual(ran, ["sh -c lint . 2>&1"]);
	assert.equal(editor.ui.message?.text, "2 found by lint .");
	assert.deepEqual(editor.fileDiagnostics.map((note) => note.message), [
		"from the server",
		"no twos",
	]);
	assert.equal(editor.fileDiagnostics, editor.fileDiagnostics);
	assert.deepEqual(Language.lineDiagnostics(editor, 1), [
		{
			line: 1,
			col: 0,
			endLine: 1,
			endCol: 1,
			severity: "error",
			message: "no twos",
		},
	]);
	assert.deepEqual(
		editor.sidebar.tree!.finder?.matches.map((match) => match.item.label),
		["1  warning: from the server", "2  error: no twos", "1  warning: hm"],
	);
	editor.feedKeys("<C-w>l]d");
	assert.equal(editor.window.cursor.line, 1);

	editor.feedKeys(":check off<CR>");
	await settled();
	assert.deepEqual(editor.fileDiagnostics.map((note) => note.message), [
		"from the server",
	]);
});

test("a plugin's words are offered beside a language server's", async () => {
	const editor = editorWith(
		{
			words: () => ({
				complete: (_buffer, at, typed) =>
					(at.line === 0
						? [{label: `${typed}ward`}, {label: "other"}]
						: undefined),
			}),
			late: () => ({
				complete: async (_buffer, _at, typed) => [
					{label: `${typed}wards`, insert: `${typed}wards!`},
				],
			}),
		},
		{"a.txt": "on\n"},
	);
	editor.feedKeys("A<C-x><C-o>");
	await settled();
	assert.equal(editor.buffer.lines[0], "onward");
	editor.feedKeys("<C-n>");
	assert.equal(editor.buffer.lines[0], "onwards!");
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
		["●─╮", "│ │ ●", "│ ● │", "● │ │", "│ ● │", "●─┴─╯", "●"],
	);
});

test(":log shows every branch's commits as a page, and Enter on one shows what it changed", () => {
	const ran: string[][] = [];
	const source = {
		run(args: string[]) {
			// With no main branch to measure against, the log is the branch's history.
			ran.push(args);
			return args[0] === "log"
				? {
					ok: true,
					output: [
						"bbbbbbbb\x00aaaaaaaa\x00bbbbbbb\x00HEAD -> main\x00Ann\x002026-11-24\x00Second",
						"aaaaaaaa\x00\x00aaaaaaa\x00\x00Bo\x002026-11-23\x00First",
					].join("\n"),
				}
				: {ok: true, output: "commit aaaaaaaa\n\n    First\n"};
		},
	};
	// What a commit changed is the git plugin's to show.
	const shown: string[] = [];
	const editor = editorWith({
		log: logPlugin(source),
		git: () => ({
			commands: {
				show(arg) {
					shown.push(arg);
				},
			},
		}),
	});
	editor.feedKeys("j<CR>");
	assert.equal(editor.window.cursor.line, 2);
	editor.feedKeys(":log<CR>");
	assert.deepEqual(ran[0].slice(-1), ["HEAD"]);
	assert.equal(editor.buffer.displayName, "[Log]");
	// Who made a commit is said only where it isn't who made most of them.
	// A branch's name has the line over its commit.
	assert.deepEqual(editor.buffer.lines, [
		"  main",
		logged("● Nov 24  ", "Second", "bbbbbbb"),
		logged("● Nov 23  ", "First", "Bo  aaaaaaa"),
	]);
	assert.deepEqual(Plugging.marksOn(editor, 0), [["match", 2, 6]]);
	assert.deepEqual(Plugging.marksOn(editor, 1), [
		["lane-0", 0, 2],
		["faint", 2, 8],
		["faint", 73, 80],
	]);
	// It's a table: no line is wrapped or numbered.
	editor.feedKeys(":set number<CR>");
	assert.equal(Screen.gutterWidth(editor), 0);
	assert.equal(editor.wraps, false);
	// A page is read, not written: nothing typed changes it.
	editor.feedKeys("xddiz<Esc>:s/Second/Third/<CR>u");
	assert.equal(editor.ui.message?.text, "E21: [Log] can't be changed");
	assert.equal(editor.buffer.lines[0], "  main");
	assert.equal(editor.mode, "normal");
	assert.deepEqual(Plugging.marksOn(editor, 0).length, 1);
	editor.feedKeys("yyjj");
	assert.equal(editor.buffer.modified, false);
	editor.feedKeys("<CR>");
	assert.deepEqual(shown, ["aaaaaaaa"]);
	editor.feedKeys("<C-o>");
	assert.equal(editor.buffer.displayName, "a.txt");
	editor.feedKeys(":log main..<CR>");
	assert.deepEqual(ran[1].slice(-1), ["main.."]);
	assert.equal(editor.buffer.lines.length, 3);
});

test("asked for something, the log is what git lists for it, drawn as a graph with long runs folded", () => {
	const row = (name: string, parent: string, refs = ""): string =>
		[name, parent, name, refs, "Ann", "2026-11-24", `Subject ${name}`].join(
			"\x00",
		);
	const names = ["tip", "c5", "c4", "c3", "c2", "c1", "base"];
	const rows = names.map((name, i) =>
		row(
			name,
			names[i + 1] ?? "old",
			i === 0 ? "HEAD -> work" : name === "base" ? "upstream/master" : "",
		));
	const source = {
		main: () => "upstream/master",
		run: (args: string[]) => ({
			ok: true,
			output: args[0] === "rev-list" ? "base\nold" : rows.join("\n"),
		}),
	};
	const editor = editorWith({log: logPlugin(source)});
	editor.feedKeys(":log --all<CR>");
	assert.deepEqual(editor.buffer.lines.slice(0, 2), [
		"  work",
		logged("● Nov 24  ", "Subject tip", "tip"),
	]);
	// What's on the main branch has a mark of its own.
	assert.deepEqual(editor.buffer.lines.slice(-2), [
		"│ upstream/master",
		logged("◆ Nov 24  ", "Subject base", "base"),
	]);
	// A long run shows its first and last commits, and a bar stands for the rest.
	assert.deepEqual(
		editor.buffer.folds.list.map((fold) => [fold.from, fold.to, fold.closed]),
		[[1, 5, true]],
	);
	assert.deepEqual(Folding.foldBar(editor, 2), {
		count: "┆ ⋯ 4 more commits",
		scope: "",
	});
	// On the bar, Enter opens the run, as zo and l do.
	editor.feedKeys("jj<CR>");
	assert.equal(editor.buffer.displayName, "[Log]");
	assert.equal(editor.buffer.folds.hasClosed, false);
	editor.feedKeys("zcl");
	assert.equal(editor.buffer.folds.hasClosed, false);
});

test(":diff hide hides what hasn't changed, and the cursor shows what it comes to", () => {
	const lines = Array.from({length: 30}, (_, i) => `line ${i}`);
	const before = lines.map((line, i) => (i === 15 ? "as it was" : line));
	const source = {
		base: (path: string) =>
			(path.endsWith("a.txt")
				? `${before.join("\n")}\n`
				: `${lines.join("\n")}\n`),
		branch: () => "feature",
		status: () => new Map<string, string>(),
		stage: () => undefined,
		blame: () => "",
		run: () => ({output: "", ok: true}),
	};
	const text = `${lines.join("\n")}\n`;
	const editor = editorWith(
		{git: gitPlugin(source)},
		{"a.txt": text, "same.txt": text},
	);
	const hidden = (): Array<[number, number]> =>
		editor.buffer.folds.hiding.map((fold) => [fold.from, fold.to]);

	// Three lines stay on each side of the change, and the file's first
	// line. A bar stands for the rest.
	editor.feedKeys(":diff<CR>:diff hide<CR>");
	assert.deepEqual(hidden(), [[1, 11], [19, 29]]);
	assert.deepEqual(Folding.foldBar(
		editor,
		1,
	), {count: "⋯ 11 lines", scope: ""});
	// What was deleted shows in place.
	editor.feedKeys("16G");
	assert.equal(shown(editor).includes("| as it was"), true);

	// The cursor walks into hidden lines, and they show: those it's on
	// and three past it.
	editor.feedKeys("ggj");
	assert.equal(editor.window.cursor.line, 1);
	assert.deepEqual(hidden(), [[5, 11], [19, 29]]);
	// From below as from above.
	editor.feedKeys("13G2k");
	assert.equal(editor.window.cursor.line, 10);
	assert.deepEqual(hidden(), [[19, 29]]);
	// They aren't a fold: what's done beside them isn't done to them.
	editor.feedKeys("19Gdj");
	assert.equal(editor.buffer.lines.length, 28);
	editor.feedKeys("u");
	editor.feedKeys("3dd");
	assert.equal(editor.buffer.lines.length, 27);
	editor.feedKeys("u");
	// And the code's own folds aren't theirs to open or shut.
	editor.feedKeys("zR");
	assert.equal(editor.buffer.folds.hiding.length > 0, true);

	// What changes is shown, and what's shown stays shown.
	editor.feedKeys("3Gx");
	assert.deepEqual(hidden(), [[19, 29]]);
	editor.feedKeys(":diff all<CR>");
	assert.equal(editor.buffer.folds.hasClosed, false);
	// Hidden again, all of it is, but for what's about the cursor.
	editor.feedKeys(":diff hide<CR>");
	assert.deepEqual(hidden(), [[6, 11], [19, 29]]);

	// A file that hasn't changed is read whole.
	editor.feedKeys(":w<CR>:e same.txt<CR>");
	assert.equal(editor.buffer.folds.hasClosed, false);
});

test(":review lists the files the branch changed, and they show their changes until the list goes", () => {
	const lines = Array.from({length: 30}, (_, i) => `line ${i}`);
	const before = lines.map((line, i) => (i === 15 ? "as it was" : line));
	const text = `${lines.join("\n")}\n`;
	const source = {
		base: (path: string, commit?: string) =>
			(commit === "abc" && path.endsWith("a.txt")
				? `${before.join("\n")}\n`
				: path.endsWith("b.txt") ? undefined : text),
		branch: () => "feature",
		status: (commit?: string) =>
			new Map<string, string>(
				commit
					? [["/p/a.txt", " M"], ["/p/b.txt", "??"], ["/p/gone.txt", " D"]]
					: [],
			),
		stage: () => undefined,
		blame: () => "",
		run: () => ({output: "", ok: true}),
		fork(name?: string) {
			if (name === "nowhere") {
				throw new Error("Can't compare with nowhere");
			}
			return {name: name ?? "main", commit: "abc"};
		},
	};
	const editor = editorWith(
		{git: gitPlugin(source)},
		{"a.txt": text, "b.txt": "one\ntwo\n"},
	);
	const closed = (): Array<[number, number]> =>
		editor.buffer.folds.hiding.map((fold) => [fold.from, fold.to]);
	editor.feedKeys(":review nowhere<CR>");
	assert.equal(editor.ui.message?.text, "Can't compare with nowhere");
	assert.deepEqual(closed(), []);
	assert.equal(Plugging.pluginStatus(editor), "feature");

	// The changed files are listed in the tree, which says how to leave.
	editor.feedKeys(":review<CR>");
	const tree = editor.sidebar.tree!;
	assert.equal(tree.name, "review");
	assert.equal(editor.layout.focus, "tree");
	assert.equal(
		editor.ui.message?.text,
		"Review vs main: 3 files changed. q to end",
	);
	assert.deepEqual(
		tree.rows.flatMap((row) => (row.kind === "node" ? [row.node.name] : [])),
		["a.txt", "b.txt"],
	);

	// A file is the file itself, compared with where the branch left the
	// other: what didn't change is folded away, and what was deleted shows.
	editor.feedKeys("<CR>");
	assert.equal(editor.layout.focus, "editor");
	assert.equal(editor.buffer.filename, "a.txt");
	assert.equal(Plugging.pluginStatus(editor), "review vs main");
	assert.deepEqual(closed(), [[1, 11], [19, 29]]);
	editor.feedKeys("16G");
	assert.equal(shown(editor).includes("| as it was"), true);
	editor.feedKeys(":stage<CR>");
	assert.match(editor.ui.message?.text ?? "", /Can't stage during a review/);
	// The list stays, and a new file is new in every line.
	editor.feedKeys("<C-w>hj<CR>");
	assert.equal(editor.buffer.filename, "b.txt");
	assert.equal(Plugging.sign(editor, 0), "add");

	// q in the list ends the review, and files are as they were.
	editor.feedKeys(":e a.txt<CR><C-w>hq");
	assert.equal(tree.finder, undefined);
	assert.equal(Plugging.pluginStatus(editor), "feature");
	editor.feedKeys("<C-w>l");
	assert.deepEqual(closed(), []);
	assert.equal(shown(editor).includes("| as it was"), false);

	// Hiding the tree leaves the review on, and its list is there when
	// the tree comes back.
	editor.feedKeys(":review<CR>k<CR>");
	assert.equal(editor.buffer.filename, "a.txt");
	assert.deepEqual(closed(), [[1, 11], [19, 29]]);
	tree.closed.add("/p/sub");
	tree.cursor = 3;
	editor.feedKeys(":treetoggle<CR>");
	assert.equal(editor.sidebar.open, false);
	assert.equal(Plugging.pluginStatus(editor), "review vs main");
	assert.deepEqual(closed(), [[1, 11], [19, 29]]);
	editor.feedKeys(":treetoggle<CR>");
	assert.equal(tree.name, "review");
	// And as it was: the folders that were shut, and the cursor.
	assert.equal(tree.closed.has("/p/sub"), true);
	assert.equal(tree.cursor, 3);
	// Another list borrows the tree, and gives it back when it closes.
	editor.feedKeys(":changes<CR>");
	assert.equal(tree.name, "changes");
	editor.feedKeys("<Esc>");
	assert.equal(tree.name, "review");
	assert.equal(Plugging.pluginStatus(editor), "review vs main");
	// Esc on the review's own list leaves it be; :review off ends it.
	editor.feedKeys("<Esc>");
	assert.equal(tree.name, "review");
	editor.feedKeys("<C-w>lggj");
	assert.deepEqual(closed(), [[5, 11], [19, 29]]);
	editor.feedKeys(":review off<CR>");
	assert.equal(tree.finder, undefined);
	assert.deepEqual(closed(), []);

	// Started again, the review is as it was left: what was shown isn't
	// hidden again.
	editor.feedKeys(":review<CR>");
	assert.deepEqual(closed(), [[5, 11], [19, 29]]);
	assert.equal(tree.name, "review");
	assert.equal(tree.closed.has("/p/sub"), true);
	assert.equal(tree.cursor, 3);
});

test("zJ and zK show a part of what a review hides, and zX hides it again", () => {
	const lines = Array.from({length: 100}, (_, i) => `line ${i}`);
	const before = lines.map((line, i) => (i === 50 ? "as it was" : line));
	const text = `${lines.join("\n")}\n`;
	const source = {
		base: (_path: string, commit?: string) =>
			(commit ? `${before.join("\n")}\n` : text),
		branch: () => "feature",
		status: (commit?: string) =>
			new Map<string, string>(commit ? [["/p/a.txt", " M"]] : []),
		stage: () => undefined,
		blame: () => "",
		run: () => ({output: "", ok: true}),
		fork: () => ({name: "main", commit: "abc"}),
	};
	const editor = editorWith({git: gitPlugin(source)}, {"a.txt": text});
	const shut = (): Array<[number, number]> =>
		editor.buffer.folds.hiding.map((fold) => [fold.from, fold.to]);
	editor.feedKeys(":review<CR><CR>");
	assert.deepEqual(shut(), [[1, 46], [54, 99]]);
	// The view scrolls over hidden lines as one row, and shows none of them.
	editor.feedKeys("<C-e><C-e><C-e>");
	assert.equal(editor.window.top, 48);
	assert.equal(editor.window.cursor.line, 52);
	assert.deepEqual(shut(), [[1, 46], [54, 99]]);

	// From a change, more of what's under it and of what's over it.
	editor.feedKeys("51G5zJ");
	assert.deepEqual(shut(), [[1, 46], [59, 99]]);
	editor.feedKeys("10zK");
	assert.deepEqual(shut(), [[1, 36], [59, 99]]);
	// With no count and no code to go by, twenty lines.
	editor.feedKeys("zJ");
	assert.deepEqual(shut(), [[1, 36], [79, 99]]);
	// What's shown stays shown through a change to the text.
	editor.feedKeys("51Gix<Esc>");
	assert.deepEqual(shut(), [[1, 36], [79, 99]]);
	// A jump far into hidden lines shows only what's about where it lands.
	editor.feedKeys("10G");
	assert.equal(editor.window.cursor.line, 9);
	assert.deepEqual(shut(), [[1, 5], [13, 36], [79, 99]]);
	// Too few lines to be worth a bar are shown.
	editor.feedKeys("51G12zK");
	assert.deepEqual(shut(), [[1, 5], [13, 24], [79, 99]]);
	editor.feedKeys("11zK");
	assert.deepEqual(shut(), [[1, 5], [79, 99]]);
	// zX hides again all that was shown.
	editor.feedKeys("zX");
	assert.deepEqual(shut(), [[1, 46], [54, 99]]);
	// :diff off is all of it off, and :diff is the review's view again.
	editor.feedKeys(":diff off<CR>");
	assert.deepEqual(shut(), []);
	assert.equal(shown(editor).includes("| as it was"), false);
	editor.feedKeys(":diff<CR>");
	assert.equal(shut().length, 2);
	assert.equal(shown(editor).includes("| as it was"), true);
});
