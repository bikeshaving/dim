// Visual mode: starting and ending a selection, the keys that work on
// one, and the block selection's own, which insert and change down a
// column.
import {
	type BlockSpan,
	type Editor,
	INCOMPLETE,
	KeyReader,
	type Parsed,
	type Range,
	TREE,
	TREE_VISUAL,
	type VisualShape,
} from "./editor.ts";
import * as Folding from "./folding.ts";
import * as Insert from "./insert.ts";
import {visual as visualKeys} from "./keys.ts";
import * as Operators from "./operators.ts";
import * as Plugging from "./plugging.ts";
import {
	before,
	charEnd,
	charWidth,
	colFromDisplay,
	displayCol,
	isChar,
	type Pos,
	toggleCase,
} from "./text.ts";

export function blockSpan(editor: Editor): BlockSpan {
	const {tabstop} = editor.options;
	const edges = (pos: Pos): [number, number] => {
		const text = editor.buffer.lines[pos.line];
		const left = displayCol(text, pos.col, tabstop);
		return [
			left,
			left +
			(pos.col < text.length
				? Math.max(1, charWidth(text, pos.col, left, tabstop))
				: 1),
		];
	};
	const a = edges(editor.window.anchor);
	const b = edges(editor.window.cursor);
	return {
		from: Math.min(editor.window.anchor.line, editor.window.cursor.line),
		to: Math.max(editor.window.anchor.line, editor.window.cursor.line),
		left: Math.min(a[0], b[0]),
		right: editor.blockToEnd ? Infinity : Math.max(a[1], b[1]),
	};
}

// The part of a line inside the block, as columns of its text.
export function blockCols(
	editor: Editor,
	line: number,
	span: BlockSpan,
): [number, number] {
	const text = editor.buffer.lines[line];
	const {tabstop} = editor.options;
	const from = colFromDisplay(text, span.left, tabstop);
	const to = span.right === Infinity
		? text.length
		: colFromDisplay(text, span.right, tabstop);
	return [from, Math.max(from, to)];
}

// What's selected, to draw: the selection being made, or the one a
// command typed from visual mode is for, until the command runs.
export function shownSelection(
	editor: Editor,
): {range: Range; block: BlockSpan | undefined} | undefined {
	const read = (): {range: Range; block: BlockSpan | undefined} =>
		({
			range: visualRange(editor),
			block: editor.mode === "visual-block" ? blockSpan(editor) : undefined,
		});
	if (editor.selecting) {
		return read();
	}
	const last = editor.window.lastVisual;
	if (
		editor.mode !== "cmdline" ||
		!editor.command.selected ||
		!last ||
		last.cursor.line > editor.buffer.last ||
		last.anchor.line > editor.buffer.last
	) {
		return undefined;
	}
	const {mode} = editor;
	const {anchor, cursor} = editor.window;
	Object.assign(editor, last);
	try {
		return read();
	} finally {
		Object.assign(editor, {mode, anchor, cursor});
	}
}

export function visualRange(editor: Editor): Range {
	const [start, end] = before(editor.window.cursor, editor.window.anchor)
		? [editor.window.cursor, editor.window.anchor]
		: [editor.window.anchor, editor.window.cursor];
	if (editor.mode === "visual-line") {
		return {
			linewise: true,
			from: Folding.foldStart(editor.buffer, start.line),
			to: Folding.foldEnd(editor.buffer, end.line),
		};
	}
	const endText = editor.buffer.lines[end.line];
	if (end.col >= endText.length && end.line < editor.buffer.last) {
		return {
			linewise: false,
			start: {...start},
			end: {line: end.line + 1, col: 0},
		};
	}
	return {
		linewise: false,
		start: {...start},
		end: {line: end.line, col: charEnd(endText, end.col)},
	};
}

export function startVisual(
	editor: Editor,
	mode: "visual" | "visual-line" | "visual-block",
): void {
	editor.mode = mode;
	editor.blockToEnd = false;
	editor.window.anchor = {...editor.window.cursor};
	editor.ui.message = undefined;
}

export function exitVisual(editor: Editor): void {
	const range = visualRange(editor);
	editor.window.lastVisual = {
		mode: editor.mode,
		anchor: {...editor.window.anchor},
		cursor: {...editor.window.cursor},
	};
	if (range.linewise) {
		editor.buffer.marks.set("<", {line: range.from, col: 0});
		editor.buffer.marks.set(">", {
			line: range.to,
			col: Math.max(0, editor.buffer.lines[range.to].length - 1),
		});
	} else {
		editor.buffer.marks.set("<", {...range.start});
		editor.buffer.marks.set(">", {
			line: range.end.line,
			col: Math.max(0, range.end.col - 1),
		});
	}
	editor.mode = "normal";
}

