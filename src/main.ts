#!/usr/bin/env bun
import {execFileSync, spawn, spawnSync} from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	watch as watchFiles,
	writeFileSync,
} from "node:fs";
import {readFile} from "node:fs/promises";
import {homedir} from "node:os";
import {
	delimiter,
	dirname,
	extname,
	isAbsolute,
	join,
	relative,
	resolve,
} from "node:path";

import {EditableState} from "@b9g/revise/state.js";
import {TermDOM} from "@b9g/termdom";

import pkg from "../package.json" with {type: "json"};
import help from "../README.md" with {type: "file"};
import {Agent} from "./acp.ts";
import {Buffer} from "./buffer.ts";
import * as Commands from "./commands.ts";
import {Editor, type Host} from "./editor.ts";
import {Folds} from "./folds.ts";
import * as Follow from "./follow.ts";
import {Git} from "./git.ts";
import {adopt, fillFields} from "./hot.ts";
import * as Language from "./language.ts";
import {type FileEdit, Lsp} from "./lsp.ts";
import {Picker} from "./picker.ts";
import * as Plugging from "./plugging.ts";
import type {Plugin} from "./plugin.ts";
import {agent as agentPlugin} from "./plugins/agent.ts";
import check from "./plugins/check.ts";
import {git as gitPlugin} from "./plugins/git.ts";
import github from "./plugins/github.ts";
import {log as logPlugin} from "./plugins/log.ts";
import * as Sidebar from "./sidebar.ts";
import {Syntax} from "./syntax.ts";
import {FileTree} from "./tree.ts";
import {mountView} from "./view.ts";

// Under bun --hot this file runs again each time a source file changes.
// What has to outlive that waits here for the next run to pick up.
interface Kept {
	term: TermDOM;
	editor: Editor;
	lsp: Lsp;
	agents: Agent[];
	git: Git;
	seen: Map<string, number | undefined>;
	stop: AbortController;
	watch: ReturnType<typeof setInterval>;
}
const hot = globalThis as {dimKept?: Kept};
const kept = hot.dimKept;
// A reload loads Dim's own code again but not its packages. Code that needs
// a Revise newer than the one this Dim started with stops here, before it
// touches anything, and the code from before goes on running.
if (kept && typeof EditableState.prototype.save !== "function") {
	const text =
		"Dim's new code needs a newer @b9g/revise than this Dim started with: " +
		"write your files and start Dim again";
	kept.editor.ui.message = {text, error: true};
	throw new Error(text);
}
const stop = new AbortController();

const MAX_COUNTED = 4 << 20;
const lineCounts =
	new Map<string, {stamp: string; count: number | undefined}>();
const counting = new Set<string>();
let counted: ReturnType<typeof setTimeout> | undefined;

const MAX_FILES = 50000;
const stateDir = join(
	process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"),
	"dim",
);

// Where files deleted from the tree go, so that deleting can be undone.
// What's been there a week is deleted for good.
const trashDir = join(stateDir, "trash");
const TRASH_KEPT = 7 * 24 * 60 * 60 * 1000;
try {
	for (const name of readdirSync(trashDir)) {
		if (Date.now() - statSync(join(trashDir, name)).mtimeMs > TRASH_KEPT) {
			rmSync(join(trashDir, name), {recursive: true, force: true});
		}
	}
} catch (_err) {
	// There's no trash yet.
}
const {version} = pkg;
const given = process.argv.slice(2);
// +12, +/pattern and -c command run once the first file is open.
const commands: string[] = [];
const args: string[] = [];
for (let i = 0; i < given.length; i++) {
	if (given[i] === "-c" && given[i + 1] !== undefined) {
		commands.push(given[++i]);
	} else if (given[i].startsWith("+")) {
		commands.push(given[i].slice(1) || "$");
	} else {
		args.push(given[i]);
	}
}
if (args[0] === "-h" || args[0] === "--help") {
	process.stdout.write(
		"usage: dim [+line | +/pattern | -c command] [file ...]\n",
	);
	process.exit(0);
}
if (args[0] === "-v" || args[0] === "--version") {
	process.stdout.write(`dim ${version}\n`);
	process.exit(0);
}

