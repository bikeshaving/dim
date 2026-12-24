// Operators: reading one and what it's to work on, and doing it to a
// range of text. Deleting, changing, copying, shifting, joining, putting
// and the rest, with surrounding and re-indenting among them.
import type {Buffer} from "./buffer.ts";
import * as CommandLine from "./cmdline.ts";
import {
	commentMarks,
	type Editor,
	type KeyReader,
	type Motion,
	type Options,
	type Parsed,
	type Range,
	surroundPair,
	TREE,
} from "./editor.ts";
import * as Folding from "./folding.ts";
import * as Insert from "./insert.ts";
import * as Language from "./language.ts";
import * as Objects from "./objects.ts";
import * as Plugging from "./plugging.ts";
import * as Screen from "./screen.ts";
import {
	before,
	charClass,
	charEnd,
	colFromDisplay,
	displayCol,
	firstNonBlank,
	insideChar,
	isChar,
	leading,
	type Pos,
	spanWhitespace,
	toggleCase,
	vimToRegExp,
	wrapParagraphs,
} from "./text.ts";
import type {EditorWindow} from "./windows.ts";

export function parseOperator(
	editor: Editor,
	operator: string,
	k: KeyReader,
	register: string | undefined,
	count: number | undefined,
): Parsed | null {
	const parsedCount = editor.parseCount(k, k.next());
	let key = parsedCount.key;
	const total = count === undefined && parsedCount.count === undefined
		? undefined
		: (count ?? 1) * (parsedCount.count ?? 1);
	const n = total ?? 1;
	const keys = Plugging.boundKeys(editor, key, k, (bound) => !!bound.move);
	if (keys.length > 1) {
		key = keys.join("");
	} else if (key === "g" || key === "z" || key === "[" || key === "]") {
		key += k.next();
	}
	if (operator === "c" && key === "r") {
		return {
			run: () => {
				const word = Objects.wordUnderCursor(
					editor.buffer,
					editor.window.cursor,
				);
				if (!word || charClass(word.text[0], false) !== 2) {
					editor.error("E348: No string under cursor");
					return;
				}
				const text = editor.buffer.lines[editor.window.cursor.line];
				if (
					editor.window.cursor.col < word.start ||
					editor.window.cursor.col >= word.start + word.text.length ||
					charClass(text[editor.window.cursor.col], false) !== 2
				) {
					editor.window.cursor.col = word.start;
				}
				CommandLine.startCmdline(editor, ":", `rename ${word.text}`);
			},
		};
	}
	if (
		key === "s" && (operator === "y" || operator === "d" || operator === "c")
	) {
		return parseSurround(editor, operator, k, n);
	}
	if (key === "gn" || key === "gN") {
		return {
			repeatable: operator !== "y",
			run: () => {
				const match = matchNear(editor, key === "gn");
				if (match) {
					applyOperator(
						editor,
						operator,
						{linewise: false, ...match},
						register,
					);
				}
			},
		};
	}
	const repeatable = operator !== "y" && operator !== "zf";
	const apply = (range: Range | null): void => {
		if (range) {
			applyOperator(editor, operator, range, register);
		}
	};

	if (operator !== "zf" && (key === operator || key === operator.slice(-1))) {
		return {
			repeatable,
			run: () => {
				const from = editor.window.cursor.line;
				apply({
					linewise: true,
					from,
					to: Folding.moveRows(editor.buffer, from, n - 1),
				});
			},
		};
	}
	if (key === "i" || key === "a") {
		const object = k.next();
		return {
			repeatable,
			run: () => apply(Objects.textObject(editor, key, object, n)),
		};
	}
	if (operator === "c" && (key === "w" || key === "W")) {
		const big = key === "W";
		return {repeatable, run: () => apply(changeWordRange(editor, big, n))};
	}
	if (key === "/" || key === "?") {
		// A search after an operator: the pattern is typed up to <CR>.
		let pattern = "";
		for (let next = k.next(); next !== "<CR>"; next = k.next()) {
			if (next === "<BS>") {
				pattern = pattern.slice(0, -1);
			} else if (isChar(next)) {
				pattern += next;
			} else {
				return null;
			}
		}
		const forward = key === "/";
		const search: Motion = {
			kind: "exclusive",
			jump: true,
			move: (from, c) => {
				const text = pattern || editor.search.last?.pattern;
				if (!text) {
					editor.error("E35: No previous regular expression");
					return null;
				}
				editor.search.last = {pattern: text, forward};
				return Objects.findPattern(editor, from, text, forward, c ?? 1);
			},
		};
		return {repeatable, run: () => apply(motionRange(editor, search, total))};
	}
	const motion = editor.parseMotion(key, k);
	if (!motion) {
		return null;
	}
	return {repeatable, run: () => apply(motionRange(editor, motion, total))};
}

