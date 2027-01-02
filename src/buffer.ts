// A buffer: some text, and all that's known of it whichever pane shows it:
// the file it came from, its history, its folds, its marks. The editor works
// on one buffer at a time, the one in hand, and reads that buffer's fields
// as its own.
import {isAbsolute, relative, resolve} from "node:path";

import type {Edit} from "@b9g/revise/edit.js";
import {
	EditableState,
	type EditId,
	type ReviewSpan,
	type StateVersion,
} from "@b9g/revise/state.js";

import type {Range} from "./editor.ts";
import {Folds} from "./folds.ts";
import type {Glow} from "./follow.ts";
import type {Diagnostic} from "./lsp.ts";
import type {Anchor, Folded} from "./plugin.ts";
import {Syntax} from "./syntax.ts";
import {
	editTouches,
	lineEdit,
	type LoggedEdit,
	movedOffset,
	offsetAt,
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

// The same for versions, which a buffer goes back to when a change is
// undone.
let versions = Date.now();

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
	// The file it's the text of, by its whole path, or the name it has as
	// a page a plugin made. A buffer with neither has no name.
	path: string | undefined;
	page: string | undefined;
	// The directory its file's name is read from, and shown from.
	cwd: () => string;
	// Whether it's a page laid out in columns, one row to a line: its lines
	// aren't wrapped and aren't numbered.
	tabular: boolean;
	// A page whoever reads it may write in, as well as its plugin.
	editable: boolean;
	// Vim's 'modifiable' and 'readonly': whether the text can be changed,
	// and whether :w needs a ! to write it over its file.
	modifiable: boolean;
	readonly: boolean;
	// Whether its wrapped lines break at blanks, once :set has said for it:
	// till then writing does and code goes by 'linebreak'.
	linebreak: boolean | undefined;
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
	// The stretches of a plugin's folds that were open when they were last
	// there. What's been opened isn't shut again when they come back.
	foldsOpened: Array<{from: number; to: number}> | undefined;
	// The lines where a plugin's fold was cut in two, to show a part of it.
	foldSplits: number[] | undefined;
	lastFoldLevel: number;
	// The text's history. The version changes with each change, and is the
	// saved version while the text is as its file has it. The revision
	// changes whenever the lines do, for whatever is worked out from them.
	version: number;
	savedVersion: number;
	revisionCounter: number;
	// The text with the steps undo takes, and every edit as it was made,
	// from the text the buffer began with.
	doc: EditableState;
	editLog: LoggedEdit[];
	// The text as last read from its file or written to it, and the
	// document's versions as the file opened and as it was last written,
	// when they're known.
	savedText: string;
	openedVersion: StateVersion | undefined;
	writtenVersion: StateVersion | undefined;
	// The change being made: the lines and cursor it began from, and the
	// edits grouped into one step of undo.
	stepBase: string[] | undefined;
	stepCursor: Pos;
	group: Edit | undefined;
	groupBefore: number;
	groupVersions: Map<string, {before: number; after: number}>;
	changeOpen: boolean;
	// The next change is one step of undo with the one before it.
	joinUndo: boolean;
	// What plugins keep on the buffer.
	ext: Ext | undefined;
	// The file a page is a version of, by its whole path: what % stands
	// for there.
	of: string | undefined;
	// Lines that came from outside Dim, which glow a while and fade: from
	// a line, how many, and until when.
	arrived: Glow[];
	// What the language server last said of it, which stays on its text
	// as the text is edited until it says again.
	notes: Diagnostic[] | undefined;

	constructor(number: number, cwd: () => string = () => "/") {
		this.cwd = cwd;
		this.tabular = false;
		this.editable = false;
		this.modifiable = true;
		this.readonly = false;
		this.linebreak = undefined;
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
		this.doc = new EditableState();
		this.editLog = [];
		this.savedText = "";
		this.openedVersion = undefined;
		this.writtenVersion = undefined;
		this.stepCursor = {line: 0, col: 0};
		this.groupBefore = 0;
		this.groupVersions = new Map();
		this.changeOpen = false;
		this.joinUndo = false;
		this.ext = undefined;
		this.of = undefined;
		this.arrived = [];
		this.notes = undefined;
		this.number = number;
	}

	// The file's name as it's shown, and as the host is asked for it: from
	// the working directory when the file is inside it, and whole when it
	// isn't. A name given is read from the working directory.
	get filename(): string | undefined {
		if (this.path === undefined) {
			return undefined;
		}
		const near = relative(this.cwd(), this.path);
		return near && !near.startsWith("..") && !isAbsolute(near)
			? near
			: this.path;
	}

	set filename(name: string | undefined) {
		this.path = name === undefined ? undefined : resolve(this.cwd(), name);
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

	// Gives the buffer new text, as its file has it: the text is unchanged
	// from here, and its history starts over.
	load(content: string): void {
		this.dos = content.includes("\r\n") && !/(^|[^\r])\n/.test(content);
		if (this.dos) {
			content = content.replaceAll("\r\n", "\n");
		}
		this.eol = content.endsWith("\n");
		if (this.eol) {
			content = content.slice(0, -1);
		}
		this.lines = content.split("\n");
		this.version = ++versions;
		this.revisionCounter = nextRevision();
		this.lastFoldLevel = OPEN_ALL_LEVEL;
		this.folds.set([]);
		this.foldLines = undefined;
		this.foldsGiven = undefined;
		if (this.ext) {
			this.ext.dropped += this.editLog.length;
		}
		this.savedText = this.lines.join("\n");
		this.doc = new EditableState({value: this.savedText});
		this.openedVersion = this.doc.version;
		this.writtenVersion = this.doc.version;
		this.editLog = [];
		this.stepBase = undefined;
		this.group = undefined;
		this.changeOpen = false;
		this.savedVersion = this.version;
	}

	// Takes up changes an earlier run had not saved: their text, and the
	// history that goes back to the file.
	restore(doc: EditableState): void {
		this.doc = doc;
		this.openedVersion = undefined;
		this.writtenVersion = undefined;
		this.lines = doc.value.split("\n");
		this.version = ++versions;
		this.revisionCounter = nextRevision();
	}

	// The lines are about to be changed, with the cursor where it is. They
	// are kept to work the edit out from, and a step of undo begins unless
	// one is under way: whether one began is the answer.
	change(cursor: Pos): boolean {
		this.revisionCounter = nextRevision();
		if (!this.stepBase) {
			this.stepBase = this.lines.slice();
			this.stepCursor = {...cursor};
		}
		if (this.changeOpen) {
			return false;
		}
		this.changeOpen = true;
		this.groupBefore = this.version;
		this.version = ++versions;
		this.marks.set(".", {...cursor});
		return true;
	}

	// Works out the edit the lines have had since they were last looked
	// at, and adds it to the step of undo under way.
	commitStep(): Edit | undefined {
		const base = this.stepBase;
		if (!base) {
			return undefined;
		}
		this.stepBase = undefined;
		const edit = lineEdit(base, this.lines, this.stepCursor);
		if (!edit) {
			return undefined;
		}
		this.editLog.push({time: Date.now(), edit});
		this.moveMarks(edit, base);
		this.group = this.group ? this.group.compose(edit) : edit;
		return edit;
	}

	// Ends the step of undo under way. Gives the edit that was still to
	// be worked out, when there was one.
	closeChange(): Edit | undefined {
		const edit = this.commitStep();
		if (!this.changeOpen) {
			return edit;
		}
		this.changeOpen = false;
		const group = this.group;
		this.group = undefined;
		if (
			!group ||
			group.operations().every((operation) => operation.type === "retain")
		) {
			this.version = this.groupBefore;
			return edit;
		}
		// A step is ended when the next begins, so that after :undojoin the
		// change can go into the one before it.
		const joined = this.joinUndo ? this.doc.undoStep : undefined;
		this.joinUndo = false;
		if (joined === undefined) {
			this.doc.checkpoint();
		}
		this.doc.applyEdit(group, {join: joined !== undefined});
		const step = this.doc.undoStep;
		if (step !== undefined) {
			this.groupVersions.set(step, {
				before:
					(joined === undefined
						? undefined
						: this.groupVersions.get(joined)?.before) ?? this.groupBefore,
				after: this.version,
			});
		}
		return edit;
	}

	// Takes back the last step of undo, and gives the edit that did it.
	undo(): Edit | undefined {
		const inverse = this.doc.undo();
		if (!inverse) {
			return undefined;
		}
		const original = this.doc.redoStep;
		this.took(inverse);
		this.version = this.cameTo(
			original === undefined
				? undefined
				: this.groupVersions.get(original)?.before,
		);
		return inverse;
	}

	// Makes again the step last taken back.
	redo(): Edit | undefined {
		const edit = this.doc.redo();
		if (!edit) {
			return undefined;
		}
		const step = this.doc.undoStep;
		this.took(edit);
		this.version = this.cameTo(
			step === undefined ? undefined : this.groupVersions.get(step)?.after,
		);
		return edit;
	}

	// Changes the text by an edit from outside, as a file's own changes on
	// disk: undo passes over it, and takes back only what was done here.
	applyEdit(edit: Edit): void {
		this.doc.applyEdit(edit, {history: false});
		this.took(edit);
		this.version = ++versions;
		// The text undo comes back to now has the edit in it, so it isn't
		// any version the buffer has had.
		this.groupVersions.clear();
	}

	// The version undo or redo came to, unless the text is as it was
	// saved, when it's the saved one.
	cameTo(version: number | undefined): number {
		return this.doc.value === this.savedText
			? this.savedVersion
			: version ?? ++versions;
	}

	// What changed since the file opened or was last written: the text
	// then and now as one, in runs, each with the edits that made it. Text
	// typed and taken out again is there too.
	changes(since: "opened" | "written"): ReviewSpan[] {
		return this.doc.review()
			.compare(
				since === "opened" ? this.openedVersion : this.writtenVersion,
				undefined,
				{gone: true},
			);
	}

	// Takes back edits, whoever made them, as one step of undo.
	revert(ids: EditId[]): Edit | undefined {
		const edit = this.doc.revert(ids);
		if (!edit) {
			return undefined;
		}
		this.took(edit);
		this.version = ++versions;
		return edit;
	}

	// The lines take an edit the document has had.
	took(edit: Edit): void {
		this.revisionCounter = nextRevision();
		const before = this.lines;
		this.lines = this.doc.value.split("\n");
		this.moveMarks(edit, before);
		this.editLog.push({time: Date.now(), edit});
	}

	// Where an edit's first change is, in the text as it now stands.
	editStart(edit: Edit): Pos | undefined {
		const first = edit
			.operations()
			.find((operation) => operation.type !== "retain");
		if (!first) {
			return undefined;
		}
		let offset = first.start;
		let line = 0;
		while (line < this.lines.length - 1 && offset > this.lines[line].length) {
			offset -= this.lines[line].length + 1;
			line++;
		}
		return {line, col: offset};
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
					posAt(this.lines, movedOffset(edit, offsetAt(before, mark))),
				);
			}
		}
		for (const glow of this.arrived) {
			if (glow.line < before.length) {
				glow.line = posAt(
					this.lines,
					movedOffset(edit, offsetAt(before, {line: glow.line, col: 0})),
				).line;
			}
		}
		if (this.notes?.length) {
			// One whose text is changed goes: what it said was of the text
			// before, and the server says again of the new.
			const gone = new Set<Diagnostic>();
			for (const note of this.notes) {
				const from = offsetAt(before, {line: note.line, col: note.col});
				const to = offsetAt(before, {line: note.endLine, col: note.endCol});
				if (editTouches(edit, from, to)) {
					gone.add(note);
					continue;
				}
				const start = posAt(this.lines, movedOffset(edit, from));
				const end = posAt(this.lines, movedOffset(edit, to));
				note.line = start.line;
				note.col = start.col;
				note.endLine = end.line;
				note.endCol = end.col;
			}
			if (gone.size) {
				const kept = this.notes.filter((note) => !gone.has(note));
				this.notes.splice(0, this.notes.length, ...kept);
			}
		}
		if (this.ext?.anchors.length) {
			this.ext.anchors = this.ext.anchors.filter((kept) => {
				const anchor = kept.deref();
				if (anchor && anchor.line < before.length) {
					anchor.line = posAt(
						this.lines,
						movedOffset(edit, offsetAt(before, {line: anchor.line, col: 0})),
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
