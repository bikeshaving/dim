// What changes outside Dim, by an agent, a formatter, git or anything
// else: how a buffer takes it in, and following it.
//
// A buffer takes the change one stretch at a time, so its cursors,
// marks and folds stay on the text around them, and a window's view
// stays where it was. What came in glows, and fades.
//
// :follow makes the window in hand follow, as following someone does in
// a shared editor: the file that changed opens in it, at what changed.
// Moving in it stops following, and it stays where it was moved to.

import type {Buffer} from "./buffer.ts";
import {diffLines, type Hunk} from "./diff.ts";
import type {Editor} from "./editor.ts";
import * as Screen from "./screen.ts";
import {lineEdit} from "./text.ts";
import * as Windows from "./windows.ts";
import type {EditorWindow} from "./windows.ts";

// What changed flashes and settles to a glow, in milliseconds, then is
// drawn as before at once: a terminal's cell can't be part see-through,
// so a fade would go through black where the terminal is.
// Down a stretch of lines it comes a row at a time, as a ripple.
const FLASH = 120;
const HOLD = 400;
const STAGGER = 18;
const RIPPLE = 10;
const LAST = RIPPLE * STAGGER + HOLD;

// Lines that glow: from outside Dim, or from going back and forth in
// undo, which glows a colour of its own.
export interface Glow {
	line: number;
	count: number;
	at: number;
	kind: "outside" | "undo";
}

export interface Following {
	// The window that follows.
	window: number;
	// Where following left it, and its buffer's revision: once it's
	// elsewhere, or changed, it was moved, and following has stopped.
	left: {
		buffer: Buffer;
		revision: number;
		line: number;
		col: number;
		top: number;
	};
}

// Where a line of the old text is in the new.
export function shifted(hunks: Hunk[], line: number): number {
	let delta = 0;
	for (const hunk of hunks) {
		if (line < hunk.oldStart) {
			break;
		}
		if (line < hunk.oldStart + hunk.oldCount) {
			return hunk.newStart +
				Math.min(line - hunk.oldStart, Math.max(0, hunk.newCount - 1));
		}
		delta = hunk.newStart + hunk.newCount - hunk.oldStart - hunk.oldCount;
	}
	return line + delta;
}

function split(text: string): string[] {
	const plain = text.replaceAll("\r\n", "\n");
	return (plain.endsWith("\n") ? plain.slice(0, -1) : plain).split("\n");
}

// The buffer in hand takes lines from outside, a stretch at a time, out
// of the way of undo, which takes back only what was done in Dim. Every
// window on it keeps its view, and what came in glows.
export function take(editor: Editor, target: string[]): Hunk[] {
	const {buffer} = editor;
	const hunks = diffLines(buffer.lines, target);
	if (!hunks.length) {
		return hunks;
	}
	const writing = editor.plugins.writing;
	editor.plugins.writing = true;
	try {
		editor.closeChange();
		let delta = 0;
		for (const hunk of hunks) {
			const lines = buffer.lines.slice();
			lines.splice(
				hunk.oldStart + delta,
				hunk.oldCount,
				...target.slice(hunk.newStart, hunk.newStart + hunk.newCount),
			);
			delta += hunk.newCount - hunk.oldCount;
			const edit = lineEdit(buffer.lines, lines);
			if (edit) {
				buffer.applyEdit(edit);
			}
		}
	} finally {
		editor.plugins.writing = writing;
	}
	for (const window of Windows.allWindows(editor)) {
		if (window.buffer === buffer) {
			window.cursor = {
				...window.cursor,
				line: shifted(hunks, window.cursor.line),
			};
			window.top = shifted(hunks, window.top);
		}
	}
	Screen.clampCursor(editor);
	glowAt(editor, buffer, hunks, "outside");
	return hunks;
}

// The lines changes left glow.
export function glowAt(
	editor: Editor,
	buffer: Buffer,
	hunks: Hunk[],
	kind: Glow["kind"],
): void {
	if (!hunks.length) {
		return;
	}
	const at = Date.now();
	buffer.arrived = buffer.arrived.filter((glow) => glow.at + LAST > at);
	for (const hunk of hunks) {
		buffer.arrived.push({
			line: Math.max(0, Math.min(hunk.newStart, buffer.lines.length - 1)),
			count: Math.max(1, hunk.newCount),
			at,
			kind,
		});
	}
	const rows = Math.min(
		RIPPLE,
		Math.max(...hunks.map((hunk) => hunk.newCount)) - 1,
	);
	wake(editor, at, rows);
}

