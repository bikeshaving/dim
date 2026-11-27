// Finding places in the text: where the next word starts, a character on
// the line, the bracket that matches, a pattern; and the text objects,
// which are the stretches around the cursor that iw, a(, it and the like
// name.
import type {Buffer} from "./buffer.ts";
import type {Editor, Range} from "./editor.ts";
import * as Operators from "./operators.ts";
import {
	before,
	charClass,
	charEnd,
	charStart,
	leading,
	type Pos,
	vimToRegExp,
} from "./text.ts";
import type {EditorWindow} from "./windows.ts";

export function nextWordStart(buffer: Buffer, p: Pos, big: boolean): Pos {
	let {line, col} = p;
	const text = buffer.lines[line];
	if (col < text.length) {
		const cls = charClass(text[col], big);
		if (cls !== 0) {
			while (col < text.length && charClass(text[col], big) === cls) {
				col++;
			}
		}
	}
	while (true) {
		if (col >= buffer.lines[line].length) {
			if (line === buffer.last) {
				return {line, col: buffer.lines[line].length};
			}
			line++;
			col = 0;
			if (buffer.lines[line].length === 0) {
				return {line, col: 0};
			}
			continue;
		}
		if (charClass(buffer.lines[line][col], big) !== 0) {
			return {line, col};
		}
		col++;
	}
}

export function stepBack(buffer: Buffer, p: Pos): Pos | null {
	if (p.col > 0) {
		return {
			line: p.line,
			col: Math.min(p.col, buffer.lines[p.line].length) - 1,
		};
	}
	if (p.line === 0) {
		return null;
	}
	return {line: p.line - 1, col: buffer.lines[p.line - 1].length};
}

export function stepForward(buffer: Buffer, p: Pos): Pos | null {
	if (p.col < buffer.lines[p.line].length) {
		return {line: p.line, col: p.col + 1};
	}
	if (p.line === buffer.last) {
		return null;
	}
	return {line: p.line + 1, col: 0};
}

export function wordEnd(buffer: Buffer, p: Pos, big: boolean): Pos | null {
	let pos = stepForward(buffer, p);
	if (!pos) {
		return null;
	}
	while (
		pos.col >= buffer.lines[pos.line].length ||
		charClass(buffer.lines[pos.line][pos.col], big) === 0
	) {
		const next = stepForward(buffer, pos);
		if (!next) {
			return {
				line: pos.line,
				col: Math.max(0, buffer.lines[pos.line].length - 1),
			};
		}
		pos = next;
	}
	const text = buffer.lines[pos.line];
	const cls = charClass(text[pos.col], big);
	let col = pos.col;
	while (col + 1 < text.length && charClass(text[col + 1], big) === cls) {
		col++;
	}
	return {line: pos.line, col};
}

export function findChar(
	buffer: Buffer,
	p: Pos,
	find: {ch: string; forward: boolean; till: boolean},
	count: number,
	repeat: boolean,
): Pos | null {
	const text = buffer.lines[p.line];
	let col = p.col;
	const skip = repeat && find.till ? 1 : 0;
	if (find.forward) {
		col += skip;
		for (let i = 0; i < count; i++) {
			col = text.indexOf(find.ch, col + 1);
			if (col < 0) {
				return null;
			}
		}
		return {line: p.line, col: find.till ? charStart(text, col) : col};
	}
	col -= skip;
	for (let i = 0; i < count; i++) {
		col = col <= 0 ? -1 : text.lastIndexOf(find.ch, col - 1);
		if (col < 0) {
			return null;
		}
	}
	return {line: p.line, col: find.till ? charEnd(text, col) : col};
}

export function scanBracket(
	buffer: Buffer,
	from: Pos,
	open: string,
	close: string,
	forward: boolean,
): Pos | null {
	const step = (p: Pos): Pos | null => {
		if (forward) {
			if (p.col + 1 < buffer.lines[p.line].length) {
				return {line: p.line, col: p.col + 1};
			}
			for (let line = p.line + 1; line <= buffer.last; line++) {
				if (buffer.lines[line].length) {
					return {line, col: 0};
				}
			}
			return null;
		}
		if (p.col - 1 >= 0 && p.col - 1 < buffer.lines[p.line].length) {
			return {line: p.line, col: p.col - 1};
		}
		for (let line = p.line - 1; line >= 0; line--) {
			if (buffer.lines[line].length) {
				return {line, col: buffer.lines[line].length - 1};
			}
		}
		return null;
	};
	let depth = 0;
	let pos = step(from);
	while (pos) {
		const ch = buffer.lines[pos.line][pos.col];
		if (ch === (forward ? open : close)) {
			depth++;
		} else if (ch === (forward ? close : open)) {
			if (depth === 0) {
				return pos;
			}
			depth--;
		}
		pos = step(pos);
	}
	return null;
}

