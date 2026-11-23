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

// A line of a buffer that stays with its text as the text around it
// changes.
export interface Anchor {
	line: number;
}

// A place to go, for a list in the tree.
export interface Place {
	path: string;
	line?: number;
	col?: number;
	label?: string;
	detail?: string;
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
	readonly filetype: string;
	readonly lines: readonly string[];
	// How many changes the text has had. It only goes up.
	readonly version: number;
	text(): string;
	// Changes the text, as one step of undo.
	apply(edit: Edit): void;
	// Every change since a version as one edit, or nothing when that's too
	// far back to know.
	since(version: number): Edit | undefined;
	// A line that follows its text from here on. Given the version an
	// answer was worked out against, the line is found where it is now.
	anchor(line: number, version?: number): Anchor;
	// The plugin's own notes on this buffer.
	data: Record<string, unknown>;
}

export interface Dim {
	buffers(): Buffer[];
	current(): Buffer;
	cwd(): string;
	// Runs an ex command, as typed.
	run(command: string): void;
	say(text: string): void;
	fail(text: string): void;
	// Shows places in the tree, under the command that listed them.
	list(command: string, places: Place[]): void;
	// Shows a menu.
	pick(title: string, choices: Choice[]): void;
	// Runs a program to its end and gives what it printed. A program that
	// fails throws its complaint.
	exec(program: string, args: string[], input?: string): Promise<string>;
	// Draws again, asking every plugin for its rows and status afresh. Dim
	// does this itself after a command, a change, an open or a save.
	redraw(): void;
	// The plugin's own notes, which outlive a reload of its code.
	data: Record<string, unknown>;
}

export interface Plugged {
	// Ex commands by name. One that returns a promise is waited for.
	commands?: Record<string, (arg: string) => void | Promise<void>>;
	// The rows to draw between a buffer's lines. Asked again only after
	// the text changes or a redraw is called for, so it needn't be quick.
	rows?(buffer: Buffer): Between[] | undefined;
	// A word or two for the buffer's status line.
	status?(buffer: Buffer): string | undefined;
	changed?(buffer: Buffer, edit: Edit): void;
	opened?(buffer: Buffer): void;
	saved?(buffer: Buffer): void;
}

export type Plugin = (dim: Dim) => Plugged;
