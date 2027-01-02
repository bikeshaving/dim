// The buffer on the screen: which rows a pane shows and what line each
// is, where a wrapped line breaks, keeping the cursor in view, and the
// sticky lines over the top.
import {type Editor, MAX_STICKY} from "./editor.ts";
import * as Folding from "./folding.ts";
import {
	charWidth,
	colFromDisplay,
	displayCol,
	insideChar,
	type Pos,
	type ScreenRow,
	wrapText,
} from "./text.ts";

// Files of writing, whose wrapped rows start where the line does.
const PROSE = new Set(["", "markdown", "text"]);

// The fewest columns a wrapped row is left, however far in it starts.
const MIN_WRAPPED = 20;

export interface ScreenState {
	wrapCache: Map<string, number[]>;
	goal: {line: number; col: number; offset: number} | undefined;
}

export function gutterWidth(editor: Editor): number {
	if (
		editor.buffer.tabular ||
		(!editor.options.number && !editor.options.relativenumber)
	) {
		return 0;
	}
	return Math.max(3, String(editor.buffer.lines.length).length) + 1;
}

export function textWidth(editor: Editor): number {
	return Math.max(1, editor.window.width - gutterWidth(editor));
}

export function setSize(editor: Editor, width: number, height: number): void {
	editor.window.width = Math.max(1, width);
	editor.window.height = Math.max(1, height);
	fixView(editor);
}

export function scrollRows(editor: Editor, count: number): void {
	editor.window.scrolled = true;
	editor.window.top = Folding.moveRows(editor.buffer, editor.window.top, count);
	editor.window.skip = 0;
}

export function scrollLines(editor: Editor, count: number): void {
	scrollRows(editor, count);
	fixView(editor);
}

export function ruler(editor: Editor): {position: string; percent: string} {
	const {line, col} = editor.window.cursor;
	const text = editor.buffer.lines[line];
	let column: string;
	if (text.length === 0) {
		column = "0-1";
	} else {
		const display = cursorColumn(editor);
		column = display === col ? `${col + 1}` : `${col + 1}-${display + 1}`;
	}
	let percent: string;
	const rows = editor.buffer.lines.length - editor.buffer.folds.hiddenLines;
	const topRow = Folding.rowCount(editor.buffer, 0, editor.window.top);
	if (rows <= editor.window.height) {
		percent = "All";
	} else if (editor.window.top === 0) {
		percent = "Top";
	} else if (topRow + editor.window.height >= rows) {
		percent = "Bot";
	} else {
		percent = `${Math.floor((topRow * 100) / (rows - editor.window.height))}%`;
	}
	return {position: `${line + 1},${column}`, percent};
}

export function cursorColumn(editor: Editor): number {
	const {line, col} = editor.window.cursor;
	const text = editor.buffer.lines[line];
	const {tabstop} = editor.options;
	const column = displayCol(text, col, tabstop);
	const insert = editor.mode === "insert" || editor.mode === "replace";
	if (!insert && text[col] === "\t") {
		return column + charWidth(text, col, column, tabstop) - 1;
	}
	return column;
}

export function clampCursor(editor: Editor): void {
	const line = Math.max(
		0,
		Math.min(editor.buffer.last, editor.window.cursor.line),
	);
	const length = editor.buffer.lines[line].length;
	const insert = editor.mode === "insert" || editor.mode === "replace";
	const max = insert ? length : Math.max(0, length - 1);
	const col = Math.max(0, Math.min(max, editor.window.cursor.col));
	editor.window.cursor = {
		line,
		col: insideChar(editor.buffer.lines[line], col) ? col - 1 : col,
	};
}

