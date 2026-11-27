// The keys that move the cursor, each by the keys that call it. A motion
// says where the cursor goes from a place, and what an operator takes when
// the motion follows one: whole lines, or the text up to or through where
// it lands.
import {resolve} from "node:path";

import type {Buffer} from "./buffer.ts";
import type {Editor, KeyReader, Motion} from "./editor.ts";
import * as Folding from "./folding.ts";
import type {Diagnostic} from "./lsp.ts";
import * as Objects from "./objects.ts";
import * as Screen from "./screen.ts";
import {
	before,
	charClass,
	charEnd,
	charStart,
	colFromDisplay,
	displayCol,
	escapeVim,
	firstNonBlank,
	isChar,
	type Pos,
} from "./text.ts";

// The key as typed, and the keys that follow for a motion that reads more.
export interface Typed {
	key: string;
	k: KeyReader;
}

// Gives the motion, or null when what follows the key makes no sense.
export type MotionKey = (editor: Editor, typed: Typed) => Motion | null;

function length(buffer: Buffer, line: number): number {
	return buffer.lines[line].length;
}

// Up or down by rows, keeping the column.
function vertical(buffer: Buffer, sign: number): Motion {
	return {
		kind: "linewise",
		vertical: true,
		move: (p, c) => {
			if (
				sign > 0
					? Folding.rowEnd(buffer, p.line) >= buffer.last
					: Folding.rowStart(buffer, p.line) <= 0
			) {
				return null;
			}
			return {
				line: Folding.moveRows(buffer, p.line, sign * (c ?? 1)),
				col: p.col,
			};
		},
	};
}

// Up or down by rows, to the first character that isn't blank.
function lineStart(buffer: Buffer, sign: number): Motion {
	return {
		kind: "linewise",
		move: (p, c) => {
			if (
				sign > 0
					? Folding.rowEnd(buffer, p.line) >= buffer.last
					: Folding.rowStart(buffer, p.line) <= 0
			) {
				return null;
			}
			const line = Folding.moveRows(buffer, p.line, sign * (c ?? 1));
			return {line, col: firstNonBlank(buffer.lines[line])};
		},
	};
}

// A step taken as many times as the count says, or until it can't be.
function repeat(
	step: (p: Pos) => Pos | null,
): (p: Pos, c: number | undefined) => Pos | null {
	return (p, c) => {
		let pos: Pos | null = p;
		for (let i = 0; i < (c ?? 1) && pos; i++) {
			pos = step(pos);
		}
		return pos;
	};
}

