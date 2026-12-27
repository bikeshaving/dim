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

export function foldStart(buffer: Buffer, line: number): number {
	return buffer.folds.closedAt(line)?.from ?? line;
}

export function foldEnd(buffer: Buffer, line: number): number {
	return buffer.folds.closedAt(line)?.to ?? line;
}

export function rowStart(buffer: Buffer, line: number): number {
	const fold = buffer.folds.closedAt(line);
	return !fold || line === fold.from ? line : fold.from + kept(fold);
}

export function rowEnd(buffer: Buffer, line: number): number {
	const fold = buffer.folds.closedAt(line);
	return !fold || (line === fold.from && kept(fold)) ? line : fold.to;
}

export function isFoldMarker(buffer: Buffer, line: number): boolean {
	const fold = buffer.folds.closedAt(line);
	return fold !== undefined && line === fold.from + kept(fold);
}

export function nextRow(buffer: Buffer, line: number): number {
	return rowEnd(buffer, line) + 1;
}

export function moveRows(buffer: Buffer, line: number, count: number): number {
	if (!buffer.folds.hasClosed) {
		return Math.max(0, Math.min(buffer.last, line + count));
	}
	let at = rowStart(buffer, Math.max(0, Math.min(buffer.last, line)));
	for (let i = 0; i < count && rowEnd(buffer, at) < buffer.last; i++) {
		at = nextRow(buffer, at);
	}
	for (let i = 0; i < -count && at > 0; i++) {
		at = rowStart(buffer, at - 1);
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
			.filter((block) => block.from > fold.from && block.from <= fold.to)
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

// The folds the code's shape gives: its syntax's, or else its indent's.
function codeFolds(editor: Editor): Fold[] {
	const syntax = syntaxFolds(editor);
	return syntax.length
		? syntax
		: indentFolds(
			editor.buffer.lines,
			editor.options.shiftwidth,
			editor.options.tabstop,
		);
}

// How many lines of a fold are shown when no count says how many.
const SHOWN = 20;

// Opens the lines around one a plugin's fold shuts, as zJ and zK would
// show them, and leaves the rest of the fold shut.
function showAround(editor: Editor, line: number): void {
	const {buffer} = editor;
	const fold = buffer.folds.closedAt(line);
	// The line a fold starts on is where the cursor would stay anyway.
	if (
		!fold?.given ||
		fold.label !== undefined ||
		fold.whole ||
		line <= fold.from + kept(fold)
	) {
		return;
	}
	const half = SHOWN / 2;
	const from = line - half - 1 - fold.from < 3 ? fold.from : line - half;
	const to = fold.to - (line + half) < 3 ? fold.to : line + half;
	const part = (start: number, end: number, closed: boolean): Fold => ({
		...fold,
		from: start,
		to: end,
		closed,
	});
	const {list} = buffer.folds;
	list.splice(
		list.indexOf(fold),
		1,
		...(from > fold.from ? [part(fold.from, from - 1, true)] : []),
		part(from, to, false),
		...(to < fold.to ? [part(to + 1, fold.to, true)] : []),
	);
	buffer.foldSplits = [
		...(buffer.foldSplits ?? []),
		...(from > fold.from ? [from] : []),
		...(to < fold.to ? [to + 1] : []),
	];
	buffer.folds.rebuild();
}

export function computeFolds(editor: Editor): void {
	const given = givenFolds(editor);
	const had = editor.buffer.foldsGiven;
	editor.buffer.foldsGiven = given;
	// Where the cursor is on the screen, for it to stay there when a
	// plugin first folds the text.
	const row = given && !had ? Screen.cursorRow(editor) : undefined;
	if (given) {
		// A plugin's folds start shut unless they say otherwise. After
		// that what was opened stays open: however the text or what it's
		// compared with has since redrawn the folds, and though they went
		// away for a while and came back.
		const opened = had
			? editor.buffer.folds.list.filter((fold) => fold.given && !fold.closed)
			: editor.buffer.foldsOpened;
		// A fold cut in two to show a part of it is given back in its parts.
		const cuts = editor.buffer.foldSplits ?? [];
		const parts = given.flatMap((fold) => {
			const inside = fold.label === undefined && !fold.whole
				? cuts.filter((cut) => cut > fold.from && cut <= fold.to)
					.sort((a, b) => a - b)
				: [];
			const ends = [...inside.map((cut) => cut - 1), fold.to];
			return [fold.from, ...inside]
				.map((from, i) => ({...fold, from, to: ends[i]}))
				.filter((part) => part.to > part.from);
		});
		// The code's own folds stay, where they don't cross the plugin's:
		// a block among what's shown, or one around a whole stretch.
		const shut = new Set(
			editor.buffer.folds.list
				.filter((fold) => !fold.given && fold.closed)
				.map((fold) => `${fold.from}:${fold.to}`),
		);
		const own = codeFolds(editor).filter((fold) =>
			parts.every(
				(part) =>
					fold.to < part.from ||
				fold.from > part.to ||
				(fold.from <= part.from && part.to <= fold.to),
			));
		editor.buffer.folds.set([
			...parts.map(({from, to, label, whole, open, once}): Fold => ({
				from,
				to,
				label,
				whole,
				once,
				depth: 0,
				given: true,
				closed: open === undefined && opened
					? !opened.some((fold) => fold.from <= to && from <= fold.to)
					: !open,
			})),
			...own.map((fold) => ({
				...fold,
				closed: shut.has(`${fold.from}:${fold.to}`),
			})),
		]);
		joinShut(editor.buffer);
		if (row !== undefined) {
			// What they'd shut where the cursor is stays open around it.
			const {window} = editor;
			showAround(editor, window.cursor.line);
			window.top = Screen.topAbove(
				editor,
				window.cursor.line,
				Screen.partAt(editor, window.cursor.line, window.cursor.col),
				Math.max(0, row),
				true,
			);
			window.skip = 0;
		}
		return;
	}
	if (had) {
		editor.buffer.foldsOpened = editor.buffer.folds.list
			.filter((fold) => !fold.closed)
			.map(({from, to}) => ({from, to}));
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
	const folds = codeFolds(editor);
	for (const fold of folds) {
		fold.closed =
			known.get(`${fold.from}:${fold.depth}`) ??
			fold.depth > editor.options.foldlevel;
	}
	editor.buffer.folds.set(folds);
}

// Shuts again the folds that stay open once they're opened, each one
// whole: the parts zJ and zK cut them in are gone.
export function foldAgain(editor: Editor): void {
	const {buffer} = editor;
	for (const fold of buffer.folds.list) {
		if (fold.once) {
			fold.spent = false;
			fold.closed = true;
		}
	}
	if (buffer.foldSplits && buffer.foldsGiven) {
		buffer.foldSplits = undefined;
		computeFolds(editor);
	}
	joinShut(buffer);
}

// Two parts of one fold that are both shut are one fold again.
export function joinShut(buffer: Buffer): void {
	const {list} = buffer.folds;
	const given = list.filter((fold) => fold.given);
	const cuts = buffer.foldSplits ?? [];
	for (let i = given.length - 1; i > 0; i--) {
		const [above, below] = [given[i - 1], given[i]];
		if (
			above.closed &&
			below.closed &&
			below.from === above.to + 1 &&
			cuts.includes(below.from)
		) {
			cuts.splice(cuts.indexOf(below.from), 1);
			above.to = below.to;
			list.splice(list.indexOf(below), 1);
		}
	}
	buffer.folds.rebuild();
}

// Shows a part of a plugin's shut fold and leaves the rest shut: as many
// lines as the count, or twenty, under its top or over its bottom.
export function showPart(
	editor: Editor,
	down: boolean,
	count: number | undefined,
): void {
	const {buffer} = editor;
	const {line} = editor.window.cursor;
	const plain = (fold: Fold | undefined): fold is Fold =>
		!!fold?.given && fold.closed && fold.label === undefined && !fold.whole;
	const here = buffer.folds.closedAt(line);
	const fold = plain(here)
		? here
		: down
			? buffer.folds.closed.find((each) => plain(each) && each.from >= line)
			: buffer.folds.closed.findLast((each) => plain(each) && each.to <= line);
	if (!fold) {
		editor.error("E490: No fold found");
		return;
	}
	const {from, to} = fold;
	// The first line of the part that stays shut, or of the part shown.
	let cut: number;
	if (down) {
		cut = from + (count ?? SHOWN);
		if (to - cut < 3) {
			fold.closed = false;
		} else {
			fold.from = cut;
			if (cut - 1 > from) {
				buffer.folds.list.push({
					from,
					to: cut - 1,
					depth: 0,
					given: true,
					once: fold.once,
					closed: false,
				});
			}
		}
	} else {
		cut = to + 1 - (count ?? SHOWN);
		if (cut - 1 - from < 3) {
			fold.closed = false;
		} else {
			fold.to = cut - 1;
			if (to > cut) {
				buffer.folds.list.push({
					from: cut,
					to,
					depth: 0,
					given: true,
					once: fold.once,
					closed: false,
				});
			}
		}
	}
	if (fold.closed) {
		(buffer.foldSplits ??= []).push(cut);
	}
	buffer.folds.rebuild();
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
	const grown = change.nextLast - change.oldLast;
	editor.buffer.foldSplits = editor.buffer.foldSplits
		?.filter((cut) => cut < change.first || cut > change.oldLast)
		.map((cut) => (cut > change.oldLast ? cut + grown : cut));
	if (editor.buffer.foldmethod !== "manual") {
		computeFolds(editor);
	}
}

// Takes the folds a plugin gives, if they aren't the ones it gave last.
// Says whether it took new ones.
export function refold(editor: Editor): boolean {
	if (
		editor.buffer.foldmethod === "manual" ||
		givenFolds(editor) === editor.buffer.foldsGiven
	) {
		return false;
	}
	if (editor.buffer.foldLines) {
		computeFolds(editor);
	} else {
		ensureFolds(editor);
	}
	return true;
}

export function settleFolds(editor: Editor): void {
	syncFolds(editor);
	const {window} = editor;
	if (window.openFoldAtCursor) {
		window.jumped = {buffer: editor.buffer, line: window.cursor.line};
	} else if (
		window.jumped &&
		(window.jumped.buffer !== editor.buffer ||
			window.jumped.line !== window.cursor.line)
	) {
		window.jumped = undefined;
	}
	// Folds that come after a jump open where it went, as its own would.
	const late = refold(editor) && window.jumped !== undefined;
	const insert = editor.mode === "insert" || editor.mode === "replace";
	if (insert || window.openFoldAtCursor || late) {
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
		case "zU":
			foldAgain(editor);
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