export function fixView(editor: Editor): void {
	const height = Math.max(1, editor.window.height);
	const scrolloff = Math.min(
		editor.options.scrolloff,
		Math.floor((height - 1) / 2),
	);
	editor.window.top = Folding.rowStart(
		editor.buffer,
		Math.max(0, Math.min(editor.buffer.last, editor.window.top)),
	);
	editor.window.skip = Math.max(
		0,
		Math.min(editor.window.skip, lineHeight(editor, editor.window.top) - 1),
	);
	if (editor.window.scrolled) {
		const {screen, low, high} = cursorRows(editor, scrolloff);
		const row = Math.max(low, Math.min(high, cursorRow(editor)));
		const target =
			screen
				.slice(row, high + 1)
				.find((other) => other.between === undefined) ??
			screen.slice(0, row).findLast((other) => other.between === undefined);
		if (target) {
			const text = editor.buffer.lines[target.line];
			const end = target.to < text.length
				? target.to - 1
				: Math.max(0, text.length - 1);
			editor.window.cursor = {
				line: target.line,
				col: Math.max(target.from, Math.min(end, wantCol(editor, target.line))),
			};
			editor.window.keepWant = true;
			clampCursor(editor);
		} else {
			// Nothing but deleted lines is in view: bring the cursor's line in.
			scrollToCursor(editor, scrolloff);
		}
	} else {
		scrollToCursor(editor, scrolloff);
	}
	if (editor.wraps) {
		editor.window.left = 0;
		return;
	}
	const width = textWidth(editor);
	const column = cursorColumn(editor);
	const start = displayCol(
		editor.buffer.lines[editor.window.cursor.line],
		editor.window.cursor.col,
		editor.options.tabstop,
	);
	if (start < editor.window.left) {
		editor.window.left = column - start < width ? start : column;
	} else if (column >= editor.window.left + width) {
		editor.window.left = column - width + 1;
	}
}

export function scrollToCursor(editor: Editor, scrolloff: number): void {
	const height = Math.max(1, editor.window.height);
	const {line} = editor.window.cursor;
	const part = rowIn(editor, line, editor.window.cursor.col);
	const size = lineHeight(editor, line);
	const end = size > height ? part : size - 1;
	let bottom =
		rowsBetween(editor, editor.window.top, line) -
		editor.window.skip +
		end +
		rowsAfter(editor, line, scrolloff);
	while (bottom > height - 1 && editor.window.top < line) {
		bottom -= lineHeight(editor, editor.window.top) - editor.window.skip;
		editor.window.top = Folding.nextRow(editor.buffer, editor.window.top);
		editor.window.skip = 0;
	}
	const margin = topMargin(editor, scrolloff);
	if (
		cursorRow(editor) < margin &&
		(editor.window.top > 0 || editor.window.skip > 0)
	) {
		let top = topAbove(editor, line, part, margin, false);
		if (rowsBetween(editor, top, line) + end > height - 1) {
			top = topAbove(editor, line, part, margin, true);
		}
		if (top < editor.window.top || editor.window.skip > 0) {
			editor.window.top = top;
			editor.window.skip = 0;
		}
	}
	if (editor.window.top === line) {
		const row = part - editor.window.skip;
		if (row > height - 1) {
			editor.window.skip = part - (height - 1);
		} else if (row < 0) {
			editor.window.skip = part;
		}
	}
}

export function rowsAfter(editor: Editor, line: number, limit: number): number {
	let rows = 0;
	for (let next = Folding.nextRow(editor.buffer, line);
		next <= editor.buffer.last && rows < limit;
		next = Folding.nextRow(editor.buffer, next)) {
		rows += lineHeight(editor, next);
	}
	return Math.min(rows, limit);
}

export function cursorRows(
	editor: Editor,
	scrolloff: number,
): {screen: ScreenRow[]; low: number; high: number} {
	const screen = screenRows(editor);
	const content = Math.max(
		1,
		screen.filter((row) => row.line <= editor.buffer.last).length,
	);
	const final = screen[content - 1];
	const ends =
		final.line === Folding.rowStart(editor.buffer, editor.buffer.last) &&
		final.part === lineHeight(editor, final.line) - 1;
	const low = editor.window.top === 0 && editor.window.skip === 0
		? 0
		: Math.min(topMargin(editor, scrolloff), content - 1);
	const high = Math.max(
		low,
		ends
			? content - 1
			: Math.min(content - 1, editor.window.height - 1 - scrolloff),
	);
	return {screen, low, high};
}

