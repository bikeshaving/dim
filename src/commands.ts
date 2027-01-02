// Running ex commands: reading a line into a range, a name and an
// argument, and doing what it says, with the commands that are too much
// a part of the editor to sit in the table in ex.ts: writing and opening
// files, :set, :global, the shell.
import {isAbsolute, relative, resolve} from "node:path";

import * as Buffers from "./buffers.ts";
import {
	byteLength,
	type Editor,
	globRegExp,
	INERT_OPTIONS,
	isImagePath,
	KEEPS_BAR,
	type Message,
	MODIFIERS,
	OPTION_NAMES,
} from "./editor.ts";
import {
	commandNamed,
	FILE_COMMANDS,
	own as ownCommands,
	commands as vimCommands,
} from "./ex.ts";
import * as Folding from "./folding.ts";
import * as Objects from "./objects.ts";
import * as Operators from "./operators.ts";
import type {Picker} from "./picker.ts";
import * as Plugging from "./plugging.ts";
import * as Screen from "./screen.ts";
import * as Sidebar from "./sidebar.ts";
import * as Substitute from "./substitute.ts";
import {FILETYPES} from "./syntax.ts";
import {firstNonBlank, vimToRegExp} from "./text.ts";
import * as Windows from "./windows.ts";
import type {EditorWindow} from "./windows.ts";

export interface ExState {
	subConfirm: {
		regexp: RegExp;
		expand: (match: string, groups: Array<string | undefined>) => string;
		every: boolean;
		line: number;
		col: number;
		to: number;
		count: number;
		match?: RegExpExecArray;
	} | undefined;
	userCommands: Map<string, string>;
	autocmds: Array<{events: string[]; pattern: string; command: string}>;
	firing: number;
	lastDir: string | undefined;
	listAt: number;
	listOf: Picker | undefined;
	// The lines still to run of commands given several at once.
	following: string[] | undefined;
}

// A | ends one command and starts the next; the rest are skipped once
// one fails.
export function ex(editor: Editor, input: string): void {
	if (input.includes("\n")) {
		// Several commands, one to a line. :append and its kind take the
		// lines after them as their text.
		const outer = editor.ex.following;
		const lines = input.split("\n");
		editor.ex.following = lines;
		try {
			while (lines.length) {
				ex(editor, lines.shift()!);
			}
		} finally {
			editor.ex.following = outer;
		}
		return;
	}
	if (KEEPS_BAR.test(input) || !input.includes("|")) {
		exOne(editor, input);
		return;
	}
	const parts = input.split(/(?<!\\)\|/);
	for (const part of parts) {
		editor.ui.message = undefined;
		exOne(editor, part);
		if ((editor.ui.message as Message | undefined)?.error) {
			return;
		}
	}
}

// The text typed for :append, :insert or :change: the lines after it, up
// to one that's only a dot. There's none when the command came alone.
export function typedText(editor: Editor): string[] | undefined {
	const lines = editor.ex.following;
	if (!lines?.length) {
		return undefined;
	}
	const end = lines.indexOf(".");
	const text = lines.splice(0, end < 0 ? lines.length : end + 1);
	if (end >= 0) {
		text.pop();
	}
	return text;
}

// Runs a file of ex commands, one to a line; a line starting with " is
// a comment. Gives the first error, with its line.
export function source(editor: Editor, path: string): string | undefined {
	const text = editor.host.read(path);
	if (text === undefined) {
		return `E484: Can't open file ${path}`;
	}
	let failed: string | undefined;
	text.split("\n").forEach((line, index) => {
		if (!line.trim() || line.trimStart().startsWith('"')) {
			return;
		}
		editor.ui.message = undefined;
		ex(editor, line);
		const said = editor.ui.message as Message | undefined;
		if (said?.error) {
			failed ??= `${path} line ${index + 1}: ${said.text}`;
		}
	});
	editor.ui.message = undefined;
	return failed;
}