const IMAGE_TYPES: Record<string, string> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".bmp": "image/bmp",
};

const term =
	kept?.term ?? new TermDOM({csp: "img-src data:", ptyEmbeds: "auto"});
let quitting = false;
let render = (): void => {};
const lsp = kept?.lsp ?? new Lsp();
const agents: Agent[] = kept?.agents ?? [];
const git = kept?.git ?? new Git(() => process.cwd());

// When each open file was last seen to change, to tell when something else
// writes one.
const seen = kept?.seen ?? new Map<string, number | undefined>();

function modified(path: string): number | undefined {
	try {
		return statSync(path).mtimeMs;
	} catch (_err) {
		return undefined;
	}
}

// The program that writes or reads the system clipboard. Over SSH it
// would be the far machine's clipboard, so there is none.
function clipboardCommand(write: boolean): string[] | undefined {
	return process.env.SSH_CONNECTION
		? undefined
		: process.platform === "darwin"
? [write ? "pbcopy" : "pbpaste"]
		: process.env.WAYLAND_DISPLAY
? (write ? ["wl-copy"] : ["wl-paste", "--no-newline"])
		: process.env.DISPLAY
? ["xclip", "-selection", "clipboard", ...(write ? [] : ["-o"])]
		: undefined;
}

const host: Host = {
	read(path) {
		try {
			return readFileSync(path, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") {
				return undefined;
			}
			throw error;
		}
	},
	write(path, text) {
		writeFileSync(path, text);
		seen.set(resolve(path), modified(path));
	},
	exists: existsSync,
	// The count a file had when last read, at once. A file not yet read,
	// or changed since, is read in the background, and the tree is drawn
	// again when its count is known: opening a folder never waits on the
	// files in it.
	lineCount(path) {
		let stat;
		try {
			stat = statSync(path);
		} catch (_err) {
			return undefined;
		}
		if (!stat.isFile()) {
			return undefined;
		}
		const stamp = `${stat.mtimeMs}:${stat.size}`;
		const cached = lineCounts.get(path);
		if (cached?.stamp === stamp) {
			return cached.count;
		}
		if (stat.size > MAX_COUNTED) {
			lineCounts.set(path, {stamp, count: undefined});
			return undefined;
		}
		if (!counting.has(path)) {
			counting.add(path);
			readFile(path).then((data) => {
				let count: number | undefined;
				if (!data.subarray(0, 8000).includes(0)) {
					count = data.length && data[data.length - 1] !== 10 ? 1 : 0;
					for (let at = data.indexOf(10);
						at >= 0;
						at = data.indexOf(10, at + 1)) {
						count++;
					}
				}
				return count;
			}, () => undefined).then((count) => {
				counting.delete(path);
				lineCounts.set(path, {stamp, count});
				// One drawing for all that were counted together.
				counted ??= setTimeout(() => {
					counted = undefined;
					render();
				}, 16);
			});
		}
		return cached?.count;
	},
	list(path) {
		return readdirSync(path, {withFileTypes: true}).map((entry) => ({
			name: entry.name,
			directory:
				entry.isDirectory() ||
				(entry.isSymbolicLink() && isDirectory(join(path, entry.name))),
		}));
	},
	isDirectory,
	cwd: () => process.cwd(),
	quit() {
		quitting = true;
		lsp.stop();
		term.window.close();
	},
	copy(text) {
		// OSC 52 reaches the clipboard from anywhere the terminal allows it;
		// the system's own program covers the terminals that don't.
		term.window.navigator.clipboard.writeText(text).catch(() => {});
		const command = clipboardCommand(true);
		if (command) {
			const child = spawn(command[0], command.slice(1), {
				stdio: ["pipe", "ignore", "ignore"],
			});
			child.on("error", () => {});
			child.stdin.on("error", () => {});
			child.stdin.end(text);
		}
	},
	clipboard() {
		const command = clipboardCommand(false);
		if (!command) {
			return undefined;
		}
		try {
			return execFileSync(command[0], command.slice(1), {
				encoding: "utf8",
				stdio: ["ignore", "pipe", "ignore"],
				timeout: 500,
			});
		} catch (_err) {
			return undefined;
		}
	},
	async definition(path, text, line, col, kind) {
		return (await lsp.definition(
			path,
			text,
			line,
			col,
			kind,
		)).map((location) => ({
			...location,
			path: shownPath(path, location.path),
		}));
	},
	async references(path, text, line, col) {
		return (await lsp.references(path, text, line, col)).map((location) => ({
			...location,
			path: shownPath(path, location.path),
		}));
	},
	async rename(path, text, line, col, name) {
		return shownEdits(path, await lsp.rename(path, text, line, col, name));
	},
	format: (path, text, lines, options) =>
		lsp.format(path, text, lines, options),
	async codeActions(path, text, line, col) {
		return (await lsp.codeActions(path, text, line, col)).map((action) => ({
			...action,
			run: async () => shownEdits(path, await action.run()),
		}));
	},
	hasLanguageServer: (path) => lsp.has(path),
	hover: (path, text, line, col) => lsp.hover(path, text, line, col),
	completion: (path, text, line, col) => lsp.completion(path, text, line, col),
	signature: (path, text, line, col) => lsp.signature(path, text, line, col),
	symbols: (path, text) => lsp.symbols(path, text),
	startLanguageServer: (path, text) => lsp.start(path, text),
	textChanged: (path, text) => lsp.update(path, text),
	redraw() {
		render();
	},
	listFiles,
	shell: process.env.SHELL,
	chdir: (path) => process.chdir(path),
	state: {
		load(name) {
			try {
				return readFileSync(join(stateDir, name), "utf8");
			} catch (_err) {
				return undefined;
			}
		},
		save(name, text) {
			const path = join(stateDir, name);
			mkdirSync(dirname(path), {recursive: true});
			writeFileSync(path, text);
		},
		remove(name) {
			rmSync(join(stateDir, name), {force: true});
		},
	},
	pid: process.pid,
	running(pid) {
		try {
			process.kill(pid, 0);
			return true;
		} catch (error) {
			return (error as NodeJS.ErrnoException).code === "EPERM";
		}
	},
	disk: {
		mkdir(path) {
			mkdirSync(path, {recursive: true});
		},
		rename(from, to) {
			try {
				renameSync(from, to);
			} catch (error) {
				// The trash may be on another disk than the file.
				if ((error as {code?: string}).code !== "EXDEV") {
					throw error;
				}
				cpSync(from, to, {recursive: true});
				rmSync(from, {recursive: true});
			}
		},
		copy: (from, to) => cpSync(from, to, {recursive: true}),
		trash: trashDir,
	},
	openExternal(target) {
		spawn(
			process.platform === "darwin" ? "open" : "xdg-open",
			[target],
			{stdio: "ignore", detached: true},
		).unref();
	},
	home: homedir(),
	help,
	version,
	exec(command, input) {
		const done = spawnSync(
			process.env.SHELL ?? "/bin/sh",
			["-c", command],
			{input, encoding: "utf8", maxBuffer: 64 * 1024 * 1024},
		);
		return done.status === 0
			? {output: done.stdout, ok: true}
			: {
				output: done.stderr || done.stdout || done.error?.message || "",
				ok: false,
			};
	},
	run(program, args, input) {
		return new Promise((done) => {
			const child = spawn(program, args, {stdio: ["pipe", "pipe", "pipe"]});
			let output = "";
			let complaint = "";
			child
				.stdout.setEncoding("utf8")
				.on("data", (text: string) => (output += text));
			child
				.stderr.setEncoding("utf8")
				.on("data", (text: string) => (complaint += text));
			child.on("error", (error: NodeJS.ErrnoException) =>
				done({
					output: error.code === "ENOENT"
						? `${program} isn't installed`
						: error.message,
					ok: false,
				}));
			child.on("close", (code) =>
				done(
					code === 0
						? {output, ok: true}
						: {output: complaint || output, ok: false},
				));
			child.stdin.on("error", () => {});
			child.stdin.end(input ?? "");
		});
	},
	search: (query, done) => git.grep(query, listFiles, done),
	imageData(path) {
		try {
			return `data:${IMAGE_TYPES[extname(path).toLowerCase()]};base64,${readFileSync(path).toString("base64")}`;
		} catch (_err) {
			return undefined;
		}
	},
};
const editor = kept?.editor ?? new Editor(host);

