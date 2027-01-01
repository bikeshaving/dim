// What a plugin is, and what it's given.
//
// A plugin is a function that takes Dim and gives back what it adds: a
// plain object of commands, and of answers to the questions Dim asks as it
// draws. It keeps what it knows as plain data, on the buffer it's about or
// on Dim, and the answers read from there. Only commands, and the three
// things that can happen to a buffer, change that data.
//
//   export default (dim) => ({
//     commands: {
//       hello(arg) {
//         dim.say(`Hello, ${arg || "world"}`);
//       },
//     },
//     status: (buffer) => `${buffer.lines.length} lines`,
//   });
import type {Edit} from "@b9g/revise/edit.js";
import type {EditId, ReviewSpan} from "@b9g/revise/state.js";

// A row drawn between a buffer's lines. It's no part of the text, and the
// cursor never rests on it.
export interface Row {
	text: string;
	// Shown where a line's number would be.
	number?: number;
	// Deleted text is drawn as deleted lines are; a note as plain text.
	tone?: "deleted" | "note";
	// Parts of the text to show as a syntax group, such as "strong".
	marks?: Array<[group: string, from: number, to: number]>;
}

// The rows around one line of a buffer.
export interface Between {
	line: number;
	above?: Row[];
	below?: Row[];
}

// What the gutter shows beside a line: that it's new, that it changed, or
// that lines went from under it or from above it.
export type Sign = "add" | "change" | "delete" | "delete-above";

// Part of a line to show as a syntax group, such as "diff-add".
export type Mark = [line: number, group: string, from: number, to: number];

// Something to say about a place in a file, as a compiler would: the text
// is underlined, its line's number takes the colour, and the message shows
// while the cursor is on the line. With no end it's the one character.
export interface Note {
	line: number;
	col?: number;
	endLine?: number;
	endCol?: number;
	// An error unless said.
	severity?: "error" | "warning" | "info";
	message: string;
}

// Something to finish a word with. What goes into the text is the label
// unless said.
export interface Completion {
	label: string;
	insert?: string;
	detail?: string;
}

// A line of a buffer that stays with its text as the text around it
// changes.
export interface Anchor {
	line: number;
}

// Somewhere the cursor can be. With no path it's in the buffer in hand.
export interface Where {
	path?: string;
	line: number;
	col?: number;
}

// Lines a plugin folds away, from the line that still shows to the last
// one hidden. A bar stands for what's hidden while the fold is shut.
export interface Folded {
	from: number;
	to: number;
	// What the bar says, in place of how many lines it hides.
	label?: string;
	// The first line is a heading over the rest and is hidden with them,
	// so that the bar is all there is of the fold while it's shut. Enter
	// on the heading or the bar opens and shuts it, and h shuts it from
	// anywhere inside.
	whole?: boolean;
	// It starts open. Others start shut.
	open?: boolean;
	// Opened, it stays open: no fold key shuts it again, only being asked
	// for again does.
	once?: boolean;
}

// A place to go, for a list in the tree.
export interface Place {
	path: string;
	// A page to show when the place is chosen, in place of its file.
	page?: string;
	line?: number;
	col?: number;
	label?: string;
	detail?: string;
	// A folder the place is shown under, by its name, when the tree
	// doesn't hold the place: another worktree, say.
	root?: string;
}

// Something to choose, for a menu. Choosing it runs a command, as typed.
export interface Choice {
	label: string;
	detail?: string;
	run: string;
}

export interface Buffer {
	// The file's whole path, when the buffer has a file.
	readonly path: string | undefined;
	// The page's name, when the buffer is a page and not a file.
	readonly page: string | undefined;
	readonly filetype: string;
	readonly lines: readonly string[];
	// Whether the text differs from its file's.
	readonly modified: boolean;
	// How many changes the text has had. It only goes up.
	readonly version: number;
	text(): string;
	// Changes the text, as one step of undo.
	apply(edit: Edit): void;
	// What changed since the file opened or was last written: the text
	// then and now as one, in runs, each with the edits that made it. Text
	// typed and taken out again is there too.
	changes(since: "opened" | "written"): ReviewSpan[];
	// Takes back edits, whoever made them, as one step of undo.
	revert(ids: EditId[]): void;
	// Saves the text to the buffer's file.
	write(): void;
	// Every change since a version as one edit, or nothing when that's too
	// far back to know.
	since(version: number): Edit | undefined;
	// The version the text had at a time on the clock.
	at(time: number): number;
	// A line that follows its text from here on. Given the version an
	// answer was worked out against, the line is found where it is now.
	anchor(line: number, version?: number): Anchor;
	// The plugin's own notes on this buffer.
	data: Record<string, unknown>;
}

