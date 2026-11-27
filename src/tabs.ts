// Tabs: each a layout of windows of its own, with the one in hand kept
// in the editor's own fields and the rest stashed.
import * as Buffers from "./buffers.ts";
import * as Commands from "./commands.ts";
import type {Editor, EditorWindow, TabLabel} from "./editor.ts";
import {equalize, removeWindow} from "./layout.ts";
import * as Windows from "./windows.ts";

export function tabLabels(editor: Editor): TabLabel[] {
	Windows.saveWindow(editor);
	return editor.tabs.map((tab, index) => {
		const windows = index === editor.tabIndex ? editor.windows : tab.windows;
		const current =
			windows.find(
				(window) => window.id ===
					(index === editor.tabIndex ? editor.currentWindow : tab.current),
			) ?? windows[0];
		const name = current.buffer.filename as string | undefined;
		return {
			name: name === undefined ? "[No Name]" : name.split("/").at(-1) || name,
			modified: windows.some((window) => Buffers.bufferChanged(window.buffer)),
			current: index === editor.tabIndex,
		};
	});
}

export function stashTab(editor: Editor): void {
	Windows.saveWindow(editor);
	editor.tabs[editor.tabIndex] = {
		windows: editor.windows,
		layout: editor.windowLayout,
		current: editor.currentWindow,
		previous: editor.previous,
	};
}

export function loadTab(editor: Editor, index: number): void {
	const tab = editor.tabs[index];
	editor.tabIndex = index;
	editor.windows = tab.windows;
	editor.windowLayout = tab.layout;
	editor.previous = tab.previous;
	Windows.loadWindow(editor, tab.current);
	editor.currentWindow = tab.current;
	editor.focus = "editor";
	if (editor.filename !== undefined) {
		editor.remember(editor.filename);
	}
}

export function goTab(editor: Editor, index: number): void {
	const count = editor.tabs.length;
	const to = ((index % count) + count) % count;
	if (to === editor.tabIndex) {
		editor.focus = "editor";
		return;
	}
	Windows.leaveMode(editor);
	stashTab(editor);
	loadTab(editor, to);
}

export function newTab(
	editor: Editor,
	path?: string,
	window?: EditorWindow,
): void {
	Windows.leaveMode(editor);
	stashTab(editor);
	if (!window) {
		const from = Windows.windowById(editor, editor.currentWindow);
		const id = ++editor.windowCounter;
		const start = {line: 0, col: 0};
		window = {
			id,
			state: {
				...from.state,
				cursor: start,
				anchor: start,
				top: 0,
				left: 0,
				jumps: [],
				expanded: [],
				alternate: undefined,
			},
			buffer: Buffers.blankBuffer(editor),
		};
	}
	editor.tabs.splice(editor.tabIndex + 1, 0, {
		windows: [window],
		layout: {window: window.id},
		current: window.id,
		previous: {focus: "editor", window: window.id},
	});
	loadTab(editor, editor.tabIndex + 1);
	if (path) {
		Commands.edit(editor, path, false);
	}
}

export function windowToTab(editor: Editor): void {
	if (editor.windows.length < 2) {
		editor.error("Already only one pane");
		return;
	}
	Windows.show(editor, editor.currentWindow);
	Windows.saveWindow(editor);
	const window = Windows.windowById(editor, editor.currentWindow);
	const order = Windows.windowIds(editor);
	const at = order.indexOf(window.id);
	const next = order[at > 0 ? at - 1 : 1];
	editor.windows = editor.windows.filter((other) => other !== window);
	editor.windowLayout = removeWindow(editor.windowLayout, window.id)!;
	equalize(editor.windowLayout);
	Windows.loadWindow(editor, next);
	editor.currentWindow = next;
	editor.previous = {focus: "editor", window: next};
	newTab(editor, undefined, window);
}

export function tabUnsaved(editor: Editor, index: number): boolean {
	Windows.saveWindow(editor);
	const windows = index === editor.tabIndex
		? editor.windows
		: editor.tabs[index].windows;
	const elsewhere = new Set(
		editor.tabs.flatMap((tab, other) =>
			(other === index
				? []
				: other === editor.tabIndex ? editor.windows : tab.windows))
			.map((window) => window.buffer),
	);
	return windows.some(
		(window) => Buffers.bufferChanged(window.buffer) &&
			!elsewhere.has(window.buffer),
	);
}

export function closeTab(editor: Editor, force: boolean): boolean {
	if (editor.tabs.length < 2) {
		editor.error("E784: Cannot close last tab page");
		return false;
	}
	if (!force && !editor.options.hidden && tabUnsaved(editor, editor.tabIndex)) {
		editor.error("E445: Other window contains changes");
		return false;
	}
	Windows.leaveMode(editor);
	stashTab(editor);
	const index = editor.tabIndex;
	editor.tabs.splice(index, 1);
	loadTab(editor, Math.min(index, editor.tabs.length - 1));
	Buffers.prune(editor);
	return true;
}
