// Insert mode: the keys typed into the text, what's done when it ends,
// and completion, from words, lines, file names and the language server.
import {dirname, resolve} from "node:path";

import * as Commands from "./commands.ts";
import type {Editor} from "./editor.ts";
import {insert as insertKeys} from "./keys.ts";
import type {Completion} from "./lsp.ts";
import * as Objects from "./objects.ts";
import * as Plugging from "./plugging.ts";
import * as Symbols from "./symbols.ts";
import {
	charEnd,
	charStart,
	colFromDisplay,
	displayCol,
	isChar,
	leading,
	PAIRS,
	type Pos,
} from "./text.ts";
import type {Entry} from "./tree.ts";
import type {EditorWindow} from "./windows.ts";

export interface InsertState {
	// Inserting: what's been typed since it began, and the words on offer.
	// <C-o> in insert mode: one normal command, then back to inserting.
	once: Pos | undefined;
	literal: boolean;
	register: boolean;
	ctrlX: boolean;
	keys: string[];
	count: number;
	prelude: (() => void) | undefined;
	repeating: boolean;
	lastInserted: string;
	replaced: Array<string | undefined>;
	// Text typed at the top of a block is repeated down these lines.
	block: {
		from: number;
		to: number;
		column: number;
		append: boolean;
		start: Pos;
	} |
		undefined;
	// The words on offer for what is being typed; index is which one is in
	// the text, and one past the last means what was typed.
	completion: {
		line: number;
		start: number;
		end: number;
		prefix: string;
		items: Completion[];
		index: number;
	} | undefined;
	menuShown: boolean;
	completeTimer: ReturnType<typeof setTimeout> | undefined;
	abbreviations: Map<string, string>;
}

export function startInsert(
	editor: Editor,
	count: number,
	prelude?: () => void,
): void {
	editor.mode = "insert";
	editor.insert.keys = [];
	editor.insert.count = count;
	editor.insert.prelude = prelude;
	editor.insert.block = undefined;
	editor.ui.message = undefined;
}

export function insertKey(editor: Editor, key: string): void {
	if (editor.repeat.dotRecording && !editor.repeat.dotReplaying) {
		editor.repeat.dotRecording.push(key);
	}
	if (key === "<Esc>" || key === "<C-c>") {
		finishInsert(editor, key === "<Esc>");
		return;
	}
	if (
		key === "<C-o>" &&
		!editor.insert.literal &&
		!editor.insert.register &&
		!editor.insert.ctrlX
	) {
		editor.insert.once = {...editor.window.cursor};
		editor.mode = "normal";
		return;
	}
	if (!editor.insert.repeating) {
		editor.insert.keys.push(key);
	}
	if (!editor.insert.literal && !editor.insert.register) {
		if (key === "<C-]>") {
			if (!expand(editor, false)) {
				editor.info("Nothing to expand before the cursor");
			}
			return;
		}
		// After a symbol's name Tab is the key for it, as Lean's editors
		// have it.
		if (key === "<Tab>" && expand(editor, true)) {
			return;
		}
	}
	if (
		editor.insert.abbreviations.size &&
		(key === "<CR>" ||
			key === "<Tab>" ||
			(isChar(key) && !/[\p{L}\p{N}_]/u.test(key)))
	) {
		const text = editor.buffer.lines[editor.window.cursor.line];
		const word = /[\p{L}\p{N}_]+$/u.exec(
			text.slice(0, editor.window.cursor.col),
		)?.[0];
		const full = word === undefined
			? undefined
			: editor.insert.abbreviations.get(word);
		if (word !== undefined && full !== undefined) {
			editor.change();
			const start = editor.window.cursor.col - word.length;
			editor.buffer.lines[editor.window.cursor.line] =
				text.slice(0, start) + full + text.slice(editor.window.cursor.col);
			editor.window.cursor.col = start + full.length;
		}
	}
	insertEdit(editor, key);
	wrapTyped(editor, key);
	completeTyped(editor, key);
	editor.window.want = displayCol(
		editor.buffer.lines[editor.window.cursor.line],
		editor.window.cursor.col,
		editor.options.tabstop,
	);
}

