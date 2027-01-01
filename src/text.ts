import {Edit} from "@b9g/revise/edit.js";

import type {TextEdit} from "./lsp.ts";
import type {Row} from "./plugin.ts";

export interface Pos {
	line: number;
	col: number;
}

export interface LoggedEdit {
	time: number;
	edit: Edit;
}

export function replay(initial: string, edits: Iterable<LoggedEdit>): string {
	let text = initial;
	for (const {edit} of edits) {
		text = edit.apply(text);
	}
	return text;
}

// Where a place in the text ends up once an edit has been made.
export function movedOffset(edit: Edit, offset: number): number {
	let shift = 0;
	for (const operation of edit.operations()) {
		if (operation.start > offset) {
			break;
		}
		if (operation.type === "delete") {
			if (offset < operation.end) {
				return operation.start + shift;
			}
			shift -= operation.end - operation.start;
		} else if (operation.type === "insert") {
			shift += operation.value.length;
		}
	}
	return offset + shift;
}

// Whether an edit changes the text between two places: takes any of it
// away, or puts something in the middle. An empty stretch is changed when
// what's just after it goes.
export function editTouches(edit: Edit, from: number, to: number): boolean {
	const end = Math.max(to, from + 1);
	for (const operation of edit.operations()) {
		if (operation.start >= end) {
			return false;
		}
		if (operation.type === "delete" && operation.end > from) {
			return true;
		}
		if (
			operation.type === "insert" &&
			operation.start > from &&
			operation.start < to
		) {
			return true;
		}
	}
	return false;
}

export function posAt(lines: string[], offset: number): Pos {
	let line = 0;
	while (line < lines.length - 1 && offset > lines[line].length) {
		offset -= lines[line].length + 1;
		line++;
	}
	return {line, col: Math.min(offset, lines[line].length)};
}

export function offsetAt(lines: string[], pos: Pos): number {
	let offset = 0;
	for (let i = 0; i < pos.line && i < lines.length; i++) {
		offset += lines[i].length + 1;
	}
	return offset + Math.min(pos.col, lines[pos.line]?.length ?? 0);
}

export function lineEdit(
	before: string[],
	after: string[],
	hint?: Pos,
): Edit | undefined {
	let prefix = 0;
	while (
		prefix < before.length &&
		prefix < after.length &&
		before[prefix] === after[prefix]
	) {
		prefix++;
	}
	if (prefix === before.length && prefix === after.length) {
		return undefined;
	}
	let suffix = 0;
	while (
		suffix < Math.min(before.length, after.length) - prefix &&
		before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
	) {
		suffix++;
	}
	const low = Math.max(0, prefix - 1);
	const beforeWindow = before
		.slice(low, Math.min(before.length, before.length - suffix + 1))
		.join("\n");
	const afterWindow = after
		.slice(low, Math.min(after.length, after.length - suffix + 1))
		.join("\n");
	if (beforeWindow === afterWindow) {
		return undefined;
	}
	let start = 0;
	for (let i = 0; i < low; i++) {
		start += before[i].length + 1;
	}
	let length = before.length - 1;
	for (const line of before) {
		length += line.length;
	}
	const startHint = hint === undefined
		? undefined
		: Math.max(
			0,
			Math.min(beforeWindow.length, offsetAt(before, hint) - start),
		);
	const parts = Edit.diff(beforeWindow, afterWindow, startHint).parts;
	const shifted = parts
		.slice(0, -1)
		.map((part, i) => (i % 3 === 0 ? (part as number) + start : part));
	shifted.push(length);
	return new Edit(shifted);
}

export function isChar(key: string): boolean {
	return [...key].length === 1;
}

export function charClass(ch: string | undefined, big: boolean): number {
	if (ch === undefined || /\s/.test(ch)) {
		return 0;
	}
	if (big) {
		return 1;
	}
	return /[\p{L}\p{N}_]/u.test(ch) ? 2 : 1;
}

export function leading(text: string): string {
	return /^\s*/.exec(text)![0];
}

