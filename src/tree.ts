import {basename, dirname, isAbsolute, join, relative, sep} from "node:path";

import {Picker, editText, type PickerItem} from "./picker.ts";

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

export interface FindOptions {
	browse?: boolean;
	keep?: boolean;
	live?: boolean;
	typing?: boolean;
	fixed?: boolean;
	outline?: OutlineNode;
	// What to call the files the list leaves out: "more" unless said.
	others?: string;
}

export type TreeRow =
	| {kind: "help"; text: string}
	| {kind: "blank"}
	| {kind: "up"}
	| {kind: "root"}
	| {kind: "node"; node: TreeNode};

export type TreeAction =
	| {type: "open"; path: string; stay: boolean; split?: "row" | "column"; line?: number; col?: number}
	| {type: "close"}
	| {type: "cmdline"}
	| {type: "search"; key: string; count: number | undefined}
	| {type: "find"}
	| {type: "stop-find"}
	| {type: "run"; text: string}
	| {type: "window"; key: string}
	// m then a, m, d or c: add under, move, delete or copy the row's file.
	| {type: "menu"; key: string; path: string; directory: boolean}
	| {type: "cd"; path: string};

export interface RowText {
	text: string;
	name: number;
	kind: string;
	faint?: boolean;
}

const HELP = [
	'Dim file tree (? hides this)',
	'o, Enter: open file or folder',
	'go: open file, stay here',
	's, i: open beside, open below',
	'O: open folder and all below',
	'x: close parent folder',
	'X: close all folders below',
	'p: parent    P: root',
	'K: first     J: last child',
	'C: make this the root',
	'cd: work in this folder',
	'ma: add  mm: move  mc: copy',
	'md: delete (each asks first)',
	'u: root up   U: up, keep open',
	'r: refresh   R: refresh all',
	'I: hidden files  F: files',
	'/: find a file  Tab: to the tree',
	'n N: next  * #: name',
	'A: zoom      q, Ctrl-n: close',
	'Ctrl-w w: other window',
];

const MAX_RECURSIVE_OPEN = 500;

const ALIASES: Record<string, string> = {search: "grep", references: "refs"};

