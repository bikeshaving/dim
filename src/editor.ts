// The editor: vim, as far as Dim is one. It holds what's open and where the
// cursor is, takes keys one at a time, and changes text. It draws nothing
// and touches no file itself; what's outside comes through its host.
//
// A key in normal mode is read in this order: a plugin's key, an operator
// with the motion or text object that follows it, a scroll, a motion, and
// then normal mode's own keys.
//
// The class holds the editor's state and the heart of it: taking a key,
// reading normal mode, changing text and undoing, registers, jumps and
// opening files. It works on one window at a time, `editor.window`, and
// on that window's buffer, `editor.buffer`. Everything else is functions
// that take the editor, a chapter to a file:
//
//   buffer.ts      a buffer: text, and what's known of it whichever pane
//                  shows it
//   buffers.ts     the buffers there are, and which is in hand
//   windows.ts     windows and panes, and going between them
//   tabs.ts        tabs, each a layout of windows
//   screen.ts      the buffer on the screen: rows, wrapping, scrolling
//   folding.ts     folds as the editor keeps them
//   motions.ts     the keys that move the cursor
//   objects.ts     the scans behind motions, and text objects
//   operators.ts   operators, and what they do to a range
//   keys.ts        what each other key does in normal, visual and insert
//                  mode
//   insert.ts      insert mode and completion
//   visual.ts      visual mode
//   cmdline.ts     the command line
//   commands.ts    running an ex command
//   ex.ts          the commands typed after a colon, by name
//   substitute.ts  :s
//   sidebar.ts     the tree's rows as a buffer, and its keys
//   files.ts       changes to files on disk, and undoing them
//   language.ts    what's asked of the language server
//   plugging.ts    where plugins meet the editor
//   plugin.ts      what a plugin is, and what it's given
//   text.ts        words, characters, columns: questions about text alone
import {randomUUID} from "node:crypto";
import {
	basename,
	dirname,
	extname,
	isAbsolute,
	normalize,
	relative,
	resolve,
} from "node:path";

import {Edit} from "@b9g/revise/edit.js";
import {
	EditableState,
	type EditId,
	type SavedState,
} from "@b9g/revise/state.js";

import {Buffer, OPEN_ALL_LEVEL} from "./buffer.ts";
import * as Buffers from "./buffers.ts";
import * as CommandLine from "./cmdline.ts";
import type {CommandLineState} from "./cmdline.ts";
import * as Commands from "./commands.ts";
import type {ExState} from "./commands.ts";
import {diffLines, mergeLines} from "./diff.ts";
import type {FileChanges} from "./files.ts";
import * as Folding from "./folding.ts";
import * as Follow from "./follow.ts";
import type {Following} from "./follow.ts";
import type {SearchHit} from "./git.ts";
import {imageCells, imageLinks, imageSize} from "./images.ts";
import * as Insert from "./insert.ts";
import type {InsertState} from "./insert.ts";
import {normal as normalKeys} from "./keys.ts";
import * as Language from "./language.ts";
import type {LanguageState} from "./language.ts";
import type {Layout} from "./layout.ts";
import {usKey} from "./layouts.ts";
import type {
	CodeAction,
	Completion,
	Diagnostic,
	FileEdit,
	FormatOptions,
	Location,
	LocationKind,
	SymbolEntry,
	TextEdit,
} from "./lsp.ts";
import {motions as motionKeys} from "./motions.ts";
import * as Objects from "./objects.ts";
import * as Operators from "./operators.ts";
import {Picker, type PickerItem} from "./picker.ts";
import * as Plugging from "./plugging.ts";
import type {PluginState} from "./plugging.ts";
import type {Between, Plugged, Row} from "./plugin.ts";
import * as Screen from "./screen.ts";
import type {ScreenState} from "./screen.ts";
import * as Sidebar from "./sidebar.ts";
import type {SidebarState} from "./sidebar.ts";
import * as Substitute from "./substitute.ts";
import {detectFiletype} from "./syntax.ts";
import * as Tabs from "./tabs.ts";
import {
	before,
	charEnd,
	colFromDisplay,
	detectIndent,
	displayCol,
	firstNonBlank,
	isChar,
	type LoggedEdit,
	type Picture,
	type Pos,
	type ShownRow,
	vimToRegExp,
	wrapText,
} from "./text.ts";
import type {Entry} from "./tree.ts";
import * as Visual from "./visual.ts";
import * as Windows from "./windows.ts";
import type {EditorWindow, TerminalState} from "./windows.ts";
import type {LayoutState} from "./windows.ts";

export type Mode =
	"normal" |
	"insert" |
	"replace" |
	"visual" |
	"visual-line" |
	"visual-block" |
	"cmdline";

export interface Host {
	read(path: string): string | undefined;
	write(path: string, text: string): void;
	exists(path: string): boolean;
	// Whether a file that's there can be written, when it can be told.
	writable?(path: string): boolean;
	// Stops Dim, with something to say once the terminal is the shell's.
	quit(farewell?: string): void;
	copy?(text: string): void;
	// What the system clipboard holds, when that can be read.
	clipboard?(): string | undefined;
	lineCount?(path: string): number | undefined;
	list?(path: string): Entry[];
	isDirectory?(path: string): boolean;
	cwd?(): string;
	definition?(path: string, text: string, line: number, col: number, kind?: LocationKind): Promise<
		Location[]
	>;
	rename?(path: string, text: string, line: number, col: number, name: string): Promise<
		FileEdit[]
	>;
	format?(path: string, text: string, lines: [number, number] |
		undefined, options: FormatOptions): Promise<TextEdit[]>;
	codeActions?(path: string, text: string, line: number, col: number): Promise<
		CodeAction[]
	>;
	hasLanguageServer?(path: string): boolean;
	redraw?(): void;
	listFiles?(): string[];
	imageData?(path: string): string | undefined;
	references?(path: string, text: string, line: number, col: number): Promise<
		Location[]
	>;
	hover?(path: string, text: string, line: number, col: number): Promise<
		string | undefined
	>;
	completion?(path: string, text: string, line: number, col: number): Promise<
		Completion[]
	>;
	signature?(path: string, text: string, line: number, col: number): Promise<
		string | undefined
	>;
	symbols?(path: string, text: string): Promise<SymbolEntry[]>;
	startLanguageServer?(path: string, text: string): void;
	textChanged?(path: string, text: () => string): void;
	shell?: string;
	chdir?(path: string): void;
	// Making, moving and removing files, for the tree.
	// What changes files on disk. A file that's deleted or written over is
	// moved into the trash folder, where undoing finds it.
	disk?: {
		mkdir(path: string): void;
		rename(from: string, to: string): void;
		copy(from: string, to: string): void;
		trash: string;
	};
	// Text Dim keeps between runs, by name: its session, and each file's history.
	state?: {
		load(name: string): string | undefined;
		save(name: string, text: string): void;
		remove(name: string): void;
	};
	// This Dim's process, and whether another's is still running: a Dim
	// doesn't take up changes another has kept and not saved.
	pid?: number;
	running?(pid: number): boolean;
	// Hands a URL or file to whatever the system opens it with.
	openExternal?(target: string): void;
	home?: string;
	// The file :help opens.
	help?: string;
	version?: string;
	// Runs a shell command to its end, with text on its input, and gives what it printed.
	exec?(command: string, input?: string): {output: string; ok: boolean};
	// Runs a program to its end without holding anything up.
	run?(program: string, args: string[], input?: string): Promise<{
		output: string;
		ok: boolean;
	}>;
	search?(query: string, done: (hits: SearchHit[]) => void): () => void;
}

export type Focus = "editor" | "tree" | "terminal";

export interface Terminal {
	command: string;
	run: number;
	open: boolean;
	title?: string;
	exited?: number;
}

export interface Options {
	number: boolean;
	relativenumber: boolean;
	tabstop: number;
	shiftwidth: number;
	expandtab: boolean;
	softtabstop: number;
	list: boolean;
	autoindent: boolean;
	ignorecase: boolean;
	smartcase: boolean;
	hlsearch: boolean;
	scrolloff: number;
	foldenable: boolean;
	foldlevel: number;
	wrap: boolean;
	// Whether a wrapped line breaks at a blank, where it's cut at the
	// window's edge, as Vim's are, without it.
	linebreak: boolean;
	stickyscroll: boolean;
	minimap: boolean;
	images: boolean;
	hidden: boolean;
	textwidth: number;
	timeoutlen: number;
	// How long, in milliseconds, a plugin has to answer before it's stopped
	// and left out; 0 waits for it.
	redrawtime: number;
	wrapscan: boolean;
	incsearch: boolean;
	cursorline: boolean;
	splitright: boolean;
	splitbelow: boolean;
	autopairs: boolean;
	undofile: boolean;
	colorcolumn: number;
	autocomplete: boolean;
	// Whether folds opening and shutting, and the view jumping, are drawn
	// moving.
	animate: boolean;
}

const SEARCH_DELAY = 40;

// A line a search found, as a list has it: its number, its text, and the
// text looked for marked in it, as a search with a case in it does.
function searchItem(hit: SearchHit, query?: string): PickerItem {
	const prefix = `${hit.line + 1}  `;
	const text = hit.text.trim();
	const at = query === undefined
		? -1
		: /[A-Z]/.test(query)
		? text.indexOf(query)
		: text.toLowerCase().indexOf(query.toLowerCase());
	return {
		label: prefix + text,
		matchFrom: prefix.length,
		path: hit.path,
		line: hit.line,
		col: hit.col,
		marked: at < 0
			? undefined
			: [...query!].map((_, index) => prefix.length + at + index),
	};
}

// The commands whose next key is a character to find or put, as it is.
const LITERAL_NEXT = new Set(["f", "F", "t", "T", "r"]);

const FOLD_OPENING_MOTIONS = new Set([
	"h",
	"l",
	"<Left>",
	"<Right>",
	"<BS>",
	"<C-h>",
	" ",
	"0",
	"^",
	"$",
	"|",
	"w",
	"W",
	"b",
	"B",
	"e",
	"E",
	"ge",
	"gE",
	"f",
	"F",
	"t",
	"T",
	";",
	",",
	"%",
	"n",
	"N",
	"*",
	"#",
	"'",
	"`",
	"{",
	"}",
	"[d",
	"]d",
	"[c",
	"]c",
]);

const MARKER_KEYS = new Set([
	"h",
	"l",
	"<Left>",
	"<Right>",
	"<BS>",
	"<C-h>",
	"0",
	"^",
	"<Home>",
]);

export const OPTION_NAMES: Record<string, keyof Options> = {
	number: "number",
	nu: "number",
	relativenumber: "relativenumber",
	rnu: "relativenumber",
	tabstop: "tabstop",
	ts: "tabstop",
	shiftwidth: "shiftwidth",
	sw: "shiftwidth",
	expandtab: "expandtab",
	et: "expandtab",
	softtabstop: "softtabstop",
	sts: "softtabstop",
	list: "list",
	autoindent: "autoindent",
	ai: "autoindent",
	ignorecase: "ignorecase",
	ic: "ignorecase",
	smartcase: "smartcase",
	scs: "smartcase",
	hlsearch: "hlsearch",
	hls: "hlsearch",
	scrolloff: "scrolloff",
	so: "scrolloff",
	foldenable: "foldenable",
	fen: "foldenable",
	foldlevel: "foldlevel",
	fdl: "foldlevel",
	wrap: "wrap",
	linebreak: "linebreak",
	lbr: "linebreak",
	stickyscroll: "stickyscroll",
	sticky: "stickyscroll",
	minimap: "minimap",
	images: "images",
	hidden: "hidden",
	hid: "hidden",
	textwidth: "textwidth",
	tw: "textwidth",
	timeoutlen: "timeoutlen",
	tm: "timeoutlen",
	redrawtime: "redrawtime",
	rdt: "redrawtime",
	wrapscan: "wrapscan",
	ws: "wrapscan",
	incsearch: "incsearch",
	is: "incsearch",
	cursorline: "cursorline",
	cul: "cursorline",
	animate: "animate",
	splitright: "splitright",
	spr: "splitright",
	splitbelow: "splitbelow",
	sb: "splitbelow",
	autopairs: "autopairs",
	undofile: "undofile",
	udf: "undofile",
	colorcolumn: "colorcolumn",
	cc: "colorcolumn",
	autocomplete: "autocomplete",
	ac: "autocomplete",
};

// Options other vims have that describe what Dim always does, or that have
// nothing to act on here; a config that sets them loads without complaint.
export const INERT_OPTIONS = new Set([
	"compatible",
	"cp",
	"backspace",
	"bs",
	"encoding",
	"enc",
	"fileencoding",
	"fenc",
	"ruler",
	"ru",
	"showcmd",
	"sc",
	"showmode",
	"smd",
	"laststatus",
	"ls",
	"wildmenu",
	"wmnu",
	"mouse",
	"termguicolors",
	"tgc",
	"ttyfast",
	"tf",
	"lazyredraw",
	"lz",
	"belloff",
	"bo",
	"visualbell",
	"vb",
	"errorbells",
	"eb",
	"swapfile",
	"swf",
	"backup",
	"bk",
	"writebackup",
	"wb",
	"updatetime",
	"ut",
	"signcolumn",
	"scl",
	"autoread",
	"ar",
	"smartindent",
	"si",
	"smarttab",
	"sta",
	"showmatch",
	"sm",
	"background",
	"bg",
	"ttimeout",
	"ttimeoutlen",
	"ttm",
	"history",
	"hi",
]);

