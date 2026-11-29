// Windows and panes: which windows there are and where each sits, how the
// editor takes one in hand, splitting and closing, and
// going from pane to pane, the tree and the terminal among them.
import type {Buffer} from "./buffer.ts";
import * as Buffers from "./buffers.ts";
import * as CommandLine from "./cmdline.ts";
import * as Commands from "./commands.ts";
import {
	type Editor,
	type Focus,
	type Mode,
	type Place,
	type Tab,
	type Terminal,
	TREE,
	type WindowRect,
} from "./editor.ts";
import {
	equalize,
	insertWindow,
	type Layout,
	removeWindow,
	shares,
	type Split,
} from "./layout.ts";
import * as Screen from "./screen.ts";
import * as Sidebar from "./sidebar.ts";
import * as Tabs from "./tabs.ts";
import type {Pos} from "./text.ts";
import * as Visual from "./visual.ts";

// A window: the buffer it shows, where its cursor is, and what part of
// the buffer is on screen. The editor works on one at a time.
export interface EditorWindow {
	id: number;
	buffer: Buffer;
	cursor: Pos;
	anchor: Pos;
	top: number;
	left: number;
	skip: number;
	width: number;
	// The rows the file in hand has, which is the pane's rows less the
	// lead: the rows at the top given to the files before it in a series
	// and to its own name. There's a lead only while its first line shows.
	height: number;
	lead: number;
	paneHeight: number;
	want: number;
	keepWant: boolean;
	scrolled: boolean;
	jumps: Array<{
		path: string | undefined;
		page?: string;
		line: number;
		col: number;
	}>;
	jumpIndex: number;
	expanded: Array<{
		from: {mode: Mode; anchor: Pos; cursor: Pos};
		to: {anchor: Pos; cursor: Pos};
	}>;
	lastVisual: {mode: Mode; anchor: Pos; cursor: Pos} | undefined;
	openFoldAtCursor: boolean;
	alternate: number | undefined;
}

// The windows there are and how they're laid out, in the tab in hand and
// the others, and which pane has the keys.
export interface LayoutState {
	// The panes, how they're laid out, and the tabs that hold them.
	previous: Place;
	current: number;
	counter: number;
	windows: EditorWindow[];
	tree: Layout;
	tabs: Tab[];
	tabIndex: number;
	area: {width: number; height: number};
	focus: Focus;
}

export interface TerminalState {
	pane: Terminal | undefined;
	rows: number | undefined;
	shownRows: number;
	input: string[];
	runs: number;
}

export function openTerminal(editor: Editor, command?: string): void {
	const shell = editor.host.shell ?? "/bin/sh";
	editor.term.pane = {
		command: command?.trim() || shell,
		run: ++editor.term.runs,
		open: true,
	};
	focusPane(editor, "terminal");
}

export function closeTerminal(editor: Editor): void {
	editor.term.pane = undefined;
	if (editor.layout.focus === "terminal") {
		focusPane(editor, "editor");
	}
}

export function terminalExited(editor: Editor, code: number): void {
	if (editor.term.pane) {
		editor.term.pane.exited = code;
	}
}

export function setTerminalTitle(editor: Editor, title: string): void {
	if (editor.term.pane) {
		editor.term.pane.title = title;
	}
}

export function focusPane(editor: Editor, pane: Focus): void {
	if (pane === editor.layout.focus) {
		return;
	}
	dropSelection(editor);
	editor.layout.previous = {
		focus: editor.layout.focus,
		window: editor.layout.current,
	};
	editor.layout.focus = pane;
	if (pane !== "tree" && editor.sidebar.tree) {
		editor.sidebar.tree.zoomed = false;
	}
}

export function windowIds(editor: Editor): number[] {
	const out: number[] = [];
	const walk = (node: Layout): void => {
		if ("window" in node) {
			out.push(node.window);
		} else {
			node.children.forEach(walk);
		}
	};
	walk(editor.layout.tree);
	return out;
}

