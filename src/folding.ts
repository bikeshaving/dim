// Folds, as the editor keeps them: which lines are hidden and which row
// stands for them, the folds a buffer has from its code's shape or from a
// plugin, and the keys that open and shut them. The folds themselves are
// in folds.ts.
import {type Buffer, OPEN_ALL_LEVEL} from "./buffer.ts";
import {type Editor, TREE} from "./editor.ts";
import {type Fold, Folds, indentFolds, kept, patchLines} from "./folds.ts";
import * as Plugging from "./plugging.ts";
import type {Folded} from "./plugin.ts";
import * as Screen from "./screen.ts";
import {displayCol} from "./text.ts";
import type {EditorWindow} from "./windows.ts";

// The fold a line is shut in. Lines a plugin hides aren't in a fold: what
// is done to a line beside them isn't done to them.
function shutFold(buffer: Buffer, line: number): Fold | undefined {
	const fold = buffer.folds.closedAt(line);
	return fold?.hides ? undefined : fold;
}

export function foldStart(buffer: Buffer, line: number): number {
	return shutFold(buffer, line)?.from ?? line;
}

export function foldEnd(buffer: Buffer, line: number): number {
	return shutFold(buffer, line)?.to ?? line;
}

export function rowStart(buffer: Buffer, line: number): number {
	const fold = buffer.folds.closedAt(line);
	return !fold || line === fold.from ? line : fold.from + kept(fold);
}

export function rowEnd(buffer: Buffer, line: number): number {
	const fold = buffer.folds.closedAt(line);
	return !fold || (line === fold.from && !fold.whole) ? line : fold.to;
}

export function isFoldMarker(buffer: Buffer, line: number): boolean {
	const fold = buffer.folds.closedAt(line);
	return fold !== undefined && line === fold.from + kept(fold);
}

export function nextRow(buffer: Buffer, line: number): number {
	return rowEnd(buffer, line) + 1;
}

// The line some rows up or down. The cursor walks into hidden lines a
// line at a time, and they show as it does; the view steps over them as
// one row.
export function moveRows(
	buffer: Buffer,
	line: number,
	count: number,
	walk = false,
): number {
	if (!buffer.folds.hasClosed) {
		return Math.max(0, Math.min(buffer.last, line + count));
	}
	const hides = (at: number): boolean =>
		walk && buffer.folds.closedAt(at)?.hides === true;
	let at = rowStart(buffer, Math.max(0, Math.min(buffer.last, line)));
	for (let i = 0; i < count; i++) {
		if (hides(at) && at < buffer.last) {
			at++;
		} else if (rowEnd(buffer, at) < buffer.last) {
			at = nextRow(buffer, at);
		}
	}
	for (let i = 0; i < -count && at > 0; i++) {
		at = hides(at - 1) ? at - 1 : rowStart(buffer, at - 1);
	}
	return at;
}

export function rowCount(buffer: Buffer, from: number, to: number): number {
	if (!buffer.folds.hasClosed) {
		return to - from;
	}
	return from <= to
		? to - from - buffer.folds.hiddenBetween(from, to)
		: -(from - to - buffer.folds.hiddenBetween(to, from));
}

export function foldPreview(buffer: Buffer, line: number): number {
	const fold = buffer.folds.closedAt(line);
	if (!fold) {
		return line;
	}
	if (fold.given) {
		return fold.from + kept(fold);
	}
	for (let at = fold.from + 1; at <= fold.to; at++) {
		if (buffer.lines[at].trim()) {
			return at;
		}
	}
	return fold.from + 1;
}

export function foldText(buffer: Buffer, line: number): string {
	const fold = buffer.folds.closedAt(line);
	if (!fold) {
		return "";
	}
	const count = fold.to - foldPreview(buffer, line);
	return count ? `··· ${count} more line${count === 1 ? "" : "s"}` : "";
}