// Puts what the text before the cursor stands for in its place: for a
// backslash and a name, the symbol of that name, or of the shortest name
// beginning so; for an abbreviation, unless only symbols are wanted, what
// it's short for. Whether there was anything to put.
function expand(editor: Editor, symbols: boolean): boolean {
	const {line, col} = editor.window.cursor;
	const text = editor.buffer.lines[line];
	const before = text.slice(0, col);
	const named = /\\([^\s\\]+)$/.exec(before);
	const found = named ? Symbols.symbol(named[1]) : undefined;
	const word = /[\p{L}\p{N}_]+$/u.exec(before)?.[0];
	const full = word === undefined || symbols
		? undefined
		: editor.insert.abbreviations.get(word);
	const put = found && named
		? {from: named.index, ...found}
		: full !== undefined && word !== undefined
		? {from: col - word.length, text: full, at: full.length}
		: undefined;
	if (!put) {
		return false;
	}
	editor.change();
	editor.buffer.lines[line] =
		text.slice(0, put.from) + put.text + text.slice(col);
	editor.window.cursor.col = put.from + put.at;
	return true;
}

// With textwidth set, a line typed past it breaks at its last space.
export function wrapTyped(editor: Editor, key: string): void {
	const {textwidth, tabstop} = editor.options;
	const {line, col} = editor.window.cursor;
	const text = editor.buffer.lines[line];
	if (
		!textwidth ||
		!isChar(key) ||
		key === " " ||
		col !== text.length ||
		displayCol(text, col, tabstop) <= textwidth
	) {
		return;
	}
	const indent = leading(text);
	const at = text.lastIndexOf(" ", colFromDisplay(text, textwidth, tabstop));
	if (at <= indent.length) {
		return;
	}
	const tail = text.slice(at + 1);
	editor.change();
	editor.buffer.lines.splice(
		line,
		1,
		text.slice(0, at).trimEnd(),
		indent + tail,
	);
	editor.window.cursor = {line: line + 1, col: indent.length + tail.length};
}

export function finishInsert(editor: Editor, repeat: boolean): void {
	editor.repeat.dotRecording = undefined;
	editor.insert.lastInserted = editor.insert.keys.map((key) =>
		(key === "<CR>" ? "\n" : key === "<Tab>" ? "\t" : isChar(key) ? key : ""))
		.join("");
	const times = editor.insert.count - 1;
	editor.insert.count = 1;
	if (repeat && times > 0) {
		editor.insert.repeating = true;
		try {
			for (let i = 0; i < times; i++) {
				editor.insert.prelude?.();
				for (const key of editor.insert.keys) {
					insertEdit(editor, key);
				}
			}
		} finally {
			editor.insert.repeating = false;
		}
	}
	const block = editor.insert.block;
	editor.insert.block = undefined;
	if (
		block &&
		editor.window.cursor.line === block.start.line &&
		editor.window.cursor.col > block.start.col
	) {
		const {tabstop} = editor.options;
		const typed = editor.buffer.lines[block.start.line].slice(
			block.start.col,
			editor.window.cursor.col,
		);
		editor.change();
		for (let i = block.from; i <= Math.min(block.to, editor.buffer.last); i++) {
			let text = editor.buffer.lines[i];
			const width = displayCol(text, text.length, tabstop);
			if (block.column !== Infinity && width < block.column) {
				if (!block.append) {
					continue;
				}
				text += " ".repeat(block.column - width);
			}
			const at = block.column === Infinity
				? text.length
				: colFromDisplay(text, block.column, tabstop);
			editor.buffer.lines[i] = text.slice(0, at) + typed + text.slice(at);
		}
		editor.window.cursor = {line: block.start.line, col: block.start.col + 1};
	}
	editor.mode = "normal";
	Commands.fire(editor, "InsertLeave", editor.buffer.filename);
	editor.buffer.marks.set("^", {...editor.window.cursor});
	editor.window.cursor.col = charStart(
		editor.buffer.lines[editor.window.cursor.line],
		editor.window.cursor.col,
	);
	editor.window.want = displayCol(
		editor.buffer.lines[editor.window.cursor.line],
		editor.window.cursor.col,
		editor.options.tabstop,
	);
}

export function wordBefore(window: EditorWindow): string {
	return /[\p{L}\p{N}_]*$/u.exec(
		window.buffer.lines[window.cursor.line].slice(0, window.cursor.col),
	)![0];
}

// Words in the open buffers that begin with what is typed, nearest first.
export function wordItems(editor: Editor, prefix: string): Completion[] {
	const {line, col} = editor.window.cursor;
	const found = new Map<string, number>();
	const collect = (lines: string[], near: number | undefined): void => {
		for (let i = 0; i < lines.length; i++) {
			for (const [word] of lines[i].matchAll(/[\p{L}_][\p{L}\p{N}_]*/gu)) {
				if (word.length > prefix.length && word.startsWith(prefix)) {
					const distance = near === undefined ? Infinity : Math.abs(i - near);
					found.set(word, Math.min(found.get(word) ?? Infinity, distance));
				}
			}
		}
	};
	collect(
		editor.buffer.lines.map((other, index) =>
			(index === line
				? other.slice(0, col - prefix.length) + " " + other.slice(col)
				: other)),
		line,
	);
	for (const buffer of editor.buffers) {
		if (Array.isArray(buffer.lines) && buffer.lines !== editor.buffer.lines) {
			collect(buffer.lines as string[], undefined);
		}
	}
	return [...found]
		.sort((a, b) => a[1] - b[1])
		.map(([word]) => ({label: word, insert: word}));
}