export function windowRects(
	editor: Editor,
	width: number,
	height: number,
): WindowRect[] {
	editor.layout.area = {width, height};
	const out: WindowRect[] = [];
	const place = (
		node: Layout,
		x: number,
		y: number,
		w: number,
		h: number,
	): void => {
		if ("window" in node) {
			out.push({
				id: node.window,
				x,
				y,
				width: Math.max(1, w),
				height: Math.max(1, h),
			});
			return;
		}
		const count = node.children.length;
		const row = node.split === "row";
		node.room = Math.max(count, (row ? w - (count - 1) : h));
		const sizes = shares(
			node.weights ?? node.children.map(() => 1),
			node.room,
			row ? 1 : 2,
		);
		let at = row ? x : y;
		node.children.forEach((child, index) => {
			const size = sizes[index];
			if (row) {
				place(child, at, y, size, h);
				at += size + 1;
			} else {
				place(child, x, at, w, size);
				at += size;
			}
		});
	};
	place(editor.layout.tree, 0, 0, width, height);
	return out;
}

export function resizeWindow(
	editor: Editor,
	id: number,
	axis: "width" | "height",
	size: number,
): void {
	windowRects(editor, editor.layout.area.width, editor.layout.area.height);
	const split = axis === "width" ? "row" : "column";
	let found: {node: Split; index: number} | undefined;
	const walk = (node: Layout): boolean => {
		if ("window" in node) {
			return node.window === id;
		}
		for (let index = 0; index < node.children.length; index++) {
			if (walk(node.children[index])) {
				if (!found && node.split === split) {
					found = {node, index};
				}
				return true;
			}
		}
		return false;
	};
	walk(editor.layout.tree);
	if (!found) {
		return;
	}
	const {node, index} = found;
	const room = node.room ?? 1;
	const min = split === "row" ? 1 : 2;
	const sizes = shares(node.weights ?? node.children.map(() => 1), room, min);
	const want = Math.max(
		min,
		Math.min(Math.round(size), room - min * (sizes.length - 1)),
	);
	let delta = want - sizes[index];
	sizes[index] = want;
	const others = [
		...sizes.map((_, other) => other).slice(index + 1),
		...sizes.map((_, other) => other).slice(0, index).reverse(),
	];
	for (const other of others) {
		if (delta === 0) {
			break;
		}
		const give = delta > 0 ? Math.min(delta, sizes[other] - min) : delta;
		sizes[other] -= give;
		delta -= give;
	}
	sizes[index] -= delta;
	node.weights = sizes;
}

export function edge(
	editor: Editor,
	id: number,
	side: "left" | "top" | "bottom",
): {node: Split; index: number} | undefined {
	const split = side === "left" ? "row" : "column";
	let found: {node: Split; index: number} | undefined;
	const walk = (node: Layout): boolean => {
		if ("window" in node) {
			return node.window === id;
		}
		for (let index = 0; index < node.children.length; index++) {
			if (walk(node.children[index])) {
				const before = side === "bottom" ? index : index - 1;
				if (
					!found &&
					node.split === split &&
					before >= 0 &&
					before < node.children.length - 1
				) {
					found = {node, index: before};
				}
				return true;
			}
		}
		return false;
	};
	walk(editor.layout.tree);
	return found;
}

export function hasEdge(
	editor: Editor,
	id: number,
	side: "left" | "top" | "bottom",
): boolean {
	return edge(editor, id, side) !== undefined;
}

export function moveEdge(
	editor: Editor,
	id: number,
	side: "left" | "top" | "bottom",
	by: number,
): void {
	windowRects(editor, editor.layout.area.width, editor.layout.area.height);
	const found = edge(editor, id, side);
	if (!found) {
		return;
	}
	const {node, index} = found;
	const min = node.split === "row" ? 1 : 2;
	const sizes = shares(
		node.weights ?? node.children.map(() => 1),
		node.room ?? 1,
		min,
	);
	const delta = Math.max(
		min - sizes[index],
		Math.min(sizes[index + 1] - min, Math.round(by)),
	);
	sizes[index] += delta;
	sizes[index + 1] -= delta;
	node.weights = sizes;
}

export function resizeCurrent(
	editor: Editor,
	axis: "width" | "height",
	size: number,
): void {
	if (editor.terminalFocused && axis === "height") {
		editor.term.rows = Math.max(1, Math.min(10000, Math.round(size)));
	} else {
		resizeWindow(editor, editor.layout.current, axis, size);
	}
}

