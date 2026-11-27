// The buffers the editor holds: finding one by number or name, putting
// one in the window in hand, and closing one. What a buffer is, is in
// buffer.ts.
import {resolve} from "node:path";

import {Buffer, type BufferPlace} from "./buffer.ts";
import {type Editor, listCommand, MAX_RECENT} from "./editor.ts";
import * as Language from "./language.ts";
import * as Screen from "./screen.ts";
import * as Sidebar from "./sidebar.ts";
import * as Windows from "./windows.ts";

export function bufferShared(editor: Editor): boolean {
	const {buffer} = editor.window;
	return Windows.allWindows(editor)
		.some(
			(window) => window.id !== editor.window.id && window.buffer === buffer,
		);
}

export function bufferFor(editor: Editor, path: string): Buffer | undefined {
	const {buffer} = editor.window;
	const full = resolve(editor.cwd(), path);
	return editor.buffers.find(
		(other) =>
			other !== buffer &&
		typeof other.filename === "string" &&
		resolve(editor.cwd(), other.filename) === full,
	);
}

export function useBuffer(editor: Editor, buffer: Buffer): void {
	const window = editor.window;
	const old = window.buffer;
	if (old === buffer) {
		return;
	}
	old.place = {
		cursor: {...editor.window.cursor},
		top: editor.window.top,
		left: editor.window.left,
	} satisfies BufferPlace;
	window.buffer = buffer;
	const place = buffer.place as BufferPlace | undefined;
	editor.window.cursor = place ? {...place.cursor} : {line: 0, col: 0};
	editor.window.anchor = {...editor.window.cursor};
	editor.window.top = place?.top ?? 0;
	editor.window.left = place?.left ?? 0;
	editor.window.expanded = [];
	editor.window.alternate = old.number as number;
	Screen.clampCursor(editor);
	prune(editor);
	if (editor.buffer.filename !== undefined) {
		editor.remember(editor.buffer.filename);
	}
	Language.startServer(editor);
}

export function prune(editor: Editor): void {
	const shown = new Set(
		Windows.allWindows(editor).map((window) => window.buffer),
	);
	editor.buffers = editor.buffers.filter(
		(buffer) =>
			shown.has(buffer) ||
		buffer.page !== undefined ||
		buffer.filename !== undefined ||
		buffer.version !== buffer.savedVersion,
	);
}

// Runs something with another buffer in the window in hand, which is as
// it was once that's done.
export function withBuffer<T>(editor: Editor, buffer: Buffer, run: () => T): T {
	const {window} = editor;
	if (window.buffer === buffer) {
		return run();
	}
	const saved = {...window};
	window.buffer = buffer;
	Screen.clampCursor(editor);
	try {
		return run();
	} finally {
		Object.assign(window, saved);
		Screen.clampCursor(editor);
	}
}

export function bufferChanged(buffer: Buffer): boolean {
	return buffer.version !== buffer.savedVersion && buffer.page === undefined;
}

export function bufferName(buffer: Buffer): string {
	return (buffer.filename as string | undefined) ??
		(buffer.page !== undefined ? `[${buffer.page as string}]` : "[No Name]");
}

export function bufferByNumber(
	editor: Editor,
	number: number | undefined,
): Buffer | undefined {
	return editor.buffers.find((buffer) => buffer.number === number);
}

export function findBuffer(editor: Editor, arg: string): Buffer | undefined {
	if (/^\d+$/.test(arg)) {
		const found = bufferByNumber(editor, Number(arg));
		if (!found) {
			editor.error(`E86: Buffer ${arg} does not exist`);
		}
		return found;
	}
	if (arg === "#") {
		const found = bufferByNumber(editor, editor.window.alternate);
		if (!found) {
			editor.error("E23: No alternate file");
		}
		return found;
	}
	if (arg === "%") {
		return editor.buffer;
	}
	const full = resolve(editor.cwd(), arg);
	const named = editor.buffers.filter(
		(buffer) => typeof buffer.filename === "string",
	);
	const exact = named.filter(
		(buffer) => resolve(editor.cwd(), buffer.filename as string) === full,
	);
	const matches = exact.length
		? exact
		: named.filter((buffer) => (buffer.filename as string).includes(arg));
	if (matches.length > 1) {
		editor.error(`E93: More than one match for ${arg}`);
		return undefined;
	}
	if (!matches.length) {
		editor.error(`E94: No matching buffer for ${arg}`);
	}
	return matches[0];
}