export function completing(editor: Editor): boolean {
	const state = editor.insert.completion;
	return state !== undefined &&
		state.line === editor.window.cursor.line &&
		state.end === editor.window.cursor.col;
}

export function startCompletion(
	editor: Editor,
	items: Completion[],
	prefix: string,
): void {
	const {line, col} = editor.window.cursor;
	editor.insert.completion = {
		line,
		start: col - prefix.length,
		end: col,
		prefix,
		items,
		index: items.length,
	};
}

// Puts the next or previous word on offer into the text; going past
// either end brings back what was typed.
export function stepCompletion(editor: Editor, step: number): void {
	const state = editor.insert.completion!;
	const {line} = state;
	const text = editor.buffer.lines[line];
	const size = state.items.length + 1;
	state.index = (((state.index + step) % size) + size) % size;
	const word = state.items[state.index]?.insert ?? state.prefix;
	editor.change();
	editor.buffer.lines[line] =
		text.slice(0, state.start) + word + text.slice(state.end);
	state.end = state.start + word.length;
	editor.window.cursor = {line, col: state.end};
	showMenu(editor);
}

export function showMenu(editor: Editor): void {
	const state = editor.insert.completion;
	if (!state?.items.length) {
		return;
	}
	const count = state.items.length;
	const from = Math.max(0, Math.min(state.index - 5, count - 10));
	const rows = state
		.items.slice(from, from + 10)
		.map((item, index) =>
			`${from + index === state.index ? ">" : " "} ${item.label}${item.detail ? `  ${item.detail}` : ""}`.slice(
				0,
				70,
			),
		);
	editor.ui.popup = ["```menu", ...rows, "```"].join("\n");
	editor.insert.menuShown = true;
}

// <C-n> and <C-p> finish the word being typed with one from the open
// buffers; pressing again goes to the next or previous.
export function completeWord(editor: Editor, step: number): void {
	if (!completing(editor)) {
		const prefix = wordBefore(editor.window);
		const items = wordItems(editor, prefix);
		if (!items.length) {
			editor.error("No matching word");
			return;
		}
		startCompletion(editor, items, prefix);
	}
	stepCompletion(editor, step);
}

// <C-x><C-l> finishes the line with another line that starts the same.
export function completeLine(editor: Editor): void {
	const {line, col} = editor.window.cursor;
	const prefix = editor.buffer.lines[line].slice(0, col).trimStart();
	const lines = new Set(
		editor.buffer.lines.filter((_, index) => index !== line)
			.map((text) => text.trim())
			.filter((text) => text.length > prefix.length && text.startsWith(prefix)),
	);
	if (!lines.size) {
		editor.error("No matching line");
		return;
	}
	startCompletion(
		editor,
		[...lines].map((text) => ({label: text, insert: text})),
		prefix,
	);
	stepCompletion(editor, 1);
}

// <C-x><C-f> finishes the file name being typed.
export function completeFile(editor: Editor): void {
	const {line, col} = editor.window.cursor;
	const word = /[^\s"'`(){}[\]<>=,;]*$/.exec(
		editor.buffer.lines[line].slice(0, col),
	)![0];
	const slash = word.lastIndexOf("/");
	const dir = word.slice(0, slash + 1);
	const name = word.slice(slash + 1);
	const {home} = editor.host;
	const base = editor.buffer.path === undefined
		? editor.cwd()
		: dirname(editor.buffer.path);
	let entries: Entry[] = [];
	for (const root of dir.startsWith("~/") && home
		? [home + dir.slice(1)]
		: [resolve(base, dir), resolve(editor.cwd(), dir)]) {
		try {
			entries = editor.host.list?.(root) ?? [];
		} catch (_err) {
			entries = [];
		}
		if (entries.length) {
			break;
		}
	}
	const items = entries
		.filter(
			(entry) => entry.name.startsWith(name) &&
				(name.startsWith(".") || !entry.name.startsWith(".")),
		)
		.map((entry) => ({
			label: entry.name + (entry.directory ? "/" : ""),
			insert: entry.name + (entry.directory ? "/" : ""),
		}))
		.sort((a, b) => (a.label < b.label ? -1 : 1));
	if (!items.length) {
		editor.error("No matching file name");
		return;
	}
	startCompletion(editor, items, name);
	stepCompletion(editor, 1);
}

