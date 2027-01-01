// What the editor asks of the language server and does with the answers:
// going to a definition, listing references and symbols, formatting,
// applying the edits it sends back, and the notes it leaves on lines. The
// server itself is in lsp.ts.
import {resolve} from "node:path";

import * as Buffers from "./buffers.ts";
import {type Editor, listCommand} from "./editor.ts";
import * as Folding from "./folding.ts";
import type {Diagnostic, FileEdit, LocationKind, TextEdit} from "./lsp.ts";
import * as Objects from "./objects.ts";
import type {PickerItem} from "./picker.ts";
import * as Plugging from "./plugging.ts";
import type {Note} from "./plugin.ts";
import * as Screen from "./screen.ts";
import * as Sidebar from "./sidebar.ts";
import {
	applyTextEdits,
	bringsIn,
	displayCol,
	firstNonBlank,
	type Pos,
	wrapParagraphs,
} from "./text.ts";

export interface LanguageState {
	// What the language server has said of each file.
	diagnostics: Map<string, Diagnostic[]>;
	noted: {
		generation: number;
		all: Map<string, Diagnostic[]>;
		files: Map<string, {reported: Diagnostic[]; all: Diagnostic[]}>;
	} | undefined;
}

export function askServer<T>(
	editor: Editor,
	text: string,
	send: ((filename: string) => Promise<T>) | undefined,
	done: (result: T) => void,
): void {
	const {host} = editor;
	const revision = editor.buffer.revisionCounter;
	const {filename} = editor.buffer;
	if (!send) {
		editor.error("No language servers available");
		return;
	}
	if (filename === undefined) {
		editor.error("E32: No file name");
		return;
	}
	const {line, col} = editor.window.cursor;
	const waiting = {text, error: false};
	editor.ui.message = waiting;
	const stillHere = (): boolean =>
		editor.buffer.filename === filename &&
		editor.buffer.revisionCounter === revision &&
		editor.mode === "normal" &&
		editor.window.cursor.line === line &&
		editor.window.cursor.col === col;
	const finish = (action: () => void): void => {
		if (editor.ui.message === waiting) {
			editor.ui.message = undefined;
		}
		if (stillHere()) {
			action();
			Folding.settleFolds(editor);
			Screen.clampCursor(editor);
			editor.window.want = displayCol(
				editor.buffer.lines[editor.window.cursor.line],
				editor.window.cursor.col,
				editor.options.tabstop,
			);
			Screen.fixView(editor);
		}
		host.redraw?.();
	};
	send(filename).then(
		(result) => finish(() => done(result)),
		(error: Error) => finish(() => editor.error(error.message)),
	);
}

export function goToDefinition(
	editor: Editor,
	kind: LocationKind = "definition",
): void {
	const {host} = editor;
	const {line, col} = editor.window.cursor;
	const name = {
		definition: "definition",
		declaration: "declaration",
		typeDefinition: "type definition",
		implementation: "implementation",
	}[kind];
	askServer(editor,
		`Looking for the ${name}...`,
		host.definition &&
		((path) =>
			host.definition!(path, editor.buffer.lines.join("\n"), line, col, kind)),
		(locations) => {
			const target = locations[0];
			if (!target) {
				editor.error(`No ${name} found`);
				return;
			}
			const from = {...editor.window.cursor};
			editor.setJump();
			if (!editor.goTo(target.path, target.line, target.col)) {
				editor.window.cursor = from;
				return;
			}
			if (locations.length > 1) {
				editor.info(
					`${name[0].toUpperCase()}${name.slice(1)} 1 of ${locations.length}`,
				);
			}
		},
	);
}

