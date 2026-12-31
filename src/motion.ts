// Folds opening and shutting, and the view jumping, drawn over a moment:
// the screen goes from what it showed to what it shows now. Only what's
// drawn moves. The editor is where it's going from the first, so a key
// pressed meanwhile acts on that, and the motion goes on from where the
// screen is to wherever that key took it.
import type {Editor} from "./editor.ts";
import * as Folding from "./folding.ts";
import {kept} from "./folds.ts";
import * as Screen from "./screen.ts";
import type {ScreenRow} from "./text.ts";

// How long a motion takes, in milliseconds.
export const MOTION_TIME = 150;

// How stiff the spring the view moves on is, per millisecond. It's
// critically damped, so it comes to rest without going past: a half page
// in about 110ms, two pages in about 170.
const SPRING = 7 / MOTION_TIME;

// A fold opening or shutting: the line its bar is on, its last line, and
// when it started.
interface Turning {
	marker: number;
	to: number;
	open: boolean;
	at: number;
}

interface Shift {
	from: number;
	at: number;
}

// What a pane last drew, and what's moving in it.
export interface Motion {
	buffer: object;
	top: number;
	skip: number;
	height: number;
	revision: number;
	// Each shut fold, as from, to and the line of its bar.
	closed: Array<[number, number, number]>;
	// How many rows from where it's going the view set off, and when.
	shift: Shift | undefined;
	// When the view last moved, drawn moving or not.
	moved: number;
	turning: Turning[];
}

function ease(time: number): number {
	return 1 - (1 - Math.min(1, Math.max(0, time))) ** 3;
}

// Where the view is on its spring, set off from rest, and how fast it's
// going.
function spring(
	shift: Shift | undefined,
	now: number,
): {by: number; speed: number} {
	if (!shift) {
		return {by: 0, speed: 0};
	}
	const time = SPRING * (now - shift.at);
	const decay = Math.exp(-time);
	return {
		by: shift.from * (1 + time) * decay,
		speed: -SPRING * shift.from * time * decay,
	};
}

// Whether the view has come to rest: less than half a row out, and too
// slow to go another.
function still(shift: Shift, now: number): boolean {
	const {by, speed} = spring(shift, now);
	return Math.abs(by) < 0.5 && Math.abs(speed) * 16 < 0.5;
}

// The top of the view a number of rows from another.
function shifted(
	editor: Editor,
	top: number,
	skip: number,
	rows: number,
): {top: number; skip: number} {
	const {buffer} = editor;
	let line = top;
	let part = skip + rows;
	while (part < 0 && line > 0) {
		line = Folding.rowStart(buffer, line - 1);
		part += Screen.lineHeight(editor, line);
	}
	part = Math.max(0, part);
	while (
		part >= Screen.lineHeight(editor, line) &&
		Folding.nextRow(buffer, line) <= buffer.last
	) {
		part -= Screen.lineHeight(editor, line);
		line = Folding.nextRow(buffer, line);
	}
	return {top: line, skip: part};
}

// The rows a pane draws now, and what it's left drawing after.
export function frame(
	editor: Editor,
	last: Motion | undefined,
	now: number,
): {rows: ScreenRow[]; motion: Motion; moving: boolean} {
	const {buffer, window} = editor;
	const closed = buffer.folds.closed.map((fold): [number, number, number] => [
		fold.from,
		fold.to,
		fold.from + kept(fold),
	]);
	const same =
		editor.options.animate &&
		last !== undefined &&
		last.buffer === buffer &&
		last.height === window.height &&
		last.revision === buffer.revisionCounter;
	const turning = same
		? last.turning.filter((each) => now - each.at < MOTION_TIME)
		: [];
	let shift = same && last.shift && !still(last.shift, now)
		? last.shift
		: undefined;
	let moved = same ? last.moved : -Infinity;
	if (same) {
		const key = ([from, to]: [number, number, number]): string =>
			`${from}:${to}`;
		const was = new Set(last.closed.map(key));
		const is = new Set(closed.map(key));
		const turned = [
			...last.closed
				.filter((each) => !is.has(key(each)))
				.map(([, to, marker]) => ({marker, to, open: true, at: now})),
			...closed
				.filter((each) => !was.has(key(each)))
				.map(([, to, marker]) => ({marker, to, open: false, at: now})),
		];
		if (turned.length) {
			turning.push(...turned);
			shift = undefined;
		} else if (last.top !== window.top || last.skip !== window.skip) {
			// Far off, it's drawn from nearer by.
			const far = 2 * window.height;
			const lines = window.top - last.top;
			const rows = Math.abs(lines) > 4 * far
				? Math.sign(lines) * far
				: Screen.rowsBetween(editor, last.top, window.top) -
					last.skip +
					window.skip;
			// A key pressed again soon after, as one held down repeats,
			// takes it straight there: drawn on the way, each press would
			// cost frames that keys are waiting on. Once the keys stop,
			// the next sets off again.
			const from = Math.max(-far, Math.min(far, -rows));
			const again = shift !== undefined || now - moved < MOTION_TIME;
			shift = !again && Math.abs(from) > 1 ? {from, at: now} : undefined;
			moved = now;
		}
	}
	const by = Math.round(spring(shift, now).by);
	const start = by
		? shifted(editor, window.top, window.skip, by)
		: {top: window.top, skip: window.skip};
	const reshape: Screen.Reshape | undefined = turning.length
		? (line) => {
			const each = turning.find((one) => one.marker === line);
			if (!each) {
				return undefined;
			}
			const done = ease((now - each.at) / MOTION_TIME);
			const size = Math.min(each.to - each.marker + 1, window.height);
			const shut = buffer.folds.closedAt(line);
			if (each.open) {
				if (shut) {
					return undefined;
				}
				// What it holds comes into view from the top.
				const lines: number[] = [];
				const shown = Math.max(1, Math.ceil(size * done));
				for (let at = line;
					at <= each.to && lines.length < shown;
					at = Folding.nextRow(buffer, at)) {
					lines.push(at);
				}
				return {lines, next: each.to + 1};
			}
			if (!shut || shut.to !== each.to) {
				return undefined;
			}
			// What it held goes up under its bar.
			const left = Math.round((size - 1) * (1 - done));
			return {
				lines: Array.from({length: left + 1}, (_, index) => line + index),
				next: Folding.nextRow(buffer, line),
			};
		}
		: undefined;
	return {
		rows: Screen.screenRows(editor, start.top, start.skip, reshape),
		motion: {
			buffer,
			top: window.top,
			skip: window.skip,
			height: window.height,
			revision: buffer.revisionCounter,
			closed,
			shift,
			moved,
			turning,
		},
		moving: shift !== undefined || turning.length > 0,
	};
}
