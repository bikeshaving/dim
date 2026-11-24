// Normal mode's own keys, each by the keys that call it. Operators,
// motions and scrolling are read by the editor before these are looked up.
import {resolve} from "node:path";

import {byteLength, type Editor, type KeyReader, type Parsed, type Range} from "./editor.ts";
import {charEnd, charStart, displayCol, isChar, leading, toggleCase} from "./text.ts";

// What was typed around a key.
export interface Typed {
	key: string;
	// The keys that follow, for a key that reads more.
	k: KeyReader;
	// The count as typed, and as a number to use: one when none was typed.
	count: number | undefined;
	n: number;
	register: string | undefined;
}

// Gives what the key would do, or nothing when it means nothing here.
export type Key = (editor: Editor, typed: Typed) => Parsed | null;

// An operator over a range worked out when it runs.
function op(editor: Editor, register: string | undefined, operator: string, range: () => Range | null): Parsed {
	return {
		repeatable: operator !== "y",
		run: () => {
			const r = range();
			if (r) {
				editor.applyOperator(operator, r, register);
			}
		},
	};
}

function lineRange(editor: Editor, n: number): Range {
	return {
		linewise: true,
		from: editor.cursor.line,
		to: editor.moveRows(editor.cursor.line, n - 1),
	};
}

function toEnd(editor: Editor, count: number | undefined): Range | null {
	return editor.motionRange(editor.simpleMotion("$"), count);
}