export function findReferences(editor: Editor, name = ""): void {
	const {host} = editor;
	let at: Pos | undefined = editor.window.cursor;
	if (name) {
		const word = new RegExp(
			`(?<![\\w$])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w$])`,
		);
		const found = editor.buffer.lines.findIndex((text) => word.test(text));
		at = found < 0
			? undefined
			: {line: found, col: editor.buffer.lines[found].search(word)};
	} else {
		name =
			Objects.wordUnderCursor(editor.buffer, editor.window.cursor)?.text ?? "";
	}
	if (!at) {
		editor.error(`${name} isn't in this file`);
		return;
	}
	const {line, col} = at;
	askServer(editor,
		"Looking for references...",
		host.references &&
		((path) =>
			host.references!(path, editor.buffer.lines.join("\n"), line, col)),
		(locations) => {
			if (!locations.length) {
				editor.error("No references found");
				return;
			}
			const sources = new Map<string, string[]>();
			const source = (path: string): string[] => {
				let lines = path === editor.buffer.filename
					? editor.buffer.lines
					: sources.get(path);
				if (!lines) {
					try {
						lines = (host.read(path) ?? "").split("\n");
					} catch (_err) {
						lines = [];
					}
					sources.set(path, lines);
				}
				return lines;
			};
			// Where the name is only imported matters less than where it's
			// used: those lines are faint, and files with nothing else
			// come last.
			const places = locations.map((location) => ({
				label: `${location.line + 1}  ${(source(location.path)[location.line] ?? "").trim()}`,
				path: location.path,
				line: location.line,
				col: location.col,
				faint: bringsIn(source(location.path), location.line),
			}));
			const used = new Set(
				places.filter((place) => !place.faint).map((place) => place.path),
			);
			const imports = places.filter((place) => place.faint).length;
			Sidebar.showInTree(
				editor,
				name ? `:refs ${name}` : ":refs",
				[
					...places.filter((place) => used.has(place.path)),
					...places.filter((place) => !used.has(place.path)),
				],
				{keep: true, fixed: true},
			);
			if (imports) {
				const uses = places.length - imports;
				editor.info(
					`${uses} use${uses === 1 ? "" : "s"}, ${imports} import${imports === 1 ? "" : "s"}`,
				);
			}
		},
	);
}

export function formatLines(
	editor: Editor,
	lines: [number, number] | undefined,
): void {
	const {host} = editor;
	const {filename} = editor.buffer;
	if (
		filename === undefined ||
		!host.format ||
		!host.hasLanguageServer?.(filename)
	) {
		if (!lines) {
			editor.error("No language server formats this file");
			return;
		}
		const [from, to] = lines;
		const wrapped = wrapParagraphs(
			editor.buffer.lines.slice(from, to + 1),
			editor.options.textwidth || 79,
		);
		editor.change();
		editor.buffer.lines.splice(from, to - from + 1, ...wrapped);
		editor.window.cursor = {
			line: Math.min(editor.buffer.last, from + wrapped.length - 1),
			col: 0,
		};
		editor.window.cursor.col =
			firstNonBlank(editor.buffer.lines[editor.window.cursor.line]);
		return;
	}
	const options = {
		tabSize: editor.options.shiftwidth || editor.options.tabstop,
		insertSpaces: editor.options.expandtab,
	};
	askServer(editor,
		"Formatting...",
		(path) =>
			host.format!(path, editor.buffer.lines.join("\n"), lines, options),
		(edits) => {
			if (!applyLines(editor, edits)) {
				editor.info("Already formatted");
			}
		},
	);
}

export function isCurrentFile(editor: Editor, path: string): boolean {
	return editor.buffer.filename !== undefined &&
		resolve(editor.cwd(), path) === editor.buffer.path;
}

export function applyLines(editor: Editor, edits: TextEdit[]): boolean {
	const next = applyTextEdits(editor.buffer.lines, edits);
	if (
		next.length === editor.buffer.lines.length &&
		next.every((line, index) => line === editor.buffer.lines[index])
	) {
		return false;
	}
	editor.closeChange();
	editor.change();
	editor.buffer.lines = next;
	editor.closeChange();
	Screen.clampCursor(editor);
	return true;
}