// The match of the last search under the cursor, or the next one.
export function matchNear(
	editor: Editor,
	forward: boolean,
): {start: Pos; end: Pos} | null {
	const pattern = editor.search.last?.pattern;
	if (!pattern) {
		editor.error("E35: No previous regular expression");
		return null;
	}
	let regexp: RegExp;
	try {
		regexp = vimToRegExp(pattern, editor.options);
	} catch (_err) {
		return null;
	}
	const {line, col} = editor.window.cursor;
	const on = (
		at: number,
		where: (from: number, to: number) => boolean,
	): {start: Pos; end: Pos} | undefined => {
		for (const match of editor.buffer.lines[at].matchAll(regexp)) {
			if (
				match[0].length && where(match.index, match.index + match[0].length)
			) {
				return {
					start: {line: at, col: match.index},
					end: {line: at, col: match.index + match[0].length},
				};
			}
		}
		return undefined;
	};
	const here = on(line, (from, to) => from <= col && col < to);
	if (here) {
		return here;
	}
	const found = Objects.findPattern(
		editor,
		editor.window.cursor,
		pattern,
		forward,
		1,
	);
	return (found && on(found.line, (from) => from === found.col)) ?? null;
}

// The file name the cursor is on, with the line that follows it as :12.
export function fileUnderCursor(
	window: EditorWindow,
): {name: string; line?: number} | undefined {
	const text = window.buffer.lines[window.cursor.line];
	for (const match of text.matchAll(/([\w./~@+$-]+)(?::(\d+))?/g)) {
		if (
			match.index <= window.cursor.col &&
			window.cursor.col < match.index + match[0].length
		) {
			return {
				name: match[1].replace(/[.:]+$/, ""),
				line: match[2] ? Number(match[2]) - 1 : undefined,
			};
		}
	}
	return undefined;
}

// = lines up each line under the brackets left open above it.
export function reindent(editor: Editor, from: number, to: number): void {
	const step = editor.options.shiftwidth || editor.options.tabstop;
	const net = (text: string): number => {
		const bare = text
			.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, "")
			.replace(/\/\/.*$/, "")
			.replace(/^[)\]}\s]+/, "");
		return (bare.match(/[([{]/g)?.length ?? 0) -
			(bare.match(/[)\]}]/g)?.length ?? 0);
	};
	let above = from - 1;
	while (above >= 0 && !editor.buffer.lines[above].trim()) {
		above--;
	}
	let width = above < 0
		? 0
		: indentWidth(editor.options, leading(editor.buffer.lines[above])) +
			Math.sign(net(editor.buffer.lines[above])) * step;
	editor.change();
	for (let line = from; line <= to; line++) {
		const text = editor.buffer.lines[line].trim();
		if (!text) {
			editor.buffer.lines[line] = "";
			continue;
		}
		const own = Math.max(0, width - (/^[)\]}]/.test(text) ? step : 0));
		editor.buffer.lines[line] = makeIndent(editor.options, own) + text;
		width = Math.max(0, own + Math.sign(net(text)) * step);
	}
	editor.window.cursor = {
		line: from,
		col: firstNonBlank(editor.buffer.lines[from]),
	};
}

// The pair a key asks for; < or t starts a tag, typed up to its >.
export function readSurround(k: KeyReader): [string, string] | null {
	const ch = k.next();
	if (ch !== "<" && ch !== "t") {
		return surroundPair(ch);
	}
	let tag = "";
	for (let next = k.next(); next !== ">" && next !== "<CR>"; next = k.next()) {
		if (next === "<BS>") {
			tag = tag.slice(0, -1);
		} else if (isChar(next)) {
			tag += next;
		} else {
			return null;
		}
	}
	return [`<${tag}>`, `</${tag.split(/\s/)[0]}>`];
}