export function topAbove(
	editor: Editor,
	line: number,
	part: number,
	want: number,
	atMost: boolean,
): number {
	let top = Folding.rowStart(editor.buffer, line);
	let rows = part;
	while (top > 0 && rows < want) {
		const previous = Folding.rowStart(editor.buffer, top - 1);
		const size = lineHeight(editor, previous);
		if (atMost && rows + size > want) {
			break;
		}
		top = previous;
		rows += size;
	}
	return top;
}

export function lastTop(editor: Editor): number {
	const last = Folding.rowStart(editor.buffer, editor.buffer.last);
	return topAbove(
		editor,
		last,
		0,
		Math.max(0, editor.window.height - lineHeight(editor, last)),
		true,
	);
}

// The rows a line wraps onto past its first start in as far as it's
// indented, and in code one step further, in writing under a list item's
// text, so the line's shape holds and
// what's carried over doesn't look like a line of its own. A row keeps
// twenty columns at least.
export function wrapLead(editor: Editor, line: number): number {
	const text = editor.buffer.lines[line] ?? "";
	const {tabstop, shiftwidth} = editor.options;
	const prose = PROSE.has(editor.buffer.filetype ?? "");
	// In writing, an item of a list hangs under its text, past its mark.
	const opening =
		(prose ? /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/ : /^[ \t]*/)
			.exec(text)?.[0] ?? /^[ \t]*/.exec(text)![0];
	const lead =
		displayCol(text, opening.length, tabstop) +
		(prose ? 0 : shiftwidth || tabstop);
	return Math.max(0, Math.min(lead, textWidth(editor) - MIN_WRAPPED));
}

// Whether wrapped lines break at blanks: in writing they do, as a page's
// words are kept whole, and in code as 'linebreak' says, unless :set has
// said for the buffer.
export function breaksAtBlanks(editor: Editor): boolean {
	return editor.buffer.linebreak ??
		(PROSE.has(editor.buffer.filetype ?? "") || editor.options.linebreak);
}

export function wrapStarts(editor: Editor, line: number): number[] {
	const text = editor.buffer.lines[line];
	if (
		!editor.wraps ||
		text === undefined ||
		Folding.isFoldMarker(editor.buffer, line)
	) {
		return [0];
	}
	const width = textWidth(editor);
	const {tabstop} = editor.options;
	const linebreak = breaksAtBlanks(editor);
	const lead = wrapLead(editor, line);
	const key = `${width}\u0000${tabstop}\u0000${lead}\u0000${linebreak}\u0000${text}`;
	let starts = editor.screen.wrapCache.get(key);
	if (!starts) {
		starts = wrapText(text, width, tabstop, lead, linebreak);
		if (editor.screen.wrapCache.size > 4096) {
			editor.screen.wrapCache.clear();
		}
		editor.screen.wrapCache.set(key, starts);
	}
	return starts;
}

export function lineHeight(editor: Editor, line: number): number {
	return line > editor.buffer.last
		? 1
		: editor.rowsAbove(line).length +
			wrapStarts(editor, line).length +
			editor.rowsBelow(line).length;
}

export function partAt(editor: Editor, line: number, col: number): number {
	const starts = wrapStarts(editor, line);
	let part = 0;
	while (part + 1 < starts.length && starts[part + 1] <= col) {
		part++;
	}
	return part;
}

// The row of a column within its line's rows, deleted lines included.
export function rowIn(editor: Editor, line: number, col: number): number {
	return editor.rowsAbove(line).length + partAt(editor, line, col);
}

