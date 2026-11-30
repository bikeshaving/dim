// A series: files that read one after another as one scroll. The cursor
// is always in one of them, and the pane shows the ends of its neighbours
// above and below; keys that would stop at a file's end go on into the
// next.
import * as Buffers from "./buffers.ts";
import * as Commands from "./commands.ts";
import {
	DOWN_KEYS,
	type Editor,
	type Glimpse,
	isImagePath,
	UP_KEYS,
} from "./editor.ts";
import * as Folding from "./folding.ts";
import * as Screen from "./screen.ts";
import {firstNonBlank} from "./text.ts";
import type {EditorWindow} from "./windows.ts";

export function setLead(window: EditorWindow, rows: number): void {
	window.lead = Math.max(0, Math.min(rows, window.paneHeight - 1));
	window.height = window.paneHeight - window.lead;
}

// Where the file in hand comes in the series, if it's in it.
export function seriesAt(editor: Editor): number {
	return editor.seriesHere.indexOf(
		editor.buffer.filename ?? editor.buffer.page ?? "",
	);
}

// What a pane with so many rows to spare shows of another file: its
// first rows, or its last.
export function glimpse(
	editor: Editor,
	path: string,
	room: number,
	end: boolean,
): Glimpse | undefined {
	const buffer = isImagePath(path)
		? undefined
		: editor.buffers.find((each) => each.page === path) ??
			Buffers.bufferFor(editor, path) ??
			editor.loadBuffer(path);
	if (!buffer) {
		return undefined;
	}
	return Buffers.withBuffer(editor, buffer, () => {
		editor.window.lead = 0;
		editor.window.height = room;
		editor.window.skip = 0;
		Folding.refold(editor);
		editor.window.top = end ? Screen.lastTop(editor) : 0;
		const rows = Screen.screenRows(editor)
			.filter((row) => row.line <= editor.buffer.last)
			.length;
		// A file that ends above has its name over it only if all of it shows.
		return {
			path,
			buffer,
			top: editor.window.top,
			rows,
			named: !end || (editor.window.top === 0 && rows < room),
		};
	});
}

// The files of the series that show in this pane with the one in hand:
// the ends of those before it in the lead, and the starts of those after
// it below its last line. Spare is how much of the lead nothing fills.
export function neighbours(editor: Editor): {
	above: Glimpse[];
	below: Glimpse[];
	spare: number;
} {
	const above: Glimpse[] = [];
	const below: Glimpse[] = [];
	const at = seriesAt(editor);
	if (at < 0) {
		return {above, below, spare: 0};
	}
	// The last row of the lead is this file's own name.
	let room = (editor.window.lead || 0) - 1;
	for (let i = at - 1; i >= 0 && room > 0; i--) {
		const part = glimpse(editor, editor.seriesHere[i], room, true);
		if (part) {
			above.unshift(part);
			room -= part.rows + (part.named ? 1 : 0);
		}
	}
	const spare = Math.max(0, room);
	room =
		editor.window.height -
		Screen.screenRows(editor)
			.filter((row) => row.line <= editor.buffer.last)
			.length;
	for (let i = at + 1; i < editor.seriesHere.length && room > 1; i++) {
		const part = glimpse(editor, editor.seriesHere[i], room - 1, false);
		if (part) {
			below.push(part);
			room -= part.rows + 1;
		}
	}
	return {above, below, spare};
}

// Shows a glimpsed part as the pane in hand while something is drawn.
export function withGlimpse<T>(editor: Editor, part: Glimpse, run: () => T): T {
	return Buffers.withBuffer(editor, part.buffer, () => {
		editor.window.lead = 0;
		editor.window.height = part.rows;
		editor.window.top = part.top;
		editor.window.skip = 0;
		editor.window.left = 0;
		return run();
	});
}