// <C-x><C-o> asks the language server what could go here. When asked
// for while typing, its answers join the words already on offer.
export function completeFromServer(editor: Editor, typing = false): void {
	const {host} = editor;
	const revision = editor.buffer.revisionCounter;
	const {filename} = editor.buffer;
	const {line, col} = editor.window.cursor;
	const prefix = wordBefore(editor.window);
	// A language server and plugins are asked alike, and what each
	// offers goes into one menu.
	const asked: Array<Promise<Completion[]>> = [];
	if (
		host.completion &&
		filename !== undefined &&
		host.hasLanguageServer?.(filename)
	) {
		asked.push(
			host.completion(filename, editor.buffer.lines.join("\n"), line, col),
		);
	}
	const record = editor.buffer;
	for (const {name, plugged} of editor.plugins.plugged) {
		const offered =
			plugged.complete && Plugging.ask(editor,
				name,
				"complete",
				() => plugged.complete?.(
					Plugging.pluginBuffer(editor, record, name),
					{line, col},
					prefix,
				),
			);
		if (offered) {
			asked.push(
				Promise.resolve(offered)
					.then((items) =>
						items.map((item) => ({...item, insert: item.insert ?? item.label})),
					),
			);
		}
	}
	if (!asked.length) {
		if (!typing) {
			editor.error("No completions");
		}
		return;
	}
	if (!typing) {
		editor.info("Completing...");
	}
	const here = (): boolean => editor.buffer.filename === filename &&
		editor.buffer.revisionCounter === revision &&
		editor.mode === "insert" &&
		editor.window.cursor.line === line &&
		editor.window.cursor.col === col;
	// One source that fails doesn't cost the others their answers.
	const failures: unknown[] = [];
	Promise.all(
		asked.map((each) =>
			each.catch((error: unknown) => {
				failures.push(error);
				return [];
			})),
	).then((answers) => {
		if (!here()) {
			return;
		}
		const found = answers.flat();
		if (failures.length && !found.length) {
			throw failures[0];
		}
		const typed = prefix.toLowerCase();
		const items = found
			.filter(
				(item) => item.label.toLowerCase().startsWith(typed) &&
					item.insert !== prefix,
			)
			.slice(0, 200);
		if (typing) {
			const state = editor.insert.completion;
			if (state && state.index !== state.items.length) {
				return;
			}
			const known = new Set(items.map((item) => item.insert));
			startCompletion(
				editor,
				[
					...items,
					...(state?.items ?? []).filter((item) => !known.has(item.insert)),
				],
				prefix,
			);
			showMenu(editor);
		} else if (items.length) {
			editor.ui.message = undefined;
			startCompletion(editor, items, prefix);
			stepCompletion(editor, 1);
			editor.commitStep();
		} else {
			editor.error("No completions");
		}
		host.redraw?.();
	}).catch((error: Error) => {
		if (!typing && here()) {
			editor.error(error.message);
			host.redraw?.();
		}
	});
}

// With autocomplete set, the menu follows the typing: words at once,
// and the language server's answers a moment later.
export function completeTyped(editor: Editor, key: string): void {
	clearTimeout(editor.insert.completeTimer);
	if (
		!editor.options.autocomplete ||
		editor.mode !== "insert" ||
		editor.repeat.replaying ||
		editor.insert.repeating ||
		!/^[\p{L}\p{N}_.]$/u.test(key)
	) {
		return;
	}
	const prefix = wordBefore(editor.window);
	if (prefix.length < 2 && key !== ".") {
		return;
	}
	startCompletion(
		editor,
		prefix.length >= 2 ? wordItems(editor, prefix).slice(0, 50) : [],
		prefix,
	);
	showMenu(editor);
	editor.insert.completeTimer = setTimeout(() =>
		completeFromServer(editor, true), 120);
	editor.insert.completeTimer.unref?.();
}

