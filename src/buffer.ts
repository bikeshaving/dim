// A buffer: some text, and all that's known of it whichever pane shows it:
// the file it came from, its history, its folds, its marks. The editor works
// on one buffer at a time, the one in hand, and reads that buffer's fields
// as its own.
import type {Edit} from "@b9g/revise/edit.js";
import {EditHistory} from "@b9g/revise/history.js";

import type {Range} from "./editor.ts";
import {Folds} from "./folds.ts";
import type {Anchor, Folded} from "./plugin.ts";
import {Syntax} from "./syntax.ts";
import {
	type LoggedEdit,
	movedOffset,
	offsetOf,
	type Pos,
	posAt,
} from "./text.ts";

// A fold level no file is deep enough to reach: every fold is open.
export const OPEN_ALL_LEVEL = 99;

// Counted from the clock, so that code loaded again over a running
// editor doesn't hand out numbers its buffers have already had.
let revisions = Date.now();

// A number no state of any buffer's text has had.
export function nextRevision(): number {
	return ++revisions;
}

// What a buffer holds for plugins: the lines they asked to have followed,
// each one's own notes, and their answers, kept until something changes.
export interface Ext {
	anchors: Array<WeakRef<Anchor>>;
	data: Record<string, Record<string, unknown>>;
	// How many logged edits were let go when the history started over.
	dropped: number;
	// What plugins last answered about this buffer, by the question.
	answers?: Record<
		string,
		{revision: number; generation: number; value: unknown}
	>;
}

// Where a buffer was being read when its pane went on to another.
export interface BufferPlace {
	cursor: Pos;
	top: number;
	left: number;
}

export class Buffer {
	// The number :ls shows and :b takes.
	number: number;
	// The file it's the text of, or the name it has as a page a plugin
	// made. A buffer with neither has no name.
	filename: string | undefined;
	page: string | undefined;
	// Whether it's a page laid out in columns, one row to a line: its lines
	// aren't wrapped and aren't numbered.
	tabular: boolean;
	// A page whoever reads it may write in, as well as its plugin.
	editable: boolean;
	// Where it was being read when its pane went on to another.
	place: BufferPlace | undefined;
	// The text, and how its file ends its lines.
	lines: string[];
	eol: boolean;
	dos: boolean;
	marks: Map<string, Pos>;
	// How the text reads as code, and which parts of it are folded away.
	filetype: string;
	parsed: Syntax;
	folds: Folds;
	foldmethod: "syntax" | "indent" | "manual";
	foldLines: string[] | undefined;
	foldsRevision: number;
	// The folds a plugin gave when they were last worked out.
	foldsGiven: Folded[] | undefined;
	lastFoldLevel: number;
	// The text's history. The version changes with each change, and is the
	// saved version while the text is as its file has it. The revision
	// changes whenever the lines do, for whatever is worked out from them.
	version: number;
	savedVersion: number;
	revisionCounter: number;
	// The steps undo takes, and every edit as it was made, from the text
	// the buffer began with.
	undoHistory: EditHistory;
	editLog: LoggedEdit[];
	initialText: string;
	// The change being made: the lines and cursor it began from, and the
	// edits grouped into one step of undo.
	stepBase: string[] | undefined;
	stepCursor: Pos;
	group: Edit | undefined;
	groupBefore: number;
	groupVersions: WeakMap<Edit, {before: number; after: number}>;
	changeOpen: boolean;
	// The next change is one step of undo with the one before it.
	joinUndo: boolean;
	// What plugins keep on the buffer.
	ext: Ext | undefined;

	constructor(number: number) {
		this.tabular = false;
		this.editable = false;
		this.place = undefined;
		this.lines = [""];
		this.eol = true;
		this.dos = false;
		this.marks = new Map<string, Pos>();
		this.filetype = "";
		this.parsed = new Syntax();
		this.folds = new Folds();
		this.foldmethod = "syntax";
		this.foldsRevision = 0;
		this.lastFoldLevel = OPEN_ALL_LEVEL;
		this.version = 0;
		this.savedVersion = 0;
		this.revisionCounter = nextRevision();
		this.undoHistory = new EditHistory();
		this.editLog = [];
		this.initialText = "";
		this.stepCursor = {line: 0, col: 0};
		this.groupBefore = 0;
		this.groupVersions = new WeakMap<Edit, {before: number; after: number}>();
		this.changeOpen = false;
		this.joinUndo = false;
		this.ext = undefined;
		this.number = number;
	}

	get last(): number {
		return this.lines.length - 1;
	}

	get modified(): boolean {
		return this.version !== this.savedVersion && this.page === undefined;
	}

	get untouched(): boolean {
		return (
			this.filename === undefined &&
			this.version === 0 &&
			this.lines.length === 1 &&
			this.lines[0] === ""
		);
	}

	get displayName(): string {
		return this.filename ??
			(this.page !== undefined ? `[${this.page}]` : "[No Name]");
	}

	text(): string {
		if (this.lines.length === 1 && this.lines[0] === "") {
			return "";
		}
		const newline = this.dos ? "\r\n" : "\n";
		return this.lines.join(newline) + (this.eol ? newline : "");
	}

	rangeText(range: Range): string {
		if (range.linewise) {
			return this.lines.slice(range.from, range.to + 1).join("\n");
		}
		const {start, end} = range;
		if (start.line === end.line) {
			return this.lines[start.line].slice(start.col, end.col);
		}
		return [
			this.lines[start.line].slice(start.col),
			...this.lines.slice(start.line + 1, end.line),
			this.lines[end.line].slice(0, end.col),
		].join("\n");
	}

	// Marks stay on their text as it is edited around them.
	moveMarks(edit: Edit, before: string[]): void {
		for (const [name, mark] of this.marks) {
			if (mark.line < before.length) {
				this.marks.set(
					name,
					posAt(this.lines, movedOffset(edit, offsetOf(before, mark))),
				);
			}
		}
		if (this.ext?.anchors.length) {
			this.ext.anchors = this.ext.anchors.filter((kept) => {
				const anchor = kept.deref();
				if (anchor && anchor.line < before.length) {
					anchor.line = posAt(
						this.lines,
						movedOffset(edit, offsetOf(before, {line: anchor.line, col: 0})),
					).line;
				}
				return anchor !== undefined;
			});
		}
	}

	getMark(name: string): Pos | undefined {
		const mark = this.marks.get(name === "`" ? "'" : name);
		if (!mark) {
			return undefined;
		}
		const line = Math.min(this.last, mark.line);
		return {
			line,
			col: Math.min(mark.col, Math.max(0, this.lines[line].length - 1)),
		};
	}
}