// Vimscript's commands, which Dim leaves out with the language.
const SCRIPT = /^(?:exe(?:c(?:u(?:te?)?)?)?|if|el(?:se)?|elseif?|en(?:dif?)?|fu(?:n(?:c(?:t(?:i(?:on?)?)?)?)?)?|endf(?:u(?:n(?:c(?:t(?:i(?:on?)?)?)?)?)?)?|cal?l?|wh(?:i(?:le?)?)?|endw(?:h(?:i(?:le?)?)?)?|for|endfo?r?|try?|cat(?:ch?)?|endt(?:ry?)?|ev(?:al?)?|retu(?:rn?)?|unl(?:et?)?|cons?t?|echom(?:sg?)?|echoe(?:rr?)?)$/;

export function exOne(editor: Editor, input: string): void {
	let s = input.replace(/^[\s:]+/, "");
	for (let modifier = MODIFIERS.exec(s);
		modifier;
		modifier = MODIFIERS.exec(s)) {
		s = s.slice(modifier[0].length);
	}
	if (!s) {
		return;
	}
	let i = 0;
	let invalid = false;
	const address = (): number | undefined => {
		let base: number | undefined;
		const ch = s[i];
		if (ch !== undefined && /\d/.test(ch)) {
			const digits = /^\d+/.exec(s.slice(i))![0];
			base = Number(digits) - 1;
			i += digits.length;
		} else if (ch === ".") {
			base = editor.window.cursor.line;
			i++;
		} else if (ch === "$") {
			base = editor.buffer.last;
			i++;
		} else if (ch === "'") {
			const mark = editor.buffer.getMark(s[i + 1] ?? "");
			i += 2;
			if (!mark) {
				editor.error("E20: Mark not set");
				invalid = true;
				return undefined;
			}
			base = mark.line;
		} else if (ch === "/" || ch === "?") {
			let end = i + 1;
			while (end < s.length && (s[end] !== ch || s[end - 1] === "\\")) {
				end++;
			}
			const pattern = s.slice(i + 1, end) || editor.search.last?.pattern || "";
			const found = Objects.findPattern(
				editor,
				{
					line: base ?? editor.window.cursor.line,
					col: ch === "/" ? Infinity : 0,
				},
				pattern,
				ch === "/",
				1,
			);
			i = Math.min(s.length, end + 1);
			if (!found) {
				invalid = true;
				return undefined;
			}
			base = found.line;
		}
		while (s[i] === "+" || s[i] === "-") {
			const sign = s[i] === "+" ? 1 : -1;
			i++;
			const digits = /^\d+/.exec(s.slice(i))?.[0];
			if (digits) {
				i += digits.length;
			}
			base =
				(base ?? editor.window.cursor.line) +
				sign * (digits ? Number(digits) : 1);
		}
		return base;
	};

	let range: [number, number] | undefined;
	if (s[0] === "%") {
		range = [0, editor.buffer.last];
		i = 1;
	} else if (s[0] === "*") {
		// The lines last selected, as '<,'> is.
		const first = editor.buffer.getMark("<");
		const last = editor.buffer.getMark(">");
		if (!first || !last) {
			editor.error("E20: Mark not set");
			return;
		}
		range = [first.line, last.line];
		i = 1;
	} else {
		const first = address();
		if (invalid) {
			return;
		}
		if (s[i] === "," || s[i] === ";") {
			i++;
			const second = address();
			if (invalid) {
				return;
			}
			range = [
				first ?? editor.window.cursor.line,
				second ?? editor.window.cursor.line,
			];
		} else if (first !== undefined) {
			range = [first, first];
		}
	}
	// Line 0 is above the first line, for commands that put text in.
	let zero = false;
	if (range) {
		if (range[0] > range[1]) {
			range = [range[1], range[0]];
		}
		zero = range[1] === -1;
		if (range[0] < -1 || range[1] > editor.buffer.last) {
			editor.error("E16: Invalid range");
			return;
		}
		range = [Math.max(0, range[0]), Math.max(0, range[1])];
	}

	const rest = s.slice(i);
	if (rest.startsWith("=")) {
		editor.info(String((range ? range[1] : editor.buffer.last) + 1));
		return;
	}
	if (rest.startsWith("@")) {
		const text = rest[1] === ":"
			? editor.command.history[":"].at(-2)
			: editor.getRegister(rest[1] ?? '"')?.text;
		if (text) {
			ex(editor, text.replace(/\n$/, ""));
		}
		return;
	}
	if (rest.startsWith("#")) {
		ex(editor, `${s.slice(0, i)}number`);
		return;
	}
	// :ka marks a line as :k a does.
	const nameMatch = /^(?:k(?=[a-zA-Z]\s*$)|[a-zA-Z]+|[<>]+|&|~)/.exec(rest);
	const name = nameMatch?.[0] ?? "";
	let after = rest.slice(name.length);
	const bang = after.startsWith("!");
	if (bang) {
		after = after.slice(1);
	}
	let arg = after.trim();

	if (!name && bang) {
		const command = shellCommand(editor, after);
		if (command === undefined) {
			return;
		}
		if (!range) {
			Windows.openTerminal(editor, command);
			return;
		}
		const out = shellOutput(
			editor,
			command,
			editor.buffer.lines.slice(range[0], range[1] + 1).join("\n") + "\n",
		);
		if (out) {
			editor.change();
			editor.buffer.lines.splice(range[0], range[1] - range[0] + 1, ...out);
			if (!editor.buffer.lines.length) {
				editor.buffer.lines.push("");
			}
			const line = Math.min(range[0], editor.buffer.last);
			editor.window.cursor = {
				line,
				col: firstNonBlank(editor.buffer.lines[line]),
			};
			editor.info(`${range[1] - range[0] + 1} lines filtered`);
		}
		return;
	}
	if (!name) {
		if (arg) {
			editor.error(`E492: Not an editor command: ${s}`);
			return;
		}
		if (range) {
			editor.setJump();
			editor.window.cursor = {
				line: range[1],
				col: firstNonBlank(editor.buffer.lines[range[1]]),
			};
		}
		return;
	}

	const [from, to] =
		range ?? [editor.window.cursor.line, editor.window.cursor.line];
	if (/^[<>]+$/.test(name)) {
		Operators.shiftLines(
			editor,
			from,
			to,
			(name[0] === ">" ? 1 : -1) * name.length,
		);
		editor.window.cursor = {
			line: to,
			col: firstNonBlank(editor.buffer.lines[to]),
		};
		return;
	}
	if (name === "&" || name === "~") {
		if (!editor.search.lastSub) {
			editor.error("E35: No previous regular expression");
			return;
		}
		const pattern = name === "~" && editor.search.last
			? editor.search.last.pattern
			: editor.search.lastSub.pattern;
		Substitute.substitute(
			editor,
			from,
			to,
			pattern,
			editor.search.lastSub.replacement,
			arg,
		);
		return;
	}

	// Dim's own commands are lower-case like the rest; the capitalised
	// spellings they had as plugins still work.
	const own = name.toLowerCase();
	if (
		editor.mapCommand(name, after) ||
		abbreviate(editor, name, arg) ||
		listCommand(editor, name, arg) ||
		Plugging.pluginCommand(editor, name, arg, {range, bang})
	) {
		return;
	}
	const user = editor.ex.userCommands.get(name);
	if (user !== undefined) {
		const quoted = `"${arg.replace(/["\\]/g, "\\$&")}"`;
		ex(
			editor,
			s.slice(0, i) +
			user
				.replace(/<q-args>/g, quoted)
				.replace(/<f-args>|<args>/g, arg)
				.replace(/<bang>/g, bang ? "!" : ""),
		);
		return;
	}
	const typed = {
		line: s,
		tail: rest.slice(name.length),
		bang,
		range,
		from,
		to,
		zero,
	};
	if (Object.hasOwn(ownCommands, own)) {
		ownCommands[own](editor, {...typed, command: own, arg});
		return;
	}
	if (editor.treeFocused && /^(q|qu|qui|quit|clo|clos|close)$/.test(name)) {
		Sidebar.closeTree(editor);
		return;
	}
	if (editor.terminalFocused && /^(q|qu|qui|quit|clo|clos|close)$/.test(name)) {
		Windows.closeTerminal(editor);
		return;
	}

	const command = commandNamed(name);
	if (
		command &&
		FILE_COMMANDS.has(command) &&
		!(command === "edit" && arg === "#")
	) {
		const expanded = editor.expandFile(arg);
		if (expanded === undefined) {
			return;
		}
		arg = expanded;
	}
	if (command === undefined || !Object.hasOwn(vimCommands, command)) {
		editor.error(
			SCRIPT.test(name)
				? `:${name} isn't supported (no Vimscript)`
				: `E492: Not an editor command: ${s}`,
		);
		return;
	}
	vimCommands[command](editor, {...typed, command, arg});
}

