#!/usr/bin/env node
import {existsSync, readdirSync, readFileSync, statSync, writeFileSync} from "node:fs";
import {join} from "node:path";

import {installGlobals, TermDOM} from "@b9g/termdom";

import {Editor} from "./editor.ts";
import {mountView} from "./view.ts";

const revise = process.argv.includes("--revise");
const args = process.argv.slice(2).filter((arg) => arg !== "--revise");
if (args[0] === "-h" || args[0] === "--help") {
	console.log("usage: dim [--revise] [file]");
	process.exit(0);
}

const term = new TermDOM();
if (revise) {
	installGlobals(term);
	const {ContentAreaElement} = await import("@b9g/revise/contentarea.js");
	customElements.define("content-area", ContentAreaElement);
}
let quitting = false;
let render = (): void => {};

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
		term.window.close();
	},
	copy(text) {
		term.window.navigator.clipboard.writeText(text).catch(() => {});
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

term.window.addEventListener("beforeunload", (event) => {
	if (!quitting) {
		event.preventDefault();
		editor.feed("<C-c>");
		render();
	}
});

await term.attach();
await term.document.documentElement.requestFullscreen();
render = mountView(term, editor, {revise});
