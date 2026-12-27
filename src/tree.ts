import {basename, dirname, isAbsolute, join, relative, sep} from "node:path";

import {editText, Picker, type PickerItem} from "./picker.ts";
import type {Folded} from "./plugin.ts";

export interface Entry {
	name: string;
	directory: boolean;
}

export interface TreeNode {
	path: string;
	name: string;
	directory: boolean;
	depth: number;
	positions?: number[];
	group?: boolean;
	line?: number;
	col?: number;
	detail?: string;
	// A row of an outline: its place in it, and whether it has rows below.
	key?: string;
	expandable?: boolean;
	kind?: string;
	// A file or folder a list leaves out, shown in its folder all the same.
	rest?: boolean;
	// The row that stands for all a folder has that its list leaves out.
	more?: boolean;
	faint?: boolean;
	// The folder a file is in, shown after its name, for a list that
	// isn't drawn as a tree.
	folder?: string;
}

// A list with its own shape, as :deps makes: each row finds the rows
// below it when it is first opened.
export interface OutlineNode {
	id: string;
	name: string;
	detail?: string;
	kind?: string;
	path: string;
	line?: number;
	col?: number;
	children?: () => OutlineNode[];
}

// How a list was when it went: the folders shut, the rows of others
// shown, and where the cursor was.
interface Kept {
	closed: Set<string>;
	unfolded: Set<string>;
	cursor: number;
}

// How many lists' commands are kept to go back to.
const PAST = 10;

// How each tree's base lists were when they were ended, by their commands.
const remembered = new WeakMap<FileTree, Map<string, Kept>>();

export interface FindOptions {
	browse?: boolean;
	keep?: boolean;
	live?: boolean;
	typing?: boolean;
	fixed?: boolean;
	outline?: OutlineNode;
	// What to call the files the list leaves out: "more" unless said.
	others?: string;
	// Pages to show in place of files when they're chosen, by path.
	pages?: Map<string, string>;
	// The list stands in for the tree until it's ended: another list or
	// hiding the tree leaves it to come back, and q on it ends it. Then
	// this is called.
	base?: boolean;
	closed?: () => void;
	// False for a list no command typed again would make.
	again?: boolean;
}

export type TreeRow =
	{kind: "help"; text: string} |
	{kind: "blank"} |
	{kind: "up"} |
	{kind: "root"} |
	{kind: "node"; node: TreeNode};

export type TreeAction =
	{
		type: "open";
		path: string;
		stay: boolean;
		// A pane beside or below to open it in, or a tab of its own.
		split?: "row" | "column" | "tab";
		line?: number;
		col?: number;
	} |
	// Every file of the rows selected.
	{type: "open-all"; paths: string[]} |
	{type: "close"} |
	{type: "cmdline"} |
	{type: "search"; key: string; name: string; count: number} |
	{type: "find"} |
	{type: "stop-find"} |
	{type: "window"; key: string} |
	// Another tab, by its place among them.
	{type: "tab"; index: number} |
	// m then a, m, d or c: add under, move, delete or copy the row's file.
	{type: "menu"; key: string; paths: string[]; directory: boolean} |
	// Takes back the last change made to the files, or makes it again.
	{type: "cd"; path: string};

export interface RowText {
	text: string;
	name: number;
	kind: string;
	faint?: boolean;
	// Where the folder after a file's name starts.
	folder?: number;
}

const HELP = [
	"Dim file tree (? hides this)",
	"o, Enter: open file or folder",
	"go: open file, stay here",
	"s, i: open beside, open below",
	"O: open folder and all below",
	"l h: open, close the folder",
	"zo zc za zM: as folds are",
	"x: close parent folder",
	"X: close all folders below",
	"p: parent    P: root",
	"K: first     J: last child",
	"C: make this the root",
	"cd: work in this folder",
	"m: add, move, copy, delete",
	"dd: delete   y, yy: copy paths",
	"u: root up   U: up, keep open",
	"r: refresh   R: refresh all",
	"I: hidden files  F: files",
	"/: find a file  Tab: to the tree",
	"n N: next  * #: name",
	"A: zoom      q, Ctrl-n: close",
	"Ctrl-w w: other window",
];

const MAX_RECURSIVE_OPEN = 500;

// The keys that are the tree's own in its buffer. Any other is the
// buffer's, if it only moves about.
export const TREE_KEYS = new Set([
	"<C-j>",
	"<C-k>",
	"<C-p>",
	"o",
	"<CR>",
	"go",
	"s",
	"gs",
	"i",
	"gi",
	"t",
	"T",
	"O",
	"x",
	"X",
	"p",
	"P",
	"K",
	"J",
	"C",
	"u",
	"U",
	"m",
	"dd",
	"-",
	"cd",
	"r",
	"R",
	"I",
	"F",
	"A",
	"?",
	"q",
	"<C-n>",
	":",
	"/",
	"<Tab>",
	"*",
	"#",
]);

const ALIASES: Record<string, string> = {search: "grep", references: "refs"};

// The command that makes a list: "/text" for files, or ":name text" as on
// the command line.
function parseField(text: string): {name: string; arg: string} {
	if (text.startsWith("/")) {
		return {name: "files", arg: text.slice(1)};
	}
	const match = /^:\s*([a-zA-Z]+)(?:\s(.*))?$/.exec(text);
	if (!match) {
		return {name: "", arg: ""};
	}
	const name = match[1].toLowerCase();
	return {name: ALIASES[name] ?? name, arg: match[2] ?? ""};
}