export function write(editor: Editor, arg: string, bang: boolean): boolean {
	if (!arg && editor.buffer.page !== undefined) {
		editor.error(
			`E382: [${editor.buffer.page}] isn't a file. Use :w {file} to save a copy`,
		);
		return false;
	}
	const path = arg || editor.buffer.filename;
	if (!path) {
		editor.error("E32: No file name");
		return false;
	}
	const isNew = !editor.host.exists(path);
	if (editor.buffer.readonly && path === editor.buffer.filename && !bang) {
		editor.error("E45: 'readonly' option is set (add ! to override)");
		return false;
	}
	if (arg && arg !== editor.buffer.filename && !bang && !isNew) {
		editor.error("E13: File exists (add ! to override)");
		return false;
	}
	fire(editor, "BufWritePre", path);
	fire(editor, "BufWrite", path);
	editor.closeChange();
	const text = editor.buffer.text();
	try {
		editor.host.write(path, text);
	} catch (error) {
		editor.error(
			`"${path}" E212: Can't open file for writing: ${(error as Error).message}`,
		);
		return false;
	}
	if (!editor.buffer.filename) {
		editor.buffer.filename = path;
	}
	if (path === editor.buffer.filename) {
		editor.buffer.savedVersion = editor.buffer.version;
		editor.markSaved();
		editor.saveUndo(path);
		editor.saveSession();
	}
	editor.info(
		`"${path}" ${isNew ? "[New] " : ""}${editor.buffer.lines.length}L, ${byteLength(text)}B written`,
	);
	const said = editor.ui.message;
	fire(editor, "BufWritePost", path);
	editor.ui.message = said;
	return true;
}

