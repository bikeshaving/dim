#!/usr/bin/env bun
import {execFileSync, spawn, spawnSync} from "node:child_process";
import {
	accessSync,
	constants,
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
import {format, parseArgs} from "node:util";

import {TermDOM} from "@b9g/termdom";

import pkg from "../package.json" with {type: "json"};
import help from "../README.md" with {type: "file"};
import {Agent} from "./acp.ts";
import * as Commands from "./commands.ts";
import {Editor, type Host} from "./editor.ts";
import * as Follow from "./follow.ts";
import {Git} from "./git.ts";
import * as Language from "./language.ts";
import {type FileEdit, Lsp} from "./lsp.ts";
import * as Plugging from "./plugging.ts";
import type {Plugin} from "./plugin.ts";
import {agent as agentPlugin} from "./plugins/agent.ts";
import check from "./plugins/check.ts";
import {git as gitPlugin} from "./plugins/git.ts";
import github from "./plugins/github.ts";
import {log as logPlugin} from "./plugins/log.ts";
import * as Sidebar from "./sidebar.ts";
import {mountView} from "./view.ts";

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
const OPTIONS = {
	R: {type: "boolean"},
	M: {type: "boolean"},
	c: {type: "string", multiple: true},
	resume: {type: "boolean"},
	help: {type: "boolean", short: "h"},
	version: {type: "boolean", short: "v"},
} as const;
const USAGE =
	"usage: dim [-R] [-M] [+line | +/pattern | -c command] [--] [file ...]\n       dim --resume [session]\n";

// What was asked for on the command line.
interface Given {
	help: boolean;
	version: boolean;
	resume: boolean;
	// -R opens the files read-only, and -M so they can't be changed, as
	// Vim's do.
	readonly: boolean;
	unmodifiable: boolean;
	// +12, +/pattern and -c command, run once the first file is open, in
	// the order they're given.
	commands: string[];
	files: string[];
}

// What isn't an option of Dim's is said, not opened as a file. After --,
// everything is a file.
function parseGiven(argv: string[]): Given {
	let parsed;
	try {
		parsed = parseArgs({
			args: argv,
			options: OPTIONS,
			allowPositionals: true,
			tokens: true,
		});
	} catch (error) {
		const {code, message} = error as Error & {code?: string};
		const named = /'([^' ]+)/.exec(message)?.[1] ?? "";
		const why = code === "ERR_PARSE_ARGS_UNKNOWN_OPTION"
			? `unknown option ${named}`
			: code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE"
				? "-c needs a command"
				: message;
		process.stderr.write(`dim: ${why}\n${USAGE}`);
		process.exit(2);
	}
	const {values, tokens} = parsed;
	const commands: string[] = [];
	const files: string[] = [];
	let ended = false;
	for (const token of tokens) {
		if (token.kind === "option-terminator") {
			ended = true;
		} else if (token.kind === "option" && token.name === "c") {
			commands.push(token.value ?? "");
		} else if (token.kind === "positional") {
			if (!ended && token.value.startsWith("+")) {
				commands.push(token.value.slice(1) || "$");
			} else {
				files.push(token.value);
			}
		}
	}
	return {
		help: values.help === true,
		version: values.version === true,
		resume: values.resume === true,
		readonly: values.R === true,
		unmodifiable: values.M === true,
		commands,
		files,
	};
}

const given = parseGiven(process.argv.slice(2));
if (given.help) {
	process.stdout.write(USAGE);
	process.exit(0);
}
if (given.version) {
	process.stdout.write(`dim ${version}\n`);
	process.exit(0);
}
const {commands, files: args, readonly, unmodifiable} = given;
// A Dim in a Dim's terminal is hard to keep straight: the outer one is
// marked in what it runs, and an inner one starts on a page that says so.
let nested = false;
const outer = Number(process.env.DIM);
if (outer && outer !== process.pid) {
	nested = true;
	try {
		process.kill(outer, 0);
	} catch (err) {
		nested = (err as NodeJS.ErrnoException).code === "EPERM";
	}
}
process.env.DIM = String(process.pid);

const IMAGE_TYPES: Record<string, string> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".bmp": "image/bmp",
};

const term = new TermDOM({csp: "img-src data:", ptyEmbeds: "auto"});
let quitting = false;
// What's said as Dim stops, once the terminal is the shell's again.
let farewell: string | undefined;
let render = (): void => {};
const lsp = new Lsp();
const agents: Agent[] = [];
const git = new Git(() => process.cwd());

