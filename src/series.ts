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

export function setLead(editor: Editor, rows: number): void {
	editor.lead = Math.max(0, Math.min(rows, editor.paneHeight - 1));
	editor.height = editor.paneHeight - editor.lead;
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
		editor.lead = 0;
		editor.height = room;
		editor.skip = 0;
		Folding.refold(editor);
		editor.top = end ? Screen.lastTop(editor) : 0;
		const rows = Screen.screenRows(editor)
			.filter((row) => row.line <= editor.last)
			.length;
		// A file that ends above has its name over it only if all of it shows.
		return {
			path,
			buffer,
			top: editor.top,
			rows,
			named: !end || (editor.top === 0 && rows < room),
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
	let room = (editor.lead || 0) - 1;
	for (let i = at - 1; i >= 0 && room > 0; i--) {
		const part = glimpse(editor, editor.seriesHere[i], room, true);
		if (part) {
			above.unshift(part);
			room -= part.rows + (part.named ? 1 : 0);
		}
	}
	const spare = Math.max(0, room);
	room =
		editor.height -
		Screen.screenRows(editor).filter((row) => row.line <= editor.last).length;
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
		editor.lead = 0;
		editor.height = part.rows;
		editor.top = part.top;
		editor.skip = 0;
		editor.left = 0;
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
	const lead = editor.lead || 0;
	const used = Screen.screenRows(editor)
		.filter((row) => row.line <= editor.last)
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
	editor.skip = 0;
	editor.scrolled = false;
	if (forward || jump) {
		editor.cursor = {line: 0, col: 0};
		editor.top = 0;
		// Its name goes under the last row of the file left.
		setLead(editor, jump ? 1 : lead + used + 1);
	} else {
		const last = Folding.rowStart(editor, editor.last);
		editor.cursor = {line: last, col: firstNonBlank(editor.buffer.lines[last])};
		// Its last row goes over the name of the file left.
		const room = Math.max(0, lead - 1);
		setLead(editor, 0);
		editor.top = Screen.topAbove(
			editor,
			last,
			0,
			Math.max(0, room - Screen.lineHeight(editor, last)),
			true,
		);
		if (editor.top === 0) {
			setLead(
				editor,
				Math.max(0, room - Screen.rowsBetween(editor, 0, editor.last + 1)),
			);
		}
	}
	editor.want = 0;
	Screen.fixView(editor);
	// The message line says which file this is now.
	const series = editor.seriesHere;
	editor.info(
		`"${path}" ${editor.buffer.lines.length} line${editor.buffer.lines.length === 1 ? "" : "s"}, ${series.indexOf(path) + 1} of ${series.length}`,
	);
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
			Folding.rowEnd(editor, editor.cursor.line) >= editor.last);
	const up =
		key === "[f" ||
		(UP_KEYS.has(key) && Folding.rowStart(editor, editor.cursor.line) <= 0);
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
	editor.scrolled = true;
	const at = seriesAt(editor);
	if (at >= 0 && count > 0 && editor.lead) {
		const gone = Math.min(count, editor.lead);
		setLead(editor, editor.lead - gone);
		count -= gone;
	} else if (at >= 0 && count < 0 && editor.top === 0 && editor.skip === 0) {
		const most = at > 0 ? editor.paneHeight - 1 : 1;
		const lead = editor.lead || 0;
		if (lead < most) {
			setLead(editor, Math.min(most, lead - count));
		} else {
			cross(editor, false);
		}
		return;
	} else if (
		at >= 0 &&
		count > 0 &&
		at + 1 < editor.seriesHere.length &&
		editor.top >= Folding.rowStart(editor, editor.last)
	) {
		cross(editor, true);
		return;
	}
	editor.top = Folding.moveRows(editor, editor.top, count);
	editor.skip = 0;
}
