// The sidebar: the tree's rows shown as a buffer's lines in a window of
// their own, the keys that are the tree's there, and what the tree asks of
// the editor in turn. The tree itself, which knows nothing of the editor,
// is in tree.ts.
import {basename, isAbsolute, relative, resolve} from "node:path";

import {Buffer} from "./buffer.ts";
import * as Buffers from "./buffers.ts";
import * as CommandLine from "./cmdline.ts";
import * as Commands from "./commands.ts";
import {
	type Editor,
	type KeyReader,
	MAX_RECENT,
	NO_MARKS,
	type Parsed,
	RECENT_BOOST,
	TREE,
	TREE_NORMAL,
	TREE_OPENERS,
} from "./editor.ts";
import * as Folding from "./folding.ts";
import {normal as normalKeys} from "./keys.ts";
import * as Operators from "./operators.ts";
import type {PickerItem} from "./picker.ts";
import * as Plugging from "./plugging.ts";
import * as Screen from "./screen.ts";
import * as Tabs from "./tabs.ts";
import {displayCol, escapeVim} from "./text.ts";
import {
	type Entry,
	FileTree,
	type FindOptions,
	TREE_KEYS,
	type TreeAction,
} from "./tree.ts";
import * as Visual from "./visual.ts";
import * as Windows from "./windows.ts";
import type {EditorWindow} from "./windows.ts";

export interface SidebarState {
	// What shows beside the text or over it: the tree and its lists, a menu, a
	// popup, an image, the terminal.
	tree: FileTree | undefined;
	open: boolean;
	findOpened: boolean;
	// The tree's rows are a buffer's lines, shown in a window of its own
	// that's no part of the layout. The tree says what the rows are and
	// which is in hand, and the buffer's cursor is how that one is moved.
	window: EditorWindow | undefined;
	// The rows its buffer was last written from.
	drawn: FileTree["rows"] | undefined;
	// What the tree's last command asks of the editor.
	did: TreeAction | undefined;
}

export function openTree(editor: Editor, dir?: string, fresh = false): void {
	const list = editor.host.list?.bind(editor.host) ?? ((): Entry[] => []);
	const root = dir
		? resolve(editor.cwd(), dir)
		: (editor.sidebar.tree?.root ?? editor.cwd());
	if (!editor.sidebar.tree || fresh) {
		const base = editor.sidebar.tree?.base;
		editor.sidebar.tree = new FileTree(root, list);
		editor.sidebar.tree.home = editor.host.home;
		if (base) {
			editor.sidebar.tree.startFind(base.command, base.items, base.options);
		}
	} else if (dir) {
		editor.sidebar.tree.setRoot(root);
		editor.sidebar.tree.cursor = editor.sidebar.tree.rootIndex();
	}
	Plugging.tell(editor, "refresh");
	editor.sidebar.open = true;
	Windows.focusPane(editor, "tree");
	takeTreeError(editor);
}

export function closeTree(editor: Editor): void {
	editor.sidebar.open = false;
	editor.sidebar.findOpened = false;
	// A list to go back to is still there when the tree shows again.
	if (editor.sidebar.tree?.finder && !editor.sidebar.tree.keep) {
		editor.sidebar.tree.stopFind();
	}
	Windows.focusPane(editor, "editor");
	if (editor.sidebar.tree) {
		editor.sidebar.tree.zoomed = false;
	}
}

export function treePane(editor: Editor): EditorWindow {
	if (!editor.sidebar.window) {
		const buffer = new Buffer(0);
		buffer.page = "Tree";
		buffer.tabular = true;
		const at = {line: 0, col: 0};
		editor.sidebar.window = {
			id: TREE,
			buffer,
			cursor: at,
			anchor: {...at},
			top: 0,
			left: 0,
			width: 30,
			height: 20,
			want: 0,
			keepWant: false,
			scrolled: false,
			skip: 0,
			jumps: [],
			jumpIndex: 0,
			expanded: [],
			lastVisual: undefined,
			openFoldAtCursor: false,
			alternate: undefined,
		};
	}
	return editor.sidebar.window;
}