// The config file is ex commands, one to a line; a line starting with " is a
// comment.
const configDir = join(
	process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
	"dim",
);
const config = join(configDir, "init");

// Plugins are Dim's own, then each file in the config's plugins folder,
// under the file's name.
const plugins: Record<string, Plugin> = {
	git: gitPlugin(git),
	log: logPlugin(git),
	github,
	check,
	agent: agentPlugin({
		connect(client) {
			const agent = new Agent(agentCommand(), process.cwd(), client);
			agents.push(agent);
			return agent;
		},
		read: (path) => host.read(path),
	}),
};
const pluginErrors: string[] = [];
const pluginDir = join(configDir, "plugins");
for (const file of existsSync(pluginDir) ? readdirSync(pluginDir).sort() : []) {
	if (!/\.(ts|js|mjs)$/.test(file)) {
		continue;
	}
	try {
		const made =
			((await import(join(pluginDir, file))) as {default?: unknown}).default;
		if (typeof made !== "function") {
			throw new Error("its default export isn't a function");
		}
		plugins[file.replace(/\.\w+$/, "")] = made as Plugin;
	} catch (error) {
		pluginErrors.push(`${file}: ${(error as Error).message}`);
	}
}
if (!kept) {
	pluginErrors.push(...Plugging.plug(editor, plugins));
}
const configError =
	(!kept && existsSync(config) ? Commands.source(editor, config) : undefined) ??
	pluginErrors[0];