export function parseSurround(
	editor: Editor,
	operator: string,
	k: KeyReader,
	count: number,
): Parsed | null {
	const pair = (): [string, string] | null => readSurround(k);
	if (operator === "y") {
		let key = k.next();
		let range: () => Range | null;
		if (key === "s") {
			range = () => {
				const {line} = editor.window.cursor;
				const text = editor.buffer.lines[line];
				return {
					linewise: false,
					start: {line, col: firstNonBlank(text)},
					end: {line, col: text.trimEnd().length},
				};
			};
		} else if (key === "i" || key === "a") {
			const object = k.next();
			range = () => Objects.textObject(editor, key, object, count);
		} else {
			if (key === "g") {
				key += k.next();
			}
			const motion = editor.parseMotion(key, k);
			if (!motion) {
				return null;
			}
			range = () => motionRange(editor, motion, count);
		}
		const around = pair();
		return around && {
			repeatable: true,
			run: () => {
				const found = range();
				if (found) {
					surround(editor, found, around);
				}
			},
		};
	}
	const old = k.next();
	const around = operator === "c" ? pair() : ["", ""];
	return around && {
		repeatable: true,
		run: () => {
			const ends = surroundEnds(editor.window, old);
			if (!ends) {
				editor.error(`No surrounding ${old}`);
				return;
			}
			editor.change();
			for (const [end, text] of [
				[ends.close, around[1]],
				[ends.open, around[0]],
			] as const) {
				const line = editor.buffer.lines[end.line];
				editor.buffer.lines[end.line] =
					line.slice(0, end.from) + text.trim() + line.slice(end.to);
			}
			editor.window.cursor = {line: ends.open.line, col: ends.open.from};
		},
	};
}

export function surround(editor: Editor, range: Range, [open, close]: [
	string,
	string,
]): void {
	editor.change();
	if (range.linewise) {
		const indent = leading(editor.buffer.lines[range.from]);
		editor.buffer.lines.splice(range.to + 1, 0, indent + close.trim());
		editor.buffer.lines.splice(range.from, 0, indent + open.trim());
		editor.window.cursor = {line: range.from, col: indent.length};
		return;
	}
	let {end} = range;
	if (end.col === 0 && end.line > range.start.line) {
		end = {line: end.line - 1, col: editor.buffer.lines[end.line - 1].length};
	}
	editor.insertText(end, close);
	editor.insertText(range.start, open);
	editor.window.cursor = {...range.start};
}

// Where the pair around the cursor opens and closes, each on one line.
export function surroundEnds(
	window: EditorWindow,
	ch: string,
): {
	open: {line: number; from: number; to: number};
	close: {line: number; from: number; to: number};
} | null {
	if (ch === "t") {
		const outer = Objects.tagObject(window, false, 1);
		const inner = Objects.tagObject(window, true, 1);
		if (!outer || !inner || outer.linewise || inner.linewise) {
			return null;
		}
		return {
			open: {
				line: outer.start.line,
				from: outer.start.col,
				to: inner.start.line === outer.start.line
					? inner.start.col
					: window.buffer.lines[outer.start.line].length,
			},
			close: {
				line: outer.end.line,
				from: inner.end.line === outer.end.line ? inner.end.col : 0,
				to: outer.end.col,
			},
		};
	}
	const brackets: Record<string, [string, string]> = {
		"(": ["(", ")"],
		")": ["(", ")"],
		b: ["(", ")"],
		"[": ["[", "]"],
		"]": ["[", "]"],
		"{": ["{", "}"],
		"}": ["{", "}"],
		B: ["{", "}"],
		"<": ["<", ">"],
		">": ["<", ">"],
	};
	const bracket = brackets[ch];
	if (bracket) {
		const outer = Objects.bracketObject(
			window,
			false,
			bracket[0],
			bracket[1],
			1,
		);
		if (!outer || outer.linewise) {
			return null;
		}
		return {
			open: {
				line: outer.start.line,
				from: outer.start.col,
				to: outer.start.col + 1,
			},
			close: {line: outer.end.line, from: outer.end.col - 1, to: outer.end.col},
		};
	}
	const inner = Objects.quoteObject(window, true, ch);
	if (!inner || inner.linewise) {
		return null;
	}
	return {
		open: {
			line: inner.start.line,
			from: inner.start.col - 1,
			to: inner.start.col,
		},
		close: {line: inner.end.line, from: inner.end.col, to: inner.end.col + 1},
	};
}

