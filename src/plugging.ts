// Where plugins meet the editor: taking them on, asking each what it has
// to add and keeping the answers until something changes, and the Dim and
// the buffers a plugin is given to work with. What a plugin is, is in
// plugin.ts.
import {resolve} from "node:path";
import {Script} from "node:vm";

import {Edit} from "@b9g/revise/edit.js";

import type {Buffer, Ext} from "./buffer.ts";
import * as Buffers from "./buffers.ts";
import * as Commands from "./commands.ts";
import {
	type Bound,
	type Editor,
	type KeyReader,
	type Message,
	NO_MARKS,
	OWN_COMMANDS,
	parseKeys,
	TREE,
} from "./editor.ts";
import {own as ownCommands, commands as vimCommands} from "./ex.ts";
import * as Folding from "./folding.ts";
import type {
	Dim,
	Mark,
	Plugged,
	Plugin,
	Buffer as PluginBuffer,
	Sign,
} from "./plugin.ts";
import * as Screen from "./screen.ts";
import * as Sidebar from "./sidebar.ts";
import {movedOffset, offsetAt, posAt} from "./text.ts";
import * as Windows from "./windows.ts";

export interface PluginState {
	// Whether a plugin is changing the text, as it may even on a page.
	writing: boolean;
	pickerClosed: (() => void) | undefined;
	// Plugins: what each added, the keys they bind, and what they last answered.
	plugged: Array<{name: string; plugged: Plugged}>;
	bound: Bound[];
	data: Record<string, Record<string, unknown>>;
	// Goes up whenever a plugin's answers may have changed.
	generation: number;
	telling: boolean;
}

// Takes these plugins, by name, in place of any it had. Each is a
// function that's given Dim and gives back what it adds. What went
// wrong with any of them is given back.
export function plug(
	editor: Editor,
	plugins: Record<string, Plugin>,
): string[] {
	const wrong: string[] = [];
	editor.plugins.plugged = [];
	for (const [name, plugin] of Object.entries(plugins)) {
		let made: Plugged;
		try {
			made = plugin(dimFor(editor, name));
		} catch (error) {
			wrong.push(
				`${name}: ${error instanceof Error ? error.message : String(error)}`,
			);
			continue;
		}
		const commands = {...made.commands};
		for (const command of Object.keys(commands)) {
			if (
				OWN_COMMANDS.includes(command) ||
				Object.hasOwn(ownCommands, command) ||
				Object.hasOwn(vimCommands, command)
			) {
				wrong.push(`${name}: :${command} is Dim's own, and stays so`);
				delete commands[command];
			}
		}
		editor.plugins.plugged.push({name, plugged: {...made, commands}});
	}
	editor.plugins.bound = editor.plugins.plugged.flatMap(({name, plugged}) => [
		...Object.entries(plugged.keys ?? {})
			.map(([keys, run]): Bound => ({keys: parseKeys(keys), from: name, run})),
		...Object.entries(plugged.selected ?? {})
			.map(([
				keys,
				over,
			]): Bound => ({keys: parseKeys(keys), from: name, over})),
		...Object.entries(plugged.motions ?? {})
			.map(([
				keys,
				move,
			]): Bound => ({keys: parseKeys(keys), from: name, move})),
	]);
	editor.plugins.generation++;
	if (wrong.length) {
		editor.error(wrong[0]);
	}
	return wrong;
}

// A plugin that throws says so, and isn't asked that question again.
// What a plugin is asked runs through here, so that one stuck in a loop
// is stopped, where it would hang Dim. The script runs in Dim's own
// context, so what goes in and comes out is untouched.
const TIMED = new Script("globalThis[Symbol.for('dim.timed')]()");

export function ask<T>(
	editor: Editor,
	name: string,
	what: Exclude<keyof Plugged, "commands" | "keys" | "motions"> | undefined,
	run: () => T,
): T | undefined {
	// Commands and keys change the text, and one stopped halfway would
	// leave it half changed, so only what answers or hears is timed.
	const limit = what === undefined ? 0 : editor.options.redrawtime;
	try {
		if (limit <= 0) {
			return run();
		}
		(globalThis as Record<symbol, unknown>)[Symbol.for("dim.timed")] = run;
		return TIMED.runInThisContext({timeout: limit}) as T;
	} catch (error) {
		const from = editor.plugins.plugged.find((each) => each.name === name);
		if (from && what) {
			delete from.plugged[what];
		}
		const stuck =
			(error as {code?: string} | undefined)?.code ===
			"ERR_SCRIPT_EXECUTION_TIMEOUT";
		editor.error(
			stuck
				? `${name}: ${what} took more than ${limit}ms ('redrawtime'), so it's left out`
				: `${name}: ${error instanceof Error ? error.message : String(error)}`,
		);
		return undefined;
	}
}