// Writes the tree's rows as the buffer's lines, with the cursor on the
// row the tree has in hand. The tree's window is the one shown.
export function drawTree(editor: Editor): void {
	const tree = editor.sidebar.tree!;
	// The tree makes its rows anew whenever anything of them changes.
	if (editor.sidebar.drawn !== tree.rows) {
		editor.sidebar.drawn = tree.rows;
		const text = tree.rows.map((row) => tree.rowText(row).text);
		if (
			text.length !== editor.buffer.lines.length ||
			text.some((row, line) => row !== editor.buffer.lines[line])
		) {
			editor.load(text.join("\n"));
		}
	}
	if (editor.window.cursor.line !== tree.cursor) {
		const line = Math.max(0, Math.min(editor.buffer.last, tree.cursor));
		const row = tree.rows[line];
		editor.window.cursor = {
			line,
			col: Math.min(
				row ? tree.rowText(row).name : 0,
				Math.max(0, editor.buffer.lines[line].length - 1),
			),
		};
		editor.window.want = displayCol(
			editor.buffer.lines[line],
			editor.window.cursor.col,
			editor.options.tabstop,
		);
	}
	Screen.clampCursor(editor);
}

// Does something in the tree's buffer, and has the tree take the row
// the cursor is left on.
export function inTree<T>(editor: Editor, run: () => T): T {
	const tree = editor.sidebar.tree!;
	return Windows.withWindow(editor, TREE, () => {
		drawTree(editor);
		Folding.settleFolds(editor);
		const result = run();
		tree.cursor = Math.max(
			0,
			Math.min(tree.rows.length - 1, editor.window.cursor.line),
		);
		return result;
	});
}

// Reads again what the tree shows, as other programs may have changed
// it: the folders that are open, and what git says of the files. Whether
// its rows are other than they were.
export function watchTree(editor: Editor): boolean {
	const tree = editor.sidebar.tree;
	if (!tree || !editor.sidebar.open || editor.mode !== "normal") {
		return false;
	}
	const shown = (): string =>
		tree.rows.map((row) => tree.rowText(row).text).join("\n");
	const before = shown();
	// A list's rows are what was found, not what the folders hold, and
	// reading every folder it shows again is slow where there are many.
	if (!tree.finder) {
		tree.refreshAll();
	}
	Plugging.tell(editor, "watch");
	return shown() !== before;
}

// How a row of the tree is drawn: what kind of row it is, what a list
// leaves out, what git says of its file, and the letters a search for
// a file matched.
export function treeMarks(
	editor: Editor,
	line: number,
): Array<[string, number, number]> {
	const tree = editor.sidebar.tree;
	const row = tree?.rows[line];
	if (!tree || !row) {
		return NO_MARKS;
	}
	const info = tree.rowText(row);
	const end = info.text.length;
	const marks: Array<[string, number, number]> = [];
	if (info.kind) {
		marks.push([info.kind, 0, end]);
	}
	if (info.faint) {
		marks.push(["faint", 0, end]);
	}
	if (row.kind === "node") {
		if (row.node.more) {
			marks.push(["collapsed", info.name, end]);
		} else {
			const tone = Plugging.fileTone(editor, row.node.path);
			if (tone) {
				marks.push([`git-${tone}`, info.name, end]);
			}
		}
		for (const at of row.node.positions ?? []) {
			marks.push(["match", info.name + at, info.name + at + 1]);
		}
	}
	if (line === editor.window.cursor.line) {
		marks.push(["cursorline", 0, end]);
	}
	return marks;
}

// What to show at the end of a file's row in the tree: what its list
// says of it, as what a review's branch changed in it, or else how many
// lines it has.
export function treeCount(editor: Editor, line: number): string {
	const row = editor.sidebar.tree?.rows[line];
	if (
		row?.kind !== "node" || row.node.directory || row.node.line !== undefined
	) {
		return "";
	}
	if (row.node.detail) {
		return row.node.detail;
	}
	const lines = editor.host.lineCount?.(row.node.path);
	return lines === undefined ? "" : String(lines);
}

// Does something with the tree's buffer the one in hand, as the view
// does to draw it.
export function withTree<T>(editor: Editor, run: () => T): T | undefined {
	return editor.sidebar.tree ? inTree(editor, run) : undefined;
}

export function setTreeSize(
	editor: Editor,
	width: number,
	height: number,
): void {
	if (editor.sidebar.tree) {
		inTree(editor, () => Screen.setSize(editor, width, height));
	}
}