export function detectIndent(
	lines: string[],
): {expandtab: boolean; shiftwidth: number} | undefined {
	let tabs = 0;
	let spaces = 0;
	let previous: number | undefined = 0;
	const steps = new Map<number, number>();
	for (const line of lines.slice(0, 2000)) {
		if (line.trim() === "") {
			continue;
		}
		const indent = leading(line);
		if (indent.startsWith("\t")) {
			tabs++;
			previous = undefined;
			continue;
		}
		if (indent.includes("\t") || line[indent.length] === "*") {
			previous = undefined;
			continue;
		}
		if (indent.length > 1) {
			spaces++;
		}
		if (previous !== undefined) {
			const step = Math.abs(indent.length - previous);
			if (step >= 2 && step <= 8) {
				steps.set(step, (steps.get(step) ?? 0) + 1);
			}
		}
		previous = indent.length;
	}
	if (tabs > spaces) {
		return {expandtab: false, shiftwidth: 0};
	}
	let best: number | undefined;
	for (const [step, count] of steps) {
		const most = best === undefined ? 0 : steps.get(best)!;
		if (count > most || (count === most && step < best!)) {
			best = step;
		}
	}
	return spaces && best ? {expandtab: true, shiftwidth: best} : undefined;
}

export function spanWhitespace(
	from: number,
	to: number,
	tabstop: number,
	expandtab: boolean,
): string {
	if (expandtab) {
		return " ".repeat(to - from);
	}
	let out = "";
	let column = from;
	while (column + tabstop - (column % tabstop) <= to) {
		out += "\t";
		column += tabstop - (column % tabstop);
	}
	return out + " ".repeat(to - column);
}

export function firstNonBlank(text: string): number {
	const match = /\S/.exec(text);
	return match ? match.index : Math.max(0, text.length - 1);
}

export function applyTextEdits(lines: string[], edits: TextEdit[]): string[] {
	const text = lines.join("\n");
	const starts: number[] = [];
	let total = 0;
	for (const line of lines) {
		starts.push(total);
		total += line.length + 1;
	}
	const offset = (line: number, col: number): number =>
		line >= lines.length
			? text.length
			: starts[line] + Math.min(col, lines[line].length);
	const sorted = edits
		.map((edit, index) => ({
			from: offset(edit.line, edit.col),
			to: offset(edit.endLine, edit.endCol),
			text: edit.text,
			index,
		}))
		.sort((a, b) => b.from - a.from || b.index - a.index);
	let out = text;
	for (const edit of sorted) {
		out =
			out.slice(0, edit.from) +
			edit.text.replaceAll("\r\n", "\n") +
			out.slice(edit.to);
	}
	const result = out.split("\n");
	if (
		result.length > 1 &&
		result[result.length - 1] === "" &&
		lines[lines.length - 1] !== ""
	) {
		result.pop();
	}
	return result;
}

export function wrapParagraphs(lines: string[], width: number): string[] {
	const out: string[] = [];
	let words: string[] = [];
	let indent = "";
	const flush = (): void => {
		let row = "";
		for (const word of words) {
			if (row && indent.length + row.length + 1 + word.length > width) {
				out.push(indent + row);
				row = word;
			} else {
				row = row ? `${row} ${word}` : word;
			}
		}
		if (row) {
			out.push(indent + row);
		}
		words = [];
	};
	for (const line of lines) {
		if (!line.trim()) {
			flush();
			out.push("");
			continue;
		}
		if (!words.length) {
			indent = /^\s*/.exec(line)![0];
		}
		words.push(...line.trim().split(/\s+/));
	}
	flush();
	return out;
}

export function before(a: Pos, b: Pos): boolean {
	return a.line < b.line || (a.line === b.line && a.col < b.col);
}

export function toggleCase(text: string): string {
	return [...text]
		.map((ch) => {
			const upper = ch.toUpperCase();
			return ch === upper ? ch.toLowerCase() : upper;
		})
		.join("");
}