// Lets plugins know of something that happened to the buffer in hand.
export function tell(
	editor: Editor,
	what: "changed" | "opened" | "saved" | "refresh" | "watch",
	edit?: Edit,
): void {
	if (
		editor.plugins.telling ||
		!editor.plugins.plugged.some(({plugged}) => plugged[what])
	) {
		return;
	}
	editor.plugins.telling = true;
	try {
		const record = editor.buffer;
		for (const {name, plugged} of editor.plugins.plugged) {
			ask(editor,
				name,
				what,
				() => plugged[what]?.(pluginBuffer(editor, record, name), edit as Edit),
			);
		}
	} finally {
		editor.plugins.telling = false;
	}
	editor.plugins.generation++;
}

export function pluginCommand(
	editor: Editor,
	name: string,
	arg: string,
	typed: {range?: [number, number]; bang: boolean},
): boolean {
	// The capitalised spellings Dim's commands had still work.
	const has = (each: string) =>
		editor.plugins.plugged.find(
			({plugged}) => plugged.commands && Object.hasOwn(plugged.commands, each),
		);
	const from = has(name) ?? has((name = name.toLowerCase()));
	if (!from) {
		return false;
	}
	const settle = (): void => {
		editor.plugins.generation++;
		editor.host.redraw?.();
	};
	const done = held(editor, () =>
		ask(editor,
			from.name,
			undefined,
			() => from.plugged.commands?.[name](arg.trim(), typed),
		));
	if (done instanceof Promise) {
		done.then(settle, (error: unknown) => {
			editor.error(
				`${from.name}: ${error instanceof Error ? error.message : String(error)}`,
			);
			settle();
		});
	}
	return true;
}

// Runs something of a plugin's that may change the rows it draws. Rows
// coming or going above the cursor would move its line; the view
// scrolls by as much, so the line stays on the row it had.
export function held<T>(editor: Editor, run: () => T): T {
	const record = editor.buffer;
	const {line, col} = editor.window.cursor;
	const want = Screen.cursorRow(editor);
	const done = run();
	editor.plugins.generation++;
	if (
		record !== editor.buffer ||
		line !== editor.window.cursor.line ||
		col !== editor.window.cursor.col ||
		Screen.cursorRow(editor) === want
	) {
		return done;
	}
	let top = Folding.rowStart(editor.buffer, line);
	let rows = Screen.rowIn(editor, line, col);
	while (top > 0 && rows < want) {
		top = Folding.rowStart(editor.buffer, top - 1);
		rows += Screen.lineHeight(editor, top);
	}
	editor.window.top = top;
	editor.window.skip = Math.max(0, rows - want);
	return done;
}

// Reads on while the keys so far could be the start of one a plugin
// binds.
// Reads keys while they may be some plugin's, of the kinds that can be
// used here: after an operator, only a motion.
export function boundKeys(
	editor: Editor,
	key: string,
	k: KeyReader,
	usable: (bound: Bound) => boolean = () => true,
): string[] {
	const start = k.i;
	const keys = [key];
	const bound = editor.plugins.bound.filter(usable);
	const begins = (each: Bound, length: number): boolean =>
		keys.slice(0, length).every((typed, i) => typed === each.keys[i]);
	while (
		!editor.keys.own &&
		bound.some(
			(each) => each.keys.length > keys.length && begins(each, keys.length),
		)
	) {
		keys.push(k.next());
	}
	// The keys read ahead that no plugin's keys turned out to be are given
	// back, to be read as Dim's own: d of do isn't d of d]c.
	while (
		keys.length > 1 &&
		!bound.some(
			(each) => each.keys.length === keys.length && begins(each, keys.length),
		)
	) {
		keys.pop();
	}
	k.i = start + keys.length - 1;
	return keys;
}