// Goes on into the next file of the series, or back into the one
// before, leaving on the pane what was there: the file left stays above
// or below. A jump starts the other file at the top of the pane.
export function cross(editor: Editor, forward: boolean, jump = false): void {
	const path = editor.seriesHere[seriesAt(editor) + (forward ? 1 : -1)];
	if (seriesAt(editor) < 0 || path === undefined) {
		return;
	}
	const lead = editor.window.lead || 0;
	const used = Screen.screenRows(editor)
		.filter((row) => row.line <= editor.buffer.last)
		.length;
	const page = editor.buffers.find((each) => each.page === path);
	if (page) {
		editor.setJump();
		Buffers.useBuffer(editor, page);
	} else {
		Commands.edit(editor, path, false);
	}
	if ((editor.buffer.filename ?? editor.buffer.page) !== path) {
		return;
	}
	Folding.refold(editor);
	editor.window.skip = 0;
	editor.window.scrolled = false;
	if (forward || jump) {
		editor.window.cursor = {line: 0, col: 0};
		editor.window.top = 0;
		// Its name goes under the last row of the file left.
		setLead(editor.window, jump ? 1 : lead + used + 1);
	} else {
		const last = Folding.rowStart(editor.buffer, editor.buffer.last);
		editor.window.cursor = {
			line: last,
			col: firstNonBlank(editor.buffer.lines[last]),
		};
		// Its last row goes over the name of the file left.
		const room = Math.max(0, lead - 1);
		setLead(editor.window, 0);
		editor.window.top = Screen.topAbove(
			editor,
			last,
			0,
			Math.max(0, room - Screen.lineHeight(editor, last)),
			true,
		);
		if (editor.window.top === 0) {
			setLead(
				editor.window,
				Math.max(
					0,
					room - Screen.rowsBetween(editor, 0, editor.buffer.last + 1),
				),
			);
		}
	}
	editor.window.want = 0;
	Screen.fixView(editor);
	// The message line says which file this is now.
	const series = editor.seriesHere;
	editor.info(
		`"${path}" ${editor.buffer.lines.length} line${editor.buffer.lines.length === 1 ? "" : "s"}, ${series.indexOf(path) + 1} of ${series.length}`,
	);
}

// Makes the file that shows at a row of the pane the one in hand, when
// it's a neighbour's row or the name over one. The pane stays as it is.
// Says whether it went anywhere.
export function goToRow(editor: Editor, row: number): boolean {
	const {above, below} = neighbours(editor);
	const lead = editor.window.lead || 0;
	let steps = 0;
	if (row < lead - 1) {
		let end = lead - 1;
		for (let i = above.length - 1; i >= 0 && !steps; i--) {
			end -= above[i].rows + (above[i].named ? 1 : 0);
			if (row >= end) {
				steps = i - above.length;
			}
		}
	} else {
		let start =
			lead +
			Screen.screenRows(editor)
				.filter((each) => each.line <= editor.buffer.last)
				.length;
		for (let i = 0; i < below.length && row >= start; i++) {
			steps = i + 1;
			start += below[i].rows + 1;
		}
	}
	for (let i = Math.abs(steps); i > 0; i--) {
		cross(editor, steps > 0);
	}
	return steps !== 0;
}

// A key that would stop at the end of a file in a series goes on into
// the next one, and ]f and [f go there from anywhere.
export function acrossSeries(
	editor: Editor,
	key: string,
): (() => void) | undefined {
	const at = seriesAt(editor);
	if (at < 0) {
		return undefined;
	}
	const down =
		key === "]f" ||
		(DOWN_KEYS.has(key) &&
			Folding.rowEnd(editor.buffer, editor.window.cursor.line) >=
			editor.buffer.last);
	const up =
		key === "[f" ||
		(UP_KEYS.has(key) &&
			Folding.rowStart(editor.buffer, editor.window.cursor.line) <= 0);
	if (down && at + 1 < editor.seriesHere.length) {
		return () => cross(editor, true, key === "]f");
	}
	if (up && at > 0) {
		return () => cross(editor, false, key === "[f");
	}
	return undefined;
}

// Scrolls by rows. In a series the rows above a file's first line go
// and come before its text moves, and past either end the next file
// becomes the one in hand.
export function scrollRows(editor: Editor, count: number): void {
	editor.window.scrolled = true;
	const at = seriesAt(editor);
	if (at >= 0 && count > 0 && editor.window.lead) {
		const gone = Math.min(count, editor.window.lead);
		setLead(editor.window, editor.window.lead - gone);
		count -= gone;
	} else if (
		at >= 0 && count < 0 && editor.window.top === 0 && editor.window.skip === 0
	) {
		const most = at > 0 ? editor.window.paneHeight - 1 : 1;
		const lead = editor.window.lead || 0;
		if (lead < most) {
			setLead(editor.window, Math.min(most, lead - count));
		} else {
			cross(editor, false);
		}
		return;
	} else if (
		at >= 0 &&
		count > 0 &&
		at + 1 < editor.seriesHere.length &&
		editor.window.top >= Folding.rowStart(editor.buffer, editor.buffer.last)
	) {
		cross(editor, true);
		return;
	}
	editor.window.top = Folding.moveRows(editor.buffer, editor.window.top, count);
	editor.window.skip = 0;
}
