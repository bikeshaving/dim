// Folds, as the editor keeps them: which lines are hidden and which row
// stands for them, the folds a buffer has from its code's shape or from a
// plugin, and the keys that open and shut them. The folds themselves are
// in folds.ts.
import {OPEN_ALL_LEVEL} from "./buffer.ts";
import {type Editor, TREE} from "./editor.ts";
import {type Fold, Folds, indentFolds, kept, patchLines} from "./folds.ts";
import * as Plugging from "./plugging.ts";
import type {Folded} from "./plugin.ts";
import * as Screen from "./screen.ts";
import {displayCol} from "./text.ts";

export function foldStart(editor: Editor, line: number): number {
	return editor.folds.closedAt(line)?.from ?? line;
}

export function foldEnd(editor: Editor, line: number): number {
	return editor.folds.closedAt(line)?.to ?? line;
}

export function rowStart(editor: Editor, line: number): number {
	const fold = editor.folds.closedAt(line);
	return !fold || line === fold.from ? line : fold.from + kept(fold);
}

export function rowEnd(editor: Editor, line: number): number {
	const fold = editor.folds.closedAt(line);
	return !fold || (line === fold.from && !fold.whole) ? line : fold.to;
}

export function isFoldMarker(editor: Editor, line: number): boolean {
	const fold = editor.folds.closedAt(line);
	return fold !== undefined && line === fold.from + kept(fold);
}

export function nextRow(editor: Editor, line: number): number {
	return rowEnd(editor, line) + 1;
}

export function moveRows(editor: Editor, line: number, count: number): number {
	if (!editor.folds.hasClosed) {
		return Math.max(0, Math.min(editor.last, line + count));
	}
	let at = rowStart(editor, Math.max(0, Math.min(editor.last, line)));
	for (let i = 0; i < count && rowEnd(editor, at) < editor.last; i++) {
		at = nextRow(editor, at);
	}
	for (let i = 0; i < -count && at > 0; i++) {
		at = rowStart(editor, at - 1);
	}
	return at;
}

export function rowCount(editor: Editor, from: number, to: number): number {
	if (!editor.folds.hasClosed) {
		return to - from;
	}
	return from <= to
		? to - from - editor.folds.hiddenBetween(from, to)
		: -(from - to - editor.folds.hiddenBetween(to, from));
}

export function foldPreview(editor: Editor, line: number): number {
	const fold = editor.folds.closedAt(line);
	if (!fold) {
		return line;
	}
	if (fold.given) {
		return fold.from + kept(fold);
	}
	for (let at = fold.from + 1; at <= fold.to; at++) {
		if (editor.lines[at].trim()) {
			return at;
		}
	}
	return fold.from + 1;
}