// What plugins last answered about the buffer in hand, while its text
// and what they know are as they were.
export function answered<T>(editor: Editor, what: string): T | undefined {
	editor.commitStep();
	const had = extra(editor.buffer).answers?.[what];
	return had &&
		had.revision === editor.buffer.revisionCounter &&
		had.generation === editor.plugins.generation
		? (had.value as T)
		: undefined;
}

export function answer<T>(editor: Editor, what: string, value: T): T {
	(extra(editor.buffer).answers ??= {})[what] = {
		revision: editor.buffer.revisionCounter,
		generation: editor.plugins.generation,
		value,
	};
	return value;
}

// Every plugin's answer to one question about the buffer in hand.
export function gather<T>(
	editor: Editor,
	what: "rows" | "folds" | "signs" | "marks" | "status" | "name",
): T[] {
	const record = editor.buffer;
	const all: T[] = [];
	for (const {name, plugged} of editor.plugins.plugged) {
		const said =
			plugged[what] && ask(editor,
				name,
				what,
				() => plugged[what]?.(pluginBuffer(editor, record, name)),
			);
		if (said) {
			all.push(said as T);
		}
	}
	return all;
}

// What the gutter shows beside a line.
export function sign(editor: Editor, line: number): Sign | undefined {
	if (!editor.plugins.plugged.some(({plugged}) => plugged.signs)) {
		return undefined;
	}
	const signs =
		answered<Map<number, Sign>>(editor, "signs") ??
		answer(
			editor,
			"signs",
			new Map(
				gather<Map<number, Sign>>(editor, "signs")
					.reverse()
					.flatMap((each) => [...each]),
			),
		);
	return signs.get(line);
}

// The parts of a line that plugins show as a syntax group.
export function marksOn(
	editor: Editor,
	line: number,
): Array<[group: string, from: number, to: number]> {
	if (editor.window.id === TREE) {
		return Sidebar.treeMarks(editor, line);
	}
	if (!editor.plugins.plugged.some(({plugged}) => plugged.marks)) {
		return NO_MARKS;
	}
	let marks = answered<Map<number, Array<[string, number, number]>>>(
		editor,
		"marks",
	);
	if (!marks) {
		marks = answer(editor, "marks", new Map());
		for (const [
			at,
			group,
			from,
			to,
		] of gather<Mark[]>(editor, "marks").flat()) {
			marks.set(at, [...(marks.get(at) ?? []), [group, from, to]]);
		}
	}
	return marks.get(line) ?? NO_MARKS;
}

// How a file's name is drawn in the tree.
export function fileTone(
	editor: Editor,
	path: string,
): "new" | "changed" | undefined {
	for (const {name, plugged} of editor.plugins.plugged) {
		const tone =
			plugged.file && ask(editor, name, "file", () => plugged.file?.(path));
		if (tone) {
			return tone;
		}
	}
	return undefined;
}

// What plugins add to a buffer's status line.
export function pluginStatus(editor: Editor): string {
	if (!editor.plugins.plugged.some(({plugged}) => plugged.status)) {
		return "";
	}
	return answered<string>(editor, "status") ??
		answer(editor, "status", gather<string>(editor, "status").join("  "));
}

// What a plugin calls the buffer in hand, if one does.
export function pluginName(editor: Editor): string {
	if (!editor.plugins.plugged.some(({plugged}) => plugged.name)) {
		return "";
	}
	return answered<string>(editor, "name") ??
		answer(editor, "name", gather<string>(editor, "name")[0] ?? "");
}

export function extra(buffer: Buffer): Ext {
	return (buffer.ext ??= {anchors: [], data: {}, dropped: 0});
}

// How many edits this buffer's text has had.
export function logged(editor: Editor): number {
	editor.commitStep();
	return extra(editor.buffer).dropped + editor.buffer.editLog.length;
}

export function editsSince(editor: Editor, version: number): Edit | undefined {
	const from = version - logged(editor) + editor.buffer.editLog.length;
	if (from < 0 || from > editor.buffer.editLog.length) {
		return undefined;
	}
	const text = editor.buffer.lines.join("\n");
	let all = Edit.builder(text).retain(text.length).build();
	for (let i = editor.buffer.editLog.length - 1; i >= from; i--) {
		all = editor.buffer.editLog[i].edit.compose(all);
	}
	return all;
}