export function changeWordRange(
	editor: Editor,
	big: boolean,
	count: number,
): Range | null {
	const {line, col} = editor.window.cursor;
	const text = editor.buffer.lines[line];
	if (col >= text.length || /\s/.test(text[col])) {
		return motionRange(editor, editor.simpleMotion(big ? "W" : "w"), count);
	}
	const cls = charClass(text[col], big);
	let end = col;
	while (end + 1 < text.length && charClass(text[end + 1], big) === cls) {
		end++;
	}
	let pos: Pos = {line, col: end};
	for (let i = 1; i < count; i++) {
		pos = Objects.wordEnd(editor.buffer, pos, big) ?? pos;
	}
	return {
		linewise: false,
		start: {line, col},
		end: {line: pos.line, col: pos.col + 1},
	};
}

export function motionRange(
	editor: Editor,
	motion: Motion,
	count: number | undefined,
): Range | null {
	const from = {...editor.window.cursor};
	const to = motion.move(from, count, true);
	if (!to) {
		return null;
	}
	if (motion.jump) {
		editor.setJump();
	}
	if (motion.kind === "linewise") {
		return {
			linewise: true,
			from: Math.min(from.line, to.line),
			to: Math.max(from.line, to.line),
		};
	}
	const [start, last] = before(to, from) ? [to, from] : [from, to];
	let end = last;
	if (motion.kind === "inclusive") {
		end = {line: end.line, col: end.col + 1};
	} else if (end.line > start.line && end.col === 0) {
		const atIndent =
			start.col <= leading(editor.buffer.lines[start.line]).length;
		end = {line: end.line - 1, col: editor.buffer.lines[end.line - 1].length};
		if (atIndent && end.line >= start.line) {
			return {linewise: true, from: start.line, to: end.line};
		}
	}
	end = {
		line: end.line,
		col: Math.min(end.col, editor.buffer.lines[end.line].length),
	};
	return {linewise: false, start, end};
}

export function wholeChars(buffer: Buffer, range: Range): Range {
	if (range.linewise) {
		return range;
	}
	const {start, end} = range;
	return {
		...range,
		start: {
			line: start.line,
			col: insideChar(buffer.lines[start.line], start.col)
				? start.col - 1
				: start.col,
		},
		end: {
			line: end.line,
			col: insideChar(buffer.lines[end.line], end.col) ? end.col + 1 : end.col,
		},
	};
}

export function wholeFolds(buffer: Buffer, range: Range): Range {
	if (!buffer.folds.hasClosed) {
		return range;
	}
	let from: number;
	let to: number;
	if (range.linewise) {
		({from, to} = range);
	} else {
		from = range.start.line;
		to = range.end.col === 0 && range.end.line > from
			? range.end.line - 1
			: range.end.line;
	}
	if (!buffer.folds.closedAt(from) && !buffer.folds.closedAt(to)) {
		return range;
	}
	return {
		linewise: true,
		from: Folding.foldStart(buffer, from),
		to: Folding.foldEnd(buffer, to),
	};
}