// Where the tree's window is in its rows: the first one shown, and
// the cursor's column.
export function treeView(editor: Editor): {top: number; col: number} {
	return editor.sidebar.tree
		? inTree(editor, () => {
			Screen.fixView(editor);
			return {top: editor.window.top, col: editor.window.cursor.col};
		})
		: {top: 0, col: 0};
}

export function clickTree(
	editor: Editor,
	row: number,
	column: number,
	detail: number,
): void {
	if (!editor.sidebar.tree || editor.mode === "cmdline") {
		return;
	}
	if (editor.selecting) {
		Visual.exitVisual(editor);
	}
	editor.keys.pending = [];
	Windows.focusPane(editor, "tree");
	treeAction(
		editor,
		editor.sidebar.tree.click(treeView(editor).top + row, column, detail),
	);
}

export function scrollTree(editor: Editor, lines: number): void {
	if (editor.sidebar.tree) {
		inTree(editor, () => Screen.scrollLines(editor, lines));
	}
}

export function takeTreeError(editor: Editor): void {
	if (editor.sidebar.tree?.error) {
		editor.error(editor.sidebar.tree.error);
		editor.sidebar.tree.error = undefined;
	}
}

export function treeKey(editor: Editor, key: string): void {
	const tree = editor.sidebar.tree!;
	// As a key does in any window: after it the view follows the cursor
	// again, where a scroll had the cursor follow the view.
	treePane(editor).scrolled = false;
	const waiting = editor.keys.pending.length > 0;
	// A key that goes to another pane ends a selection first.
	if (!waiting && key === "<C-w>") {
		Windows.dropSelection(editor);
	}
	const selecting = editor.selecting;
	if (
		!waiting &&
		!selecting &&
		!tree.typing &&
		(key === "<C-s>" || key === "<C-t>" || key === "<C-q>")
	) {
		Windows.focusPane(editor, "editor");
		editor.feed(key);
		return;
	}
	const query = tree.finder?.query;
	let action: TreeAction | undefined;
	if (tree.typing) {
		action = tree.findKey(key);
	} else if (
		!waiting &&
		!selecting &&
		(key === "<Esc>" || key === "<C-c>" || (key === "q" && !tree.typing)) &&
		tree.finder
	) {
		// q on a base list ends it. Any other goes, and its command is a
		// step ahead, to be run again. A list of lines leaves the tree
		// showing, whether or not the tree was opened to show it.
		if (
			key === "q" && tree.base && parseBase(tree.base.command) === tree.name
		) {
			tree.endBase();
		} else {
			const again = tree.again;
			if (again) {
				tree.ahead.unshift(again);
			}
			if (tree.keep) {
				editor.sidebar.findOpened = false;
			}
			tree.stopFind();
		}
		action = {type: "stop-find"};
	} else {
		// Any other key is read as the buffer's.
		action = inTree(editor, () => {
			editor.sidebar.did = undefined;
			if (selecting) {
				Visual.visualKey(editor, key);
			} else {
				editor.normalKey(key);
			}
			Folding.settleFolds(editor);
			// A fold that was shut is a folder shut: its rows go, and are
			// read again when it's next opened.
			const shut = editor.buffer.folds.list.filter((fold) => fold.closed)
				.map((fold) => fold.from);
			if (shut.length) {
				tree.cursor = editor.window.cursor.line;
				tree.close(shut);
				drawTree(editor);
				Folding.settleFolds(editor);
			}
			Screen.clampCursor(editor);
			Screen.fixView(editor);
			return editor.sidebar.did;
		});
	}
	treeAction(editor, action);
	if (tree.finder?.live && tree.finder.query !== query) {
		editor.runSearch();
	}
	if (!waiting && !selecting && (key === "r" || key === "R")) {
		Plugging.tell(editor, "refresh");
	}
}

