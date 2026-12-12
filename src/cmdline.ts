// The command line: typing a command or a search on the bottom line,
// with its history and completion, and running the search when it's
// entered.
import {resolve} from "node:path";

import * as Buffers from "./buffers.ts";
import * as Commands from "./commands.ts";
import {
	type Cmdline,
	type Editor,
	OPTION_NAMES,
	OWN_COMMANDS,
	TREE,
} from "./editor.ts";
import {own as ownCommands, commands as vimCommands} from "./ex.ts";
import * as Objects from "./objects.ts";
import * as Sidebar from "./sidebar.ts";
import {charClass, displayCol, isChar, type Pos} from "./text.ts";
import type {Entry} from "./tree.ts";

export interface CommandLineState {
	// The command line, and what's said on it.
	line: Cmdline;
	selected: boolean;
	register: boolean;
	count: number | undefined;
	complete: {base: string; tail: string; items: string[]; index: number} |
		undefined;
	history: Record<string, string[]>;
	historyIndex: number;
	searchOrigin: {cursor: Pos; top: number; skip: number; highlight: boolean} |
		undefined;
	incPattern: string | undefined;
	// A question on the command line: its lines, above what's typed, and
	// what's done with the answer.
	asked: {lines: string[]; done: (text: string) => void} | undefined;
	// A question answered by one key, which Esc leaves unanswered.
	choice: {lines: string[]; done: (key: string) => void} | undefined;
}

function historyKey(type: Cmdline["type"]): string {
	return type === ":" || type === "@" ? type : "/";
}

// Asks on the command line, with an answer to start from.
export function ask(
	editor: Editor,
	lines: string[],
	initial: string,
	done: (text: string) => void,
): void {
	startCmdline(editor, "@", initial);
	editor.command.asked = {lines, done};
}

export function startCmdline(
	editor: Editor,
	type: Cmdline["type"],
	initial = "",
): void {
	editor.mode = "cmdline";
	editor.command.asked = undefined;
	editor.command.searchOrigin =
		(type === "/" || type === "?") &&
		editor.options.incsearch &&
		!editor.treeFocused
			? {
				cursor: {...editor.window.cursor},
				top: editor.window.top,
				skip: editor.window.skip,
				highlight: editor.search.highlight,
			}
			: undefined;
	editor.command.complete = undefined;
	// A command typed from visual mode is for what was selected.
	editor.command.selected = type === ":" && initial.startsWith("'<,'>");
	editor.command.line = {type, text: initial, cursor: initial.length};
	editor.command.count = undefined;
	editor.command.historyIndex =
		(editor.command.history[historyKey(type)] ??= []).length;
	editor.ui.message = undefined;
}

// A search shows where it will land while it is typed.
export function cmdlineKey(editor: Editor, key: string): void {
	const origin = editor.command.searchOrigin;
	if (origin) {
		editor.window.cursor = {...origin.cursor};
		editor.command.incPattern = undefined;
	}
	if (key !== "<Tab>" && key !== "<S-Tab>") {
		editor.command.complete = undefined;
	}
	cmdlineEdit(editor, key);
	if (!origin) {
		return;
	}
	if (editor.mode !== "cmdline") {
		editor.command.searchOrigin = undefined;
		if (key !== "<CR>" && key !== "<C-m>" && key !== "<C-j>") {
			editor.window.top = origin.top;
			editor.window.skip = origin.skip;
			editor.search.highlight = origin.highlight;
		}
		return;
	}
	const {text, type} = editor.command.line;
	const said = editor.ui.message;
	const to = text
		? Objects.findPattern(
			editor,
			origin.cursor,
			text,
			type === "/",
			editor.command.count ?? 1,
		)
		: null;
	editor.ui.message = said;
	if (to) {
		editor.window.cursor = to;
		editor.command.incPattern = text;
		editor.search.highlight = true;
	} else {
		editor.window.top = origin.top;
		editor.window.skip = origin.skip;
		editor.search.highlight = origin.highlight;
	}
}