export class FileTree {
	root: string;
	// The home folder, shown as ~ in the root's row.
	home?: string;
	expanded: Set<string>;
	showHidden: boolean;
	showFiles: boolean;
	help: boolean;
	zoomed: boolean;
	// The row in hand. The rows are shown as a buffer's lines, and this
	// follows that buffer's cursor.
	cursor: number;
	rows: TreeRow[];
	error: string | undefined;
	finder: Picker | undefined;
	// What's typed in the box to narrow the list: for files and :grep,
	// what's looked for.
	query: string;
	queryCursor: number;
	// The command that made the list.
	command: string;
	// The commands of the lists there were before the one showing, the
	// nearest last, and of those stepped back from, the nearest first. A
	// list is gone back to by running its command again.
	past: string[];
	ahead: string[];
	// The command being run again, whose list is no new one when it comes.
	awaited: string | undefined;
	typing: boolean;
	browse: boolean;
	keep: boolean;
	pages: Map<string, string> | undefined;
	base:
		{command: string; items: PickerItem[]; options: FindOptions; kept?: Kept} |
		undefined;

	name: string;
	fixed: boolean;
	options: FindOptions;
	list: (path: string) => Entry[];
	shown: string;
	listed: PickerItem[];
	folded: Folded[] | undefined;
	placedRoot: string | undefined;
	// Folders outside the root that a list shows places under, at the top
	// of it, by the names they're shown by.
	outside: Map<string, string>;
	cache: Map<string, Entry[]>;
	outline: OutlineNode | undefined;
	opened: Set<string>;
	below: Map<string, OutlineNode[]>;
	// The folders of a list showing what else they hold.
	unfolded: Set<string>;
	others: string;
	// The files and folders of a list that are shut over their rows.
	closed: Set<string>;

	constructor(root: string, list: (path: string) => Entry[]) {
		this.expanded = new Set<string>();
		this.showHidden = false;
		this.showFiles = true;
		this.help = false;
		this.zoomed = false;
		this.cursor = 0;
		this.rows = [];
		this.query = "";
		this.queryCursor = 0;
		this.command = "";
		this.past = [];
		this.ahead = [];
		this.typing = false;
		this.browse = false;
		this.keep = false;
		this.name = "";
		this.fixed = false;
		this.options = {};
		this.shown = "";
		this.listed = [];
		this.cache = new Map<string, Entry[]>();
		this.opened = new Set<string>();
		this.below = new Map<string, OutlineNode[]>();
		this.unfolded = new Set<string>();
		this.others = "more";
		this.closed = new Set<string>();
		this.root = root;
		this.outside = new Map();
		this.list = list;
		this.rebuild();
		this.cursor = Math.min(this.rows.length - 1, this.rootIndex() + 1);
	}

	get finding(): boolean {
		return this.finder !== undefined &&
			(!this.browse || this.finder.query.trim() !== "");
	}

	// What the list is, in words: its name, and what it was asked about.
	get title(): string {
		return this.fixed && this.shown.trim()
			? `${this.name} ${this.shown.trim()}`
			: this.name;
	}

	// The command that would make the list showing again, if it's one to
	// go back to: a list that stays after a place is chosen from it, made by
	// a command, and not the one standing in for the tree.
	get again(): string | undefined {
		if (
			!this.finder ||
			!this.keep ||
			this.options.again === false ||
			this.base?.command === this.command
		) {
			return undefined;
		}
		return this.fixed ? this.command : `:${this.name} ${this.query}`.trimEnd();
	}

	// Which of the lists is showing, and of how many: nothing to say when
	// there's only the one.
	get position(): string {
		const count = this.past.length + this.ahead.length + 1;
		return this.again && count > 1 ? `${this.past.length + 1}/${count}` : "";
	}

	setQuery(text: string): void {
		this.query = text;
		this.queryCursor = text.length;
		this.finder?.setQuery(text);
	}

	rootIndex(): number {
		return this.rows.findIndex((row) => row.kind === "root");
	}

	rowText(row: TreeRow): RowText {
		switch (row.kind) {
			case "help":
				return {text: row.text, name: 0, kind: "comment"};
			case "blank":
				return {text: "", name: 0, kind: ""};
			case "up":
				return {text: ".. (up a dir)", name: 0, kind: "directory"};
			case "root": {
				const {home} = this;
				const under =
					home && (this.root === home || this.root.startsWith(`${home}/`));
				const root = under ? `~${this.root.slice(home.length)}` : this.root;
				return {
					text: root.endsWith("/") ? root : `${root}/`,
					name: 0,
					kind: "treeroot",
				};
			}
			case "node": {
				const {node} = row;
				const indent = "  ".repeat(node.depth);
				const detail = node.detail ? `  ${node.detail}` : "";
				if (node.more) {
					return {
						text: `${indent}  ${node.name}`,
						name: indent.length + 2,
						kind: "",
						faint: true,
					};
				}
				if (node.key !== undefined) {
					const arrow = !node.expandable
						? "  "
						: this.opened.has(node.key) ? "▾ " : "▸ ";
					return {
						text: `${indent}${arrow}${node.name}${detail}`,
						name: indent.length + 2,
						kind: node.kind ?? "",
					};
				}
				const folder = node.folder ? `  ${node.folder}` : "";
				if (node.group) {
					const head = `${indent}${this.closed.has(node.path) ? "▸" : "▾"} ${node.name}`;
					return {
						text: `${head}${folder}`,
						name: indent.length + 2,
						kind: "",
						folder: folder ? head.length : undefined,
					};
				}
				if (node.line !== undefined) {
					return {
						text: `${indent}  ${node.name}${detail}`,
						name: indent.length + 2,
						kind: "",
						faint: node.faint,
					};
				}
				if (node.directory) {
					const arrow = (this.finding && !node.rest
						? !this.closed.has(node.path)
						: this.expanded.has(node.path))
						? "▾ "
						: "▸ ";
					return {
						text: `${indent}${arrow}${node.name}/`,
						name: indent.length + 2,
						kind: "directory",
						faint: node.rest,
					};
				}
				// A file's detail is at the row's end, where its length is.
				const head = `${indent}  ${node.name}`;
				return {
					text: `${head}${folder}`,
					name: indent.length + 2,
					kind: "",
					faint: node.rest,
					folder: folder ? head.length : undefined,
				};
			}
		}
	}