export function rowsBetween(editor: Editor, from: number, to: number): number {
	if (to < from) {
		return -rowsBetween(editor, to, from);
	}
	if (!editor.wraps && editor.bare()) {
		return Folding.rowCount(editor.buffer, from, to);
	}
	let rows = 0;
	for (let line = from;
		line < to && line <= editor.buffer.last;
		line = Folding.nextRow(editor.buffer, line)) {
		rows += lineHeight(editor, line);
	}
	return rows;
}

export function cursorRow(editor: Editor): number {
	const {line, col} = editor.window.cursor;
	return rowsBetween(
		editor,
		editor.window.top,
		Folding.rowStart(editor.buffer, line),
	) - editor.window.skip + rowIn(editor, line, col);
}

// Lines drawn in place of one, and the line drawn after them: how a fold
// is drawn while it opens or shuts.
export type Reshape = (line: number) => {lines: number[]; next: number} |
	undefined;

export function screenRows(
	editor: Editor,
	top = editor.window.top,
	skip = editor.window.skip,
	reshape?: Reshape,
): ScreenRow[] {
	const rows: ScreenRow[] = [];
	const height = Math.max(1, editor.window.height);
	let line = top;
	let part = skip;
	// Lines a reshape gave, still to draw, and the line to go on from.
	let queued: number[] = [];
	let after: number | undefined;
	let fresh = true;
	while (rows.length < height) {
		const shaped = fresh && reshape && line <= editor.buffer.last
			? reshape(line)
			: undefined;
		if (shaped && shaped.lines.length) {
			[line, ...queued] = shaped.lines;
			after = shaped.next;
		}
		if (line > editor.buffer.last) {
			rows.push({line, part: 0, from: 0, to: 0});
			line++;
			continue;
		}
		const starts = wrapStarts(editor, line);
		const length = editor.buffer.lines[line].length;
		const above = editor.rowsAbove(line);
		const below = editor.rowsBelow(line);
		const size = above.length + starts.length + below.length;
		for (; part < size && rows.length < height; part++) {
			const at = part - above.length;
			if (at < 0) {
				rows.push({line, part, from: 0, to: 0, between: above[part]});
			} else if (at < starts.length) {
				rows.push({line, part, from: starts[at], to: starts[at + 1] ?? length});
			} else {
				rows.push({
					line,
					part,
					from: length,
					to: length,
					between: below[at - starts.length],
				});
			}
		}
		part = 0;
		fresh = !queued.length;
		if (queued.length) {
			line = queued.shift()!;
		} else if (after !== undefined) {
			line = after;
			after = undefined;
		} else {
			line = Folding.nextRow(editor.buffer, line);
		}
	}
	return rows;
}

export function lineAtRow(editor: Editor, top: number, row: number): number {
	let rows = row;
	for (let line = top;
		line <= editor.buffer.last;
		line = Folding.nextRow(editor.buffer, line)) {
		const size = lineHeight(editor, line);
		if (rows < size) {
			return line;
		}
		rows -= size;
	}
	return editor.buffer.last + 1;
}

export function header(editor: Editor): {lines: number[]; skipped: number} {
	return editor.window.skip
		? {lines: [], skipped: 0}
		: stickyLines(
			editor,
			editor.window.top,
			Math.min(MAX_STICKY, cursorRow(editor)),
		);
}