export function applyOperator(
	editor: Editor,
	operator: string,
	whole: Range,
	register?: string,
): void {
	// What's copied from the tree is the paths of its rows.
	if (editor.window.id === TREE && operator === "y" && editor.sidebar.tree) {
		const [from, to] = whole.linewise
			? [whole.from, whole.to]
			: [whole.start.line, whole.end.line];
		const paths = editor.sidebar.tree.paths(from, to)
			.map((path) => editor.displayPath(path));
		if (paths.length) {
			editor.setRegister(register, `${paths.join("\n")}\n`, true, "yank");
			editor.window.cursor = {line: from, col: editor.window.cursor.col};
			editor.info(
				paths.length === 1
					? `Copied ${paths[0]}`
					: `Copied ${paths.length} paths`,
			);
		}
		return;
	}
	const range = wholeFolds(editor.buffer, wholeChars(editor.buffer, whole));
	const empty =
		!range.linewise &&
		range.start.line === range.end.line &&
		range.start.col === range.end.col;
	switch (operator) {
		case "gq": {
			const [from, to] = range.linewise
				? [range.from, range.to]
				: [
					range.start.line,
					range.end.col === 0 && range.end.line > range.start.line
						? range.end.line - 1
						: range.end.line,
				];
			Language.formatLines(editor, [from, to]);
			return;
		}
		case "gc": {
			const [from, to] = range.linewise
				? [range.from, range.to]
				: [
					range.start.line,
					range.end.col === 0 && range.end.line > range.start.line
						? range.end.line - 1
						: range.end.line,
				];
			// Comments the lines out, or back in when every one of them already is.
			const [open, close] = commentMarks(
				editor.buffer.filetype,
				editor.buffer.filename,
			);
			const lines = editor.buffer.lines.slice(from, to + 1);
			const real = lines.filter((line) => line.trim());
			if (!real.length) {
				return;
			}
			const commented = real.every(
				(line) => line.trim().startsWith(open) &&
					line.trimEnd().endsWith(close),
			);
			const indent = Math.min(...real.map((line) => leading(line).length));
			editor.change();
			for (let i = 0; i < lines.length; i++) {
				const line = lines[i];
				if (!line.trim()) {
					continue;
				}
				if (commented) {
					const start = line.indexOf(open);
					let body = line.slice(start + open.length);
					if (close) {
						body = body.slice(0, body.lastIndexOf(close)).replace(/ $/, "");
					}
					editor.buffer.lines[from + i] =
						line.slice(0, start) + body.replace(/^ /, "");
				} else {
					editor.buffer.lines[from +
						i] = `${line.slice(0, indent)}${open} ${line.slice(indent)}${close && ` ${close}`}`;
				}
			}
			editor.window.cursor = {
				line: from,
				col: firstNonBlank(editor.buffer.lines[from]),
			};
			return;
		}
		case "=":
		case "!":
		case "gw": {
			const [from, to] = range.linewise
				? [range.from, range.to]
				: [
					range.start.line,
					range.end.col === 0 && range.end.line > range.start.line
						? range.end.line - 1
						: range.end.line,
				];
			if (operator === "=") {
				reindent(editor, from, to);
			} else if (operator === "!") {
				CommandLine.startCmdline(
					editor,
					":",
					`${from === editor.window.cursor.line ? "." : from + 1}${to === from ? "" : to === editor.buffer.last ? ",$" : `,${from === editor.window.cursor.line ? `.+${to - from}` : to + 1}`}!`,
				);
			} else {
				const at = {...editor.window.cursor};
				const wrapped = wrapParagraphs(
					editor.buffer.lines.slice(from, to + 1),
					editor.options.textwidth || 79,
				);
				editor.change();
				editor.buffer.lines.splice(from, to - from + 1, ...wrapped);
				editor.window.cursor = at;
			}
			return;
		}
		case "g?": {
			mapRange(editor, range, (text) => text.replace(/[a-zA-Z]/g, (ch) => {
				const base = ch <= "Z" ? 65 : 97;
				return String.fromCharCode(
					((ch.charCodeAt(0) - base + 13) % 26) + base,
				);
			}));
			editor.window.cursor = range.linewise
				? {line: range.from, col: editor.window.cursor.col}
				: {...range.start};
			return;
		}
		case "zf": {
			const [from, to] = range.linewise
				? [range.from, range.to]
				: [
					range.start.line,
					range.end.col === 0 && range.end.line > range.start.line
						? range.end.line - 1
						: range.end.line,
				];
			Folding.createFold(editor, from, to);
			return;
		}
		case "y": {
			if (empty) {
				return;
			}
			editor.setRegister(
				register,
				editor.buffer.rangeText(range),
				range.linewise,
				"yank",
			);
			editor.window.cursor = range.linewise
				? {line: range.from, col: editor.window.cursor.col}
				: {...range.start};
			return;
		}
		case "d": {
			if (empty) {
				return;
			}
			editor.setRegister(
				register,
				editor.buffer.rangeText(range),
				range.linewise,
				"delete",
			);
			editor.deleteRange(range);
			if (range.linewise) {
				const line = Math.min(range.from, editor.buffer.last);
				editor.window.cursor = {
					line,
					col: firstNonBlank(editor.buffer.lines[line]),
				};
			} else {
				editor.window.cursor = {...range.start};
			}
			return;
		}
		case "c": {
			if (!empty) {
				editor.setRegister(
					register,
					editor.buffer.rangeText(range),
					range.linewise,
					"delete",
				);
			}
			editor.change();
			if (range.linewise) {
				const indent = editor.options.autoindent
					? leading(editor.buffer.lines[range.from])
					: "";
				editor.buffer.lines.splice(
					range.from,
					range.to - range.from + 1,
					indent,
				);
				editor.window.cursor = {line: range.from, col: indent.length};
			} else {
				editor.deleteRange(range);
				editor.window.cursor = {...range.start};
			}
			Insert.startInsert(editor, 1);
			return;
		}
		case ">":
		case "<": {
			const [from, to] = range.linewise
				? [range.from, range.to]
				: [range.start.line, range.end.line];
			shiftLines(editor, from, to, operator === ">" ? 1 : -1);
			editor.window.cursor = {
				line: from,
				col: firstNonBlank(editor.buffer.lines[from]),
			};
			return;
		}
		case "g~":
		case "gu":
		case "gU": {
			const map = operator === "g~"
				? toggleCase
				: operator === "gu"
					? (text: string) => text.toLowerCase()
					: (text: string) => text.toUpperCase();
			mapRange(editor, range, map);
			editor.window.cursor = range.linewise
				? {line: range.from, col: editor.window.cursor.col}
				: {...range.start};
			return;
		}
	}
}

