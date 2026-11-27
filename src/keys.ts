// Normal mode's own keys, each by the keys that call it. Operators,
// motions and scrolling are read by the editor before these are looked up.
import {dirname, resolve} from "node:path";

import * as Buffers from "./buffers.ts";
import * as CommandLine from "./cmdline.ts";
import * as Commands from "./commands.ts";
import {
	byteLength,
	type Editor,
	type KeyReader,
	keysToText,
	type Parsed,
	type Range,
	samePlace,
} from "./editor.ts";
import * as Folding from "./folding.ts";
import * as Insert from "./insert.ts";
import * as Language from "./language.ts";
import * as Objects from "./objects.ts";
import * as Operators from "./operators.ts";
import * as Screen from "./screen.ts";
import * as Substitute from "./substitute.ts";
import * as Tabs from "./tabs.ts";
import {
	charClass,
	charEnd,
	charStart,
	colFromDisplay,
	displayCol,
	escapeVim,
	firstNonBlank,
	isChar,
	leading,
	PAIRS,
	toggleCase,
} from "./text.ts";
import * as Visual from "./visual.ts";
import * as Windows from "./windows.ts";
import type {EditorWindow} from "./windows.ts";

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
function op(
	editor: Editor,
	register: string | undefined,
	operator: string,
	range: () => Range | null,
): Parsed {
	return {
		repeatable: operator !== "y",
		run: () => {
			const r = range();
			if (r) {
				Operators.applyOperator(editor, operator, r, register);
			}
		},
	};
}

function lineRange(window: EditorWindow, n: number): Range {
	return {
		linewise: true,
		from: window.cursor.line,
		to: Folding.moveRows(window.buffer, window.cursor.line, n - 1),
	};
}

function toEnd(editor: Editor, count: number | undefined): Range | null {
	return Operators.motionRange(editor, editor.simpleMotion("$"), count);
}

