#!/usr/bin/env node
import {execFileSync} from "node:child_process";
import {existsSync, readdirSync, readFileSync, statSync, writeFileSync} from "node:fs";
import {delimiter, extname, isAbsolute, join, relative, resolve} from "node:path";

import {TermDOM} from "@b9g/termdom";

import {Agent} from "./acp.ts";
import {Editor} from "./editor.ts";
import {Git} from "./git.ts";
import {type FileEdit, Lsp} from "./lsp.ts";
import {mountView} from "./view.ts";

const MAX_COUNTED = 4 << 20;
const lineCounts = new Map<string, {stamp: string; count: number | undefined}>();

const MAX_FILES = 50000;
const args = process.argv.slice(2);
if (args[0] === "-h" || args[0] === "--help") {
	console.log("usage: dim [file]");
	process.exit(0);
}

const IMAGE_TYPES: Record<string, string> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".bmp": "image/bmp",
};

const term = new TermDOM({csp: "img-src data:", ptyEmbeds: "auto"});
let quitting = false;
let render = (): void => {};
const lsp = new Lsp();
const agents: Agent[] = [];
const git = new Git(() => process.cwd());

const editor = new Editor({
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
	},
	exists: existsSync,
	lineCount(path) {
		let stat;
		try {
			stat = statSync(path);
		} catch {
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
		let count: number | undefined;
		if (stat.size <= MAX_COUNTED) {
			try {
				const data = readFileSync(path);
				if (!data.subarray(0, 8000).includes(0)) {
					count = data.length && data[data.length - 1] !== 10 ? 1 : 0;
					for (let at = data.indexOf(10); at >= 0; at = data.indexOf(10, at + 1)) {
						count++;
					}
				}
			} catch {
				count = undefined;
			}
		}
		lineCounts.set(path, {stamp, count});
		return count;
	},
	list(path) {
		return readdirSync(path, {withFileTypes: true}).map((entry) => ({
			name: entry.name,
			directory: entry.isDirectory() || (entry.isSymbolicLink() && isDirectory(join(path, entry.name))),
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
		term.window.navigator.clipboard.writeText(text).catch(() => {});
	},
	async definition(path, text, line, col, kind) {
		return (await lsp.definition(path, text, line, col, kind)).map((location) => ({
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
	format: (path, text, lines, options) => lsp.format(path, text, lines, options),
	async codeActions(path, text, line, col) {
		return (await lsp.codeActions(path, text, line, col)).map((action) => ({
			...action,
			run: async () => shownEdits(path, await action.run()),
		}));
	},
	hasLanguageServer: (path) => lsp.has(path),
	agent(client) {
		const agent = new Agent(agentCommand(), process.cwd(), client);
		agents.push(agent);
		return agent;
	},
	hover: (path, text, line, col) => lsp.hover(path, text, line, col),
	symbols: (path, text) => lsp.symbols(path, text),
	startLanguageServer: (path, text) => lsp.start(path, text),
	textChanged: (path, text) => lsp.update(path, text),
	redraw() {
		render();
	},
	listFiles,
	shell: process.env.SHELL,
	search: (query, done) => git.grep(query, listFiles, done),
	git,
	imageData(path) {
		try {
			return `data:${IMAGE_TYPES[extname(path).toLowerCase()]};base64,${readFileSync(path).toString("base64")}`;
		} catch {
			return undefined;
		}
	},
});

if (args[0] && isDirectory(args[0])) {
	editor.openTree(args[0], true);
} else if (args[0]) {
	editor.open(args[0]);
}

function agentCommand(): string[] {
	if (process.env.DIM_AGENT) {
		return process.env.DIM_AGENT.split(/\s+/).filter(Boolean);
	}
	const dirs = [join(process.cwd(), "node_modules", ".bin"), ...(process.env.PATH ?? "").split(delimiter)];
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
		const output = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "--deduplicate"], {
			encoding: "utf8",
			maxBuffer: 1 << 28,
			stdio: ["ignore", "pipe", "ignore"],
		});
		return output.split("\n").filter((path) => path && existsSync(path) && !isDirectory(path));
	} catch {
		const files: string[] = [];
		const walk = (dir: string): void => {
			for (const entry of readdirSync(dir || ".", {withFileTypes: true})) {
				if (files.length >= MAX_FILES || entry.name.startsWith(".") || entry.name === "node_modules") {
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
		} catch {
			return files;
		}
		return files;
	}
}

function isDirectory(path: string): boolean {
	try {
		return statSync(path).isDirectory();
	} catch {
		return false;
	}
}

process.on("exit", () => {
	lsp.stop();
	for (const agent of agents) {
		agent.stop();
	}
});
lsp.onDiagnostics = (path, items) => {
	const current = editor.filename;
	editor.setDiagnostics(current === undefined ? path : shownPath(current, path), items);
	render();
};

term.window.addEventListener("beforeunload", (event) => {
	if (!quitting) {
		event.preventDefault();
		editor.feed("<C-c>");
		render();
	}
});

await term.attach();
await term.document.documentElement.requestFullscreen();
render = mountView(term, editor);