// What glows is drawn again each time a row of it changes how it's
// drawn: as the ripple comes down, and as each row settles and goes.
function wake(editor: Editor, at: number, rows: number): void {
	const redraw = (): void => {
		editor.host.redraw?.();
	};
	const times = new Set<number>();
	for (let row = 0; row <= rows; row++) {
		for (const after of [0, FLASH, HOLD]) {
			times.add(row * STAGGER + after);
		}
	}
	for (const time of times) {
		// A time already past is drawn now: a timer can't be set before now.
		setTimeout(redraw, Math.max(0, at + time - Date.now())).unref?.();
	}
}

// The class a row is drawn with, so long after it began to glow: a
// flash, then the glow it settles to.
function glowing(since: number): string {
	return since < 0 || since >= HOLD
		? ""
		: since < FLASH ? " flash" : " arrived";
}

// The class a line of a buffer is drawn with as it glows.
export function glow(buffer: Buffer, line: number): string {
	const now = Date.now();
	for (let i = buffer.arrived.length - 1; i >= 0; i--) {
		const each = buffer.arrived[i];
		if (line >= each.line && line < each.line + each.count) {
			const drawn = glowing(
				now - each.at - Math.min(line - each.line, RIPPLE) * STAGGER,
			);
			return drawn && each.kind === "undo" ? `${drawn} undone` : drawn;
		}
	}
	return "";
}

// The class a file's row in the tree is drawn with as it glows.
export function fileGlow(editor: Editor, path: string): string {
	const at = editor.arrivals.get(path);
	return at === undefined ? "" : glowing(Date.now() - at);
}

function followed(
	editor: Editor,
	following: Following,
): EditorWindow | undefined {
	return Windows.allWindows(editor)
		.find((window) => window.id === following.window);
}

function leave(following: Following, window: EditorWindow): void {
	following.left = {
		buffer: window.buffer,
		revision: window.buffer.revisionCounter,
		line: window.cursor.line,
		col: window.cursor.col,
		top: window.top,
	};
}

// Whether it's still following: its window is open, and hasn't been
// moved since following left it.
export function active(editor: Editor): boolean {
	const {following} = editor;
	if (!following) {
		return false;
	}
	const window = followed(editor, following);
	const {left} = following;
	if (
		!window ||
		window.buffer !== left.buffer ||
		window.buffer.revisionCounter !== left.revision ||
		window.cursor.line !== left.line ||
		window.cursor.col !== left.col ||
		window.top !== left.top
	) {
		editor.following = undefined;
	}
	return editor.following !== undefined;
}

// Whether a window is the one following.
export function follows(editor: Editor, id: number): boolean {
	return active(editor) && editor.following!.window === id;
}

// :follow makes the window in hand follow.
export function start(editor: Editor): void {
	const following = {window: editor.layout.current} as Following;
	leave(following, editor.window);
	editor.following = following;
	editor.info(
		"Following what changes outside Dim in this window. Moving in it stops it",
	);
}

// The window following goes to a file, at what changed in it from the
// lines it had, if they're known.
function show(
	editor: Editor,
	following: Following,
	path: string,
	from: string[] | undefined,
	text: string,
): void {
	const window = followed(editor, following);
	if (!window) {
		return;
	}
	Windows.withWindow(editor, window.id, () => {
		const same = editor.buffer.path === path;
		if (!same) {
			const name = editor.shownName(path);
			const fresh = !editor.bufferAt(name);
			if (!editor.goTo(name, 0, 0)) {
				// It can't leave what it has: it's said why, and stops.
				editor.following = undefined;
				return;
			}
			// Opened afresh, it has the change already: it glows as if it
			// had come in.
			if (fresh && from) {
				glowAt(
					editor,
					editor.buffer,
					diffLines(from, editor.buffer.lines),
					"outside",
				);
			}
		}
		const first = from ? diffLines(from, split(text))[0]?.newStart ?? 0 : 0;
		editor.window.cursor = {line: first, col: 0};
		editor.window.openFoldAtCursor = true;
		Screen.clampCursor(editor);
		const {top, height} = editor.window;
		// What changed is shown a third of the way down, unless it's in view.
		if (!same || first < top || first >= top + height) {
			editor.window.top = Math.max(0, first - Math.floor(height / 3));
		}
		Screen.fixView(editor);
		leave(following, editor.window);
	});
}

// A file changed outside Dim. A buffer that has it takes the change,
// and its row in the tree glows; the window following, if one is, goes
// to it.
export function changed(
	editor: Editor,
	path: string,
	text: string,
	before?: string,
): void {
	editor.arrivals.set(path, Date.now());
	wake(editor, Date.now(), 0);
	// Asked first: a buffer taking the change moves its windows with it.
	const following = active(editor) ? editor.following : undefined;
	const open = editor.bufferAt(editor.shownName(path));
	// What was there, as the buffer had it or else as it was.
	const from = open
		? open.lines.slice()
		: before === undefined ? undefined : split(before);
	editor.fileChanged(path, text);
	if (following) {
		show(editor, following, path, from, text);
	}
}