export function windowSize(editor: Editor, axis: "width" | "height"): number {
	if (editor.terminalFocused && axis === "height") {
		return editor.term.shownRows;
	}
	const rect = windowRects(
		editor,
		editor.layout.area.width,
		editor.layout.area.height,
	)
		.find((each) => each.id === editor.layout.current);
	return rect ? rect[axis] : 0;
}

export function withWindow<T>(editor: Editor, id: number, run: () => T): T {
	const back = editor.window.id;
	show(editor, id);
	try {
		return run();
	} finally {
		show(editor, back);
	}
}

export function focusWindow(editor: Editor, id: number): void {
	if (!editor.layout.windows.some((window) => window.id === id)) {
		return;
	}
	dropSelection(editor);
	leaveMode(editor);
	if (id !== editor.layout.current || editor.layout.focus !== "editor") {
		editor.layout.previous = {
			focus: editor.layout.focus,
			window: editor.layout.current,
		};
	}
	show(editor, id);
	editor.layout.current = id;
	editor.layout.focus = "editor";
	if (editor.buffer.filename !== undefined) {
		editor.remember(editor.buffer.filename);
	}
	if (editor.sidebar.tree) {
		editor.sidebar.tree.zoomed = false;
	}
}

// Ends a selection where it was made, in the tree or in a pane.
export function dropSelection(editor: Editor): void {
	if (editor.selecting && editor.treeFocused && editor.window.id !== TREE) {
		Sidebar.inTree(editor, () => Visual.exitVisual(editor));
	} else if (editor.selecting) {
		Visual.exitVisual(editor);
	}
}

export function leaveMode(editor: Editor): void {
	if (editor.selecting) {
		Visual.exitVisual(editor);
	} else if (editor.mode === "insert" || editor.mode === "replace") {
		editor.feed("<Esc>");
	}
}

export function windowById(editor: Editor, id: number): EditorWindow {
	return id === TREE
		? Sidebar.treePane(editor)
		: editor.layout.windows.find((window) => window.id === id)!;
}

// Takes another window in hand.
export function show(editor: Editor, id: number): void {
	if (id !== editor.window.id) {
		editor.window = windowById(editor, id);
		Screen.clampCursor(editor);
	}
}

export function allWindows(editor: Editor): EditorWindow[] {
	return editor.layout.tabs.flatMap((tab, index) =>
		(index === editor.layout.tabIndex ? editor.layout.windows : tab.windows));
}

export function split(
	editor: Editor,
	direction: "row" | "column",
	path?: string,
	empty = false,
): void {
	const here = windowRects(
		editor,
		editor.layout.area.width,
		editor.layout.area.height,
	)
		.find((rect) => rect.id === editor.layout.current);
	if (here && (direction === "row" ? here.width < 3 : here.height < 4)) {
		editor.error("E36: Not enough room");
		return;
	}
	show(editor, editor.layout.current);
	const from = windowById(editor, editor.layout.current);
	const id = ++editor.layout.counter;
	const state = empty
		? {
			...from,
			cursor: {line: 0, col: 0},
			anchor: {line: 0, col: 0},
			top: 0,
			left: 0,
			jumps: editor.window.jumps.slice(),
			expanded: [],
			alternate: undefined,
		}
		: {
			...from,
			cursor: {...editor.window.cursor},
			anchor: {...editor.window.anchor},
			jumps: editor.window.jumps.slice(),
			expanded: editor.window.expanded.slice(),
		};
	editor.layout.windows.push({
		...state,
		id,
		buffer: empty ? Buffers.blankBuffer(editor) : from.buffer,
	});
	const after = direction === "row"
		? editor.options.splitright
		: editor.options.splitbelow;
	editor.layout.tree = insertWindow(
		editor.layout.tree,
		editor.layout.current,
		id,
		direction,
		after,
	);
	equalize(editor.layout.tree);
	focusWindow(editor, id);
	if (path) {
		Commands.edit(editor, path, false);
	}
}