// The commands read before the tables are, for <Tab> on the command line.
export const OWN_COMMANDS = [
	"oldfiles",
	"map",
	"nmap",
	"imap",
	"vmap",
	"nnoremap",
	"inoremap",
	"vnoremap",
	"unmap",
	"abbreviate",
	"iabbrev",
	"cnext",
	"cprevious",
	"copen",
	"cclose",
	"clist",
];

// Words that go before a command and change nothing Dim does differently.
export const MODIFIERS = /^(?:sil(?:e(?:nt?)?)?!?|noa(?:utocmd)?|keepj(?:umps)?|keepa(?:lt)?|kee(?:pmarks)?|lockm(?:arks)?|conf(?:irm)?|verb(?:ose)?|nos(?:wapfile)?|uns(?:ilent)?)\s+/;

// Commands whose argument may hold a | of its own.
export const KEEPS_BAR = /^[\s:%\d.,$;+-]*(?:'[a-zA-Z<>[\]][\s,;\d.$+-]*)*(?:(?:g|global|v|vglobal|norm\w*|[nvxi]?(?:nore|un)?map|au\w*|com\w*|windo|bufdo|tabdo|argdo|[cl]f?do|[ic]?(?:nore)?ab\w*)!?(?:\s|\/|$)|!|r\w*\s*!|w\w*\s*!)/;

// What goes each side of text for a key: an opening bracket pads with
// spaces, a closing one doesn't, and anything else goes on both sides.
export function surroundPair(ch: string): [string, string] | null {
	switch (ch) {
		case ")":
		case "b":
			return ["(", ")"];
		case "(":
			return ["( ", " )"];
		case "]":
			return ["[", "]"];
		case "[":
			return ["[ ", " ]"];
		case "}":
		case "B":
			return ["{", "}"];
		case "{":
			return ["{ ", " }"];
		case ">":
			return ["<", ">"];
	}
	return isChar(ch) ? [ch, ch] : null;
}

export function globRegExp(glob: string): RegExp {
	const parts = glob.split(",").map((part) =>
		part
			.replace(/[.+^$()|[\]\\]/g, "\\$&")
			.replace(/\*/g, ".*")
			.replace(/\?/g, ".")
			.replace(/\{([^}]*)\}/g, (_, list: string) =>
				`(?:${list.replaceAll(";", "|")})`));
	return new RegExp(`(?:^|/)(?:${parts.join("|")})$`);
}

export const MAX_STICKY = 3;
const NO_ROWS: ShownRow[] = [];

// Each image read, by its whole path: nothing if it can't be shown.
const PICTURES = new Map<string, Picture | undefined>();
// Rows as they were last cut to a width.
const FITTED = new WeakMap<Row[], {key: string; rows: Row[]}>();
export const NO_MARKS: Array<[string, number, number]> = [];
const NO_NOTES: Diagnostic[] = [];

// The rows drawn around a buffer's lines, by the line they're beside.
interface Around {
	above: Map<number, ShownRow[]>;
	below: Map<number, ShownRow[]>;
}

const NOTHING_AROUND: Around = {above: new Map(), below: new Map()};

// A key a plugin binds, as the keys it's made of.
export interface Bound {
	keys: string[];
	from: string;
	run?: (count: number | undefined) => void | false;
	over?: NonNullable<Plugged["selected"]>[string];
	move?: NonNullable<Plugged["motions"]>[string];
}

export const MAX_RECENT = 50;
const MAX_KEPT_EDITS = 5000;

// The undofile as this version of Dim writes it. One with another version
// is left behind; one with none is from before Dim kept its history with
// Revise, and is read as that.
const UNDOFILE_VERSION = 2;

// The history an undofile of the old kind kept, as stacks of the steps
// that were made and undone, taken up as a document whose text is the
// text now: undefined if the steps don't lead to it.
function oldHistory(
	text: string,
	undo: Edit[],
	redo: Edit[],
): EditableState | undefined {
	try {
		let first = text;
		for (const step of undo.toReversed()) {
			first = step.invert().apply(first);
		}
		const doc = new EditableState({value: first});
		for (const step of [...undo, ...redo.toReversed()]) {
			doc.checkpoint();
			doc.applyEdit(step);
		}
		doc.checkpoint();
		for (let i = 0; i < redo.length; i++) {
			doc.undo();
		}
		return doc.value === text ? doc : undefined;
	} catch (_err) {
		return undefined;
	}
}

// How long after the last key unsaved changes are kept.
const KEEP_AFTER = 1000;

// How long a second Ctrl-C has to come to stop Dim, in milliseconds.
const QUIT_AGAIN = 2000;

// Where a session is kept for dim --resume, by its name, and the name of
// the last one in a directory.
function resumeName(id: string): string {
	return `resume/${id}`;
}

// A pane of a session as it's kept: the file it showed, and where.
interface KeptWindow {
	id: number;
	file: string | undefined;
	line: number;
	col: number;
	top: number;
}

interface KeptTab {
	layout: Layout;
	windows: KeptWindow[];
	current: number;
}

interface KeptSession {
	cwd?: string;
	files?: string[];
	tabs?: KeptTab[];
	tab?: number;
}

// A layout with its windows' numbers changed.
function renumbered(layout: Layout, ids: Map<number, number>): Layout {
	return "window" in layout
		? {window: ids.get(layout.window) ?? layout.window}
		: {
			...layout,
			children: layout.children.map((child) =>
				renumbered(child, ids)),
		};
}

function latestName(dir: string): string {
	return `resume/latest/${encodeURIComponent(dir)}`;
}

function unsavedName(path: string): string {
	return `unsaved/${encodeURIComponent(path)}`;
}

function hashText(text: string): number {
	let hash = 2166136261;
	for (let i = 0; i < text.length; i++) {
		hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
	}
	return hash >>> 0;
}

export const RECENT_BOOST = 6;

const LINE_COMMENTS: Record<string, string> = {
	python: "#",
	py: "#",
	sh: "#",
	bash: "#",
	zsh: "#",
	fish: "#",
	yaml: "#",
	yml: "#",
	toml: "#",
	rb: "#",
	pl: "#",
	r: "#",
	conf: "#",
	ini: ";",
	lua: "--",
	sql: "--",
	hs: "--",
	vim: '"',
	tex: "%",
	erl: "%",
	clj: ";",
	lisp: ";",
	el: ";",
	ruby: "#",
	perl: "#",
	elixir: "#",
	make: "#",
	cmake: "#",
	dockerfile: "#",
	nix: "#",
	terraform: "#",
	julia: "#",
	ps1: "#",
	graphql: "#",
	gitignore: "#",
	gitattributes: "#",
	nginx: "#",
	jproperties: "#",
	dosini: ";",
	haskell: "--",
	elm: "--",
	lean: "--",
	erlang: "%",
	clojure: ";",
	gleam: "//",
	odin: "//",
	nim: "#",
	crystal: "#",
	d: "//",
	fortran: "!",
	ada: "--",
	pascal: "//",
	asm: ";",
	verilog: "//",
	vhdl: "--",
	glsl: "//",
	wgsl: "//",
	hlsl: "//",
	matlab: "%",
	bib: "%",
	typst: "//",
	rst: "..",
	awk: "#",
	jq: "#",
	tcl: "#",
	racket: ";",
	scheme: ";",
	fennel: ";",
	janet: "#",
	elisp: ";",
	purescript: "--",
	rescript: "//",
	haxe: "//",
	pug: "//",
	json5: "//",
	kdl: "//",
	ron: "//",
	nu: "#",
	just: "#",
	meson: "#",
	ninja: "#",
	bzl: "#",
	gomod: "//",
	gitrebase: "#",
	sshconfig: "#",
	http: "#",
	thrift: "//",
	bicep: "//",
	puppet: "#",
	tla: "\\*",
	wat: ";;",
	llvm: ";",
	gdscript: "#",
	luau: "--",
	rego: "#",
	cue: "//",
	jsonnet: "//",
	dot: "//",
	mermaid: "%%",
	templ: "//",
	hack: "//",
	requirements: "#",
	capnp: "#",
	slint: "//",
	qml: "//",
	typespec: "//",
	pkl: "//",
	nickel: "#",
	org: "#",
	agda: "--",
	vala: "//",
	cairo: "//",
	move: "//",
	v: "//",
	roc: "#",
	less: "//",
	sass: "//",
	haml: "-#",
	smali: "#",
	po: "#",
	ledger: ";",
	beancount: ";",
	gn: "#",
	bitbake: "#",
	kconfig: "#",
	dts: "//",
	udevrules: "#",
	hyprlang: "#",
	squirrel: "//",
	pony: "//",
	yuck: ";",
	firrtl: ";",
	func: ";;",
	tmux: "#",
};

// How a line is commented out in a kind of file: what goes before it, and after.
export function commentMarks(
	filetype: string,
	filename: string | undefined,
): [string, string] {
	const kind =
		filetype ||
		extname(filename ?? "").slice(1).toLowerCase() ||
		basename(filename ?? "").toLowerCase();
	if (
		kind === "html" ||
		kind === "markdown" ||
		kind === "md" ||
		kind === "xml" ||
		kind === "svg" ||
		kind === "vue"
	) {
		return ["<!--", "-->"];
	}
	if (kind === "css") {
		return ["/*", "*/"];
	}
	const mark =
		LINE_COMMENTS[kind] ??
		(/^(dockerfile|makefile|\.gitignore|\.env.*)$/.test(kind) ? "#" : "//");
	return [mark, ""];
}

export function listCommand(name: string, query: string): string {
	return query ? `:${name} ${query}` : `:${name}`;
}

export interface WindowRect {
	id: number;
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface Tab {
	windows: EditorWindow[];
	layout: Layout;
	current: number;
	previous: Place;
}

export interface TabLabel {
	name: string;
	modified: boolean;
	current: boolean;
}

export interface Place {
	focus: Focus;
	window: number;
}

export interface Register {
	text: string;
	linewise: boolean;
	// A rectangle of text, one row to a line.
	block?: boolean;
}

export interface BlockSpan {
	from: number;
	to: number;
	// Screen columns; right is Infinity when the block runs to each line's end.
	left: number;
	right: number;
}

export type Range =
	{linewise: false; start: Pos; end: Pos} |
	{linewise: true; from: number; to: number};

type MotionKind = "exclusive" | "inclusive" | "linewise";

export interface Motion {
	kind: MotionKind;
	jump?: boolean;
	vertical?: boolean;
	toEnd?: boolean;
	move(from: Pos, count: number | undefined, operator: boolean): Pos | null;
}

export interface VisualShape {
	linewise: boolean;
	block?: boolean;
	lines: number;
	col: number;
}

export interface Parsed {
	run(): void;
	repeatable?: boolean;
}

export interface Message {
	text: string;
	error: boolean;
}

export interface Cmdline {
	// "@" is a question asked on it, answered by what's typed.
	type: ":" | "/" | "?" | "@";
	text: string;
	cursor: number;
}

// The window the tree's rows are shown in.
export const TREE = 0;

// The keys that open a fold, and what each is to the tree on a folder
// that's shut.
export const TREE_OPENERS: Record<string, string> = {
	l: "zo",
	"<Right>": "zo",
	zo: "zo",
	za: "zo",
	zA: "O",
	zO: "O",
};

// The editor's keys that work in the tree besides those that move the
// cursor and scroll: the fold keys that open and shut, and those that
// select and copy.
export const TREE_NORMAL = new Set([
	"zo",
	"zO",
	"zc",
	"zC",
	"za",
	"zA",
	"zv",
	"zx",
	"zX",
	"zm",
	"zM",
	"zr",
	"zR",
	"v",
	"V",
	"<C-v>",
	"gv",
	"Y",
]);
export const TREE_VISUAL = new Set([
	"v",
	"V",
	"<C-v>",
	"gv",
	"o",
	"O",
	"y",
	"Y",
	"i",
	"a",
]);

// Thrown by a reader of keys when the ones typed so far aren't a whole
// command yet. It's known by name, since more than one module throws it.
export const INCOMPLETE = Symbol.for("dim.incomplete");

// Thrown by a change to text that can't be changed, and caught where the
// key that asked for it was fed.
const FIXED = Symbol("fixed");

export class KeyReader {
	keys: string[];
	i: number;
	constructor(keys: string[]) {
		this.i = 0;
		this.keys = keys;
	}

	next(): string {
		if (this.i >= this.keys.length) {
			throw INCOMPLETE;
		}
		return this.keys[this.i++];
	}
}

export function parseKeys(text: string): string[] {
	return (text.match(/<[A-Za-z0-9-]+>|<C-\]>|<C-\^>|[\s\S]/gu) ?? []).map(
		(key) => key.toLowerCase() === "<lt>" ? "<" : key,
	);
}