// <Tab> finishes the word being typed on the command line: a command's
// name, a file, an option or a buffer, going round the ones that fit.
export function completeCmdline(editor: Editor, step: number): void {
	const cmd = editor.command.line;
	let state = editor.command.complete;
	if (!state) {
		const head = cmd.text.slice(0, cmd.cursor);
		const word = /\S*$/.exec(head)![0];
		const command = /^\s*[%\d,.$']*\s*([a-zA-Z]+)!?\s/.exec(head)?.[1];
		let items: string[];
		let base = head.slice(0, head.length - word.length);
		if (command === undefined) {
			const name = /[a-zA-Z]*$/.exec(word)![0];
			base = head.slice(0, head.length - name.length);
			items = [
				...new Set([
					...Object.keys(vimCommands),
					...Object.keys(ownCommands),
					...OWN_COMMANDS,
					...editor.ex.userCommands.keys(),
					...editor.plugins.plugged.flatMap(({plugged}) =>
						Object.keys(plugged.commands ?? {})),
				]),
			]
				.filter((full) => full.startsWith(name) && full !== name).sort();
		} else if (/^set?$|^setl|^setg/.test(command)) {
			const name = word.replace(/^(no|inv)/, "");
			base = head.slice(0, head.length - name.length);
			items = Object.keys(OPTION_NAMES)
				.filter((option) => option.length > 3 && option.startsWith(name))
				.sort();
		} else if (
			/^(b|bu|buf|buff|buffe|buffer|bd|bde|bdel|bdele|bdelet|bdelete|sb|sbuffer)$/.test(
				command,
			)
		) {
			items = Buffers.bufferList(editor)
				.map((buffer) => buffer.name)
				.filter((name) => name.includes(word));
		} else if (/^(h|he|hel|help)$/.test(command)) {
			items = [];
		} else {
			const slash = word.lastIndexOf("/");
			const dir = word.slice(0, slash + 1);
			const {home} = editor.host;
			const shown = home && dir.startsWith("~/") ? home + dir.slice(1) : dir;
			let entries: Entry[];
			try {
				entries = editor.host.list?.(resolve(editor.cwd(), shown || ".")) ?? [];
			} catch (_err) {
				entries = [];
			}
			const name = word.slice(slash + 1);
			items = entries
				.filter(
					(entry) => entry.name.startsWith(name) &&
						(name.startsWith(".") || !entry.name.startsWith(".")),
				)
				.filter(
					(entry) => entry.directory || !/^(cd|lcd|tcd|chdir)$/.test(command),
				)
				.map((entry) => dir + entry.name + (entry.directory ? "/" : ""))
				.sort();
		}
		if (!items.length) {
			return;
		}
		state =
			editor.command.complete =
			{base, tail: cmd.text.slice(cmd.cursor), items, index: -1};
	}
	const count = state.items.length;
	state.index =
		(state.index + step + count + (state.index < 0 && step < 0 ? 1 : 0)) %
		count;
	cmd.text = state.base + state.items[state.index] + state.tail;
	cmd.cursor = cmd.text.length - state.tail.length;
	if (count > 1) {
		const from = Math.max(0, Math.min(state.index - 5, count - 12));
		editor.ui.popup = [
			"```menu",
			...state.items.slice(from, from + 12).map((item, index) =>
				`${from + index === state.index ? ">" : " "} ${item}`),
			"```",
		].join("\n");
		editor.insert.menuShown = true;
	}
}

export function cmdlineEdit(editor: Editor, key: string): void {
	const cmd = editor.command.line;
	const history = editor.command.history[historyKey(cmd.type)] ??= [];
	if (editor.command.register) {
		editor.command.register = false;
		const text = key === "<C-w>"
			? Objects.wordUnderCursor(editor.buffer, editor.window.cursor)?.text
			: key === "<C-a>"
			? /\S+/.exec(
				editor.buffer.lines[editor.window.cursor.line].slice(
					editor.window.cursor.col,
				),
			)?.[0]
			: editor.getRegister(key)?.text.split("\n")[0];
		if (text) {
			cmd.text =
				cmd.text.slice(0, cmd.cursor) + text + cmd.text.slice(cmd.cursor);
			cmd.cursor += text.length;
		}
		return;
	}
	switch (key) {
		case "<Esc>":
		case "<C-c>":
			editor.mode = "normal";
			return;
		case "<CR>":
		case "<C-m>":
		case "<C-j>": {
			editor.mode = "normal";
			const text = cmd.text;
			if (text && history[history.length - 1] !== text) {
				history.push(text);
			}
			if (cmd.type === ":") {
				Commands.ex(editor, text);
				editor.ui.listed = editor.ui.popup;
			} else if (cmd.type === "@") {
				const asked = editor.command.asked;
				editor.command.asked = undefined;
				asked?.done(text);
			} else {
				search(editor, text, cmd.type === "/", editor.command.count ?? 1);
			}
			editor.window.want = displayCol(
				editor.buffer.lines[editor.window.cursor.line],
				editor.window.cursor.col,
				editor.options.tabstop,
			);
			return;
		}
		case "<BS>":
		case "<C-h>":
			if (cmd.text === "") {
				editor.mode = "normal";
				return;
			}
			if (cmd.cursor > 0) {
				cmd.text =
					cmd.text.slice(0, cmd.cursor - 1) + cmd.text.slice(cmd.cursor);
				cmd.cursor--;
			}
			return;
		case "<Del>":
			cmd.text = cmd.text.slice(0, cmd.cursor) + cmd.text.slice(cmd.cursor + 1);
			return;
		case "<Left>":
			cmd.cursor = Math.max(0, cmd.cursor - 1);
			return;
		case "<Right>":
			cmd.cursor = Math.min(cmd.text.length, cmd.cursor + 1);
			return;
		case "<Home>":
		case "<C-b>":
			cmd.cursor = 0;
			return;
		case "<End>":
		case "<C-e>":
			cmd.cursor = cmd.text.length;
			return;
		case "<C-u>":
			cmd.text = cmd.text.slice(cmd.cursor);
			cmd.cursor = 0;
			return;
		case "<C-w>": {
			let start = cmd.cursor;
			while (start > 0 && /\s/.test(cmd.text[start - 1])) start--;
			const cls = charClass(cmd.text[start - 1], false);
			while (
				start > 0 && charClass(cmd.text[start - 1], false) === cls && cls !== 0
			) start--;
			cmd.text = cmd.text.slice(0, start) + cmd.text.slice(cmd.cursor);
			cmd.cursor = start;
			return;
		}
		case "<C-r>":
			editor.command.register = true;
			return;
		case "<Up>":
		case "<Down>":
		case "<C-p>":
		case "<C-n>": {
			const index =
				editor.command.historyIndex +
				(key === "<Up>" || key === "<C-p>" ? -1 : 1);
			if (index < 0 || index > history.length) {
				return;
			}
			editor.command.historyIndex = index;
			cmd.text = history[index] ?? "";
			cmd.cursor = cmd.text.length;
			return;
		}
		case "<Tab>":
		case "<S-Tab>":
			if (cmd.type === ":") {
				completeCmdline(editor, key === "<Tab>" ? 1 : -1);
			}
			return;
	}
	if (isChar(key)) {
		cmd.text = cmd.text.slice(0, cmd.cursor) + key + cmd.text.slice(cmd.cursor);
		cmd.cursor += key.length;
	}
}

export function search(
	editor: Editor,
	pattern: string,
	forward: boolean,
	count: number,
): void {
	if (pattern === "") {
		if (!editor.search.last) {
			editor.error("E35: No previous regular expression");
			return;
		}
		pattern = editor.search.last.pattern;
	}
	editor.search.last = {pattern, forward};
	if (editor.treeFocused && editor.window.id !== TREE) {
		Sidebar.inTree(editor, () => search(editor, pattern, forward, count));
		return;
	}
	editor.search.highlight = true;
	const to = Objects.findPattern(
		editor,
		editor.window.cursor,
		pattern,
		forward,
		count,
	);
	if (to) {
		editor.setJump();
		editor.window.cursor = to;
		editor.window.openFoldAtCursor = true;
	}
}