	// The files and folders on the rows from one to another, each once,
	// less those in a folder that's there too.
	paths(from: number, to: number): string[] {
		const paths = this.rows.slice(from, to + 1).flatMap((row) =>
			(row.kind === "node" && !row.node.more && row.node.key === undefined
				? [row.node.path]
				: []));
		return [...new Set(paths)].filter(
			(path) => !paths.some((other) => path.startsWith(other + sep)),
		);
	}

	// The files on the rows from one to another, each once.
	files(from: number, to: number): string[] {
		const paths = this.rows.slice(from, to + 1).flatMap((row) =>
			(row.kind === "node" &&
				!row.node.directory &&
				!row.node.more &&
				row.node.key === undefined
				? [row.node.path]
				: []));
		return [...new Set(paths)];
	}

	selected(): TreeNode | undefined {
		const row = this.rows[this.cursor];
		return row?.kind === "node" ? row.node : undefined;
	}

	// With fixed, the command's text names the list (the word :refs asked
	// about); otherwise it narrows the list.
	startFind(
		command: string,
		items: PickerItem[],
		options: FindOptions = {},
	): void {
		const {name, arg} = parseField(command);
		const here = this.again;
		const same = (other: string | undefined): boolean => {
			const parsed = other === undefined ? undefined : parseField(other);
			return parsed?.name === name && parsed.arg.trim() === arg.trim();
		};
		const fresh = !same(this.awaited);
		this.awaited = undefined;
		if (fresh && !same(here)) {
			// A list of its own kind takes the place of the one showing,
			// which is then the one before it; any other only covers it.
			if (options.keep && !options.base) {
				this.past.push(...(here ? [here] : []), ...this.ahead.splice(0));
				this.past.splice(0, this.past.length - PAST);
			} else if (here) {
				this.ahead.unshift(here);
			}
		}
		this.keepBase();
		this.pages = options.pages;
		// A base list is as it was left: when it comes back from under
		// another list, and when it's started again after it was ended.
		const kept = options.base
			? (this.base?.command === command ? this.base.kept : undefined) ??
				remembered.get(this)?.get(command)
			: undefined;
		if (options.base) {
			this.base = {command, items, options, kept};
		}
		this.options = options;
		this.command = command;
		this.finder = new Picker(name, [], true);
		this.finder.live = options.live === true;
		this.browse = options.browse === true;
		this.finder.exact = !this.browse;
		this.keep = options.keep === true;
		this.fixed = options.fixed === true;
		this.name = name;
		this.shown = arg;
		this.outline = options.outline;
		this.opened = new Set(options.outline ? [options.outline.id] : []);
		this.below.clear();
		this.unfolded.clear();
		this.closed.clear();
		this.others = options.others ?? "more";
		this.typing = false;
		this.setQuery(this.fixed ? "" : arg);
		this.setItems(items);
		if (kept) {
			this.closed = new Set(kept.closed);
			this.unfolded = new Set(kept.unfolded);
			this.rebuild();
			this.cursor = Math.min(kept.cursor, this.rows.length - 1);
		}
		if (options.typing) {
			this.focusField();
		}
	}

	focusField(): void {
		if (!this.finder) {
			return;
		}
		this.typing = true;
		this.queryCursor = this.query.length;
	}

	setItems(items: PickerItem[]): void {
		this.listed = items;
		this.place();
		this.rebuild();
		this.toBest();
		this.fixView();
	}