// When each open file was last seen to change, to tell when something else
// writes one.
const seen = new Map<string, number | undefined>();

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
	writable(path) {
		try {
			accessSync(path, constants.W_OK);
			return true;
		} catch (_err) {
			return false;
		}
	},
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
	quit(said) {
		quitting = true;
		farewell = said;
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
const editor = new Editor(host);

// The config file is ex commands, one to a line; a line starting with " is a
// comment.
const configDir = join(
	process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
	"dim",
);
const config = join(configDir, "init");

function told(text: string): void {
	const lines = text.split("\n").filter((line) => line.trim());
	if (!lines.length) {
		return;
	}
	// Its first line says what it is; the rest is kept in :messages.
	editor.error(lines[0]);
	for (const line of lines.slice(1)) {
		editor.logMessage(line);
	}
	render();
}

// An error Dim lets escape, from a timer, a program it ran, a promise or
// a handler, is said like any other, the rest of it in :messages, and Dim
// goes on, as Vim does. Where it ended Dim, it was written over what was
// drawn, or kept until Dim stopped. It's heard from before plugins start,
// so one thrown while the screen is still coming up is said once it's up.
process.on("uncaughtException", escaped);
process.on("unhandledRejection", escaped);
term.window.addEventListener("error", (event) => {
	event.preventDefault();
	escaped(event.error ?? event.message);
});

function escaped(error: unknown): void {
	const text = error instanceof Error
		? error.stack ?? `${error.name}: ${error.message}`
		: String(error);
	try {
		told(text);
	} catch (_err) {
		// Saying it failed as well, so Dim can't go on: what isn't saved is
		// kept, and the error is written once the terminal is the shell's.
		try {
			editor.keepUnsaved();
		} finally {
			farewell = text;
			process.exit(1);
		}
	}
}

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
pluginErrors.push(...Plugging.plug(editor, plugins));
const configError =
	(existsSync(config) ? Commands.source(editor, config) : undefined) ??
	pluginErrors[0];

// What was asked for is opened, unless this is a Dim in a Dim's terminal,
// when it waits until that's said to be what's wanted.
function begin(): void {
	if (given.resume) {
		editor.resume(args[0]);
	} else if (args[0] && isDirectory(args[0])) {
		Sidebar.openTree(editor, args[0], true);
	} else {
		// The first file named is the one shown; the rest wait as buffers.
		for (const path of args.slice().reverse()) {
			// file:12 opens the file at that line, as compilers and grep print it.
			const at = existsSync(path)
				? null
				: /^(.+?):(\d+)(?::\d+)?:?$/.exec(path);
			if (at && existsSync(at[1])) {
				editor.open(at[1]);
				Commands.ex(editor, at[2]);
			} else {
				editor.open(path);
			}
		}
	}
	for (const buffer of editor.buffers) {
		if (buffer.filename !== undefined) {
			buffer.readonly ||= readonly;
			buffer.modifiable &&= !unmodifiable;
		}
	}
	for (const command of commands) {
		Commands.ex(editor, command);
	}
}

if (nested) {
	editor.ui.nested = begin;
} else {
	begin();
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

process.on("exit", () => {
	if (farewell) {
		process.stdout.write(`${farewell}\n`);
	}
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
lsp.onDiagnostics = (path, items) => {
	const current = editor.buffer.filename;
	Language.setDiagnostics(
		editor,
		current === undefined ? path : shownPath(current, path),
		items,
	);
	render();
};

term.window.addEventListener("beforeunload", (event) => {
	if (!quitting) {
		event.preventDefault();
		editor.feed("<C-c>");
		render();
	}
});

if (configError) {
	editor.ui.message = {text: configError, error: true};
}

// While :follow's page is up, the folder Dim is in is watched, all the way
// down, and so is every other worktree of its repository, where an agent
// may be at work: a file changed outside Dim is told to it at once. What's
// hidden, like .git, and what's installed, in node_modules, aren't watched,
// and what git ignores isn't followed.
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
		// What git ignores, like what a build writes, isn't followed.
		const ignored = await git.ignored(paths);
		for (const path of paths) {
			if (ignored.has(path)) {
				continue;
			}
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

await term.attach();
await term.document.documentElement.requestFullscreen();
render = mountView(term, editor);

// The screen is the terminal stderr writes to. As in Vim, nothing's
// written over what's drawn: what's written there while it's up, as the
// runtime's warnings, is an error on the message line and in :messages.
// Leaving, stderr is the terminal's again, and a crash is written as it
// would be.
const writeError = process.stderr.write.bind(process.stderr);
process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
	told(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString());
	const done = rest.find((each) => typeof each === "function");
	(done as (() => void) | undefined)?.();
	return true;
}) as typeof process.stderr.write;
console.error = console.warn = (...args: unknown[]): void => {
	told(format(...args));
};
process.on("exit", () => {
	process.stderr.write = writeError;
});