export const normal: Record<string, Key> = {
	"x"(editor, {n, register}) {
		return op(editor, register, "d", () => {
			const {line, col} = editor.cursor;
			const text = editor.lines[line];
			if (text.length === 0) {
				return null;
			}
			return {
				linewise: false,
				start: {line, col},
				end: {line, col: charEnd(text, col, n)},
			};
		});
	},

	"X"(editor, {n, register}) {
		return op(editor, register, "d", () => {
			const {line, col} = editor.cursor;
			if (col === 0) {
				return null;
			}
			return {
				linewise: false,
				start: {line, col: charStart(editor.lines[line], col, n)},
				end: {line, col},
			};
		});
	},

	"D"(editor, {count, register}) {
		return op(editor, register, "d", () => toEnd(editor, count));
	},

	"C"(editor, {count, register}) {
		return op(editor, register, "c", () => toEnd(editor, count));
	},

	"s"(editor, {n, register}) {
		return op(editor, register, "c", () => {
			const {line, col} = editor.cursor;
			return {
				linewise: false,
				start: {line, col},
				end: {line, col: charEnd(editor.lines[line], col, n)},
			};
		});
	},

	"S"(editor, {n, register}) {
		return op(editor, register, "c", () => lineRange(editor, n));
	},

	"Y"(editor, {n, register}) {
		return op(editor, register, "y", () => lineRange(editor, n));
	},

	"p"(editor, {key, n, register}) {
		return {repeatable: true, run: () => editor.put(register, key === "P", n)};
	},

	"J"(editor, {key, n}) {
		return {
			repeatable: true,
			run: () => {
				editor.join(editor.cursor.line, n, key === "J");
			},
		};
	},

	"r"(editor, {k, n}) {
		let ch = k.next();
		if (ch === "<Tab>") {
			ch = "\t";
		}
		if (ch !== "<CR>" && !isChar(ch)) {
			return null;
		}
		return {repeatable: true, run: () => editor.replaceChars(ch, n)};
	},

	"~"(editor, {n}) {
		return {
			repeatable: true,
			run: () => {
				const {line, col} = editor.cursor;
				const text = editor.lines[line];
				if (!text.length) {
					return;
				}
				const end = charEnd(text, col, n);
				editor.change();
				editor.lines[line] =
					text.slice(0, col) + toggleCase(text.slice(col, end)) + text.slice(end);
				editor.cursor = {line, col: end};
			},
		};
	},

	"u"(editor, {n}) {
		return {
			run: () => {
				editor.undo(n);
				editor.openFoldAtCursor = true;
			},
		};
	},

	"<C-r>"(editor, {n}) {
		return {
			run: () => {
				editor.redo(n);
				editor.openFoldAtCursor = true;
			},
		};
	},

	"."(editor, {count}) {
		return {run: () => editor.repeatDot(count)};
	},

	"i"(editor, {n}) {
		return {repeatable: true, run: () => editor.startInsert(n)};
	},

	"a"(editor, {n}) {
		return {
			repeatable: true,
			run: () => {
				const {line, col} = editor.cursor;
				editor.cursor.col = charEnd(editor.lines[line], col);
				editor.startInsert(n);
			},
		};
	},

	"I"(editor, {n}) {
		return {
			repeatable: true,
			run: () => {
				editor.cursor.col = leading(editor.lines[editor.cursor.line]).length;
				editor.startInsert(n);
			},
		};
	},

	"gI"(editor, {n}) {
		return {
			repeatable: true,
			run: () => {
				editor.cursor.col = 0;
				editor.startInsert(n);
			},
		};
	},

	"A"(editor, {n}) {
		return {
			repeatable: true,
			run: () => {
				editor.cursor.col = editor.lines[editor.cursor.line].length;
				editor.startInsert(n);
			},
		};
	},

	"o"(editor, {key, n}) {
		return {
			repeatable: true,
			run: () => {
				const below = key === "o";
				editor.openLine(below);
				editor.startInsert(n, () => editor.openLine(below));
			},
		};
	},

	"R"(editor, {n}) {
		return {
			repeatable: true,
			run: () => {
				editor.startInsert(n);
				editor.mode = "replace";
				editor.replaced = [];
			},
		};
	},

	"v"(editor) {
		return {run: () => editor.startVisual("visual")};
	},

	"V"(editor) {
		return {run: () => editor.startVisual("visual-line")};
	},

	"gv"(editor) {
		return {
			run: () => {
				const last = editor.lastVisual;
				if (!last) {
					return;
				}
				editor.mode = last.mode;
				editor.anchor = {...last.anchor};
				editor.cursor = {...last.cursor};
				editor.message = undefined;
			},
		};
	},

	"<C-v>"(editor) {
		return {run: () => editor.startVisual("visual-block")};
	},

	":"(editor, {count}) {
		return {
			run: () =>
				editor.startCmdline(":", count ? (count === 1 ? "." : `.,.+${count - 1}`) : ""),
		};
	},

	"/"(editor, {key, count}) {
		return {
			run: () => {
				editor.startCmdline(key as "/" | "?");
				editor.cmdlineCount = count;
			},
		};
	},

	"m"(editor, {k}) {
		const name = k.next();
		if (!/^[a-zA-Z]$/.test(name)) {
			return null;
		}
		return {
			run: () => {
				editor.marks.set(name, {...editor.cursor});
				if (name < "a" && editor.filename !== undefined) {
					editor.fileMarks.set(name, {path: resolve(editor.cwd(), editor.filename), ...editor.cursor});
				}
			},
		};
	},

	"q"(editor, {k}) {
		if (editor.recording) {
			return {run: () => editor.stopRecording()};
		} else {
			const name = k.next();
			if (!/^[a-zA-Z0-9"]$/.test(name)) {
				return null;
			}
			return {run: () => (editor.recording = {register: name, keys: []})};
		}
	},

	"@"(editor, {k, n}) {
		const name = k.next();
		return {run: () => editor.playMacro(name === "@" ? editor.lastMacro : name, n)};
	},

	"zo"(editor, {key, n}) {
		return {run: () => editor.foldCommand(key, n)};
	},

	"<M-o>"(editor) {
		return {run: () => editor.expandSelection()};
	},

	"gb"(editor) {
		return {run: () => editor.openBufferPicker()};
	},

	"gt"(editor, {count}) {
		return {run: () => editor.goTab(count === undefined ? editor.tabIndex + 1 : count - 1)};
	},

	"gT"(editor, {n}) {
		return {run: () => editor.goTab(editor.tabIndex - n)};
	},

	"<C-^>"(editor, {count}) {
		return {
			run: () => {
				const buffer = editor.findBuffer(count === undefined ? "#" : String(count));
				if (buffer) {
					editor.switchBuffer(buffer, false);
				}
			},
		};
	},

	"<C-s>"(editor) {
		return {run: () => editor.openSearch("")};
	},

	"<C-t>"(editor) {
		return {run: () => editor.toggleTerminal()};
	},

	"gO"(editor) {
		return {run: () => editor.showSymbols()};
	},

	"g!"(editor) {
		return {run: () => editor.showDiagnostics()};
	},

	"gr"(editor) {
		return {run: () => editor.findReferences()};
	},

	"K"(editor) {
		return {run: () => editor.showHover()};
	},

	"gd"(editor) {
		return {run: () => editor.goToDefinition()};
	},

	"gD"(editor) {
		return {run: () => editor.goToDefinition("declaration")};
	},

	"gy"(editor) {
		return {run: () => editor.goToDefinition("typeDefinition")};
	},

	"gi"(editor) {
		return {run: () => editor.goToDefinition("implementation")};
	},

	"ga"(editor) {
		return {run: () => editor.showCodeActions()};
	},

	"gp"(editor, {key, n, register}) {
		return {
			repeatable: true,
			run: () => {
				const reg = editor.getRegister(register ?? '"');
				const size = editor.lines.length;
				const {line} = editor.cursor;
				editor.put(register, key === "gP", n);
				if (reg?.linewise) {
					const after = Math.min(editor.last, (key === "gP" ? line : editor.cursor.line) + editor.lines.length - size);
					editor.cursor = {line: after, col: 0};
				} else if (reg) {
					editor.cursor.col = Math.min(editor.lines[editor.cursor.line].length, editor.cursor.col + 1);
				}
			},
		};
	},

	"]p"(editor, {key, n, register}) {
		return {
			repeatable: true,
			run: () => {
				const reg = editor.getRegister(register ?? '"');
				if (!reg?.linewise) {
					editor.put(register, key === "[p", n);
					return;
				}
				const rows = reg.text.split("\n");
				const widths = rows.filter((row) => row.trim()).map((row) => editor.indentWidth(leading(row)));
				const shift = editor.indentWidth(leading(editor.lines[editor.cursor.line])) - Math.min(...widths, Infinity);
				const text = rows.map((row) =>
					(row.trim() ? editor.makeIndent(Math.max(0, editor.indentWidth(leading(row)) + shift)) + row.trimStart() : "")).join("\n");
				editor.registers.set("\u0000", {text, linewise: true});
				editor.put("\u0000", key === "[p", n);
				editor.registers.delete("\u0000");
			},
		};
	},

	"gn"(editor, {key}) {
		return {
			run: () => {
				const match = editor.matchNear(key === "gn");
				if (match) {
					editor.startVisual("visual");
					editor.anchor = match.start;
					editor.cursor = {line: match.end.line, col: Math.max(match.start.col, match.end.col - 1)};
				}
			},
		};
	},

	"gf"(editor) {
		return {run: () => editor.goToFile()};
	},

	"gx"(editor) {
		return {
			run: () => {
				const text = editor.lines[editor.cursor.line];
				const url = [...text.matchAll(/https?:\/\/[^\s<>"'`)\]]+/g)].find((match) =>
					match.index <= editor.cursor.col && editor.cursor.col < match.index + match[0].length)?.[0];
				const target = url ?? editor.fileUnderCursor()?.name;
				if (!target || !editor.host.openExternal) {
					editor.error(target ? "This Dim can't open things outside itself" : "No link under the cursor");
					return;
				}
				editor.host.openExternal(target);
				editor.info(`Opened ${target}`);
			},
		};
	},

	"g;"(editor, {key, n}) {
		return {
			run: () => {
				const index = editor.changeAt + (key === "g;" ? -n : n);
				const change = editor.changeList[index];
				if (!change) {
					editor.error(key === "g;" ? "E662: At start of changelist" : "E663: At end of changelist");
					return;
				}
				editor.setJump();
				if (editor.goTo(change.path, change.line, change.col)) {
					editor.changeAt = index;
				}
			},
		};
	},

	"g&"(editor) {
		return {repeatable: true, run: () => editor.ex("%&&")};
	},

	"g-"(editor, {n}) {
		return {run: () => editor.undo(n)};
	},

	"g+"(editor, {n}) {
		return {run: () => editor.redo(n)};
	},

	"g<C-g>"(editor) {
		return {
			run: () => {
				const text = editor.lines.join("\n");
				const words = text.match(/\S+/g)?.length ?? 0;
				editor.info(`${editor.lines.length} lines, ${words} words, ${[...text].length} characters, ${byteLength(text)} bytes`);
			},
		};
	},

	"zh"(editor, {key, n}) {
		return {
			run: () => {
				if (editor.options.wrap) {
					return;
				}
				const width = editor.textWidth();
				const column = displayCol(editor.lines[editor.cursor.line], editor.cursor.col, editor.options.tabstop);
				const by = key[1].toLowerCase() === key[1] ? n : n * Math.floor(width / 2);
				editor.left = Math.max(0, key === "zs" ? column : key === "ze" ? column - width + 1 : editor.left + (key[1].toLowerCase() === "l" ? by : -by));
			},
		};
	},

	"<C-l>"(editor) {
		return {
			run: () => {
				editor.highlight = false;
				editor.host.redraw?.();
			},
		};
	},

	"Q"(editor, {n}) {
		return {run: () => editor.playMacro(editor.lastMacro, n)};
	},

	"]q"(editor, {key, n}) {
		return {run: () => editor.ex(key === "]q" ? `cnext ${n}` : `cprevious ${n}`)};
	},

	"]b"(editor, {key, n}) {
		return {run: () => editor.ex(key === "]b" ? `bnext ${n}` : `bprevious ${n}`)};
	},

	"] "(editor, {key, n}) {
		return {
			repeatable: true,
			run: () => {
				const {line, col} = editor.cursor;
				editor.insertLines(key === "] " ? editor.foldEnd(line) + 1 : line, new Array<string>(n).fill(""));
				editor.cursor = {line: key === "] " ? line : line + n, col};
			},
		};
	},

	"<C-o>"(editor, {n}) {
		return {run: () => editor.stepJumps(-n)};
	},

	"<C-i>"(editor, {n}) {
		return {run: () => editor.stepJumps(n)};
	},

	"zF"(editor, {n}) {
		return {
			run: () => {
				const from = editor.cursor.line;
				editor.createFold(from, editor.foldEnd(editor.moveRows(from, n - 1)));
			},
		};
	},

	"<C-w>"(editor, {k, count}) {
		const next = k.next();
		return {run: () => editor.windowCommand(next, count)};
	},

	"ZZ"(editor) {
		return {run: () => editor.ex("x")};
	},

	"ZQ"(editor) {
		return {run: () => editor.ex("q!")};
	},

	"<C-g><C-g>"(editor) {
		return {
			run: () => {
				const name = editor.filename ?? "[No Name]";
				const percent = Math.floor(((editor.cursor.line + 1) * 100) / editor.lines.length);
				editor.info(
					`"${name}"${editor.modified ? " [Modified]" : ""} ${editor.lines.length} line${
						editor.lines.length === 1 ? "" : "s"
					} --${percent}%--`,
				);
			},
		};
	},

	"<C-a>"(editor, {key, n}) {
		return {
			repeatable: true,
			run: () => editor.increment(key === "<C-a>" ? n : -n),
		};
	},

	"&"(editor) {
		return {
			repeatable: true,
			run: () => {
				if (!editor.lastSub) {
					editor.error("E35: No previous regular expression");
					return;
				}
				editor.substitute(
					editor.cursor.line,
					editor.cursor.line,
					editor.lastSub.pattern,
					editor.lastSub.replacement,
					"",
				);
			},
		};
	},
};

// Keys that are another's.
const SAME: Record<string, string> = {
	"<Del>": "x",
	"P": "p",
	"gJ": "J",
	"<Insert>": "i",
	"O": "o",
	"?": "/",
	"zO": "zo",
	"zc": "zo",
	"zC": "zo",
	"za": "zo",
	"zA": "zo",
	"zv": "zo",
	"zx": "zo",
	"zX": "zo",
	"zm": "zo",
	"zM": "zo",
	"zr": "zo",
	"zR": "zo",
	"zn": "zo",
	"zN": "zo",
	"zi": "zo",
	"zd": "zo",
	"zD": "zo",
	"zE": "zo",
	"<C-PageDown>": "gt",
	"<C-PageUp>": "gT",
	"<C-6>": "<C-^>",
	"<C-]>": "gd",
	"gP": "gp",
	"[p": "]p",
	"gN": "gn",
	"gF": "gf",
	"g,": "g;",
	"zl": "zh",
	"zH": "zh",
	"zL": "zh",
	"zs": "zh",
	"ze": "zh",
	"[q": "]q",
	"[b": "]b",
	"[ ": "] ",
	"<Tab>": "<C-i>",
	"<C-x>": "<C-a>",
};

for (const [key, other] of Object.entries(SAME)) {
	normal[key] = normal[other];
}