export function closeWindow(editor: Editor, force: boolean): boolean {
	if (editor.layout.windows.length < 2) {
		editor.error("E444: Cannot close last window");
		return false;
	}
	show(editor, editor.layout.current);
	if (
		!force &&
		!editor.options.hidden &&
		editor.buffer.modified &&
		!Buffers.bufferShared(editor)
	) {
		editor.error("E37: No write since last change (add ! to override)");
		return false;
	}
	const id = editor.layout.current;
	const order = windowIds(editor);
	const at = order.indexOf(id);
	const next =
		editor.layout.previous.window !== id &&
		order.includes(editor.layout.previous.window)
			? editor.layout.previous.window
			: order[at > 0 ? at - 1 : 1];
	if (force && editor.buffer.modified && !Buffers.bufferShared(editor)) {
		const {buffer} = windowById(editor, id);
		editor.buffers = editor.buffers.filter((other) => other !== buffer);
	}
	editor.layout.windows = editor.layout.windows.filter(
		(window) => window.id !== id,
	);
	editor.layout.tree = removeWindow(editor.layout.tree, id)!;
	equalize(editor.layout.tree);
	show(editor, next);
	editor.layout.current = next;
	editor.layout.focus = "editor";
	Buffers.prune(editor);
	return true;
}

export function onlyWindow(editor: Editor, force: boolean): void {
	show(editor, editor.layout.current);
	const current = windowById(editor, editor.layout.current);
	const keep = (window: EditorWindow): boolean =>
		window === current ||
		(!force &&
			!editor.options.hidden &&
			window.buffer !== current.buffer &&
			window.buffer.modified);
	for (const window of editor.layout.windows) {
		if (!keep(window)) {
			editor.layout.tree = removeWindow(editor.layout.tree, window.id)!;
		}
	}
	editor.layout.windows = editor.layout.windows.filter(keep);
	equalize(editor.layout.tree);
	if (editor.sidebar.open) {
		Sidebar.closeTree(editor);
	}
	focusWindow(editor, current.id);
	Buffers.prune(editor);
	if (editor.layout.windows.length > 1) {
		editor.error("E445: Other window contains changes");
	}
}

export function places(editor: Editor): Place[] {
	return [
		...(editor.sidebar.open && editor.sidebar.tree
			? [{focus: "tree" as const, window: editor.layout.current}]
			: []),
		...windowIds(editor).map((window) => ({focus: "editor" as const, window})),
		...(editor.term.pane?.open
			? [{focus: "terminal" as const, window: editor.layout.current}]
			: []),
	];
}

export function goPlace(editor: Editor, place: Place | undefined): void {
	if (!place) {
		return;
	}
	if (place.focus === "editor") {
		focusWindow(editor, place.window);
	} else {
		focusPane(editor, place.focus);
	}
}

export function moveFocus(editor: Editor, dx: number, dy: number): void {
	const rects = windowRects(
		editor,
		editor.layout.area.width,
		editor.layout.area.height,
	);
	const pick = (edge: (rect: WindowRect) => boolean): void => {
		const found = rects.filter(edge);
		const target =
			found.find((rect) => rect.id === editor.layout.current) ?? found[0];
		if (target) {
			focusWindow(editor, target.id);
		}
	};
	if (editor.layout.focus === "tree") {
		if (dx > 0) {
			pick((rect) => rect.x === 0);
		}
		return;
	}
	if (editor.layout.focus === "terminal") {
		if (dy < 0) {
			pick((rect) => rect.y + rect.height === editor.layout.area.height);
		} else if (dx < 0 && editor.sidebar.open && editor.sidebar.tree) {
			focusPane(editor, "tree");
		}
		return;
	}
	const here = rects.find((rect) => rect.id === editor.layout.current);
	if (!here) {
		return;
	}
	const row =
		here.y + Math.min(here.height - 1, Math.max(0, Screen.cursorRow(editor)));
	const col =
		here.x +
		Math.min(
			here.width - 1,
			Math.max(
				0,
				Screen.gutterWidth(editor) +
				Screen.cursorColumn(editor) -
				editor.window.left,
			),
		);
	const target = rects.find((rect) =>
		dx
			? (dx > 0
				? rect.x === here.x + here.width + 1
				: rect.x + rect.width + 1 === here.x) &&
			rect.y <= row &&
			row < rect.y + rect.height
			: (dy > 0
				? rect.y === here.y + here.height
				: rect.y + rect.height === here.y) &&
			rect.x <= col &&
			col <= rect.x + rect.width);
	if (target) {
		focusWindow(editor, target.id);
	} else if (dx < 0 && editor.sidebar.open && editor.sidebar.tree) {
		focusPane(editor, "tree");
	} else if (dy > 0 && editor.term.pane?.open) {
		focusPane(editor, "terminal");
	}
}