export function mapRange(
	editor: Editor,
	range: Range,
	map: (text: string) => string,
): void {
	editor.change();
	if (range.linewise) {
		for (let i = range.from; i <= range.to; i++) {
			editor.buffer.lines[i] = map(editor.buffer.lines[i]);
		}
		return;
	}
	const {start, end} = range;
	for (let i = start.line; i <= end.line; i++) {
		const text = editor.buffer.lines[i];
		const s = i === start.line ? start.col : 0;
		const e = i === end.line ? end.col : text.length;
		editor.buffer.lines[i] =
			text.slice(0, s) + map(text.slice(s, e)) + text.slice(e);
	}
}

export function indentWidth(options: Options, whitespace: string): number {
	return displayCol(whitespace, whitespace.length, options.tabstop);
}

export function softTab(options: Options): number {
	const {softtabstop, shiftwidth, tabstop} = options;
	return softtabstop < 0 ? shiftwidth || tabstop : softtabstop;
}

export function retab(
	editor: Editor,
	from: number,
	to: number,
	arg: string,
	bang: boolean,
): void {
	if (arg && !/^\d+$/.test(arg)) {
		editor.error(`E475: Invalid argument: ${arg}`);
		return;
	}
	const old = editor.options.tabstop;
	const tabstop = arg ? Number(arg) : old;
	if (tabstop === 0) {
		editor.error(`E487: Argument must be positive: ${arg}`);
		return;
	}
	const {expandtab} = editor.options;
	let changed = false;
	for (let i = from; i <= to; i++) {
		const text = editor.buffer.lines[i];
		const result = text.replace(/[ \t]+/g, (run, index: number) => {
			if (!run.includes("\t") && (!bang || run.length < 2)) {
				return run;
			}
			const start = displayCol(text, index, old);
			const end = displayCol(text, index + run.length, old);
			return spanWhitespace(start, end, tabstop, expandtab);
		});
		if (result !== text) {
			if (!changed) {
				editor.change();
				changed = true;
			}
			editor.buffer.lines[i] = result;
		}
	}
	editor.options.tabstop = tabstop;
	Screen.clampCursor(editor);
}

export function makeIndent(options: Options, width: number): string {
	if (options.expandtab) {
		return " ".repeat(width);
	}
	return spanWhitespace(0, width, options.tabstop, false);
}

export function shiftLines(
	editor: Editor,
	from: number,
	to: number,
	amount: number,
): void {
	editor.change();
	const shiftwidth = editor.options.shiftwidth || editor.options.tabstop;
	for (let i = from; i <= to; i++) {
		const text = editor.buffer.lines[i];
		if (text === "") {
			continue;
		}
		const indent = leading(text);
		const width = Math.max(
			0,
			indentWidth(editor.options, indent) + amount * shiftwidth,
		);
		editor.buffer.lines[i] =
			makeIndent(editor.options, width) + text.slice(indent.length);
	}
}