export function edit(editor: Editor, arg: string, bang: boolean): void {
	const path = arg || editor.buffer.filename;
	if (!path) {
		editor.error("E32: No file name");
		return;
	}
	if (editor.host.isDirectory?.(path)) {
		Sidebar.openTree(editor, path, true);
		return;
	}
	if (isImagePath(path) && editor.host.imageData) {
		editor.open(path);
		return;
	}
	if (
		editor.buffer.modified &&
		!bang &&
		(path === editor.buffer.filename ||
			(!editor.options.hidden && !Buffers.bufferShared(editor)))
	) {
		editor.error("E37: No write since last change (add ! to override)");
		return;
	}
	if (bang) {
		editor.dropUnsaved(path);
	}
	editor.open(path);
	// Typed in the tree, the file opened is what the keys go to then.
	if (editor.treeFocused) {
		Windows.focusPane(editor, "editor");
	}
}

// The options each buffer has of its own, by every name they go by.
const BUFFER_OPTIONS: Record<string, "modifiable" | "readonly"> = {
	modifiable: "modifiable",
	ma: "modifiable",
	readonly: "readonly",
	ro: "readonly",
};

export function changeDirectory(editor: Editor, arg: string): void {
	const {host} = editor;
	const old = editor.cwd();
	let target = arg === "-" ? editor.ex.lastDir : arg || host.home;
	if (!host.chdir || !target) {
		editor.info(old);
		return;
	}
	if (host.home && (target === "~" || target.startsWith("~/"))) {
		target = host.home + target.slice(1);
	}
	try {
		host.chdir(resolve(old, target));
	} catch (_err) {
		editor.error(`E344: Can't find directory "${target}"`);
		return;
	}
	// Files keep the names they had, seen from the new directory.
	const now = editor.cwd();
	const moved = (path: string): string =>
		(isAbsolute(path) ? path : relative(now, resolve(old, path)));
	for (const window of Windows.allWindows(editor)) {
		window.jumps = window.jumps.map((jump) =>
			(jump.path === undefined ? jump : {...jump, path: moved(jump.path)}));
	}
	editor.ex.lastDir = old;
	// A tree that showed the old directory shows the new one.
	if (editor.sidebar.tree?.root === old) {
		editor.sidebar.tree.setRoot(now);
	}
	Plugging.tell(editor, "refresh");
	editor.info(now);
}