export function treeAction(
	editor: Editor,
	action: TreeAction | undefined,
): void {
	takeTreeError(editor);
	if (!action) {
		return;
	}
	// A list may show a page of its own in place of a file.
	const pages = editor.sidebar.tree?.pages;
	const name = pages && action.type === "open" && !action.split
		? pages.get(action.path)
		: undefined;
	const page = name === undefined
		? undefined
		: editor.buffers.find((each) => each.page === name);
	if (page) {
		Windows.focusPane(editor, "editor");
		editor.setJump();
		Buffers.useBuffer(editor, page);
		if (action.type === "open" && action.stay && editor.sidebar.open) {
			Windows.focusPane(editor, "tree");
		}
		return;
	}
	switch (action.type) {
		case "open":
			if (action.split === "tab") {
				if (editor.host.isDirectory?.(action.path)) {
					return;
				}
				const from = editor.layout.tabIndex;
				Tabs.newTab(editor, editor.displayPath(action.path));
				if (action.line !== undefined) {
					editor.goTo(
						editor.displayPath(action.path),
						action.line,
						action.col ?? 0,
					);
				}
				if (action.stay) {
					Tabs.goTab(editor, from);
					if (editor.sidebar.open) {
						Windows.focusPane(editor, "tree");
					}
				}
				return;
			}
			if (action.line !== undefined) {
				Windows.focusPane(editor, "editor");
				if (action.split) {
					Windows.split(editor, action.split);
				}
				editor.setJump();
				if (
					editor.goTo(
						editor.displayPath(action.path),
						action.line,
						action.col ?? 0,
					)
				) {
					editor.window.want = displayCol(
						editor.buffer.lines[editor.window.cursor.line],
						editor.window.cursor.col,
						editor.options.tabstop,
					);
				}
				foundFile(editor, action.path);
				if (action.stay && editor.sidebar.open) {
					Windows.focusPane(editor, "tree");
				}
				return;
			}
			if (action.split) {
				Windows.split(editor, action.split, editor.displayPath(action.path));
				foundFile(editor, action.path);
				if (action.stay && editor.sidebar.open) {
					Windows.focusPane(editor, "tree");
				}
				return;
			}
			if (editor.sidebar.tree?.finder) {
				editor.setJump();
			}
			if (editor.openPath(action.path)) {
				foundFile(editor, action.path);
				if (!action.stay) {
					Windows.focusPane(editor, "editor");
					if (editor.sidebar.tree) {
						editor.sidebar.tree.zoomed = false;
					}
				}
			}
			return;
		case "open-all": {
			// Each goes in a tab of its own, and the first is the one in
			// hand. A tab with nothing in it yet takes the first.
			const {paths} = action;
			if (!paths.length) {
				editor.error("No files selected");
				return;
			}
			Windows.focusPane(editor, "editor");
			Windows.show(editor, editor.layout.current);
			let first: number | undefined;
			for (const path of paths) {
				if (
					first === undefined &&
					editor.buffer.untouched &&
					editor.layout.windows.length === 1
				) {
					Commands.edit(editor, editor.displayPath(path), false);
				} else {
					Tabs.newTab(editor, editor.displayPath(path));
				}
				first ??= editor.layout.tabIndex;
			}
			Tabs.goTab(editor, first!);
			foundFile(editor, paths[0]);
			editor.info(
				paths.length === 1
					? `"${editor.displayPath(paths[0])}"`
					: `${paths.length} files opened in tabs (gt for the next)`,
			);
			return;
		}
		case "find":
			findInTree(editor);
			return;
		case "stop-find":
			if (editor.sidebar.findOpened) {
				closeTree(editor);
			}
			return;
		case "close":
			closeTree(editor);
			return;
		case "cmdline":
			CommandLine.startCmdline(editor, ":");
			return;
		case "search": {
			// * and # look for the row's name, as n and N then do.
			const pattern = escapeVim(action.name);
			editor.search.last = {pattern, forward: action.key === "*"};
			editor.command.history["/"].push(pattern);
			for (let i = 0; i < action.count; i++) {
				treeKey(editor, "n");
			}
			return;
		}
		case "window":
			Windows.windowCommand(editor, action.key);
			return;
		case "tab":
			Tabs.goTab(editor, action.index);
			if (editor.sidebar.open) {
				Windows.focusPane(editor, "tree");
			}
			return;
		case "cd":
			Commands.changeDirectory(editor, action.path);
			return;
		case "menu":
			fileMenu(editor, action);
			return;
	}
}