export function foldText(editor: Editor, line: number): string {
	const fold = editor.folds.closedAt(line);
	if (!fold) {
		return "";
	}
	const count = fold.to - foldPreview(editor, line);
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
	const fold = editor.folds.closedAt(line);
	if (!fold?.given) {
		return undefined;
	}
	const hidden = fold.to - fold.from + 1 - kept(fold);
	let scope = "";
	if (editor.syntax && editor.filetype && fold.to < editor.last) {
		editor.parsed.setFiletype(editor.filetype);
		editor.parsed.update(editor.lines, editor.revisionCounter);
		scope = editor.parsed.contextRanges(fold.to + 1)
			.filter((block) => block.from > fold.from && block.from <= fold.to)
			.map((block) => editor.lines[block.from].trim().replace(/\s*[{(:[]$/, ""))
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
	const {line} = editor.cursor;
	const shut = editor.folds.closedAt(line);
	if (key === "<CR>" && shut?.given && isFoldMarker(editor, line)) {
		return "zo";
	}
	const chain = editor.folds.chain(line);
	const over = shut ? chain[chain.indexOf(shut) - 1] : chain.at(-1);
	return over?.whole && (key === "h" || line === over.from) ? "zc" : undefined;
}

export function foldIndent(editor: Editor, line: number): number {
	if (editor.folds.closedAt(line)?.given) {
		return 0;
	}
	const shown = editor.lines[foldPreview(editor, line)];
	return displayCol(
		shown,
		shown.length - shown.trimStart().length,
		editor.options.tabstop,
	);
}

export function markerColumn(editor: Editor): number {
	return Math.min(editor.want, foldIndent(editor, editor.cursor.line));
}

export function enterFold(editor: Editor): void {
	if (isFoldMarker(editor, editor.cursor.line)) {
		editor.cursor = {
			line: foldPreview(editor, editor.cursor.line),
			col: editor.cursor.col,
		};
	}
}

export function dropFolds(editor: Editor): void {
	editor.folds.set([]);
	editor.foldLines = undefined;
	editor.foldsGiven = undefined;
}

// The folds a plugin gives this buffer. Folds made by hand outrank them.
export function givenFolds(editor: Editor): Folded[] | undefined {
	if (editor.layout.shown === TREE) {
		return editor.sidebar.tree?.folds();
	}
	return editor.foldmethod === "manual"
		? undefined
		: Plugging.gather<Folded[]>(editor, "folds")[0];
}

export function ensureFolds(editor: Editor): void {
	if (editor.foldLines) {
		syncFolds(editor);
		return;
	}
	editor.foldLines = editor.lines.slice();
	editor.foldsRevision = editor.revisionCounter;
	if (editor.foldmethod !== "manual") {
		computeFolds(editor);
	}
}

export function syntaxFolds(editor: Editor): Fold[] {
	if (editor.foldmethod !== "syntax" || !editor.syntax || !editor.filetype) {
		return [];
	}
	editor.parsed.setFiletype(editor.filetype);
	editor.parsed.update(editor.lines, editor.revisionCounter);
	const folds: Fold[] = editor.parsed.foldRanges()
		.map(({from, to, closer}) => ({from, to, depth: 0, closed: false, closer}));
	const scratch = new Folds();
	scratch.set(folds);
	return scratch.list;
}

export function computeFolds(editor: Editor): void {
	const given = givenFolds(editor);
	const had = editor.foldsGiven;
	editor.foldsGiven = given;
	if (given) {
		// A plugin's folds start shut unless they say otherwise. After
		// that what was opened stays open, however a change to the text
		// has since divided it.
		const opened = had ? editor.folds.list.filter((fold) => !fold.closed) : [];
		editor.folds.set(
			given.map(({from, to, label, whole, open}) => ({
				from,
				to,
				label,
				whole,
				depth: 0,
				given: true,
				closed: open === undefined && had
					? !opened.some((fold) => fold.from <= from && to <= fold.to)
					: !open,
			})),
		);
		return;
	}
	// Whether a plugin's fold was open says nothing of the code's own.
	const known = new Map(
		had
			? []
			: editor.folds.list.map((fold) => [
				`${fold.from}:${fold.depth}`,
				fold.closed,
			]),
	);
	const syntax = syntaxFolds(editor);
	const folds = syntax.length
		? syntax
		: indentFolds(
			editor.lines,
			editor.options.shiftwidth,
			editor.options.tabstop,
		);
	for (const fold of folds) {
		fold.closed =
			known.get(`${fold.from}:${fold.depth}`) ??
			fold.depth > editor.options.foldlevel;
	}
	editor.folds.set(folds);
}

export function syncFolds(editor: Editor): void {
	if (!editor.foldLines || editor.foldsRevision === editor.revisionCounter) {
		return;
	}
	editor.foldsRevision = editor.revisionCounter;
	const change = patchLines(editor.foldLines, editor.lines);
	if (!change) {
		return;
	}
	editor.folds.shift(change);
	if (editor.foldmethod !== "manual") {
		computeFolds(editor);
	}
}

// Takes the folds a plugin gives, if they aren't the ones it gave last.
export function refold(editor: Editor): void {
	if (
		editor.foldmethod !== "manual" && givenFolds(editor) !== editor.foldsGiven
	) {
		if (editor.foldLines) {
			computeFolds(editor);
		} else {
			ensureFolds(editor);
		}
	}
}

export function settleFolds(editor: Editor): void {
	syncFolds(editor);
	refold(editor);
	const insert = editor.mode === "insert" || editor.mode === "replace";
	if (insert || editor.openFoldAtCursor) {
		if (editor.folds.closedAt(editor.cursor.line)) {
			enterFold(editor);
			openChain(editor, editor.cursor.line);
		}
	} else {
		const line = rowStart(
			editor,
			Math.max(0, Math.min(editor.last, editor.cursor.line)),
		);
		if (line !== editor.cursor.line) {
			editor.cursor = {line, col: editor.cursor.col};
		}
	}
	editor.openFoldAtCursor = false;
	if (
		editor.foldLines &&
		!editor.foldsGiven &&
		editor.foldmethod !== "manual" &&
		editor.options.foldlevel >= OPEN_ALL_LEVEL &&
		!editor.folds.list.some((fold) => fold.closed)
	) {
		dropFolds(editor);
	}
}

export function openChain(editor: Editor, line: number): void {
	for (const fold of editor.folds.chain(line)) {
		fold.closed &&= line > fold.to;
	}
	editor.folds.rebuild();
}

export function setFoldmethod(
	editor: Editor,
	method: "syntax" | "indent" | "manual",
): void {
	if (method === editor.foldmethod) {
		return;
	}
	editor.foldmethod = method;
	if (method !== "manual") {
		dropFolds(editor);
		foldOptionsChanged(editor);
	}
}

export function foldOptionsChanged(editor: Editor): void {
	const {foldenable, foldlevel} = editor.options;
	const levelChanged = foldlevel !== editor.lastFoldLevel;
	editor.lastFoldLevel = foldlevel;
	if (editor.folds.enabled !== foldenable) {
		editor.folds.enabled = foldenable;
		editor.folds.rebuild();
	}
	if (
		editor.foldmethod !== "manual" &&
		!editor.foldLines &&
		foldlevel < OPEN_ALL_LEVEL
	) {
		ensureFolds(editor);
	} else if (editor.foldmethod !== "manual" && editor.foldLines) {
		computeFolds(editor);
	}
	if (levelChanged && editor.foldLines) {
		editor.folds.applyLevel(foldlevel);
	}
	cursorToClosedFold(editor);
}

export function createFold(editor: Editor, from: number, to: number): void {
	ensureFolds(editor);
	editor.foldmethod = "manual";
	if (to > from) {
		editor.folds.add(from, to);
		setFoldEnable(editor, true);
		cursorToClosedFold(editor);
	}
}

export function setFoldEnable(editor: Editor, enabled: boolean): void {
	editor.options.foldenable = enabled;
	if (editor.folds.enabled !== enabled) {
		editor.folds.enabled = enabled;
		editor.folds.rebuild();
	}
}

export function cursorToClosedFold(editor: Editor): void {
	const fold = editor.folds.closedAt(editor.cursor.line);
	if (fold && editor.cursor.line > fold.from + kept(fold)) {
		editor.cursor = {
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
	const {folds} = editor;
	const targets = new Set<Fold>();
	const each = (visit: (line: number) => void): void => {
		for (let line = from; line <= to; line = nextRow(editor, line)) {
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
			editor.foldmethod = "manual";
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
	const {folds, options} = editor;
	const line = editor.cursor.line;
	const setLevel = (level: number): void => {
		options.foldlevel = Math.max(0, level);
		editor.lastFoldLevel = options.foldlevel;
		folds.applyLevel(options.foldlevel);
		setFoldEnable(editor, true);
	};
	switch (key) {
		case "zo":
			enterFold(editor);
			for (let i = 0; i < count; i++) {
				foldRange(editor, "zo", editor.cursor.line, editor.cursor.line);
			}
			return;
		case "zc":
			for (let i = 0; i < count; i++) {
				foldRange(
					editor,
					"zc",
					foldStart(editor, editor.cursor.line),
					foldStart(editor, editor.cursor.line),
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
			openChain(editor, line);
			return;
		case "zx":
			folds.applyLevel(options.foldlevel);
			openChain(editor, line);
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
			editor.foldmethod = "manual";
			folds.set([]);
			return;
	}
}