// A buffer as one plugin sees it. Its notes there are its own.
export function pluginBuffer(
	dim: Editor,
	record: Buffer,
	name: string,
): PluginBuffer {
	const on = <T>(run: (editor: Editor) => T): T =>
		Buffers.withBuffer(dim, record, () => run(dim));
	return {
		// What only reads the buffer reads it where it is. The rest works
		// through the window in hand, which is lent to the buffer meanwhile.
		get path() {
			return record.path;
		},
		get page() {
			return record.page;
		},
		get filetype() {
			return record.filetype;
		},
		get lines() {
			return record.lines;
		},
		get modified() {
			return record.modified;
		},
		get version() {
			return on((editor) => logged(editor));
		},
		get data() {
			return (extra(record).data[name] ??= {});
		},
		text: () => record.lines.join("\n"),
		since: (version) => on((editor) => editsSince(editor, version)),
		changes: (since) => on((editor) => {
			editor.closeChange();
			return editor.buffer.changes(since);
		}),
		revert: (ids) => on((editor) => {
			editor.revert(ids);
			Screen.clampCursor(editor);
		}),
		at: (time) => on((editor) => {
			const found = editor.buffer.editLog.findIndex(
				(logged) => logged.time > time,
			);
			return logged(editor) -
				(found < 0 ? 0 : editor.buffer.editLog.length - found);
		}),
		anchor: (line, version) => on((editor) => {
			const edit = version === undefined
				? undefined
				: editsSince(editor, version);
			if (edit) {
				const before = edit
					.invert()
					.apply(editor.buffer.lines.join("\n"))
					.split("\n");
				line = posAt(
					editor.buffer.lines,
					movedOffset(
						edit,
						offsetAt(before, {
							line: Math.max(0, Math.min(before.length - 1, line)),
							col: 0,
						}),
					),
				).line;
			}
			const anchor = {line: Math.max(0, Math.min(editor.buffer.last, line))};
			// The editor moves an anchor for as long as its plugin keeps
			// it, and no longer: nothing else says when a plugin is done.
			// eslint-disable-next-line no-restricted-globals
			extra(editor.buffer).anchors.push(new WeakRef(anchor));
			return anchor;
		}),
		apply: (edit) => {
			// A pane at the end of a page stays at its end as it grows.
			const following = record.page === undefined
				? []
				: dim.layout.windows
					.filter((window) => window.buffer === record)
					.filter((window) =>
						Windows.withWindow(
							dim,
							window.id,
							() => dim.window.cursor.line >= dim.buffer.last - 1,
						))
					.map((window) => window.id);
			on((editor) => {
				editor.closeChange();
				editor.plugins.writing = true;
				try {
					editor.change();
				} finally {
					editor.plugins.writing = false;
				}
				editor.buffer.lines = edit
					.apply(editor.buffer.lines.join("\n"))
					.split("\n");
				editor.closeChange();
				Screen.clampCursor(editor);
			});
			for (const id of following) {
				Windows.withWindow(dim, id, () => {
					dim.window.cursor = {line: dim.buffer.last, col: 0};
					Screen.fixView(dim);
				});
			}
		},
		write: () => on((editor) => {
			if (
				Commands.write(editor, "", true) && editor.buffer.filename !== undefined
			) {
				editor.host.startLanguageServer?.(
					editor.buffer.filename,
					editor.buffer.lines.join("\n"),
				);
			}
		}),
	};
}