export function switchBuffer(
	editor: Editor,
	buffer: Buffer,
	bang: boolean,
): boolean {
	if (buffer === editor.buffer) {
		return true;
	}
	if (
		!bang && !editor.options.hidden && editor.modified && !bufferShared(editor)
	) {
		editor.error("E37: No write since last change (add ! to override)");
		return false;
	}
	editor.setJump();
	useBuffer(editor, buffer);
	editor.info(`"${bufferName(buffer)}" ${editor.buffer.lines.length}L`);
	return true;
}

export function stepBuffer(editor: Editor, by: number, bang: boolean): void {
	const at = editor.buffers.indexOf(editor.buffer);
	const count = editor.buffers.length;
	switchBuffer(
		editor,
		editor.buffers[(((at + by) % count) + count) % count],
		bang,
	);
}

export function deleteBuffer(editor: Editor, arg: string, bang: boolean): void {
	const buffer = arg ? findBuffer(editor, arg) : editor.buffer;
	if (!buffer) {
		return;
	}
	if (!bang && bufferChanged(buffer)) {
		editor.error(
			`E89: No write since last change for buffer ${buffer.number} (add ! to override)`,
		);
		return;
	}
	const rest = editor.buffers.filter((other) => other !== buffer);
	const replacement =
		(bufferByNumber(editor, editor.window.alternate) !== buffer &&
			bufferByNumber(editor, editor.window.alternate)) ||
		rest.at(-1) ||
		blankBuffer(editor);
	editor.buffers = editor.buffers.filter((other) => other !== buffer);
	for (const window of Windows.allWindows(editor)) {
		if (window.buffer === buffer && window.id !== editor.window.id) {
			window.buffer = replacement;
			window.cursor = {line: 0, col: 0};
			window.top = 0;
		}
	}
	if (editor.buffer === buffer) {
		useBuffer(editor, replacement);
		editor.window.alternate = undefined;
	}
	if (!editor.buffers.includes(replacement)) {
		editor.buffers.push(replacement);
	}
}

export function bufferList(
	editor: Editor,
): Array<{
	number: number;
	name: string;
	modified: boolean;
	current: boolean;
	alternate: boolean;
	shown: boolean;
}> {
	const current = editor.buffer;
	const shown = new Set(
		Windows.allWindows(editor).map((window) => window.buffer),
	);
	return editor.buffers.map((buffer) => ({
		number: buffer.number as number,
		name: bufferName(buffer),
		modified: bufferChanged(buffer),
		current: buffer === current,
		alternate: buffer.number === editor.window.alternate,
		shown: shown.has(buffer),
	}));
}

export function listBuffers(editor: Editor): void {
	const rows = bufferList(editor).map((buffer) => {
		const flags = `${buffer.current ? "%" : buffer.alternate ? "#" : " "}${buffer.shown ? "a" : "h"} ${buffer.modified ? "+" : " "}`;
		return `${String(buffer.number).padStart(3)} ${flags} "${buffer.name}"`;
	});
	editor.ui.popup = ["```", ...rows, "```"].join("\n");
}

export function openBufferPicker(editor: Editor, query = ""): void {
	const current = editor.buffer.filename === undefined
		? undefined
		: resolve(editor.cwd(), editor.buffer.filename);
	const rank = new Map(
		editor.session.recent.map((path, index) => [path, index]),
	);
	const items = editor.buffers
		.filter((buffer) => typeof buffer.filename === "string")
		.map((buffer, index) => {
			const path = buffer.filename as string;
			const full = resolve(editor.cwd(), path);
			const order = full === current
				? Infinity
				: rank.get(full) ?? MAX_RECENT + index;
			return {item: {label: path, path}, order};
		});
	items.sort((a, b) => a.order - b.order);
	Sidebar.showInTree(
		editor,
		listCommand("buffers", query),
		items.map(({item}) => item),
	);
}

export function blankBuffer(editor: Editor): Buffer {
	const buffer = new Buffer(++editor.bufferCounter);
	buffer.folds.enabled = editor.options.foldenable;
	buffer.foldmethod = editor.buffer.foldmethod;
	editor.buffers.push(buffer);
	return buffer;
}

export function changedBuffers(editor: Editor): Buffer[] {
	return editor.buffers.filter((buffer) => bufferChanged(buffer));
}