// NERDTree's m: what can be done to the files in hand, each a key, and
// then a question about it with its answer filled in to change. Esc leaves
// either.
function fileMenu(
	editor: Editor,
	{key, paths, directory}: {key: string; paths: string[]; directory: boolean},
): void {
	if (!paths.length) {
		editor.error("No files selected");
		return;
	}
	const shown = paths.map((path) => editor.displayPath(path));
	const [path] = shown;
	const many = shown.length > 1;
	const what = many ? `${shown.length} files and folders` : path;
	const dir = directory && !many
		? `${path}/`
		: path.slice(0, path.length - basename(path).length);
	const run = (command: string, names: string[]): void => {
		Commands.ex(
			editor,
			[command, ...names.map((name) => name.replaceAll(" ", "\\ "))].join(" "),
		);
	};
	const confirm = (question: string, done: () => void): void => {
		editor.command.choice = {
			lines: [`${question} (y/N)`],
			done: (answer) => {
				if (answer === "y" || answer === "Y") {
					done();
				}
			},
		};
	};
	const choose = (chosen: string): void => {
		switch (chosen) {
			case "a":
				CommandLine.ask(
					editor,
					["Add a file, or a folder with a name ending in /:"],
					dir === "./" ? "" : dir,
					(name) => {
						if (name && name !== dir) {
							run("treeadd", [name]);
						}
					},
				);
				return;
			case "m":
			case "c": {
				const verb = chosen === "m" ? "Move" : "Copy";
				const command = chosen === "m" ? "treemove" : "treecopy";
				// Several go into a folder; one goes to a path of its own.
				CommandLine.ask(
					editor,
					[many ? `${verb} ${what} into the folder:` : `${verb} ${path} to:`],
					many ? dir || "./" : path,
					(to) => {
						if (!to || (!many && to === path)) {
							return;
						}
						if (!many && !to.endsWith("/") && editor.host.exists(to)) {
							confirm(`${to} is there already. Write over it?`, () =>
								run(`${command}!`, [path, to]));
							return;
						}
						run(command, [...shown, many && !to.endsWith("/") ? `${to}/` : to]);
					},
				);
				return;
			}
			case "d":
				confirm(`Delete ${what}?`, () => run("treedelete", shown));
				return;
		}
	};
	if (key) {
		choose(key);
		return;
	}
	editor.command.choice = {
		lines: [
			`${what}:`,
			...(many ? [] : ["  (a)dd a file or folder"]),
			`  (m)ove${many ? "" : " or rename"}`,
			"  (c)opy",
			"  (d)elete",
		],
		done: choose,
	};
}

export function foundFile(editor: Editor, path: string): void {
	const tree = editor.sidebar.tree;
	if (!tree?.finder || tree.keep) {
		return;
	}
	tree.stopFind();
	tree.reveal(path);
	if (editor.sidebar.findOpened) {
		closeTree(editor);
	}
}

export function focusTreeFind(editor: Editor): void {
	if (editor.sidebar.tree?.finder) {
		editor.sidebar.tree.focusField();
		Windows.focusPane(editor, "tree");
	} else {
		findInTree(editor);
	}
}

export function findInTree(editor: Editor, query = "", typing = true): void {
	if (!editor.host.listFiles) {
		editor.error("Can't list files here");
		return;
	}
	const current = editor.buffer.path;
	const rank = new Map(
		editor.session.recent.map((path, index) => [path, index]),
	);
	const items = editor.host.listFiles().map((path, index) => {
		const full = resolve(editor.cwd(), path);
		const recent = full === current ? undefined : rank.get(full);
		const boost = full === current
			? -RECENT_BOOST
			: recent === undefined ? 0 : RECENT_BOOST * (1 - recent / MAX_RECENT);
		const order = full === current ? Infinity : recent ?? MAX_RECENT + index;
		return {item: {label: path, path: full, boost}, order};
	});
	items.sort((a, b) => a.order - b.order);
	showInTree(editor, `/${query}`, items.map(({item}) => item), {
		browse: true,
		typing,
	});
}

export function showInTree(
	editor: Editor,
	command: string,
	items: PickerItem[],
	options: FindOptions = {},
): FileTree | undefined {
	const wasOpen = editor.sidebar.open;
	openTree(editor);
	const tree = editor.sidebar.tree;
	if (!tree || !editor.sidebar.open) {
		return undefined;
	}
	if (!wasOpen) {
		editor.sidebar.findOpened = true;
	}
	const listed = treeItems(editor, items);
	// A list's files outside the folder the tree shows would be left out:
	// the tree shows where Dim is, if that holds them.
	const cwd = editor.cwd();
	const within = (dir: string, path: string): boolean => {
		const rel = relative(dir, path);
		return !rel.startsWith("..") && !isAbsolute(rel);
	};
	const outside = listed.filter((item) =>
		item.root === undefined && !within(tree.root, item.path!));
	if (outside.length && outside.every((item) => within(cwd, item.path!))) {
		tree.setRoot(cwd);
	}
	const {listFiles} = editor.host;
	tree.startFind(command, listed, {
		spare:
			listFiles &&
			(() =>
				listFiles().map((path) => ({
					label: path,
					path: resolve(editor.cwd(), path),
					faint: true,
				}))),
		...options,
	});
	return tree;
}