if (kept) {
	// The editor that is running takes on the code just loaded.
	editor.host = host;
	for (const moved of adopt(
		[editor, lsp, git, ...agents],
		[Editor, Buffer, FileTree, Picker, Syntax, Folds, Lsp, Git, Agent],
	)) {
		if (moved instanceof Syntax) {
			// Its tree was made by the parsers loaded before, and may not be
			// the shape the new code keeps: it starts over.
			const {filetype} = moved;
			for (const key of Object.keys(moved)) {
				delete (moved as unknown as Record<string, unknown>)[key];
			}
			Object.assign(moved, new Syntax());
			moved.setFiletype(filetype);
		} else if (moved instanceof Buffer) {
			// Buffers and trees take the fields their classes have gained,
			// as the editor does below.
			fillFields(moved, new Buffer(moved.number));
		} else if (moved instanceof FileTree) {
			fillFields(moved, new FileTree(moved.root, moved.list));
		}
	}
	fillFields(editor, new Editor(host));
	// A buffer made before buffers kept whole paths has its name as a
	// field of its own, which hides the one worked out from the path.
	for (const buffer of editor.buffers) {
		if (Object.hasOwn(buffer, "filename")) {
			const name = buffer.filename;
			delete (buffer as {filename?: string}).filename;
			buffer.cwd = () => editor.cwd();
			buffer.filename = name;
		}
	}
	fillFields(lsp, new Lsp());
	pluginErrors.push(...Plugging.plug(editor, plugins));
	editor.ui.message = pluginErrors[0]
		? {text: pluginErrors[0], error: true}
		: {text: "Reloaded", error: false};
} else if (args[0] && isDirectory(args[0])) {
	Sidebar.openTree(editor, args[0], true);
} else {
	// The first file named is the one shown; the rest wait as buffers.
	for (const path of args.slice().reverse()) {
		// file:12 opens the file at that line, as compilers and grep print it.
		const at = existsSync(path) ? null : /^(.+?):(\d+)(?::\d+)?:?$/.exec(path);
		if (at && existsSync(at[1])) {
			editor.open(at[1]);
			Commands.ex(editor, at[2]);
		} else {
			editor.open(path);
		}
	}
}
for (const command of kept ? [] : commands) {
	Commands.ex(editor, command);
}