export interface Dim {
	buffers(): Buffer[];
	current(): Buffer;
	// The buffer of the pane the cursor came from, when it's still there.
	previous(): Buffer | undefined;
	cwd(): string;
	// Runs an ex command, as typed, or several, one to a line. Gives what
	// Dim said in answer, on its message line or over the buffer.
	run(command: string): {text: string; failed: boolean} | undefined;
	say(text: string): void;
	fail(text: string): void;
	// Shows longer text over the buffer, read as Markdown. No text takes
	// down what's there.
	show(text: string): void;
	// Where the cursor is.
	cursor(): {line: number; col: number};
	// Moves the cursor, as a jump, opening the place's file when it has one.
	go(where: Where): void;
	// Shows text in the window in hand as a page: a buffer with a name and
	// no file. Only its plugin can change its text; the cursor moves about
	// it and its keys work as anywhere. A page that's there
	// already takes the new text, and the cursor stays where it was unless
	// a line is given.
	// With no text the page keeps what it has, and one shown beside goes in
	// a pane of its own, leaving the cursor where it is.
	// A tabular page is columns, a row to a line: its lines aren't wrapped
	// or numbered.
	// A hidden page is made or changed without being shown.
	// An editable page can be typed in and changed like a file, though
	// it's never saved.
	page(name: string, text?: string, options?: {
		filetype?: string;
		line?: number;
		beside?: boolean;
		tabular?: boolean;
		hidden?: boolean;
		// The file the page is a version of. There % is that file, so
		// :e % goes to the file itself, at the line the cursor was on.
		of?: string;
		editable?: boolean;
		// One shown beside takes the cursor, to be written in.
		focus?: boolean;
	}): Buffer;
	// The buffer for a file, read from disk when none has it. It isn't shown.
	file(path: string): Buffer;
	// Shows a menu and gives which was chosen, or nothing when it's closed.
	ask(title: string, choices: string[]): Promise<number | undefined>;
	// Types keys, as a mapping would.
	feed(keys: string): void;
	// How many columns the pane in hand is across.
	width(): number;
	// Shows places in the tree, under the command that listed them. With
	// no places, a list the command made before is taken down. A
	// list that's kept stays when a place is chosen from it, and the files
	// it leaves out are called "more" unless another word is given.
	// A base list stands in for the tree until it's ended: another list
	// over it, or the tree hidden, leaves it to come back. q on it ends
	// it, and so does listing nothing under its command; closed is called
	// then.
	// A list that stays leaves the cursor where it is, out of the tree.
	list(command: string, places: Place[], options?: {
		keep?: boolean;
		stay?: boolean;
		others?: string;
		base?: boolean;
		closed?: () => void;
	}): void;
	// Shows a menu.
	pick(title: string, choices: Choice[]): void;
	// Runs a program to its end and gives what it printed. A program that
	// fails throws its complaint, with all it printed as the error's output.
	exec(program: string, args: string[], input?: string): Promise<string>;
	// Draws again, asking every plugin for its rows and status afresh. Dim
	// does this itself after a command, a change, an open or a save.
	redraw(): void;
	// The plugin's own notes.
	data: Record<string, unknown>;
}

export interface Plugged {
	// Ex commands by name, each given what followed the name, and the
	// lines it was typed for. One that returns a promise is waited for.
	commands?: Record<
		string,
		(
			arg: string,
			typed: {range?: [number, number]; bang: boolean},
		) => void | Promise<void>
	>;
	// Normal-mode keys, written as in a mapping. They're tried before
	// Dim's own, and one that changes the text can be repeated with a dot.
	// One that returns false leaves the key to Dim.
	keys?: Record<string, (count: number | undefined) => void | false>;
	// Keys for a selection, each given the first line selected and the
	// last. One that returns false leaves the key to Dim; any other ends
	// the selection.
	selected?: Record<string, (lines: [number, number]) => void | false>;
	// Keys that move the cursor, alone or after an operator. A place with
	// no column takes whole lines.
	motions?: Record<
		string,
		(
			buffer: Buffer,
			from: {line: number; col: number},
			count: number,
		) => Where | undefined
	>;
	// The rows to draw between a buffer's lines. Asked again only after
	// the text changes or a redraw is called for, so it needn't be quick.
	rows?(buffer: Buffer): Between[] | undefined;
	// Stretches of lines to fold away. The folds the code's shape gives
	// stay where they don't cross them. They're asked for as rows are.
	folds?(buffer: Buffer): Folded[] | undefined;
	// What the gutter shows beside each line, and parts of lines to show
	// as a syntax group. Both are asked as rows are.
	signs?(buffer: Buffer): Map<number, Sign> | undefined;
	marks?(buffer: Buffer): Mark[] | undefined;
	// A word or two for the buffer's status line.
	status?(buffer: Buffer): string | undefined;
	// What the status line calls the buffer, where it'd be its path.
	name?(buffer: Buffer): string | undefined;
	// Every note there is, by the whole path of the file it's on. They
	// show beside what a language server reports, and :errors lists them.
	notes?(): Map<string, Note[]> | undefined;
	// Words to offer for what's being typed before the cursor, beside
	// those a language server offers.
	complete?(buffer: Buffer, at: {
		line: number;
		col: number;
	}, typed: string): Completion[] |
		Promise<Completion[]> |
		undefined;
	// How a file's name is drawn in the tree.
	file?(path: string): "new" | "changed" | undefined;
	// What's outside Dim may have changed: the tree was read again, the
	// directory changed, or a file was loaded from disk.
	refresh?(): void;
	// Asked every few seconds while the tree shows, in case another
	// program has changed what's outside Dim.
	watch?(): void;
	changed?(buffer: Buffer, edit: Edit): void;
	opened?(buffer: Buffer): void;
	saved?(buffer: Buffer): void;
}

export type Plugin = (dim: Dim) => Plugged;