export function put(
	editor: Editor,
	register: string | undefined,
	before: boolean,
	count: number,
): void {
	const name = register ?? '"';
	if (name === "_") {
		return;
	}
	const reg = editor.getRegister(name);
	if (!reg) {
		editor.error(`E353: Nothing in register ${name}`);
		return;
	}
	editor.change();
	const {line, col} = editor.window.cursor;
	if (reg.block) {
		const {tabstop} = editor.options;
		const rows = reg.text.split("\n");
		const width = Math.max(
			...rows.map((row) => displayCol(row, row.length, tabstop)),
		);
		const first = editor.buffer.lines[line];
		const column = displayCol(
			first,
			before ? col : charEnd(first, col),
			tabstop,
		);
		rows.forEach((row, index) => {
			const at = line + index;
			if (at > editor.buffer.last) {
				editor.buffer.lines.push("");
			}
			let text = editor.buffer.lines[at];
			const have = displayCol(text, text.length, tabstop);
			if (have < column) {
				text += " ".repeat(column - have);
			}
			const from = colFromDisplay(text, column, tabstop);
			const pad = from < text.length
				? " ".repeat(width - displayCol(row, row.length, tabstop))
				: "";
			editor.buffer.lines[at] =
				text.slice(0, from) + (row + pad).repeat(count) + text.slice(from);
		});
		editor.window.cursor = {
			line,
			col: colFromDisplay(editor.buffer.lines[line], column, tabstop),
		};
		return;
	}
	if (reg.linewise) {
		const block = reg.text.split("\n");
		const all: string[] = [];
		for (let i = 0; i < count; i++) {
			all.push(...block);
		}
		const at = before ? line : Folding.foldEnd(editor.buffer, line) + 1;
		editor.buffer.lines.splice(at, 0, ...all);
		editor.window.cursor = {
			line: at,
			col: firstNonBlank(editor.buffer.lines[at]),
		};
		return;
	}
	const text = reg.text.repeat(count);
	const at = before ? col : charEnd(editor.buffer.lines[line], col);
	editor.insertText({line, col: at}, text);
	editor.window.cursor = text.includes("\n")
		? {line, col: at}
		: {line, col: at + text.length - 1};
}

export function join(
	editor: Editor,
	line: number,
	count: number,
	spaces: boolean,
): boolean {
	const last = Math.min(editor.buffer.last, line + Math.max(1, count - 1));
	if (last === line) {
		return false;
	}
	editor.change();
	let text = editor.buffer.lines[line];
	let col = 0;
	for (let i = line + 1; i <= last; i++) {
		let next = editor.buffer.lines[i];
		col = text.length;
		if (spaces) {
			next = next.replace(/^\s+/, "");
			if (
				next !== "" && text !== "" && !/\s$/.test(text) && !next.startsWith(")")
			) {
				text += " ";
			} else if (next !== "") {
				col = Math.max(0, text.length - 1);
			}
		}
		text += next;
	}
	editor.buffer.lines.splice(line, last - line + 1, text);
	editor.window.cursor = {line, col};
	return true;
}

export function increment(editor: Editor, amount: number): void {
	const {line, col} = editor.window.cursor;
	const text = editor.buffer.lines[line];
	for (const match of text.matchAll(/-?\d+/g)) {
		const start = match.index;
		const end = start + match[0].length;
		if (end <= col) {
			continue;
		}
		let digits = match[0];
		let offset = start;
		if (digits.startsWith("-") && start > 0 && /\w/.test(text[start - 1])) {
			digits = digits.slice(1);
			offset++;
		}
		const value = String(Number(digits) + amount);
		editor.change();
		editor.buffer.lines[line] = text.slice(0, offset) + value + text.slice(end);
		editor.window.cursor = {line, col: offset + value.length - 1};
		return;
	}
}

export function openLine(editor: Editor, below: boolean): void {
	editor.change();
	const {line} = editor.window.cursor;
	let indent = editor.options.autoindent
		? leading(editor.buffer.lines[line])
		: "";
	if (
		below &&
		editor.options.autoindent &&
		/[([{]\s*$/.test(editor.buffer.lines[line])
	) {
		indent = makeIndent(
			editor.options,
			indentWidth(editor.options, indent) +
			(editor.options.shiftwidth || editor.options.tabstop),
		);
	}
	const at = below ? Folding.foldEnd(editor.buffer, line) + 1 : line;
	editor.buffer.lines.splice(at, 0, indent);
	editor.window.cursor = {line: at, col: indent.length};
}