function agentCommand(): string[] {
	if (process.env.DIM_AGENT) {
		return process.env.DIM_AGENT.split(/\s+/).filter(Boolean);
	}
	const dirs = [
		join(process.cwd(), "node_modules", ".bin"),
		...(process.env.PATH ?? "").split(delimiter),
	];
	for (const dir of dirs) {
		if (dir && existsSync(join(dir, "claude-agent-acp"))) {
			return [join(dir, "claude-agent-acp")];
		}
	}
	return ["npx", "-y", "@agentclientprotocol/claude-agent-acp"];
}

function shownEdits(current: string, files: FileEdit[]): FileEdit[] {
	return files.map((file) => ({...file, path: shownPath(current, file.path)}));
}

function shownPath(current: string, path: string): string {
	if (resolve(current) === path) {
		return current;
	}
	const near = relative(process.cwd(), path);
	return near.startsWith("..") || isAbsolute(near) ? path : near;
}

function listFiles(): string[] {
	try {
		const output = execFileSync(
			"git",
			[
				"ls-files",
				"--cached",
				"--others",
				"--exclude-standard",
				"--deduplicate",
			],
			{
				encoding: "utf8",
				maxBuffer: 1 << 28,
				stdio: ["ignore", "pipe", "ignore"],
			},
		);
		return output
			.split("\n")
			.filter((path) => path && existsSync(path) && !isDirectory(path));
	} catch (_err) {
		const files: string[] = [];
		const walk = (dir: string): void => {
			for (const entry of readdirSync(dir || ".", {withFileTypes: true})) {
				if (
					files.length >= MAX_FILES ||
					entry.name.startsWith(".") ||
					entry.name === "node_modules"
				) {
					continue;
				}
				const path = dir ? join(dir, entry.name) : entry.name;
				if (entry.isDirectory()) {
					walk(path);
				} else if (entry.isFile()) {
					files.push(path);
				}
			}
		};
		try {
			walk("");
		} catch (_err) {
			return files;
		}
		return files;
	}
}

function isDirectory(path: string): boolean {
	try {
		return statSync(path).isDirectory();
	} catch (_err) {
		return false;
	}
}

if (!kept) {
	process.on("exit", () => {
		lsp.stop();
		for (const agent of agents) {
			agent.stop();
		}
	});
	// Told to stop, or its terminal gone: what isn't saved is kept first.
	for (const [signal, code] of [["SIGTERM", 143], ["SIGHUP", 129]] as const) {
		process.on(signal, () => {
			try {
				editor.keepUnsaved();
			} finally {
				process.exit(code);
			}
		});
	}
}
lsp.onDiagnostics = (path, items) => {
	const current = editor.buffer.filename;
	Language.setDiagnostics(
		editor,
		current === undefined ? path : shownPath(current, path),
		items,
	);
	render();
};

term.window.addEventListener(
	"beforeunload",
	(event) => {
		if (!quitting) {
			event.preventDefault();
			editor.feed("<C-c>");
			render();
		}
	},
	{signal: stop.signal},
);

if (configError) {
	editor.ui.message = {text: configError, error: true};
}

// While :follow's page is up, the folder Dim is in is watched, all the way
// down, and so is every other worktree of its repository, where an agent
// may be at work: a file changed outside Dim is told to it at once. What's
// hidden, like .git, and what's installed, in node_modules, aren't watched.
const watching = new Map<string, () => void>();
const WATCH_SKIP = /(^|[/\\])(\.[^/\\]*|node_modules)([/\\]|$)/;
// Most files are written in a burst; they're read once it ends.
const WATCH_SETTLE = 100;
// Bigger than this, a file isn't text anyone's watching being written.
const WATCH_MOST = 4 * 1024 * 1024;
// Worktrees come and go less often than files: they're asked for again
// after this long.
const WORKTREES_EVERY = 3000;
let worktrees: {at: number; cwd: string; paths: string[]} | undefined;

