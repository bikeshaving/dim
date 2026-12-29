// The ex commands, each by its whole name. The editor reads the line that
// was typed, its range and the name it was short for, and looks the
// command up here.
import {basename, dirname, join, resolve} from "node:path";

import * as Buffers from "./buffers.ts";
import * as Commands from "./commands.ts";
import {ModuleGraph, moduleOutline, readsModules} from "./deps.ts";
import {type Editor, parseKeys, type Range} from "./editor.ts";
import * as Files from "./files.ts";
import * as Folding from "./folding.ts";
import * as Follow from "./follow.ts";
import * as Insert from "./insert.ts";
import * as Language from "./language.ts";
import * as Objects from "./objects.ts";
import * as Operators from "./operators.ts";
import * as Screen from "./screen.ts";
import * as Sidebar from "./sidebar.ts";
import * as Substitute from "./substitute.ts";
import {detectFiletype} from "./syntax.ts";
import * as Tabs from "./tabs.ts";
import {escapeVim, firstNonBlank, vimToRegExp} from "./text.ts";
import * as Visual from "./visual.ts";
import * as Windows from "./windows.ts";

// A command as it was typed.
export interface Ex {
	// The whole line.
	line: string;
	// The command's whole name, however short it was typed.
	command: string;
	arg: string;
	// Everything after the name, as it was typed.
	tail: string;
	bang: boolean;
	// The lines it's for, when any were given; from and to are the cursor's
	// line otherwise.
	range: [number, number] | undefined;
	from: number;
	to: number;
	// The line given was 0: above the first line.
	zero: boolean;
}

export type Command = (editor: Editor, ex: Ex) => void;

// Each of vim's commands with how few of its letters name it: :w is write,
// and :wa is wall. Where two begin alike, the first here is the one meant.
export const COMMANDS: Array<[string, number]> = [
	["write", 1],
	["quit", 1],
	["wq", 2],
	["xit", 1],
	["exit", 3],
	["edit", 1],
	["set", 2],
	["nohlsearch", 3],
	["substitute", 1],
	["delete", 1],
	["yank", 1],
	["join", 1],
	["put", 2],
	["read", 1],
	["global", 1],
	["vglobal", 1],
	["sort", 3],
	["move", 1],
	["copy", 2],
	["t", 1],
	["normal", 4],
	["pwd", 2],
	["registers", 3],
	["display", 2],
	["marks", 5],
	["jumps", 2],
	["cd", 2],
	["lcd", 2],
	["tcd", 2],
	["chdir", 3],
	["saveas", 3],
	["file", 1],
	["wall", 2],
	["mark", 2],
	["k", 1],
	["delmarks", 4],
	["earlier", 2],
	["later", 3],
	["enew", 3],
	["recover", 3],
	["followoff", 7],
	["follow", 4],
	["bwipeout", 2],
	["bunload", 3],
	["checktime", 6],
	["wincmd", 4],
	["windo", 5],
	["bufdo", 5],
	["argdo", 4],
	["tabdo", 4],
	["startinsert", 4],
	["stopinsert", 5],
	["messages", 3],
	["ascii", 2],
	["source", 2],
	["echo", 2],
	["center", 2],
	["left", 2],
	["right", 2],
	["print", 1],
	["number", 2],
	["list", 1],
	["z", 1],
	["append", 1],
	["insert", 1],
	["change", 1],
	["setlocal", 4],
	["setglobal", 4],
	["find", 3],
	["view", 3],
	["visual", 2],
	["ex", 2],
	["drop", 4],
	["sview", 2],
	["sbuffer", 2],
	["next", 1],
	["previous", 4],
	["Next", 1],
	["first", 3],
	["last", 2],
	["rewind", 3],
	["args", 2],
	["wnext", 2],
	["wprevious", 2],
	["make", 3],
	["vimgrep", 3],
	["lvimgrep", 2],
	["lgrep", 3],
	["cquit", 2],
	["history", 3],
	["version", 2],
	["redraw", 4],
	["sleep", 2],
	["filetype", 5],
	["command", 3],
	["delcommand", 4],
	["autocmd", 2],
	["augroup", 3],
	["let", 3],
	["help", 1],
	["oldfiles", 2],
	["browse", 3],
	["undo", 1],
	["undojoin", 5],
	["redo", 3],
	["qall", 2],
	["quitall", 5],
	["wqall", 3],
	["xall", 2],
	["update", 2],
	["retab", 3],
	["fold", 2],
	["foldopen", 5],
	["foldclose", 5],
	["split", 2],
	["vsplit", 2],
	["new", 3],
	["vnew", 3],
	["only", 2],
	["close", 3],
	["resize", 3],
	["vertical", 4],
	["ls", 2],
	["bnext", 2],
	["bprevious", 2],
	["bNext", 2],
	["bdelete", 2],
	["bfirst", 2],
	["brewind", 2],
	["blast", 2],
	["buffer", 1],
	["tabnew", 6],
	["tabedit", 4],
	["tabclose", 4],
	["tabonly", 4],
	["tabnext", 4],
	["tabprevious", 4],
	["tabNext", 4],
	["tabfirst", 6],
	["tabrewind", 4],
	["tablast", 4],
	["tabmove", 4],
	["tabs", 4],
	["terminal", 3],
	["syntax", 2],
];

// The command a name is short for.
export function commandNamed(name: string): string | undefined {
	return COMMANDS.find(
		([full, min]) => name.length >= min && full.startsWith(name),
	)?.[0];
}

// Commands that take a file's name, where % and # stand for files.
export const FILE_COMMANDS = new Set([
	"write",
	"wq",
	"xit",
	"exit",
	"update",
	"edit",
	"split",
	"vsplit",
	"new",
	"vnew",
	"tabnew",
	"tabedit",
	"saveas",
	"file",
	"view",
	"visual",
	"ex",
	"drop",
	"sview",
	"source",
]);

