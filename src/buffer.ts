// A buffer: some text, and all that's known of it whichever pane shows it:
// the file it came from, its history, its folds, its marks. The editor works
// on one buffer at a time, the one in hand, and reads that buffer's fields
// as its own.
import type {Edit} from "@b9g/revise/edit.js";
import {EditHistory} from "@b9g/revise/history.js";

import {Folds} from "./folds.ts";
import type {Anchor} from "./plugin.ts";
import {Syntax} from "./syntax.ts";
import type {LoggedEdit, Pos} from "./text.ts";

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
	answers?: Record<string, {revision: number; generation: number; value: unknown}>;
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
	tabular = false;
	// Where it was being read when its pane went on to another.
	place: BufferPlace | undefined = undefined;

	// The text, and how its file ends its lines.
	lines: string[] = [""];
	eol = true;
	dos = false;
	marks = new Map<string, Pos>();

	// How the text reads as code, and which parts of it are folded away.
	filetype = "";
	parsed = new Syntax();
	folds = new Folds();
	foldmethod: "syntax" | "indent" | "manual" = "syntax";
	foldLines: string[] | undefined;
	foldsRevision = 0;
	// The folds a plugin gave when they were last worked out.
	foldsGiven: Array<[number, number, string?, boolean?]> | undefined;
	lastFoldLevel = OPEN_ALL_LEVEL;

	// The text's history. The version changes with each change, and is the
	// saved version while the text is as its file has it. The revision
	// changes whenever the lines do, for whatever is worked out from them.
	version = 0;
	savedVersion = 0;
	revisionCounter = nextRevision();
	// The steps undo takes, and every edit as it was made, from the text
	// the buffer began with.
	undoHistory = new EditHistory();
	editLog: LoggedEdit[] = [];
	initialText = "";
	// The change being made: the lines and cursor it began from, and the
	// edits grouped into one step of undo.
	stepBase: string[] | undefined;
	stepCursor: Pos = {line: 0, col: 0};
	group: Edit | undefined;
	groupBefore = 0;
	groupVersions = new WeakMap<Edit, {before: number; after: number}>();
	changeOpen = false;

	// What plugins keep on the buffer.
	ext: Ext | undefined = undefined;

	constructor(number: number) {
		this.number = number;
	}
}

// The fields the editor reads as its own.
export const BUFFER_FIELDS = [
	"lines",
	"filename",
	"filetype",
	"parsed",
	"folds",
	"foldmethod",
	"foldLines",
	"foldsRevision",
	"foldsGiven",
	"lastFoldLevel",
	"undoHistory",
	"editLog",
	"initialText",
	"stepBase",
	"stepCursor",
	"group",
	"groupBefore",
	"groupVersions",
	"version",
	"savedVersion",
	"changeOpen",
	"eol",
	"dos",
	"marks",
	"revisionCounter",
	"ext",
	"page",
	"tabular",
] as const;