export function terminalKey(editor: Editor, key: string): void {
	if (editor.keys.pending[0] !== "<C-w>") {
		if (key === "<C-w>") {
			editor.keys.pending = ["<C-w>"];
		} else if (editor.term.pane?.exited !== undefined) {
			closeTerminal(editor);
		}
		return;
	}
	editor.keys.pending = [];
	switch (key) {
		case ".":
			editor.term.input.push("\x17");
			return;
		case ":":
			CommandLine.startCmdline(editor, ":");
			return;
		case "q":
		case "<C-q>":
		case "c":
		case "<C-c>":
			closeTerminal(editor);
			return;
	}
	windowCommand(editor, key);
}

export function windowCommand(
	editor: Editor,
	key: string,
	count?: number,
): void {
	const all = places(editor);
	const at = all.findIndex(
		(place) => place.focus === editor.layout.focus &&
			(place.focus !== "editor" || place.window === editor.layout.current),
	);
	const ids = windowIds(editor);
	switch (key) {
		case "w":
		case "<C-w>":
			goPlace(editor, all[(at + 1) % all.length]);
			return;
		case "W":
			goPlace(editor, all[(at - 1 + all.length) % all.length]);
			return;
		case "p":
		case "<C-p>":
			goPlace(
				editor,
				all.find(
					(place) =>
						place.focus === editor.layout.previous.focus &&
					(place.focus !== "editor" ||
						place.window === editor.layout.previous.window),
				),
			);
			return;
		case "t":
		case "<C-t>":
			focusWindow(editor, ids[0]);
			return;
		case "b":
		case "<C-b>":
			focusWindow(editor, ids[ids.length - 1]);
			return;
		case "j":
		case "<C-j>":
		case "<Down>":
			moveFocus(editor, 0, 1);
			return;
		case "k":
		case "<C-k>":
		case "<Up>":
			moveFocus(editor, 0, -1);
			return;
		case "l":
		case "<C-l>":
		case "<Right>":
			moveFocus(editor, 1, 0);
			return;
		case "h":
		case "<C-h>":
		case "<Left>":
			moveFocus(editor, -1, 0);
			return;
		case "s":
		case "S":
		case "<C-s>":
			split(editor, "column");
			return;
		case "v":
		case "<C-v>":
			split(editor, "row");
			return;
		case "n":
		case "<C-n>":
			split(editor, "column", undefined, true);
			return;
		case "T":
			Tabs.windowToTab(editor);
			return;
		case "o":
		case "<C-o>":
			onlyWindow(editor, false);
			return;
		case "+":
		case "-":
			resizeCurrent(
				editor,
				"height",
				windowSize(editor, "height") + (key === "+" ? 1 : -1) * (count ?? 1),
			);
			return;
		case ">":
		case "<":
			resizeCurrent(
				editor,
				"width",
				windowSize(editor, "width") + (key === ">" ? 1 : -1) * (count ?? 1),
			);
			return;
		case "_":
		case "<C-_>":
			resizeCurrent(
				editor,
				"height",
				count === undefined ? Infinity : count + 1,
			);
			return;
		case "|":
			resizeCurrent(editor, "width", count ?? Infinity);
			return;
		case "=":
			equalize(editor.layout.tree);
			editor.term.rows = undefined;
			return;
		case "q":
		case "<C-q>":
			Commands.ex(editor, "q");
			return;
		case "c":
		case "<C-c>":
			if (editor.treeFocused) {
				Sidebar.closeTree(editor);
			} else {
				closeWindow(editor, false);
			}
			return;
	}
}