// The name a list's command gives it.
export function parseBase(command: string): string {
	return command.replace(/^:/, "").split(" ")[0].toLowerCase();
}

export function treeItems(editor: Editor, items: PickerItem[]): PickerItem[] {
	return items.flatMap((item) =>
		(item.path === undefined
			? []
			: [{...item, path: resolve(editor.cwd(), item.path)}]));
}

// The keys of the tree's buffer: the tree's own commands, and of the
// editor's, those that move the cursor and scroll.
export function parseTree(
	editor: Editor,
	key: string,
	k: KeyReader,
	count: number | undefined,
	register: string | undefined,
): Parsed | null {
	const tree = editor.sidebar.tree!;
	if (key === "c" || key === "d" || key === "<C-w>") {
		key += k.next();
	}
	// A folder is a fold once it's open, and the fold keys shut it. One
	// that's shut has nothing under it yet, so the keys that would open
	// a fold open the folder.
	const enter = key === "o" || key === "<CR>";
	const heading =
		count === undefined &&
		!(enter && tree.entered(editor.window.cursor.line))
			? Folding.headingKey(editor, enter ? "<CR>" : key)
			: undefined;
	if (heading) {
		return {run: () => Folding.runFoldCommand(editor, heading, 1)};
	}
	const opens = tree.shut(editor.window.cursor.line)
		? TREE_OPENERS[key]
		: undefined;
	key = opens ?? key;
	if (opens || TREE_KEYS.has(key) || key.startsWith("<C-w>")) {
		return {
			run: () => {
				tree.cursor = editor.window.cursor.line;
				editor.sidebar.did = tree.run(key, count);
				drawTree(editor);
			},
		};
	}
	// The tree is every tab's, so the keys that change tab work in it. The
	// change waits until the key is done with the tree's own window.
	if (key === "gt" || key === "gT") {
		const index = key === "gT"
			? editor.layout.tabIndex - (count ?? 1)
			: count === undefined ? editor.layout.tabIndex + 1 : count - 1;
		return {
			run: () => {
				editor.sidebar.did = {type: "tab", index};
			},
		};
	}
	const scroll = editor.parseScroll(key, count);
	if (scroll) {
		return scroll;
	}
	const motion = editor.parseMotion(key, k);
	if (motion) {
		return {run: () => editor.moveBy(motion, count)};
	}
	// Rows are selected and copied as text is. Nothing changes them.
	if (key === "y") {
		return Operators.parseOperator(editor, key, k, register, count);
	}
	return TREE_NORMAL.has(key)
		? normalKeys[key](editor, {key, k, count, n: count ?? 1, register})
		: null;
}

export function treeCommand(editor: Editor, name: string, arg: string): void {
	switch (name) {
		case "tree":
			openTree(editor, arg || editor.cwd(), true);
			return;
		case "treetoggle":
			if (editor.sidebar.open) {
				closeTree(editor);
			} else {
				openTree(editor, arg || undefined);
			}
			return;
		case "treefocus":
			if (editor.sidebar.open) {
				Windows.focusPane(editor, "tree");
			} else {
				openTree(editor);
			}
			return;
		case "treeclose":
			closeTree(editor);
			return;
		case "treecwd":
			openTree(editor, editor.cwd());
			return;
		case "treerefresh":
			Plugging.tell(editor, "refresh");
			editor.sidebar.tree?.refreshAll();
			takeTreeError(editor);
			return;
		case "treefind": {
			if (!editor.buffer.path) {
				editor.error("No file to find in the tree");
				return;
			}
			const path = editor.buffer.path;
			openTree(editor);
			if (editor.sidebar.tree && !editor.sidebar.tree.reveal(path)) {
				editor.error(`${editor.buffer.filename} isn't in the tree`);
			}
			return;
		}
	}
	editor.error(`E492: Not an editor command: ${name}`);
}