export function visualKey(editor: Editor, key: string): void {
	if (
		(key === "<Esc>" || key === "<C-c>") && editor.keys.pending.length === 0
	) {
		exitVisual(editor);
		return;
	}
	editor.keys.pending.push(key);
	let parsed: Parsed | null;
	try {
		parsed = parseVisual(editor, new KeyReader(editor.keys.pending));
	} catch (error) {
		if (error === INCOMPLETE) {
			return;
		}
		editor.keys.pending = [];
		throw error;
	}
	const keys = editor.keys.pending;
	editor.keys.pending = [];
	if (parsed) {
		const select = visualShape(editor);
		parsed.run();
		editor.afterCommand();
		if (parsed.repeatable && !editor.repeat.dotReplaying) {
			editor.repeat.dot = {body: keys, select};
			if (editor.mode === "insert" || editor.mode === "replace") {
				editor.repeat.dotRecording = editor.repeat.dot.body;
			}
		}
	}
}

export function visualShape(editor: Editor): VisualShape {
	const [start, end] = before(editor.window.anchor, editor.window.cursor)
		? [editor.window.anchor, editor.window.cursor]
		: [editor.window.cursor, editor.window.anchor];
	const lines = end.line - start.line;
	if (editor.mode === "visual-line") {
		return {linewise: true, lines, col: 0};
	}
	if (editor.mode === "visual-block") {
		return {
			linewise: false,
			block: true,
			lines,
			col: Math.abs(editor.window.cursor.col - editor.window.anchor.col),
		};
	}
	return {linewise: false, lines, col: lines ? end.col : end.col - start.col};
}

export function parseVisual(editor: Editor, k: KeyReader): Parsed | null {
	let key = k.next();
	let register: string | undefined;
	if (key === '"') {
		register = k.next();
		key = k.next();
	}
	const parsedCount = editor.parseCount(k, key);
	key = parsedCount.key;
	const count = parsedCount.count;
	const n = count ?? 1;
	const keys = Plugging.boundKeys(
		editor,
		key,
		k,
		(bound) => !!bound.over || !!bound.move,
	);
	if (keys.length > 1) {
		key = keys.join("");
	} else if (key === "g" || key === "z" || key === "[" || key === "]") {
		key += k.next();
	}
	const tree = editor.window.id === TREE;
	// In the tree Enter opens every file selected, d asks to delete them,
	// and m shows what can be done to them.
	if (tree && (key === "<CR>" || key === "d" || key === "x" || key === "m")) {
		const menu = key === "m" ? "m" : key === "<CR>" ? "" : "d";
		if (menu !== "" && menu !== "m" && menu !== "d") {
			return null;
		}
		return {
			run: () => {
				const [from, to] = [
					editor.window.anchor.line,
					editor.window.cursor.line,
				].sort((one, other) => one - other);
				exitVisual(editor);
				editor.sidebar.did = menu
					? {
						type: "menu",
						// m shows the menu; d goes straight to deleting.
						key: menu === "m" ? "" : menu,
						paths: editor.sidebar.tree!.paths(from, to),
						directory: false,
					}
					: {type: "open-all", paths: editor.sidebar.tree!.files(from, to)};
			},
		};
	}
	const over = editor.keys.own || tree
		? []
		: editor.plugins.bound.filter(
			(each) => each.over && each.keys.join("") === key,
		);
	if (over.length) {
		const typed = k.keys.slice(0, k.i);
		return {
			run: () => {
				const lines =
					[editor.window.anchor.line, editor.window.cursor.line].sort(
						(one, other) => one - other,
					) as [number, number];
				// Each plugin that binds the key may leave it to the next.
				if (
					over.every(
						(each) => Plugging.ask(
							editor,
							each.from,
							undefined,
							() => each.over?.(lines),
						) === false,
					)
				) {
					// They all left it, so it's read again as Dim's own.
					editor.keys.own = true;
					try {
						parseVisual(editor, new KeyReader(typed))?.run();
					} catch (error) {
						if (error !== INCOMPLETE) {
							throw error;
						}
					} finally {
						editor.keys.own = false;
					}
				} else if (editor.mode.startsWith("visual")) {
					exitVisual(editor);
				}
			},
		};
	}
	if (editor.mode === "visual-block" && !tree) {
		const block = parseBlock(editor, key, k, register);
		if (block) {
			return block;
		}
	}
	if (Object.hasOwn(visualKeys, key) && (!tree || TREE_VISUAL.has(key))) {
		return visualKeys[key](editor, {key, k, count, n, register});
	}
	const scroll = editor.parseScroll(key, count);
	if (scroll) {
		return scroll;
	}
	const motion = editor.parseMotion(key, k);
	if (!motion) {
		return null;
	}
	return {
		run: () => {
			editor.moveBy(motion, count);
			if (!motion.vertical) {
				editor.blockToEnd = false;
			}
		},
	};
}