// :ab and :iab swap a typed word for another once the word ends.
export function abbreviate(editor: Editor, name: string, arg: string): boolean {
	const parts =
		/^(i|c)?(nore)?(un)?ab(?:b(?:r(?:e(?:v(?:i(?:a(?:te?)?)?)?)?)?)?)?$/.exec(
			name,
		) ?? /^(i|c)?()()abc(?:l(?:e(?:ar?)?)?)?$/.exec(name);
	if (!parts) {
		return false;
	}
	if (name.includes("abc")) {
		editor.insert.abbreviations.clear();
		return true;
	}
	const [, from = "", to = ""] = /^(\S+)\s*(.*)$/.exec(arg) ?? [];
	if (parts[3]) {
		editor.insert.abbreviations.delete(from);
	} else if (from && to) {
		editor.insert.abbreviations.set(from, to);
	} else {
		editor.ui.popup = [
			"```",
			...[...editor.insert.abbreviations].map(([key, value]) =>
				`${key}  ${value}`,
			),
			"```",
		].join("\n");
	}
	return true;
}

// The list in the tree (from :grep, :refs or :errors) is what :cnext
// and its family step through.
export function listCommand(
	editor: Editor,
	name: string,
	arg: string,
): boolean {
	const parts = /^[cl](.+)$/.exec(name);
	if (!parts) {
		return false;
	}
	const is = (full: string, min: number): boolean => parts[1].length >= min &&
		full.startsWith(parts[1]);
	const finder = editor.sidebar.tree?.finder;
	// A list's places, lines or whole files, as a review's are.
	const places = (finder?.matches ?? [])
		.map((match) => match.item)
		.filter((item) => item.path !== undefined);
	if (editor.ex.listOf !== finder) {
		editor.ex.listOf = finder;
		editor.ex.listAt = -1;
	}
	if (is("older", 2) || is("newer", 3)) {
		// The lists the tree has shown, gone back and forth through as Vim's
		// are, each by running its command again. Back from the first of
		// them is the tree.
		const older = parts[1][0] === "o";
		const tree = editor.sidebar.tree;
		// As many steps as there are, up to the count: the list showing is
		// one end of them, and the tree is a step before the first.
		let here = tree?.again;
		let moved = false;
		for (let step = Number(arg) || 1; tree && step > 0; step--) {
			const from = older ? tree.past : tree.ahead;
			if (!from.length && !(older && here)) {
				break;
			}
			if (here) {
				if (older) {
					tree.ahead.unshift(here);
				} else {
					tree.past.push(here);
				}
			}
			here = older ? from.pop() : from.shift();
			moved = true;
		}
		if (!tree || !moved) {
			editor.error(
				older ? "No list before this one" : "No list after this one",
			);
		} else if (here) {
			tree.awaited = here;
			ex(editor, here.slice(1));
		} else {
			tree.stopFind();
		}
		return true;
	}
	if (is("do", 2) || is("fdo", 3)) {
		// :cdo runs a command at every place in the list, and :cfdo once in
		// every file of it.
		const files = parts[1][0] === "f";
		if (!places.length) {
			editor.error("E42: No list. Use :grep, :refs or :errors");
			return true;
		}
		if (!arg) {
			editor.error("E471: Argument required");
			return true;
		}
		// Lines a command adds or removes shift the places below it.
		const shifts = new Map<string, number>();
		for (const [index, item] of places.entries()) {
			const shift = shifts.get(item.path!);
			if (files && shift !== undefined) {
				continue;
			}
			if (
				!editor.goTo(
					editor.shownName(item.path!),
					files ? 0 : Math.max(0, (item.line ?? 0) + (shift ?? 0)),
					files ? 0 : (item.col ?? 0),
				)
			) {
				break;
			}
			editor.ex.listAt = index;
			Windows.focusPane(editor, "editor");
			const {buffer} = editor;
			const size = buffer.lines.length;
			editor.ui.message = undefined;
			ex(editor, arg);
			shifts.set(
				item.path!,
				(shift ?? 0) +
				(editor.buffer === buffer ? buffer.lines.length - size : 0),
			);
			if ((editor.ui.message as Message | undefined)?.error) {
				break;
			}
		}
		return true;
	}
	let to: number;
	if (name === "cc" || name === "ll") {
		to = arg ? Number(arg) - 1 : Math.max(0, editor.ex.listAt);
	} else if (is("next", 1)) {
		to = editor.ex.listAt + (Number(arg) || 1);
	} else if (is("previous", 1) || is("Next", 1)) {
		to = editor.ex.listAt - (Number(arg) || 1);
	} else if (is("first", 3) || is("rewind", 1)) {
		to = 0;
	} else if (is("last", 2)) {
		to = places.length - 1;
	} else if (is("open", 2) || is("window", 1)) {
		if (finder) {
			Sidebar.openTree(editor);
			Windows.focusPane(editor, "tree");
		} else {
			editor.error("No list. Use :grep, :refs or :errors");
		}
		return true;
	} else if (is("close", 2)) {
		Sidebar.closeTree(editor);
		return true;
	} else if (is("list", name[0] === "c" ? 1 : 2)) {
		editor.ui.popup = [
			"```",
			...places.map((item, index) =>
				`${index === editor.ex.listAt ? ">" : " "}${String(index + 1).padStart(3)} ${editor.displayPath(item.path!)}:${item.label}`,
			),
			"```",
		].join("\n");
		return true;
	} else {
		return false;
	}
	if (!places.length) {
		editor.error("E42: No list. Use :grep, :refs or :errors");
		return true;
	}
	if (!places[to]) {
		editor.error("E553: No more items");
		return true;
	}
	const item = places[to];
	const said = `(${to + 1} of ${places.length}) ${item.label.trim()}`;
	// A whole file is opened as the tree opens it: as the page a list
	// shows for it, if it has one.
	if (item.line === undefined) {
		Windows.focusPane(editor, "editor");
		Sidebar.treeAction(editor, {type: "open", path: item.path!, stay: false});
		editor.ex.listAt = to;
		editor.info(said);
		return true;
	}
	editor.setJump();
	if (editor.goTo(editor.shownName(item.path!), item.line, item.col ?? 0)) {
		editor.ex.listAt = to;
		Windows.focusPane(editor, "editor");
		editor.info(said);
	}
	return true;
}