export function wordUnderCursor(
	buffer: Buffer,
	p: Pos,
): {text: string; start: number} | undefined {
	const text = buffer.lines[p.line];
	let col = p.col;
	while (col < text.length && charClass(text[col], false) !== 2) {
		col++;
	}
	if (col >= text.length) {
		col = p.col;
		while (col < text.length && /\s/.test(text[col])) {
			col++;
		}
		if (col >= text.length) {
			return undefined;
		}
	}
	const cls = charClass(text[col], false);
	let start = col;
	let end = col;
	while (start > 0 && charClass(text[start - 1], false) === cls) start--;
	while (end < text.length && charClass(text[end], false) === cls) end++;
	return {text: text.slice(start, end), start};
}

export function textObject(
	editor: Editor,
	kind: string,
	object: string,
	count: number,
): Range | null {
	const inner = kind === "i";
	switch (object) {
		case "w":
		case "W":
			return wordObject(editor.window, inner, object === "W", count);
		case '"':
		case "'":
		case "`":
			return quoteObject(editor.window, inner, object);
		case "(":
		case ")":
		case "b":
			return bracketObject(editor.window, inner, "(", ")", count);
		case "{":
		case "}":
		case "B":
			return bracketObject(editor.window, inner, "{", "}", count);
		case "[":
		case "]":
			return bracketObject(editor.window, inner, "[", "]", count);
		case "<":
		case ">":
			return bracketObject(editor.window, inner, "<", ">", count);
		case "p":
			return paragraphObject(editor.window, inner, count);
		case "t":
			return tagObject(editor.window, inner, count);
		case "s":
			return sentenceObject(editor.window, inner);
		case "i":
			return indentObject(editor, inner);
		case "a":
			return argumentObject(editor.window, inner);
		case "e":
			return {linewise: true, from: 0, to: editor.buffer.last};
	}
	return null;
}

// The tag pair around the cursor: <a>...</a>, or the count-th one out.
export function tagObject(
	window: EditorWindow,
	inner: boolean,
	count: number,
): Range | null {
	const text = window.buffer.lines.join("\n");
	let at = window.cursor.col;
	for (let line = 0; line < window.cursor.line; line++) {
		at += window.buffer.lines[line].length + 1;
	}
	const open: Array<{name: string; from: number; to: number}> = [];
	const around: Array<{
		from: number;
		inner: number;
		innerEnd: number;
		to: number;
	}> = [];
	for (const tag of text.matchAll(
		/<(\/?)([A-Za-z][\w.:-]*)(?:"[^"]*"|'[^']*'|\{[^}]*\}|[^<>"'])*?(\/?)>/g,
	)) {
		const [whole, closing, name, self] = tag;
		if (self) {
			continue;
		}
		if (!closing) {
			open.push({name, from: tag.index, to: tag.index + whole.length});
			continue;
		}
		const index = open.findLastIndex((other) => other.name === name);
		if (index < 0) {
			continue;
		}
		const start = open[index];
		open.length = index;
		if (start.from <= at && at < tag.index + whole.length) {
			around.push({
				from: start.from,
				inner: start.to,
				innerEnd: tag.index,
				to: tag.index + whole.length,
			});
		}
	}
	const pair = around.sort((a, b) => b.from - a.from)[count - 1];
	if (!pair) {
		return null;
	}
	const pos = (offset: number): Pos => {
		let line = 0;
		while (
			line < window.buffer.last && offset > window.buffer.lines[line].length
		) {
			offset -= window.buffer.lines[line].length + 1;
			line++;
		}
		return {line, col: offset};
	};
	return inner
		? {linewise: false, start: pos(pair.inner), end: pos(pair.innerEnd)}
		: {linewise: false, start: pos(pair.from), end: pos(pair.to)};
}

export function wordObject(
	window: EditorWindow,
	inner: boolean,
	big: boolean,
	count: number,
): Range | null {
	const {line, col} = window.cursor;
	const text = window.buffer.lines[line];
	if (!text.length) {
		return null;
	}
	const cls = (i: number) => charClass(text[i], big);
	const runEnd = (i: number) => {
		const c = cls(i);
		while (i < text.length && cls(i) === c) i++;
		return i;
	};
	let start = col;
	while (start > 0 && cls(start - 1) === cls(col)) start--;
	let end = runEnd(col);
	if (inner) {
		for (let i = 1; i < count && end < text.length; i++) {
			end = runEnd(end);
		}
	} else {
		if (cls(col) === 0) {
			if (end < text.length) end = runEnd(end);
		} else if (end < text.length && cls(end) === 0) {
			end = runEnd(end);
		} else {
			while (start > 0 && cls(start - 1) === 0) start--;
		}
		for (let i = 1; i < count && end < text.length; i++) {
			end = runEnd(end);
			if (end < text.length && cls(end) === 0) end = runEnd(end);
		}
	}
	return {linewise: false, start: {line, col: start}, end: {line, col: end}};
}

