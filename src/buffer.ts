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
	place: BufferPlace | undefined = undefined;
	lines: string[] = [""];
	filename: string | undefined;
	filetype = "";
	parsed = new Syntax();
	folds = new Folds();
	foldmethod: "syntax" | "indent" | "manual" = "syntax";
	foldLines: string[] | undefined;
	foldsRevision = 0;
	lastFoldLevel = OPEN_ALL_LEVEL;
	undoHistory = new EditHistory();
	editLog: LoggedEdit[] = [];
	initialText = "";
	stepBase: string[] | undefined;
	stepCursor: Pos = {line: 0, col: 0};
	group: Edit | undefined;
	groupBefore = 0;
	groupVersions = new WeakMap<Edit, {before: number; after: number}>();
	version = 0;
	savedVersion = 0;
	changeOpen = false;
	eol = true;
	dos = false;
	marks = new Map<string, Pos>();
	revisionCounter = nextRevision();
	ext: Ext | undefined = undefined;
	// The name of the buffer in hand, when it's a page a plugin made.
	page: string | undefined;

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
] as const;