export const normal: Record<string, Key> = {
	"x"(editor, {n, register}) {
		return op(editor, register, "d", () => {
			const {line, col} = editor.window.cursor;
			const text = editor.buffer.lines[line];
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
			const {line, col} = editor.window.cursor;
			if (col === 0) {
				return null;
			}
			return {
				linewise: false,
				start: {line, col: charStart(editor.buffer.lines[line], col, n)},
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
			const {line, col} = editor.window.cursor;
			return {
				linewise: false,
				start: {line, col},
				end: {line, col: charEnd(editor.buffer.lines[line], col, n)},
			};
		});
	},

	"S"(editor, {n, register}) {
		return op(editor, register, "c", () => lineRange(editor.window, n));
	},

	"Y"(editor, {n, register}) {
		return op(editor, register, "y", () => lineRange(editor.window, n));
	},

	"p"(editor, {key, n, register}) {
		return {
			repeatable: true,
			run: () => Operators.put(editor, register, key === "P", n),
		};
	},

	"J"(editor, {key, n}) {
		return {
			repeatable: true,
			run: () => {
				Operators.join(editor, editor.window.cursor.line, n, key === "J");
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
		return {
			repeatable: true,
			run: () => {
				const {line, col} = editor.window.cursor;
				const text = editor.buffer.lines[line];
				const end = charEnd(text, col, n);
				if ([...text.slice(col, end)].length < n) {
					return;
				}
				editor.change();
				if (ch === "<CR>") {
					editor.buffer.lines.splice(
						line,
						1,
						text.slice(0, col),
						text.slice(end),
					);
					editor.window.cursor = {line: line + 1, col: 0};
					return;
				}
				editor.buffer.lines[line] =
					text.slice(0, col) + ch.repeat(n) + text.slice(end);
				editor.window.cursor = {line, col: col + ch.length * (n - 1)};
			},
		};
	},

	"~"(editor, {n}) {
		return {
			repeatable: true,
			run: () => {
				const {line, col} = editor.window.cursor;
				const text = editor.buffer.lines[line];
				if (!text.length) {
					return;
				}
				const end = charEnd(text, col, n);
				editor.change();
				editor.buffer.lines[line] =
					text.slice(0, col) +
					toggleCase(text.slice(col, end)) +
					text.slice(end);
				editor.window.cursor = {line, col: end};
			},
		};
	},

	"u"(editor, {n}) {
		return {
			run: () => {
				editor.undo(n);
				editor.window.openFoldAtCursor = true;
			},
		};
	},

	"<C-r>"(editor, {n}) {
		return {
			run: () => {
				editor.redo(n);
				editor.window.openFoldAtCursor = true;
			},
		};
	},

	"."(editor, {count}) {
		return {
			run: () => {
				if (!editor.repeat.dot) {
					return;
				}
				if (count !== undefined) {
					editor.repeat.dot.count = count;
				}
				const {register, body, select} = editor.repeat.dot;
				const repeat = select ? undefined : editor.repeat.dot.count;
				if (select) {
					const shape = select;
					const line = Math.min(
						editor.buffer.last,
						editor.window.cursor.line + shape.lines,
					);
					editor.mode = shape.linewise
						? "visual-line"
						: shape.block ? "visual-block" : "visual";
					editor.blockToEnd = false;
					editor.window.anchor = {...editor.window.cursor};
					const col = (shape.lines || shape.linewise) && !shape.block
						? shape.col
						: editor.window.cursor.col + shape.col;
					editor.window.cursor = {
						line,
						col: Math.max(
							0,
							Math.min(col, editor.buffer.lines[line].length - 1),
						),
					};
				}
				const keys = [
					...(register ? ['"', register] : []),
					...(repeat !== undefined ? [...String(repeat)] : []),
					...body,
				];
				editor.repeat.dotReplaying++;
				editor.repeat.replaying++;
				try {
					for (const key of keys) {
						editor.feed(key);
					}
				} finally {
					editor.repeat.dotReplaying--;
					editor.repeat.replaying--;
				}
			},
		};
	},

	"i"(editor, {n}) {
		return {repeatable: true, run: () => Insert.startInsert(editor, n)};
	},

	"a"(editor, {n}) {
		return {
			repeatable: true,
			run: () => {
				const {line, col} = editor.window.cursor;
				editor.window.cursor.col = charEnd(editor.buffer.lines[line], col);
				Insert.startInsert(editor, n);
			},
		};
	},

	"I"(editor, {n}) {
		return {
			repeatable: true,
			run: () => {
				editor.window.cursor.col =
					leading(editor.buffer.lines[editor.window.cursor.line]).length;
				Insert.startInsert(editor, n);
			},
		};
	},

	"gI"(editor, {n}) {
		return {
			repeatable: true,
			run: () => {
				editor.window.cursor.col = 0;
				Insert.startInsert(editor, n);
			},
		};
	},

	"A"(editor, {n}) {
		return {
			repeatable: true,
			run: () => {
				editor.window.cursor.col =
					editor.buffer.lines[editor.window.cursor.line].length;
				Insert.startInsert(editor, n);
			},
		};
	},

	"o"(editor, {key, n}) {
		return {
			repeatable: true,
			run: () => {
				const below = key === "o";
				Operators.openLine(editor, below);
				Insert.startInsert(editor, n, () => Operators.openLine(editor, below));
			},
		};
	},

	"R"(editor, {n}) {
		return {
			repeatable: true,
			run: () => {
				Insert.startInsert(editor, n);
				editor.mode = "replace";
				editor.insert.replaced = [];
			},
		};
	},

	"v"(editor) {
		return {run: () => Visual.startVisual(editor, "visual")};
	},

	"V"(editor) {
		return {run: () => Visual.startVisual(editor, "visual-line")};
	},

	"gv"(editor) {
		return {
			run: () => {
				const last = editor.window.lastVisual;
				if (!last) {
					return;
				}
				editor.mode = last.mode;
				editor.window.anchor = {...last.anchor};
				editor.window.cursor = {...last.cursor};
				editor.ui.message = undefined;
			},
		};
	},

	"<C-v>"(editor) {
		return {run: () => Visual.startVisual(editor, "visual-block")};
	},

	":"(editor, {count}) {
		return {
			run: () =>
				CommandLine.startCmdline(
					editor,
					":",
					count ? (count === 1 ? "." : `.,.+${count - 1}`) : "",
				),
		};
	},

	"/"(editor, {key, count}) {
		return {
			run: () => {
				CommandLine.startCmdline(editor, key as "/" | "?");
				editor.command.count = count;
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
				editor.buffer.marks.set(name, {...editor.window.cursor});
				if (name < "a" && editor.buffer.filename !== undefined) {
					editor.session.fileMarks.set(name, {
						path: resolve(editor.cwd(), editor.buffer.filename),
						...editor.window.cursor,
					});
				}
			},
		};
	},

	"q"(editor, {k}) {
		if (editor.repeat.recording) {
			return {
				run: () => {
					const recording = editor.repeat.recording!;
					editor.repeat.recording = undefined;
					recording.keys.pop();
					const text = keysToText(recording.keys);
					let name = recording.register;
					if (/^[A-Z]$/.test(name)) {
						name = name.toLowerCase();
						const old = editor.registers.get(name);
						editor.registers.set(name, {
							text: (old?.text ?? "") + text,
							linewise: false,
						});
					} else {
						editor.registers.set(name, {text, linewise: false});
					}
				},
			};
		} else {
			const name = k.next();
			if (!/^[a-zA-Z0-9"]$/.test(name)) {
				return null;
			}
			return {
				run: () => (editor.repeat.recording = {register: name, keys: []}),
			};
		}
	},

	"@"(editor, {k, n}) {
		const name = k.next();
		return {
			run: () =>
				editor.playMacro(name === "@" ? editor.repeat.lastMacro : name, n),
		};
	},

	"zo"(editor, {key, n}) {
		return {
			run: () => {
				Folding.ensureFolds(editor);
				Folding.runFoldCommand(editor, key, n);
				Folding.cursorToClosedFold(editor);
			},
		};
	},

	"<M-o>"(editor) {
		return {run: () => editor.expandSelection()};
	},

	"gb"(editor) {
		return {run: () => Buffers.openBufferPicker(editor)};
	},

	"gt"(editor, {count}) {
		return {
			run: () =>
				Tabs.goTab(
					editor,
					count === undefined ? editor.layout.tabIndex + 1 : count - 1,
				),
		};
	},

	"gT"(editor, {n}) {
		return {run: () => Tabs.goTab(editor, editor.layout.tabIndex - n)};
	},

	"<C-^>"(editor, {count}) {
		return {
			run: () => {
				const buffer = Buffers.findBuffer(
					editor,
					count === undefined ? "#" : String(count),
				);
				if (buffer) {
					Buffers.switchBuffer(editor, buffer, false);
				}
			},
		};
	},

	"<C-s>"(editor) {
		return {run: () => editor.openSearch("")};
	},

	"<C-t>"(editor) {
		return {
			run: () => {
				const {pane: terminal} = editor.term;
				if (!terminal || terminal.exited !== undefined) {
					Windows.openTerminal(editor);
				} else if (terminal.open) {
					terminal.open = false;
					if (editor.layout.focus === "terminal") {
						Windows.focusPane(editor, "editor");
					}
				} else {
					terminal.open = true;
					Windows.focusPane(editor, "terminal");
				}
			},
		};
	},

	"gO"(editor) {
		return {run: () => Language.showSymbols(editor)};
	},

	"g!"(editor) {
		return {run: () => Language.showDiagnostics(editor)};
	},

	"gr"(editor) {
		return {run: () => Language.findReferences(editor)};
	},

	"K"(editor) {
		return {
			run: () => {
				const {host} = editor;
				const {line, col} = editor.window.cursor;
				const notes = Language.lineDiagnostics(editor, line)
					.map((note) => `**${note.severity}:** ${note.message}`);
				Language.askServer(editor,
					"Looking up the docs...",
					host.hover &&
					((path) =>
						host.hover!(path, editor.buffer.lines.join("\n"), line, col)),
					(text) => {
						const parts = [...notes, ...(text ? [text] : [])];
						if (parts.length) {
							editor.ui.popup = parts.join("\n\n");
						} else {
							editor.info("No docs for editor");
						}
					},
				);
			},
		};
	},

	"gd"(editor) {
		return {run: () => Language.goToDefinition(editor)};
	},

	"gD"(editor) {
		return {run: () => Language.goToDefinition(editor, "declaration")};
	},

	"gy"(editor) {
		return {run: () => Language.goToDefinition(editor, "typeDefinition")};
	},

	"gi"(editor) {
		return {run: () => Language.goToDefinition(editor, "implementation")};
	},

	"ga"(editor) {
		return {
			run: () => {
				const {host} = editor;
				const {line, col} = editor.window.cursor;
				Language.askServer(editor,
					"Looking for fixes...",
					host.codeActions &&
					((path) =>
						host.codeActions!(path, editor.buffer.lines.join("\n"), line, col)),
					(actions) => {
						if (!actions.length) {
							editor.info("No fixes or actions here");
							return;
						}
						const sorted = [
							...actions.filter((action) => action.preferred),
							...actions.filter((action) => !action.preferred),
						];
						editor.openPicker(
							"Actions",
							sorted.map((action) => ({
								label: action.title,
								run: () => {
									const waiting = {text: `${action.title}...`, error: false};
									editor.ui.message = waiting;
									const done = (show: () => void): void => {
										if (editor.ui.message === waiting) {
											editor.ui.message = undefined;
										}
										show();
										Screen.clampCursor(editor);
										Screen.fixView(editor);
										editor.host.redraw?.();
									};
									action.run().then(
										(files) => done(() => {
											const places = Language.applyFileEdits(editor, files);
											const others = files.filter(
												(file) => file.edits.length &&
													!Language.isCurrentFile(editor, file.path),
											).length;
											if (!places) {
												editor.info("The server made no changes");
											} else if (others) {
												editor.info(
													`Changed ${others === 1 ? "another file" : `${others} other files`}; :wa saves them`,
												);
											}
										}),
										(error: Error) => done(() => editor.error(error.message)),
									);
								},
							})),
						);
					},
				);
			},
		};
	},

	"gp"(editor, {key, n, register}) {
		return {
			repeatable: true,
			run: () => {
				const reg = editor.getRegister(register ?? '"');
				const size = editor.buffer.lines.length;
				const {line} = editor.window.cursor;
				Operators.put(editor, register, key === "gP", n);
				if (reg?.linewise) {
					const after = Math.min(
						editor.buffer.last,
						(key === "gP" ? line : editor.window.cursor.line) +
						editor.buffer.lines.length -
						size,
					);
					editor.window.cursor = {line: after, col: 0};
				} else if (reg) {
					editor.window.cursor.col = Math.min(
						editor.buffer.lines[editor.window.cursor.line].length,
						editor.window.cursor.col + 1,
					);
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
					Operators.put(editor, register, key === "[p", n);
					return;
				}
				const rows = reg.text.split("\n");
				const widths = rows
					.filter((row) => row.trim())
					.map((row) => Operators.indentWidth(editor.options, leading(row)));
				const shift =
					Operators.indentWidth(
						editor.options,
						leading(editor.buffer.lines[editor.window.cursor.line]),
					) - Math.min(...widths, Infinity);
				const text = rows
					.map((row) =>
						(row.trim()
							? Operators.makeIndent(
								editor.options,
								Math.max(
									0,
									Operators.indentWidth(editor.options, leading(row)) + shift,
								),
							) + row.trimStart()
							: ""))
					.join("\n");
				editor.registers.set("\u0000", {text, linewise: true});
				Operators.put(editor, "\u0000", key === "[p", n);
				editor.registers.delete("\u0000");
			},
		};
	},

	"gn"(editor, {key}) {
		return {
			run: () => {
				const match = Operators.matchNear(editor, key === "gn");
				if (match) {
					Visual.startVisual(editor, "visual");
					editor.window.anchor = match.start;
					editor.window.cursor = {
						line: match.end.line,
						col: Math.max(match.start.col, match.end.col - 1),
					};
				}
			},
		};
	},

	"gf"(editor) {
		return {
			run: () => {
				// gf opens the file named under the cursor, looking beside editor file
				// and from the working directory, and trying the endings an import leaves off.
				const found = Operators.fileUnderCursor(editor.window);
				if (!found) {
					editor.error("E446: No file name under cursor");
					return;
				}
				let {name} = found;
				const {home} = editor.host;
				if (home && (name === "~" || name.startsWith("~/"))) {
					name = home + name.slice(1);
				}
				const roots = [
					editor.buffer.filename === undefined
						? editor.cwd()
						: dirname(resolve(editor.cwd(), editor.buffer.filename)),
					editor.cwd(),
				];
				const stem = name.replace(/\.(js|jsx|mjs)$/, "");
				const endings = [
					"",
					".ts",
					".tsx",
					".js",
					".jsx",
					".mjs",
					".json",
					".md",
					"/index.ts",
					"/index.tsx",
					"/index.js",
				];
				const names = [
					...endings.map((ending) => name + ending),
					...(stem === name ? [] : [`${stem}.ts`, `${stem}.tsx`]),
				];
				for (const root of roots) {
					for (const candidate of names) {
						const path = editor.shownName(resolve(root, candidate));
						if (editor.host.exists(path) && !editor.host.isDirectory?.(path)) {
							editor.setJump();
							if (
								editor.goTo(path, found.line ?? editor.window.cursor.line, 0) &&
								found.line === undefined &&
								path !== editor.buffer.filename
							) {
								editor.window.cursor = {line: 0, col: 0};
							}
							return;
						}
					}
				}
				editor.error(`E447: Can't find file "${found.name}" in path`);
			},
		};
	},

	"gx"(editor) {
		return {
			run: () => {
				const text = editor.buffer.lines[editor.window.cursor.line];
				const url = [...text.matchAll(/https?:\/\/[^\s<>"'`)\]]+/g)].find(
					(match) =>
						match.index <= editor.window.cursor.col &&
					editor.window.cursor.col < match.index + match[0].length,
				)?.[0];
				const target = url ?? Operators.fileUnderCursor(editor.window)?.name;
				if (!target || !editor.host.openExternal) {
					editor.error(
						target
							? "This Dim can't open things outside itself"
							: "No link under the cursor",
					);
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
				const index = editor.repeat.changeAt + (key === "g;" ? -n : n);
				const change = editor.repeat.changeList[index];
				if (!change) {
					editor.error(
						key === "g;"
							? "E662: At start of changelist"
							: "E663: At end of changelist",
					);
					return;
				}
				editor.setJump();
				if (editor.goTo(change.path, change.line, change.col)) {
					editor.repeat.changeAt = index;
				}
			},
		};
	},

	"g&"(editor) {
		return {repeatable: true, run: () => Commands.ex(editor, "%&&")};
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
				const text = editor.buffer.lines.join("\n");
				const words = text.match(/\S+/g)?.length ?? 0;
				editor.info(
					`${editor.buffer.lines.length} lines, ${words} words, ${[...text].length} characters, ${byteLength(text)} bytes`,
				);
			},
		};
	},

	"zh"(editor, {key, n}) {
		return {
			run: () => {
				if (editor.wraps) {
					return;
				}
				const width = Screen.textWidth(editor);
				const column = displayCol(
					editor.buffer.lines[editor.window.cursor.line],
					editor.window.cursor.col,
					editor.options.tabstop,
				);
				const by = key[1].toLowerCase() === key[1]
					? n
					: n * Math.floor(width / 2);
				editor.window.left = Math.max(
					0,
					key === "zs"
						? column
						: key === "ze"
					? column - width + 1
					: editor.window.left + (key[1].toLowerCase() === "l" ? by : -by),
				);
			},
		};
	},

	"<C-l>"(editor) {
		return {
			run: () => {
				editor.search.highlight = false;
				editor.host.redraw?.();
			},
		};
	},

	"Q"(editor, {n}) {
		return {run: () => editor.playMacro(editor.repeat.lastMacro, n)};
	},

	"]q"(editor, {key, n}) {
		return {
			run: () =>
				Commands.ex(editor, key === "]q" ? `cnext ${n}` : `cprevious ${n}`),
		};
	},

	"]b"(editor, {key, n}) {
		return {
			run: () =>
				Commands.ex(editor, key === "]b" ? `bnext ${n}` : `bprevious ${n}`),
		};
	},

	"] "(editor, {key, n}) {
		return {
			repeatable: true,
			run: () => {
				const {line, col} = editor.window.cursor;
				Visual.insertLines(
					editor,
					key === "] " ? Folding.foldEnd(editor.buffer, line) + 1 : line,
					new Array<string>(n).fill(""),
				);
				editor.window.cursor = {line: key === "] " ? line : line + n, col};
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
				const from = editor.window.cursor.line;
				Folding.createFold(
					editor,
					from,
					Folding.foldEnd(
						editor.buffer,
						Folding.moveRows(editor.buffer, from, n - 1),
					),
				);
			},
		};
	},

	"<C-w>"(editor, {k, count}) {
		const next = k.next();
		return {run: () => Windows.windowCommand(editor, next, count)};
	},

	"ZZ"(editor) {
		return {run: () => Commands.ex(editor, "x")};
	},

	"ZQ"(editor) {
		return {run: () => Commands.ex(editor, "q!")};
	},

	"<C-g><C-g>"(editor) {
		return {
			run: () => {
				const name = editor.buffer.filename ?? "[No Name]";
				const percent = Math.floor(
					((editor.window.cursor.line + 1) * 100) / editor.buffer.lines.length,
				);
				editor.info(
					`"${name}"${editor.buffer.modified ? " [Modified]" : ""} ${editor.buffer.lines.length} line${
						editor.buffer.lines.length === 1 ? "" : "s"
					} --${percent}%--`,
				);
			},
		};
	},

	"<C-a>"(editor, {key, n}) {
		return {
			repeatable: true,
			run: () => Operators.increment(editor, key === "<C-a>" ? n : -n),
		};
	},

	"&"(editor) {
		return {
			repeatable: true,
			run: () => {
				if (!editor.search.lastSub) {
					editor.error("E35: No previous regular expression");
					return;
				}
				Substitute.substitute(
					editor,
					editor.window.cursor.line,
					editor.window.cursor.line,
					editor.search.lastSub.pattern,
					editor.search.lastSub.replacement,
					"",
				);
			},
		};
	},
};

// Keys that are another's.
const SAME: Record<string, string> = {
	"<Del>": "x",
	P: "p",
	gJ: "J",
	"<Insert>": "i",
	O: "o",
	"?": "/",
	zO: "zo",
	zc: "zo",
	zC: "zo",
	za: "zo",
	zA: "zo",
	zv: "zo",
	zx: "zo",
	zX: "zo",
	zm: "zo",
	zM: "zo",
	zr: "zo",
	zR: "zo",
	zn: "zo",
	zN: "zo",
	zi: "zo",
	zd: "zo",
	zD: "zo",
	zE: "zo",
	"<C-PageDown>": "gt",
	"<C-PageUp>": "gT",
	"<C-6>": "<C-^>",
	"<C-]>": "gd",
	gP: "gp",
	"[p": "]p",
	gN: "gn",
	gF: "gf",
	"g,": "g;",
	zl: "zh",
	zH: "zh",
	zL: "zh",
	zs: "zh",
	ze: "zh",
	"[q": "]q",
	"[b": "]b",
	"[ ": "] ",
	"<Tab>": "<C-i>",
	"<C-x>": "<C-a>",
};

for (const [key, other] of Object.entries(SAME)) {
	normal[key] = normal[other];
}

// An operator over what's selected, which ends the selection.
function operate(
	editor: Editor,
	register: string | undefined,
	operator: string,
	linewise = false,
): Parsed {
	return {
		repeatable: operator !== "y" && operator !== "zf",
		run: () => {
			let range = Visual.visualRange(editor);
			Visual.exitVisual(editor);
			if (linewise && !range.linewise) {
				range = {linewise: true, from: range.start.line, to: range.end.line};
			}
			Operators.applyOperator(editor, operator, range, register);
		},
	};
}

// Visual mode's own keys. A key that isn't here scrolls or moves the end
// of the selection, as it would move the cursor.
export const visual: Record<string, Key> = {
	"<Esc>"(editor) {
		return {run: () => Visual.exitVisual(editor)};
	},

	"zf"(editor, {register}) {
		return operate(editor, register, "zf", true);
	},

	"gq"(editor, {register}) {
		return operate(editor, register, "gq", true);
	},

	"gc"(editor, {register}) {
		return operate(editor, register, "gc", true);
	},

	"="(editor, {register}) {
		return operate(editor, register, "=", true);
	},

	"gw"(editor, {register}) {
		return operate(editor, register, "gw", true);
	},

	"g?"(editor, {register}) {
		return operate(editor, register, "g?");
	},

	"!"(editor) {
		return {
			run: () => {
				Visual.exitVisual(editor);
				CommandLine.startCmdline(editor, ":", "'<,'>!");
			},
		};
	},

	"S"(editor, {k}) {
		const around = Operators.readSurround(k);
		return around && {
			repeatable: true,
			run: () => {
				const range = Visual.visualRange(editor);
				Visual.exitVisual(editor);
				Operators.surround(editor, range, around);
			},
		};
	},

	"<C-a>"(editor, {key, n}) {
		return {
			repeatable: true,
			run: () => {
				const range = Visual.visualRange(editor);
				Visual.exitVisual(editor);
				const [from, to] = range.linewise
					? [range.from, range.to]
					: [range.start.line, range.end.line];
				const sign = key.endsWith("<C-a>") ? n : -n;
				for (let line = from; line <= to; line++) {
					editor.window.cursor = {
						line,
						col: !range.linewise && line === from ? range.start.col : 0,
					};
					Operators.increment(
						editor,
						key[0] === "g" ? sign * (line - from + 1) : sign,
					);
				}
				editor.window.cursor = {
					line: from,
					col: range.linewise ? 0 : range.start.col,
				};
			},
		};
	},

	"*"(editor, {key, n}) {
		return {
			run: () => {
				const range = Visual.visualRange(editor);
				const pattern = escapeVim(
					editor.buffer.rangeText(range).split("\n")[0],
				);
				Visual.exitVisual(editor);
				editor.search.last = {pattern, forward: key === "*"};
				editor.command.history["/"].push(pattern);
				editor.search.highlight = true;
				const to = Objects.findPattern(
					editor,
					range.linewise ? {line: range.from, col: 0} : range.start,
					pattern,
					key === "*",
					n,
				);
				if (to) {
					editor.setJump();
					editor.window.cursor = to;
				}
			},
		};
	},

	"<M-o>"(editor) {
		return {run: () => editor.expandSelection()};
	},

	"<M-i>"(editor) {
		return {
			run: () => {
				const last = editor.window.expanded.pop();
				if (
					!last ||
					!samePlace(last.to, editor.window.anchor, editor.window.cursor)
				) {
					editor.window.expanded = [];
					return;
				}
				if (last.from.mode === "visual" || last.from.mode === "visual-line") {
					editor.mode = last.from.mode;
					editor.window.anchor = last.from.anchor;
					editor.window.cursor = last.from.cursor;
				} else {
					editor.window.cursor = last.from.cursor;
					Visual.exitVisual(editor);
					editor.window.cursor = last.from.cursor;
				}
			},
		};
	},

	"zo"(editor, {key}) {
		return {
			run: () => {
				const range = Visual.visualRange(editor);
				Visual.exitVisual(editor);
				const [from, to] = range.linewise
					? [range.from, range.to]
					: [range.start.line, range.end.line];
				Folding.foldRange(editor, key, from, to);
			},
		};
	},

	"v"(editor, {key}) {
		const mode = key === "v"
			? "visual"
			: key === "V" ? "visual-line" : "visual-block";
		return {
			run: () => {
				if (editor.mode === mode) {
					Visual.exitVisual(editor);
				} else {
					editor.mode = mode;
				}
			},
		};
	},

	"o"(editor) {
		return {
			run: () => {
				[editor.window.anchor, editor.window.cursor] = [
					editor.window.cursor,
					editor.window.anchor,
				];
			},
		};
	},

	"i"(editor, {key, k, n}) {
		const object = k.next();
		return {
			run: () => {
				const range = Objects.textObject(editor, key, object, n);
				if (!range) {
					return;
				}
				if (range.linewise) {
					editor.mode = "visual-line";
					editor.window.anchor = {line: range.from, col: 0};
					editor.window.cursor = {line: range.to, col: 0};
				} else {
					editor.window.anchor = {...range.start};
					editor.window.cursor = range.end.col > 0
						? {line: range.end.line, col: range.end.col - 1}
						: {...range.end};
				}
			},
		};
	},

	"d"(editor, {register}) {
		return operate(editor, register, "d");
	},

	"X"(editor, {register}) {
		return operate(editor, register, "d", true);
	},

	"y"(editor, {register}) {
		return operate(editor, register, "y");
	},

	"Y"(editor, {register}) {
		return operate(editor, register, "y", true);
	},

	"c"(editor, {register}) {
		return operate(editor, register, "c");
	},

	"C"(editor, {register}) {
		return operate(editor, register, "c", true);
	},

	"~"(editor, {register}) {
		return operate(editor, register, "g~");
	},

	"u"(editor, {register}) {
		return operate(editor, register, "gu");
	},

	"U"(editor, {register}) {
		return operate(editor, register, "gU");
	},

	">"(editor, {key, n}) {
		return {
			repeatable: true,
			run: () => {
				const range = Visual.visualRange(editor);
				Visual.exitVisual(editor);
				const [from, to] = range.linewise
					? [range.from, range.to]
					: [range.start.line, range.end.line];
				for (let i = 0; i < n; i++) {
					Operators.shiftLines(editor, from, to, key === ">" ? 1 : -1);
				}
				editor.window.cursor = {
					line: from,
					col: firstNonBlank(editor.buffer.lines[from]),
				};
			},
		};
	},

	"J"(editor, {key}) {
		return {
			repeatable: true,
			run: () => {
				const range = Visual.visualRange(editor);
				Visual.exitVisual(editor);
				const [from, to] = range.linewise
					? [range.from, range.to]
					: [range.start.line, range.end.line];
				Operators.join(editor, from, Math.max(2, to - from + 1), key === "J");
			},
		};
	},

	"r"(editor, {k}) {
		let ch = k.next();
		if (ch === "<Tab>") {
			ch = "\t";
		}
		if (!isChar(ch)) {
			return null;
		}
		return {
			repeatable: true,
			run: () => {
				const range = Visual.visualRange(editor);
				Visual.exitVisual(editor);
				Operators.mapRange(editor, range, (text) => text.replace(/[^\n]/g, ch));
				editor.window.cursor = range.linewise
					? {line: range.from, col: 0}
					: {...range.start};
			},
		};
	},

	"p"(editor, {key, register}) {
		return {
			run: () => {
				const name = register ?? '"';
				const reg = editor.getRegister(name);
				if (!reg) {
					editor.error(`E353: Nothing in register ${name}`);
					return;
				}
				const range = Visual.visualRange(editor);
				Visual.exitVisual(editor);
				const replacedText = editor.buffer.rangeText(range);
				editor.deleteRange(range);
				if (range.linewise) {
					const text = reg.text;
					Visual.insertLines(editor, range.from, text.split("\n"));
					editor.window.cursor = {
						line: range.from,
						col: firstNonBlank(editor.buffer.lines[range.from]),
					};
				} else {
					const text = reg.linewise ? `\n${reg.text}\n` : reg.text;
					const end = editor.insertText(range.start, text);
					editor.window.cursor = reg.linewise
						? {line: range.start.line + 1, col: 0}
						: {line: end.line, col: Math.max(0, end.col - 1)};
				}
				if (key === "p") {
					editor.setRegister(undefined, replacedText, range.linewise, "delete");
				}
			},
		};
	},

	":"(editor) {
		return {
			run: () => {
				Visual.exitVisual(editor);
				CommandLine.startCmdline(editor, ":", "'<,'>");
			},
		};
	},
};

const SAME_VISUAL: Record<string, string> = {
	"<C-c>": "<Esc>",
	"<C-x>": "<C-a>",
	"g<C-a>": "<C-a>",
	"g<C-x>": "<C-a>",
	"#": "*",
	zO: "zo",
	zc: "zo",
	zC: "zo",
	zd: "zo",
	zD: "zo",
	V: "v",
	"<C-v>": "v",
	O: "o",
	a: "i",
	x: "d",
	"<Del>": "d",
	D: "X",
	s: "c",
	R: "C",
	"<": ">",
	gJ: "J",
	P: "p",
};

for (const [key, other] of Object.entries(SAME_VISUAL)) {
	visual[key] = visual[other];
}

// Where a key was typed while inserting: the cursor, and its line's text.
export interface Inserting {
	key: string;
	line: number;
	col: number;
	text: string;
}

// The keys that do something other than put themselves into the text
// while inserting or replacing.
export const insert: Record<string, (editor: Editor, at: Inserting) => void> = {
	"<CR>"(editor, {line, col, text}) {
		editor.change();
		const head = text.slice(0, col);
		const tail = text.slice(col);
		const indent = editor.options.autoindent ? leading(head) : "";
		// A line left open by a bracket indents what follows, and a
		// bracket closing it straight away drops to a line of its own.
		const opened = editor.options.autoindent && editor.mode === "insert"
			? /[([{]\s*$/.exec(head)
			: null;
		if (opened) {
			const deeper = Operators.makeIndent(
				editor.options,
				Operators.indentWidth(editor.options, indent) +
				(editor.options.shiftwidth || editor.options.tabstop),
			);
			const closes = tail.trimStart()[0] === PAIRS[opened[0][0]];
			editor.buffer.lines.splice(
				line,
				1,
				head,
				deeper + (closes ? "" : tail.trimStart()),
				...(closes ? [indent + tail.trimStart()] : []),
			);
			editor.window.cursor = {line: line + 1, col: deeper.length};
			return;
		}
		editor.buffer.lines.splice(
			line,
			1,
			head.trim() === "" ? "" : head,
			indent + tail,
		);
		editor.window.cursor = {line: line + 1, col: indent.length};
	},

	"<C-v>"(editor) {
		editor.insert.literal = true;
	},

	"<C-e>"(editor, {key, line, col, text}) {
		const other = editor.buffer.lines[line + (key === "<C-e>" ? 1 : -1)];
		const {tabstop} = editor.options;
		const at = other === undefined
			? -1
			: colFromDisplay(other, displayCol(text, col, tabstop), tabstop);
		if (other !== undefined && at < other.length) {
			Insert.typeText(editor, other.slice(at, charEnd(other, at)));
		}
	},

	"<BS>"(editor, {line, col, text}) {
		if (editor.mode === "replace") {
			if (col === 0) {
				return;
			}
			const original = editor.insert.replaced.pop() ?? "";
			const previous = charStart(text, col);
			editor.change();
			editor.buffer.lines[line] =
				text.slice(0, previous) + original + text.slice(col);
			editor.window.cursor.col = previous;
			return;
		}
		if (
			editor.options.autopairs && col > 0 && PAIRS[text[col - 1]] === text[col]
		) {
			editor.change();
			editor.buffer.lines[line] = text.slice(0, col - 1) + text.slice(col + 1);
			editor.window.cursor.col = col - 1;
			return;
		}
		if (col > 0) {
			const step = Operators.softTab(editor.options);
			let start = charStart(text, col);
			if (step && text[col - 1] === " ") {
				const {tabstop} = editor.options;
				const column = displayCol(text, col, tabstop);
				const target = column - (column % step || step);
				start = col;
				while (
					start > 0 &&
					text[start - 1] === " " &&
					displayCol(text, start - 1, tabstop) >= target
				) {
					start--;
				}
			}
			editor.change();
			editor.buffer.lines[line] = text.slice(0, start) + text.slice(col);
			editor.window.cursor.col = start;
		} else if (line > 0) {
			editor.change();
			const previous = editor.buffer.lines[line - 1];
			editor.buffer.lines.splice(line - 1, 2, previous + text);
			editor.window.cursor = {line: line - 1, col: previous.length};
		}
	},

	"<Del>"(editor, {line, col, text}) {
		if (col < text.length) {
			editor.change();
			editor.buffer.lines[line] =
				text.slice(0, col) + text.slice(charEnd(text, col));
		} else if (line < editor.buffer.last) {
			editor.change();
			editor.buffer.lines.splice(line, 2, text + editor.buffer.lines[line + 1]);
		}
	},

	"<Tab>"(editor, {col, text}) {
		if (editor.options.expandtab) {
			const step = Operators.softTab(editor.options) || editor.options.tabstop;
			const column = displayCol(text, col, editor.options.tabstop);
			Insert.typeText(editor, " ".repeat(step - (column % step)));
		} else {
			Insert.typeText(editor, "\t");
		}
	},

	"<C-w>"(editor, {line, col, text}) {
		if (col === 0) {
			Insert.insertEdit(editor, "<BS>");
			return;
		}
		let start = col;
		while (start > 0 && /\s/.test(text[start - 1])) start--;
		const cls = charClass(text[start - 1], false);
		while (
			start > 0 && cls !== 0 && charClass(text[start - 1], false) === cls
		) start--;
		editor.change();
		editor.buffer.lines[line] = text.slice(0, start) + text.slice(col);
		editor.window.cursor.col = start;
	},

	"<C-u>"(editor, {line, col, text}) {
		if (col === 0) {
			Insert.insertEdit(editor, "<BS>");
			return;
		}
		const indent = leading(text).length;
		const start = col > indent ? indent : 0;
		editor.change();
		editor.buffer.lines[line] = text.slice(0, start) + text.slice(col);
		editor.window.cursor.col = start;
	},

	"<C-t>"(editor, {key, line, col, text}) {
		const before = text.length;
		Operators.shiftLines(editor, line, line, key === "<C-t>" ? 1 : -1);
		editor.window.cursor.col = Math.max(
			0,
			col + editor.buffer.lines[line].length - before,
		);
	},

	"<C-r>"(editor) {
		editor.insert.register = true;
	},

	"<Left>"(editor, {col, text}) {
		editor.window.cursor.col = charStart(text, col);
	},

	"<Right>"(editor, {col, text}) {
		editor.window.cursor.col = charEnd(text, col);
	},

	"<Up>"(editor, {key, line}) {
		const target = line + (key === "<Up>" ? -1 : 1);
		if (target >= 0 && target <= editor.buffer.last) {
			editor.window.cursor = {
				line: target,
				col: colFromDisplay(
					editor.buffer.lines[target],
					editor.window.want,
					editor.options.tabstop,
				),
			};
		}
	},

	"<Home>"(editor) {
		editor.window.cursor.col = 0;
	},

	"<End>"(editor, {text}) {
		editor.window.cursor.col = text.length;
	},
};

const SAME_INSERT: Record<string, string> = {
	"<C-m>": "<CR>",
	"<C-j>": "<CR>",
	"<C-q>": "<C-v>",
	"<C-y>": "<C-e>",
	"<C-h>": "<BS>",
	"<C-d>": "<C-t>",
	"<Down>": "<Up>",
};

for (const [key, other] of Object.entries(SAME_INSERT)) {
	insert[key] = insert[other];
}