// The tree's field holds the command that made its list: "/text" for
// files, or ":name text" as on the command line.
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
	expanded = new Set<string>();
	showHidden = false;
	showFiles = true;
	help = false;
	zoomed = false;
	cursor = 0;
	top = 0;
	height = 20;
	scrolloff = 5;
	pending: string[] = [];
	rows: TreeRow[] = [];
	error: string | undefined;
	finder: Picker | undefined;
	field = "";
	fieldCursor = 0;
	typing = false;
	browse = false;
	keep = false;
	name = "";
	fixed = false;

	private list: (path: string) => Entry[];
	private shown = "";
	private listed: PickerItem[] = [];
	private placedRoot: string | undefined;
	private cache = new Map<string, Entry[]>();
	private outline: OutlineNode | undefined;
	private opened = new Set<string>();
	private below = new Map<string, OutlineNode[]>();
	// The folders of a list showing what else they hold.
	private unfolded = new Set<string>();
	private others = "more";

	constructor(root: string, list: (path: string) => Entry[]) {
		this.root = root;
		this.list = list;
		this.rebuild();
		this.cursor = Math.min(this.rows.length - 1, this.rootIndex() + 1);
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
			case "root":
				return {text: this.root.endsWith("/") ? this.root : `${this.root}/`, name: 0, kind: "treeroot"};
			case "node": {
				const {node} = row;
				const indent = "  ".repeat(node.depth);
				const detail = node.detail ? `  ${node.detail}` : "";
				if (node.more) {
					return {text: `${indent}  ${node.name}`, name: indent.length + 2, kind: "", faint: true};
				}
				if (node.key !== undefined) {
					const arrow = !node.expandable ? "  " : this.opened.has(node.key) ? "▾ " : "▸ ";
					return {text: `${indent}${arrow}${node.name}${detail}`, name: indent.length + 2, kind: node.kind ?? ""};
				}
				if (node.group) {
					return {text: `${indent}▾ ${node.name}`, name: indent.length + 2, kind: ""};
				}
				if (node.line !== undefined) {
					return {text: `${indent}  ${node.name}${detail}`, name: indent.length + 2, kind: "", faint: node.faint};
				}
				if (node.directory) {
					const arrow = (this.finding && !node.rest) || this.expanded.has(node.path) ? "▾ " : "▸ ";
					return {text: `${indent}${arrow}${node.name}/`, name: indent.length + 2, kind: "directory", faint: node.rest};
				}
				return {text: `${indent}  ${node.name}${detail}`, name: indent.length + 2, kind: "", faint: node.rest};
			}
		}
	}

	find(regexp: RegExp, forward: boolean, count: number): {index: number; wrapped: boolean} | undefined {
		const total = this.rows.length;
		let at = this.cursor;
		let wrapped = false;
		for (let n = 0; n < count; n++) {
			let found = -1;
			for (let i = 1; i <= total; i++) {
				const index = forward ? (at + i) % total : (at - i + total) % total;
				const info = this.rowText(this.rows[index]);
				regexp.lastIndex = 0;
				if (regexp.test(info.text.slice(info.name))) {
					found = index;
					wrapped ||= forward ? at + i >= total : at - i < 0;
					break;
				}
			}
			if (found < 0) {
				return undefined;
			}
			at = found;
		}
		return {index: at, wrapped};
	}

	selected(): TreeNode | undefined {
		const row = this.rows[this.cursor];
		return row?.kind === "node" ? row.node : undefined;
	}

	get finding(): boolean {
		return this.finder !== undefined && (!this.browse || this.finder.query.trim() !== "");
	}

	// With fixed, the command's text names the list (the word :refs asked
	// about); otherwise it narrows the list.
	startFind(command: string, items: PickerItem[], options: FindOptions = {}): void {
		const {name, arg} = parseField(command);
		this.finder = new Picker(`:${name}`, [], true);
		this.finder.live = options.live === true;
		this.browse = options.browse === true;
		this.keep = options.keep === true;
		this.fixed = options.fixed === true;
		this.name = name;
		this.shown = arg;
		this.outline = options.outline;
		this.opened = new Set(options.outline ? [options.outline.id] : []);
		this.below.clear();
		this.unfolded.clear();
		this.others = options.others ?? "more";
		this.field = command;
		this.fieldCursor = command.length;
		this.typing = false;
		if (!this.fixed) {
			this.finder.setQuery(arg);
		}
		this.setItems(items);
		if (options.typing) {
			this.focusField();
		}
	}

	focusField(): void {
		if (!this.finder) {
			return;
		}
		this.typing = true;
		if (!this.fixed && /^:[a-zA-Z]+$/.test(this.field)) {
			this.field += " ";
		}
		this.fieldCursor = this.field.length;
	}

	// The field no longer says what the list is: Enter runs it instead
	// of opening a row.
	get stale(): boolean {
		const {name, arg} = parseField(this.field);
		return name !== this.name || (this.fixed && arg.trim() !== this.shown.trim());
	}

	setItems(items: PickerItem[]): void {
		this.listed = items;
		this.place();
		this.rebuild();
		this.toBest();
		this.fixView();
	}

	private place(): void {
		this.placedRoot = this.root;
		this.finder?.setItems(this.listed.flatMap((item) => {
			if (item.path === undefined) {
				return [item];
			}
			const rel = relative(this.root, item.path);
			if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
				return [];
			}
			return [item.line === undefined ? {...item, label: rel} : {...item, group: rel}];
		}));
	}

	private toBest(): void {
		if (this.finding) {
			const index = this.rows.findIndex((row) => this.isResult(row));
			this.cursor = index >= 0 ? index : this.rootIndex();
		}
	}

	private isResult(row: TreeRow | undefined): boolean {
		return row?.kind === "node" && !row.node.directory && !row.node.group && !row.node.rest;
	}

	stopFind(): void {
		this.finder = undefined;
		this.outline = undefined;
		this.listed = [];
		this.field = "";
		this.fieldCursor = 0;
		this.name = "";
		this.typing = false;
		this.browse = false;
		this.keep = false;
		this.fixed = false;
		this.rebuild();
	}

	findKey(key: string): TreeAction | undefined {
		const finder = this.finder!;
		let action: TreeAction | undefined;
		switch (key) {
			case "<Esc>":
			case "<C-c>":
			case "<C-g>":
				this.stopFind();
				return {type: "stop-find"};
			case "<CR>":
				if (!this.field.trim()) {
					this.stopFind();
					return {type: "stop-find"};
				}
				if (this.stale) {
					return {type: "run", text: this.field};
				}
				action = this.activate(false);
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
				if (!this.field && (key === "<BS>" || key === "<C-h>")) {
					this.stopFind();
					return {type: "stop-find"};
				}
				const edited = editText(this.field, this.fieldCursor, key);
				if (!edited) {
					break;
				}
				this.field = edited.text;
				this.fieldCursor = edited.cursor;
				const {name, arg} = parseField(this.field);
				if (name === this.name && !this.fixed && arg !== finder.query) {
					finder.setQuery(arg);
					this.rebuild();
					this.toBest();
				}
			}
		}
		this.fixView();
		return action;
	}

	key(key: string): TreeAction | undefined {
		if (key === "<Esc>" || key === "<C-c>") {
			const waiting = this.pending.length > 0;
			this.pending = [];
			if (!waiting && this.finder) {
				this.stopFind();
				return {type: "stop-find"};
			}
			return undefined;
		}
		this.pending.push(key);
		const keys = this.pending;
		let i = 0;
		let digits = "";
		while (i < keys.length && /^[0-9]$/.test(keys[i]) && !(digits === "" && keys[i] === "0")) {
			digits += keys[i++];
		}
		if (i >= keys.length) {
			return undefined;
		}
		const first = keys[i];
		const prefix = first === "g" || first === "<C-w>" || first === "m" || first === "c";
		if (prefix && i + 1 >= keys.length) {
			return undefined;
		}
		const command = prefix ? first + keys[i + 1] : first;
		this.pending = [];
		const action = this.run(command, digits ? Number(digits) : undefined);
		this.fixView();
		return action;
	}

	click(row: number, column: number, detail: number): TreeAction | undefined {
		const index = this.top + row;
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
			(selected.node.directory || selected.node.expandable) && !selected.node.more &&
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

	scroll(lines: number): void {
		const maxTop = Math.max(0, this.rows.length - this.height);
		this.top = Math.max(0, Math.min(maxTop, this.top + lines));
		const scrolloff = this.currentScrolloff();
		const min = this.top === 0 ? 0 : this.top + scrolloff;
		const max = this.top + this.height >= this.rows.length
			? this.rows.length - 1
			: this.top + this.height - 1 - scrolloff;
		this.cursor = Math.max(min, Math.min(max, this.cursor));
	}

	fixView(): void {
		this.cursor = Math.max(0, Math.min(this.rows.length - 1, this.cursor));
		const scrolloff = this.currentScrolloff();
		if (this.cursor < this.top + scrolloff) {
			this.top = Math.max(0, this.cursor - scrolloff);
		}
		if (this.cursor > this.top + this.height - 1 - scrolloff) {
			this.top = Math.max(
				this.cursor - this.height + 1,
				Math.min(this.cursor - this.height + 1 + scrolloff, this.rows.length - this.height),
			);
		}
		this.top = Math.max(0, this.top);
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
		const selectedPath = previous?.kind === "node" ? previous.node.key ?? previous.node.path : undefined;
		const rest = previous?.kind === "node" && previous.node.rest === true;
		const rows: TreeRow[] = this.help
			? [...HELP.map((text): TreeRow => ({kind: "help", text})), {kind: "blank"}]
			: [];
		if (this.finder && this.placedRoot !== this.root) {
			this.place();
		}
		rows.push({kind: "up"}, {kind: "root"});
		if (this.outline) {
			this.outlined(this.outline, this.outline.id, 0, rows);
		} else if (this.finding) {
			this.found(rows);
		} else {
			this.walk(this.root, 0, rows);
		}
		this.rows = rows;
		if (selectedPath !== undefined) {
			const index = rest ? rows.findIndex((row) => row.kind === "node" && row.node.rest && row.node.path === selectedPath) : -1;
			this.cursor = index >= 0 ? index : Math.max(this.indexOf(selectedPath), this.rootIndex());
		} else if (previous && previous.kind !== "help") {
			const index = rows.findIndex((row) => row.kind === previous.kind);
			this.cursor = index >= 0 ? index : this.rootIndex();
		}
		this.fixView();
	}

	private outlined(node: OutlineNode, key: string, depth: number, rows: TreeRow[]): void {
		const {children, id: _, ...shown} = node;
		rows.push({kind: "node", node: {...shown, directory: false, depth, key, expandable: children !== undefined}});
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

	// The list as a tree, each folder ending with a row for what else it
	// holds: the files the list leaves out, and the folders it never enters.
	private found(rows: TreeRow[]): void {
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
				rows.push({kind: "node", node: {path: dir, name: `… ${left.length} ${this.others}`, directory: true, depth, rest: true, more: true}});
				return;
			}
			for (const entry of left) {
				const node: TreeNode = {path: join(dir, entry.name), name: entry.name, directory: entry.directory, depth, rest: true};
				rows.push({kind: "node", node});
				if (node.directory && this.expanded.has(node.path)) {
					this.walk(node.path, depth + 1, rows, true);
				}
			}
		};
		// The rows of one folder, from index on; extra is how much deeper
		// they sit than the list has them, for folders it wrote as one.
		const level = (index: number, depth: number, extra: number, dir: string): number => {
			const shown = new Set<string>();
			while (index < finder.rows.length && finder.rows[index].depth === depth) {
				const row = finder.rows[index++];
				const match = finder.matches[row.best];
				const within = (from: number, length: number): number[] =>
					match.positions.filter((at) => at >= from && at < from + length).map((at) => at - from);
				if (row.match !== undefined || row.file) {
					const item = match.item;
					const result = row.match !== undefined;
					rows.push({
						kind: "node",
						node: {
							path: result ? item.path ?? join(this.root, row.path) : join(this.root, row.path),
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
					while (index < finder.rows.length && finder.rows[index].depth > depth) {
						const below = finder.rows[index++];
						const place = finder.matches[below.match!].item;
						rows.push({
							kind: "node",
							node: {
								path: place.path ?? join(this.root, below.path), name: below.name, directory: false, depth: below.depth + extra,
								positions: finder.matches[below.match!].positions.filter((at) => at >= below.from).map((at) => at - below.from),
								line: place.line, col: place.col, detail: place.detail, faint: place.faint,
							},
						});
					}
					continue;
				}
				// a/b/ stays one row only while a holds nothing but b.
				const parts = row.name.slice(0, -1).split("/");
				const cut: {path: string; depth: number; entered: string}[] = [];
				let path = dir;
				let from = row.from;
				let name: string[] = [];
				let deeper = extra;
				parts.forEach((part, at) => {
					path = join(path, part);
					name.push(part);
					const last = at === parts.length - 1;
					if (at === 0) {
						shown.add(path);
					}
					const alone = !last && this.children(path).every((entry) => entry.directory && entry.name === parts[at + 1]);
					if (last || !alone) {
						const joined = name.join("/");
						rows.push({kind: "node", node: {path, name: joined, directory: true, depth: depth + deeper, positions: within(from, joined.length)}});
						from += joined.length + 1;
						name = [];
						if (!last) {
							cut.push({path, depth: depth + deeper + 1, entered: join(path, parts[at + 1])});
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

	private step(delta: number): void {
		if (!this.finding) {
			this.cursor += delta;
			return;
		}
		const files = this.rows.flatMap((row, index) => (this.isResult(row) ? [index] : []));
		const at = files.findIndex((index) => index >= this.cursor);
		const here = at < 0 ? files.length - 1 : files[at] === this.cursor ? at : delta > 0 ? at - 1 : at;
		const next = Math.abs(delta) === 1
			? (here + delta + files.length) % files.length
			: Math.max(0, Math.min(files.length - 1, here + delta));
		if (files.length) {
			this.cursor = files[next];
		}
	}

	private currentScrolloff(): number {
		return Math.min(this.scrolloff, Math.floor((this.height - 1) / 2));
	}

	private indexOf(path: string): number {
		return this.rows.findIndex((row) => row.kind === "node" && (row.node.key ?? row.node.path) === path);
	}

	private children(dir: string): Entry[] {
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

	private walk(dir: string, depth: number, rows: TreeRow[], rest = false): void {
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

	private run(command: string, count: number | undefined): TreeAction | undefined {
		const n = count ?? 1;
		const node = this.selected();
		const half = Math.max(1, Math.floor(this.height / 2));
		const page = Math.max(1, this.height - 2);
		switch (command) {
			case "j":
			case "<Down>":
			case "<C-j>":
				if (command === "<C-j>") {
					this.sibling(n);
				} else {
					this.cursor += n;
				}
				return undefined;
			case "<C-p>":
				return {type: "find"};
			case "k":
			case "<Up>":
			case "<C-k>":
				if (command === "<C-k>") {
					this.sibling(-n);
				} else {
					this.cursor -= n;
				}
				return undefined;
			case "gg":
				this.cursor = count === undefined ? 0 : count - 1;
				return undefined;
			case "G":
				this.cursor = count === undefined ? this.rows.length - 1 : count - 1;
				return undefined;
			case "<C-d>":
			case "<C-u>": {
				const amount = (command === "<C-d>" ? 1 : -1) * (count ?? half);
				this.top = Math.max(0, Math.min(Math.max(0, this.rows.length - this.height), this.top + amount));
				this.cursor += amount;
				return undefined;
			}
			case "<C-f>":
			case "<PageDown>":
				this.scroll(page * n);
				return undefined;
			case "<C-b>":
			case "<PageUp>":
				this.scroll(-page * n);
				return undefined;
			case "<C-e>":
				this.scroll(n);
				return undefined;
			case "<C-y>":
				this.scroll(-n);
				return undefined;
			case "o":
			case "<CR>":
				return this.activate(false);
			case "go":
				return this.activate(true);
			case "s":
			case "gs":
			case "i":
			case "gi":
				return this.activate(command.startsWith("g"), command.endsWith("s") ? "row" : "column");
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
						const index = this.rows.findIndex((each) => each.kind === "node" && each.node.more && each.node.path === dir);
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
				const dir = node ? (node.directory ? node.path : dirname(node.path)) : this.root;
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
					this.cursor = command === "K" ? siblings[0] : siblings[siblings.length - 1];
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
			case "u":
			case "U":
				this.up(command === "U");
				return undefined;
			case "ma":
			case "mm":
			case "md":
			case "mc":
				return node
					? {type: "menu", key: command[1], path: node.path, directory: node.directory}
					: command === "ma" ? {type: "menu", key: "a", path: this.root, directory: true} : undefined;
			case "cd":
				return {type: "cd", path: node ? (node.directory ? node.path : dirname(node.path)) : this.root};
			case "r": {
				const dir = node ? (node.directory ? node.path : dirname(node.path)) : this.root;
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
			case "n":
			case "N":
			case "*":
			case "#":
				return {type: "search", key: command, count};
		}
		if (command.startsWith("<C-w>")) {
			return {type: "window", key: command.slice(5)};
		}
		return undefined;
	}

	private activate(stay: boolean, split?: "row" | "column"): TreeAction | undefined {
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
			return {type: "open", path: row.node.path, stay, split, line: row.node.line, col: row.node.col};
		}
		if (row.node.directory) {
			if (!split && (!this.finding || row.node.rest)) {
				this.toggle(row.node);
			}
			return undefined;
		}
		return {type: "open", path: row.node.path, stay, split};
	}

	private toggleKey(key: string): void {
		if (!this.opened.delete(key)) {
			this.opened.add(key);
		}
		this.rebuild();
	}

	private toggle(node: TreeNode): void {
		if (this.expanded.has(node.path)) {
			this.expanded.delete(node.path);
		} else {
			this.expanded.add(node.path);
		}
		this.rebuild();
	}

	private openRecursive(dir: string): void {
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

	private up(keepOpen: boolean): void {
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

	private parentIndex(index: number): number {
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

	private siblings(index: number): number[] {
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

	private sibling(delta: number): void {
		const siblings = this.siblings(this.cursor);
		const at = siblings.indexOf(this.cursor);
		this.cursor = siblings[Math.max(0, Math.min(siblings.length - 1, at + delta))];
	}
}