export function stickyLines(
	editor: Editor,
	top = editor.window.top,
	room = MAX_STICKY,
): {lines: number[]; skipped: number} {
	if (
		!editor.options.stickyscroll ||
		!editor.syntax ||
		!editor.buffer.filetype ||
		top <= 0 ||
		room <= 0
	) {
		return {lines: [], skipped: 0};
	}
	editor.buffer.parsed.setFiletype(editor.buffer.filetype);
	editor.buffer.parsed.update(
		editor.buffer.lines,
		editor.buffer.revisionCounter,
	);
	// Each row of the header covers a line, or a closed fold, and holds a
	// block only while the block goes on past it. So the header grows by
	// a row as a block's first line slides under it, and gives the row
	// back as the closing line arrives, without its other rows changing.
	const limit = Math.min(room, MAX_STICKY);
	let rows = 0;
	let around: Array<{from: number; end: number}> = [];
	for (; rows < limit; rows++) {
		const line = lineAtRow(editor, top, rows);
		const next = Folding.nextRow(editor.buffer, line);
		const blocks = editor.buffer.parsed.contextRanges(line)
			.filter((block) => block.end >= next);
		if (blocks.length <= rows) {
			break;
		}
		around = blocks;
	}
	if (!rows) {
		return {lines: [], skipped: 0};
	}
	// A full header can have more blocks than rows, counting one whose
	// first line it covers, and then leaves out the middle ones. One
	// with a row to spare has only let go of blocks that end on the
	// first line below it.
	const below = lineAtRow(editor, top, rows);
	if (rows === limit) {
		const held = new Set(around.map((block) => block.from));
		around.push(
			...editor.buffer.parsed.contextRanges(below)
				.filter((block) => !held.has(block.from)),
		);
		around.sort((a, b) => a.from - b.from);
	} else {
		around.length = rows;
	}
	const all = around.map((block) => block.from);
	const lines = all.length > rows
		? [all[0], ...all.slice(all.length - rows + 1)]
		: all;
	return {lines, skipped: all.length - lines.length};
}

export function topMargin(editor: Editor, scrolloff: number): number {
	if (
		!editor.options.stickyscroll || !editor.syntax || !editor.buffer.filetype
	) {
		return scrolloff;
	}
	editor.buffer.parsed.setFiletype(editor.buffer.filetype);
	return editor.buffer.parsed.parses
		? Math.min(MAX_STICKY, Math.floor((editor.window.height - 1) / 2))
		: scrolloff;
}

export function screenStep(
	editor: Editor,
	p: Pos,
	sign: number,
	count: number,
): Pos | null {
	const {tabstop} = editor.options;
	let line = p.line;
	let part = partAt(editor, line, p.col);
	const here = editor.buffer.lines[line];
	const goal = editor.screen.goal;
	// Where the cursor is across the row, the lead a wrapped row starts
	// with counted, so it goes straight up and down as it's shown.
	const offset = goal && goal.line === p.line && goal.col === p.col
		? goal.offset
		: displayCol(here, p.col, tabstop) -
			displayCol(here, wrapStarts(editor, line)[part], tabstop) +
			(part > 0 ? wrapLead(editor, line) : 0);
	let moved = false;
	for (let i = 0; i < count; i++) {
		if (sign > 0) {
			if (part + 1 < wrapStarts(editor, line).length) {
				part++;
			} else if (Folding.rowEnd(editor.buffer, line) < editor.buffer.last) {
				line = Folding.nextRow(editor.buffer, line);
				part = 0;
			} else {
				break;
			}
		} else if (part > 0) {
			part--;
		} else if (Folding.rowStart(editor.buffer, line) > 0) {
			line = Folding.rowStart(
				editor.buffer,
				Folding.rowStart(editor.buffer, line) - 1,
			);
			part = wrapStarts(editor, line).length - 1;
		} else {
			break;
		}
		moved = true;
	}
	if (!moved) {
		return null;
	}
	const text = editor.buffer.lines[line];
	const starts = wrapStarts(editor, line);
	const base = displayCol(text, starts[part], tabstop);
	const end = part + 1 < starts.length
		? starts[part + 1] - 1
		: Math.max(0, text.length - 1);
	const across = offset - (part > 0 ? wrapLead(editor, line) : 0);
	const col = Math.max(
		starts[part],
		Math.min(end, colFromDisplay(text, base + Math.max(0, across), tabstop)),
	);
	editor.screen.goal = {line, col, offset};
	return {line, col};
}

export function wantCol(editor: Editor, line: number): number {
	const text = editor.buffer.lines[line];
	const insert = editor.mode === "insert" || editor.mode === "replace";
	const max = insert ? text.length : Math.max(0, text.length - 1);
	return Math.min(
		max,
		colFromDisplay(text, editor.window.want, editor.options.tabstop),
	);
}