// Vim's commands.
export const commands: Record<string, Command> = {
	write(editor, {arg, bang, range, from, to}) {
		const lines = range
			? editor.buffer.lines.slice(from, to + 1)
			: editor.buffer.lines;
		const pipe = /^!(.*)$/.exec(arg);
		if (pipe) {
			const out = Commands.shellOutput(
				editor,
				pipe[1],
				lines.join("\n") + "\n",
			);
			if (out?.length) {
				editor.ui.popup = ["```", ...out, "```"].join("\n");
			}
			return;
		}
		const append = /^>>\s*(.*)$/.exec(arg);
		if (append || (range && arg)) {
			const path = append ? append[1] || editor.buffer.filename : arg;
			if (!path) {
				editor.error("E32: No file name");
				return;
			}
			if (!append && !bang && editor.host.exists(path)) {
				editor.error("E13: File exists (add ! to override)");
				return;
			}
			const old = append ? editor.host.read(path) ?? "" : "";
			editor.host.write(path, old + lines.join("\n") + "\n");
			editor.info(
				`"${path}" ${lines.length}L ${append ? "appended" : "written"}`,
			);
			return;
		}
		Commands.write(editor, arg, bang);
	},

	wall(editor, {bang}) {
		editor.writeAll(bang);
	},

	saveas(editor, {arg, bang}) {
		if (!arg) {
			editor.error("E471: Argument required");
		} else if (Commands.write(editor, arg, bang)) {
			editor.buffer.filename = arg;
			editor.buffer.savedVersion = editor.buffer.version;
			editor.markSaved();
			editor.buffer.filetype = detectFiletype(arg, editor.buffer.lines[0]);
		}
	},

	file(editor, {arg}) {
		if (arg) {
			editor.buffer.filename = arg;
			editor.buffer.filetype = detectFiletype(arg, editor.buffer.lines[0]);
		}
		editor.info(
			`"${editor.buffer.filename ?? "[No Name]"}"${editor.buffer.modified ? " [Modified]" : ""} ${editor.buffer.lines.length} lines --${Math.floor(((editor.window.cursor.line + 1) * 100) / editor.buffer.lines.length)}%--`,
		);
	},

	cd(editor, {arg}) {
		Commands.changeDirectory(editor, arg);
	},

	mark(editor, {arg, to}) {
		if (!/^[a-zA-Z'`<>[\]]$/.test(arg)) {
			editor.error("E191: Argument must be a letter or forward/backward quote");
			return;
		}
		editor.buffer.marks.set(arg === "`" ? "'" : arg, {line: to, col: 0});
	},

	delmarks(editor, {arg, bang}) {
		if (bang) {
			for (const mark of [...editor.buffer.marks.keys()]) {
				if (/^[a-z]$/.test(mark)) {
					editor.buffer.marks.delete(mark);
				}
			}
			return;
		}
		for (const [, low, high, one] of arg.matchAll(/(\S)-(\S)|(\S)/g)) {
			for (let code = (one ?? low).charCodeAt(0);
				code <= (one ?? high).charCodeAt(0);
				code++) {
				editor.buffer.marks.delete(String.fromCharCode(code));
			}
		}
	},

	earlier(editor, {command, arg}) {
		// :earlier 5m and :later 30s move the text through its own history by
		// the clock, as one change that u undoes. Without a unit they count
		// undo steps.
		const back = command === "earlier";
		const parts = /^(\d+)\s*([smhd]?)$/.exec(arg || "1");
		if (!parts) {
			editor.error(`E475: Invalid argument: ${arg}`);
			return;
		}
		const count = Number(parts[1]);
		if (!parts[2]) {
			if (back) {
				editor.undo(count);
			} else {
				editor.redo(count);
			}
			return;
		}
		editor.closeChange();
		const log = editor.buffer.editLog;
		const span =
			count *
			({
				s: 1000,
				m: 60000,
				h: 3600000,
				d: 86400000,
			} as Record<string, number>)[parts[2]];
		const travel =
			editor.repeat.travel?.log === log &&
			editor.repeat.travel.length === log.length
				? editor.repeat.travel
				: undefined;
		const end = travel?.end ?? log.length;
		const time = (travel?.time ?? Date.now()) + (back ? -span : span);
		let index = 0;
		while (index < end && log[index].time <= time) {
			index++;
		}
		if (index === (travel?.index ?? end)) {
			editor.info(
				back ? "Nothing changed in that time" : "Already at newest change",
			);
			return;
		}
		let text = editor.buffer.lines.join("\n");
		for (let at = log.length - 1; at >= index; at--) {
			text = log[at].edit.invert().apply(text);
		}
		editor.change();
		editor.buffer.lines = text.split("\n");
		editor.closeChange();
		Screen.clampCursor(editor);
		editor.repeat.travel = index === end
			? undefined
			: {log, length: log.length, index, end, time};
		editor.info(
			index === end
				? "At newest change"
				: `Text as of ${new Date(time).toLocaleTimeString()}`,
		);
	},

	enew(editor, {bang}) {
		if (
			editor.buffer.modified &&
			!bang &&
			!editor.options.hidden &&
			!Buffers.bufferShared(editor)
		) {
			editor.error("E37: No write since last change (add ! to override)");
			return;
		}
		Buffers.useBuffer(editor, Buffers.blankBuffer(editor));
	},

	recover(editor) {
		editor.recoverUnsaved();
	},

	follow(editor) {
		Follow.start(editor);
	},

	followoff(editor) {
		Follow.stop(editor);
	},

	bwipeout(editor, {arg, bang}) {
		Buffers.deleteBuffer(editor, arg, bang);
	},

	checktime() {
		// Dim looks at open files every second without being asked.
	},

	redraw(editor) {
		editor.host.redraw?.();
	},

	wincmd(editor, {arg}) {
		Windows.windowCommand(
			editor,
			arg[0] === "^" ? `<C-${arg[1]?.toLowerCase()}>` : arg,
		);
	},

	windo(editor, {arg}) {
		for (const id of Windows.windowIds(editor)) {
			Windows.focusWindow(editor, id);
			Commands.ex(editor, arg);
		}
	},

	bufdo(editor, {arg}) {
		for (const buffer of editor.buffers.slice()) {
			Buffers.switchBuffer(editor, buffer, true);
			Commands.ex(editor, arg);
		}
	},

	tabdo(editor, {arg}) {
		for (let tab = 0; tab < editor.layout.tabs.length; tab++) {
			Tabs.goTab(editor, tab);
			Commands.ex(editor, arg);
		}
	},

	startinsert(editor, {bang}) {
		if (bang) {
			editor.window.cursor.col =
				editor.buffer.lines[editor.window.cursor.line].length;
		}
		Insert.startInsert(editor, 1);
	},

	stopinsert(editor) {
		if (editor.mode === "insert" || editor.mode === "replace") {
			Insert.finishInsert(editor, false);
		}
	},

	messages(editor) {
		editor.ui.popup = editor.ui.messageLog.length
			? ["```", ...editor.ui.messageLog, "```"].join("\n")
			: "No messages yet";
	},

	history(editor, {arg}) {
		editor.ui.popup = [
			"```",
			...editor.command.history[arg.startsWith("/") || arg.startsWith("s")
				? "/"
				: ":"].map((text, index) =>
				`${String(index + 1).padStart(4)}  ${text}`,
			),
			"```",
		].join("\n");
	},

	version(editor) {
		editor.info(`Dim ${editor.host.version ?? ""}`.trim());
	},

	ascii(editor) {
		const code = editor.buffer.lines[editor.window.cursor.line].codePointAt(
			editor.window.cursor.col,
		);
		editor.info(
			code === undefined
				? "NUL"
				: `<${String.fromCodePoint(code)}>  ${code},  Hex ${code.toString(16).padStart(2, "0")},  Oct ${code.toString(8).padStart(3, "0")}`,
		);
	},

	source(editor, {arg}) {
		const failed = arg
			? Commands.source(editor, arg)
			: "E471: Argument required";
		if (failed) {
			editor.error(failed);
		}
	},

	echo(editor, {arg}) {
		const text = /^(["'])(.*)\1$/.exec(arg)?.[2] ?? /^-?\d*$/.exec(arg)?.[0];
		if (text === undefined) {
			editor.error(":echo only takes quoted text (no expressions)");
			return;
		}
		editor.info(text);
	},

	center(editor, {command, arg, from, to}) {
		const width =
			Number(arg) || (command === "left" ? 0 : editor.options.textwidth || 80);
		editor.change();
		for (let line = from; line <= to; line++) {
			const text = editor.buffer.lines[line].trim();
			const room = Math.max(0, width - text.length);
			editor.buffer.lines[line] = command === "left"
				? " ".repeat(width) + text
				: " ".repeat(command === "center" ? Math.floor(room / 2) : room) + text;
		}
		editor.window.cursor = {
			line: to,
			col: firstNonBlank(editor.buffer.lines[to]),
		};
	},

	print(editor, {command, from, to}) {
		// :list shows what can't be seen: a tab, and where each line ends.
		const rows = editor.buffer.lines.slice(from, to + 1).map((text, index) =>
			command === "number"
				? `${String(from + index + 1).padStart(3)} ${text}`
				: command === "list" ? `${text.replaceAll("\t", "^I")}$` : text);
		if (rows.length === 1) {
			editor.info(rows[0]);
		} else {
			editor.ui.popup = ["```", ...rows, "```"].join("\n");
		}
		editor.window.cursor = {
			line: to,
			col: firstNonBlank(editor.buffer.lines[to]),
		};
	},

	z(editor, {arg, range, to}) {
		// Shows the lines about a line: after it, or with - before it, with
		// . around it, with ^ the ones before those, and with = around it
		// between rules.
		const parts = /^([-+^.=]?)\s*(\d*)$/.exec(arg);
		if (!parts) {
			editor.error(`E144: Non-numeric argument to :z: ${arg}`);
			return;
		}
		const kind = parts[1] || "+";
		const count = Number(parts[2]) || Math.max(1, editor.window.height - 3);
		const at = range || kind !== "+"
			? to
			: Math.min(to + 1, editor.buffer.last);
		const first = Math.max(
			0,
			kind === "+"
				? at
				: kind === "-"
					? at - count + 1
					: kind === "^"
					? at - 2 * count + 1
					: at - Math.floor((count - 1) / 2),
		);
		const last = Math.min(editor.buffer.last, first + count - 1);
		const rule = "-".repeat(Math.min(72, Screen.textWidth(editor)));
		editor.ui.popup = [
			"```",
			...editor.buffer.lines.slice(first, last + 1).flatMap((text, index) =>
				(kind === "=" && first + index === at ? [rule, text, rule] : [text])),
			"```",
		].join("\n");
		const line = kind === "=" ? at : last;
		editor.window.cursor = {
			line,
			col: firstNonBlank(editor.buffer.lines[line]),
		};
	},

	append(editor, {command, from, to, zero}) {
		// The lines that follow the command are its text. Typed alone, it
		// opens a line to type them on, and Esc ends them.
		const text = Commands.typedText(editor);
		if (command === "change") {
			editor.change();
			editor.buffer.lines.splice(from, to - from + 1, ...(text ?? [""]));
			if (!editor.buffer.lines.length) {
				editor.buffer.lines.push("");
			}
			const line = Math.min(
				editor.buffer.last,
				from + Math.max(0, (text?.length ?? 1) - 1),
			);
			editor.window.cursor = {line, col: 0};
			if (!text) {
				Insert.startInsert(editor, 1);
			}
			return;
		}
		const below = command === "append" && !zero;
		if (!text) {
			editor.window.cursor = {line: to, col: 0};
			Operators.openLine(editor, below);
			Insert.startInsert(editor, 1);
			return;
		}
		if (text.length) {
			const at = below ? to + 1 : to;
			Visual.insertLines(editor, at, text);
			editor.window.cursor = {line: at + text.length - 1, col: 0};
		}
	},

	undojoin(editor) {
		editor.closeChange();
		editor.buffer.joinUndo = editor.buffer.doc.undoStep !== undefined;
	},

	setlocal(editor, {arg}) {
		Commands.set(editor, arg);
	},

	find(editor, {arg, bang}) {
		const found = editor
			.host.listFiles?.()
			.find(
				(path) => path === arg ||
					path.endsWith(`/${arg}`) ||
					basename(path) === arg,
			);
		if (!found) {
			editor.error(`E345: Can't find file "${arg}" in path`);
			return;
		}
		Commands.edit(editor, found, bang);
	},

	view(editor, {arg, bang}) {
		Commands.edit(editor, arg, bang);
	},

	sview(editor, {arg}) {
		Windows.split(editor, "column", arg || undefined);
	},

	sbuffer(editor, {arg}) {
		const buffer = arg ? Buffers.findBuffer(editor, arg) : undefined;
		Windows.split(editor, "column");
		if (buffer) {
			Buffers.switchBuffer(editor, buffer, true);
		}
	},

	next(editor, {command, arg, bang}) {
		if (
			command[0] === "w" &&
			editor.buffer.modified &&
			!Commands.write(editor, "", bang)
		) {
			return;
		}
		Buffers.stepBuffer(
			editor,
			(command.endsWith("next") ? 1 : -1) * (Number(arg) || 1),
			bang,
		);
	},

	first(editor, {bang}) {
		Buffers.switchBuffer(editor, editor.buffers[0], bang);
	},

	last(editor, {bang}) {
		Buffers.switchBuffer(
			editor,
			editor.buffers[editor.buffers.length - 1],
			bang,
		);
	},

	args(editor) {
		Buffers.listBuffers(editor);
	},

	make(editor, {arg}) {
		Windows.openTerminal(editor, `make ${arg}`.trim());
	},

	vimgrep(editor, {arg}) {
		const pattern = /^(\S)(.*?)\1/.exec(arg);
		editor.openSearch(pattern && /\W/.test(pattern[1]) ? pattern[2] : arg);
	},

	cquit(editor) {
		editor.exit();
	},

	filetype() {},

	command(editor, {arg}) {
		const parts = /^((?:-\S+\s+)*)([A-Z]\w*)\s+(.+)$/.exec(arg);
		if (!parts) {
			if (arg) {
				editor.error(
					"E183: User defined commands must start with an uppercase letter",
				);
			} else {
				editor.ui.popup = [
					"```",
					...[...editor.ex.userCommands].map(([key, value]) =>
						`${key}  ${value}`,
					),
					"```",
				].join("\n");
			}
			return;
		}
		editor.ex.userCommands.set(parts[2], parts[3]);
	},

	delcommand(editor, {arg}) {
		if (!editor.ex.userCommands.delete(arg)) {
			editor.error(`E184: No such user-defined command: ${arg}`);
		}
	},

	augroup() {},

	autocmd(editor, {arg, bang}) {
		if (bang) {
			editor.ex.autocmds = [];
		}
		const parts = /^(?:(?![A-Z][a-zA-Z]+(?:,|\s))\S+\s+)?([A-Za-z,]+)\s+(\S+)\s+(?:\+\+\w+\s+)*(.+)$/.exec(
			arg,
		);
		if (parts) {
			const pattern = parts[2] === "<buffer>"
				? editor.buffer.filename ?? ""
				: parts[2];
			editor.ex.autocmds.push({
				events: parts[1].split(","),
				pattern,
				command: parts[3],
			});
		} else if (arg && !bang) {
			editor.error("Use :autocmd Event pattern command");
		}
	},

	let(editor, {arg}) {
		const leader =
			/^(?:g:)?(?:map|maplocal)leader\s*=\s*(["'])(.*)\1$/.exec(arg);
		if (!leader) {
			editor.error(":let only sets mapleader (no variables)");
			return;
		}
		editor.keys.leader = leader[2] === "\\<Space>" || leader[2] === " "
			? " "
			: leader[2].replace(/^\\\\$/, "\\");
	},

	oldfiles(editor) {
		Sidebar.showInTree(editor,
			":oldfiles",
			editor.session.recent.map((path) => ({
				label: editor.displayPath(path),
				path,
			})),
			{keep: true},
		);
	},

	help(editor, {arg}) {
		const {help} = editor.host;
		if (!help) {
			editor.error("Help isn't available");
			return;
		}
		Windows.split(editor, "column", help);
		if (arg && editor.buffer.filename === help) {
			const found = Objects.findPattern(
				editor,
				{line: 0, col: 0},
				escapeVim(arg.replace(/^:/, "")),
				true,
				1,
			);
			if (found) {
				editor.window.cursor = found;
			}
		}
	},

	update(editor, {arg, bang}) {
		if (editor.buffer.modified) {
			Commands.write(editor, arg, bang);
		}
	},

	quit(editor, {bang}) {
		editor.quit(bang);
	},

	qall(editor, {bang}) {
		const changed = Buffers.changedBuffers(editor)[0];
		if (changed && !bang) {
			const window = editor.layout.windows.find(
				(each) => each.buffer === changed,
			);
			if (window) {
				Windows.focusWindow(editor, window.id);
			}
			editor.error(
				`E162: No write since last change for buffer "${changed.displayName}"`,
			);
			return;
		}
		editor.exit();
	},

	wq(editor, {command, arg, bang}) {
		if (
			(command !== "wq" && !editor.buffer.modified) ||
			Commands.write(editor, arg, bang)
		) {
			editor.quit(bang);
		}
	},

	wqall(editor, {bang}) {
		if (editor.writeAll(bang)) {
			editor.exit();
		}
	},

	split(editor, {command, arg}) {
		Windows.split(
			editor,
			command[0] === "v" ? "row" : "column",
			arg || undefined,
			command.endsWith("new"),
		);
	},

	only(editor, {bang}) {
		Windows.onlyWindow(editor, bang);
	},

	resize(editor, {command, arg, line}) {
		const parts = command === "resize"
			? ["resize", arg]
			: /^(\w+)\s*(.*)$/.exec(arg)?.slice(1) ?? [];
		if (!parts[0] || !"resize".startsWith(parts[0]) || parts[0].length < 3) {
			editor.error(`E492: Not an editor command: ${line}`);
			return;
		}
		const axis = command === "resize" ? "height" : "width";
		const amount = /^([+-]?)(\d*)$/.exec(parts[1].trim());
		if (!amount) {
			editor.error(`E475: Invalid argument: ${parts[1]}`);
			return;
		}
		const value = amount[2] ? Number(amount[2]) : undefined;
		const extra = axis === "height" ? 1 : 0;
		const now = Windows.windowSize(editor, axis);
		const size = value === undefined
			? Infinity
			: amount[1] === "+"
			? now + value
			: amount[1] === "-" ? now - value : value + extra;
		Windows.resizeCurrent(editor, axis, size);
	},

	close(editor, {bang}) {
		Windows.closeWindow(editor, bang);
	},

	edit(editor, {arg, bang}) {
		if (arg === "#") {
			const buffer = Buffers.findBuffer(editor, arg);
			if (buffer) {
				Buffers.switchBuffer(editor, buffer, bang);
			}
			return;
		}
		// From a page that's a version of a file, the file opens where the
		// cursor was in the page.
		const {of} = editor.buffer;
		const {line} = editor.window.cursor;
		Commands.edit(editor, arg, bang);
		if (of !== undefined && editor.buffer.path === of) {
			const at = Math.min(line, editor.buffer.last);
			editor.window.cursor = {
				line: at,
				col: firstNonBlank(editor.buffer.lines[at]),
			};
		}
	},

	ls(editor) {
		Buffers.listBuffers(editor);
	},

	buffer(editor, {arg, bang}) {
		const buffer = arg ? Buffers.findBuffer(editor, arg) : undefined;
		if (buffer) {
			Buffers.switchBuffer(editor, buffer, bang);
		}
	},

	bnext(editor, {arg, bang}) {
		Buffers.stepBuffer(editor, Number(arg) || 1, bang);
	},

	bprevious(editor, {arg, bang}) {
		Buffers.stepBuffer(editor, -(Number(arg) || 1), bang);
	},

	bfirst(editor, {bang}) {
		Buffers.switchBuffer(editor, editor.buffers[0], bang);
	},

	blast(editor, {bang}) {
		Buffers.switchBuffer(
			editor,
			editor.buffers[editor.buffers.length - 1],
			bang,
		);
	},

	bdelete(editor, {arg, bang}) {
		Buffers.deleteBuffer(editor, arg, bang);
	},

	tabnew(editor, {arg}) {
		Tabs.newTab(editor, arg || undefined);
	},

	tabclose(editor, {bang}) {
		Tabs.closeTab(editor, bang);
	},

	tabonly(editor, {bang}) {
		Tabs.stashTab(editor);
		const keep = editor.layout.tabs.filter(
			(_, index) =>
				index === editor.layout.tabIndex ||
			(!bang && !editor.options.hidden && Tabs.tabUnsaved(editor, index)),
		);
		const current = editor.layout.tabs[editor.layout.tabIndex];
		editor.layout.tabs = keep;
		editor.layout.tabIndex = keep.indexOf(current);
		Buffers.prune(editor);
		if (keep.length > 1) {
			editor.error("E445: Other window contains changes");
		}
	},

	tabnext(editor, {arg}) {
		if (arg) {
			Tabs.goTab(editor, Number(arg) - 1);
		} else {
			Tabs.goTab(editor, editor.layout.tabIndex + 1);
		}
	},

	tabprevious(editor, {arg}) {
		Tabs.goTab(editor, editor.layout.tabIndex - (Number(arg) || 1));
	},

	tabfirst(editor) {
		Tabs.goTab(editor, 0);
	},

	tablast(editor) {
		Tabs.goTab(editor, editor.layout.tabs.length - 1);
	},

	tabmove(editor, {arg}) {
		const count = editor.layout.tabs.length;
		const relative = /^[+-]/.test(arg);
		const number = arg === ""
			? count
			: arg === "+" || arg === "-" ? Number(`${arg}1`) : Number(arg);
		if (!Number.isInteger(number)) {
			editor.error(`E475: Invalid argument: ${arg}`);
			return;
		}
		const to = Math.max(
			0,
			Math.min(
				count - 1,
				relative
					? editor.layout.tabIndex + number
					: number === 0 ? 0 : number - 1,
			),
		);
		Tabs.stashTab(editor);
		const [tab] = editor.layout.tabs.splice(editor.layout.tabIndex, 1);
		editor.layout.tabs.splice(to, 0, tab);
		editor.layout.tabIndex = to;
	},

	tabs(editor) {
		const rows: string[] = [];
		Tabs.stashTab(editor);
		editor.layout.tabs.forEach((tab, index) => {
			rows.push(`Tab page ${index + 1}`);
			for (const window of tab.windows) {
				const mark =
					index === editor.layout.tabIndex &&
					window.id === editor.layout.current
						? ">"
						: " ";
				rows.push(
					`${mark} ${window.buffer.modified ? "+" : " "} ${window.buffer.displayName}`,
				);
			}
		});
		editor.ui.popup = ["```", ...rows, "```"].join("\n");
	},

	set(editor, {arg}) {
		Commands.set(editor, arg);
	},

	nohlsearch(editor) {
		editor.search.highlight = false;
	},

	substitute(editor, {tail, from, to}) {
		const text = tail.trimStart();
		if (text === "" || /^[&cegiInp#lr]*$/.test(text)) {
			if (!editor.search.lastSub) {
				editor.error("E35: No previous regular expression");
				return;
			}
			Substitute.substitute(
				editor,
				from,
				to,
				editor.search.lastSub.pattern,
				editor.search.lastSub.replacement,
				text.replace(/^&/, ""),
			);
			return;
		}
		const delimiter = text[0];
		if (/[\w\s\\"|]/.test(delimiter)) {
			editor.error("E146: Regular expressions can't be delimited by letters");
			return;
		}
		const parts: string[] = [];
		let current = "";
		let flags = "";
		let i = 1;
		for (; i < text.length; i++) {
			const ch = text[i];
			if (ch === "\\" && text[i + 1] === delimiter) {
				current += delimiter;
				i++;
			} else if (ch === "\\" && i + 1 < text.length) {
				current += ch + text[i + 1];
				i++;
			} else if (ch === delimiter) {
				parts.push(current);
				current = "";
				if (parts.length === 2) {
					flags = text.slice(i + 1).trim();
					break;
				}
			} else {
				current += ch;
			}
		}
		if (parts.length < 2) {
			parts.push(current);
		}
		let pattern = parts[0];
		if (pattern === "") {
			if (!editor.search.last) {
				editor.error("E35: No previous regular expression");
				return;
			}
			pattern = editor.search.last.pattern;
		}
		Substitute.substitute(editor, from, to, pattern, parts[1] ?? "", flags);
	},

	delete(editor, {command, arg, from, to}) {
		const parts = /^([a-zA-Z"_+*-])?\s*(\d+)?$/.exec(arg);
		if (!parts) {
			editor.error(`E488: Trailing characters: ${arg}`);
			return;
		}
		const register = parts[1];
		const lines = parts[2] ? Number(parts[2]) : undefined;
		const start = lines ? to : from;
		const end = lines ? Math.min(editor.buffer.last, to + lines - 1) : to;
		const r: Range = {linewise: true, from: start, to: end};
		if (command === "delete") {
			editor.setRegister(register, editor.buffer.rangeText(r), true, "delete");
			editor.deleteRange(r);
			const line = Math.min(start, editor.buffer.last);
			editor.window.cursor = {
				line,
				col: firstNonBlank(editor.buffer.lines[line]),
			};
		} else {
			editor.setRegister(register, editor.buffer.rangeText(r), true, "yank");
		}
	},

	join(editor, {bang, from, to}) {
		Operators.join(editor, from, Math.max(2, to - from + 1), !bang);
	},

	read(editor, {arg, bang, range, zero}) {
		const at = range ? range[1] : editor.window.cursor.line;
		let lines: string[] | undefined;
		if (bang || arg.startsWith("!")) {
			const command = Commands.shellCommand(editor, arg.replace(/^!/, ""));
			lines = command === undefined
				? undefined
				: Commands.shellOutput(editor, command);
		} else {
			const path = editor.expandFile(arg || "%");
			const text = path === undefined ? undefined : editor.host.read(path);
			if (path !== undefined && text === undefined) {
				editor.error(`E484: Can't open file ${path}`);
			}
			lines = text?.replace(/\n$/, "").split("\n");
		}
		if (lines?.length) {
			const first = zero ? 0 : at + 1;
			Visual.insertLines(editor, first, lines);
			editor.window.cursor = {
				line: first,
				col: firstNonBlank(editor.buffer.lines[first]),
			};
		}
	},

	put(editor, {arg, to, zero, bang}) {
		const register = editor.getRegister(arg || '"');
		if (!register) {
			editor.error(`E353: Nothing in register ${arg || '"'}`);
			return;
		}
		// :pu! and :0pu put the text above.
		const at = zero || bang ? to : to + 1;
		const text = register.text.replace(/\n$/, "").split("\n");
		Visual.insertLines(editor, at, text);
		const line = at + text.length - 1;
		editor.window.cursor = {
			line,
			col: firstNonBlank(editor.buffer.lines[line]),
		};
	},

	retab(editor, {arg, bang, range}) {
		const [start, end] = range ?? [0, editor.buffer.last];
		Operators.retab(editor, start, end, arg, bang);
	},

	undo(editor) {
		editor.undo(1);
	},

	redo(editor) {
		editor.redo(1);
	},

	global(editor, {command, tail, bang, range}) {
		Commands.global(
			editor,
			range ?? [0, editor.buffer.last],
			tail.replace(/^!/, ""),
			command === "vglobal" || bang,
		);
	},

	sort(editor, {arg, bang, range}) {
		const [first, final] = range ?? [0, editor.buffer.last];
		// Flags, and a pattern between any marks that aren't letters: lines
		// are sorted by what follows its match, or with r by the match.
		const parts =
			/^([inurx\s]*)(?:([^\sa-zA-Z"|])(.*?)\2)?([inurx\s]*)$/.exec(arg);
		if (!parts) {
			editor.error(`E474: Invalid argument: ${arg}`);
			return;
		}
		const flags = parts[1] + parts[4];
		const has = (flag: string): boolean => flags.includes(flag);
		let pattern: RegExp | undefined;
		if (parts[2] !== undefined) {
			const source = parts[3] || editor.search.last?.pattern || "";
			try {
				pattern = vimToRegExp(source, editor.options, false);
			} catch (_err) {
				editor.error(`E383: Invalid search string: ${source}`);
				return;
			}
		}
		const key = (line: string): string => {
			let text = line;
			if (pattern) {
				pattern.lastIndex = 0;
				const match = pattern.exec(line);
				text = !match
					? ""
					: has("r") ? match[0] : line.slice(match.index + match[0].length);
			}
			return has("i") ? text.toLowerCase() : text;
		};
		const number = (line: string): number => {
			const digits = (has("x") ? /-?(?:0x)?[0-9a-f]+/i : /-?\d+/).exec(
				key(line),
			)?.[0];
			return digits === undefined
				? -Infinity
				: Number(has("x") ? digits.replace(/^(-?)(?:0x)?/i, "$10x") : digits);
		};
		let sorted = editor.buffer.lines.slice(first, final + 1).sort((a, b) =>
			has("n") || has("x")
				? number(a) - number(b)
				: key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);
		if (bang) {
			sorted.reverse();
		}
		if (has("u")) {
			sorted = sorted.filter(
				(line, index) => index === 0 || key(line) !== key(sorted[index - 1]),
			);
		}
		editor.change();
		editor.buffer.lines.splice(first, final - first + 1, ...sorted);
		editor.window.cursor = {line: first, col: 0};
	},

	move(editor, {command, arg, from, to}) {
		const target = Commands.lineAddress(editor.window, arg);
		if (target === undefined) {
			editor.error(`E14: Invalid address: ${arg}`);
			return;
		}
		const count = to - from + 1;
		if (command !== "move") {
			Visual.insertLines(
				editor,
				target + 1,
				editor.buffer.lines.slice(from, to + 1),
			);
			editor.window.cursor = {
				line: target + count,
				col: firstNonBlank(editor.buffer.lines[target + count]),
			};
			return;
		}
		if (target >= from && target < to) {
			editor.error("E134: Cannot move a range of lines into itself");
			return;
		}
		editor.change();
		const moved = editor.buffer.lines.splice(from, count);
		const at = target < from ? target + 1 : target + 1 - count;
		editor.buffer.lines.splice(at, 0, ...moved);
		editor.window.cursor = {
			line: at + count - 1,
			col: firstNonBlank(editor.buffer.lines[at + count - 1]),
		};
	},

	normal(editor, {arg, range, from, to}) {
		const keys = parseKeys(arg);
		const run = (): void => {
			editor.keys.pending = [];
			editor.repeat.replaying++;
			try {
				for (const key of keys) {
					editor.feed(key);
				}
				if (editor.mode !== "normal") {
					editor.feed("<Esc>");
				}
				editor.keys.pending = [];
			} finally {
				editor.repeat.replaying--;
			}
		};
		if (!range) {
			run();
			return;
		}
		let offset = 0;
		for (let line = from;
			line <= to && line + offset <= editor.buffer.last;
			line++) {
			const size = editor.buffer.lines.length;
			editor.window.cursor = {line: line + offset, col: 0};
			run();
			offset += editor.buffer.lines.length - size;
		}
	},

	pwd(editor) {
		editor.info(editor.cwd());
	},

	registers(editor) {
		const rows = [...editor.registers]
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.map(([name, register]) =>
				`${register.linewise ? "l" : "c"}  "${name}   ${register.text.replaceAll("\n", "^J").slice(0, 60)}`,
			);
		editor.ui.popup = ["```", "Type Name Content", ...rows, "```"].join("\n");
	},

	marks(editor) {
		const rows = [...editor.buffer.marks]
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.map(([name, mark]) =>
				` ${name} ${String(mark.line + 1).padStart(6)} ${String(mark.col).padStart(4)} ${(editor.buffer.lines[mark.line] ?? "").trim().slice(0, 50)}`,
			);
		editor.ui.popup =
			["```", "mark   line  col text", ...rows, "```"].join("\n");
	},

	jumps(editor) {
		const rows = editor.window.jumps.map((jump, index) =>
			`${index === editor.window.jumpIndex ? ">" : " "}${String(Math.abs(editor.window.jumpIndex - index)).padStart(3)} ${String(jump.line + 1).padStart(6)} ${String(jump.col).padStart(4)} ${jump.path ?? "[No Name]"}`,
		);
		editor.ui.popup = [
			"```",
			"jump   line  col file",
			...rows,
			editor.window.jumpIndex >= editor.window.jumps.length ? ">" : "",
			"```",
		].join("\n");
	},

	fold(editor, {from, to}) {
		Folding.createFold(editor, from, to);
	},

	foldopen(editor, {bang, from, to}) {
		Folding.foldRange(editor, bang ? "zO" : "zo", from, to);
	},

	foldclose(editor, {bang, from, to}) {
		Folding.foldRange(editor, bang ? "zC" : "zc", from, to);
	},

	terminal(editor, {arg}) {
		Windows.openTerminal(editor, arg);
	},

	syntax(editor, {arg}) {
		if (arg === "off") {
			editor.syntax = false;
		} else if (arg === "on" || arg === "enable" || arg === "") {
			editor.syntax = true;
		} else {
			editor.error(`E28: No such highlight group name: ${arg}`);
		}
	},
};

// Commands that are another's under a second name. The one that runs is
// told which name it was called by.
const SAME: Record<string, string> = {
	lcd: "cd",
	tcd: "cd",
	chdir: "cd",
	k: "mark",
	insert: "append",
	change: "append",
	list: "print",
	later: "earlier",
	bunload: "bwipeout",
	sleep: "checktime",
	argdo: "bufdo",
	left: "center",
	right: "center",
	number: "print",
	setglobal: "setlocal",
	visual: "view",
	ex: "view",
	drop: "view",
	wnext: "next",
	previous: "next",
	wprevious: "next",
	Next: "next",
	rewind: "first",
	lvimgrep: "vimgrep",
	lgrep: "vimgrep",
	browse: "oldfiles",
	quitall: "qall",
	xit: "wq",
	exit: "wq",
	xall: "wqall",
	vsplit: "split",
	new: "split",
	vnew: "split",
	vertical: "resize",
	bNext: "bprevious",
	brewind: "bfirst",
	tabedit: "tabnew",
	tabNext: "tabprevious",
	tabrewind: "tabfirst",
	yank: "delete",
	vglobal: "global",
	copy: "move",
	t: "move",
	display: "registers",
};

for (const [name, other] of Object.entries(SAME)) {
	commands[name] = commands[other];
}

// Dim's own commands. They're lower-case as vim's are, can't be shortened,
// and the capitalised spellings they once had still work.
export const own: Record<string, Command> = {
	files(editor, {arg}) {
		Sidebar.findInTree(editor, arg, false);
	},

	grep(editor, {arg}) {
		editor.openSearch(arg);
	},

	refs(editor, {arg}) {
		Language.findReferences(editor, arg.trim());
	},

	deps(editor, {arg, command}) {
		// The files a file imports, or the ones that import it, as a tree to
		// open a step at a time.
		const name = arg.trim();
		const dependents = command === "dependents";
		const given = name ? editor.expandFile(name) : editor.buffer.filename;
		if (given === undefined) {
			if (!name) {
				editor.error("E32: No file name");
			}
			return;
		}
		const path = editor.displayPath(resolve(editor.cwd(), given));
		if (!readsModules(path)) {
			editor.error(
				`Imports are only read in JavaScript and TypeScript files: ${path}`,
			);
			return;
		}
		const {host} = editor;
		const current = editor.buffer.filename;
		const lines = editor.buffer.lines;
		const graph = new ModuleGraph({
			read: (file) => (file === current ? lines.join("\n") : host.read(file)),
			exists: (file) => host.exists(file),
			isDirectory: host.isDirectory && ((file) => host.isDirectory!(file)),
			listFiles: host.listFiles && (() => host.listFiles!()),
		});
		if (!graph.module(path)) {
			editor.error(`E484: Can't open file ${path}`);
			return;
		}
		Sidebar.showInTree(
			editor,
			`:${command} ${path}`,
			[],
			{
				keep: true,
				fixed: true,
				outline: moduleOutline(graph, path, dependents),
			},
		);
	},

	symbols(editor, {arg}) {
		Language.showSymbols(editor, arg);
	},

	errors(editor, {arg}) {
		Language.showDiagnostics(editor, arg);
	},

	buffers(editor, {arg}) {
		Buffers.openBufferPicker(editor, arg);
	},

	rename(editor, {arg}) {
		const name = arg.trim();
		const {host} = editor;
		const {line, col} = editor.window.cursor;
		if (!name) {
			editor.error("E471: Argument required");
			return;
		}
		Language.askServer(editor,
			`Renaming to ${name}...`,
			host.rename &&
			((path) =>
				host.rename!(path, editor.buffer.lines.join("\n"), line, col, name)),
			(files) => {
				const places = Language.applyFileEdits(editor, files);
				if (!places) {
					editor.error("Nothing to rename");
					return;
				}
				const others = files.filter(
					(file) => file.edits.length &&
						!Language.isCurrentFile(editor, file.path),
				).length;
				editor.info(
					`Renamed ${places} ${places === 1 ? "place" : "places"}` +
					(others ? ` in ${files.length} files. :wa to save` : ""),
				);
			},
		);
	},

	format(editor) {
		Language.formatLines(editor, undefined);
	},
};

own.search = own.grep;
own.references = own.refs;
own.dependents = own.deps;

for (const name of [
	"tree",
	"treetoggle",
	"treefocus",
	"treeclose",
	"treecwd",
	"treerefresh",
	"treefind",
]) {
	own[name] = (editor, {arg}) => Sidebar.treeCommand(editor, name, arg);
}

for (const action of ["add", "move", "delete", "copy"]) {
	own[`tree${action}`] = (editor, {arg, bang}) => {
		// :treeadd, :treemove, :treedelete and :treecopy change the files
		// themselves; a name ending in / is a folder. Each is one change,
		// which :treeundo takes back.
		const files = editor.host.disk;
		const names = (arg.match(/(?:\\.|\S)+/g) ?? []).map((name) =>
			name.replace(/\\(.)/g, "$1"));
		const moving = action === "move" || action === "copy";
		if (!files) {
			editor.error("Can't change files here");
			return;
		}
		if (
			!names.length ||
			(moving && names.length < 2) ||
			(action === "add" && names.length > 1)
		) {
			editor.error(
				moving
					? `Use :tree${action} from to, or :tree${action} files folder/`
					: `Use :tree${action} name`,
			);
			return;
		}
		const exists = (name: string): boolean =>
			editor.host.exists(name.replace(/\/$/, ""));
		// Several files go into the folder named last, as one does into a
		// name that ends in /.
		const last = names.at(-1)!;
		const from = moving ? names.slice(0, -1) : names;
		const into = moving && (from.length > 1 || last.endsWith("/"));
		const to = from.map((name) => (into ? join(last, basename(name)) : last));
		const missing = action === "add"
			? undefined
			: from.find((name) => !exists(name));
		const taken = action === "add"
			? from.find(exists)
			: moving
			? to.find((name, at) => exists(name) && (!bang || name === from[at]))
			: undefined;
		if (missing) {
			editor.error(`E484: No such file: ${missing}`);
			return;
		}
		if (taken) {
			editor.error(
				`E13: ${taken} exists${moving && !bang ? " (add ! to override)" : ""}`,
			);
			return;
		}
		try {
			Files.changeFiles(editor, () => {
				from.forEach((name, at) => {
					if (action === "add") {
						if (name.endsWith("/")) {
							files.mkdir(name);
						} else {
							files.mkdir(dirname(name));
							editor.host.write(name, "");
						}
						Files.madeFile(editor, name.replace(/\/$/, ""));
					} else if (action === "delete") {
						Files.trashFile(editor, name.replace(/\/$/, ""));
					} else {
						// What's written over goes to the trash first.
						if (exists(to[at])) {
							Files.trashFile(editor, to[at]);
						}
						if (action === "copy") {
							files.mkdir(dirname(to[at]));
							files.copy(name, to[at]);
							Files.madeFile(editor, to[at]);
						} else {
							Files.moveFile(editor, name, to[at]);
						}
					}
				});
			});
		} catch (error) {
			Sidebar.treeCommand(editor, "treerefresh", "");
			editor.error((error as Error).message);
			return;
		}
		Sidebar.treeCommand(editor, "treerefresh", "");
		const shown = moving ? to : from;
		if (action !== "delete") {
			editor.sidebar.tree?.reveal(
				resolve(editor.cwd(), shown[0].replace(/\/$/, "")),
			);
		}
		const what = shown.length === 1 ? shown[0] : `${shown.length} files`;
		editor.info(
			`${action === "add" ? "Added" : action === "delete" ? "Deleted" : action === "copy" ? "Copied to" : "Moved to"} ${what} (:treeundo to undo)`,
		);
	};
}

own.treeundo = (editor) => Files.undoFiles(editor, false);
own.treeredo = (editor) => Files.undoFiles(editor, true);