export const motions: Record<string, MotionKey> = {
	"h"(editor) {
		return {
			kind: "exclusive",
			move: (p, c) =>
				(p.col === 0
					? null
					: {
						line: p.line,
						col: charStart(editor.buffer.lines[p.line], p.col, c ?? 1),
					}),
		};
	},

	"l"(editor) {
		return {
			kind: "exclusive",
			move: (p, c, op) => {
				const text = editor.buffer.lines[p.line];
				const max = op ? text.length : charStart(text, text.length);
				if (p.col >= max) {
					return null;
				}
				return {line: p.line, col: Math.min(max, charEnd(text, p.col, c ?? 1))};
			},
		};
	},

	"j"(editor) {
		return vertical(editor.buffer, 1);
	},

	"k"(editor) {
		return vertical(editor.buffer, -1);
	},

	"gj"(editor, {key}) {
		const sign = key === "gj" ? 1 : -1;
		return {
			kind: "exclusive",
			move: (p, c, op) =>
				(editor.wraps
					? Screen.screenStep(editor, p, sign, c ?? 1)
					: vertical(editor.buffer, sign).move(p, c, op)),
		};
	},

	"+"(editor) {
		return lineStart(editor.buffer, 1);
	},

	"-"(editor) {
		return lineStart(editor.buffer, -1);
	},

	"_"(editor) {
		return {
			kind: "linewise",
			move: (p, c) => {
				const line = Math.min(editor.buffer.last, p.line + (c ?? 1) - 1);
				return {line, col: firstNonBlank(editor.buffer.lines[line])};
			},
		};
	},

	"0"() {
		return {kind: "exclusive", move: (p) => ({line: p.line, col: 0})};
	},

	"^"(editor) {
		return {
			kind: "exclusive",
			move: (p) => ({
				line: p.line,
				col: firstNonBlank(editor.buffer.lines[p.line]),
			}),
		};
	},

	"$"(editor) {
		return {
			kind: "inclusive",
			toEnd: true,
			move: (p, c) => {
				const line = Math.min(editor.buffer.last, p.line + (c ?? 1) - 1);
				return {line, col: Math.max(0, length(editor.buffer, line) - 1)};
			},
		};
	},

	"g_"(editor) {
		return {
			kind: "inclusive",
			move: (p, c) => {
				const line = Math.min(editor.buffer.last, p.line + (c ?? 1) - 1);
				return {
					line,
					col: Math.max(0, editor.buffer.lines[line].trimEnd().length - 1),
				};
			},
		};
	},

	"|"(editor) {
		return {
			kind: "exclusive",
			move: (p, c) => ({
				line: p.line,
				col: Math.min(
					(c ?? 1) - 1,
					Math.max(0, length(editor.buffer, p.line) - 1),
				),
			}),
		};
	},

	"w"(editor, {key}) {
		const big = key === "W";
		return {
			kind: "exclusive",
			move: (p, c, op) => {
				let pos = p;
				for (let i = 0; i < (c ?? 1); i++) {
					const next = Objects.nextWordStart(editor.buffer, pos, big);
					if (op && i === (c ?? 1) - 1 && next.line > pos.line) {
						return {line: pos.line, col: length(editor.buffer, pos.line)};
					}
					pos = next;
				}
				return pos;
			},
		};
	},

	"b"(editor, {key}) {
		return {
			kind: "exclusive",
			move: repeat((p) => {
				const big = key === "B";
				let pos = Objects.stepBack(editor.buffer, p);
				if (!pos) {
					return null;
				}
				while (true) {
					const text = editor.buffer.lines[pos.line];
					if (text.length === 0) {
						return pos;
					}
					if (pos.col < text.length && charClass(text[pos.col], big) !== 0) {
						break;
					}
					const back = Objects.stepBack(editor.buffer, pos);
					if (!back) {
						return {line: 0, col: 0};
					}
					pos = back;
				}
				const text = editor.buffer.lines[pos.line];
				const cls = charClass(text[pos.col], big);
				let col = pos.col;
				while (col > 0 && charClass(text[col - 1], big) === cls) {
					col--;
				}
				return {line: pos.line, col};
			}),
		};
	},

	"e"(editor, {key}) {
		return {
			kind: "inclusive",
			move: repeat((p) => Objects.wordEnd(editor.buffer, p, key === "E")),
		};
	},

	"ge"(editor, {key}) {
		return {
			kind: "inclusive",
			move: repeat((p) => {
				const big = key === "gE";
				const text = editor.buffer.lines[p.line];
				let col = p.col;
				const cls = charClass(text[col], big);
				if (cls !== 0) {
					while (col > 0 && charClass(text[col - 1], big) === cls) {
						col--;
					}
				}
				let pos = Objects.stepBack(editor.buffer, {line: p.line, col});
				while (pos) {
					const line = editor.buffer.lines[pos.line];
					if (line.length === 0) {
						return pos;
					}
					if (pos.col < line.length && charClass(line[pos.col], big) !== 0) {
						return pos;
					}
					pos = Objects.stepBack(editor.buffer, pos);
				}
				return {line: 0, col: 0};
			}),
		};
	},

	"f"(editor, {key, k}) {
		let ch = k.next();
		if (ch === "<Tab>") {
			ch = "\t";
		}
		if (!isChar(ch)) {
			return null;
		}
		const find = {
			ch,
			forward: key === "f" || key === "t",
			till: key === "t" || key === "T",
		};
		return {
			kind: find.forward ? "inclusive" : "exclusive",
			move: (p, c) => {
				editor.search.lastFind = find;
				return Objects.findChar(editor.buffer, p, find, c ?? 1, false);
			},
		};
	},

	";"(editor, {key}) {
		const last = editor.search.lastFind;
		if (!last) {
			return null;
		}
		const find = {...last, forward: key === ";" ? last.forward : !last.forward};
		return {
			kind: find.forward ? "inclusive" : "exclusive",
			move: (p, c) => Objects.findChar(editor.buffer, p, find, c ?? 1, true),
		};
	},

	"G"(editor) {
		return {
			kind: "linewise",
			jump: true,
			move: (_p, c) => {
				const line = c === undefined
					? editor.buffer.last
					: Math.min(editor.buffer.last, c - 1);
				return {line, col: firstNonBlank(editor.buffer.lines[line])};
			},
		};
	},

	"gg"(editor) {
		return {
			kind: "linewise",
			jump: true,
			move: (_p, c) => {
				const line = c === undefined ? 0 : Math.min(editor.buffer.last, c - 1);
				return {line, col: firstNonBlank(editor.buffer.lines[line])};
			},
		};
	},

	"H"(editor, {key}) {
		return {
			kind: "linewise",
			jump: true,
			move: (_p, c) => {
				const scrolloff = Math.min(
					editor.options.scrolloff,
					Math.floor((editor.window.height - 1) / 2),
				);
				const {screen, low, high} = Screen.cursorRows(editor, scrolloff);
				const shown = screen.filter((row) => row.line <= editor.buffer.last);
				const bottom = screen[Screen.cursorRows(editor, 0).high].line;
				let line: number;
				if (key === "H") {
					line = Math.max(
						screen[low].line,
						Folding.moveRows(editor.buffer, editor.window.top, (c ?? 1) - 1),
					);
				} else if (key === "L") {
					line = c === undefined
						? screen[high].line
						: Folding.moveRows(editor.buffer, bottom, 1 - c);
				} else {
					line =
						shown[Math.floor((shown.length - 1) / 2)]?.line ??
						editor.window.top;
				}
				line = Math.max(editor.window.top, Math.min(bottom, line));
				return {line, col: firstNonBlank(editor.buffer.lines[line])};
			},
		};
	},

	"zj"(editor) {
		return {
			kind: "linewise",
			move: (p) => {
				Folding.ensureFolds(editor);
				const end = Folding.foldEnd(editor.buffer, p.line);
				const fold = editor.buffer.folds.list.find(
					(candidate) => candidate.from > end,
				);
				return fold ? {line: fold.from, col: p.col} : null;
			},
		};
	},

	"zk"(editor) {
		return {
			kind: "linewise",
			move: (p) => {
				Folding.ensureFolds(editor);
				const start = Folding.foldStart(editor.buffer, p.line);
				const ends = editor
					.buffer.folds.list.filter((candidate) => candidate.to < start)
					.map((candidate) => candidate.to);
				return ends.length ? {line: Math.max(...ends), col: p.col} : null;
			},
		};
	},

	"[d"(editor, {key}) {
		return {
			kind: "exclusive",
			jump: true,
			move: (p, c) => {
				const forward = key === "]d";
				const count = c ?? 1;
				const notes = [...editor.fileDiagnostics].sort(
					(a, b) => a.line - b.line || a.col - b.col,
				);
				if (!notes.length) {
					editor.info("No errors or warnings here");
					return null;
				}
				let at: Pos = p;
				for (let i = 0; i < count; i++) {
					const after = (note: Diagnostic): boolean => note.line > at.line ||
						(note.line === at.line && note.col > at.col);
					const beforeIt = (note: Diagnostic): boolean => note.line < at.line ||
						(note.line === at.line && note.col < at.col);
					const note = forward
						? notes.find(after) ?? notes[0]
						: notes.findLast(beforeIt) ?? notes[notes.length - 1];
					at = {line: note.line, col: note.col};
				}
				return at;
			},
		};
	},

	"[z"(editor, {key}) {
		return {
			kind: "linewise",
			jump: true,
			move: (p) => {
				Folding.ensureFolds(editor);
				const chain = editor.buffer.folds.chain(p.line).reverse();
				const fold = chain.find((candidate) =>
					(key === "[z" ? candidate.from < p.line : candidate.to > p.line));
				return fold
					? {line: key === "[z" ? fold.from : fold.to, col: p.col}
					: null;
			},
		};
	},

	"}"(editor, {key}) {
		const forward = key === "}";
		return {
			kind: "exclusive",
			jump: true,
			move: (p, c, op) => {
				let line = p.line;
				for (let i = 0; i < (c ?? 1); i++) {
					if (forward) {
						while (
							line < editor.buffer.last && editor.buffer.lines[line] === ""
						) line++;
						while (
							line < editor.buffer.last && editor.buffer.lines[line] !== ""
						) line++;
					} else {
						while (line > 0 && editor.buffer.lines[line] === "") line--;
						while (line > 0 && editor.buffer.lines[line] !== "") line--;
					}
				}
				if (
					forward &&
					line === editor.buffer.last &&
					editor.buffer.lines[line] !== ""
				) {
					return {
						line,
						col: op
							? length(editor.buffer, line)
							: Math.max(0, length(editor.buffer, line) - 1),
					};
				}
				return {line, col: 0};
			},
		};
	},

	"%"(editor) {
		return {
			kind: "inclusive",
			jump: true,
			move: (p) => {
				const text = editor.buffer.lines[p.line];
				const pairs: Record<string, [string, string, boolean]> = {
					"(": ["(", ")", true],
					")": ["(", ")", false],
					"[": ["[", "]", true],
					"]": ["[", "]", false],
					"{": ["{", "}", true],
					"}": ["{", "}", false],
				};
				for (let col = p.col; col < text.length; col++) {
					const pair = pairs[text[col]];
					if (pair) {
						return Objects.scanBracket(
							editor.buffer,
							{line: p.line, col},
							pair[0],
							pair[1],
							pair[2],
						);
					}
				}
				return null;
			},
		};
	},

	"n"(editor, {key}) {
		return {
			kind: "exclusive",
			jump: true,
			move: (p, c) => {
				if (!editor.search.last) {
					editor.error("E35: No previous regular expression");
					return null;
				}
				const forward = key === "n"
					? editor.search.last.forward
					: !editor.search.last.forward;
				editor.search.highlight = true;
				return Objects.findPattern(
					editor,
					p,
					editor.search.last.pattern,
					forward,
					c ?? 1,
				);
			},
		};
	},

	"("(editor, {key}) {
		return {
			kind: "exclusive",
			jump: true,
			move: repeat((p) => {
				const starts = Objects.sentenceStarts(editor.buffer);
				const to = key === ")"
					? starts.find((start) => before(p, start))
					: starts.findLast((start) => before(start, p));
				return to ??
					(key === ")"
						? {
							line: editor.buffer.last,
							col: Math.max(0, length(editor.buffer, editor.buffer.last) - 1),
						}
						: {line: 0, col: 0});
			}),
		};
	},

	"[["(editor, {key}) {
		const brace = key === "[[" || key === "]]" ? "{" : "}";
		const step = key[0] === "]" ? 1 : -1;
		return {
			kind: "exclusive",
			jump: true,
			move: repeat((p) => {
				let line = p.line + step;
				while (
					line > 0 &&
					line < editor.buffer.last &&
					editor.buffer.lines[line][0] !== brace
				) {
					line += step;
				}
				return {line: Math.max(0, Math.min(editor.buffer.last, line)), col: 0};
			}),
		};
	},

	"[("(editor, {key}) {
		const [open, close] = key[1] === "(" || key[1] === ")"
			? ["(", ")"]
			: ["{", "}"];
		return {
			kind: "exclusive",
			jump: true,
			move: repeat((p) =>
				Objects.scanBracket(editor.buffer, p, open, close, key[0] === "]"),
			),
		};
	},

	"[m"(editor, {key}) {
		// Dim reads a method as a fold: these go to where blocks start and end.
		return {
			kind: "exclusive",
			jump: true,
			move: repeat((p) => {
				Folding.ensureFolds(editor);
				const edges = editor
					.buffer.folds.list.map((fold) =>
						(key[1] === "m" ? fold.from : fold.to),
					)
					.sort((a, b) => a - b);
				const line = key[0] === "]"
					? edges.find((edge) => edge > p.line)
					: edges.findLast((edge) => edge < p.line);
				return line === undefined
					? null
					: {line, col: firstNonBlank(editor.buffer.lines[line])};
			}),
		};
	},

	"g0"(editor, {key}) {
		return {
			kind: key === "g$" ? "inclusive" : "exclusive",
			move: (p) => {
				const text = editor.buffer.lines[p.line];
				const starts = Screen.wrapStarts(editor, p.line);
				const part = starts.findLastIndex((start) => start <= p.col);
				const from = starts[part];
				const to = starts[part + 1] ?? text.length;
				if (key === "g$") {
					return {line: p.line, col: Math.max(from, to - 1)};
				}
				if (key === "gm") {
					const {tabstop} = editor.options;
					return {
						line: p.line,
						col: Math.min(
							Math.max(from, to - 1),
							colFromDisplay(
								text,
								displayCol(text, from, tabstop) +
								Math.floor(Screen.textWidth(editor) / 2),
								tabstop,
							),
						),
					};
				}
				return {
					line: p.line,
					col: key === "g0" ? from : from + firstNonBlank(text.slice(from, to)),
				};
			},
		};
	},

	"gM"(editor) {
		return {
			kind: "exclusive",
			move: (p) => ({
				line: p.line,
				col: Math.floor(length(editor.buffer, p.line) / 2),
			}),
		};
	},

	"go"(editor) {
		return {
			kind: "exclusive",
			jump: true,
			move: (_, c) => {
				let offset = (c ?? 1) - 1;
				let line = 0;
				while (
					line < editor.buffer.last && offset > length(editor.buffer, line)
				) {
					offset -= length(editor.buffer, line) + 1;
					line++;
				}
				return {line, col: Math.min(offset, length(editor.buffer, line))};
			},
		};
	},

	"*"(editor, {key}) {
		return {
			kind: "exclusive",
			jump: true,
			move: (p, c) => {
				const word = Objects.wordUnderCursor(editor.buffer, p);
				if (!word) {
					editor.error("E348: No string under cursor");
					return null;
				}
				const pattern = /^\w/.test(word.text) && key.length === 1
					? `\\<${escapeVim(word.text)}\\>`
					: escapeVim(word.text);
				editor.search.last = {pattern, forward: key.endsWith("*")};
				editor.command.history["/"].push(pattern);
				editor.search.highlight = true;
				return Objects.findPattern(
					editor,
					{line: p.line, col: word.start},
					pattern,
					key.endsWith("*"),
					c ?? 1,
				);
			},
		};
	},

	"'"(editor, {key, k}) {
		const name = k.next();
		const linewise = key === "'";
		return {
			kind: linewise ? "linewise" : "exclusive",
			jump: true,
			move: (_, __, operator) => {
				// A capital mark names a file as well as a place in it.
				const file = editor.session.fileMarks.get(name);
				if (
					file &&
					(editor.buffer.filename === undefined ||
						resolve(editor.cwd(), editor.buffer.filename) !== file.path)
				) {
					editor.setJump();
					if (
						operator ||
						!editor.goTo(editor.shownName(file.path), file.line, file.col)
					) {
						return null;
					}
					editor.buffer.marks.set(name, {...editor.window.cursor});
				}
				const mark = editor.buffer.getMark(name);
				if (!mark) {
					editor.error("E20: Mark not set");
					return null;
				}
				return linewise
					? {
						line: mark.line,
						col: firstNonBlank(editor.buffer.lines[mark.line]),
					}
					: mark;
			},
		};
	},
};

// Keys that are another's. The motion is told which key it was called by.
const SAME: Record<string, string> = {
	"<Left>": "h",
	"<BS>": "h",
	"<C-h>": "h",
	"<Right>": "l",
	" ": "l",
	"<Down>": "j",
	"<C-n>": "j",
	"<C-j>": "j",
	"<Up>": "k",
	"<C-p>": "k",
	gk: "gj",
	"<CR>": "+",
	"<C-m>": "+",
	"<Home>": "0",
	"<End>": "$",
	W: "w",
	B: "b",
	E: "e",
	gE: "ge",
	F: "f",
	t: "f",
	T: "f",
	",": ";",
	L: "H",
	M: "H",
	"]d": "[d",
	"]z": "[z",
	"{": "}",
	N: "n",
	")": "(",
	"]]": "[[",
	"[]": "[[",
	"][": "[[",
	"[{": "[(",
	"])": "[(",
	"]}": "[(",
	"]m": "[m",
	"[M": "[m",
	"]M": "[m",
	"g^": "g0",
	g$: "g0",
	gm: "g0",
	"#": "*",
	"g*": "*",
	"g#": "*",
	"`": "'",
};

for (const [key, other] of Object.entries(SAME)) {
	motions[key] = motions[other];
}