// Runs the commands :autocmd attached to something happening to a file.
export function fire(
	editor: Editor,
	event: string,
	name: string | undefined,
): void {
	if (!editor.ex.autocmds.length || editor.ex.firing > 5) {
		return;
	}
	editor.ex.firing++;
	try {
		for (const auto of editor.ex.autocmds) {
			if (
				auto.events.includes(event) &&
				(auto.pattern === "*" ||
					(name !== undefined &&
						(auto.pattern === name || globRegExp(auto.pattern).test(name))))
			) {
				ex(editor, auto.command);
			}
		}
	} finally {
		editor.ex.firing--;
	}
}

// A line named in a command's argument: 0, 12, ., $, 'a, each with +N or -N.
export function lineAddress(
	window: EditorWindow,
	text: string,
): number | undefined {
	const parts = /^(\d+|\.|\$|'.)?\s*([+-]\d*)?$/.exec(text.trim());
	if (!parts || (!parts[1] && !parts[2])) {
		return undefined;
	}
	const [, base, shift] = parts;
	const mark = base?.startsWith("'")
		? window.buffer.getMark(base[1])
		: undefined;
	if (base?.startsWith("'") && !mark) {
		return undefined;
	}
	const line = base === undefined || base === "."
		? window.cursor.line
		: base === "$" ? window.buffer.last : mark ? mark.line : Number(base) - 1;
	const by = shift
		? (shift.length === 1 ? 1 : Number(shift.slice(1))) *
			(shift[0] === "-" ? -1 : 1)
		: 0;
	const at = line + by;
	return at < -1 || at > window.buffer.last ? undefined : at;
}

// :g/pattern/command runs a command on every line that matches, and
// :v on every line that doesn't.
export function global(
	editor: Editor,
	range: [number, number],
	text: string,
	inverse: boolean,
): void {
	const delimiter = text.trimStart()[0];
	if (!delimiter || /[\w\s"|]/.test(delimiter)) {
		editor.error("E35: No previous regular expression");
		return;
	}
	const body = text.trimStart().slice(1);
	let end = 0;
	while (end < body.length && body[end] !== delimiter) {
		end += body[end] === "\\" ? 2 : 1;
	}
	const pattern = body.slice(0, end) || editor.search.last?.pattern;
	const command = body.slice(end + 1).trim();
	if (!pattern || !command) {
		editor.error("Use :g/pattern/command");
		return;
	}
	let regexp: RegExp;
	try {
		regexp = vimToRegExp(pattern, editor.options);
	} catch (_err) {
		editor.error(`E383: Invalid search string: ${pattern}`);
		return;
	}
	const found: number[] = [];
	for (let line = range[0]; line <= range[1]; line++) {
		regexp.lastIndex = 0;
		if (regexp.test(editor.buffer.lines[line]) !== inverse) {
			found.push(line);
		}
	}
	if (!found.length) {
		editor.error(`E486: Pattern not found: ${pattern}`);
		return;
	}
	// Lines the command adds or removes shift the ones still to come.
	let offset = 0;
	for (const line of found) {
		if (line + offset < 0 || line + offset > editor.buffer.last) {
			continue;
		}
		const size = editor.buffer.lines.length;
		editor.window.cursor = {line: line + offset, col: 0};
		ex(editor, command);
		offset += editor.buffer.lines.length - size;
	}
}

// A shell command as typed after !, with % standing for the file's name.
export function shellCommand(editor: Editor, text: string): string | undefined {
	const command = text.trim();
	if (!command) {
		editor.error("Type a shell command after !");
		return undefined;
	}
	if (/(^|[^\\])%/.test(command) && !editor.buffer.filename) {
		editor.error("E499: Empty file name for '%'");
		return undefined;
	}
	const name = `'${(editor.buffer.filename ?? "").replaceAll("'", "'\\''")}'`;
	return command.replace(/\\%|%/g, (found) => (found === "%" ? name : "%"));
}

export function shellOutput(
	editor: Editor,
	command: string,
	input?: string,
): string[] | undefined {
	if (!editor.host.exec) {
		editor.error("Shell commands aren't available here");
		return undefined;
	}
	const {output, ok} = editor.host.exec(command, input);
	if (!ok) {
		editor.error(output.trim().split("\n")[0] || `${command} failed`);
		return undefined;
	}
	return output ? output.replace(/\n$/, "").split("\n") : [];
}

export function set(editor: Editor, arg: string): void {
	const clipboard = /^(?:clipboard|cb)(\?|=(.*))?$/.exec(arg);
	if (clipboard) {
		if (clipboard[1] === undefined || clipboard[1] === "?") {
			editor.info(`  clipboard=${editor.clipboard.text}`);
		} else if (["", "unnamed", "unnamedplus"].includes(clipboard[2])) {
			editor.clipboard.text = clipboard[2];
		} else {
			editor.error(
				`E474: Invalid argument: ${arg} (use unnamedplus, unnamed, or nothing)`,
			);
		}
		return;
	}
	const foldmethod = /^(?:foldmethod|fdm)(\?|=(.*))?$/.exec(arg);
	if (foldmethod) {
		if (foldmethod[1] === undefined || foldmethod[1] === "?") {
			editor.info(`  foldmethod=${editor.buffer.foldmethod}`);
		} else if (
			foldmethod[2] === "manual" ||
			foldmethod[2] === "indent" ||
			foldmethod[2] === "syntax"
		) {
			Folding.setFoldmethod(editor, foldmethod[2]);
		} else {
			editor.error(
				`E474: Invalid argument: ${arg} (use syntax, indent, or manual)`,
			);
		}
		return;
	}
	const filetype = /^(?:filetype|ft)=(.*)$/.exec(arg);
	if (filetype) {
		if (filetype[1] && !FILETYPES.includes(filetype[1])) {
			editor.error(
				`No syntax for "${filetype[1]}". Known: ${FILETYPES.join(", ")}`,
			);
			return;
		}
		editor.buffer.filetype = filetype[1];
		return;
	}
	if (
		arg === "ft?" || arg === "filetype?" || arg === "ft" || arg === "filetype"
	) {
		editor.info(`  filetype=${editor.buffer.filetype}`);
		return;
	}
	if (!arg || arg === "all") {
		const changed = Object.entries(editor.options)
			.map(([key, value]) =>
				(typeof value === "boolean"
					? (value ? key : `no${key}`)
					: `${key}=${value}`))
			.join("  ");
		editor.info(changed);
		return;
	}
	const shown: string[] = [];
	for (const item of arg.split(/\s+/)) {
		const match = /^(no|inv)?([a-z]+)(!|\?|&|[=:](.*))?$/.exec(item);
		const own = match && BUFFER_OPTIONS[match[2]];
		if (match && own) {
			// The buffer's own, as in Vim: each file has its say.
			const [, prefix, , suffix, value] = match;
			if (value !== undefined) {
				editor.error(`E474: Invalid argument: ${item}`);
				return;
			}
			const current = editor.buffer[own];
			if (suffix === "?") {
				shown.push(current ? own : `no${own}`);
			} else {
				editor.buffer[own] = prefix === "inv" || suffix === "!"
					? !current
					: prefix !== "no";
			}
			continue;
		}
		const key = match && OPTION_NAMES[match[2]];
		if (match && !key && INERT_OPTIONS.has(match[2])) {
			continue;
		}
		if (!match || !key) {
			editor.error(`E518: Unknown option: ${item}`);
			return;
		}
		const [, prefix, , suffix, value] = match;
		const current = editor.options[key];
		if (typeof current === "boolean") {
			if (value !== undefined) {
				editor.error(`E474: Invalid argument: ${item}`);
				return;
			}
			// 'linebreak' is the buffer's as well: the one showing goes as
			// it's told, whether writing or code, and code opened after.
			const now = key === "linebreak" ? Screen.breaksAtBlanks(editor) : current;
			if (suffix === "?") {
				shown.push(now ? key : `no${key}`);
				continue;
			}
			const set = prefix === "inv" || suffix === "!" ? !now : prefix !== "no";
			(editor.options[key] as boolean) = set;
			if (key === "linebreak") {
				editor.buffer.linebreak = set;
			}
		} else {
			if (prefix) {
				editor.error(`E474: Invalid argument: ${item}`);
				return;
			}
			if (value === undefined) {
				shown.push(`${key}=${current}`);
				continue;
			}
			const number = Number(value);
			if (
				value === "" ||
				!Number.isInteger(number) ||
				number < (key === "softtabstop" ? -1 : 0) ||
				(key === "tabstop" && number === 0)
			) {
				editor.error(`E521: Number required after =: ${item}`);
				return;
			}
			(editor.options[key] as number) = number;
		}
	}
	Folding.foldOptionsChanged(editor);
	if (shown.length) {
		editor.info(shown.join("  "));
	}
}