export function quoteObject(
	window: EditorWindow,
	inner: boolean,
	quote: string,
): Range | null {
	const {line, col} = window.cursor;
	const text = window.buffer.lines[line];
	const quotes: number[] = [];
	for (let i = 0; i < text.length; i++) {
		if (text[i] === quote && text[i - 1] !== "\\") {
			quotes.push(i);
		}
	}
	let open = -1;
	let close = -1;
	for (let i = 0; i + 1 < quotes.length; i += 2) {
		if (quotes[i] <= col && col <= quotes[i + 1]) {
			open = quotes[i];
			close = quotes[i + 1];
			break;
		}
	}
	if (open < 0) {
		const i = quotes.findIndex((q) => q > col);
		if (i < 0 || i + 1 >= quotes.length) {
			return null;
		}
		open = quotes[i];
		close = quotes[i + 1];
	}
	if (inner) {
		return {
			linewise: false,
			start: {line, col: open + 1},
			end: {line, col: close},
		};
	}
	let start = open;
	let end = close + 1;
	if (end < text.length && /\s/.test(text[end])) {
		while (end < text.length && /\s/.test(text[end])) end++;
	} else {
		while (start > 0 && /\s/.test(text[start - 1])) start--;
	}
	return {linewise: false, start: {line, col: start}, end: {line, col: end}};
}

export function bracketObject(
	window: EditorWindow,
	inner: boolean,
	open: string,
	close: string,
	count: number,
): Range | null {
	const here = window.buffer.lines[window.cursor.line][window.cursor.col];
	let start: Pos | null;
	if (here === open) {
		start = {...window.cursor};
	} else if (here === close) {
		start = scanBracket(window.buffer, window.cursor, open, close, false);
	} else {
		start = scanBracket(window.buffer, window.cursor, open, close, false);
	}
	for (let i = 1; i < count && start; i++) {
		start = scanBracket(window.buffer, start, open, close, false);
	}
	if (!start) {
		return null;
	}
	const end = scanBracket(window.buffer, start, open, close, true);
	if (!end) {
		return null;
	}
	if (!inner) {
		return {linewise: false, start, end: {line: end.line, col: end.col + 1}};
	}
	let innerStart: Pos = {line: start.line, col: start.col + 1};
	if (
		innerStart.col >= window.buffer.lines[start.line].length &&
		start.line < end.line
	) {
		if (window.buffer.lines[end.line].slice(0, end.col).trim() === "") {
			if (end.line - start.line < 2) {
				return {linewise: false, start: innerStart, end: innerStart};
			}
			return {linewise: true, from: start.line + 1, to: end.line - 1};
		}
		innerStart = {line: start.line + 1, col: 0};
	}
	return {linewise: false, start: innerStart, end};
}

export function paragraphObject(
	window: EditorWindow,
	inner: boolean,
	count: number,
): Range {
	const blank = (line: number) => window.buffer.lines[line].trim() === "";
	let from = window.cursor.line;
	let to = from;
	const kind = blank(from);
	while (from > 0 && blank(from - 1) === kind) from--;
	while (to < window.buffer.last && blank(to + 1) === kind) to++;
	const extend = () => {
		const next = blank(to + 1);
		to++;
		while (to < window.buffer.last && blank(to + 1) === next) to++;
	};
	for (let i = 1; i < count && to < window.buffer.last; i++) {
		extend();
	}
	if (!inner) {
		if (to < window.buffer.last) {
			extend();
		} else {
			while (from > 0 && blank(from - 1)) from--;
		}
	}
	return {linewise: true, from, to};
}

// Where each sentence begins: after a full stop, ! or ? and a space, and
// at the top of each paragraph. A run of blank lines counts as one.
export function sentenceStarts(buffer: Buffer): Pos[] {
	const starts: Pos[] = [];
	let fresh = true;
	for (let line = 0; line <= buffer.last; line++) {
		const text = buffer.lines[line];
		if (!text.trim()) {
			if (line === 0 || buffer.lines[line - 1].trim()) {
				starts.push({line, col: 0});
			}
			fresh = true;
			continue;
		}
		for (const word of text.matchAll(/\S+/g)) {
			if (fresh) {
				starts.push({line, col: word.index});
			}
			fresh = /[.!?][)\]"']*$/.test(word[0]);
		}
	}
	return starts;
}