// What the bar over a plugin's closed fold says: how many lines it
// hides, and the first line of each block the next line is in whose
// start is hidden too, as the header of a hunk in a diff names the
// function.
export function foldBar(
	editor: Editor,
	line: number,
): {count: string; scope: string} | undefined {
	const fold = editor.buffer.folds.closedAt(line);
	if (!fold?.given) {
		return undefined;
	}
	const hidden = fold.to - fold.from + 1 - kept(fold);
	let scope = "";
	if (editor.syntax && editor.buffer.filetype && fold.to < editor.buffer.last) {
		editor.buffer.parsed.setFiletype(editor.buffer.filetype);
		editor.buffer.parsed.update(
			editor.buffer.lines,
			editor.buffer.revisionCounter,
		);
		scope = editor.buffer.parsed.contextRanges(fold.to + 1)
			.filter((block) =>
				block.from >= fold.from + kept(fold) && block.from <= fold.to,
			)
			.map((block) =>
				editor.buffer.lines[block.from].trim().replace(/\s*[{(:[]$/, ""),
			)
			.join(" › ");
	}
	return {
		count: fold.label ?? `⋯ ${hidden} line${hidden === 1 ? "" : "s"}`,
		scope: fold.label ? "" : scope,
	};
}

// The fold command a key stands for where a plugin's folds are. Enter
// on the bar over one opens what it hides. A fold under a heading is
// shut by Enter on the heading, and by h from anywhere inside it.
export function headingKey(
	editor: Editor,
	key: string,
): "zo" | "zc" | undefined {
	if (key !== "<CR>" && key !== "h") {
		return undefined;
	}
	const {line} = editor.window.cursor;
	const shut = editor.buffer.folds.closedAt(line);
	if (key === "<CR>" && shut?.given && isFoldMarker(editor.buffer, line)) {
		return "zo";
	}
	const chain = editor.buffer.folds.chain(line);
	const over = shut ? chain[chain.indexOf(shut) - 1] : chain.at(-1);
	return over?.whole && (key === "h" || line === over.from) ? "zc" : undefined;
}

export function foldIndent(editor: Editor, line: number): number {
	if (editor.buffer.folds.closedAt(line)?.given) {
		return 0;
	}
	const shown = editor.buffer.lines[foldPreview(editor.buffer, line)];
	return displayCol(
		shown,
		shown.length - shown.trimStart().length,
		editor.options.tabstop,
	);
}

export function markerColumn(editor: Editor): number {
	return Math.min(
		editor.window.want,
		foldIndent(editor, editor.window.cursor.line),
	);
}

export function enterFold(window: EditorWindow): void {
	if (isFoldMarker(window.buffer, window.cursor.line)) {
		window.cursor = {
			line: foldPreview(window.buffer, window.cursor.line),
			col: window.cursor.col,
		};
	}
}

export function dropFolds(buffer: Buffer): void {
	buffer.folds.set([]);
	buffer.foldLines = undefined;
	buffer.foldsGiven = undefined;
}

// The folds a plugin gives this buffer. Folds made by hand outrank them.
export function givenFolds(editor: Editor): Folded[] | undefined {
	if (editor.window.id === TREE) {
		return editor.sidebar.tree?.folds();
	}
	return editor.buffer.foldmethod === "manual"
		? undefined
		: Plugging.gather<Folded[]>(editor, "folds")[0];
}

export function ensureFolds(editor: Editor): void {
	if (editor.buffer.foldLines) {
		syncFolds(editor);
		return;
	}
	editor.buffer.foldLines = editor.buffer.lines.slice();
	editor.buffer.foldsRevision = editor.buffer.revisionCounter;
	if (editor.buffer.foldmethod !== "manual") {
		computeFolds(editor);
	}
}

export function syntaxFolds(editor: Editor): Fold[] {
	if (
		editor.buffer.foldmethod !== "syntax" ||
		!editor.syntax ||
		!editor.buffer.filetype
	) {
		return [];
	}
	editor.buffer.parsed.setFiletype(editor.buffer.filetype);
	editor.buffer.parsed.update(
		editor.buffer.lines,
		editor.buffer.revisionCounter,
	);
	const folds: Fold[] = editor.buffer.parsed.foldRanges()
		.map(({from, to, closer}) => ({from, to, depth: 0, closed: false, closer}));
	const scratch = new Folds();
	scratch.set(folds);
	return scratch.list;
}

export function computeFolds(editor: Editor): void {
	const given = givenFolds(editor);
	const had = editor.buffer.foldsGiven;
	editor.buffer.foldsGiven = given;
	if (given) {
		// A plugin's folds start shut unless they say otherwise. After
		// that what was opened stays open, however the folds are redrawn.
		const opened = had
			? editor.buffer.folds.list.filter((fold) => !fold.closed)
			: undefined;
		editor.buffer.folds.set(
			given.map(({from, to, label, whole, open}) => ({
				from,
				to,
				label,
				whole,
				depth: 0,
				given: true,
				closed: open === undefined && opened
					? !opened.some((fold) => fold.from <= to && from <= fold.to)
					: !open,
			})),
		);
		return;
	}
	// Whether a plugin's fold was open says nothing of the code's own.
	const known = new Map(
		had
			? []
			: editor.buffer.folds.list.map((fold) => [
				`${fold.from}:${fold.depth}`,
				fold.closed,
			]),
	);
	const syntax = syntaxFolds(editor);
	const folds = syntax.length
		? syntax
		: indentFolds(
			editor.buffer.lines,
			editor.options.shiftwidth,
			editor.options.tabstop,
		);
	for (const fold of folds) {
		fold.closed =
			known.get(`${fold.from}:${fold.depth}`) ??
			fold.depth > editor.options.foldlevel;
	}
	editor.buffer.folds.set(folds);
}

// The lines a plugin hides in this buffer.
function givenHidden(editor: Editor): Folded[] | undefined {
	return editor.window.id === TREE
		? undefined
		: Plugging.gather<Folded[]>(editor, "hidden")[0];
}

// How many lines are shown on each side of the cursor where it comes to
// hidden lines, and how few lines are worth hiding.
const BESIDE = 3;
const LEAST = 3;

// Hides what a plugin hides, but for the lines that have been shown.
export function computeHidden(editor: Editor): void {
	const {buffer} = editor;
	const given = givenHidden(editor);
	if (given && !buffer.hiddenGiven) {
		buffer.shownLines = buffer.lines.slice();
		buffer.shownRevision = buffer.revisionCounter;
	}
	buffer.hiddenGiven = given;
	const shown = (buffer.shown ?? []).toSorted((a, b) => a.from - b.from);
	const hiding: Fold[] = [];
	for (const {from, to} of given ?? []) {
		let at = from;
		const hide = (end: number): void => {
			if (end - at + 1 >= LEAST) {
				hiding.push({
					from: at,
					to: end,
					depth: 0,
					closed: true,
					given: true,
					whole: true,
					hides: true,
				});
			}
		};
		for (const each of shown) {
			if (each.to >= at && each.from <= to) {
				hide(each.from - 1);
				at = Math.max(at, each.to + 1);
			}
		}
		hide(to);
	}
	buffer.folds.hiding = hiding;
	buffer.folds.rebuild();
}

// Shows hidden lines, and keeps them shown.
function show(editor: Editor, from: number, to: number): void {
	const {buffer} = editor;
	const apart = (buffer.shown ?? []).filter((each) => {
		if (each.to < from - 1 || each.from > to + 1) {
			return true;
		}
		from = Math.min(from, each.from);
		to = Math.max(to, each.to);
		return false;
	});
	buffer.shown = [...apart, {from, to}];
	computeHidden(editor);
}

// Hides again every line that was shown, but for those about the cursor.
export function hideAgain(editor: Editor): void {
	const {line} = editor.window.cursor;
	editor.buffer.shown = undefined;
	computeHidden(editor);
	if (editor.buffer.folds.closedAt(line)?.hides) {
		show(editor, line - BESIDE, line + BESIDE);
	}
}

// Keeps what's hidden in step with the text and with the plugin, and
// shows the lines the cursor has come to: those it crossed to get there
// when it didn't come far, and a few on each side.
function settleHidden(editor: Editor): void {
	const {buffer, window} = editor;
	if (buffer.shownLines && buffer.shownRevision !== buffer.revisionCounter) {
		buffer.shownRevision = buffer.revisionCounter;
		const change = patchLines(buffer.shownLines, buffer.lines);
		const grown = change ? change.nextLast - change.oldLast : 0;
		if (change && grown) {
			buffer.shown = buffer.shown?.map((each) => ({
				from: each.from > change.oldLast ? each.from + grown : each.from,
				to: each.to >= change.oldLast ? each.to + grown : each.to,
			}));
		}
	}
	if (givenHidden(editor) !== buffer.hiddenGiven) {
		computeHidden(editor);
	}
	if (!buffer.hiddenGiven) {
		buffer.shownLines = undefined;
	}
	const {line} = window.cursor;
	if (buffer.folds.closedAt(line)?.hides) {
		const last = window.settled ?? line;
		const near = Math.abs(line - last) <= window.height;
		// Coming up into hidden lines, they show where the bar was: the
		// line the cursor left stays on its row, and what's below it.
		const held =
			near &&
			last > line &&
			window.top <= last &&
			!buffer.folds.closedAt(window.top);
		const rows = held ? Screen.rowsBetween(editor, window.top, last) : 0;
		show(
			editor,
			Math.min(line, near ? last : line) - BESIDE,
			Math.max(line, near ? last : line) + BESIDE,
		);
		while (
			held &&
			window.top < line &&
			Screen.rowsBetween(editor, window.top, last) > rows
		) {
			window.top = nextRow(buffer, window.top);
		}
	}
}

// How many hidden lines are shown when no count says how many, and no
// block of the code does.
const SHOWN = 20;

// Shows a part of a stretch of hidden lines: the lines at its top, or
// the lines at its bottom. As many lines as the count, or else to where
// the block ends that its top is in, or back to where the block starts
// that the line after it is in. It's the next stretch down from the
// cursor, or the last one up.
export function showPart(
	editor: Editor,
	down: boolean,
	count: number | undefined,
): void {
	const {buffer} = editor;
	const {line} = editor.window.cursor;
	const fold = down
		? buffer.folds.closed.find((each) => each.hides && each.from >= line)
		: buffer.folds.closed.findLast((each) => each.hides && each.to <= line);
	if (!fold) {
		editor.error("No hidden lines");
		return;
	}
	const {from, to} = fold;
	let blocks: Array<{from: number; end: number}> = [];
	if (count === undefined && editor.syntax && buffer.filetype) {
		buffer.parsed.setFiletype(buffer.filetype);
		buffer.parsed.update(buffer.lines, buffer.revisionCounter);
		blocks = buffer.parsed.contextRanges(down ? from : to + 1);
	}
	if (down) {
		const ends = blocks
			.map((block) => block.end)
			.filter((end) => end >= from && end < to);
		show(
			editor,
			from,
			count === undefined && ends.length
				? Math.min(...ends)
				: from + (count ?? SHOWN) - 1,
		);
	} else {
		const starts = blocks
			.map((block) => block.from)
			.filter((start) => start > from && start <= to);
		show(
			editor,
			count === undefined && starts.length
				? Math.max(...starts)
				: to + 1 - (count ?? SHOWN),
			to,
		);
	}
}

export function syncFolds(editor: Editor): void {
	if (
		!editor.buffer.foldLines ||
		editor.buffer.foldsRevision === editor.buffer.revisionCounter
	) {
		return;
	}
	editor.buffer.foldsRevision = editor.buffer.revisionCounter;
	const change = patchLines(editor.buffer.foldLines, editor.buffer.lines);
	if (!change) {
		return;
	}
	editor.buffer.folds.shift(change);
	if (editor.buffer.foldmethod !== "manual") {
		computeFolds(editor);
	}
}

// Takes the folds a plugin gives, if they aren't the ones it gave last.
export function refold(editor: Editor): void {
	if (
		editor.buffer.foldmethod !== "manual" &&
		givenFolds(editor) !== editor.buffer.foldsGiven
	) {
		if (editor.buffer.foldLines) {
			computeFolds(editor);
		} else {
			ensureFolds(editor);
		}
	}
}

export function settleFolds(editor: Editor): void {
	syncFolds(editor);
	refold(editor);
	settleHidden(editor);
	const insert = editor.mode === "insert" || editor.mode === "replace";
	if (insert || editor.window.openFoldAtCursor) {
		if (editor.buffer.folds.closedAt(editor.window.cursor.line)) {
			enterFold(editor.window);
			openChain(editor.buffer, editor.window.cursor.line);
		}
	} else {
		const line = rowStart(
			editor.buffer,
			Math.max(0, Math.min(editor.buffer.last, editor.window.cursor.line)),
		);
		if (line !== editor.window.cursor.line) {
			editor.window.cursor = {line, col: editor.window.cursor.col};
		}
	}
	editor.window.openFoldAtCursor = false;
	editor.window.settled = editor.window.cursor.line;
	if (
		editor.buffer.foldLines &&
		!editor.buffer.foldsGiven &&
		editor.buffer.foldmethod !== "manual" &&
		editor.options.foldlevel >= OPEN_ALL_LEVEL &&
		!editor.buffer.folds.list.some((fold) => fold.closed)
	) {
		dropFolds(editor.buffer);
	}
}

export function openChain(buffer: Buffer, line: number): void {
	for (const fold of buffer.folds.chain(line)) {
		fold.closed &&= line > fold.to;
	}
	buffer.folds.rebuild();
}

export function setFoldmethod(
	editor: Editor,
	method: "syntax" | "indent" | "manual",
): void {
	if (method === editor.buffer.foldmethod) {
		return;
	}
	editor.buffer.foldmethod = method;
	if (method !== "manual") {
		dropFolds(editor.buffer);
		foldOptionsChanged(editor);
	}
}

export function foldOptionsChanged(editor: Editor): void {
	const {foldenable, foldlevel} = editor.options;
	const levelChanged = foldlevel !== editor.buffer.lastFoldLevel;
	editor.buffer.lastFoldLevel = foldlevel;
	if (editor.buffer.folds.enabled !== foldenable) {
		editor.buffer.folds.enabled = foldenable;
		editor.buffer.folds.rebuild();
	}
	if (
		editor.buffer.foldmethod !== "manual" &&
		!editor.buffer.foldLines &&
		foldlevel < OPEN_ALL_LEVEL
	) {
		ensureFolds(editor);
	} else if (editor.buffer.foldmethod !== "manual" && editor.buffer.foldLines) {
		computeFolds(editor);
	}
	if (levelChanged && editor.buffer.foldLines) {
		editor.buffer.folds.applyLevel(foldlevel);
	}
	cursorToClosedFold(editor);
}

export function createFold(editor: Editor, from: number, to: number): void {
	ensureFolds(editor);
	editor.buffer.foldmethod = "manual";
	if (to > from) {
		editor.buffer.folds.add(from, to);
		setFoldEnable(editor, true);
		cursorToClosedFold(editor);
	}
}

export function setFoldEnable(editor: Editor, enabled: boolean): void {
	editor.options.foldenable = enabled;
	if (editor.buffer.folds.enabled !== enabled) {
		editor.buffer.folds.enabled = enabled;
		editor.buffer.folds.rebuild();
	}
}

export function cursorToClosedFold(editor: Editor): void {
	const fold = editor.buffer.folds.closedAt(editor.window.cursor.line);
	if (fold && editor.window.cursor.line > fold.from + kept(fold)) {
		editor.window.cursor = {
			line: fold.from + kept(fold),
			col: Screen.wantCol(editor, fold.from + kept(fold)),
		};
	}
}

export function foldRange(
	editor: Editor,
	key: string,
	from: number,
	to: number,
): void {
	ensureFolds(editor);
	const {folds} = editor.buffer;
	const targets = new Set<Fold>();
	const each = (visit: (line: number) => void): void => {
		for (let line = from; line <= to; line = nextRow(editor.buffer, line)) {
			visit(line);
		}
	};
	switch (key) {
		case "zo":
			each((line) => {
				const closed = folds.closedAt(line);
				if (closed) {
					targets.add(closed);
				}
			});
			if (!targets.size && !folds.overlapping(from, to).length) {
				editor.error("E490: No fold found");
			}
			for (const fold of targets) {
				fold.closed = false;
			}
			break;
		case "zO":
			if (!folds.overlapping(from, to).length) {
				editor.error("E490: No fold found");
			}
			for (const fold of folds.overlapping(from, to)) {
				fold.closed = false;
			}
			break;
		case "zc":
			each((line) => {
				const chain = folds.chain(line);
				const closed = folds.closedAt(line);
				const target = closed
					? chain[chain.indexOf(closed) - 1]
					: chain[chain.length - 1];
				if (target) {
					targets.add(target);
				}
			});
			if (!targets.size && !folds.closedAt(from)) {
				editor.error("E490: No fold found");
			}
			for (const fold of targets) {
				fold.closed = true;
			}
			setFoldEnable(editor, true);
			break;
		case "zC":
			if (!folds.overlapping(from, to).length) {
				editor.error("E490: No fold found");
			}
			for (const fold of folds.overlapping(from, to)) {
				fold.closed = true;
			}
			setFoldEnable(editor, true);
			break;
		case "zd":
		case "zD":
			each((line) => {
				const chain = folds.chain(line);
				const closed = folds.closedAt(line);
				const target = key === "zD"
					? chain[0]
					: closed ?? chain[chain.length - 1];
				if (target) {
					targets.add(target);
				}
			});
			if (!targets.size) {
				editor.error("E490: No fold found");
				return;
			}
			editor.buffer.foldmethod = "manual";
			folds.list = folds.list.filter((fold) => {
				if (targets.has(fold)) {
					return false;
				}
				return key === "zd" ||
					![...targets].some(
						(target) => target.from <= fold.from && fold.to <= target.to,
					);
			});
			break;
	}
	folds.rebuild();
	cursorToClosedFold(editor);
}

export function runFoldCommand(
	editor: Editor,
	key: string,
	count: number,
): void {
	const {options} = editor;
	const {folds} = editor.buffer;
	const line = editor.window.cursor.line;
	const setLevel = (level: number): void => {
		options.foldlevel = Math.max(0, level);
		editor.buffer.lastFoldLevel = options.foldlevel;
		folds.applyLevel(options.foldlevel);
		setFoldEnable(editor, true);
	};
	switch (key) {
		case "zo":
			enterFold(editor.window);
			for (let i = 0; i < count; i++) {
				foldRange(
					editor,
					"zo",
					editor.window.cursor.line,
					editor.window.cursor.line,
				);
			}
			return;
		case "zc":
			for (let i = 0; i < count; i++) {
				foldRange(
					editor,
					"zc",
					foldStart(editor.buffer, editor.window.cursor.line),
					foldStart(editor.buffer, editor.window.cursor.line),
				);
			}
			return;
		case "zO":
		case "zC":
		case "zd":
		case "zD":
			foldRange(editor, key, line, line);
			return;
		case "za":
			foldRange(editor, folds.closedAt(line) ? "zo" : "zc", line, line);
			return;
		case "zA":
			foldRange(editor, folds.closedAt(line) ? "zO" : "zC", line, line);
			return;
		case "zv":
			openChain(editor.buffer, line);
			return;
		case "zx":
			folds.applyLevel(options.foldlevel);
			openChain(editor.buffer, line);
			return;
		case "zX":
			folds.applyLevel(options.foldlevel);
			return;
		case "zm":
			setLevel(Math.min(options.foldlevel, folds.deepest) - count);
			return;
		case "zM":
			setLevel(0);
			return;
		case "zr":
			setLevel(Math.min(folds.deepest, options.foldlevel + count));
			return;
		case "zR":
			setLevel(OPEN_ALL_LEVEL);
			return;
		case "zn":
			setFoldEnable(editor, false);
			return;
		case "zN":
			setFoldEnable(editor, true);
			return;
		case "zi":
			setFoldEnable(editor, !options.foldenable);
			return;
		case "zE":
			editor.buffer.foldmethod = "manual";
			folds.set([]);
			return;
	}
}