export function keysToText(keys: string[]): string {
	return keys.map((key) => (key === "<" ? "<lt>" : key)).join("");
}

export interface SearchState {
	lastFind: {ch: string; forward: boolean; till: boolean} | undefined;
	last: {pattern: string; forward: boolean} | undefined;
	lastSub: {pattern: string; replacement: string} | undefined;
	highlight: boolean;
	timer: ReturnType<typeof setTimeout> | undefined;
	stop: (() => void) | undefined;
}

export interface KeyState {
	pending: string[];
	// When the last key came, in milliseconds.
	fedAt: number;
	lastParse: {register?: string; count?: number; bodyStart: number};
	// Whether a key is being read as Dim's own, a plugin having left it.
	own: boolean;
	leader: string;
	maps: Map<string, Map<string, {keys: string[]; remap: boolean}>>;
	mapKeys: string[];
	mapDepth: number;
	mapsOff: number;
	mapTimer: ReturnType<typeof setTimeout> | undefined;
}

export interface RepeatState {
	// Where :earlier and :later last left the text in its history.
	travel: {
		log: LoggedEdit[];
		length: number;
		index: number;
		end: number;
		time: number;
	} | undefined;
	changeList: Array<{path: string | undefined; line: number; col: number}>;
	changeAt: number;
	dot: {
		register?: string;
		count?: number;
		body: string[];
		select?: VisualShape;
	} |
		undefined;
	dotRecording: string[] | undefined;
	dotReplaying: number;
	replaying: number;
	recording: {register: string; keys: string[]} | undefined;
	lastMacro: string | undefined;
}

export interface SessionState {
	fileMarks: Map<string, {path: string; line: number; col: number}>;
	// Where the cursor last was in each file, to go back there on opening it.
	lastPlaces: Map<string, [number, number]>;
	recent: string[];
}

export interface Shown {
	message: Message | undefined;
	messageLog: string[];
	picker: Picker | undefined;
	popup: string | undefined;
	// The popup that answers a command typed at the command line, which
	// rises from that line and not from the cursor.
	listed?: string;
	viewing: string | undefined;
	// Starts this Dim, which is in another Dim's terminal, after all.
	nested?: () => void;
}

export interface ClipboardState {
	text: string;
	// The clipboard as last written or read, to tell when another program
	// has put something new there.
	copied: string | undefined;
}

export class Editor {
	// What's outside the editor: files, the clipboard, the language server.
	host: Host;
	// The buffers there are. The one in hand is the window's.
	buffers: Buffer[];
	bufferCounter: number;
	repeat: RepeatState;
	// The window in hand: every command works on its buffer, at its cursor.
	window: EditorWindow;
	layout: LayoutState;
	screen: ScreenState;
	// The mode, and the keys read so far towards a command.
	mode: Mode;
	keys: KeyState;
	plugins: PluginState;
	blockToEnd: boolean;
	// What's remembered between commands: registers, the last change for a dot,
	// the last search, and where the cursor has been in other files.
	registers: Map<string, Register>;
	clipboard: ClipboardState;
	search: SearchState;
	session: SessionState;
	// The unsaved text kept for each file, by its name in the state.
	keptUnsaved: Map<string, string>;
	keepTimer: ReturnType<typeof setTimeout> | undefined;
	// When Ctrl-C was pressed with nothing to cancel: a second soon after
	// it stops Dim.
	quitArmed: number;
	// The name this session is kept by for dim --resume, once it has one.
	sessionId: string | undefined;
	insert: InsertState;
	command: CommandLineState;
	ex: ExState;
	ui: Shown;
	// What the user has set: options, mappings, abbreviations and commands.
	options: Options;
	syntax: boolean;
	sidebar: SidebarState;
	// The window that follows what changes outside Dim, while one does, and
	// the files that changed, whose rows in the tree glow a while.
	following: Following | undefined;
	arrivals: Map<string, number>;
	term: TerminalState;
	language: LanguageState;

	files: FileChanges;

	constructor(host: Host) {
		const buffer = new Buffer(1, () => this.cwd());
		this.buffers = [buffer];
		this.bufferCounter = 1;
		this.repeat = {
			changeList: [],
			changeAt: 0,
			dotReplaying: 0,
			replaying: 0,
			travel: undefined,
			dot: undefined,
			dotRecording: undefined,
			recording: undefined,
			lastMacro: undefined,
		};
		this.window = {
			id: 1,
			buffer,
			cursor: {line: 0, col: 0},
			anchor: {line: 0, col: 0},
			top: 0,
			left: 0,
			skip: 0,
			width: 80,
			height: 23,
			want: 0,
			keepWant: false,
			scrolled: false,
			jumps: [],
			jumpIndex: 0,
			expanded: [],
			openFoldAtCursor: false,
			lastVisual: undefined,
			alternate: undefined,
		};
		// One window in one tab, to start with.
		const previous: Place = {focus: "editor", window: 1};
		const windows: EditorWindow[] = [this.window];
		const tree: Layout = {window: 1};
		this.layout = {
			previous,
			current: 1,
			counter: 1,
			windows,
			tree,
			tabs: [{windows, layout: tree, current: 1, previous}],
			tabIndex: 0,
			area: {width: 80, height: 24},
			focus: "editor",
		};
		this.screen = {wrapCache: new Map<string, number[]>(), goal: undefined};
		this.mode = "normal";
		this.keys = {
			pending: [],
			fedAt: 0,
			lastParse: {bodyStart: 0},
			own: false,
			leader: "\\",
			maps: new Map<string, Map<string, {keys: string[]; remap: boolean}>>(),
			mapKeys: [],
			mapDepth: 0,
			mapsOff: 0,
			mapTimer: undefined,
		};
		this.plugins = {
			writing: false,
			plugged: [],
			bound: [],
			data: {},
			generation: 0,
			telling: false,
			pickerClosed: undefined,
		};
		this.blockToEnd = false;
		this.registers = new Map<string, Register>();
		this.clipboard = {text: "unnamedplus", copied: undefined};
		this.keptUnsaved = new Map();
		this.keepTimer = undefined;
		this.quitArmed = 0;
		this.sessionId = undefined;
		this.search = {
			highlight: true,
			lastFind: undefined,
			last: undefined,
			lastSub: undefined,
			timer: undefined,
			stop: undefined,
		};
		this.session = {
			fileMarks: new Map<string, {path: string; line: number; col: number}>(),
			lastPlaces: new Map<string, [number, number]>(),
			recent: [],
		};
		this.insert = {
			literal: false,
			register: false,
			ctrlX: false,
			keys: [],
			count: 1,
			repeating: false,
			lastInserted: "",
			replaced: [],
			menuShown: false,
			abbreviations: new Map<string, string>(),
			once: undefined,
			prelude: undefined,
			block: undefined,
			completion: undefined,
			completeTimer: undefined,
		};
		this.command = {
			line: {type: ":", text: "", cursor: 0},
			selected: false,
			register: false,
			history: {":": [], "/": []},
			historyIndex: 0,
			count: undefined,
			complete: undefined,
			searchOrigin: undefined,
			incPattern: undefined,
			asked: undefined,
			choice: undefined,
		};
		this.ui = {
			messageLog: [],
			message: undefined,
			picker: undefined,
			popup: undefined,
			viewing: undefined,
		};
		this.options = {
			number: true,
			relativenumber: false,
			tabstop: 2,
			shiftwidth: 2,
			expandtab: true,
			softtabstop: -1,
			list: false,
			autoindent: true,
			ignorecase: false,
			smartcase: false,
			hlsearch: true,
			scrolloff: 5,
			foldenable: true,
			foldlevel: OPEN_ALL_LEVEL,
			wrap: true,
			linebreak: false,
			stickyscroll: true,
			minimap: false,
			images: true,
			hidden: true,
			textwidth: 0,
			timeoutlen: 1000,
			redrawtime: 2000,
			wrapscan: true,
			incsearch: true,
			cursorline: false,
			splitright: false,
			splitbelow: false,
			autopairs: false,
			undofile: false,
			colorcolumn: 0,
			autocomplete: false,
			animate: true,
		};
		this.syntax = true;
		this.ex = {
			userCommands: new Map<string, string>(),
			autocmds: [],
			firing: 0,
			listAt: -1,
			following: undefined,
			subConfirm: undefined,
			lastDir: undefined,
			listOf: undefined,
		};
		this.following = undefined;
		this.arrivals = new Map();
		this.sidebar = {
			open: false,
			findOpened: false,
			tree: undefined,
			window: undefined,
			drawn: undefined,
			did: undefined,
		};
		this.term = {
			shownRows: 0,
			input: [],
			runs: 0,
			pane: undefined,
			rows: undefined,
		};
		this.language = {
			diagnostics: new Map<string, Diagnostic[]>(),
			noted: undefined,
		};
		this.files = {undo: [], redo: [], trashed: 0, steps: undefined};
		this.host = host;
		try {
			// What's remembered from run to run, once kept as "session".
			const kept =
				this.host.state?.load("history") ?? this.host.state?.load("session");
			const saved = JSON.parse(kept ?? "null") as {
				history?: Record<string, string[]>;
				recent?: string[];
				places?: Array<[string, number, number]>;
				marks?: Array<[string, string, number, number]>;
			} | null;
			if (!saved) {
				return;
			}
			this.command.history = {
				":": saved.history?.[":"] ?? [],
				"/": saved.history?.["/"] ?? [],
			};
			this.session.recent = saved.recent ?? [];
			this.session.lastPlaces = new Map(
				(saved.places ?? []).map(([path, line, col]) => [path, [line, col]]),
			);
			this.session.fileMarks = new Map(
				(saved.marks ?? []).map(([name, path, line, col]) => [
					name,
					{path, line, col},
				]),
			);
		} catch (_err) {
			// A session that won't read is started over.
		}
	}

	get treeFocused(): boolean {
		return this.sidebar.open &&
			this.layout.focus === "tree" &&
			this.sidebar.tree !== undefined;
	}

	get terminalFocused(): boolean {
		return this.layout.focus === "terminal" && this.term.pane?.open === true;
	}

	get buffer(): Buffer {
		return this.window.buffer;
	}

	// A page is its plugin's to write, unless the plugin leaves it open.
	get fixed(): boolean {
		return (this.buffer.page !== undefined && !this.buffer.editable) ||
			!this.buffer.modifiable;
	}

	get windowCount(): number {
		return this.layout.windows.length;
	}

	get tabCount(): number {
		return this.layout.tabs.length;
	}

	// Whether long lines go on to further rows.
	get wraps(): boolean {
		return this.options.wrap && !this.buffer.tabular;
	}

	get selecting(): boolean {
		return this.mode === "visual" ||
			this.mode === "visual-line" ||
			this.mode === "visual-block";
	}

	get fileDiagnostics(): Diagnostic[] {
		const {filename} = this.buffer;
		const reported =
			(filename !== undefined && this.language.diagnostics.get(filename)) ||
			NO_NOTES;
		// What's said of the file stays on its text as it's edited.
		if (reported !== NO_NOTES) {
			this.buffer.notes = reported;
		}
		if (
			filename === undefined ||
			!this.plugins.plugged.some(({plugged}) => plugged.notes)
		) {
			return reported;
		}
		const noted = Language.pluginNotes(this).get(resolve(this.cwd(), filename));
		if (!noted) {
			return reported;
		}
		// The two together are worked out once for each time either changes.
		const files = this.language.noted!.files;
		let both = files.get(filename);
		if (both?.reported !== reported) {
			both = {reported, all: [...reported, ...noted]};
			files.set(filename, both);
		}
		return both.all;
	}

	// Keeps what the next run picks up: history, recent files, where the
	// cursor was in each, and the marks that name files.
	saveSession(): void {
		const {state} = this.host;
		if (!state) {
			return;
		}
		for (const window of Windows.allWindows(this)) {
			const name = window.buffer.filename;
			const {cursor} = window;
			if (typeof name === "string") {
				const path = resolve(this.cwd(), name);
				this.session.lastPlaces.delete(path);
				this.session.lastPlaces.set(path, [cursor.line, cursor.col]);
			}
		}
		try {
			state.save(
				"history",
				JSON.stringify({
					history: {
						":": this.command.history[":"].slice(-200),
						"/": this.command.history["/"].slice(-200),
					},
					recent: this.session.recent,
					places: [...this.session.lastPlaces]
						.slice(-300)
						.map(([path, [line, col]]) => [path, line, col]),
					marks: [...this.session.fileMarks].map(([name, mark]) => [
						name,
						mark.path,
						mark.line,
						mark.col,
					]),
				}),
			);
		} catch (_err) {
			// Nowhere to keep it; the session just isn't remembered.
		}
	}

	// Ctrl-C twice: Dim stops, keeping what's unsaved.
	leave(): void {
		this.keepUnsaved();
		this.saveSession();
		this.host.quit(this.keepOpen());
	}