export function insertEdit(editor: Editor, key: string): void {
	const {line, col} = editor.window.cursor;
	const text = editor.buffer.lines[line];
	if (editor.insert.register) {
		editor.insert.register = false;
		const register = editor.getRegister(key);
		if (register) {
			editor.window.cursor = editor.insertText(
				editor.window.cursor,
				register.text + (register.linewise ? "\n" : ""),
			);
		}
		return;
	}
	if (editor.insert.literal) {
		editor.insert.literal = false;
		if (key === "<Tab>" || isChar(key)) {
			typeText(editor, key === "<Tab>" ? "\t" : key);
		}
		return;
	}
	if (editor.insert.ctrlX) {
		editor.insert.ctrlX = false;
		if (key === "<C-o>") {
			completeFromServer(editor);
		} else if (key === "<C-n>" || key === "<C-p>") {
			completeWord(editor, key === "<C-n>" ? 1 : -1);
		} else if (key === "<C-l>") {
			completeLine(editor);
		} else if (key === "<C-f>") {
			completeFile(editor);
		}
		return;
	}
	if (key === "<C-n>" || key === "<C-p>") {
		completeWord(editor, key === "<C-n>" ? 1 : -1);
		return;
	}
	if (completing(editor) && editor.insert.completion!.items.length) {
		const state = editor.insert.completion!;
		if (key === "<Down>" || key === "<Up>") {
			stepCompletion(editor, key === "<Down>" ? 1 : -1);
			return;
		}
		if (key === "<C-y>") {
			editor.insert.completion = undefined;
			return;
		}
		if (key === "<C-e>") {
			stepCompletion(editor, state.items.length - state.index);
			editor.insert.completion = undefined;
			editor.ui.popup = undefined;
			return;
		}
	}
	editor.insert.completion = undefined;
	if (key === "<C-x>") {
		editor.insert.ctrlX = true;
		return;
	}
	if (key === "<C-s>") {
		// <C-s> shows what the call being typed takes.
		const {host} = editor;
		const revision = editor.buffer.revisionCounter;
		const {filename} = editor.buffer;
		if (
			!host.signature ||
			filename === undefined ||
			!host.hasLanguageServer?.(filename)
		) {
			editor.error("No signature help for this file");
			return;
		}
		const {line, col} = editor.window.cursor;
		host.signature(filename, editor.buffer.lines.join("\n"), line, col).then(
			(text) => {
				if (
					editor.buffer.filename !== filename ||
					editor.buffer.revisionCounter !== revision ||
					editor.window.cursor.line !== line ||
					editor.window.cursor.col !== col
				) {
					return;
				}
				if (text) {
					editor.ui.popup = text;
					editor.insert.menuShown = true;
				} else {
					editor.info("No signature help here");
				}
				host.redraw?.();
			},
			() => {},
		);
		return;
	}
	if (Object.hasOwn(insertKeys, key)) {
		insertKeys[key](editor, {key, line, col, text});
		return;
	}
	if (!isChar(key)) {
		return;
	}
	if (
		editor.mode === "insert" &&
		editor.options.autoindent &&
		")]}".includes(key) &&
		text.slice(0, col).trim() === "" &&
		col === text.length
	) {
		// A closing bracket alone on its line lines up with the line that opened it.
		const open = key === ")" ? "(" : key === "]" ? "[" : "{";
		const opener = Objects.scanBracket(
			editor.buffer,
			{line, col: Math.max(0, col - 1)},
			open,
			key,
			false,
		);
		if (opener && opener.line < line) {
			const indent = leading(editor.buffer.lines[opener.line]);
			editor.change();
			editor.buffer.lines[line] = indent + key;
			editor.window.cursor.col = indent.length + 1;
			return;
		}
	}
	if (editor.options.autopairs && editor.mode === "insert") {
		const next = text[col] ?? "";
		if (")]}\"'`".includes(key) && next === key) {
			editor.window.cursor.col = col + 1;
			return;
		}
		const close = PAIRS[key];
		const quote = close === key;
		if (
			close &&
			(next === "" || /[\s)\]}>,;]/.test(next)) &&
			!(quote && /[\w\\]/.test(text[col - 1] ?? ""))
		) {
			typeText(editor, key + close);
			editor.window.cursor.col = col + 1;
			return;
		}
	}
	typeText(editor, key);
}

export function typeText(editor: Editor, chars: string): void {
	const {line, col} = editor.window.cursor;
	const text = editor.buffer.lines[line];
	editor.change();
	if (editor.mode === "replace") {
		let end = col;
		for (const _ of chars) {
			const next = charEnd(text, end);
			editor.insert.replaced.push(
				end < text.length ? text.slice(end, next) : undefined,
			);
			end = next;
		}
		editor.buffer.lines[line] = text.slice(0, col) + chars + text.slice(end);
	} else {
		editor.buffer.lines[line] = text.slice(0, col) + chars + text.slice(col);
	}
	editor.window.cursor.col = col + chars.length;
}