export function dimFor(editor: Editor, name: string): Dim {
	return {
		buffers: () => {
			return editor.buffers.map((record) => pluginBuffer(editor, record, name));
		},
		current: () => pluginBuffer(editor, editor.buffer, name),
		previous: () => {
			const id = editor.layout.previous.window;
			const from = editor.layout.windows.find(
				(window) => window.id === id && window !== editor.window,
			);
			return from && pluginBuffer(editor, from.buffer, name);
		},
		cwd: () => editor.cwd(),
		// What the plugin knows may have changed since it was last asked.
		run: (command) => {
			editor.plugins.generation++;
			editor.ui.message = undefined;
			const shown = editor.ui.popup;
			Commands.ex(editor, command);
			const said = editor.ui.message as Message | undefined;
			const over = editor.ui.popup !== shown ? editor.ui.popup : undefined;
			return over || said
				? {text: over || said!.text, failed: said?.error ?? false}
				: undefined;
		},
		say: (text) => editor.info(text),
		fail: (text) => editor.error(text),
		show: (text) => {
			editor.ui.popup = text || undefined;
		},
		cursor: () => ({...editor.window.cursor}),
		go: ({path, line, col}) => {
			editor.setJump();
			editor.goTo(path, line, col ?? 0);
		},
		page: (title, text, options) => {
			const had = editor.buffers.find((each) => each.page === title);
			const buffer = had ?? Buffers.blankBuffer(editor);
			buffer.page = title;
			buffer.tabular = options?.tabular ?? buffer.tabular ?? false;
			buffer.editable = options?.editable ?? buffer.editable ?? false;
			if (options?.of !== undefined) {
				buffer.of = resolve(editor.cwd(), options.of);
			}
			const fill = (): void => {
				if (text !== undefined) {
					editor.load(text);
				}
				if (text !== undefined || !had) {
					editor.buffer.filetype = options?.filetype ?? "";
				}
			};
			if (options?.hidden) {
				Buffers.withBuffer(editor, buffer, fill);
				return pluginBuffer(editor, buffer, name);
			}
			if (options?.beside) {
				Buffers.withBuffer(editor, buffer, fill);
				editor.showBeside(buffer);
				const shown = editor.layout.windows.find(
					(window) => window.buffer === buffer,
				);
				if (options.focus && shown) {
					Windows.focusWindow(editor, shown.id);
				}
				return pluginBuffer(editor, buffer, name);
			}
			if (buffer !== editor.buffer) {
				editor.setJump();
				Buffers.useBuffer(editor, buffer);
			}
			const at = {...editor.window.cursor};
			fill();
			editor.window.cursor = options?.line !== undefined
				? {line: options.line, col: 0}
				: had ? at : {line: 0, col: 0};
			if (options?.line !== undefined) {
				editor.window.top = 0;
			}
			Screen.clampCursor(editor);
			return pluginBuffer(editor, buffer, name);
		},
		list: (command, places, options) => {
			const typed = command.startsWith(":") ? command : `:${command}`;
			const tree = editor.sidebar.tree;
			if (!places.length) {
				// Nothing to list takes down the list the command made before.
				if (
					tree?.base &&
					Sidebar.parseBase(tree.base.command) === Sidebar.parseBase(typed)
				) {
					tree.endBase();
					return;
				}
				if (
					tree?.finder &&
					tree.name === typed.slice(1).split(" ")[0].toLowerCase()
				) {
					tree.stopFind();
				}
				return;
			}
			const {focus} = editor.layout;
			Sidebar.showInTree(
				editor,
				typed,
				places.map((place) => ({
					label: place.label ?? editor.displayPath(place.path),
					...place,
				})),
				{
					again: false,
					...options,
					pages: new Map(
						places.flatMap((place) =>
							(place.page === undefined
								? []
								: [[resolve(editor.cwd(), place.path), place.page]])),
					),
				},
			);
			if (options?.stay) {
				Windows.focusPane(editor, focus);
			}
		},
		file: (path) => {
			const shown = editor.shownName(resolve(editor.cwd(), path));
			const buffer = editor.bufferAt(shown) ?? editor.loadBuffer(shown);
			if (!buffer) {
				throw new Error(`${shown} can't be read`);
			}
			return pluginBuffer(editor, buffer, name);
		},
		ask: (title, choices) => new Promise((answer) => {
			editor.openPicker(
				title,
				choices.map((label, index) => ({label, run: () => answer(index)})),
			);
			editor.plugins.pickerClosed = () => answer(undefined);
			editor.host.redraw?.();
		}),
		feed: (keys) => editor.feedKeys(keys),
		width: () => editor.window.width,
		pick: (title, choices) =>
			editor.openPicker(
				title,
				choices.map(({label, detail, run}) => ({
					label,
					detail,
					run: () => Commands.ex(editor, run),
				})),
			),
		exec: async (program, args, input) => {
			if (!editor.host.run) {
				throw new Error("Programs can't be run here");
			}
			const done = await editor.host.run(program, args, input);
			if (!done.ok) {
				throw Object.assign(
					new Error(done.output.trim().split("\n")[0] || `${program} failed`),
					{output: done.output},
				);
			}
			return done.output;
		},
		redraw: () => {
			editor.plugins.generation++;
			// What a plugin has just learned may fold the text differently,
			// as it would after a key.
			Folding.settleFolds(editor);
			editor.host.redraw?.();
		},
		data: (editor.plugins.data[name] ??= {}),
	};
}