export function sentenceObject(window: EditorWindow, inner: boolean): Range {
	const starts = sentenceStarts(window.buffer);
	const start =
		starts.findLast((other) => !before(window.cursor, other)) ??
		{line: 0, col: 0};
	let end =
		starts.find((other) => before(window.cursor, other)) ??
		{
			line: window.buffer.last,
			col: window.buffer.lines[window.buffer.last].length,
		};
	if (inner || end.col === 0) {
		while (
			before(start, end) &&
			(end.col === 0 || /\s/.test(window.buffer.lines[end.line][end.col - 1]))
		) {
			end = end.col === 0
				? {line: end.line - 1, col: window.buffer.lines[end.line - 1].length}
				: {line: end.line, col: end.col - 1};
		}
	}
	return {linewise: false, start, end};
}

// The lines indented at least as far as this one; with "a", the line
// above that opens them too.
export function indentObject(editor: Editor, inner: boolean): Range {
	const {line} = editor.window.cursor;
	const width = (at: number): number =>
		(editor.buffer.lines[at].trim()
			? Operators.indentWidth(editor.options, leading(editor.buffer.lines[at]))
			: Infinity);
	const own = width(line) === Infinity ? 0 : width(line);
	let from = line;
	let to = line;
	while (from > 0 && width(from - 1) >= own) {
		from--;
	}
	while (to < editor.buffer.last && width(to + 1) >= own) {
		to++;
	}
	while (to > line && !editor.buffer.lines[to].trim()) {
		to--;
	}
	while (from < line && !editor.buffer.lines[from].trim()) {
		from++;
	}
	return {linewise: true, from: inner ? from : Math.max(0, from - 1), to};
}

// One argument of a call or item of a list, between commas inside
// brackets; with "a", a comma goes with it.
export function argumentObject(
	window: EditorWindow,
	inner: boolean,
): Range | null {
	const {line, col} = window.cursor;
	const text = window.buffer.lines[line];
	const edge = (step: number): number | undefined => {
		let depth = 0;
		for (let at = col + (step > 0 ? 0 : -1);
			at >= 0 && at < text.length;
			at += step) {
			const ch = text[at];
			if (
				(step > 0 ? "([{" : ")]}").includes(ch) && !(at === col && step > 0)
			) {
				depth++;
			} else if ((step > 0 ? ")]}" : "([{").includes(ch)) {
				if (depth === 0) {
					return at;
				}
				depth--;
			} else if (ch === "," && depth === 0 && at !== col) {
				return at;
			}
		}
		return undefined;
	};
	const left = edge(-1);
	const right = edge(1);
	if (left === undefined || right === undefined) {
		return null;
	}
	let from = left + 1;
	let to = right;
	if (inner) {
		while (from < to && /\s/.test(text[from])) from++;
		while (to > from && /\s/.test(text[to - 1])) to--;
	} else if (text[right] === ",") {
		to = right + 1;
		while (to < text.length && /\s/.test(text[to])) to++;
		while (from < col && /\s/.test(text[from])) from++;
	} else if (text[left] === ",") {
		from = left;
	}
	return {linewise: false, start: {line, col: from}, end: {line, col: to}};
}

export function findPattern(
	editor: Editor,
	from: Pos,
	pattern: string,
	forward: boolean,
	count: number,
): Pos | null {
	let regexp: RegExp;
	try {
		regexp = vimToRegExp(pattern, editor.options);
	} catch (_err) {
		editor.error(`E383: Invalid search string: ${pattern}`);
		return null;
	}
	let pos = from;
	let wrapped = false;
	for (let i = 0; i < count; i++) {
		const next = findNext(editor.buffer, pos, regexp, forward);
		if (!next) {
			editor.error(`E486: Pattern not found: ${pattern}`);
			return null;
		}
		wrapped ||= next.wrapped;
		pos = {line: next.line, col: next.col};
	}
	if (wrapped) {
		editor.error(
			forward
				? "search hit BOTTOM, continuing at TOP"
				: "search hit TOP, continuing at BOTTOM",
		);
	} else {
		editor.info((forward ? "/" : "?") + pattern);
	}
	return pos;
}

export function findNext(
	buffer: Buffer,
	from: Pos,
	regexp: RegExp,
	forward: boolean,
): (Pos & {wrapped: boolean}) | null {
	const total = buffer.lines.length;
	for (let i = 0; i <= total; i++) {
		const line = forward
			? (from.line + i) % total
			: (from.line - i + total * 2) % total;
		const wrapped = forward ? from.line + i >= total : from.line - i < 0;
		const starts = [...buffer.lines[line].matchAll(regexp)].map((m) => m.index);
		const ok = (col: number) => {
			if (i === 0) {
				return forward ? col > from.col : col < from.col;
			}
			if (i === total) {
				return forward ? col <= from.col : col >= from.col;
			}
			return true;
		};
		const candidates = starts.filter(ok);
		if (candidates.length) {
			const col = forward ? candidates[0] : candidates[candidates.length - 1];
			return {line, col, wrapped};
		}
	}
	return null;
}