	// What's open is kept under the session's name, for dim --resume to
	// open again: what to say as Dim stops, when there's anything.
	keepOpen(): string | undefined {
		const {state} = this.host;
		const current = this.buffer.filename;
		const files = [
			...(typeof current === "string" ? [current] : []),
			...this.openFiles().filter((name) => name !== current),
		].map((name) => resolve(this.cwd(), name));
		if (!state || !files.length) {
			return undefined;
		}
		this.sessionId ??= randomUUID().slice(0, 8);
		Tabs.stashTab(this);
		const tabs: KeptTab[] = this.layout.tabs.map((tab) => ({
			layout: tab.layout,
			current: tab.current,
			windows: tab.windows.map((window) => ({
				id: window.id,
				file: typeof window.buffer.filename === "string"
					? resolve(this.cwd(), window.buffer.filename)
					: undefined,
				line: window.cursor.line,
				col: window.cursor.col,
				top: window.top,
			})),
		}));
		try {
			state.save(
				resumeName(this.sessionId),
				JSON.stringify({
					cwd: this.cwd(),
					files,
					tabs,
					tab: this.layout.tabIndex,
				}),
			);
			state.save(latestName(this.cwd()), this.sessionId);
		} catch (_err) {
			// Nowhere to keep it; there's nothing to resume.
			return undefined;
		}
		return `Resume this session with:\ndim --resume ${this.sessionId}`;
	}

	// dim --resume: the files a session had open are opened again, in its
	// directory, the one shown first. With no name, it's the last session
	// in this directory.
	resume(id?: string): void {
		const {state} = this.host;
		const name = id ?? state?.load(latestName(this.cwd()));
		let kept: {cwd?: string; files?: string[]; tabs?: KeptTab[]; tab?: number} |
			null = null;
		try {
			kept = JSON.parse(
				(name === undefined ? undefined : state?.load(resumeName(name))) ??
					"null",
			) as KeptSession | null;
		} catch (_err) {
			// Kept wrong; there's nothing to resume.
		}
		if (!kept || name === undefined) {
			this.error(
				id === undefined
					? `Nothing to resume in ${this.cwd()}`
					: `No session "${id}" to resume`,
			);
			return;
		}
		if (kept.cwd && kept.cwd !== this.cwd() && this.host.chdir) {
			try {
				this.host.chdir(kept.cwd);
			} catch (_err) {
				this.error(`E344: Can't find directory "${kept.cwd}"`);
				return;
			}
		}
		this.sessionId = name;
		const files = (kept.files ?? [])
			.map((path) => this.shownName(path))
			.filter((shown) => this.host.exists(shown));
		for (const shown of files.slice().reverse()) {
			this.open(shown);
		}
		if (kept.tabs && kept.tabs.length) {
			this.layOut(kept.tabs, kept.tab ?? 0);
		}
	}

	// The tabs and panes of a session resumed, each pane on its file
	// where it was, or on nothing when the file's gone.
	layOut(tabs: KeptTab[], index: number): void {
		const from = this.window;
		this.layout.tabs = tabs.map((tab) => {
			const ids = new Map<number, number>();
			const windows = tab.windows.map((kept): EditorWindow => {
				const id = ++this.layout.counter;
				ids.set(kept.id, id);
				const shown = kept.file === undefined
					? undefined
					: this.shownName(kept.file);
				const buffer =
					(shown === undefined ? undefined : this.bufferAt(shown)) ??
					Buffers.blankBuffer(this);
				const line = Math.max(0, Math.min(kept.line, buffer.last));
				const cursor = {line, col: Math.max(0, kept.col)};
				return {
					...from,
					id,
					buffer,
					cursor,
					anchor: {...cursor},
					top: Math.max(0, Math.min(kept.top, line)),
					left: 0,
					jumps: [],
					jumpIndex: 0,
					expanded: [],
					lastVisual: undefined,
					alternate: undefined,
				};
			});
			const current = ids.get(tab.current) ?? windows[0].id;
			return {
				windows,
				layout: renumbered(tab.layout, ids),
				current,
				previous: {focus: "editor", window: current},
			};
		});
		Tabs.loadTab(
			this,
			Math.max(0, Math.min(index, this.layout.tabs.length - 1)),
		);
		Screen.clampCursor(this);
		Screen.fixView(this);
	}

	// Dim stops. Unless it's to be kept, the session is let go, and isn't
	// the one dim --resume picks up.
	exit(keep = true): void {
		this.saveSession();
		// What's still unsaved was given up, by :q! or :qa!.
		for (const name of this.keptUnsaved.keys()) {
			this.host.state?.remove(name);
		}
		this.keptUnsaved.clear();
		if (!keep) {
			this.forget();
		}
		this.host.quit(keep ? this.keepOpen() : undefined);
	}

	forget(): void {
		const {state} = this.host;
		if (!state || this.sessionId === undefined) {
			return;
		}
		state.remove(resumeName(this.sessionId));
		const latest = latestName(this.cwd());
		if (state.load(latest) === this.sessionId) {
			state.remove(latest);
		}
	}

	// Changes not yet saved are kept beside the session a moment after
	// typing stops, and when Dim is told to stop, so that a Dim killed or
	// lost gives them back when the file is next opened.
	keepSoon(): void {
		if (!this.host.state) {
			return;
		}
		clearTimeout(this.keepTimer);
		this.keepTimer = setTimeout(() => this.keepUnsaved(), KEEP_AFTER);
		this.keepTimer.unref?.();
	}

	keepUnsaved(): void {
		clearTimeout(this.keepTimer);
		this.keepTimer = undefined;
		const {state} = this.host;
		if (!state) {
			return;
		}
		const gone = new Set(this.keptUnsaved.keys());
		for (const buffer of this.buffers) {
			if (typeof buffer.filename !== "string" || !buffer.modified) {
				continue;
			}
			const name = unsavedName(resolve(this.cwd(), buffer.filename));
			gone.delete(name);
			const text = buffer.lines.join("\n");
			if (this.keptUnsaved.get(name) === text) {
				continue;
			}
			try {
				state.save(
					name,
					JSON.stringify({
						pid: this.host.pid,
						base: buffer.savedText,
						text,
						doc: buffer.doc.save(),
					}),
				);
				this.keptUnsaved.set(name, text);
			} catch (_err) {
				// They stay in memory only.
			}
		}
		for (const name of gone) {
			state.remove(name);
			this.keptUnsaved.delete(name);
		}
	}

	// Gives up the changes kept for a file, as :e! does.
	dropUnsaved(path: string): void {
		const name = unsavedName(resolve(this.cwd(), path));
		this.host.state?.remove(name);
		this.keptUnsaved.delete(name);
	}

	// Puts the text kept unsaved for the file in hand in place of its own,
	// as one change: what :recover does when the file has changed under
	// them.
	recoverUnsaved(): void {
		const {filename} = this.buffer;
		const name = typeof filename === "string"
			? unsavedName(resolve(this.cwd(), filename))
			: undefined;
		const saved = name === undefined ? undefined : this.host.state?.load(name);
		let text: string | undefined;
		try {
			text = saved === undefined
				? undefined
				: (JSON.parse(saved) as {text?: string}).text;
		} catch (_err) {
			text = undefined;
		}
		if (name === undefined || text === undefined) {
			this.error(`No unsaved changes are kept for ${this.buffer.displayName}`);
			return;
		}
		if (this.fixed) {
			throw FIXED;
		}
		this.closeChange();
		this.change();
		this.buffer.lines = text.split("\n");
		this.closeChange();
		Screen.clampCursor(this);
		this.keptUnsaved.set(name, text);
		this.info(
			`Put back the unsaved changes kept for "${filename}": u takes them out`,
		);
	}

	// Takes up the changes kept for the file just opened, when it is as
	// they began from and no running Dim has them: whether it did.
	restoreUnsaved(path: string): boolean {
		const {state} = this.host;
		if (!state) {
			return false;
		}
		const name = unsavedName(resolve(this.cwd(), path));
		try {
			const kept = JSON.parse(state.load(name) ?? "null") as {
				pid?: number;
				base: string;
				text: string;
				doc: SavedState;
			} | null;
			if (!kept) {
				return false;
			}
			if (
				kept.pid !== undefined &&
				kept.pid !== this.host.pid &&
				this.host.running?.(kept.pid)
			) {
				return false;
			}
			// The file may have changed since: what changed is taken in, unless
			// it's on lines they changed too.
			const disk = this.buffer.lines.join("\n");
			const merge = kept.base === disk
				? undefined
				: mergeLines(
					kept.base.split("\n"),
					kept.text.split("\n"),
					this.buffer.lines,
				);
			if (kept.base !== disk && !merge) {
				this.error(
					`"${path}" changed since Dim kept unsaved changes to it: :recover puts them back`,
				);
				return false;
			}
			const doc = new EditableState({saved: kept.doc});
			if (doc.value !== kept.text) {
				// What was being typed when they were kept.
				doc.checkpoint();
				doc.applyEdit(Edit.diff(doc.value, kept.text));
			}
			if (merge) {
				doc.checkpoint();
				doc.applyEdit(Edit.diff(doc.value, merge.lines.join("\n")));
			}
			this.buffer.restore(doc);
			this.keptUnsaved.set(name, doc.value);
			this.info(
				merge
					? `Restored unsaved changes to "${path}", merged with the file's own since: :e! drops them`
					: `Restored unsaved changes to "${path}" from when Dim stopped: :e! drops them`,
			);
			return true;
		} catch (_err) {
			return false;
		}
	}

	// With undofile set, a file's history is kept beside the session when it
	// is written, and taken up again when the same text is next opened.
	saveUndo(path: string): void {
		const {state} = this.host;
		if (!state || !this.options.undofile) {
			return;
		}
		const text = this.buffer.lines.join("\n");
		try {
			state.save(
				`undo/${encodeURIComponent(resolve(this.cwd(), path))}`,
				JSON.stringify({
					version: UNDOFILE_VERSION,
					length: text.length,
					hash: hashText(text),
					log: this.buffer.editLog.slice(-MAX_KEPT_EDITS)
						.map((logged) => [logged.time, logged.edit.parts]),
					doc: this.buffer.doc.save(),
				}),
			);
		} catch (_err) {
			// The history stays in memory only.
		}
	}

	loadUndo(path: string): void {
		const {state} = this.host;
		if (!state || !this.options.undofile) {
			return;
		}
		try {
			const saved = JSON.parse(
				state.load(`undo/${encodeURIComponent(resolve(this.cwd(), path))}`) ??
				"null",
			) as {
				version?: number;
				length: number;
				hash: number;
				log: Array<[number, Array<string | number>]>;
				doc?: SavedState;
				undo?: Array<Array<string | number>>;
				redo?: Array<Array<string | number>>;
			} | null;
			const text = this.buffer.lines.join("\n");
			if (
				!saved || saved.length !== text.length || saved.hash !== hashText(text)
			) {
				return;
			}
			let doc: EditableState | undefined;
			if (saved.version === UNDOFILE_VERSION && saved.doc) {
				doc = new EditableState({saved: saved.doc});
			} else if (saved.version === undefined) {
				doc = oldHistory(
					text,
					(saved.undo ?? []).map((parts) => new Edit(parts)),
					(saved.redo ?? []).map((parts) => new Edit(parts)),
				);
			}
			if (doc?.value !== text) {
				return;
			}
			this.buffer.doc = doc;
			this.buffer.openedVersion = doc.version;
			this.buffer.writtenVersion = doc.version;
			this.buffer.editLog = saved.log.map(([time, parts]) => ({
				time,
				edit: new Edit(parts),
			}));
		} catch (_err) {
			// A history that won't read is left behind.
		}
	}

	cwd(): string {
		return this.host.cwd?.() ?? "/";
	}

	displayPath(path: string): string {
		const rel = relative(this.cwd(), path);
		return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : path;
	}

	openPath(path: string): boolean {
		if (this.buffer.filename && this.buffer.path === path) {
			return true;
		}
		if (
			this.buffer.modified &&
			!this.options.hidden &&
			!Buffers.bufferShared(this)
		) {
			this.error("E37: No write since last change (add ! to override)");
			return false;
		}
		this.open(this.displayPath(path));
		return true;
	}