// What each file that changed was, the last time it was read: what the
// page shows came in. A file read for the first time came in from what's
// staged of it.
const known = new Map<string, string>();

function watchedFolders(): string[] {
	if (!Follow.active(editor)) {
		known.clear();
		return [];
	}
	const cwd = editor.cwd();
	if (
		!worktrees ||
		worktrees.cwd !== cwd ||
		Date.now() - worktrees.at > WORKTREES_EVERY
	) {
		worktrees = {
			at: Date.now(),
			cwd,
			paths: git.worktrees().map(({path}) => path),
		};
	}
	return [...new Set([cwd, ...worktrees.paths])];
}

const changed = new Set<string>();
let settle: ReturnType<typeof setTimeout> | undefined;
let reading = Promise.resolve();

function settled(): void {
	settle = undefined;
	const paths = [...changed];
	changed.clear();
	reading = reading.then(async () => {
		for (const path of paths) {
			let content: string;
			try {
				const info = statSync(path);
				if (!info.isFile() || info.size > WATCH_MOST) {
					continue;
				}
				content = readFileSync(path, "utf8");
				seen.set(path, info.mtimeMs);
			} catch (_err) {
				// Gone again, or not to be read: there's nothing to show.
				continue;
			}
			if (content.includes("\0")) {
				continue;
			}
			const before = known.get(path) ?? await git.base(path);
			if (before === content) {
				continue;
			}
			known.set(path, content);
			Follow.changed(editor, path, content, before);
			render();
		}
	});
}

function watchFolders(): void {
	const wanted = new Set(watchedFolders());
	for (const [dir, close] of watching) {
		if (!wanted.has(dir)) {
			close();
			watching.delete(dir);
		}
	}
	for (const dir of wanted) {
		if (watching.has(dir)) {
			continue;
		}
		let watcher;
		try {
			watcher = watchFiles(dir, {recursive: true}, (_event, name) => {
				if (!name || WATCH_SKIP.test(name)) {
					return;
				}
				changed.add(join(dir, name));
				clearTimeout(settle);
				settle = setTimeout(settled, WATCH_SETTLE);
			});
		} catch (error) {
			editor.error(`Can't watch ${dir}: ${(error as Error).message}`);
			continue;
		}
		watcher.on("error", () => {});
		const close = (): void => {
			watcher.close();
		};
		stop.signal.addEventListener("abort", close);
		watching.set(dir, close);
	}
}

// How many seconds pass between one look at the tree's files and the next.
const TREE_EVERY = 3;
let ticks = 0;
// The tree isn't looked at again before this: looking costs what it costs,
// and is given no more than a fiftieth of the time.
let rested = 0;
const watch = setInterval(() => {
	watchFolders();
	// Nothing is looked for while keys are coming: a look would hold them up.
	if (Date.now() - editor.keys.fedAt < 1000) {
		return;
	}
	let changed = false;
	for (const name of editor.openFiles()) {
		const path = resolve(name);
		const now = modified(path);
		if (!seen.has(path)) {
			seen.set(path, now);
		} else if (seen.get(path) !== now) {
			seen.set(path, now);
			// While following, what's watched tells it, with what it was.
			if (Follow.active(editor)) {
				continue;
			}
			try {
				Follow.changed(editor, path, readFileSync(path, "utf8"));
				changed = true;
			} catch (_err) {
				// The file went away; the buffer keeps what it has.
			}
		}
	}
	// The tree is read again less often than the files that are open.
	if (++ticks % TREE_EVERY === 0 && Date.now() >= rested) {
		const from = performance.now();
		changed = Sidebar.watchTree(editor) || changed;
		rested = Date.now() + (performance.now() - from) * 50;
	}
	if (changed) {
		render();
	}
}, 1000);
watch.unref();

if (!kept) {
	await term.attach();
	await term.document.documentElement.requestFullscreen();
}
kept?.stop.abort();
clearInterval(kept?.watch);
render = mountView(term, editor, stop.signal);
hot.dimKept = {term, editor, lsp, agents, git, seen, stop, watch};