export function applyFileEdits(editor: Editor, files: FileEdit[]): number {
	let places = 0;
	for (const file of files) {
		if (!file.edits.length) {
			continue;
		}
		if (isCurrentFile(editor, file.path)) {
			applyLines(editor, file.edits);
			places += file.edits.length;
			continue;
		}
		const buffer =
			Buffers.bufferFor(editor, file.path) ?? editor.loadBuffer(file.path);
		if (!buffer) {
			continue;
		}
		Buffers.withBuffer(editor, buffer, () => {
			applyLines(editor, file.edits);
			editor.host.startLanguageServer?.(
				file.path,
				editor.buffer.lines.join("\n"),
			);
		});
		places += file.edits.length;
	}
	return places;
}

export function startServer(editor: Editor): void {
	if (editor.buffer.filename !== undefined) {
		editor.host.startLanguageServer?.(
			editor.buffer.filename,
			editor.buffer.lines.join("\n"),
		);
	}
}

export function showSymbols(editor: Editor, query = ""): void {
	const {host} = editor;
	const {filename} = editor.buffer;
	askServer(editor,
		"Looking for symbols...",
		host.symbols &&
		((path) => host.symbols!(path, editor.buffer.lines.join("\n"))),
		(symbols) => {
			if (!symbols.length) {
				editor.error("No symbols found");
				return;
			}
			Sidebar.showInTree(editor,
				listCommand("symbols", query),
				symbols.map((symbol) => ({
					label: `${symbol.line + 1}  ${symbol.name}  ${symbol.kind}${symbol.detail ? ` ${symbol.detail}` : ""}`,
					path: filename,
					line: symbol.line,
					col: symbol.col,
				})),
				{keep: true},
			);
		},
	);
}

// What plugins note, by whole path, in the shape a language server's
// reports have.
export function pluginNotes(editor: Editor): Map<string, Diagnostic[]> {
	if (editor.language.noted?.generation !== editor.plugins.generation) {
		const all = new Map<string, Diagnostic[]>();
		for (const {name, plugged} of editor.plugins.plugged) {
			for (const [path, notes] of (plugged.notes &&
				Plugging.ask(editor, name, "notes", () => plugged.notes?.())) || []) {
				all.set(path, [
					...(all.get(path) ?? []),
					...notes.map(
						({
							line,
							col = 0,
							endLine = line,
							endCol = col + 1,
							severity = "error",
							message,
						}: Note) => ({line, col, endLine, endCol, severity, message}),
					),
				]);
			}
		}
		editor.language.noted = {
			generation: editor.plugins.generation,
			all,
			files: new Map(),
		};
	}
	return editor.language.noted.all;
}

export function showDiagnostics(editor: Editor, query = ""): void {
	const items: PickerItem[] = [];
	const noted = [...pluginNotes(editor)].map(
		([path, list]): [string, Diagnostic[]] => [editor.displayPath(path), list],
	);
	for (const [path, list] of [...editor.language.diagnostics, ...noted]) {
		for (const note of list) {
			items.push({
				label: `${note.line + 1}  ${note.severity}: ${note.message.split("\n")[0]}`,
				path,
				line: note.line,
				col: note.col,
			});
		}
	}
	if (items.length) {
		Sidebar.showInTree(editor, listCommand("errors", query), items, {
			keep: true,
		});
		return;
	}
	if (editor.buffer.filename !== undefined) {
		editor.host.startLanguageServer?.(
			editor.buffer.filename,
			editor.buffer.lines.join("\n"),
		);
	}
	editor.info("No errors or warnings reported yet");
}

export function setDiagnostics(
	editor: Editor,
	path: string,
	items: Diagnostic[],
): void {
	if (items.length) {
		editor.language.diagnostics.set(path, items);
	} else {
		editor.language.diagnostics.delete(path);
	}
	const buffer = editor.bufferAt(path);
	if (buffer) {
		buffer.notes = items.length ? items : undefined;
	}
}

export function lineDiagnostics(editor: Editor, line: number): Diagnostic[] {
	return editor.fileDiagnostics.filter(
		(note) => note.line <= line && line <= note.endLine,
	);
}