function isWide(code: number): boolean {
	return (
		(code >= 0x1100 && code <= 0x115f) ||
		(code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
		(code >= 0xac00 && code <= 0xd7a3) ||
		(code >= 0xf900 && code <= 0xfaff) ||
		(code >= 0xfe30 && code <= 0xfe4f) ||
		(code >= 0xff00 && code <= 0xff60) ||
		(code >= 0xffe0 && code <= 0xffe6)
	);
}

export function charWidth(
	text: string,
	i: number,
	column: number,
	tabstop: number,
): number {
	const code = text.charCodeAt(i);
	if (code === 9) {
		return tabstop - (column % tabstop);
	}
	if (code < 0x20 || code === 0x7f) {
		return 2;
	}
	if (code >= 0xdc00 && code <= 0xdfff) {
		return 0;
	}
	if (code >= 0xd800 && code <= 0xdbff) {
		return 2;
	}
	if ((code >= 0x300 && code <= 0x36f) || code === 0x200d || code === 0xfe0f) {
		return 0;
	}
	return isWide(code) ? 2 : 1;
}

// Where a line too wide for its rows breaks: at the window's edge, or
// with words kept whole at a blank where there is one, rows after the
// first being lead columns narrower, as they start that far in.
export function wrapText(
	text: string,
	width: number,
	tabstop: number,
	lead = 0,
	words = true,
): number[] {
	const starts = [0];
	let rowStart = 0;
	let breakAt = -1;
	let breakColumn = 0;
	let column = 0;
	// The row that last had something other than a blank in it.
	let inked = -1;
	for (let i = 0; i < text.length; i++) {
		const size = charWidth(text, i, column, tabstop);
		while (
			size > 0 &&
			column + size >
				rowStart + (starts.length > 1 ? Math.max(1, width - lead) : width) &&
			i > starts[starts.length - 1]
		) {
			if (breakAt > starts[starts.length - 1]) {
				starts.push(breakAt);
				rowStart = breakColumn;
			} else {
				starts.push(i);
				rowStart = column;
			}
			breakAt = -1;
		}
		column += size;
		if (!words) {
			continue;
		}
		// A row isn't left with only the blanks it began with: a word too
		// long for what's left of it is cut instead.
		if (text[i] !== " " && text[i] !== "\t") {
			inked = starts[starts.length - 1];
		} else if (inked === starts[starts.length - 1]) {
			breakAt = i + 1;
			breakColumn = column;
		}
	}
	return starts;
}

// An image a line of Markdown links, by its data and its size in pixels.
export interface Picture {
	src: string;
	width: number;
	height: number;
}

// A row between lines as it's shown. One standing for a whole image is
// made the rows the image takes, each knowing which of them it is.
export interface ShownRow extends Row {
	image?: Picture;
	picture?: {src: string; part: number; columns: number; rows: number};
}

export interface ScreenRow {
	line: number;
	// The row within the line's rows, counting deleted lines shown above it.
	part: number;
	from: number;
	to: number;
	// A row that holds no text of the buffer: a deleted line shown in
	// place, or one a plugin put there.
	between?: ShownRow;
}

export function displayCol(text: string, col: number, tabstop: number): number {
	let column = 0;
	for (let i = 0; i < col && i < text.length; i++) {
		column += charWidth(text, i, column, tabstop);
	}
	return column;
}

export function insideChar(text: string, col: number): boolean {
	const low = text.charCodeAt(col);
	const high = text.charCodeAt(col - 1);
	return low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff;
}

export function charStart(text: string, col: number, count = 1): number {
	for (let i = 0; i < count && col > 0; i++) {
		col--;
		if (insideChar(text, col)) {
			col--;
		}
	}
	return col;
}

export function charEnd(text: string, col: number, count = 1): number {
	for (let i = 0; i < count && col < text.length; i++) {
		col++;
		if (insideChar(text, col)) {
			col++;
		}
	}
	return col;
}

export function colFromDisplay(
	text: string,
	target: number,
	tabstop: number,
): number {
	let column = 0;
	for (let i = 0; i < text.length; i++) {
		const width = charWidth(text, i, column, tabstop);
		if (width > 0 && column + width > target) {
			return i;
		}
		column += width;
	}
	return text.length;
}

const CLASSES: Record<string, string> = {
	a: "[A-Za-z]",
	A: "[^A-Za-z]",
	l: "[a-z]",
	L: "[^a-z]",
	u: "[A-Z]",
	U: "[^A-Z]",
	x: "[0-9A-Fa-f]",
	X: "[^0-9A-Fa-f]",
	h: "[A-Za-z_]",
	H: "[^A-Za-z_]",
	o: "[0-7]",
	O: "[^0-7]",
	e: "\\x1b",
};

// Turns a vim pattern into a JavaScript one. \v, \V, \m and \M change how
// much is special from there on; \zs and \ze mark where the match itself
// starts and ends.
export function vimToRegExp(
	pattern: string,
	options: {ignorecase: boolean; smartcase: boolean},
	global = true,
): RegExp {
	let source = "";
	let ignore =
		options.ignorecase &&
		!(options.smartcase && /[A-Z]/.test(pattern.replace(/\\./g, "")));
	// 0 very nomagic, 1 nomagic, 2 magic, 3 very magic
	let magic = 2;
	let start = -1;
	let end = -1;
	// Where the last whole piece began, for the look-around forms that follow one.
	const groups: number[] = [];
	let atom = 0;
	const special = (ch: string): void => {
		if (ch === "(") {
			groups.push(source.length);
			source += "(";
		} else if (ch === ")") {
			atom = groups.pop() ?? 0;
			source += ")";
		} else if (ch === "=") {
			source += "?";
		} else if (ch === "<" || ch === ">") {
			source += "\\b";
		} else {
			source += ch;
		}
	};
	const braces = (from: number): number => {
		const close = pattern.indexOf("}", from);
		if (close < 0) {
			source += "\\{";
			return from - 1;
		}
		const body = pattern.slice(from, close).replace(/\\$/, "");
		if (body.startsWith("-")) {
			const rest = body.slice(1);
			source += rest === ""
				? "*?"
				: rest === "1,"
				? "+?"
				: `{${rest.includes(",") ? rest : `${rest},${rest}`}}?`;
		} else {
			source += body === "" ? "*" : `{${body}}`;
		}
		return close;
	};
	for (let i = 0; i < pattern.length; i++) {
		const ch = pattern[i];
		if (ch === "\\" && i + 1 < pattern.length) {
			const next = pattern[++i];
			if (next === "v" || next === "V" || next === "m" || next === "M") {
				magic = next === "v" ? 3 : next === "m" ? 2 : next === "M" ? 1 : 0;
			} else if (next === "c") {
				ignore = true;
			} else if (next === "C") {
				ignore = false;
			} else if (
				next === "z" && (pattern[i + 1] === "s" || pattern[i + 1] === "e")
			) {
				if (pattern[++i] === "s") {
					start = source.length;
				} else {
					end = source.length;
				}
			} else if (next === "@" && magic < 3) {
				i = lookAround(i + 1);
			} else if (next === "{" && magic < 3) {
				i = braces(i + 1);
			} else if (magic === 3 && /[^\w]/.test(next)) {
				source += "\\" + next;
			} else if ("()|+?=<>".includes(next)) {
				special(next);
			} else if (magic < 2 && ".*[~".includes(next)) {
				source += next === "~" ? "" : next;
			} else if (CLASSES[next]) {
				source += CLASSES[next];
			} else {
				atom = source.length;
				source += "\\" + next;
			}
		} else if (magic === 3 && "(){|+?=<>@".includes(ch)) {
			if (ch === "@") {
				i = lookAround(i + 1);
			} else if (ch === "{") {
				i = braces(i + 1);
			} else {
				special(ch);
			}
		} else if (
			"(){}|+?".includes(ch) ||
			(magic < 2 && ".*[]".includes(ch)) ||
			(magic === 0 && "^$".includes(ch) && i > 0 && i < pattern.length - 1)
		) {
			atom = source.length;
			source += "\\" + ch;
		} else if (ch === "[") {
			// A set is copied whole, so nothing inside it is read as special.
			let close = pattern.indexOf("]", i + (pattern[i + 1] === "^" ? 3 : 2));
			if (close < 0) {
				close = i;
				source += "\\[";
			} else {
				atom = source.length;
				source += pattern.slice(i, close + 1);
			}
			i = close;
		} else {
			if (ch !== "*") {
				atom = source.length;
			}
			source += ch;
		}
	}

	// @=, @!, @<= and @<! turn the piece before them into a look-around.
	function lookAround(from: number): number {
		const kind = /^(<?[=!])/.exec(pattern.slice(from))?.[1];
		if (!kind) {
			source += "@";
			return from - 1;
		}
		const piece = source.slice(atom);
		const inner = piece.startsWith("(") && piece.endsWith(")")
			? piece.slice(1, -1)
			: piece;
		source = `${source.slice(0, atom)}(?${kind}${inner})`;
		return from + kind.length - 1;
	}

	if (end >= 0) {
		source = `${source.slice(0, end)}(?=${source.slice(end)})`;
	}
	if (start > 0) {
		source = `(?<=${source.slice(0, start)})${source.slice(start)}`;
	}
	const flags = (global ? "g" : "") + (ignore ? "i" : "");
	try {
		return new RegExp(source, `${flags}u`);
	} catch (_err) {
		return new RegExp(source, flags);
	}
}

export function escapeVim(text: string): string {
	return text.replace(/[\\^$.*[\]~/]/g, "\\$&");
}

const BRINGS_IN = /^\s*(?:import\b|export\s+(?:\*|(?:type\s+)?\{)|from\s+\S+\s+import\b|(?:pub\s+)?use\s|using\s|#\s*include\b)|\brequire\s*\(/;

// Whether a line only brings a name into its file or passes it on, as an
// import does, and doesn't use it. A statement over several lines is read
// from where it starts.
export function bringsIn(lines: readonly string[], line: number): boolean {
	let start = line;
	while (
		start > 0 && line - start < 100 && /[{(,]\s*$/.test(lines[start - 1])
	) {
		start--;
	}
	return BRINGS_IN.test(lines[start] ?? "");
}

// What closes each bracket and quote.
export const PAIRS: Record<string, string> = {
	"(": ")",
	"[": "]",
	"{": "}",
	'"': '"',
	"'": "'",
	"`": "`",
};