	expandFile(arg: string): string | undefined {
		let failed = false;
		const out = arg.replace(
			/\\([%#])|([%#])((?::[phtre])*)/g,
			(_, escaped: string | undefined, sign: string, mods: string) => {
				if (escaped) {
					return escaped;
				}
				// On a page that's a version of a file, % is the file.
				const name = sign === "%"
					? this.buffer.filename ??
						(this.buffer.of === undefined
							? undefined
							: this.displayPath(this.buffer.of))
					: Buffers.bufferByNumber(
						this,
						this.window.alternate,
					)?.filename as string |
						undefined;
				if (name === undefined) {
					this.error(
						sign === "%"
							? "E499: Empty file name for '%'"
							: "E194: No alternate file name to substitute for '#'",
					);
					failed = true;
					return "";
				}
				let path = name;
				for (const mod of mods.split(":").slice(1)) {
					if (mod === "p") {
						path = resolve(this.cwd(), path);
					} else if (mod === "h") {
						path = dirname(path);
					} else if (mod === "t") {
						path = basename(path);
					} else if (mod === "r") {
						path = path.slice(0, path.length - extname(path).length);
					} else if (mod === "e") {
						path = extname(path).slice(1);
					}
				}
				return path;
			},
		);
		return failed ? undefined : out === arg ? out : normalize(out);
	}

	quit(bang: boolean): void {
		if (this.layout.windows.length > 1) {
			Windows.closeWindow(this, bang);
			return;
		}
		if (this.layout.tabs.length > 1) {
			Tabs.closeTab(this, bang);
			return;
		}
		if (this.buffer.modified && !bang) {
			this.error("E37: No write since last change (add ! to override)");
			return;
		}
		const other = bang ? undefined : Buffers.changedBuffers(this)[0];
		if (other) {
			// What stops the quit is brought into view, not left out of sight.
			Buffers.useBuffer(this, other);
			Screen.fixView(this);
			this.error(
				`E162: "${other.displayName}" has unsaved changes (:w to save, :q! to discard)`,
			);
			return;
		}
		// Closing the last file there was, there's nothing to come back to.
		this.exit(this.openFiles().some((name) => name !== this.buffer.filename));
	}

	writeAll(bang: boolean): boolean {
		for (const buffer of Buffers.changedBuffers(this)) {
			if (
				!Buffers.withBuffer(this, buffer, () => Commands.write(this, "", bang))
			) {
				const message = this.ui.message;
				const window = this.layout.windows.find(
					(each) => each.buffer === buffer,
				);
				if (window) {
					Windows.focusWindow(this, window.id);
				} else {
					Buffers.useBuffer(this, buffer);
				}
				this.ui.message = message;
				return false;
			}
		}
		return true;
	}

	open(path: string): void {
		if (isImagePath(path) && this.host.imageData) {
			this.ui.viewing = path;
			return;
		}
		let content: string | undefined;
		try {
			content = this.host.read(path);
		} catch (error) {
			this.error(`"${path}" ${(error as Error).message}`);
			return;
		}
		if (path !== this.buffer.filename) {
			const other = Buffers.bufferFor(this, path);
			if (other) {
				Buffers.useBuffer(this, other);
				return;
			}
			// A page stays the page it is: a file never opens over one.
			if (
				Buffers.bufferShared(this) ||
				this.buffer.filename !== undefined ||
				this.buffer.page !== undefined ||
				this.buffer.modified
			) {
				Buffers.useBuffer(this, Buffers.blankBuffer(this));
			}
		}
		this.buffer.filename = path;
		this.window.top = 0;
		this.window.left = 0;
		this.window.cursor = {line: 0, col: 0};
		this.buffer.marks.clear();
		if (content === undefined) {
			this.load("");
			this.buffer.eol = true;
			this.info(`"${path}" [New]`);
		} else {
			this.load(content);
			// As in Vim, a file that can't be written opens read-only.
			this.buffer.readonly = this.host.writable
				? !this.host.writable(path)
				: false;
			this.info(
				`"${path}" ${this.buffer.readonly ? "[readonly] " : ""}${this.buffer.lines.length}L, ${byteLength(content)}B`,
			);
		}
		if (content !== undefined) {
			if (!this.restoreUnsaved(path)) {
				this.loadUndo(path);
			}
			const place = this.session.lastPlaces.get(resolve(this.cwd(), path));
			if (place && place[0] <= this.buffer.last) {
				this.window.cursor = {line: place[0], col: place[1]};
				this.window.openFoldAtCursor = true;
			}
		}
		const indent = detectIndent(this.buffer.lines);
		if (indent) {
			this.options.expandtab = indent.expandtab;
			this.options.shiftwidth = indent.shiftwidth;
		}
		this.buffer.filetype = detectFiletype(path, this.buffer.lines[0]);
		this.remember(path);
		Language.startServer(this);
		Plugging.tell(this, "opened");
		if (this.ex.autocmds.length) {
			const said = this.ui.message;
			for (const event of content === undefined
				? ["BufNewFile", "BufEnter"]
				: ["BufRead", "BufReadPost", "BufEnter"]) {
				Commands.fire(this, event, path);
			}
			Commands.fire(this, "FileType", this.buffer.filetype);
			this.ui.message = said;
		}
	}

	markSaved(): void {
		this.commitStep();
		this.buffer.savedText = this.buffer.lines.join("\n");
		this.buffer.writtenVersion = this.buffer.doc.version;
		Plugging.tell(this, "saved");
	}

	// Every row drawn around this buffer's lines: the images Markdown
	// links, and what plugins draw.
	around(): Around {
		const markdown =
			this.buffer.filetype === "markdown" && this.host.imageData !== undefined;
		if (!markdown && !this.plugins.plugged.some(({plugged}) => plugged.rows)) {
			return NOTHING_AROUND;
		}
		const had = Plugging.answered<Around>(this, "rows");
		if (had) {
			return had;
		}
		// A plugin that asks how tall a line is while answering finds what
		// there is so far.
		const all = Plugging.answer(this, "rows", {
			above: new Map<number, Row[]>(),
			below: new Map<number, Row[]>(),
		});
		const add = (
			side: Map<number, ShownRow[]>,
			line: number,
			rows: ShownRow[] | undefined,
		): void => {
			if (rows?.length && line >= 0 && line <= this.buffer.last) {
				side.set(line, [...(side.get(line) ?? []), ...rows]);
			}
		};
		if (markdown) {
			for (const [line, text] of this.buffer.lines.entries()) {
				if (text.includes("![")) {
					add(all.below, line, this.pictures(text));
				}
			}
		}
		for (const each of Plugging.gather<Between[]>(this, "rows").flat()) {
			add(all.above, each.line, each.above);
			add(all.below, each.line, each.below);
		}
		return all;
	}

	// The images a line of Markdown links that can be read, each a row
	// to stand for it. A path is read from the file's folder.
	pictures(line: string): ShownRow[] {
		const from = this.buffer.path === undefined
			? this.cwd()
			: dirname(this.buffer.path);
		return imageLinks(line).flatMap((link) => {
			let path = resolve(from, link);
			try {
				path = resolve(from, decodeURI(link));
			} catch (_err) {
				// A % that starts no escape is a %.
			}
			if (!PICTURES.has(path)) {
				const src = isImagePath(path) ? this.host.imageData?.(path) : undefined;
				const size =
					src &&
					imageSize(
						Uint8Array.from(atob(src.slice(src.indexOf(",") + 1)), (char) =>
							char.charCodeAt(0),
						),
					);
				PICTURES.set(path, size && src ? {src, ...size} : undefined);
			}
			const image = PICTURES.get(path);
			return image?.width && image.height ? [{text: "", image}] : [];
		});
	}

	// Whether the buffer's lines have nothing drawn between them.
	bare(): boolean {
		const {above, below} = this.around();
		return !above.size && !below.size;
	}

	// The rows shown above a line. A closed fold keeps only what's above
	// its first line.
	rowsAbove(line: number): ShownRow[] {
		const {above} = this.around();
		if (!above.size || line > this.buffer.last) {
			return NO_ROWS;
		}
		const fold = this.buffer.folds.closedAt(line);
		return fold && line !== fold.from
			? NO_ROWS
			: this.fit(above.get(line) ?? NO_ROWS);
	}

	rowsBelow(line: number): ShownRow[] {
		const {below} = this.around();
		return !below.size ||
			line > this.buffer.last ||
			this.buffer.folds.closedAt(line)
			? NO_ROWS
			: this.fit(below.get(line) ?? NO_ROWS);
	}

	// Rows cut to the window's width as a line's text is, when lines wrap,
	// and an image made the rows it takes: no more than a third of the
	// window's height.
	fit(rows: ShownRow[]): ShownRow[] {
		const pictures = rows.some((row) => row.image);
		if (!rows.length || (!this.wraps && !pictures)) {
			return rows;
		}
		const width = Screen.textWidth(this);
		const {tabstop, images} = this.options;
		const tall = Math.max(1, Math.floor(this.window.height / 3));
		const key = `${width}\u0000${tabstop}\u0000${this.wraps}\u0000${images}\u0000${tall}`;
		const had = FITTED.get(rows);
		if (had?.key === key) {
			return had.rows;
		}
		const fitted = rows.flatMap((row): ShownRow[] => {
			const {image} = row;
			if (image) {
				if (!images) {
					return [];
				}
				const cells = imageCells(image, width, tall);
				return Array.from(
					{length: cells.rows},
					(_, part) => ({text: "", picture: {src: image.src, part, ...cells}}),
				);
			}
			if (!this.wraps) {
				return [row];
			}
			const starts = wrapText(row.text, width, tabstop);
			return starts.length < 2
				? [row]
				: starts.map((start, at): Row => {
					const end = starts[at + 1] ?? row.text.length;
					return {
						text: row.text.slice(start, end),
						tone: row.tone,
						number: at ? undefined : row.number,
						marks: row.marks?.flatMap(
							([group, from, to]): Array<[string, number, number]> =>
								(Math.min(to, end) > Math.max(from, start)
									? [
										[
											group,
											Math.max(from, start) - start,
											Math.min(to, end) - start,
										],
									]
									: []),
						),
					};
				});
		});
		FITTED.set(rows, {key, rows: fitted});
		return fitted;
	}

	// A search for text: its lines listed, for the box to narrow as any
	// list's. With nothing to look for, what's typed in the box is what's
	// looked for, as it's typed.
	openSearch(query: string): void {
		if (!this.host.search) {
			this.error("File search isn't available");
			return;
		}
		if (query.trim()) {
			const tree = Sidebar.showInTree(
				this,
				`:grep ${query}`,
				[],
				{keep: true, fixed: true},
			);
			const picker = tree?.finder;
			clearTimeout(this.search.timer);
			this.search.stop?.();
			this.search.stop =
				tree && this.host.search(query, (hits) => {
					if (this.sidebar.tree === tree && tree.finder === picker) {
						tree.setItems(
							Sidebar.treeItems(this, hits.map((hit) => searchItem(hit, query))),
						);
						this.host.redraw?.();
					}
				});
			return;
		}
		Sidebar.showInTree(
			this,
			`:grep ${query}`,
			[],
			{keep: true, live: true, typing: !query.trim()},
		);
		this.runSearch();
	}

	runSearch(): void {
		const tree = this.sidebar.tree;
		const picker = tree?.finder;
		clearTimeout(this.search.timer);
		this.search.stop?.();
		this.search.stop = undefined;
		if (!tree || !picker?.live || !this.host.search) {
			return;
		}
		const query = picker.query;
		if (!query.trim()) {
			tree.setItems([]);
			return;
		}
		this.search.timer = setTimeout(() => {
			this.search.stop = this.host.search!(query, (hits) => {
				if (
					this.sidebar.tree !== tree ||
					tree.finder !== picker ||
					picker.query !== query
				) {
					return;
				}
				tree.setItems(
					Sidebar.treeItems(this, hits.map((hit) => searchItem(hit))),
				);
				this.host.redraw?.();
			});
		}, SEARCH_DELAY);
		this.search.timer.unref?.();
	}

	// Gives the buffer in hand new text, as its file has it: the text is
	// unchanged from here, and its history starts over.
	load(content: string): void {
		this.buffer.load(content);
		this.told();
		this.options.foldlevel = OPEN_ALL_LEVEL;
	}

	feedKeys(text: string): void {
		for (const key of parseKeys(text)) {
			this.feed(key);
		}
	}

	// A key and, when the terminal says where it is, the key in its place
	// on a US keyboard.
	feed(key: string, us?: string): void {
		key = this.commandKey(key, us);
		this.keys.fedAt = Date.now();
		if (this.repeat.recording && !this.repeat.replaying) {
			this.repeat.recording.keys.push(key);
		}
		try {
			if (!this.mapped(key)) {
				this.dispatch(key);
			}
			this.keepSoon();
		} catch (error) {
			if (error !== FIXED) {
				throw error;
			}
			// Whatever was under way is dropped, and the text is as it was.
			this.keys.pending = [];
			if (this.mode !== "normal") {
				this.mode = "normal";
				Screen.clampCursor(this);
			}
			this.error(
				this.buffer.modifiable
					? `E21: [${this.buffer.page}] can't be changed`
					: "E21: Cannot make changes, 'modifiable' is off",
			);
		}
	}

	// A key from a layout without Latin letters is, as a command, the key
	// in its place on a US keyboard: in normal and visual mode, but not as
	// the character f, t or r takes, nor in a box being typed in.
	commandKey(key: string, us: string | undefined): string {
		if (
			!(this.mode === "normal" || this.selecting) ||
			this.ui.picker ||
			(this.treeFocused && this.sidebar.tree?.typing) ||
			LITERAL_NEXT.has(this.keys.pending.at(-1) ?? "")
		) {
			return key;
		}
		return us ?? usKey(key) ?? key;
	}

	// Keys typed in a mode go through its mappings first. A key that might
	// begin a longer mapping waits for the next one to settle it.
	mapped(key: string): boolean {
		const mode = this.mode === "normal"
			? "n"
			: this.mode === "insert"
			? "i"
			: this.mode.startsWith("visual") ? "v" : "";
		const table = this.keys.maps.get(mode);
		const idle =
			mode !== "n" ||
			(this.keys.pending.length === 0 && this.layout.focus === "editor");
		if (
			!table?.size ||
			this.keys.mapsOff ||
			!idle ||
			this.ui.picker ||
			(this.ui.popup !== undefined && !this.insert.menuShown)
		) {
			return false;
		}
		const keys = [...this.keys.mapKeys, key];
		const typed = keys.join("\u0000");
		const longer = [...table.keys()].some((other) =>
			other.startsWith(`${typed}\u0000`));
		const exact = table.get(typed);
		clearTimeout(this.keys.mapTimer);
		if (longer) {
			this.keys.mapKeys = keys;
			if (this.options.timeoutlen > 0 && !this.repeat.replaying) {
				// Nothing more came: the keys run as they stand.
				this.keys.mapTimer = setTimeout(() => {
					this.keys.mapKeys = [];
					if (exact) {
						this.runMapping(exact);
					} else {
						for (const waiting of keys) {
							this.dispatch(waiting);
						}
					}
					this.host.redraw?.();
				}, this.options.timeoutlen);
				this.keys.mapTimer.unref?.();
			}
			return true;
		}
		this.keys.mapKeys = [];
		if (exact) {
			this.runMapping(exact);
			return true;
		}
		if (keys.length === 1) {
			return false;
		}
		// The keys so far led nowhere: they run as typed, or as the mapping
		// they spelled before the last key, and that key starts over.
		const before = table.get(keys.slice(0, -1).join("\u0000"));
		if (before) {
			this.runMapping(before);
		} else {
			for (const waiting of keys.slice(0, -1)) {
				this.dispatch(waiting);
			}
		}
		if (!this.mapped(key)) {
			this.dispatch(key);
		}
		return true;
	}

	runMapping(mapping: {keys: string[]; remap: boolean}): void {
		if (this.keys.mapDepth > 50) {
			this.error("E223: Recursive mapping");
			return;
		}
		this.keys.mapDepth++;
		this.repeat.replaying++;
		if (!mapping.remap) {
			this.keys.mapsOff++;
		}
		try {
			for (const key of mapping.keys) {
				this.feed(key);
			}
		} finally {
			this.keys.mapDepth--;
			this.repeat.replaying--;
			if (!mapping.remap) {
				this.keys.mapsOff--;
			}
		}
	}

	mapCommand(name: string, arg: string): boolean {
		const parts = /^([nvxi]?)(nore|un)?map$/.exec(name);
		if (!parts) {
			return false;
		}
		const modes = parts[1] === "x" ? ["v"] : parts[1] ? [parts[1]] : ["n", "v"];
		const keys = (text: string): string[] => parseKeys(text).map((key) =>
			(/^<space>$/i.test(key)
				? " "
				: /^<leader>$/i.test(key)
					? this.keys.leader
					: /^<bar>$/i.test(key) ? "|" : key));
		const [, from = "", to = ""] = /^(\S+)\s*(.*)$/.exec(arg.trim()) ?? [];
		if (!from || (parts[2] !== "un" && !to)) {
			this.error(
				parts[2] === "un" ? "Use :unmap keys" : "Use :map keys what-they-do",
			);
			return true;
		}
		for (const mode of modes) {
			const table =
				this.keys.maps.get(mode) ??
				new Map<string, {keys: string[]; remap: boolean}>();
			this.keys.maps.set(mode, table);
			if (parts[2] === "un") {
				table.delete(keys(from).join("\u0000"));
			} else {
				table.set(keys(from).join("\u0000"), {
					keys: keys(to),
					remap: parts[2] !== "nore",
				});
			}
		}
		return true;
	}

	// A file changed outside Dim. A buffer takes the new text a stretch at
	// a time, so what's on the screen stays where it was, what came in
	// glows, and the language server hears of it. Undo passes over it, to take back only what was done here. One with changes unsaved takes what
	// changed on disk into its own, unless both changed the same lines.
	fileChanged(path: string, content: string): void {
		const name = isAbsolute(path) ? this.shownName(path) : path;
		const buffer = this.bufferAt(name);
		if (!buffer) {
			return;
		}
		Buffers.withBuffer(this, buffer, () => {
			const text = content.replaceAll("\r\n", "\n");
			const eol = text.endsWith("\n");
			const next = (eol ? text.slice(0, -1) : text).split("\n");
			if (
				next.length === this.buffer.lines.length &&
				next.every((line, index) => line === this.buffer.lines[index])
			) {
				return;
			}
			if (this.buffer.modified) {
				const merge = mergeLines(
					this.buffer.savedText.split("\n"),
					this.buffer.lines,
					next,
				);
				if (!merge) {
					this.error(
						`"${name}" changed on disk on lines you've changed too. :e! to reload, :w to overwrite`,
					);
					return;
				}
				Follow.take(this, merge.lines);
				this.told();
				this.buffer.savedText = next.join("\n");
				this.info(`"${name}" changed on disk: its changes are in with yours`);
				return;
			}
			Follow.take(this, next);
			this.told();
			this.buffer.eol = eol;
			this.buffer.savedVersion = this.buffer.version;
			this.markSaved();
			this.info(`"${name}" changed on disk`);
		});
		Plugging.tell(this, "refresh");
		Screen.fixView(this);
	}

	// The files open in buffers, for whoever watches them.
	openFiles(): string[] {
		return this.buffers.map((buffer) => buffer.filename)
			.filter((name): name is string => typeof name === "string");
	}

	dispatch(key: string): void {
		this.window.scrolled = false;
		if (key !== "<C-c>") {
			this.quitArmed = 0;
		}
		if (
			this.ui.nested &&
			this.buffer.untouched &&
			this.mode === "normal" &&
			!this.ui.picker
		) {
			if (key === "<CR>") {
				const begin = this.ui.nested;
				this.ui.nested = undefined;
				begin();
				return;
			}
			if (key !== ":") {
				this.info(
					"Enter starts this Dim anyway, :q goes back to the one it's in",
				);
				return;
			}
		}
		if (this.ui.viewing !== undefined) {
			this.ui.viewing = undefined;
			return;
		}
		const hadPopup = this.ui.popup !== undefined && !this.insert.menuShown;
		this.ui.popup = undefined;
		this.insert.menuShown = false;
		if (hadPopup && (key === "<Esc>" || key === "<C-c>")) {
			return;
		}
		if (this.ui.picker) {
			this.pickerKey(key);
			Folding.settleFolds(this);
			Screen.clampCursor(this);
			Screen.fixView(this);
			return;
		}
		if (this.command.choice) {
			const {done} = this.command.choice;
			this.command.choice = undefined;
			// What was said before the question isn't said again after it.
			this.ui.message = undefined;
			if (key !== "<Esc>" && key !== "<C-c>") {
				done(key);
			}
			Screen.clampCursor(this);
			Screen.fixView(this);
			return;
		}
		if (this.ex.subConfirm) {
			Substitute.confirmKey(this, key);
			Folding.settleFolds(this);
			Screen.clampCursor(this);
			Screen.fixView(this);
			return;
		}
		if (this.mode === "normal" && this.terminalFocused) {
			Windows.terminalKey(this, key);
			return;
		}
		if (this.treeFocused && (this.mode === "normal" || this.selecting)) {
			Sidebar.treeKey(this, key);
			Folding.settleFolds(this);
			Screen.clampCursor(this);
			return;
		}
		switch (this.mode) {
			case "normal":
				this.normalKey(key);
				break;
			case "insert":
			case "replace":
				Insert.insertKey(this, key);
				break;
			case "visual":
			case "visual-line":
			case "visual-block":
				Visual.visualKey(this, key);
				break;
			case "cmdline":
				CommandLine.cmdlineKey(this, key);
				break;
		}
		if (this.mode !== "insert" && this.mode !== "replace") {
			this.closeChange();
		} else {
			this.commitStep();
		}
		Folding.settleFolds(this);
		Screen.clampCursor(this);
		Screen.fixView(this);
	}

	paste(text: string): void {
		text = text.replace(/\r\n?/g, "\n");
		if (this.ui.picker) {
			this.ui.picker.insert(text.split("\n")[0]);
			return;
		}
		if (
			this.mode === "normal" && this.treeFocused && this.sidebar.tree?.typing
		) {
			for (const key of [...text.split("\n")[0]]) {
				Sidebar.treeKey(this, key);
			}
			return;
		}
		if (this.mode === "cmdline") {
			const line = text.split("\n")[0];
			const {text: current, cursor} = this.command.line;
			this.command.line.text =
				current.slice(0, cursor) + line + current.slice(cursor);
			this.command.line.cursor += line.length;
			return;
		}
		if (this.selecting) {
			// Pasting over a selection replaces it, as P does from a register.
			this.keys.pending = [];
			this.registers.set("\u0000", {
				text: this.mode === "visual-line" ? text.replace(/\n$/, "") : text,
				linewise: false,
			});
			for (const key of ['"', "\u0000", "P"]) {
				this.dispatch(key);
			}
			this.registers.delete("\u0000");
			return;
		}
		// Outside insert mode a paste goes after the cursor, as p does, so
		// that pasting again carries on from the end of the last.
		const typing = this.mode === "insert" || this.mode === "replace";
		const line = this.buffer.lines[this.window.cursor.line];
		const at = typing || !line
			? this.window.cursor
			: {line: this.window.cursor.line, col: this.window.cursor.col + 1};
		const end = this.insertText(at, text);
		if (typing) {
			this.window.cursor = end;
		} else {
			this.window.cursor = {line: end.line, col: Math.max(0, end.col - 1)};
		}
		if (this.mode === "insert" || this.mode === "replace") {
			this.commitStep();
		} else {
			this.closeChange();
		}
		this.window.want = displayCol(
			this.buffer.lines[this.window.cursor.line],
			this.window.cursor.col,
			this.options.tabstop,
		);
		Folding.settleFolds(this);
		Screen.clampCursor(this);
		Screen.fixView(this);
	}

	click(line: number, column: number): void {
		if (this.mode === "cmdline") {
			return;
		}
		if (this.selecting) {
			Visual.exitVisual(this);
		}
		this.keys.pending = [];
		Windows.focusPane(this, "editor");
		line = Folding.rowStart(
			this.buffer,
			Math.max(0, Math.min(this.buffer.last, line)),
		);
		const col = colFromDisplay(
			this.buffer.lines[line],
			column,
			this.options.tabstop,
		);
		this.window.cursor = {line, col};
		Screen.clampCursor(this);
		this.window.want = Folding.isFoldMarker(this.buffer, line)
			? Math.min(column, Folding.foldIndent(this, line))
			: displayCol(
				this.buffer.lines[this.window.cursor.line],
				this.window.cursor.col,
				this.options.tabstop,
			);
		Screen.fixView(this);
	}

	drag(line: number, column: number): void {
		if (this.mode !== "normal" && !this.selecting) {
			return;
		}
		line = Folding.rowStart(
			this.buffer,
			Math.max(0, Math.min(this.buffer.last, line)),
		);
		const col = colFromDisplay(
			this.buffer.lines[line],
			column,
			this.options.tabstop,
		);
		if (this.mode === "normal") {
			if (line === this.window.cursor.line && col === this.window.cursor.col) {
				return;
			}
			Visual.startVisual(this, "visual");
		}
		this.window.cursor = {line, col};
		Screen.clampCursor(this);
		this.window.want = displayCol(
			this.buffer.lines[this.window.cursor.line],
			this.window.cursor.col,
			this.options.tabstop,
		);
		Screen.fixView(this);
	}

	selectAt(line: number, column: number, clicks: number): void {
		this.click(line, column);
		if (this.mode !== "normal") {
			return;
		}
		if (clicks >= 3) {
			Visual.startVisual(this, "visual-line");
			return;
		}
		const range = Objects.wordObject(this.window, true, false, 1);
		if (!range || range.linewise) {
			return;
		}
		Visual.startVisual(this, "visual");
		this.window.anchor = {...range.start};
		this.window.cursor = {
			line: range.end.line,
			col: Math.max(range.start.col, range.end.col - 1),
		};
		Screen.fixView(this);
	}

	searchRegExp(): RegExp | undefined {
		const pattern = this.command.incPattern ?? this.search.last?.pattern;
		if (pattern === undefined) {
			return undefined;
		}
		try {
			return vimToRegExp(pattern, this.options);
		} catch (_err) {
			return undefined;
		}
	}

	info(text: string): void {
		this.ui.message = {text, error: false};
		this.logMessage(text);
	}

	error(text: string): void {
		this.ui.message = {text, error: true};
		this.logMessage(text);
	}

	logMessage(text: string): void {
		this.ui.messageLog.push(text);
		if (this.ui.messageLog.length > 200) {
			this.ui.messageLog.shift();
		}
	}

	afterCommand(): void {
		if (this.window.keepWant) {
			this.window.keepWant = false;
		} else {
			Screen.clampCursor(this);
			this.window.want = displayCol(
				this.buffer.lines[this.window.cursor.line],
				this.window.cursor.col,
				this.options.tabstop,
			);
		}
	}

	// The language server hears of a change to the buffer in hand, whether
	// or not it's showing.
	told(): void {
		const {buffer} = this;
		if (buffer.filename !== undefined) {
			this.host.textChanged?.(buffer.filename, () => buffer.lines.join("\n"));
		}
	}

	// The buffer keeps its own text and history. What the editor adds is
	// the cursor, the list of places changed, and telling whoever listens.
	change(): void {
		if (this.fixed && !this.plugins.writing) {
			throw FIXED;
		}
		const began = this.buffer.change(this.window.cursor);
		this.told();
		if (!began) {
			return;
		}
		const last = this.repeat.changeList.at(-1);
		if (
			!last ||
			last.path !== this.buffer.filename ||
			last.line !== this.window.cursor.line
		) {
			this.repeat.changeList.push({
				path: this.buffer.filename,
				...this.window.cursor,
			});
			if (this.repeat.changeList.length > 100) {
				this.repeat.changeList.shift();
			}
		}
		this.repeat.changeAt = this.repeat.changeList.length;
	}

	commitStep(): void {
		const edit = this.buffer.commitStep();
		if (edit) {
			Plugging.tell(this, "changed", edit);
		}
	}

	closeChange(): void {
		const edit = this.buffer.closeChange();
		if (edit) {
			Plugging.tell(this, "changed", edit);
		}
	}

	undo(count: number): void {
		if (this.fixed) {
			throw FIXED;
		}
		this.closeChange();
		const before = this.buffer.lines.slice();
		try {
			for (let i = 0; i < count; i++) {
				const edit = this.buffer.undo();
				if (!edit) {
					this.info("Already at oldest change");
					return;
				}
				this.applied(edit);
			}
		} finally {
			this.undone(before);
		}
	}

	// What going back or forth in undo changed glows, as what comes from
	// outside does, in a colour of its own.
	undone(before: string[]): void {
		Follow.glowAt(
			this,
			this.buffer,
			diffLines(before, this.buffer.lines),
			"undo",
		);
	}

	// Takes back the edits that made a change, as a review rejects it.
	revert(ids: EditId[]): void {
		if (this.fixed) {
			throw FIXED;
		}
		this.closeChange();
		const edit = this.buffer.revert(ids);
		if (edit) {
			this.applied(edit);
		}
	}

	redo(count: number): void {
		if (this.fixed) {
			throw FIXED;
		}
		this.closeChange();
		const before = this.buffer.lines.slice();
		try {
			for (let i = 0; i < count; i++) {
				const edit = this.buffer.redo();
				if (!edit) {
					this.info("Already at newest change");
					return;
				}
				this.applied(edit);
			}
		} finally {
			this.undone(before);
		}
	}

	// The buffer in hand has had an edit: the cursor goes to it.
	applied(edit: Edit): void {
		this.told();
		this.window.cursor = this.buffer.editStart(edit) ?? this.window.cursor;
		Plugging.tell(this, "changed", edit);
	}

	insertText(pos: Pos, text: string): Pos {
		this.change();
		const parts = text.split("\n");
		const line = this.buffer.lines[pos.line];
		const head = line.slice(0, pos.col);
		const tail = line.slice(pos.col);
		if (parts.length === 1) {
			this.buffer.lines[pos.line] = head + text + tail;
			return {line: pos.line, col: pos.col + text.length};
		}
		const last = parts[parts.length - 1];
		this.buffer.lines.splice(
			pos.line,
			1,
			head + parts[0],
			...parts.slice(1, -1),
			last + tail,
		);
		return {line: pos.line + parts.length - 1, col: last.length};
	}

	deleteRange(range: Range): void {
		this.change();
		if (range.linewise) {
			this.buffer.lines.splice(range.from, range.to - range.from + 1);
			if (this.buffer.lines.length === 0) {
				this.buffer.lines.push("");
			}
			return;
		}
		const {start, end} = range;
		const head = this.buffer.lines[start.line].slice(0, start.col);
		const tail = this.buffer.lines[end.line].slice(end.col);
		this.buffer.lines.splice(
			start.line,
			end.line - start.line + 1,
			head + tail,
		);
	}

	setRegister(
		name: string | undefined,
		text: string,
		linewise: boolean,
		kind: "yank" | "delete",
		block = false,
	): void {
		if (name === "_") {
			return;
		}
		let register: Register = block ? {text, linewise, block} : {text, linewise};
		if (name && /^[A-Z]$/.test(name)) {
			name = name.toLowerCase();
			const old = this.registers.get(name);
			if (old) {
				register = {
					text: old.linewise || linewise
						? `${old.text}\n${text}`
						: old.text + text,
					linewise: old.linewise || linewise,
				};
			}
		}
		if (name && name !== '"') {
			this.registers.set(name, register);
			if (name === "+" || name === "*") {
				this.copy(register);
			}
		}
		// What the clipboard held when Dim first deleted something was
		// copied before that, and isn't to be put in place of it.
		if (
			kind === "delete" &&
			(!name || name === '"') &&
			this.clipboard.text &&
			this.clipboard.copied === undefined
		) {
			this.clipboard.copied = this.host.clipboard?.() ?? "";
		}
		this.registers.set('"', register);
		if (!name || name === '"') {
			if (kind === "yank") {
				this.registers.set("0", register);
				if (this.clipboard.text) {
					this.registers.set("+", register);
					this.copy(register);
				}
			} else if (linewise || text.includes("\n")) {
				for (let i = 9; i > 1; i--) {
					const previous = this.registers.get(String(i - 1));
					if (previous) {
						this.registers.set(String(i), previous);
					}
				}
				this.registers.set("1", register);
			} else {
				this.registers.set("-", register);
			}
		}
	}

	copy(register: Register): void {
		this.clipboard.copied = register.text + (register.linewise ? "\n" : "");
		this.host.copy?.(this.clipboard.copied);
	}

	// Text copied in another program since the clipboard was last written
	// or read becomes the + register, and the unnamed one with it.
	readClipboard(): void {
		const text = this.host.clipboard?.();
		if (!text || text === this.clipboard.copied) {
			return;
		}
		this.clipboard.copied = text;
		const linewise = text.endsWith("\n");
		const register = {text: linewise ? text.slice(0, -1) : text, linewise};
		this.registers.set("+", register);
		if (this.clipboard.text) {
			this.registers.set('"', register);
		}
	}

	getRegister(name: string): Register | undefined {
		if (name === "*") {
			name = "+";
		}
		if (name === "+" || (name === '"' && this.clipboard.text)) {
			this.readClipboard();
		}
		const fixed = name === "%"
			? this.buffer.filename
			: name === "#"
? Buffers.bufferByNumber(this, this.window.alternate)?.filename as string |
	undefined
			: name === ":"
? this.command.history[":"].at(-1)
			: name === "/"
? this.search.last?.pattern
			: name === "." ? this.insert.lastInserted || undefined : undefined;
		if (fixed !== undefined) {
			return {text: fixed, linewise: false};
		}
		return this.registers.get(name.toLowerCase());
	}

	setJump(): void {
		const {line, col} = this.window.cursor;
		const path = this.buffer.filename;
		const {page} = this.buffer;
		this.buffer.marks.set("'", {line, col});
		this.window.jumps = this.window.jumps.filter(
			(jump) => jump.path !== path || jump.page !== page || jump.line !== line,
		);
		this.window.jumps.push({path, page, line, col});
		if (this.window.jumps.length > 100) {
			this.window.jumps.shift();
		}
		this.window.jumpIndex = this.window.jumps.length;
	}

	stepJumps(step: number): void {
		const atEnd = this.window.jumpIndex >= this.window.jumps.length;
		if (step < 0 && atEnd && this.window.jumps.length) {
			this.setJump();
			this.window.jumpIndex = this.window.jumps.length - 1;
		}
		const index = this.window.jumpIndex + step;
		const jump = this.window.jumps[index];
		if (!jump) {
			if (step < 0 && atEnd) {
				this.window.jumpIndex = this.window.jumps.length;
			}
			return;
		}
		// A page is gone back to as a file is, while it's still there.
		if (jump.path === undefined && jump.page !== this.buffer.page) {
			const page = jump.page === undefined
				? undefined
				: this.buffers.find((buffer) => buffer.page === jump.page);
			if (!page) {
				this.window.jumps.splice(index, 1);
				this.window.jumpIndex = Math.min(
					this.window.jumps.length,
					step < 0 ? index : this.window.jumpIndex,
				);
				return;
			}
			Buffers.useBuffer(this, page);
		}
		if (this.goTo(jump.path, jump.line, jump.col)) {
			this.window.jumpIndex = index;
		} else if (atEnd) {
			this.window.jumpIndex = this.window.jumps.length;
		}
	}

	goTo(path: string | undefined, line: number, col: number): boolean {
		if (path !== undefined && isImagePath(path) && this.host.imageData) {
			this.ui.viewing = path;
			return false;
		}
		if (path !== undefined && path !== this.buffer.filename) {
			if (
				this.buffer.modified &&
				!this.options.hidden &&
				!Buffers.bufferShared(this)
			) {
				this.error(`E37: No write since last change (save to go to ${path})`);
				return false;
			}
			this.open(path);
		}
		this.window.cursor = {
			line: Math.max(0, Math.min(this.buffer.last, line)),
			col,
		};
		this.window.openFoldAtCursor = true;
		return true;
	}

	openPicker(title: string, items: PickerItem[]): void {
		this.keys.pending = [];
		this.ui.picker = new Picker(title, items);
	}

	clickPicker(index: number, clicks: number): void {
		const {picker} = this.ui;
		if (picker && index < picker.matches.length) {
			picker.selected = index;
			if (clicks >= 2) {
				this.feed("<CR>");
			}
		}
	}

	pickerKey(key: string): void {
		const picker = this.ui.picker!;
		const query = picker.query;
		const action = picker.key(key);
		if (picker.live && picker.query !== query && !action) {
			this.runSearch();
		}
		if (action) {
			clearTimeout(this.search.timer);
			this.search.stop?.();
			this.search.stop = undefined;
		}
		if (action === "close") {
			this.ui.picker = undefined;
			const closed = this.plugins.pickerClosed;
			this.plugins.pickerClosed = undefined;
			closed?.();
		} else if (action) {
			const item = picker.current!;
			this.ui.picker = undefined;
			this.plugins.pickerClosed = undefined;
			Windows.focusPane(this, "editor");
			if (action !== "pick") {
				Windows.split(this, action === "pick-beside" ? "row" : "column");
			}
			if (item.run) {
				item.run();
				return;
			}
			this.setJump();
			if (this.goTo(item.path, item.line ?? 0, item.col ?? 0)) {
				this.window.want = displayCol(
					this.buffer.lines[this.window.cursor.line],
					this.window.cursor.col,
					this.options.tabstop,
				);
			}
		}
	}

	remember(path: string): void {
		const full = resolve(this.cwd(), path);
		this.session.recent = [
			full,
			...this.session.recent.filter((other) => other !== full),
		].slice(0, MAX_RECENT);
	}

	expandSelection(): void {
		if (!this.syntax || !this.buffer.filetype) {
			this.error("No syntax tree for this file");
			return;
		}
		this.buffer.parsed.setFiletype(this.buffer.filetype);
		this.buffer.parsed.update(this.buffer.lines, this.buffer.revisionCounter);
		const visual = this.selecting;
		const [low, high] = visual && before(this.window.cursor, this.window.anchor)
			? [this.window.cursor, this.window.anchor]
			: [this.window.anchor, this.window.cursor];
		const start = visual ? low : this.window.cursor;
		const end = visual
			? {line: high.line, col: charEnd(this.buffer.lines[high.line], high.col)}
			: this.window.cursor;
		const found = this.buffer.parsed.enclosing(start, end);
		if (!found) {
			return;
		}
		const now = {
			mode: this.mode,
			anchor: {...this.window.anchor},
			cursor: {...this.window.cursor},
		};
		const last = this.window.expanded[this.window.expanded.length - 1];
		if (
			!visual ||
			!last ||
			!samePlace(last.to, this.window.anchor, this.window.cursor)
		) {
			this.window.expanded = [];
		}
		const to = found.end.col > 0
			? {line: found.end.line, col: found.end.col - 1}
			: {
				line: found.end.line - 1,
				col: Math.max(0, this.buffer.lines[found.end.line - 1].length - 1),
			};
		if (!visual) {
			Visual.startVisual(this, "visual");
		}
		this.mode = "visual";
		this.window.anchor = {...found.start};
		this.window.cursor = {...to};
		this.window.expanded.push({
			from: now,
			to: {anchor: {...this.window.anchor}, cursor: {...this.window.cursor}},
		});
	}

	// Shows a buffer in a pane beside the one in hand, which keeps the
	// cursor, unless a pane shows it already.
	showBeside(buffer: Buffer): void {
		if (this.layout.windows.some((window) => window.buffer === buffer)) {
			return;
		}
		const old = this.layout.current;
		Windows.split(this, "row");
		if (this.layout.current === old) {
			Buffers.useBuffer(this, buffer);
			return;
		}
		Windows.withWindow(this, old, () => {
			Buffers.useBuffer(this, buffer);
			this.window.cursor = {line: this.buffer.last, col: 0};
		});
	}

	shownName(path: string): string {
		const near = relative(this.cwd(), path);
		return near.startsWith("..") || isAbsolute(near) ? path : near;
	}

	bufferAt(path: string): Buffer | undefined {
		return Language.isCurrentFile(this, path)
			? this.buffer
			: Buffers.bufferFor(this, path);
	}

	loadBuffer(path: string): Buffer | undefined {
		let content: string | undefined;
		try {
			content = this.host.read(path);
		} catch (_err) {
			return undefined;
		}
		const buffer = Buffers.blankBuffer(this);
		const level = this.options.foldlevel;
		Buffers.withBuffer(this, buffer, () => {
			this.buffer.filename = path;
			this.load(content ?? "\n");
			this.buffer.filetype = detectFiletype(path, this.buffer.lines[0]);
		});
		this.options.foldlevel = level;
		return buffer;
	}

	fileInfo(): void {
		const {lines, filename, modified} = this.buffer;
		const percent = Math.floor(
			((this.window.cursor.line + 1) * 100) / lines.length,
		);
		this.info(
			`"${filename ?? "[No Name]"}"${modified ? " [Modified]" : ""} ${lines.length} line${
				lines.length === 1 ? "" : "s"
			} --${percent}%--`,
		);
	}

	normalKey(key: string): void {
		if (key === "<Esc>" || key === "<C-c>") {
			if (this.keys.pending.length === 0 && key === "<C-c>") {
				if (Date.now() - this.quitArmed < QUIT_AGAIN) {
					this.leave();
					return;
				}
				this.quitArmed = Date.now();
				this.info("Ctrl-C again quits, keeping what's unsaved");
			}
			this.keys.pending = [];
			if (this.insert.once) {
				this.insert.once = undefined;
				this.mode = "insert";
			}
			return;
		}
		this.keys.pending.push(key);
		let parsed: Parsed | null;
		try {
			parsed = this.parseNormal(new KeyReader(this.keys.pending));
		} catch (error) {
			if (error === INCOMPLETE) {
				return;
			}
			this.keys.pending = [];
			throw error;
		}
		const keys = this.keys.pending;
		this.keys.pending = [];
		const once = this.insert.once;
		this.insert.once = undefined;
		if (!parsed) {
			if (once) {
				this.mode = "insert";
			}
			return;
		}
		parsed.run();
		this.afterCommand();
		if (once && this.mode === "normal") {
			// The cursor was pulled back off the end of the line; put it there again.
			const end = this.buffer.lines[this.window.cursor.line].length;
			if (
				(this.window.cursor.line === once.line &&
					this.window.cursor.col === once.col - 1 &&
					once.col === end) || keys.at(-1) === "$" || keys.at(-1) === "<End>"
			) {
				this.window.cursor.col = end;
			}
			this.mode = "insert";
			return;
		}
		if (parsed.repeatable && !this.repeat.dotReplaying) {
			const {register, count, bodyStart} = this.keys.lastParse;
			this.repeat.dot = {register, count, body: keys.slice(bodyStart)};
			if (this.mode === "insert" || this.mode === "replace") {
				this.repeat.dotRecording = this.repeat.dot.body;
			}
		}
	}

	parseScroll(key: string, count: number | undefined): Parsed | null {
		const n = count ?? 1;
		switch (key) {
			case "<C-d>":
			case "<C-u>":
				return {
					run: () => {
						const amount =
							count ?? Math.max(1, Math.floor(this.window.height / 2));
						const sign = key === "<C-d>" ? 1 : -1;
						if (
							sign > 0
								? Folding.rowEnd(this.buffer, this.window.cursor.line) >=
									this.buffer.last
								: Folding.rowStart(this.buffer, this.window.cursor.line) <= 0
						) {
							return;
						}
					this.window.top = Math.min(
						Screen.lastTop(this),
						Folding.moveRows(this.buffer, this.window.top, sign * amount),
					);
					this.window.skip = 0;
					const line = Folding.moveRows(
						this.buffer,
						this.window.cursor.line,
						sign * amount,
					);
					this.window.cursor = {
						line,
						col: firstNonBlank(this.buffer.lines[line]),
					};
					this.window.scrolled = true;
					},
				};
			case "<C-f>":
			case "<PageDown>":
			case "<C-b>":
			case "<PageUp>":
				return {
					run: () => {
						const sign = key === "<C-f>" || key === "<PageDown>" ? 1 : -1;
						const page = Math.max(1, this.window.height - 2) * n;
					this.window.top = Math.min(
						Screen.lastTop(this),
						Folding.moveRows(this.buffer, this.window.top, sign * page),
					);
					this.window.skip = 0;
					this.window.scrolled = true;
					this.window.keepWant = false;
					},
				};
			case "<C-e>":
				return {run: () => Screen.scrollRows(this, n)};
			case "<C-y>":
				return {run: () => Screen.scrollRows(this, -n)};
			case "zz":
			case "z.":
			case "zt":
			case "z<CR>":
			case "zb":
			case "z-":
				return {
					run: () => {
						const line = this.window.cursor.line;
						const scrolloff = Math.min(
							this.options.scrolloff,
							Math.floor((this.window.height - 1) / 2),
						);
						const size = Screen.lineHeight(
							this,
							Folding.rowStart(this.buffer, line),
						);
						if (key === "zz" || key === "z.") {
						this.window.top = Screen.topAbove(
							this,
							line,
							0,
							Math.floor((this.window.height - size) / 2),
							true,
						);
						} else if (key === "zt" || key === "z<CR>") {
						this.window.top = Screen.topAbove(
							this,
							line,
							0,
							Screen.topMargin(this, scrolloff),
							false,
						);
						} else {
						this.window.top = Screen.topAbove(
							this,
							line,
							0,
							Math.max(0, this.window.height - size - scrolloff),
							true,
						);
						}
					this.window.skip = 0;
					if (key.length > 2 || key === "z." || key === "z-") {
						this.window.cursor.col = firstNonBlank(this.buffer.lines[line]);
					}
					this.window.scrolled = true;
					this.window.keepWant = false;
					},
				};
		}
		return null;
	}

	parseCount(k: KeyReader, key: string): {key: string; count?: number} {
		let digits = "";
		while (/^[1-9]$/.test(key) || (digits !== "" && key === "0")) {
			digits += key;
			key = k.next();
		}
		return {key, count: digits ? Number(digits) : undefined};
	}

	parseNormal(k: KeyReader): Parsed | null {
		let key = k.next();
		let register: string | undefined;
		if (key === '"') {
			register = k.next();
			if (!/^[a-zA-Z0-9"_+*%#:/.-]$/.test(register)) {
				return null;
			}
			key = k.next();
		}
		const parsedCount = this.parseCount(k, key);
		key = parsedCount.key;
		const count = parsedCount.count;
		this.keys.lastParse = {register, count, bodyStart: k.i - 1};
		const n = count ?? 1;
		const keys = Plugging.boundKeys(this, key, k);
		if (keys.length > 1) {
			key = keys.join("");
		} else if (
			key === "g" || key === "z" || key === "Z" || key === "[" || key === "]"
		) {
			key += k.next();
		}
		if (this.window.id === TREE) {
			return Sidebar.parseTree(this, key, k, count, register);
		}
		const heading = count === undefined && register === undefined
			? Folding.headingKey(this, key)
			: undefined;
		if (heading) {
			return {run: () => Folding.runFoldCommand(this, heading, 1)};
		}
		const bound = this.keys.own
			? []
			: this.plugins.bound.filter(
				(each) => each.run && each.keys.join("") === key,
			);
		if (bound.length) {
			const typed = k.keys.slice(0, k.i);
			// One that changed the text is a change, and a dot repeats it.
			const parsed: Parsed = {
				run: () => {
					const before = this.buffer.revisionCounter;
					// Each plugin that binds the key may leave it to the next.
					if (
						bound.every(
							(each) => Plugging.held(this, () =>
								Plugging.ask(
									this,
									each.from,
									undefined,
									() => each.run?.(count),
								)) === false,
						)
					) {
						// They all left it, so it's read again as Dim's own.
						this.keys.own = true;
						try {
							const ours = this.parseNormal(new KeyReader(typed));
							ours?.run();
							parsed.repeatable = ours?.repeatable;
						} catch (error) {
							if (error !== INCOMPLETE) {
								throw error;
							}
						} finally {
							this.keys.own = false;
						}
						return;
					}
					parsed.repeatable = this.buffer.revisionCounter !== before;
				},
			};
			return parsed;
		}

		if (
			[
				"d",
				"c",
				"y",
				">",
				"<",
				"g~",
				"gu",
				"gU",
				"zf",
				"gq",
				"gc",
				"=",
				"!",
				"g?",
				"gw",
			].includes(key)
		) {
			return Operators.parseOperator(this, key, k, register, count);
		}

		if (key === "<C-n>") {
			return {run: () => Commands.ex(this, "TreeToggle")};
		}
		if (key === "<C-p>") {
			return {run: () => Sidebar.findInTree(this)};
		}

		if (
			MARKER_KEYS.has(key) &&
			Folding.isFoldMarker(this.buffer, this.window.cursor.line)
		) {
			return {
				run: () => {
					const indent = Folding.foldIndent(this, this.window.cursor.line);
					const at = Math.min(this.window.want, indent);
					this.window.keepWant = true;
					if (key === "0" || key === "<Home>") {
						this.window.want = 0;
					} else if (key === "^") {
						this.window.want = indent;
					} else if (key === "l" || key === "<Right>") {
						if (at < indent) {
							this.window.want = Math.min(indent, at + n);
						} else {
							const line = Folding.foldPreview(
								this.buffer,
								this.window.cursor.line,
							);
							this.window.cursor = {
								line,
								col: firstNonBlank(this.buffer.lines[line]),
							};
							this.window.openFoldAtCursor = true;
							this.window.keepWant = false;
						}
					} else {
						this.window.want = Math.max(0, at - n);
					}
				},
			};
		}

		const scroll = this.parseScroll(key, count);
		if (scroll) {
			return scroll;
		}

		const motion = this.parseMotion(key, k);
		if (motion === null) {
			return null;
		}
		if (motion) {
			return {
				run: () => {
					this.moveBy(motion, count);
					this.window.openFoldAtCursor ||= FOLD_OPENING_MOTIONS.has(key);
				},
			};
		}

		return Object.hasOwn(normalKeys, key)
			? normalKeys[key](this, {key, k, count, n, register})
			: null;
	}

	simpleMotion(key: string): Motion {
		return this.parseMotion(key, new KeyReader([]))!;
	}

	playMacro(name: string | undefined, count: number): void {
		if (!name || this.repeat.replaying > 100) {
			return;
		}
		const register = this.getRegister(name);
		if (!register) {
			return;
		}
		this.repeat.lastMacro = name;
		const keys = parseKeys(register.text);
		this.repeat.replaying++;
		try {
			for (let i = 0; i < count; i++) {
				for (const key of keys) {
					this.feed(key);
				}
			}
		} finally {
			this.repeat.replaying--;
		}
	}

	parseMotion(key: string, k: KeyReader): Motion | null | undefined {
		const bound = this.plugins.bound.find(
			(each) => each.move && each.keys.join("") === key,
		);
		if (bound) {
			// Whether it takes whole lines is known once it has answered.
			const motion: Motion = {
				kind: "exclusive",
				jump: true,
				move: (from, count) => {
					const record = this.buffer;
					const to = Plugging.ask(this,
						bound.from,
						undefined,
						() => bound.move?.(
							Plugging.pluginBuffer(this, record, bound.from),
							from,
							count ?? 1,
						),
					);
					if (!to || to.path !== undefined) {
						return null;
					}
					motion.kind = to.col === undefined ? "linewise" : "exclusive";
					const line = Math.max(0, Math.min(this.buffer.last, to.line));
					return {
						line,
						col: Math.max(
							0,
							Math.min(this.buffer.lines[line].length, to.col ?? 0),
						),
					};
				},
			};
			return motion;
		}
		return Object.hasOwn(motionKeys, key)
			? motionKeys[key](this, {key, k})
			: undefined;
	}

	moveBy(motion: Motion, count: number | undefined): void {
		const from = {...this.window.cursor};
		const to = motion.move(from, count, false);
		if (!to) {
			return;
		}
		if (motion.jump) {
			this.setJump();
		}
		this.window.cursor = motion.vertical
			? {line: to.line, col: Screen.wantCol(this, to.line)}
			: to;
		if (motion.vertical) {
			this.window.keepWant = true;
		} else if (motion.toEnd) {
			this.window.want = Infinity;
			this.window.keepWant = true;
		}
	}
}

export function isImagePath(path: string): boolean {
	return /\.(png|jpe?g|gif|bmp)$/i.test(path);
}

export function samePlace(
	place: {anchor: Pos; cursor: Pos},
	anchor: Pos,
	cursor: Pos,
): boolean {
	return place.anchor.line === anchor.line &&
		place.anchor.col === anchor.col &&
		place.cursor.line === cursor.line &&
		place.cursor.col === cursor.col;
}

export function byteLength(text: string): number {
	return new TextEncoder().encode(text).length;
}