// What the keys do to a block, where that differs from other selections.
export function parseBlock(
	editor: Editor,
	key: string,
	k: KeyReader,
	register: string | undefined,
): Parsed | undefined {
	const {tabstop} = editor.options;
	const take = (toEnd = false): BlockSpan => {
		const span = blockSpan(editor);
		exitVisual(editor);
		return toEnd ? {...span, right: Infinity} : span;
	};
	const text = (span: BlockSpan): string => {
		const rows: string[] = [];
		for (let i = span.from; i <= span.to; i++) {
			const [from, to] = blockCols(editor, i, span);
			rows.push(editor.buffer.lines[i].slice(from, to));
		}
		return rows.join("\n");
	};
	const map = (span: BlockSpan, change: (text: string) => string): void => {
		editor.change();
		for (let i = span.from; i <= span.to; i++) {
			const [from, to] = blockCols(editor, i, span);
			const line = editor.buffer.lines[i];
			editor.buffer.lines[i] =
				line.slice(0, from) + change(line.slice(from, to)) + line.slice(to);
		}
		editor.window.cursor = {
			line: span.from,
			col: colFromDisplay(editor.buffer.lines[span.from], span.left, tabstop),
		};
	};
	const insert = (span: BlockSpan, column: number, append: boolean): void => {
		editor.change();
		let line = editor.buffer.lines[span.from];
		const width = displayCol(line, line.length, tabstop);
		if (append && column !== Infinity && width < column) {
			line = editor.buffer.lines[span.from] = line + " ".repeat(column - width);
		}
		const start = {
			line: span.from,
			col: column === Infinity
				? line.length
				: colFromDisplay(line, column, tabstop),
		};
		editor.window.cursor = {...start};
		Insert.startInsert(editor, 1);
		editor.insert.block = {
			from: span.from + 1,
			to: span.to,
			column,
			append,
			start,
		};
	};
	switch (key) {
		case "$":
			return {
				run: () => {
					editor.window.cursor.col = Math.max(
						0,
						editor.buffer.lines[editor.window.cursor.line].length - 1,
					);
					editor.blockToEnd = true;
				},
			};
		case "O":
			return {
				run: () => {
					[editor.window.anchor.col, editor.window.cursor.col] = [
						editor.window.cursor.col,
						editor.window.anchor.col,
					];
				},
			};
		case "y":
			return {
				run: () => {
					const span = take();
					editor.setRegister(register, text(span), false, "yank", true);
					editor.window.cursor = {
						line: span.from,
						col: colFromDisplay(
							editor.buffer.lines[span.from],
							span.left,
							tabstop,
						),
					};
				},
			};
		case "d":
		case "x":
		case "<Del>":
		case "X":
		case "D":
			return {
				repeatable: true,
				run: () => {
					const span = take(key === "X" || key === "D");
					editor.setRegister(register, text(span), false, "delete", true);
					map(span, () => "");
				},
			};
		case "c":
		case "s":
		case "C":
			return {
				repeatable: true,
				run: () => {
					const span = take(key === "C");
					editor.setRegister(register, text(span), false, "delete", true);
					map(span, () => "");
					insert(span, span.left, false);
				},
			};
		case "I":
			return {
				repeatable: true,
				run: () => {
					const span = take();
					insert(span, span.left, false);
				},
			};
		case "A":
			return {
				repeatable: true,
				run: () => {
					const span = take();
					insert(span, span.right, true);
				},
			};
		case "r": {
			let ch = k.next();
			if (ch === "<Tab>") {
				ch = "\t";
			}
			if (!isChar(ch)) {
				return undefined;
			}
			return {
				repeatable: true,
				run: () => map(take(), (inside) => inside.replace(/[^]/gu, ch)),
			};
		}
		case "~":
			return {repeatable: true, run: () => map(take(), toggleCase)};
		case "u":
			return {
				repeatable: true,
				run: () => map(take(), (inside) => inside.toLowerCase()),
			};
		case "U":
			return {
				repeatable: true,
				run: () => map(take(), (inside) => inside.toUpperCase()),
			};
		case "p":
		case "P":
			return {
				run: () => {
					const reg = editor.getRegister(register ?? '"');
					if (!reg) {
						editor.error(`E353: Nothing in register ${register ?? '"'}`);
						return;
					}
					const span = take();
					const old = text(span);
					map(span, () => "");
					editor.registers.set("\u0000", reg);
					Operators.put(editor, "\u0000", true, 1);
					editor.registers.delete("\u0000");
					if (key === "p") {
						editor.setRegister(undefined, old, false, "delete", true);
					}
				},
			};
	}
	return undefined;
}

export function insertLines(editor: Editor, at: number, lines: string[]): void {
	editor.change();
	if (
		editor.buffer.lines.length === 1 &&
		editor.buffer.lines[0] === "" &&
		at === 0
	) {
		editor.buffer.lines.splice(0, 1, ...lines);
		return;
	}
	editor.buffer.lines.splice(at, 0, ...lines);
}