	place(): void {
		this.placedRoot = this.root;
		this.outside.clear();
		this.finder?.setItems(
			this.listed.flatMap((item) => {
				if (item.path === undefined) {
					return [item];
				}
				let rel = relative(this.root, item.path);
				if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
					if (item.root === undefined) {
						return [];
					}
					// Under its own folder, by the last part of its name, with
					// a ~ after it while that's the name of something else.
					let name = basename(item.root);
					while (
						(this.outside.get(name) ?? item.root) !== item.root ||
						this.children(this.root).some((entry) => entry.name === name)
					) {
						name += "~";
					}
					this.outside.set(name, item.root);
					rel = join(name, relative(item.root, item.path));
				}
				return [
					item.line === undefined
						? {...item, label: rel}
						: {...item, group: rel},
				];
			}),
		);
	}

	toBest(): void {
		if (this.finding) {
			const index = this.rows.findIndex((row) => this.isResult(row));
			this.cursor = index >= 0 ? index : this.rootIndex();
		}
	}

	isResult(row: TreeRow | undefined): boolean {
		return row?.kind === "node" &&
			!row.node.directory &&
			!row.node.group &&
			!row.node.rest;
	}

	// A base list that's showing is about to go: which of its folders
	// were shut, and where the cursor was, are kept for when it's back.
	keepBase(): void {
		if (this.base && this.finder && this.command === this.base.command) {
			this.base.kept = {
				closed: new Set(this.closed),
				unfolded: new Set(this.unfolded),
				cursor: this.cursor,
			};
		}
	}

	stopFind(): void {
		this.keepBase();
		this.finder = undefined;
		this.outline = undefined;
		this.listed = [];
		this.query = "";
		this.queryCursor = 0;
		this.command = "";
		this.name = "";
		this.typing = false;
		this.browse = false;
		this.keep = false;
		this.fixed = false;
		this.pages = undefined;
		// A base list comes back when the list over it goes.
		if (this.base) {
			this.startFind(this.base.command, this.base.items, this.base.options);
		} else {
			this.rebuild();
		}
	}

	// Ends the base list, and tells whoever made it.
	endBase(): void {
		const closed = this.base?.options.closed;
		this.keepBase();
		if (this.base?.kept) {
			const mine = remembered.get(this) ?? new Map<string, Kept>();
			remembered.set(this, mine);
			mine.set(this.base.command, this.base.kept);
		}
		this.base = undefined;
		this.stopFind();
		closed?.();
	}

	findKey(key: string): TreeAction | undefined {
		const finder = this.finder!;
		let action: TreeAction | undefined;
		switch (key) {
			case "<Esc>":
			case "<C-c>":
			case "<C-g>":
				// As it leaves insert mode in a file: what was found stays, for
				// the tree's own keys, and a second Esc puts the tree back.
				// A list that was asked for is still there with nothing to
				// narrow it; a search with nothing to look for is over.
				if (this.query.trim() || (!this.browse && !finder.live)) {
					this.typing = false;
					break;
				}
				this.stopFind();
				return {type: "stop-find"};
			case "<CR>":
				// With nothing to choose, it leaves the box as Esc does.
				action = this.activate(false);
				if (!action) {
					this.typing = false;
				}
				break;
			case "<C-v>":
				action = this.activate(false, "row");
				break;
			case "<C-x>":
			case "<C-s>":
				action = this.activate(false, "column");
				break;
			case "<Down>":
			case "<C-n>":
			case "<C-j>":
				this.step(1);
				break;
			case "<Up>":
			case "<C-p>":
			case "<C-k>":
			case "<S-Tab>":
				this.step(-1);
				break;
			case "<PageDown>":
				this.step(10);
				break;
			case "<PageUp>":
				this.step(-10);
				break;
			case "<Tab>":
				this.typing = false;
				break;
			case "<C-l>":
				return {type: "window", key: "l"};
			default: {
				// The box's first character is where deleting backwards stops:
				// Esc is what leaves it.
				if (!this.query && (key === "<BS>" || key === "<C-h>")) {
					break;
				}
				const edited = editText(this.query, this.queryCursor, key);
				if (!edited) {
					break;
				}
				this.query = edited.text;
				this.queryCursor = edited.cursor;
				if (this.query !== finder.query) {
					finder.setQuery(this.query);
					this.rebuild();
					this.toBest();
				}
			}
		}
		this.fixView();
		return action;
	}

	click(index: number, column: number, detail: number): TreeAction | undefined {
		if (index >= this.rows.length) {
			return undefined;
		}
		this.cursor = index;
		const selected = this.rows[index];
		let action: TreeAction | undefined;
		if (detail >= 2) {
			action = this.activate(false);
		} else if (
			selected.kind === "node" &&
			(selected.node.directory || selected.node.expandable) &&
			!selected.node.more &&
			column >= selected.node.depth * 2 &&
			column < selected.node.depth * 2 + 2
		) {
			if (selected.node.key !== undefined) {
				this.toggleKey(selected.node.key);
			} else {
				this.toggle(selected.node);
			}
		}
		this.fixView();
		return action;
	}

	fixView(): void {
		this.cursor = Math.max(0, Math.min(this.rows.length - 1, this.cursor));
	}

	setRoot(path: string): void {
		this.root = path;
		this.rebuild();
	}

	reveal(path: string): boolean {
		let rel = relative(this.root, path);
		if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
			this.root = dirname(path);
			rel = basename(path);
		}
		const parts = rel.split(sep);
		let dir = this.root;
		for (const part of parts.slice(0, -1)) {
			dir = join(dir, part);
			this.expanded.add(dir);
		}
		if (parts.some((part) => part.startsWith("."))) {
			this.showHidden = true;
		}
		this.rebuild();
		const index = this.indexOf(path);
		if (index < 0) {
			return false;
		}
		this.cursor = index;
		this.fixView();
		return true;
	}

	refreshAll(): void {
		this.cache.clear();
		this.rebuild();
	}

	rebuild(): void {
		const previous = this.rows[this.cursor];
		const selectedPath = previous?.kind === "node"
			? previous.node.key ?? previous.node.path
			: undefined;
		const was = previous?.kind === "node" ? previous.node : undefined;
		const rows: TreeRow[] = this.help
			? [
				...HELP.map((text): TreeRow => ({kind: "help", text})),
				{kind: "blank"},
			]
			: [];
		if (this.finder && this.placedRoot !== this.root) {
			this.place();
		}
		rows.push({kind: "up"}, {kind: "root"});
		if (this.outline) {
			this.outlined(this.outline, this.outline.id, 0, rows);
		} else if (this.finding) {
			// Only finding a file in the tree is drawn as the tree.
			if (this.browse) {
				this.found(rows);
			} else {
				this.flat(rows);
			}
			// What's under a file or folder that's shut is left out.
			let under: number | undefined;
			const shown = rows.filter((row) => {
				if (row.kind !== "node") {
					return true;
				}
				if (under !== undefined && row.node.depth > under) {
					return false;
				}
				under = this.heads(row.node) && this.closed.has(row.node.path)
					? row.node.depth
					: undefined;
				return true;
			});
			rows.splice(0, rows.length, ...shown);
		} else {
			this.walk(this.root, 0, rows);
		}
		this.rows = rows;
		this.folded = undefined;
		if (selectedPath !== undefined) {
			// A file's row and the rows of what was found in it have one
			// path between them, so a found row is known by its place too.
			const index = rows.findIndex(
				(row) => row.kind === "node" &&
					(row.node.key ?? row.node.path) === selectedPath &&
					(was?.rest
						? row.node.rest === true
						: row.node.line === was?.line && row.node.col === was?.col),
			);
			this.cursor = index >= 0
				? index
				: Math.max(this.indexOf(selectedPath), this.rootIndex());
		} else if (previous && previous.kind !== "help") {
			const index = rows.findIndex((row) => row.kind === previous.kind);
			this.cursor = index >= 0 ? index : this.rootIndex();
		}
		this.fixView();
	}

	// Whether the row is a file or folder of a list, over what the list
	// has in it.
	heads(node: TreeNode): boolean {
		return this.finding &&
			!node.rest &&
			!node.more &&
			node.key === undefined &&
			(node.group === true || node.directory);
	}

	// Whether the row is one that opens and shuts over rows below it.
	opens(node: TreeNode): boolean {
		return node.key !== undefined
			? node.expandable === true
			: this.heads(node) || (node.directory && !node.more);
	}

	// Whether the row is open over the rows below it.
	open(row: TreeRow | undefined): boolean {
		if (row?.kind !== "node" || !this.opens(row.node)) {
			return false;
		}
		const {node} = row;
		return node.key !== undefined
			? this.opened.has(node.key)
			: this.heads(node)
			? !this.closed.has(node.path)
			: this.expanded.has(node.path);
	}

	// Whether the row has rows below it that it isn't showing.
	shut(index: number): boolean {
		const row = this.rows[index];
		return row?.kind === "node" && this.opens(row.node) && !this.open(row);
	}

	// Whether Enter on the row opens a file, though the row is one that
	// opens and shuts: a file of a list, over the places found in it.
	entered(index: number): boolean {
		const row = this.rows[index];
		return row?.kind === "node" && row.node.group === true;
	}

	// Each open row and the rows below it, as a fold: its buffer shuts
	// them as it does any fold.
	folds(): Folded[] {
		return (
			this.folded ??= this.rows.flatMap((row, from) => {
				if (row.kind !== "node" || !this.open(row)) {
					return [];
				}
				let to = from;
				for (let next = this.rows[to + 1];
					next?.kind === "node" && next.node.depth > row.node.depth;
					next = this.rows[to + 1]) {
					to++;
				}
				return to > from ? [{from, to, whole: true, open: true}] : [];
			})
		);
	}

	// Shuts the rows whose folds were shut. What was below them is found
	// again when they're next opened.
	close(indexes: number[]): void {
		for (const index of indexes) {
			const row = this.rows[index];
			if (row?.kind === "node" && this.heads(row.node)) {
				this.closed.add(row.node.path);
			} else if (row?.kind === "node") {
				this.expanded.delete(row.node.path);
				this.opened.delete(row.node.key ?? "");
			}
		}
		this.rebuild();
	}

	outlined(
		node: OutlineNode,
		key: string,
		depth: number,
		rows: TreeRow[],
	): void {
		const {children, id: _, ...shown} = node;
		rows.push({
			kind: "node",
			node: {
				...shown,
				directory: false,
				depth,
				key,
				expandable: children !== undefined,
			},
		});
		if (!children || !this.opened.has(key)) {
			return;
		}
		let below = this.below.get(key);
		if (!below) {
			below = children();
			this.below.set(key, below);
		}
		for (const child of below) {
			this.outlined(child, `${key}\u0000${child.id}`, depth + 1, rows);
		}
	}

	// A list as a list, as a search's results are: a row for each file,
	// named with the folder it's in after it, and its places under it.
	flat(rows: TreeRow[]): void {
		const finder = this.finder!;
		// A path as a name, the folder after, and the places matched in
		// the name.
		const named = (path: string, positions: number[] = []) => {
			const cut = path.lastIndexOf("/");
			return {
				name: path.slice(cut + 1),
				folder: cut < 0 ? undefined : path.slice(0, cut),
				positions: positions.filter((at) => at > cut).map((at) => at - cut - 1),
			};
		};
		for (let index = 0; index < finder.rows.length;) {
			const row = finder.rows[index++];
			const match = finder.matches[row.best];
			if (row.file) {
				rows.push({
					kind: "node",
					node: {
						path: match.item.path ?? join(this.root, row.path),
						directory: false,
						depth: 0,
						group: true,
						...named(row.path),
					},
				});
				while (
					index < finder.rows.length && finder.rows[index].depth > row.depth
				) {
					const below = finder.rows[index++];
					const place = finder.matches[below.match!];
					rows.push({
						kind: "node",
						node: {
							path: place.item.path ?? join(this.root, below.path),
							name: below.name,
							directory: false,
							depth: 1,
							positions: place.positions
								.filter((at) => at >= below.from)
								.map((at) => at - below.from),
							line: place.item.line,
							col: place.item.col,
							detail: place.item.detail,
							faint: place.item.faint,
						},
					});
				}
				continue;
			}
			if (row.match === undefined) {
				continue;
			}
			const {item} = match;
			rows.push({
				kind: "node",
				node: {
					path: item.path ?? join(this.root, row.path),
					directory: false,
					depth: 0,
					line: item.line,
					col: item.col,
					detail: item.detail,
					faint: item.faint,
					...named(row.path, match.positions),
				},
			});
		}
	}

	// The list as a tree, each folder ending with a row for what else it
	// holds: the files the list leaves out, and the folders it never enters.
	found(rows: TreeRow[]): void {
		const finder = this.finder!;
		const listed = new Set(finder.matches.map((match) => match.item.path));
		const others = (dir: string, depth: number, shown: Set<string>): void => {
			const left = this.children(dir).filter((entry) => {
				const path = join(dir, entry.name);
				return entry.directory ? !shown.has(path) : !listed.has(path);
			});
			if (!left.length) {
				return;
			}
			if (!this.unfolded.has(dir)) {
				rows.push({
					kind: "node",
					node: {
						path: dir,
						name: `… ${left.length} ${this.others}`,
						directory: true,
						depth,
						rest: true,
						more: true,
					},
				});
				return;
			}
			for (const entry of left) {
				const node: TreeNode = {
					path: join(dir, entry.name),
					name: entry.name,
					directory: entry.directory,
					depth,
					rest: true,
				};
				rows.push({kind: "node", node});
				if (node.directory && this.expanded.has(node.path)) {
					this.walk(node.path, depth + 1, rows, true);
				}
			}
		};
		// The rows of one folder, from index on; extra is how much deeper
		// they sit than the list has them, for folders it wrote as one.
		const level = (
			index: number,
			depth: number,
			extra: number,
			dir: string,
		): number => {
			const shown = new Set<string>();
			while (index < finder.rows.length && finder.rows[index].depth === depth) {
				const row = finder.rows[index++];
				const match = finder.matches[row.best];
				const within = (from: number, length: number): number[] =>
					match
						.positions.filter((at) => at >= from && at < from + length)
						.map((at) => at - from);
				if (row.match !== undefined || row.file) {
					const item = match.item;
					const result = row.match !== undefined;
					rows.push({
						kind: "node",
						node: {
							path: item.path ?? join(this.root, row.path),
							name: row.name,
							directory: false,
							depth: depth + extra,
							positions: within(row.from, row.name.length),
							group: row.file,
							line: result ? item.line : undefined,
							col: result ? item.col : undefined,
							detail: result ? item.detail : undefined,
							faint: result ? item.faint : undefined,
						},
					});
					while (
						index < finder.rows.length && finder.rows[index].depth > depth
					) {
						const below = finder.rows[index++];
						const place = finder.matches[below.match!].item;
						rows.push({
							kind: "node",
							node: {
								path: place.path ?? join(this.root, below.path),
								name: below.name,
								directory: false,
								depth: below.depth + extra,
								positions: finder
									.matches[below.match!].positions.filter(
										(at) => at >= below.from,
									)
									.map((at) => at - below.from),
								line: place.line,
								col: place.col,
								detail: place.detail,
								faint: place.faint,
							},
						});
					}
					continue;
				}
				// a/b/ stays one row only while a holds nothing but b.
				const parts = row.name.slice(0, -1).split("/");
				const cut: Array<{path: string; depth: number; entered: string}> = [];
				let path = dir;
				let from = row.from;
				let name: string[] = [];
				let deeper = extra;
				parts.forEach((part, at) => {
					path = at === 0 && dir === this.root
						? this.outside.get(part) ?? join(path, part)
						: join(path, part);
					name.push(part);
					const last = at === parts.length - 1;
					if (at === 0) {
						shown.add(path);
					}
					const alone =
						!last &&
						this.children(path)
							.every(
								(entry) => entry.directory && entry.name === parts[at + 1],
							);
					if (last || !alone) {
						const joined = name.join("/");
						rows.push({
							kind: "node",
							node: {
								path,
								name: joined,
								directory: true,
								depth: depth + deeper,
								positions: within(from, joined.length),
							},
						});
						from += joined.length + 1;
						name = [];
						if (!last) {
							cut.push({
								path,
								depth: depth + deeper + 1,
								entered: join(path, parts[at + 1]),
							});
							deeper++;
						}
					}
				});
				index = level(index, depth + 1, deeper, path);
				for (const each of cut.reverse()) {
					others(each.path, each.depth, new Set([each.entered]));
				}
			}
			others(dir, depth + extra, shown);
			return index;
		};
		level(0, 0, 0, this.root);
	}

	step(delta: number): void {
		if (!this.finding) {
			this.cursor += delta;
			return;
		}
		const files = this.rows.flatMap((row, index) =>
			(this.isResult(row) ? [index] : []));
		const at = files.findIndex((index) => index >= this.cursor);
		const here = at < 0
			? files.length - 1
			: files[at] === this.cursor ? at : delta > 0 ? at - 1 : at;
		const next = Math.abs(delta) === 1
			? (here + delta + files.length) % files.length
			: Math.max(0, Math.min(files.length - 1, here + delta));
		if (files.length) {
			this.cursor = files[next];
		}
	}

	indexOf(path: string): number {
		return this.rows.findIndex(
			(row) => row.kind === "node" && (row.node.key ?? row.node.path) === path,
		);
	}

	children(dir: string): Entry[] {
		let entries = this.cache.get(dir);
		if (!entries) {
			try {
				entries = this.list(dir).slice();
			} catch (error) {
				this.error = `Can't read ${dir}: ${(error as Error).message}`;
				entries = [];
			}
			entries.sort((a, b) => {
				if (a.directory !== b.directory) {
					return a.directory ? -1 : 1;
				}
				const x = a.name.toLowerCase();
				const y = b.name.toLowerCase();
				return x < y ? -1 : x > y ? 1 : a.name < b.name ? -1 : 1;
			});
			this.cache.set(dir, entries);
		}
		return entries.filter(
			(entry) =>
				(this.showHidden || !entry.name.startsWith(".")) &&
				(this.showFiles || entry.directory),
		);
	}

	walk(dir: string, depth: number, rows: TreeRow[], rest = false): void {
		if (depth > 64) {
			return;
		}
		for (const entry of this.children(dir)) {
			const node: TreeNode = {
				path: join(dir, entry.name),
				name: entry.name,
				directory: entry.directory,
				depth,
			};
			if (rest) {
				node.rest = true;
			}
			rows.push({kind: "node", node});
			if (node.directory && this.expanded.has(node.path)) {
				this.walk(node.path, depth + 1, rows, rest);
			}
		}
	}

	// Does one of the tree's own commands on the row in hand. The keys
	// that only move about are the buffer's.
	run(command: string, count: number | undefined): TreeAction | undefined {
		const action = this.act(command, count ?? 1);
		this.fixView();
		return action;
	}

	act(command: string, n: number): TreeAction | undefined {
		const node = this.selected();
		switch (command) {
			case "<C-j>":
				this.sibling(n);
				return undefined;
			case "<C-k>":
				this.sibling(-n);
				return undefined;
			case "<C-p>":
				return {type: "find"};
			// Opens a row that's shut.
			case "zo":
				if (node && this.closed.delete(node.path)) {
					this.rebuild();
					return undefined;
				}
				return this.activate(false);
			case "o":
			case "<CR>":
				return this.activate(false);
			case "go":
				return this.activate(true);
			case "s":
			case "gs":
			case "i":
			case "gi":
				return this.activate(
					command.startsWith("g"),
					command.endsWith("s") ? "row" : "column",
				);
			// In a tab of its own; T leaves the cursor where it is.
			case "t":
			case "T":
				return this.activate(command === "T", "tab");
			case "O":
				if (node?.directory) {
					this.openRecursive(node.path);
				}
				return undefined;
			case "x":
				if (node) {
					const parent = this.parentIndex(this.cursor);
					const row = this.rows[parent];
					if (node.rest && !(row.kind === "node" && row.node.rest)) {
						// What a folder of the list shows besides goes back into its row.
						const dir = row.kind === "node" ? row.node.path : this.root;
						this.unfolded.delete(dir);
						this.rebuild();
						const index = this.rows.findIndex(
							(each) => each.kind === "node" &&
								each.node.more &&
								each.node.path === dir,
						);
						this.cursor = index >= 0 ? index : parent;
					} else if (row.kind === "node") {
						this.expanded.delete(row.node.path);
						this.opened.delete(row.node.key ?? "");
						this.cursor = parent;
						this.rebuild();
					} else {
						this.cursor = parent;
					}
				}
				return undefined;
			case "X": {
				const dir = node
					? (node.directory ? node.path : dirname(node.path))
					: this.root;
				for (const path of [...this.expanded]) {
					if (path === dir || path.startsWith(dir + sep)) {
						this.expanded.delete(path);
					}
				}
				this.rebuild();
				return undefined;
			}
			case "p":
				if (node) {
					this.cursor = this.parentIndex(this.cursor);
				}
				return undefined;
			case "P":
				this.cursor = this.rootIndex();
				return undefined;
			case "K":
			case "J":
				if (node) {
					const siblings = this.siblings(this.cursor);
					this.cursor = command === "K"
						? siblings[0]
						: siblings[siblings.length - 1];
				}
				return undefined;
			case "C":
				if (this.rows[this.cursor]?.kind === "up") {
					this.up(false);
				} else if (node) {
					this.setRoot(node.directory ? node.path : dirname(node.path));
					this.cursor = this.rootIndex();
				}
				return undefined;
			// As NERDTree's: u moves the root up, U keeps the old root open.
			case "-":
			case "u":
			case "U":
				this.up(command === "U");
				return undefined;
			case "m":
			case "dd":
				return node && !node.more && node.key === undefined
					? {
						type: "menu",
						key: command === "dd" ? "d" : "",
						paths: [node.path],
						directory: node.directory,
					}
					: command === "m"
					? {type: "menu", key: "", paths: [this.root], directory: true}
					: undefined;
			case "cd":
				return {
					type: "cd",
					path: node
						? (node.directory ? node.path : dirname(node.path))
						: this.root,
				};
			case "r": {
				const dir = node
					? (node.directory ? node.path : dirname(node.path))
					: this.root;
				for (const path of [...this.cache.keys()]) {
					if (path === dir || path.startsWith(dir + sep)) {
						this.cache.delete(path);
					}
				}
				this.rebuild();
				return undefined;
			}
			case "R":
				this.refreshAll();
				return undefined;
			case "I":
				this.showHidden = !this.showHidden;
				this.rebuild();
				return undefined;
			case "F":
				this.showFiles = !this.showFiles;
				this.rebuild();
				return undefined;
			case "A":
				this.zoomed = !this.zoomed;
				return undefined;
			case "?":
				this.help = !this.help;
				this.rebuild();
				return undefined;
			case "q":
			case "<C-n>":
			case "<C-w>q":
			case "<C-w>c":
			case "<C-w><C-q>":
			case "<C-w><C-c>":
				return {type: "close"};
			case ":":
				return {type: "cmdline"};
			case "/":
			case "<Tab>":
				if (this.finder) {
					this.focusField();
					return undefined;
				}
				return command === "/" ? {type: "find"} : undefined;
			case "*":
			case "#":
				return node
					? {type: "search", key: command, name: node.name, count: n}
					: undefined;
		}
		if (command.startsWith("<C-w>")) {
			return {type: "window", key: command.slice(5)};
		}
		return undefined;
	}

	activate(
		stay: boolean,
		split?: "row" | "column" | "tab",
	): TreeAction | undefined {
		const row = this.rows[this.cursor];
		if (row?.kind === "up") {
			this.up(false);
			return undefined;
		}
		if (row?.kind !== "node") {
			return undefined;
		}
		if (row.node.more) {
			const at = this.cursor;
			this.unfolded.add(row.node.path);
			this.rebuild();
			this.cursor = at;
			return undefined;
		}
		// A row with rows below opens them; go, s and i open its file instead.
		if (row.node.expandable && !stay && !split) {
			this.toggleKey(row.node.key!);
			return undefined;
		}
		if (row.node.line !== undefined) {
			return {
				type: "open",
				path: row.node.path,
				stay,
				split,
				line: row.node.line,
				col: row.node.col,
			};
		}
		if (row.node.directory) {
			// A folder of a list that was shut opens again.
			if (!split && this.closed.delete(row.node.path)) {
				this.rebuild();
				return undefined;
			}
			if (!split && (!this.finding || row.node.rest)) {
				this.toggle(row.node);
			}
			return undefined;
		}
		return {type: "open", path: row.node.path, stay, split};
	}

	toggleKey(key: string): void {
		if (!this.opened.delete(key)) {
			this.opened.add(key);
		}
		this.rebuild();
	}

	toggle(node: TreeNode): void {
		if (this.expanded.has(node.path)) {
			this.expanded.delete(node.path);
		} else {
			this.expanded.add(node.path);
		}
		this.rebuild();
	}

	openRecursive(dir: string): void {
		const queue = [dir];
		let opened = 0;
		while (queue.length && opened < MAX_RECURSIVE_OPEN) {
			const path = queue.shift()!;
			this.expanded.add(path);
			opened++;
			for (const entry of this.children(path)) {
				if (entry.directory) {
					queue.push(join(path, entry.name));
				}
			}
		}
		this.rebuild();
	}

	up(keepOpen: boolean): void {
		const old = this.root;
		const parent = dirname(old);
		if (parent === old) {
			return;
		}
		if (keepOpen) {
			this.expanded.add(old);
		} else {
			this.expanded.delete(old);
		}
		this.root = parent;
		this.rebuild();
		const index = this.indexOf(old);
		this.cursor = index >= 0 ? index : this.rootIndex();
	}

	parentIndex(index: number): number {
		const row = this.rows[index];
		if (row?.kind !== "node" || row.node.depth === 0) {
			return this.rootIndex();
		}
		for (let i = index - 1; i >= 0; i--) {
			const other = this.rows[i];
			if (other.kind === "node" && other.node.depth === row.node.depth - 1) {
				return i;
			}
		}
		return this.rootIndex();
	}

	siblings(index: number): number[] {
		const row = this.rows[index];
		if (row?.kind !== "node") {
			return [index];
		}
		const depth = row.node.depth;
		const result: number[] = [];
		for (let i = this.parentIndex(index) + 1; i < this.rows.length; i++) {
			const other = this.rows[i];
			if (other.kind !== "node" || other.node.depth < depth) {
				break;
			}
			if (other.node.depth === depth) {
				result.push(i);
			}
		}
		return result;
	}

	sibling(delta: number): void {
		const siblings = this.siblings(this.cursor);
		const at = siblings.indexOf(this.cursor);
		this.cursor = siblings[Math.max(
			0,
			Math.min(siblings.length - 1, at + delta),
		)];
	}
}
