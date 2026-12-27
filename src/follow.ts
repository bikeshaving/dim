// What changes outside Dim, by an agent, a formatter, git or anything
// else: how a buffer takes it in, and the page that follows it.
//
// A buffer takes the change one stretch at a time, so its cursors,
// marks and folds stay on the text around them, and a window's view
// stays where it was. What came in glows, and fades.
//
// :follow shows, in a page beside the window in hand, the file that
// last changed, at what changed. It can't be edited, and nothing of
// yours moves for it. Moving in it stops it where it is; F goes on
// following, and Enter opens the file there in the window before it.

import type {Buffer} from "./buffer.ts";
import * as Buffers from "./buffers.ts";
import {diffLines, type Hunk} from "./diff.ts";
import type {Editor} from "./editor.ts";
import * as Screen from "./screen.ts";
import {detectFiletype} from "./syntax.ts";
import {lineEdit} from "./text.ts";
import * as Windows from "./windows.ts";

// What changed flashes and settles to a glow, in milliseconds, then is
// drawn as before at once: a terminal's cell can't be part see-through,
// so a fade would go through black where the terminal is.
// Down a stretch of lines it comes a row at a time, as a ripple.
const FLASH = 120;
const HOLD = 400;
const STAGGER = 18;
const RIPPLE = 10;
const LAST = RIPPLE * STAGGER + HOLD;
const PAGE = "Follow";

// Lines that glow: from outside Dim, or from going back and forth in
// undo, which glows a colour of its own.
export interface Glow {
	line: number;
	count: number;
	at: number;
	kind: "outside" | "undo";
}

export interface Following {
	page: Buffer;
	// The file the page shows, by its whole path.
	path?: string;
	// Where the page's window was left by following: once it's elsewhere,
	// it was moved, and following has stopped until F.
	left?: {line: number; top: number};
	stopped: boolean;
	// The last file to change, and its text, for F to go to.
	latest?: {path: string; text: string; before?: string};
	// How many changes have come while waiting.
	missed: number;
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

function shown(editor: Editor, following: Following): boolean {
	return Windows.allWindows(editor)
		.some((window) => window.buffer === following.page);
}

// Whether following has stopped: it was moved since it was left.
function stopped(editor: Editor, following: Following): boolean {
	const window = Windows.allWindows(editor)
		.find((each) => each.buffer === following.page);
	if (
		window &&
		following.left &&
		(window.cursor.line !== following.left.line ||
			window.top !== following.left.top)
	) {
		following.stopped = true;
	}
	return following.stopped;
}

// What the page says of itself, as its name.
function title(editor: Editor, following: Following): string {
	const name = following.path === undefined
		? undefined
		: editor.displayPath(following.path);
	if (!stopped(editor, following)) {
		return name ? `${PAGE} ${name}` : PAGE;
	}
	const more = following.missed
		? `, ${following.missed} change${following.missed === 1 ? "" : "s"} since`
		: "";
	return `${PAGE} ${name ?? ""}, stopped${more}: F to follow`;
}

// Whether the page is still up: closing its window stops following.
export function active(editor: Editor): boolean {
	const {following} = editor;
	if (following && !shown(editor, following)) {
		editor.following = undefined;
	}
	return editor.following !== undefined;
}

// :follow opens the page beside the window in hand, or, when it's up,
// follows again.
export function start(editor: Editor): void {
	if (editor.following && shown(editor, editor.following)) {
		resume(editor);
		return;
	}
	const page = Buffers.blankBuffer(editor);
	page.page = PAGE;
	page.editable = false;
	Buffers.withBuffer(editor, page, () => {
		editor.load("");
	});
	editor.following = {page, missed: 0, stopped: false};
	editor.showBeside(page);
	editor.info(
		"Following what changes outside Dim. Moving in it stops it; F follows again",
	);
}

// Shows a file in the page: as it was, then as it is, so what changed
// comes in and glows. The page's window goes to the first change.
function show(
	editor: Editor,
	following: Following,
	path: string,
	text: string,
	before?: string,
): void {
	const {page} = following;
	const window = Windows.allWindows(editor)
		.find((each) => each.buffer === page);
	if (!window) {
		return;
	}
	let first = 0;
	Windows.withWindow(editor, window.id, () => {
		const same = following.path === path;
		if (!same) {
			page.arrived = [];
			const writing = editor.plugins.writing;
			editor.plugins.writing = true;
			editor.load(before ?? text);
			editor.plugins.writing = writing;
			page.of = path;
			page.filetype = detectFiletype(path, page.lines[0]);
			following.path = path;
		}
		const hunks = take(editor, split(text));
		// Where it changed: from what it was, when that's known, as the
		// page may have it already.
		first =
			(before === undefined ? hunks : diffLines(split(before), split(text)))[0]
				?.newStart ?? hunks[0]?.newStart ?? 0;
		editor.window.cursor = {line: first, col: 0};
		editor.window.openFoldAtCursor = true;
		Screen.clampCursor(editor);
		// What changed is shown in the middle, unless it's in view.
		if (!same || first < window.top || first >= window.top + window.height) {
			editor.window.top = Math.max(0, first - Math.floor(window.height / 3));
		}
		Screen.fixView(editor);
		following.left = {line: editor.window.cursor.line, top: editor.window.top};
	});
	following.missed = 0;
	page.page = title(editor, following);
}

// A file changed outside Dim. A buffer that has it takes the change,
// and its row in the tree glows; the page, if it's up, shows it, unless
// it was moved and waits, when it only takes changes to its own file.
export function changed(
	editor: Editor,
	path: string,
	text: string,
	before?: string,
): void {
	editor.arrivals.set(path, Date.now());
	wake(editor, Date.now(), 0);
	editor.fileChanged(path, text);
	if (!active(editor)) {
		return;
	}
	const following = editor.following!;
	following.latest = {path, text, before};
	if (!stopped(editor, following)) {
		show(editor, following, path, text, before);
		return;
	}
	following.missed++;
	if (following.path === path) {
		// It stays where it was moved to, and takes the change.
		const window = Windows.allWindows(editor)
			.find((each) => each.buffer === following.page)!;
		Windows.withWindow(editor, window.id, () => take(editor, split(text)));
	}
	following.page.page = title(editor, following);
}

// F on the page follows again, from the last file to change.
function resume(editor: Editor): void {
	const following = editor.following!;
	following.stopped = false;
	const {latest} = following;
	if (latest) {
		show(editor, following, latest.path, latest.text, latest.before);
	}
	following.page.page = title(editor, following);
	editor.info("Following");
}

// Keys the page takes for itself: F, and Enter. Whether it took the key.
export function key(editor: Editor, typed: string): boolean {
	const {following} = editor;
	if (
		!following ||
		editor.buffer !== following.page ||
		editor.mode !== "normal" ||
		editor.keys.pending.length > 0
	) {
		return false;
	}
	if (typed === "F") {
		resume(editor);
		return true;
	}
	if (typed === "<CR>" && following.path !== undefined) {
		// The file opens in the window before, or another that isn't
		// the page's.
		const {line} = editor.window.cursor;
		const {previous, windows} = editor.layout;
		const there =
			windows.find(
				(window) =>
					previous.focus === "editor" &&
			window.id === previous.window &&
			window.buffer !== following.page,
			) ?? windows.find((window) => window.buffer !== following.page);
		if (there) {
			Windows.focusWindow(editor, there.id);
		}
		editor.setJump();
		editor.goTo(editor.displayPath(following.path), line, 0);
		return true;
	}
	return false;
}
