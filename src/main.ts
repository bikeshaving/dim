#!/usr/bin/env node
import {existsSync, readdirSync, readFileSync, statSync, writeFileSync} from "node:fs";
import {isAbsolute, join, relative, resolve} from "node:path";

import {TermDOM} from "@b9g/termdom";

import {Editor} from "./editor.ts";
import {Lsp} from "./lsp.ts";
import {mountView} from "./view.ts";

const args = process.argv.slice(2);
if (args[0] === "-h" || args[0] === "--help") {
	console.log("usage: dim [file]");
	process.exit(0);
}

const term = new TermDOM();
let quitting = false;
let render = (): void => {};
const lsp = new Lsp();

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
	async definition(path, text, line, col) {
		const locations = await lsp.definition(path, text, line, col);
		return locations.map((location) => {
			const near = relative(process.cwd(), location.path);
			const shown = resolve(path) === location.path
				? path
				: near.startsWith("..") || isAbsolute(near) ? location.path : near;
			return {...location, path: shown};
		});
	},
	redraw() {
		render();
	},
});

if (args[0] && isDirectory(args[0])) {
	editor.openTree(args[0], true);
} else if (args[0]) {
	editor.open(args[0]);
}

function isDirectory(path: string): boolean {
	try {
		return statSync(path).isDirectory();
	} catch {
		return false;
	}
}

process.on("exit", () => lsp.stop());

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
