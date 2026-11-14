import {basename, dirname, extname, isAbsolute, normalize, relative, resolve} from "node:path";
import {pathToFileURL} from "node:url";

import {Edit} from "@b9g/revise/edit.js";
import {EditHistory} from "@b9g/revise/history.js";

import {diffLines, type Hunk, hunkPatch, type Sign, signs} from "./diff.ts";
import {type Fold, Folds, indentFolds, patchLines} from "./folds.ts";
import type {AgentClient, AgentUpdate, PermissionChoice, PromptPart} from "./acp.ts";
import type {SearchHit} from "./git.ts";
import type {CodeAction, Diagnostic, FileEdit, FormatOptions, Location, LocationKind, SymbolEntry, TextEdit} from "./lsp.ts";
import {Picker, type PickerItem} from "./picker.ts";
import {detectFiletype, FILETYPES, Syntax} from "./syntax.ts";
import {type Entry, FileTree, type FindOptions, type TreeAction} from "./tree.ts";

export interface Pos {
	line: number;
	col: number;
}

export type Mode =
	| "normal"
	| "insert"
	| "replace"
	| "visual"
	| "visual-line"
	| "cmdline";

export interface Host {
	read(path: string): string | undefined;
	write(path: string, text: string): void;
	exists(path: string): boolean;
	quit(): void;
	copy?(text: string): void;
	lineCount?(path: string): number | undefined;
	list?(path: string): Entry[];
	isDirectory?(path: string): boolean;
	cwd?(): string;
	definition?(path: string, text: string, line: number, col: number, kind?: LocationKind): Promise<Location[]>;
	rename?(path: string, text: string, line: number, col: number, name: string): Promise<FileEdit[]>;
	format?(path: string, text: string, lines: [number, number] | undefined, options: FormatOptions): Promise<TextEdit[]>;
	codeActions?(path: string, text: string, line: number, col: number): Promise<CodeAction[]>;
	hasLanguageServer?(path: string): boolean;
	agent?(client: AgentClient): AgentHandle;
	redraw?(): void;
	listFiles?(): string[];
	imageData?(path: string): string | undefined;
	references?(path: string, text: string, line: number, col: number): Promise<Location[]>;
	hover?(path: string, text: string, line: number, col: number): Promise<string | undefined>;
	symbols?(path: string, text: string): Promise<SymbolEntry[]>;
	startLanguageServer?(path: string, text: string): void;
	textChanged?(path: string, text: () => string): void;
	shell?: string;
	search?(query: string, done: (hits: SearchHit[]) => void): () => void;
	git?: GitHost;
}

export interface AgentHandle {
	prompt(parts: PromptPart[]): Promise<string>;
	cancel(): void;
	stop(): void;
}

export interface GitHost {
	base(path: string): string | undefined;
	branch(): string | undefined;
	status(): Map<string, string>;
	stage(path: string, patch: (name: string) => string): string | undefined;
	blame(path: string, line: number): string;
	run(args: string[]): {output: string; ok: boolean};
	review?(name?: string): string | undefined;
	stopReview?(): void;
	reviewing?(): string | undefined;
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
	stickyscroll: boolean;
	minimap: boolean;
	hidden: boolean;
}

const OPEN_ALL_LEVEL = 99;
const SEARCH_DELAY = 40;

const FOLD_OPENING_MOTIONS = new Set([
	"h", "l", "<Left>", "<Right>", "<BS>", "<C-h>", " ", "0", "^", "$", "|", "w", "W", "b", "B", "e", "E", "ge", "gE",
	"f", "F", "t", "T", ";", ",", "%", "n", "N", "*", "#", "'", "`", "{", "}", "[d", "]d", "[c", "]c",
]);

const MARKER_KEYS = new Set(["h", "l", "<Left>", "<Right>", "<BS>", "<C-h>", "0", "^", "<Home>"]);

const OPTION_NAMES: Record<string, keyof Options> = {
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
	stickyscroll: "stickyscroll",
	sticky: "stickyscroll",
	minimap: "minimap",
	hidden: "hidden",
	hid: "hidden",
};

const COMMANDS: Array<[string, number]> = [
	["write", 1],
	["quit", 1],
	["wq", 2],
	["xit", 1],
	["exit", 3],
	["edit", 1],
	["set", 2],
	["nohlsearch", 3],
	["substitute", 1],
	["delete", 1],
	["yank", 1],
	["join", 1],
	["put", 2],
	["undo", 1],
	["redo", 3],
	["qall", 2],
	["quitall", 5],
	["wqall", 3],
	["xall", 2],
	["update", 2],
	["retab", 3],
	["fold", 2],
	["foldopen", 5],
	["foldclose", 5],
	["split", 2],
	["vsplit", 2],
	["new", 3],
	["vnew", 3],
	["only", 2],
	["close", 3],
	["resize", 3],
	["vertical", 4],
	["ls", 2],
	["bnext", 2],
	["bprevious", 2],
	["bNext", 2],
	["bdelete", 2],
	["bfirst", 2],
	["brewind", 2],
	["blast", 2],
	["buffer", 1],
	["tabnew", 6],
	["tabedit", 4],
	["tabclose", 4],
	["tabonly", 4],
	["tabnext", 4],
	["tabprevious", 4],
	["tabNext", 4],
	["tabfirst", 6],
	["tabrewind", 4],
	["tablast", 4],
	["tabmove", 4],
	["tabs", 4],
];

const FILE_COMMANDS = new Set([
	"write", "wq", "xit", "exit", "update", "edit", "split", "vsplit", "new", "vnew", "tabnew", "tabedit",
]);

const WINDOW_FIELDS = [
	"cursor",
	"anchor",
	"top",
	"left",
	"width",
	"height",
	"want",
	"keepWant",
	"scrolled",
	"skip",
	"jumps",
	"jumpIndex",
	"expanded",
	"lastVisual",
	"openFoldAtCursor",
	"alternate",
] as const;

const BUFFER_FIELDS = [
	"lines",
	"filename",
	"filetype",
	"parsed",
	"folds",
	"foldmethod",
	"foldLines",
	"foldsRevision",
	"lastFoldLevel",
	"undoHistory",
	"editLog",
	"initialText",
	"stepBase",
	"stepCursor",
	"group",
	"groupBefore",
	"groupVersions",
	"version",
	"savedVersion",
	"changeOpen",
	"eol",
	"dos",
	"gitBase",
	"gitCache",
	"marks",
	"revisionCounter",
] as const;

let revisions = 0;

const MAX_STICKY = 3;
const MAX_RECENT = 50;
const RECENT_BOOST = 6;

function listCommand(name: string, query: string): string {
	return query ? `:${name} ${query}` : `:${name}`;
}

function insertWindow(node: Layout, target: number, id: number, split: "row" | "column"): Layout {
	if ("window" in node) {
		return node.window === target ? {split, children: [{window: id}, node]} : node;
	}
	const index = node.children.findIndex((child) => "window" in child && child.window === target);
	if (index >= 0 && node.split === split) {
		node.children.splice(index, 0, {window: id});
		return node;
	}
	node.children = node.children.map((child) => insertWindow(child, target, id, split));
	return node;
}

function removeWindow(node: Layout, id: number): Layout | undefined {
	if ("window" in node) {
		return node.window === id ? undefined : node;
	}
	const children = node.children
		.map((child) => removeWindow(child, id))
		.filter((child): child is Layout => child !== undefined)
		.flatMap((child) => ("split" in child && child.split === node.split ? child.children : [child]));
	if (children.length === 1) {
		return children[0];
	}
	node.children = children;
	return node;
}

type Split = {split: "row" | "column"; children: Layout[]; weights?: number[]; room?: number};
type Layout = {window: number} | Split;

function shares(weights: number[], room: number, min: number): number[] {
	const floor = Math.min(min, Math.floor(room / weights.length));
	const total = weights.reduce((sum, weight) => sum + weight, 0) || 1;
	const exact = weights.map((weight) => (room * weight) / total);
	const sizes = exact.map((value) => Math.max(floor, Math.floor(value)));
	let left = room - sizes.reduce((sum, size) => sum + size, 0);
	const order = exact
		.map((value, index) => ({index, rest: value - Math.floor(value)}))
		.sort((a, b) => b.rest - a.rest || a.index - b.index);
	for (let i = 0; left > 0; i = (i + 1) % order.length) {
		sizes[order[i].index]++;
		left--;
	}
	while (left < 0) {
		const big = sizes.indexOf(Math.max(...sizes));
		if (sizes[big] <= floor) {
			break;
		}
		sizes[big]--;
		left++;
	}
	return sizes;
}

function equalize(node: Layout): void {
	if ("split" in node) {
		node.weights = undefined;
		node.children.forEach(equalize);
	}
}

export interface WindowRect {
	id: number;
	x: number;
	y: number;
	width: number;
	height: number;
}

interface EditorWindow {
	id: number;
	state: Record<string, unknown>;
	buffer: Record<string, unknown>;
}

interface Tab {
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

interface BufferPlace {
	cursor: Pos;
	top: number;
	left: number;
}

interface Place {
	focus: Focus;
	window: number;
}

export interface Register {
	text: string;
	linewise: boolean;
}

export type Range =
	| {linewise: false; start: Pos; end: Pos}
	| {linewise: true; from: number; to: number};

type MotionKind = "exclusive" | "inclusive" | "linewise";

interface Motion {
	kind: MotionKind;
	jump?: boolean;
	vertical?: boolean;
	toEnd?: boolean;
	move(from: Pos, count: number | undefined, operator: boolean): Pos | null;
}

interface VisualShape {
	linewise: boolean;
	lines: number;
	col: number;
}

interface Parsed {
	run(): void;
	repeatable?: boolean;
}

export interface LoggedEdit {
	time: number;
	edit: Edit;
}

export function replay(initial: string, edits: Iterable<LoggedEdit>): string {
	let text = initial;
	for (const {edit} of edits) {
		text = edit.apply(text);
	}
	return text;
}

function offsetOf(lines: string[], pos: Pos): number {
	let offset = 0;
	for (let i = 0; i < pos.line && i < lines.length; i++) {
		offset += lines[i].length + 1;
	}
	return offset + Math.min(pos.col, lines[pos.line]?.length ?? 0);
}

export function lineEdit(before: string[], after: string[], hint?: Pos): Edit | undefined {
	let prefix = 0;
	while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) {
		prefix++;
	}
	if (prefix === before.length && prefix === after.length) {
		return undefined;
	}
	let suffix = 0;
	while (
		suffix < Math.min(before.length, after.length) - prefix &&
		before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
	) {
		suffix++;
	}
	const low = Math.max(0, prefix - 1);
	const beforeWindow = before.slice(low, Math.min(before.length, before.length - suffix + 1)).join("\n");
	const afterWindow = after.slice(low, Math.min(after.length, after.length - suffix + 1)).join("\n");
	if (beforeWindow === afterWindow) {
		return undefined;
	}
	let start = 0;
	for (let i = 0; i < low; i++) {
		start += before[i].length + 1;
	}
	let length = before.length - 1;
	for (const line of before) {
		length += line.length;
	}
	const startHint = hint === undefined
		? undefined
		: Math.max(0, Math.min(beforeWindow.length, offsetOf(before, hint) - start));
	const parts = Edit.diff(beforeWindow, afterWindow, startHint).parts;
	const shifted = parts.slice(0, -1).map((part, i) => (i % 3 === 0 ? (part as number) + start : part));
	shifted.push(length);
	return new Edit(shifted);
}

export interface Message {
	text: string;
	error: boolean;
}

export interface Cmdline {
	type: ":" | "/" | "?";
	text: string;
	cursor: number;
}

const INCOMPLETE = Symbol("incomplete");

class KeyReader {
	keys: string[];
	i = 0;
	constructor(keys: string[]) {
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
	return (text.match(/<[A-Za-z0-9-]+>|<C-\]>|<C-\^>|[\s\S]/gu) ?? []).map((key) =>
		key.toLowerCase() === "<lt>" ? "<" : key,
	);
}

export function keysToText(keys: string[]): string {
	return keys.map((key) => (key === "<" ? "<lt>" : key)).join("");
}

function isChar(key: string): boolean {
	return [...key].length === 1;
}

function charClass(ch: string | undefined, big: boolean): number {
	if (ch === undefined || /\s/.test(ch)) {
		return 0;
	}
	if (big) {
		return 1;
	}
	return /[\p{L}\p{N}_]/u.test(ch) ? 2 : 1;
}

function leading(text: string): string {
	return /^\s*/.exec(text)![0];
}

export function detectIndent(lines: string[]): {expandtab: boolean; shiftwidth: number} | undefined {
	let tabs = 0;
	let spaces = 0;
	let previous: number | undefined = 0;
	const steps = new Map<number, number>();
	for (const line of lines.slice(0, 2000)) {
		if (line.trim() === "") {
			continue;
		}
		const indent = leading(line);
		if (indent.startsWith("\t")) {
			tabs++;
			previous = undefined;
			continue;
		}
		if (indent.includes("\t") || line[indent.length] === "*") {
			previous = undefined;
			continue;
		}
		if (indent.length > 1) {
			spaces++;
		}
		if (previous !== undefined) {
			const step = Math.abs(indent.length - previous);
			if (step >= 2 && step <= 8) {
				steps.set(step, (steps.get(step) ?? 0) + 1);
			}
		}
		previous = indent.length;
	}
	if (tabs > spaces) {
		return {expandtab: false, shiftwidth: 0};
	}
	let best: number | undefined;
	for (const [step, count] of steps) {
		const most = best === undefined ? 0 : steps.get(best)!;
		if (count > most || (count === most && step < best!)) {
			best = step;
		}
	}
	return spaces && best ? {expandtab: true, shiftwidth: best} : undefined;
}

function spanWhitespace(from: number, to: number, tabstop: number, expandtab: boolean): string {
	if (expandtab) {
		return " ".repeat(to - from);
	}
	let out = "";
	let column = from;
	while (column + tabstop - (column % tabstop) <= to) {
		out += "\t";
		column += tabstop - (column % tabstop);
	}
	return out + " ".repeat(to - column);
}

function firstNonBlank(text: string): number {
	const match = /\S/.exec(text);
	return match ? match.index : Math.max(0, text.length - 1);
}

function applyTextEdits(lines: string[], edits: TextEdit[]): string[] {
	const text = lines.join("\n");
	const starts: number[] = [];
	let total = 0;
	for (const line of lines) {
		starts.push(total);
		total += line.length + 1;
	}
	const offset = (line: number, col: number): number =>
		line >= lines.length ? text.length : starts[line] + Math.min(col, lines[line].length);
	const sorted = edits
		.map((edit, index) => ({from: offset(edit.line, edit.col), to: offset(edit.endLine, edit.endCol), text: edit.text, index}))
		.sort((a, b) => b.from - a.from || b.index - a.index);
	let out = text;
	for (const edit of sorted) {
		out = out.slice(0, edit.from) + edit.text.replaceAll("\r\n", "\n") + out.slice(edit.to);
	}
	const result = out.split("\n");
	if (result.length > 1 && result[result.length - 1] === "" && lines[lines.length - 1] !== "") {
		result.pop();
	}
	return result;
}

function wrapParagraphs(lines: string[], width: number): string[] {
	const out: string[] = [];
	let words: string[] = [];
	let indent = "";
	const flush = (): void => {
		let row = "";
		for (const word of words) {
			if (row && indent.length + row.length + 1 + word.length > width) {
				out.push(indent + row);
				row = word;
			} else {
				row = row ? `${row} ${word}` : word;
			}
		}
		if (row) {
			out.push(indent + row);
		}
		words = [];
	};
	for (const line of lines) {
		if (!line.trim()) {
			flush();
			out.push("");
			continue;
		}
		if (!words.length) {
			indent = /^\s*/.exec(line)![0];
		}
		words.push(...line.trim().split(/\s+/));
	}
	flush();
	return out;
}

function before(a: Pos, b: Pos): boolean {
	return a.line < b.line || (a.line === b.line && a.col < b.col);
}

function toggleCase(text: string): string {
	return [...text]
		.map((ch) => {
			const upper = ch.toUpperCase();
			return ch === upper ? ch.toLowerCase() : upper;
		})
		.join("");
}

function isWide(code: number): boolean {
	return (
		(code >= 0x1100 && code <= 0x115f) ||
		(code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
		(code >= 0xac00 && code <= 0xd7a3) ||
		(code >= 0xf900 && code <= 0xfaff) ||
		(code >= 0xfe30 && code <= 0xfe4f) ||
		(code >= 0xff00 && code <= 0xff60) ||
		(code >= 0xffe0 && code <= 0xffe6)
	);
}

export function charWidth(
	text: string,
	i: number,
	column: number,
	tabstop: number,
): number {
	const code = text.charCodeAt(i);
	if (code === 9) {
		return tabstop - (column % tabstop);
	}
	if (code < 0x20 || code === 0x7f) {
		return 2;
	}
	if (code >= 0xdc00 && code <= 0xdfff) {
		return 0;
	}
	if (code >= 0xd800 && code <= 0xdbff) {
		return 2;
	}
	if ((code >= 0x300 && code <= 0x36f) || code === 0x200d || code === 0xfe0f) {
		return 0;
	}
	return isWide(code) ? 2 : 1;
}

export function wrapText(text: string, width: number, tabstop: number): number[] {
	const starts = [0];
	let rowStart = 0;
	let breakAt = -1;
	let breakColumn = 0;
	let column = 0;
	for (let i = 0; i < text.length; i++) {
		const size = charWidth(text, i, column, tabstop);
		while (size > 0 && column + size > rowStart + width && i > starts[starts.length - 1]) {
			if (breakAt > starts[starts.length - 1]) {
				starts.push(breakAt);
				rowStart = breakColumn;
			} else {
				starts.push(i);
				rowStart = column;
			}
			breakAt = -1;
		}
		column += size;
		if (text[i] === " " || text[i] === "\t") {
			breakAt = i + 1;
			breakColumn = column;
		}
	}
	return starts;
}

export interface ScreenRow {
	line: number;
	part: number;
	from: number;
	to: number;
}

export function displayCol(text: string, col: number, tabstop: number): number {
	let column = 0;
	for (let i = 0; i < col && i < text.length; i++) {
		column += charWidth(text, i, column, tabstop);
	}
	return column;
}

function insideChar(text: string, col: number): boolean {
	const low = text.charCodeAt(col);
	const high = text.charCodeAt(col - 1);
	return low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff;
}

function charStart(text: string, col: number, count = 1): number {
	for (let i = 0; i < count && col > 0; i++) {
		col--;
		if (insideChar(text, col)) {
			col--;
		}
	}
	return col;
}

function charEnd(text: string, col: number, count = 1): number {
	for (let i = 0; i < count && col < text.length; i++) {
		col++;
		if (insideChar(text, col)) {
			col++;
		}
	}
	return col;
}

function colFromDisplay(text: string, target: number, tabstop: number): number {
	let column = 0;
	for (let i = 0; i < text.length; i++) {
		const width = charWidth(text, i, column, tabstop);
		if (width > 0 && column + width > target) {
			return i;
		}
		column += width;
	}
	return text.length;
}

export function vimToRegExp(
	pattern: string,
	options: {ignorecase: boolean; smartcase: boolean},
	global = true,
): RegExp {
	let source = "";
	let ignore = options.ignorecase &&
		!(options.smartcase && /[A-Z]/.test(pattern));
	for (let i = 0; i < pattern.length; i++) {
		const ch = pattern[i];
		if (ch === "\\" && i + 1 < pattern.length) {
			const next = pattern[++i];
			if ("()|+?{}".includes(next)) {
				source += next;
			} else if (next === "=") {
				source += "?";
			} else if (next === "<" || next === ">") {
				source += "\\b";
			} else if (next === "c") {
				ignore = true;
			} else if (next === "C") {
				ignore = false;
			} else {
				source += "\\" + next;
			}
		} else if ("()|+?{}".includes(ch)) {
			source += "\\" + ch;
		} else {
			source += ch;
		}
	}
	const flags = (global ? "g" : "") + (ignore ? "i" : "");
	try {
		return new RegExp(source, `${flags}u`);
	} catch {
		return new RegExp(source, flags);
	}
}

function escapeVim(text: string): string {
	return text.replace(/[\\^$.*[\]~/]/g, "\\$&");
}

export class Editor {
	host: Host;
	lines: string[] = [""];
	cursor: Pos = {line: 0, col: 0};
	mode: Mode = "normal";
	options: Options = {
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
		stickyscroll: true,
		minimap: false,
		hidden: true,
	};
	picker: Picker | undefined;
	popup: string | undefined;
	viewing: string | undefined;
	diagnostics = new Map<string, Diagnostic[]>();
	private agentHandle: AgentHandle | undefined;
	private agentBusy = false;
	private agentTail: "start" | "text" | "tool" = "start";
	private agentTools = new Map<string, {line: number; title: string; status: string}>();
	private pickerClosed: (() => void) | undefined;
	skip = 0;
	private wrapCache = new Map<string, number[]>();
	private screenGoal: {line: number; col: number; offset: number} | undefined;
	foldmethod: "syntax" | "indent" | "manual" = "syntax";
	clipboard = "unnamedplus";
	parsed = new Syntax();
	folds = new Folds();
	terminal: Terminal | undefined;
	terminalRows: number | undefined;
	terminalShownRows = 0;
	terminalInput: string[] = [];
	private terminalRuns = 0;
	private previous: Place = {focus: "editor", window: 1};
	currentWindow = 1;
	private shown = 1;
	private windowCounter = 1;
	private windows: EditorWindow[] = [{id: 1, state: {}, buffer: {number: 1}}];
	private windowLayout: Layout = {window: 1};
	private buffers: Array<Record<string, unknown>> = [this.windows[0].buffer];
	private bufferCounter = 1;
	private tabs: Tab[] = [{windows: this.windows, layout: this.windowLayout, current: 1, previous: this.previous}];
	tabIndex = 0;
	private alternate: number | undefined;
	private area = {width: 80, height: 24};
	gitBranch: string | undefined;
	gitStatus = new Map<string, string>();
	gitBase: string[] | undefined;
	private gitCache: {revision: number; hunks: Hunk[]; signs: Map<number, Sign>} | undefined;
	private searchTimer: ReturnType<typeof setTimeout> | undefined;
	private stopSearch: (() => void) | undefined;

	filename: string | undefined;
	message: Message | undefined;
	cmdline: Cmdline = {type: ":", text: "", cursor: 0};
	anchor: Pos = {line: 0, col: 0};
	top = 0;
	left = 0;
	width = 80;
	height = 23;
	registers = new Map<string, Register>();
	marks = new Map<string, Pos>();
	lastSearch: {pattern: string; forward: boolean} | undefined;
	highlight = true;
	recording: {register: string; keys: string[]} | undefined;
	pending: string[] = [];

	private expanded: Array<{
		from: {mode: Mode; anchor: Pos; cursor: Pos};
		to: {anchor: Pos; cursor: Pos};
	}> = [];
	private jumps: Array<{path: string | undefined; line: number; col: number}> = [];
	private jumpIndex = 0;
	private lastFoldLevel = OPEN_ALL_LEVEL;
	private foldLines: string[] | undefined;
	private foldsRevision = 0;
	private openFoldAtCursor = false;
	private want = 0;
	private keepWant = false;
	private scrolled = false;
	undoHistory = new EditHistory();
	editLog: LoggedEdit[] = [];
	initialText = "";
	private stepBase: string[] | undefined;
	private stepCursor: Pos = {line: 0, col: 0};
	private group: Edit | undefined;
	private groupBefore = 0;
	private groupVersions = new WeakMap<Edit, {before: number; after: number}>();
	private version = 0;
	private versionCounter = 0;
	private revisionCounter = 0;
	private savedVersion = 0;
	private changeOpen = false;
	private eol = true;
	private dos = false;
	private lastFind: {ch: string; forward: boolean; till: boolean} | undefined;
	private lastSub: {pattern: string; replacement: string} | undefined;
	private lastParse: {register?: string; count?: number; bodyStart: number} = {
		bodyStart: 0,
	};

	private dot: {register?: string; count?: number; body: string[]; select?: VisualShape} | undefined;
	private dotRecording: string[] | undefined;
	private dotReplaying = 0;
	private replaying = 0;
	private insertKeys: string[] = [];
	private insertCount = 1;
	private insertPrelude: (() => void) | undefined;
	private repeatingInsert = false;
	private replaced: Array<string | undefined> = [];
	private insertRegister = false;
	private cmdlineRegister = false;
	private cmdlineCount: number | undefined;
	private history: Record<string, string[]> = {":": [], "/": []};
	private historyIndex = 0;
	private lastMacro: string | undefined;
	private lastVisual: {mode: Mode; anchor: Pos; cursor: Pos} | undefined;

	tree: FileTree | undefined;
	treeOpen = false;
	private findOpenedTree = false;
	focus: Focus = "editor";
	filetype = "";
	syntax = true;

	constructor(host: Host) {
		this.host = host;
	}

	get modified(): boolean {
		return this.version !== this.savedVersion;
	}

	get revision(): number {
		return this.revisionCounter;
	}

	get treeFocused(): boolean {
		return this.treeOpen && this.focus === "tree" && this.tree !== undefined;
	}

	cwd(): string {
		return this.host.cwd?.() ?? "/";
	}

	openTree(dir?: string, fresh = false): void {
		const list = this.host.list?.bind(this.host) ?? ((): Entry[] => []);
		const root = dir ? resolve(this.cwd(), dir) : (this.tree?.root ?? this.cwd());
		if (!this.tree || fresh) {
			this.tree = new FileTree(root, list);
		} else if (dir) {
			this.tree.setRoot(root);
			this.tree.cursor = this.tree.rootIndex();
		}
		this.tree.scrolloff = this.options.scrolloff;
		this.refreshGitStatus();
		this.treeOpen = true;
		this.focusPane("tree");
		this.takeTreeError();
	}

	closeTree(): void {
		this.treeOpen = false;
		this.findOpenedTree = false;
		if (this.tree?.finder) {
			this.tree.stopFind();
		}
		this.focusPane("editor");
		if (this.tree) {
			this.tree.zoomed = false;
		}
	}

	setTreeHeight(height: number): void {
		if (this.tree) {
			this.tree.height = Math.max(1, height);
			this.tree.fixView();
		}
	}

	clickTree(row: number, column: number, detail: number): void {
		if (!this.tree || this.mode === "cmdline") {
			return;
		}
		if (this.mode === "visual" || this.mode === "visual-line") {
			this.exitVisual();
		}
		this.pending = [];
		this.focusPane("tree");
		this.treeAction(this.tree.click(row, column, detail));
	}

	scrollTree(lines: number): void {
		this.tree?.scroll(lines);
	}

	displayPath(path: string): string {
		const rel = relative(this.cwd(), path);
		return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : path;
	}

	private takeTreeError(): void {
		if (this.tree?.error) {
			this.error(this.tree.error);
			this.tree.error = undefined;
		}
	}

	private treeKey(key: string): void {
		const tree = this.tree!;
		const waiting = tree.pending.length > 0;
		if (!waiting && !tree.typing && (key === "<C-s>" || key === "<C-t>" || key === "<C-q>")) {
			this.focusPane("editor");
			this.feed(key);
			return;
		}
		const query = tree.finder?.query;
		this.treeAction(tree.typing ? tree.findKey(key) : tree.key(key));
		if (tree.finder?.live && tree.finder.query !== query) {
			this.runSearch();
		}
		if (!waiting && (key === "r" || key === "R")) {
			this.refreshGitStatus();
		}
	}

	private refreshGitStatus(): void {
		if (this.host.git) {
			this.gitStatus = this.host.git.status();
		}
	}

	private treeAction(action: TreeAction | undefined): void {
		this.takeTreeError();
		if (!action) {
			return;
		}
		switch (action.type) {
			case "open":
				if (action.line !== undefined) {
					this.focusPane("editor");
					if (action.split) {
						this.split(action.split);
					}
					this.setJump();
					if (this.goTo(this.displayPath(action.path), action.line, action.col ?? 0)) {
						this.want = displayCol(this.lines[this.cursor.line], this.cursor.col, this.options.tabstop);
					}
					this.foundFile(action.path);
					if (action.stay && this.treeOpen) {
						this.focusPane("tree");
					}
					return;
				}
				if (action.split) {
					this.split(action.split, this.displayPath(action.path));
					this.foundFile(action.path);
					if (action.stay && this.treeOpen) {
						this.focusPane("tree");
					}
					return;
				}
				if (this.tree?.finder) {
					this.setJump();
				}
				if (this.openPath(action.path)) {
					this.foundFile(action.path);
					if (!action.stay) {
						this.focusPane("editor");
						if (this.tree) {
							this.tree.zoomed = false;
						}
					}
				}
				return;
			case "find":
				this.findInTree();
				return;
			case "run":
				if (action.text.startsWith("/")) {
					this.findInTree(action.text.slice(1), false);
				} else if (action.text.startsWith(":")) {
					this.ex(action.text.slice(1));
				} else {
					this.error("Start with / to find a file, or : for a command");
				}
				return;
			case "stop-find":
				if (this.findOpenedTree) {
					this.closeTree();
				}
				return;
			case "close":
				this.closeTree();
				return;
			case "cmdline":
				this.startCmdline(":");
				return;
			case "search":
				this.treeSearchKey(action.key, action.count);
				return;
			case "window":
				this.windowCommand(action.key);
				return;
		}
	}

	private foundFile(path: string): void {
		const tree = this.tree;
		if (!tree?.finder || tree.keep) {
			return;
		}
		tree.stopFind();
		tree.reveal(path);
		if (this.findOpenedTree) {
			this.closeTree();
		}
	}

	focusTreeFind(): void {
		if (this.tree?.finder) {
			this.tree.focusField();
			this.focusPane("tree");
		} else {
			this.findInTree();
		}
	}

	private treeSearchKey(key: string, count: number | undefined): void {
		const tree = this.tree!;
		if (key === "*" || key === "#") {
			const node = tree.selected();
			if (!node) {
				this.error("E348: No string under cursor");
				return;
			}
			const pattern = escapeVim(node.name);
			this.lastSearch = {pattern, forward: key === "*"};
			this.history["/"].push(pattern);
			this.treeSearch(pattern, key === "*", count ?? 1);
			return;
		}
		if (!this.lastSearch) {
			this.error("E35: No previous regular expression");
			return;
		}
		const forward = key === "n" ? this.lastSearch.forward : !this.lastSearch.forward;
		this.treeSearch(this.lastSearch.pattern, forward, count ?? 1);
	}

	private treeSearch(pattern: string, forward: boolean, count: number): void {
		const tree = this.tree!;
		let regexp: RegExp;
		try {
			regexp = vimToRegExp(pattern, this.options);
		} catch {
			this.error(`E383: Invalid search string: ${pattern}`);
			return;
		}
		this.highlight = true;
		const found = tree.find(regexp, forward, count);
		if (!found) {
			this.error(`E486: Pattern not found: ${pattern}`);
			return;
		}
		tree.cursor = found.index;
		tree.fixView();
		if (found.wrapped) {
			this.error(forward ? "search hit BOTTOM, continuing at TOP" : "search hit TOP, continuing at BOTTOM");
		} else {
			this.info((forward ? "/" : "?") + pattern);
		}
	}

	private openPath(path: string): boolean {
		if (this.filename && resolve(this.cwd(), this.filename) === path) {
			return true;
		}
		if (this.modified && !this.options.hidden && !this.bufferShared()) {
			this.error("E37: No write since last change (add ! to override)");
			return false;
		}
		this.open(this.displayPath(path));
		return true;
	}

	get terminalFocused(): boolean {
		return this.focus === "terminal" && this.terminal?.open === true;
	}

	openTerminal(command?: string): void {
		const shell = this.host.shell ?? "/bin/sh";
		this.terminal = {command: command?.trim() || shell, run: ++this.terminalRuns, open: true};
		this.focusPane("terminal");
	}

	toggleTerminal(): void {
		const {terminal} = this;
		if (!terminal || terminal.exited !== undefined) {
			this.openTerminal();
		} else if (terminal.open) {
			terminal.open = false;
			if (this.focus === "terminal") {
				this.focusPane("editor");
			}
		} else {
			terminal.open = true;
			this.focusPane("terminal");
		}
	}

	closeTerminal(): void {
		this.terminal = undefined;
		if (this.focus === "terminal") {
			this.focusPane("editor");
		}
	}

	terminalExited(code: number): void {
		if (this.terminal) {
			this.terminal.exited = code;
		}
	}

	setTerminalTitle(title: string): void {
		if (this.terminal) {
			this.terminal.title = title;
		}
	}

	focusPane(pane: Focus): void {
		if (pane === this.focus) {
			return;
		}
		this.previous = {focus: this.focus, window: this.currentWindow};
		this.focus = pane;
		if (pane !== "tree" && this.tree) {
			this.tree.zoomed = false;
		}
	}

	get windowCount(): number {
		return this.windows.length;
	}

	windowIds(): number[] {
		const out: number[] = [];
		const walk = (node: Layout): void => {
			if ("window" in node) {
				out.push(node.window);
			} else {
				node.children.forEach(walk);
			}
		};
		walk(this.windowLayout);
		return out;
	}

	windowRects(width: number, height: number): WindowRect[] {
		this.area = {width, height};
		const out: WindowRect[] = [];
		const place = (node: Layout, x: number, y: number, w: number, h: number): void => {
			if ("window" in node) {
				out.push({id: node.window, x, y, width: Math.max(1, w), height: Math.max(1, h)});
				return;
			}
			const count = node.children.length;
			const row = node.split === "row";
			node.room = Math.max(count, (row ? w - (count - 1) : h));
			const sizes = shares(node.weights ?? node.children.map(() => 1), node.room, row ? 1 : 2);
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
		place(this.windowLayout, 0, 0, width, height);
		return out;
	}

	resizeWindow(id: number, axis: "width" | "height", size: number): void {
		this.windowRects(this.area.width, this.area.height);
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
		walk(this.windowLayout);
		if (!found) {
			return;
		}
		const {node, index} = found;
		const room = node.room ?? 1;
		const min = split === "row" ? 1 : 2;
		const sizes = shares(node.weights ?? node.children.map(() => 1), room, min);
		const want = Math.max(min, Math.min(Math.round(size), room - min * (sizes.length - 1)));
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

	private edge(id: number, side: "left" | "bottom"): {node: Split; index: number} | undefined {
		const split = side === "left" ? "row" : "column";
		let found: {node: Split; index: number} | undefined;
		const walk = (node: Layout): boolean => {
			if ("window" in node) {
				return node.window === id;
			}
			for (let index = 0; index < node.children.length; index++) {
				if (walk(node.children[index])) {
					const before = side === "left" ? index - 1 : index;
					if (!found && node.split === split && before >= 0 && before < node.children.length - 1) {
						found = {node, index: before};
					}
					return true;
				}
			}
			return false;
		};
		walk(this.windowLayout);
		return found;
	}

	hasEdge(id: number, side: "left" | "bottom"): boolean {
		return this.edge(id, side) !== undefined;
	}

	moveEdge(id: number, side: "left" | "bottom", by: number): void {
		this.windowRects(this.area.width, this.area.height);
		const found = this.edge(id, side);
		if (!found) {
			return;
		}
		const {node, index} = found;
		const min = node.split === "row" ? 1 : 2;
		const sizes = shares(node.weights ?? node.children.map(() => 1), node.room ?? 1, min);
		const delta = Math.max(min - sizes[index], Math.min(sizes[index + 1] - min, Math.round(by)));
		sizes[index] += delta;
		sizes[index + 1] -= delta;
		node.weights = sizes;
	}

	private resizeCurrent(axis: "width" | "height", size: number): void {
		if (this.terminalFocused && axis === "height") {
			this.terminalRows = Math.max(1, Math.min(10000, Math.round(size)));
		} else {
			this.resizeWindow(this.currentWindow, axis, size);
		}
	}

	private windowSize(axis: "width" | "height"): number {
		if (this.terminalFocused && axis === "height") {
			return this.terminalShownRows;
		}
		const rect = this.windowRects(this.area.width, this.area.height).find((each) => each.id === this.currentWindow);
		return rect ? rect[axis] : 0;
	}

	withWindow<T>(id: number, run: () => T): T {
		const back = this.shown;
		this.show(id);
		try {
			return run();
		} finally {
			this.show(back);
		}
	}

	private recent: string[] = [];

	focusWindow(id: number): void {
		if (!this.windows.some((window) => window.id === id)) {
			return;
		}
		this.leaveMode();
		if (id !== this.currentWindow || this.focus !== "editor") {
			this.previous = {focus: this.focus, window: this.currentWindow};
		}
		this.show(id);
		this.currentWindow = id;
		this.focus = "editor";
		if (this.filename !== undefined) {
			this.remember(this.filename);
		}
		if (this.tree) {
			this.tree.zoomed = false;
		}
	}

	private leaveMode(): void {
		if (this.mode === "visual" || this.mode === "visual-line") {
			this.exitVisual();
		} else if (this.mode === "insert" || this.mode === "replace") {
			this.feed("<Esc>");
		}
	}

	private fields(): Record<string, unknown> {
		return this as unknown as Record<string, unknown>;
	}

	private windowById(id: number): EditorWindow {
		return this.windows.find((window) => window.id === id)!;
	}

	private saveWindow(): void {
		const window = this.windowById(this.shown);
		const fields = this.fields();
		for (const name of WINDOW_FIELDS) {
			window.state[name] = fields[name];
		}
		for (const name of BUFFER_FIELDS) {
			window.buffer[name] = fields[name];
		}
	}

	private loadWindow(id: number): void {
		const window = this.windowById(id);
		const fields = this.fields();
		for (const name of BUFFER_FIELDS) {
			fields[name] = window.buffer[name];
		}
		for (const name of WINDOW_FIELDS) {
			fields[name] = window.state[name];
		}
		this.shown = id;
		this.clampCursor();
	}

	private show(id: number): void {
		if (id !== this.shown) {
			this.saveWindow();
			this.loadWindow(id);
		}
	}

	private allWindows(): EditorWindow[] {
		return this.tabs.flatMap((tab, index) => (index === this.tabIndex ? this.windows : tab.windows));
	}

	private bufferShared(): boolean {
		const {buffer} = this.windowById(this.shown);
		return this.allWindows().some((window) => window.id !== this.shown && window.buffer === buffer);
	}

	private bufferFor(path: string): Record<string, unknown> | undefined {
		const {buffer} = this.windowById(this.shown);
		const full = resolve(this.cwd(), path);
		return this.buffers.find((other) =>
			other !== buffer &&
			typeof other.filename === "string" &&
			resolve(this.cwd(), other.filename) === full
		);
	}

	private useBuffer(buffer: Record<string, unknown>): void {
		this.saveWindow();
		const window = this.windowById(this.shown);
		const old = window.buffer;
		if (old === buffer) {
			return;
		}
		old.place = {cursor: {...this.cursor}, top: this.top, left: this.left} satisfies BufferPlace;
		window.buffer = buffer;
		const fields = this.fields();
		for (const name of BUFFER_FIELDS) {
			fields[name] = buffer[name];
		}
		const place = buffer.place as BufferPlace | undefined;
		this.cursor = place ? {...place.cursor} : {line: 0, col: 0};
		this.anchor = {...this.cursor};
		this.top = place?.top ?? 0;
		this.left = place?.left ?? 0;
		this.expanded = [];
		this.alternate = old.number as number;
		this.clampCursor();
		this.prune();
		if (this.filename !== undefined) {
			this.remember(this.filename);
		}
		this.startServer();
	}

	private prune(): void {
		this.saveWindow();
		const shown = new Set(this.allWindows().map((window) => window.buffer));
		this.buffers = this.buffers.filter((buffer) =>
			shown.has(buffer) || buffer.agent === true || buffer.filename !== undefined || buffer.version !== buffer.savedVersion);
	}

	private withBuffer<T>(buffer: Record<string, unknown>, run: () => T): T {
		this.saveWindow();
		const window = this.windowById(this.shown);
		if (window.buffer === buffer) {
			return run();
		}
		const {state, buffer: old} = window;
		window.state = {...state};
		window.buffer = buffer;
		this.loadWindow(this.shown);
		try {
			return run();
		} finally {
			this.saveWindow();
			window.state = state;
			window.buffer = old;
			this.loadWindow(this.shown);
		}
	}

	private bufferChanged(buffer: Record<string, unknown>): boolean {
		return buffer.version !== buffer.savedVersion;
	}

	get displayName(): string {
		return this.filename ?? (this.windowById(this.shown).buffer.agent ? "[Agent]" : "[No Name]");
	}

	private bufferName(buffer: Record<string, unknown>): string {
		return (buffer.filename as string | undefined) ?? (buffer.agent ? "[Agent]" : "[No Name]");
	}

	private bufferByNumber(number: number | undefined): Record<string, unknown> | undefined {
		return this.buffers.find((buffer) => buffer.number === number);
	}

	private findBuffer(arg: string): Record<string, unknown> | undefined {
		this.saveWindow();
		if (/^\d+$/.test(arg)) {
			const found = this.bufferByNumber(Number(arg));
			if (!found) {
				this.error(`E86: Buffer ${arg} does not exist`);
			}
			return found;
		}
		if (arg === "#") {
			const found = this.bufferByNumber(this.alternate);
			if (!found) {
				this.error("E23: No alternate file");
			}
			return found;
		}
		if (arg === "%") {
			return this.windowById(this.shown).buffer;
		}
		const full = resolve(this.cwd(), arg);
		const named = this.buffers.filter((buffer) => typeof buffer.filename === "string");
		const exact = named.filter((buffer) => resolve(this.cwd(), buffer.filename as string) === full);
		const matches = exact.length ? exact : named.filter((buffer) => (buffer.filename as string).includes(arg));
		if (matches.length > 1) {
			this.error(`E93: More than one match for ${arg}`);
			return undefined;
		}
		if (!matches.length) {
			this.error(`E94: No matching buffer for ${arg}`);
		}
		return matches[0];
	}

	private switchBuffer(buffer: Record<string, unknown>, bang: boolean): boolean {
		this.saveWindow();
		if (buffer === this.windowById(this.shown).buffer) {
			return true;
		}
		if (!bang && !this.options.hidden && this.modified && !this.bufferShared()) {
			this.error("E37: No write since last change (add ! to override)");
			return false;
		}
		this.setJump();
		this.useBuffer(buffer);
		this.info(`"${this.bufferName(buffer)}" ${this.lines.length}L`);
		return true;
	}

	private stepBuffer(by: number, bang: boolean): void {
		this.saveWindow();
		const at = this.buffers.indexOf(this.windowById(this.shown).buffer);
		const count = this.buffers.length;
		this.switchBuffer(this.buffers[(((at + by) % count) + count) % count], bang);
	}

	private deleteBuffer(arg: string, bang: boolean): void {
		const buffer = arg ? this.findBuffer(arg) : this.windowById(this.shown).buffer;
		if (!buffer) {
			return;
		}
		this.saveWindow();
		if (!bang && this.bufferChanged(buffer)) {
			this.error(`E89: No write since last change for buffer ${buffer.number} (add ! to override)`);
			return;
		}
		const rest = this.buffers.filter((other) => other !== buffer);
		const replacement = this.bufferByNumber(this.alternate) !== buffer && this.bufferByNumber(this.alternate)
			|| rest.at(-1)
			|| this.blankBuffer();
		this.buffers = this.buffers.filter((other) => other !== buffer);
		for (const window of this.allWindows()) {
			if (window.buffer === buffer && window.id !== this.shown) {
				window.buffer = replacement;
				window.state.cursor = {line: 0, col: 0};
				window.state.top = 0;
			}
		}
		if (this.windowById(this.shown).buffer === buffer) {
			this.useBuffer(replacement);
			this.alternate = undefined;
		}
		if (!this.buffers.includes(replacement)) {
			this.buffers.push(replacement);
		}
	}

	bufferList(): Array<{number: number; name: string; modified: boolean; current: boolean; alternate: boolean; shown: boolean}> {
		this.saveWindow();
		const current = this.windowById(this.shown).buffer;
		const shown = new Set(this.allWindows().map((window) => window.buffer));
		return this.buffers.map((buffer) => ({
			number: buffer.number as number,
			name: this.bufferName(buffer),
			modified: this.bufferChanged(buffer),
			current: buffer === current,
			alternate: buffer.number === this.alternate,
			shown: shown.has(buffer),
		}));
	}

	private listBuffers(): void {
		const rows = this.bufferList().map((buffer) => {
			const flags = `${buffer.current ? "%" : buffer.alternate ? "#" : " "}${buffer.shown ? "a" : "h"} ${buffer.modified ? "+" : " "}`;
			return `${String(buffer.number).padStart(3)} ${flags} "${buffer.name}"`;
		});
		this.popup = ["```", ...rows, "```"].join("\n");
	}

	private openBufferPicker(query = ""): void {
		this.saveWindow();
		const current = this.filename === undefined ? undefined : resolve(this.cwd(), this.filename);
		const rank = new Map(this.recent.map((path, index) => [path, index]));
		const items = this.buffers
			.filter((buffer) => typeof buffer.filename === "string")
			.map((buffer, index) => {
				const path = buffer.filename as string;
				const full = resolve(this.cwd(), path);
				const order = full === current ? Infinity : rank.get(full) ?? MAX_RECENT + index;
				return {item: {label: path, path}, order};
			});
		items.sort((a, b) => a.order - b.order);
		this.showInTree(listCommand("buffers", query), items.map(({item}) => item));
	}

	get tabCount(): number {
		return this.tabs.length;
	}

	tabLabels(): TabLabel[] {
		this.saveWindow();
		return this.tabs.map((tab, index) => {
			const windows = index === this.tabIndex ? this.windows : tab.windows;
			const current = windows.find((window) => window.id === (index === this.tabIndex ? this.currentWindow : tab.current)) ?? windows[0];
			const name = current.buffer.filename as string | undefined;
			return {
				name: name === undefined ? "[No Name]" : name.split("/").at(-1) || name,
				modified: windows.some((window) => this.bufferChanged(window.buffer)),
				current: index === this.tabIndex,
			};
		});
	}

	private stashTab(): void {
		this.saveWindow();
		this.tabs[this.tabIndex] = {windows: this.windows, layout: this.windowLayout, current: this.currentWindow, previous: this.previous};
	}

	private loadTab(index: number): void {
		const tab = this.tabs[index];
		this.tabIndex = index;
		this.windows = tab.windows;
		this.windowLayout = tab.layout;
		this.previous = tab.previous;
		this.loadWindow(tab.current);
		this.currentWindow = tab.current;
		this.focus = "editor";
		if (this.filename !== undefined) {
			this.remember(this.filename);
		}
	}

	goTab(index: number): void {
		const count = this.tabs.length;
		const to = ((index % count) + count) % count;
		if (to === this.tabIndex) {
			this.focus = "editor";
			return;
		}
		this.leaveMode();
		this.stashTab();
		this.loadTab(to);
	}

	private newTab(path?: string, window?: EditorWindow): void {
		this.leaveMode();
		this.stashTab();
		if (!window) {
			const from = this.windowById(this.currentWindow);
			const id = ++this.windowCounter;
			const start = {line: 0, col: 0};
			window = {id, state: {...from.state, cursor: start, anchor: start, top: 0, left: 0, jumps: [], expanded: [], alternate: undefined}, buffer: this.blankBuffer()};
		}
		this.tabs.splice(this.tabIndex + 1, 0, {windows: [window], layout: {window: window.id}, current: window.id, previous: {focus: "editor", window: window.id}});
		this.loadTab(this.tabIndex + 1);
		if (path) {
			this.edit(path, false);
		}
	}

	private windowToTab(): void {
		if (this.windows.length < 2) {
			this.error("Already only one pane");
			return;
		}
		this.show(this.currentWindow);
		this.saveWindow();
		const window = this.windowById(this.currentWindow);
		const order = this.windowIds();
		const at = order.indexOf(window.id);
		const next = order[at > 0 ? at - 1 : 1];
		this.windows = this.windows.filter((other) => other !== window);
		this.windowLayout = removeWindow(this.windowLayout, window.id)!;
		equalize(this.windowLayout);
		this.loadWindow(next);
		this.currentWindow = next;
		this.previous = {focus: "editor", window: next};
		this.newTab(undefined, window);
	}

	private tabUnsaved(index: number): boolean {
		this.saveWindow();
		const windows = index === this.tabIndex ? this.windows : this.tabs[index].windows;
		const elsewhere = new Set(this.tabs.flatMap((tab, other) => (other === index ? [] : other === this.tabIndex ? this.windows : tab.windows)).map((window) => window.buffer));
		return windows.some((window) => this.bufferChanged(window.buffer) && !elsewhere.has(window.buffer));
	}

	private closeTab(force: boolean): boolean {
		if (this.tabs.length < 2) {
			this.error("E784: Cannot close last tab page");
			return false;
		}
		if (!force && !this.options.hidden && this.tabUnsaved(this.tabIndex)) {
			this.error("E445: Other window contains changes");
			return false;
		}
		this.leaveMode();
		this.stashTab();
		const index = this.tabIndex;
		this.tabs.splice(index, 1);
		this.loadTab(Math.min(index, this.tabs.length - 1));
		this.prune();
		return true;
	}

	private onlyTab(force: boolean): void {
		this.stashTab();
		const keep = this.tabs.filter((tab, index) =>
			index === this.tabIndex || (!force && !this.options.hidden && this.tabUnsaved(index)));
		const current = this.tabs[this.tabIndex];
		this.tabs = keep;
		this.tabIndex = keep.indexOf(current);
		this.prune();
		if (keep.length > 1) {
			this.error("E445: Other window contains changes");
		}
	}

	private moveTab(arg: string): void {
		const count = this.tabs.length;
		const relative = /^[+-]/.test(arg);
		const number = arg === "" ? count : arg === "+" || arg === "-" ? Number(`${arg}1`) : Number(arg);
		if (!Number.isInteger(number)) {
			this.error(`E475: Invalid argument: ${arg}`);
			return;
		}
		const to = Math.max(0, Math.min(count - 1, relative ? this.tabIndex + number : number === 0 ? 0 : number - 1));
		this.stashTab();
		const [tab] = this.tabs.splice(this.tabIndex, 1);
		this.tabs.splice(to, 0, tab);
		this.tabIndex = to;
	}

	private listTabs(): void {
		const rows: string[] = [];
		this.stashTab();
		this.tabs.forEach((tab, index) => {
			rows.push(`Tab page ${index + 1}`);
			for (const window of tab.windows) {
				const mark = index === this.tabIndex && window.id === this.currentWindow ? ">" : " ";
				rows.push(`${mark} ${this.bufferChanged(window.buffer) ? "+" : " "} ${this.bufferName(window.buffer)}`);
			}
		});
		this.popup = ["```", ...rows, "```"].join("\n");
	}

	private blankBuffer(): Record<string, unknown> {
		const folds = new Folds();
		folds.enabled = this.options.foldenable;
		const buffer: Record<string, unknown> = {
			number: ++this.bufferCounter,
			lines: [""],
			filename: undefined,
			filetype: "",
			parsed: new Syntax(),
			folds,
			foldmethod: this.foldmethod,
			foldLines: undefined,
			foldsRevision: 0,
			lastFoldLevel: OPEN_ALL_LEVEL,
			undoHistory: new EditHistory(),
			editLog: [],
			initialText: "",
			stepBase: undefined,
			stepCursor: {line: 0, col: 0},
			group: undefined,
			groupBefore: 0,
			groupVersions: new WeakMap(),
			version: 0,
			savedVersion: 0,
			changeOpen: false,
			eol: true,
			dos: false,
			gitBase: undefined,
			gitCache: undefined,
			marks: new Map(),
			revisionCounter: ++revisions,
		};
		this.buffers.push(buffer);
		return buffer;
	}

	private changedBuffers(): Array<Record<string, unknown>> {
		this.saveWindow();
		return this.buffers.filter((buffer) => this.bufferChanged(buffer));
	}

	private showBuffer(buffer: Record<string, unknown>): void {
		const window = this.windows.find((each) => each.buffer === buffer);
		if (window) {
			this.focusWindow(window.id);
		} else {
			this.useBuffer(buffer);
		}
	}

	private split(direction: "row" | "column", path?: string, empty = false): void {
		const here = this.windowRects(this.area.width, this.area.height).find((rect) => rect.id === this.currentWindow);
		if (here && (direction === "row" ? here.width < 3 : here.height < 4)) {
			this.error("E36: Not enough room");
			return;
		}
		this.show(this.currentWindow);
		this.saveWindow();
		const from = this.windowById(this.currentWindow);
		const id = ++this.windowCounter;
		const state = empty
			? {...from.state, cursor: {line: 0, col: 0}, anchor: {line: 0, col: 0}, top: 0, left: 0, jumps: this.jumps.slice(), expanded: [], alternate: undefined}
			: {...from.state, cursor: {...this.cursor}, anchor: {...this.anchor}, jumps: this.jumps.slice(), expanded: this.expanded.slice()};
		this.windows.push({id, state, buffer: empty ? this.blankBuffer() : from.buffer});
		this.windowLayout = insertWindow(this.windowLayout, this.currentWindow, id, direction);
		equalize(this.windowLayout);
		this.focusWindow(id);
		if (path) {
			this.edit(path, false);
		}
	}

	private closeWindow(force: boolean): boolean {
		if (this.windows.length < 2) {
			this.error("E444: Cannot close last window");
			return false;
		}
		this.show(this.currentWindow);
		if (!force && !this.options.hidden && this.modified && !this.bufferShared()) {
			this.error("E37: No write since last change (add ! to override)");
			return false;
		}
		const id = this.currentWindow;
		const order = this.windowIds();
		const at = order.indexOf(id);
		const next = this.previous.window !== id && order.includes(this.previous.window)
			? this.previous.window
			: order[at > 0 ? at - 1 : 1];
		this.saveWindow();
		if (force && this.modified && !this.bufferShared()) {
			const {buffer} = this.windowById(id);
			this.buffers = this.buffers.filter((other) => other !== buffer);
		}
		this.windows = this.windows.filter((window) => window.id !== id);
		this.windowLayout = removeWindow(this.windowLayout, id)!;
		equalize(this.windowLayout);
		this.loadWindow(next);
		this.currentWindow = next;
		this.focus = "editor";
		this.prune();
		return true;
	}

	private onlyWindow(force: boolean): void {
		this.show(this.currentWindow);
		this.saveWindow();
		const current = this.windowById(this.currentWindow);
		const keep = (window: EditorWindow): boolean =>
			window === current ||
			(!force && !this.options.hidden && window.buffer !== current.buffer && this.bufferChanged(window.buffer));
		for (const window of this.windows) {
			if (!keep(window)) {
				this.windowLayout = removeWindow(this.windowLayout, window.id)!;
			}
		}
		this.windows = this.windows.filter(keep);
		equalize(this.windowLayout);
		if (this.treeOpen) {
			this.closeTree();
		}
		this.focusWindow(current.id);
		this.prune();
		if (this.windows.length > 1) {
			this.error("E445: Other window contains changes");
		}
	}

	private expandFile(arg: string): string | undefined {
		let failed = false;
		const out = arg.replace(/\\([%#])|([%#])((?::[phtre])*)/g, (_, escaped: string | undefined, sign: string, mods: string) => {
			if (escaped) {
				return escaped;
			}
			const name = sign === "%" ? this.filename : this.bufferByNumber(this.alternate)?.filename as string | undefined;
			if (name === undefined) {
				this.error(sign === "%" ? "E499: Empty file name for '%'" : "E194: No alternate file name to substitute for '#'");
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
		});
		return failed ? undefined : out === arg ? out : normalize(out);
	}

	private quit(bang: boolean): void {
		if (this.windows.length > 1) {
			this.closeWindow(bang);
			return;
		}
		if (this.tabs.length > 1) {
			this.closeTab(bang);
			return;
		}
		if (this.modified && !bang) {
			this.error("E37: No write since last change (add ! to override)");
			return;
		}
		const other = bang ? undefined : this.changedBuffers()[0];
		if (other) {
			this.error(`E162: No write since last change for buffer "${this.bufferName(other)}"`);
			return;
		}
		this.host.quit();
	}

	private writeAll(bang: boolean): boolean {
		for (const buffer of this.changedBuffers()) {
			if (!this.withBuffer(buffer, () => this.write("", bang))) {
				const message = this.message;
				this.showBuffer(buffer);
				this.message = message;
				return false;
			}
		}
		return true;
	}

	private places(): Place[] {
		return [
			...(this.treeOpen && this.tree ? [{focus: "tree" as const, window: this.currentWindow}] : []),
			...this.windowIds().map((window) => ({focus: "editor" as const, window})),
			...(this.terminal?.open ? [{focus: "terminal" as const, window: this.currentWindow}] : []),
		];
	}

	private goPlace(place: Place | undefined): void {
		if (!place) {
			return;
		}
		if (place.focus === "editor") {
			this.focusWindow(place.window);
		} else {
			this.focusPane(place.focus);
		}
	}

	private moveFocus(dx: number, dy: number): void {
		const rects = this.windowRects(this.area.width, this.area.height);
		const pick = (edge: (rect: WindowRect) => boolean): void => {
			const found = rects.filter(edge);
			const target = found.find((rect) => rect.id === this.currentWindow) ?? found[0];
			if (target) {
				this.focusWindow(target.id);
			}
		};
		if (this.focus === "tree") {
			if (dx > 0) {
				pick((rect) => rect.x === 0);
			}
			return;
		}
		if (this.focus === "terminal") {
			if (dy < 0) {
				pick((rect) => rect.y + rect.height === this.area.height);
			} else if (dx < 0 && this.treeOpen && this.tree) {
				this.focusPane("tree");
			}
			return;
		}
		const here = rects.find((rect) => rect.id === this.currentWindow);
		if (!here) {
			return;
		}
		const row = here.y + Math.min(here.height - 1, Math.max(0, this.cursorRow()));
		const col = here.x + Math.min(here.width - 1, Math.max(0, this.gutterWidth() + this.cursorColumn() - this.left));
		const target = rects.find((rect) => dx
			? (dx > 0 ? rect.x === here.x + here.width + 1 : rect.x + rect.width + 1 === here.x) && rect.y <= row && row < rect.y + rect.height
			: (dy > 0 ? rect.y === here.y + here.height : rect.y + rect.height === here.y) && rect.x <= col && col <= rect.x + rect.width);
		if (target) {
			this.focusWindow(target.id);
		} else if (dx < 0 && this.treeOpen && this.tree) {
			this.focusPane("tree");
		} else if (dy > 0 && this.terminal?.open) {
			this.focusPane("terminal");
		}
	}

	private terminalKey(key: string): void {
		if (this.pending[0] !== "<C-w>") {
			if (key === "<C-w>") {
				this.pending = ["<C-w>"];
			} else if (this.terminal?.exited !== undefined) {
				this.closeTerminal();
			}
			return;
		}
		this.pending = [];
		switch (key) {
			case ".":
				this.terminalInput.push("\x17");
				return;
			case ":":
				this.startCmdline(":");
				return;
			case "q":
			case "<C-q>":
			case "c":
			case "<C-c>":
				this.closeTerminal();
				return;
		}
		this.windowCommand(key);
	}

	private windowCommand(key: string, count?: number): void {
		const places = this.places();
		const at = places.findIndex((place) => place.focus === this.focus && (place.focus !== "editor" || place.window === this.currentWindow));
		const ids = this.windowIds();
		switch (key) {
			case "w":
			case "<C-w>":
				this.goPlace(places[(at + 1) % places.length]);
				return;
			case "W":
				this.goPlace(places[(at - 1 + places.length) % places.length]);
				return;
			case "p":
			case "<C-p>":
				this.goPlace(places.find((place) =>
					place.focus === this.previous.focus && (place.focus !== "editor" || place.window === this.previous.window)));
				return;
			case "t":
			case "<C-t>":
				this.focusWindow(ids[0]);
				return;
			case "b":
			case "<C-b>":
				this.focusWindow(ids[ids.length - 1]);
				return;
			case "j":
			case "<C-j>":
			case "<Down>":
				this.moveFocus(0, 1);
				return;
			case "k":
			case "<C-k>":
			case "<Up>":
				this.moveFocus(0, -1);
				return;
			case "l":
			case "<C-l>":
			case "<Right>":
				this.moveFocus(1, 0);
				return;
			case "h":
			case "<C-h>":
			case "<Left>":
				this.moveFocus(-1, 0);
				return;
			case "s":
			case "S":
			case "<C-s>":
				this.split("column");
				return;
			case "v":
			case "<C-v>":
				this.split("row");
				return;
			case "n":
			case "<C-n>":
				this.split("column", undefined, true);
				return;
			case "T":
				this.windowToTab();
				return;
			case "o":
			case "<C-o>":
				this.onlyWindow(false);
				return;
			case "+":
			case "-":
				this.resizeCurrent("height", this.windowSize("height") + (key === "+" ? 1 : -1) * (count ?? 1));
				return;
			case ">":
			case "<":
				this.resizeCurrent("width", this.windowSize("width") + (key === ">" ? 1 : -1) * (count ?? 1));
				return;
			case "_":
			case "<C-_>":
				this.resizeCurrent("height", count === undefined ? Infinity : count + 1);
				return;
			case "|":
				this.resizeCurrent("width", count ?? Infinity);
				return;
			case "=":
				equalize(this.windowLayout);
				this.terminalRows = undefined;
				return;
			case "q":
			case "<C-q>":
				this.ex("q");
				return;
			case "c":
			case "<C-c>":
				if (this.treeFocused) {
					this.closeTree();
				} else {
					this.closeWindow(false);
				}
				return;
		}
	}
	get untouched(): boolean {
		return (
			this.filename === undefined &&
			this.version === 0 &&
			this.lines.length === 1 &&
			this.lines[0] === ""
		);
	}

	get last(): number {
		return this.lines.length - 1;
	}

	gutterWidth(): number {
		if (!this.options.number && !this.options.relativenumber) {
			return 0;
		}
		return Math.max(3, String(this.lines.length).length) + 1;
	}

	textWidth(): number {
		return Math.max(1, this.width - this.gutterWidth());
	}

	setSize(width: number, height: number): void {
		this.width = Math.max(1, width);
		this.height = Math.max(1, height);
		this.fixView();
	}

	setText(text: string): void {
		this.load(text);
		this.cursor = {line: 0, col: 0};
		this.resetHistory();
		this.savedVersion = this.version;
	}

	private resetHistory(): void {
		this.undoHistory = new EditHistory();
		this.editLog = [];
		this.initialText = this.lines.join("\n");
		this.stepBase = undefined;
		this.group = undefined;
		this.changeOpen = false;
	}

	text(): string {
		if (this.lines.length === 1 && this.lines[0] === "") {
			return "";
		}
		const newline = this.dos ? "\r\n" : "\n";
		return this.lines.join(newline) + (this.eol ? newline : "");
	}

	open(path: string): void {
		if (isImagePath(path) && this.host.imageData) {
			this.viewing = path;
			return;
		}
		let content: string | undefined;
		try {
			content = this.host.read(path);
		} catch (error) {
			this.error(`"${path}" ${(error as Error).message}`);
			return;
		}
		if (path !== this.filename) {
			const other = this.bufferFor(path);
			if (other) {
				this.useBuffer(other);
				return;
			}
			if (this.bufferShared() || this.filename !== undefined || this.modified) {
				this.useBuffer(this.blankBuffer());
			}
		}
		this.filename = path;
		this.top = 0;
		this.left = 0;
		this.cursor = {line: 0, col: 0};
		this.marks.clear();
		if (content === undefined) {
			this.load("");
			this.eol = true;
			this.info(`"${path}" [New]`);
		} else {
			this.load(content);
			this.info(`"${path}" ${this.lines.length}L, ${byteLength(content)}B`);
		}
		this.resetHistory();
		this.savedVersion = this.version;
		const indent = detectIndent(this.lines);
		if (indent) {
			this.options.expandtab = indent.expandtab;
			this.options.shiftwidth = indent.shiftwidth;
		}
		this.filetype = detectFiletype(path, this.lines[0]);
		this.remember(path);
		this.refreshGit();
		this.startServer();
	}

	refreshGit(): void {
		const {git} = this.host;
		if (!git) {
			return;
		}
		const branch = git.branch();
		const reviewing = git.reviewing?.();
		this.gitBranch = branch && reviewing ? `${reviewing}...${branch}` : branch;
		this.gitStatus = git.status();
		this.gitCache = undefined;
		this.gitBase = this.baseLines(this.filename);
	}

	private baseLines(path: unknown): string[] | undefined {
		let base = typeof path === "string" ? this.host.git?.base(path) : undefined;
		if (base?.includes("\r\n")) {
			base = base.replaceAll("\r\n", "\n");
		}
		return base === undefined ? undefined : (base.endsWith("\n") ? base.slice(0, -1) : base).split("\n");
	}

	private review(arg: string): void {
		const {git} = this.host;
		if (!git?.review || !git.stopReview) {
			this.error("Git isn't available here");
			return;
		}
		if (arg === "off") {
			git.stopReview();
		} else {
			try {
				git.review(arg || undefined);
			} catch (error) {
				this.error((error as Error).message);
				return;
			}
		}
		for (const buffer of this.buffers) {
			buffer.gitBase = this.baseLines(buffer.filename);
			buffer.gitCache = undefined;
		}
		this.refreshGit();
		this.tree?.refreshAll();
		if (arg === "off") {
			this.info("Comparing with what's staged again");
		} else {
			this.openChangedFiles();
		}
	}

	gitChanged(path: string): string | undefined {
		const code = this.gitStatus.get(path);
		if (code) {
			return code === "??" || code[0] === "A" ? "new" : "changed";
		}
		const inside = path.endsWith("/") ? path : `${path}/`;
		for (const key of this.gitStatus.keys()) {
			if (key.startsWith(inside)) {
				return "changed";
			}
		}
		return undefined;
	}

	hunks(): Hunk[] {
		return this.gitDiff().hunks;
	}

	gitSign(line: number): Sign | undefined {
		return this.gitBase ? this.gitDiff().signs.get(line) : undefined;
	}

	private gitDiff(): {hunks: Hunk[]; signs: Map<number, Sign>} {
		if (!this.gitBase) {
			return {hunks: [], signs: new Map()};
		}
		if (this.gitCache?.revision !== this.revisionCounter) {
			const hunks = diffLines(this.gitBase, this.lines);
			this.gitCache = {revision: this.revisionCounter, hunks, signs: signs(hunks)};
		}
		return this.gitCache;
	}

	private hunkAt(line: number): Hunk | undefined {
		return this.hunks().find((hunk) =>
			hunk.newCount === 0
				? line === Math.max(0, hunk.newStart - 1)
				: hunk.newStart <= line && line < hunk.newStart + hunk.newCount);
	}

	private nextHunk(from: Pos, forward: boolean, count: number): Pos | null {
		const starts = this.hunks().map((hunk) => (hunk.newCount === 0 ? Math.max(0, hunk.newStart - 1) : hunk.newStart));
		if (!starts.length) {
			this.info(this.gitBase ? "No changes in this file" : "This file isn't tracked by git");
			return null;
		}
		let at = from.line;
		for (let i = 0; i < count; i++) {
			const next = forward ? starts.find((line) => line > at) : starts.findLast((line) => line < at);
			if (next === undefined) {
				break;
			}
			at = next;
		}
		return at === from.line ? null : {line: at, col: 0};
	}

	private currentHunk(): Hunk | undefined {
		if (!this.host.git || !this.filename) {
			this.error("Git isn't available here");
			return undefined;
		}
		if (!this.gitBase) {
			this.error("This file isn't tracked by git");
			return undefined;
		}
		const hunk = this.hunkAt(this.cursor.line);
		if (!hunk) {
			this.info("No change on this line");
		}
		return hunk;
	}

	private gitCommand(key: string): void {
		const {git} = this.host;
		if (key === "s") {
			this.openChangedFiles();
			return;
		}
		if (key === "b") {
			if (git && this.filename) {
				this.info(git.blame(this.filename, this.cursor.line));
			} else {
				this.error("Git isn't available here");
			}
			return;
		}
		const hunk = this.currentHunk();
		if (!hunk || !this.gitBase || !git || !this.filename) {
			return;
		}
		const old = this.gitBase.slice(hunk.oldStart, hunk.oldStart + hunk.oldCount);
		switch (key) {
			case "p": {
				const added = this.lines.slice(hunk.newStart, hunk.newStart + hunk.newCount);
				this.popup = ["```diff", ...old.map((line) => `-${line}`), ...added.map((line) => `+${line}`), "```"].join("\n");
				return;
			}
			case "r":
				this.change();
				this.lines.splice(hunk.newStart, hunk.newCount, ...old);
				if (!this.lines.length) {
					this.lines.push("");
				}
				this.cursor = {line: Math.min(hunk.newStart, this.last), col: 0};
				return;
			case "a": {
				const base = this.gitBase;
				const lines = this.lines;
				const failed = git.stage(this.filename, (name) => hunkPatch(name, base, lines, hunk));
				if (failed) {
					this.error(failed);
					return;
				}
				this.refreshGit();
				this.info("Staged this change");
				return;
			}
		}
	}

	private openChangedFiles(query = ""): void {
		const {git} = this.host;
		if (!git) {
			this.error("Git isn't available here");
			return;
		}
		this.gitStatus = git.status();
		const names: Record<string, string> = {M: "modified", A: "added", D: "deleted", R: "renamed", "?": "new"};
		const items: PickerItem[] = [];
		for (const [path, code] of this.gitStatus) {
			if (code.includes("D")) {
				continue;
			}
			const shown = this.displayPath(path);
			const what = code === "??" ? "new" : [code[0] !== " " ? `${names[code[0]] ?? code[0]}, staged` : "", code[1] !== " " ? names[code[1]] ?? code[1] : ""].filter(Boolean).join("; ");
			items.push({label: shown, detail: what, path: shown});
		}
		if (!items.length) {
			this.info("Nothing has changed");
			return;
		}
		this.showInTree(listCommand("changes", query), items, {keep: git.reviewing?.() !== undefined});
	}

	private openSearch(query: string): void {
		if (!this.host.search) {
			this.error("This Dim can't search files");
			return;
		}
		this.showInTree(`:grep ${query}`, [], {keep: true, live: true, typing: !query.trim()});
		this.runSearch();
	}

	private runSearch(): void {
		const tree = this.tree;
		const picker = tree?.finder;
		clearTimeout(this.searchTimer);
		this.stopSearch?.();
		this.stopSearch = undefined;
		if (!tree || !picker?.live || !this.host.search) {
			return;
		}
		const query = picker.query;
		if (!query.trim()) {
			tree.setItems([]);
			return;
		}
		this.searchTimer = setTimeout(() => {
			this.stopSearch = this.host.search!(query, (hits) => {
				if (this.tree !== tree || tree.finder !== picker || picker.query !== query) {
					return;
				}
				tree.setItems(this.treeItems(hits.map((hit) => {
					const prefix = `${hit.line + 1}  `;
					return {
						label: prefix + hit.text.trim(),
						matchFrom: prefix.length,
						path: hit.path,
						line: hit.line,
						col: hit.col,
					};
				})));
				this.host.redraw?.();
			});
		}, SEARCH_DELAY);
		this.searchTimer.unref?.();
	}

	private load(content: string): void {
		this.dos = content.includes("\r\n") && !/(^|[^\r])\n/.test(content);
		if (this.dos) {
			content = content.replaceAll("\r\n", "\n");
		}
		this.eol = content.endsWith("\n");
		if (this.eol) {
			content = content.slice(0, -1);
		}
		this.lines = content.split("\n");
		this.version = ++this.versionCounter;
		this.revisionCounter = ++revisions;
		this.options.foldlevel = OPEN_ALL_LEVEL;
		this.lastFoldLevel = OPEN_ALL_LEVEL;
		this.dropFolds();
	}

	feedKeys(text: string): void {
		for (const key of parseKeys(text)) {
			this.feed(key);
		}
	}

	feed(key: string): void {
		if (this.recording && !this.replaying) {
			this.recording.keys.push(key);
		}
		this.scrolled = false;
		if (this.viewing !== undefined) {
			this.viewing = undefined;
			return;
		}
		const hadPopup = this.popup !== undefined;
		this.popup = undefined;
		if (hadPopup && (key === "<Esc>" || key === "<C-c>")) {
			return;
		}
		if (this.picker) {
			this.pickerKey(key);
			this.settleFolds();
			this.clampCursor();
			this.fixView();
			return;
		}
		if (this.mode === "normal" && this.terminalFocused) {
			this.terminalKey(key);
			return;
		}
		if (this.mode === "normal" && this.treeFocused) {
			this.treeKey(key);
			this.settleFolds();
			this.clampCursor();
			return;
		}
		switch (this.mode) {
			case "normal":
				this.normalKey(key);
				break;
			case "insert":
			case "replace":
				this.insertKey(key);
				break;
			case "visual":
			case "visual-line":
				this.visualKey(key);
				break;
			case "cmdline":
				this.cmdlineKey(key);
				break;
		}
		if (this.mode !== "insert" && this.mode !== "replace") {
			this.closeChange();
		} else {
			this.commitStep();
		}
		this.settleFolds();
		this.clampCursor();
		this.fixView();
	}

	paste(text: string): void {
		text = text.replace(/\r\n?/g, "\n");
		if (this.picker) {
			this.picker.insert(text.split("\n")[0]);
			return;
		}
		if (this.mode === "normal" && this.treeFocused && this.tree?.typing) {
			for (const key of [...text.split("\n")[0]]) {
				this.treeKey(key);
			}
			return;
		}
		if (this.mode === "cmdline") {
			const line = text.split("\n")[0];
			const {text: current, cursor} = this.cmdline;
			this.cmdline.text = current.slice(0, cursor) + line + current.slice(cursor);
			this.cmdline.cursor += line.length;
			return;
		}
		if (this.mode === "visual" || this.mode === "visual-line") {
			this.exitVisual();
		}
		const end = this.insertText(this.cursor, text);
		if (this.mode === "insert" || this.mode === "replace") {
			this.cursor = end;
		} else {
			this.cursor = {line: end.line, col: Math.max(0, end.col - 1)};
		}
		if (this.mode === "insert" || this.mode === "replace") {
			this.commitStep();
		} else {
			this.closeChange();
		}
		this.want = displayCol(this.lines[this.cursor.line], this.cursor.col, this.options.tabstop);
		this.settleFolds();
		this.clampCursor();
		this.fixView();
	}

	click(line: number, column: number): void {
		if (this.mode === "cmdline") {
			return;
		}
		if (this.mode === "visual" || this.mode === "visual-line") {
			this.exitVisual();
		}
		this.pending = [];
		this.focusPane("editor");
		line = this.rowStart(Math.max(0, Math.min(this.last, line)));
		const col = colFromDisplay(this.lines[line], column, this.options.tabstop);
		this.cursor = {line, col};
		this.clampCursor();
		this.want = this.isFoldMarker(line)
			? Math.min(column, this.foldIndent(line))
			: displayCol(this.lines[this.cursor.line], this.cursor.col, this.options.tabstop);
		this.fixView();
	}

	drag(line: number, column: number): void {
		if (this.mode !== "normal" && this.mode !== "visual" && this.mode !== "visual-line") {
			return;
		}
		line = this.rowStart(Math.max(0, Math.min(this.last, line)));
		const col = colFromDisplay(this.lines[line], column, this.options.tabstop);
		if (this.mode === "normal") {
			if (line === this.cursor.line && col === this.cursor.col) {
				return;
			}
			this.startVisual("visual");
		}
		this.cursor = {line, col};
		this.clampCursor();
		this.want = displayCol(this.lines[this.cursor.line], this.cursor.col, this.options.tabstop);
		this.fixView();
	}

	selectAt(line: number, column: number, clicks: number): void {
		this.click(line, column);
		if (this.mode !== "normal") {
			return;
		}
		if (clicks >= 3) {
			this.startVisual("visual-line");
			return;
		}
		const range = this.wordObject(true, false, 1);
		if (!range || range.linewise) {
			return;
		}
		this.startVisual("visual");
		this.anchor = {...range.start};
		this.cursor = {line: range.end.line, col: Math.max(range.start.col, range.end.col - 1)};
		this.fixView();
	}

	scrollLines(count: number): void {
		this.top = this.moveRows(this.top, count);
		this.skip = 0;
		this.scrolled = true;
		this.fixView();
	}

	ruler(): {position: string; percent: string} {
		const {line, col} = this.cursor;
		const text = this.lines[line];
		let column: string;
		if (text.length === 0) {
			column = "0-1";
		} else {
			const display = this.cursorColumn();
			column = display === col ? `${col + 1}` : `${col + 1}-${display + 1}`;
		}
		let percent: string;
		const rows = this.lines.length - this.folds.hiddenLines;
		const topRow = this.rowCount(0, this.top);
		if (rows <= this.height) {
			percent = "All";
		} else if (this.top === 0) {
			percent = "Top";
		} else if (topRow + this.height >= rows) {
			percent = "Bot";
		} else {
			percent = `${Math.floor((topRow * 100) / (rows - this.height))}%`;
		}
		return {position: `${line + 1},${column}`, percent};
	}

	cursorColumn(): number {
		const {line, col} = this.cursor;
		const text = this.lines[line];
		const {tabstop} = this.options;
		const column = displayCol(text, col, tabstop);
		const insert = this.mode === "insert" || this.mode === "replace";
		if (!insert && text[col] === "\t") {
			return column + charWidth(text, col, column, tabstop) - 1;
		}
		return column;
	}

	visualRange(): Range {
		const [start, end] = before(this.cursor, this.anchor)
			? [this.cursor, this.anchor]
			: [this.anchor, this.cursor];
		if (this.mode === "visual-line") {
			return {linewise: true, from: this.foldStart(start.line), to: this.foldEnd(end.line)};
		}
		const endText = this.lines[end.line];
		if (end.col >= endText.length && end.line < this.last) {
			return {linewise: false, start: {...start}, end: {line: end.line + 1, col: 0}};
		}
		return {
			linewise: false,
			start: {...start},
			end: {line: end.line, col: charEnd(endText, end.col)},
		};
	}

	searchRegExp(): RegExp | undefined {
		if (!this.lastSearch) {
			return undefined;
		}
		try {
			return vimToRegExp(this.lastSearch.pattern, this.options);
		} catch {
			return undefined;
		}
	}

	private info(text: string): void {
		this.message = {text, error: false};
	}

	private error(text: string): void {
		this.message = {text, error: true};
	}

	private clampCursor(): void {
		const line = Math.max(0, Math.min(this.last, this.cursor.line));
		const length = this.lines[line].length;
		const insert = this.mode === "insert" || this.mode === "replace";
		const max = insert ? length : Math.max(0, length - 1);
		const col = Math.max(0, Math.min(max, this.cursor.col));
		this.cursor = {line, col: insideChar(this.lines[line], col) ? col - 1 : col};
	}

	private fixView(): void {
		const height = Math.max(1, this.height);
		const scrolloff = Math.min(this.options.scrolloff, Math.floor((height - 1) / 2));
		this.top = this.rowStart(Math.max(0, Math.min(this.last, this.top)));
		this.skip = Math.max(0, Math.min(this.skip, this.lineHeight(this.top) - 1));
		if (this.scrolled) {
			const {screen, low, high} = this.cursorRows(scrolloff);
			const target = screen[Math.max(low, Math.min(high, this.cursorRow()))];
			const text = this.lines[target.line];
			const end = target.to < text.length ? target.to - 1 : Math.max(0, text.length - 1);
			this.cursor = {line: target.line, col: Math.max(target.from, Math.min(end, this.wantCol(target.line)))};
			this.keepWant = true;
			this.clampCursor();
		} else {
			this.scrollToCursor(scrolloff);
		}
		if (this.options.wrap) {
			this.left = 0;
			return;
		}
		const width = this.textWidth();
		const column = this.cursorColumn();
		const start = displayCol(this.lines[this.cursor.line], this.cursor.col, this.options.tabstop);
		if (start < this.left) {
			this.left = column - start < width ? start : column;
		} else if (column >= this.left + width) {
			this.left = column - width + 1;
		}
	}

	private scrollToCursor(scrolloff: number): void {
		const height = Math.max(1, this.height);
		const {line} = this.cursor;
		const part = this.partOf(line, this.cursor.col);
		const size = this.lineHeight(line);
		const end = size > height ? part : size - 1;
		let bottom = this.rowsBetween(this.top, line) - this.skip + end + this.rowsAfter(line, scrolloff);
		while (bottom > height - 1 && this.top < line) {
			bottom -= this.lineHeight(this.top) - this.skip;
			this.top = this.nextRow(this.top);
			this.skip = 0;
		}
		const margin = this.topMargin(scrolloff);
		if (this.cursorRow() < margin && (this.top > 0 || this.skip > 0)) {
			let top = this.topAbove(line, part, margin, false);
			if (this.rowsBetween(top, line) + end > height - 1) {
				top = this.topAbove(line, part, margin, true);
			}
			if (top < this.top || this.skip > 0) {
				this.top = top;
				this.skip = 0;
			}
		}
		if (this.top === line) {
			const row = part - this.skip;
			if (row > height - 1) {
				this.skip = part - (height - 1);
			} else if (row < 0) {
				this.skip = part;
			}
		}
	}

	private rowsAfter(line: number, limit: number): number {
		let rows = 0;
		for (let next = this.nextRow(line); next <= this.last && rows < limit; next = this.nextRow(next)) {
			rows += this.lineHeight(next);
		}
		return Math.min(rows, limit);
	}

	private cursorRows(scrolloff: number): {screen: ScreenRow[]; low: number; high: number} {
		const screen = this.screenRows();
		const content = Math.max(1, screen.filter((row) => row.line <= this.last).length);
		const final = screen[content - 1];
		const ends = final.line === this.rowStart(this.last) && final.part === this.lineHeight(final.line) - 1;
		const low = this.top === 0 && this.skip === 0 ? 0 : Math.min(this.topMargin(scrolloff), content - 1);
		const high = Math.max(low, ends ? content - 1 : Math.min(content - 1, this.height - 1 - scrolloff));
		return {screen, low, high};
	}

	private topAbove(line: number, part: number, want: number, atMost: boolean): number {
		let top = this.rowStart(line);
		let rows = part;
		while (top > 0 && rows < want) {
			const previous = this.rowStart(top - 1);
			const size = this.lineHeight(previous);
			if (atMost && rows + size > want) {
				break;
			}
			top = previous;
			rows += size;
		}
		return top;
	}

	private lastTop(): number {
		const last = this.rowStart(this.last);
		return this.topAbove(last, 0, Math.max(0, this.height - this.lineHeight(last)), true);
	}

	wrapStarts(line: number): number[] {
		const text = this.lines[line];
		if (!this.options.wrap || text === undefined || this.isFoldMarker(line)) {
			return [0];
		}
		const width = this.textWidth();
		const {tabstop} = this.options;
		const key = `${width}\u0000${tabstop}\u0000${text}`;
		let starts = this.wrapCache.get(key);
		if (!starts) {
			starts = wrapText(text, width, tabstop);
			if (this.wrapCache.size > 4096) {
				this.wrapCache.clear();
			}
			this.wrapCache.set(key, starts);
		}
		return starts;
	}

	lineHeight(line: number): number {
		return line > this.last ? 1 : this.wrapStarts(line).length;
	}

	partOf(line: number, col: number): number {
		const starts = this.wrapStarts(line);
		let part = 0;
		while (part + 1 < starts.length && starts[part + 1] <= col) {
			part++;
		}
		return part;
	}

	private rowsBetween(from: number, to: number): number {
		if (to < from) {
			return -this.rowsBetween(to, from);
		}
		if (!this.options.wrap) {
			return this.rowCount(from, to);
		}
		let rows = 0;
		for (let line = from; line < to && line <= this.last; line = this.nextRow(line)) {
			rows += this.lineHeight(line);
		}
		return rows;
	}

	cursorRow(): number {
		const {line, col} = this.cursor;
		return this.rowsBetween(this.top, this.rowStart(line)) - this.skip + this.partOf(line, col);
	}

	screenRows(): ScreenRow[] {
		const rows: ScreenRow[] = [];
		const height = Math.max(1, this.height);
		let line = this.top;
		let part = this.skip;
		while (rows.length < height) {
			if (line > this.last) {
				rows.push({line, part: 0, from: 0, to: 0});
				line++;
				continue;
			}
			const starts = this.wrapStarts(line);
			const length = this.lines[line].length;
			for (; part < starts.length && rows.length < height; part++) {
				rows.push({line, part, from: starts[part], to: starts[part + 1] ?? length});
			}
			part = 0;
			line = this.nextRow(line);
		}
		return rows;
	}

	private lineAtRow(top: number, row: number): number {
		let rows = row;
		for (let line = top; line <= this.last; line = this.nextRow(line)) {
			const size = this.lineHeight(line);
			if (rows < size) {
				return line;
			}
			rows -= size;
		}
		return this.last + 1;
	}

	header(): {lines: number[]; skipped: number} {
		return this.skip ? {lines: [], skipped: 0} : this.stickyLines(this.top, Math.min(MAX_STICKY, this.cursorRow()));
	}

	stickyLines(top = this.top, room = MAX_STICKY): {lines: number[]; skipped: number} {
		if (!this.options.stickyscroll || !this.syntax || !this.filetype || top <= 0 || room <= 0) {
			return {lines: [], skipped: 0};
		}
		this.parsed.setFiletype(this.filetype);
		this.parsed.update(this.lines, this.revision);
		// Each row of the header covers a line, or a closed fold, and holds a
		// block only while the block goes on past it. So the header grows by
		// a row as a block's first line slides under it, and gives the row
		// back as the closing line arrives, without its other rows changing.
		const limit = Math.min(room, MAX_STICKY);
		let rows = 0;
		let around: Array<{from: number; end: number}> = [];
		for (; rows < limit; rows++) {
			const line = this.lineAtRow(top, rows);
			const next = this.nextRow(line);
			const blocks = this.parsed.contextRanges(line).filter((block) => block.end >= next);
			if (blocks.length <= rows) {
				break;
			}
			around = blocks;
		}
		if (!rows) {
			return {lines: [], skipped: 0};
		}
		// A full header can have more blocks than rows, counting one whose
		// first line it covers, and then leaves out the middle ones. One
		// with a row to spare has only let go of blocks that end on the
		// first line below it.
		const below = this.lineAtRow(top, rows);
		if (rows === limit) {
			const held = new Set(around.map((block) => block.from));
			around.push(...this.parsed.contextRanges(below).filter((block) => !held.has(block.from)));
			around.sort((a, b) => a.from - b.from);
		} else {
			around.length = rows;
		}
		const all = around.map((block) => block.from);
		const lines = all.length > rows ? [all[0], ...all.slice(all.length - rows + 1)] : all;
		return {lines, skipped: all.length - lines.length};
	}

	private topMargin(scrolloff: number): number {
		if (!this.options.stickyscroll || !this.syntax || !this.filetype) {
			return scrolloff;
		}
		this.parsed.setFiletype(this.filetype);
		return this.parsed.parses ? Math.min(MAX_STICKY, Math.floor((this.height - 1) / 2)) : scrolloff;
	}

	private screenStep(p: Pos, sign: number, count: number): Pos | null {
		const {tabstop} = this.options;
		let line = p.line;
		let part = this.partOf(line, p.col);
		const here = this.lines[line];
		const goal = this.screenGoal;
		const offset = goal && goal.line === p.line && goal.col === p.col
			? goal.offset
			: displayCol(here, p.col, tabstop) - displayCol(here, this.wrapStarts(line)[part], tabstop);
		let moved = false;
		for (let i = 0; i < count; i++) {
			if (sign > 0) {
				if (part + 1 < this.wrapStarts(line).length) {
					part++;
				} else if (this.rowEnd(line) < this.last) {
					line = this.nextRow(line);
					part = 0;
				} else {
					break;
				}
			} else if (part > 0) {
				part--;
			} else if (this.rowStart(line) > 0) {
				line = this.rowStart(this.rowStart(line) - 1);
				part = this.wrapStarts(line).length - 1;
			} else {
				break;
			}
			moved = true;
		}
		if (!moved) {
			return null;
		}
		const text = this.lines[line];
		const starts = this.wrapStarts(line);
		const base = displayCol(text, starts[part], tabstop);
		const end = part + 1 < starts.length ? starts[part + 1] - 1 : Math.max(0, text.length - 1);
		const col = Math.max(starts[part], Math.min(end, colFromDisplay(text, base + offset, tabstop)));
		this.screenGoal = {line, col, offset};
		return {line, col};
	}

	setTop(line: number): void {
		this.top = line;
	}

	private wantCol(line: number): number {
		const text = this.lines[line];
		const insert = this.mode === "insert" || this.mode === "replace";
		const max = insert ? text.length : Math.max(0, text.length - 1);
		return Math.min(max, colFromDisplay(text, this.want, this.options.tabstop));
	}

	private afterCommand(): void {
		if (this.keepWant) {
			this.keepWant = false;
		} else {
			this.clampCursor();
			this.want = displayCol(this.lines[this.cursor.line], this.cursor.col, this.options.tabstop);
		}
	}

	private change(): void {
		this.revisionCounter = ++revisions;
		if (!this.stepBase) {
			this.stepBase = this.lines.slice();
			this.stepCursor = {...this.cursor};
		}
		if (this.changeOpen) {
			return;
		}
		this.changeOpen = true;
		this.groupBefore = this.version;
		this.version = ++this.versionCounter;
		this.marks.set(".", {...this.cursor});
	}

	private commitStep(): void {
		const base = this.stepBase;
		if (!base) {
			return;
		}
		this.stepBase = undefined;
		const edit = lineEdit(base, this.lines, this.stepCursor);
		if (!edit) {
			return;
		}
		this.editLog.push({time: Date.now(), edit});
		this.group = this.group ? this.group.compose(edit) : edit;
	}

	private closeChange(): void {
		this.commitStep();
		if (!this.changeOpen) {
			return;
		}
		this.changeOpen = false;
		const group = this.group;
		this.group = undefined;
		if (!group || group.operations().every((operation) => operation.type === "retain")) {
			this.version = this.groupBefore;
			return;
		}
		this.undoHistory.append(group);
		this.undoHistory.checkpoint();
		this.groupVersions.set(group, {before: this.groupBefore, after: this.version});
	}

	private undo(count: number): void {
		this.closeChange();
		for (let i = 0; i < count; i++) {
			const inverse = this.undoHistory.undo();
			if (!inverse) {
				this.info("Already at oldest change");
				return;
			}
			const original = this.undoHistory.redoStack[this.undoHistory.redoStack.length - 1];
			this.applyEdit(inverse);
			this.version = this.groupVersions.get(original)?.before ?? ++this.versionCounter;
		}
	}

	private redo(count: number): void {
		this.closeChange();
		for (let i = 0; i < count; i++) {
			const edit = this.undoHistory.redo();
			if (!edit) {
				this.info("Already at newest change");
				return;
			}
			this.applyEdit(edit);
			this.version = this.groupVersions.get(edit)?.after ?? ++this.versionCounter;
		}
	}

	private applyEdit(edit: Edit): void {
		this.revisionCounter = ++revisions;
		this.lines = edit.apply(this.lines.join("\n")).split("\n");
		this.editLog.push({time: Date.now(), edit});
		const first = edit.operations().find((operation) => operation.type !== "retain");
		if (first) {
			let offset = first.start;
			let line = 0;
			while (line < this.lines.length - 1 && offset > this.lines[line].length) {
				offset -= this.lines[line].length + 1;
				line++;
			}
			this.cursor = {line, col: offset};
		}
	}

	private insertText(pos: Pos, text: string): Pos {
		this.change();
		const parts = text.split("\n");
		const line = this.lines[pos.line];
		const head = line.slice(0, pos.col);
		const tail = line.slice(pos.col);
		if (parts.length === 1) {
			this.lines[pos.line] = head + text + tail;
			return {line: pos.line, col: pos.col + text.length};
		}
		const last = parts[parts.length - 1];
		this.lines.splice(
			pos.line,
			1,
			head + parts[0],
			...parts.slice(1, -1),
			last + tail,
		);
		return {line: pos.line + parts.length - 1, col: last.length};
	}

	private rangeText(range: Range): string {
		if (range.linewise) {
			return this.lines.slice(range.from, range.to + 1).join("\n");
		}
		const {start, end} = range;
		if (start.line === end.line) {
			return this.lines[start.line].slice(start.col, end.col);
		}
		return [
			this.lines[start.line].slice(start.col),
			...this.lines.slice(start.line + 1, end.line),
			this.lines[end.line].slice(0, end.col),
		].join("\n");
	}

	private deleteRange(range: Range): void {
		this.change();
		if (range.linewise) {
			this.lines.splice(range.from, range.to - range.from + 1);
			if (this.lines.length === 0) {
				this.lines.push("");
			}
			return;
		}
		const {start, end} = range;
		const head = this.lines[start.line].slice(0, start.col);
		const tail = this.lines[end.line].slice(end.col);
		this.lines.splice(start.line, end.line - start.line + 1, head + tail);
	}

	private setRegister(
		name: string | undefined,
		text: string,
		linewise: boolean,
		kind: "yank" | "delete",
	): void {
		if (name === "_") {
			return;
		}
		let register: Register = {text, linewise};
		if (name && /^[A-Z]$/.test(name)) {
			name = name.toLowerCase();
			const old = this.registers.get(name);
			if (old) {
				register = {
					text: old.linewise || linewise ? `${old.text}\n${text}` : old.text + text,
					linewise: old.linewise || linewise,
				};
			}
		}
		if (name && name !== '"') {
			this.registers.set(name, register);
			if (name === "+" || name === "*") {
				this.host.copy?.(register.text + (register.linewise ? "\n" : ""));
			}
		}
		this.registers.set('"', register);
		if (!name || name === '"') {
			if (kind === "yank") {
				this.registers.set("0", register);
				if (this.clipboard) {
					this.registers.set("+", register);
					this.host.copy?.(register.text + (register.linewise ? "\n" : ""));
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

	private getRegister(name: string): Register | undefined {
		if (name === "*") {
			name = "+";
		}
		return this.registers.get(name.toLowerCase());
	}

	private getMark(name: string): Pos | undefined {
		const mark = this.marks.get(name === "`" ? "'" : name);
		if (!mark) {
			return undefined;
		}
		const line = Math.min(this.last, mark.line);
		return {line, col: Math.min(mark.col, Math.max(0, this.lines[line].length - 1))};
	}

	private setJump(): void {
		const {line, col} = this.cursor;
		const path = this.filename;
		this.marks.set("'", {line, col});
		this.jumps = this.jumps.filter((jump) => jump.path !== path || jump.line !== line);
		this.jumps.push({path, line, col});
		if (this.jumps.length > 100) {
			this.jumps.shift();
		}
		this.jumpIndex = this.jumps.length;
	}

	private stepJumps(step: number): void {
		const atEnd = this.jumpIndex >= this.jumps.length;
		if (step < 0 && atEnd && this.jumps.length) {
			this.setJump();
			this.jumpIndex = this.jumps.length - 1;
		}
		const index = this.jumpIndex + step;
		const jump = this.jumps[index];
		if (!jump) {
			if (step < 0 && atEnd) {
				this.jumpIndex = this.jumps.length;
			}
			return;
		}
		if (this.goTo(jump.path, jump.line, jump.col)) {
			this.jumpIndex = index;
		} else if (atEnd) {
			this.jumpIndex = this.jumps.length;
		}
	}

	private goTo(path: string | undefined, line: number, col: number): boolean {
		if (path !== undefined && isImagePath(path) && this.host.imageData) {
			this.viewing = path;
			return false;
		}
		if (path !== undefined && path !== this.filename) {
			if (this.modified && !this.options.hidden && !this.bufferShared()) {
				this.error(`E37: No write since last change (save to go to ${path})`);
				return false;
			}
			this.open(path);
		}
		this.cursor = {line: Math.max(0, Math.min(this.last, line)), col};
		this.openFoldAtCursor = true;
		return true;
	}

	openPicker(title: string, items: PickerItem[]): void {
		this.pending = [];
		this.picker = new Picker(title, items);
	}

	clickPicker(index: number, clicks: number): void {
		const {picker} = this;
		if (picker && index < picker.matches.length) {
			picker.selected = index;
			if (clicks >= 2) {
				this.feed("<CR>");
			}
		}
	}

	private pickerKey(key: string): void {
		const picker = this.picker!;
		const query = picker.query;
		const action = picker.key(key);
		if (picker.live && picker.query !== query && !action) {
			this.runSearch();
		}
		if (action) {
			clearTimeout(this.searchTimer);
			this.stopSearch?.();
			this.stopSearch = undefined;
		}
		if (action === "close") {
			this.picker = undefined;
			const closed = this.pickerClosed;
			this.pickerClosed = undefined;
			closed?.();
		} else if (action) {
			const item = picker.current!;
			this.picker = undefined;
			this.pickerClosed = undefined;
			this.focusPane("editor");
			if (action !== "pick") {
				this.split(action === "pick-beside" ? "row" : "column");
			}
			if (item.run) {
				item.run();
				return;
			}
			this.setJump();
			if (this.goTo(item.path, item.line ?? 0, item.col ?? 0)) {
				this.want = displayCol(this.lines[this.cursor.line], this.cursor.col, this.options.tabstop);
			}
		}
	}

	private remember(path: string): void {
		const full = resolve(this.cwd(), path);
		this.recent = [full, ...this.recent.filter((other) => other !== full)].slice(0, MAX_RECENT);
	}

	private findInTree(query = "", typing = true): void {
		if (!this.host.listFiles) {
			this.error("This Dim can't list files");
			return;
		}
		const current = this.filename === undefined ? undefined : resolve(this.cwd(), this.filename);
		const rank = new Map(this.recent.map((path, index) => [path, index]));
		const items = this.host.listFiles().map((path, index) => {
			const full = resolve(this.cwd(), path);
			const recent = full === current ? undefined : rank.get(full);
			const boost = full === current ? -RECENT_BOOST : recent === undefined ? 0 : RECENT_BOOST * (1 - recent / MAX_RECENT);
			const order = full === current ? Infinity : recent ?? MAX_RECENT + index;
			return {item: {label: path, path: full, boost}, order};
		});
		items.sort((a, b) => a.order - b.order);
		this.showInTree(`/${query}`, items.map(({item}) => item), {browse: true, typing});
	}

	private showInTree(command: string, items: PickerItem[], options: FindOptions = {}): FileTree | undefined {
		const wasOpen = this.treeOpen;
		this.openTree();
		const tree = this.tree;
		if (!tree || !this.treeOpen) {
			return undefined;
		}
		if (!wasOpen) {
			this.findOpenedTree = true;
		}
		tree.startFind(command, this.treeItems(items), options);
		return tree;
	}

	private treeItems(items: PickerItem[]): PickerItem[] {
		return items.flatMap((item) => (item.path === undefined ? [] : [{...item, path: resolve(this.cwd(), item.path)}]));
	}

	private expandSelection(): void {
		if (!this.syntax || !this.filetype) {
			this.error("No syntax tree for this file");
			return;
		}
		this.parsed.setFiletype(this.filetype);
		this.parsed.update(this.lines, this.revisionCounter);
		const visual = this.mode === "visual" || this.mode === "visual-line";
		const [low, high] = visual && before(this.cursor, this.anchor) ? [this.cursor, this.anchor] : [this.anchor, this.cursor];
		const start = visual ? low : this.cursor;
		const end = visual ? {line: high.line, col: charEnd(this.lines[high.line], high.col)} : this.cursor;
		const found = this.parsed.enclosing(start, end);
		if (!found) {
			return;
		}
		const now = {mode: this.mode, anchor: {...this.anchor}, cursor: {...this.cursor}};
		const last = this.expanded[this.expanded.length - 1];
		if (!visual || !last || !samePlace(last.to, this.anchor, this.cursor)) {
			this.expanded = [];
		}
		const to = found.end.col > 0
			? {line: found.end.line, col: found.end.col - 1}
			: {line: found.end.line - 1, col: Math.max(0, this.lines[found.end.line - 1].length - 1)};
		if (!visual) {
			this.startVisual("visual");
		}
		this.mode = "visual";
		this.anchor = {...found.start};
		this.cursor = {...to};
		this.expanded.push({from: now, to: {anchor: {...this.anchor}, cursor: {...this.cursor}}});
	}

	private shrinkSelection(): void {
		const last = this.expanded.pop();
		if (!last || !samePlace(last.to, this.anchor, this.cursor)) {
			this.expanded = [];
			return;
		}
		if (last.from.mode === "visual" || last.from.mode === "visual-line") {
			this.mode = last.from.mode;
			this.anchor = last.from.anchor;
			this.cursor = last.from.cursor;
		} else {
			this.cursor = last.from.cursor;
			this.exitVisual();
			this.cursor = last.from.cursor;
		}
	}

	private askServer<T>(
		text: string,
		send: ((filename: string) => Promise<T>) | undefined,
		done: (result: T) => void,
	): void {
		const {host, filename, revision} = this;
		if (!send) {
			this.error("This Dim has no language servers");
			return;
		}
		if (filename === undefined) {
			this.error("E32: No file name");
			return;
		}
		const {line, col} = this.cursor;
		const waiting = {text, error: false};
		this.message = waiting;
		const stillHere = (): boolean =>
			this.filename === filename && this.revision === revision && this.mode === "normal" &&
			this.cursor.line === line && this.cursor.col === col;
		const finish = (action: () => void): void => {
			if (this.message === waiting) {
				this.message = undefined;
			}
			if (stillHere()) {
				action();
				this.settleFolds();
				this.clampCursor();
				this.want = displayCol(this.lines[this.cursor.line], this.cursor.col, this.options.tabstop);
				this.fixView();
			}
			host.redraw?.();
		};
		send(filename).then(
			(result) => finish(() => done(result)),
			(error: Error) => finish(() => this.error(error.message)),
		);
	}

	private goToDefinition(kind: LocationKind = "definition"): void {
		const {host} = this;
		const {line, col} = this.cursor;
		const name = {
			definition: "definition",
			declaration: "declaration",
			typeDefinition: "type definition",
			implementation: "implementation",
		}[kind];
		this.askServer(
			`Looking for the ${name}...`,
			host.definition && ((path) => host.definition!(path, this.lines.join("\n"), line, col, kind)),
			(locations) => {
				const target = locations[0];
				if (!target) {
					this.error(`No ${name} found`);
					return;
				}
				const from = {...this.cursor};
				this.setJump();
				if (!this.goTo(target.path, target.line, target.col)) {
					this.cursor = from;
					return;
				}
				if (locations.length > 1) {
					this.info(`${name[0].toUpperCase()}${name.slice(1)} 1 of ${locations.length}`);
				}
			},
		);
	}

	private findReferences(name = ""): void {
		const {host} = this;
		let at: Pos | undefined = this.cursor;
		if (name) {
			const word = new RegExp(`(?<![\\w$])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w$])`);
			const found = this.lines.findIndex((text) => word.test(text));
			at = found < 0 ? undefined : {line: found, col: this.lines[found].search(word)};
		} else {
			name = this.wordUnderCursor(this.cursor)?.text ?? "";
		}
		if (!at) {
			this.error(`${name} isn't in this file`);
			return;
		}
		const {line, col} = at;
		this.askServer(
			"Looking for references...",
			host.references && ((path) => host.references!(path, this.lines.join("\n"), line, col)),
			(locations) => {
				if (!locations.length) {
					this.error("No references found");
					return;
				}
				const sources = new Map<string, string[]>();
				const source = (path: string, at: number): string => {
					let lines = path === this.filename ? this.lines : sources.get(path);
					if (!lines) {
						try {
							lines = (host.read(path) ?? "").split("\n");
						} catch {
							lines = [];
						}
						sources.set(path, lines);
					}
					return (lines[at] ?? "").trim();
				};
				this.showInTree(name ? `:refs ${name}` : ":refs", locations.map((location) => ({
					label: `${location.line + 1}  ${source(location.path, location.line)}`,
					path: location.path,
					line: location.line,
					col: location.col,
				})), {keep: true, fixed: true});
			},
		);
	}

	private askAgent(text: string, range: [number, number] | undefined): void {
		const {host} = this;
		if (!host.agent) {
			this.error("This Dim can't run an agent");
			return;
		}
		if (!text) {
			this.showAgent();
			return;
		}
		if (this.agentBusy) {
			this.error("The agent is still working; :agentstop stops it");
			return;
		}
		const parts: PromptPart[] = [{type: "text", text}];
		const here = this.windowById(this.shown).buffer;
		if (this.filename !== undefined && !here.agent) {
			const path = resolve(this.cwd(), this.filename);
			parts.push({type: "resource_link", uri: pathToFileURL(path).href, name: this.filename});
			if (range) {
				const lines = this.lines.slice(range[0], range[1] + 1).join("\n");
				parts.push({type: "text", text: `Lines ${range[0] + 1}-${range[1] + 1} of ${this.filename}:\n\`\`\`\n${lines}\n\`\`\``});
			}
		}
		const log = this.agentLogBuffer();
		const empty = this.withBuffer(log, () => this.lines.length === 1 && this.lines[0] === "");
		this.appendLog([...(empty ? [] : [""]), "## You", "", ...text.split("\n"), "", "## Agent"], true);
		this.agentTail = "start";
		this.agentTools.clear();
		this.showAgent();
		this.agentHandle ??= host.agent(this.agentClient());
		this.agentBusy = true;
		const waiting = {text: "The agent is working...", error: false};
		this.message = waiting;
		const done = (show: () => void): void => {
			this.agentBusy = false;
			if (this.message === waiting || this.message?.text.startsWith("The agent")) {
				this.message = undefined;
			}
			show();
			host.redraw?.();
		};
		this.agentHandle.prompt(parts).then(
			(stop) => done(() => {
				if (stop === "cancelled") {
					this.appendLog(["", "(stopped)"]);
				} else if (stop !== "end_turn") {
					this.appendLog(["", `(stopped: ${stop})`]);
				}
				this.info("The agent is done");
			}),
			(error: Error) => done(() => this.error(`Agent: ${error.message}`)),
		);
	}

	private agentLogBuffer(): Record<string, unknown> {
		let log = this.buffers.find((buffer) => buffer.agent);
		if (!log) {
			log = this.blankBuffer();
			log.agent = true;
			log.filetype = "markdown";
		}
		return log;
	}

	private showAgent(): void {
		const log = this.agentLogBuffer();
		const showing = this.windows.find((window) => window.buffer === log);
		if (showing) {
			return;
		}
		const old = this.currentWindow;
		this.split("row");
		if (this.currentWindow === old) {
			this.useBuffer(log);
			return;
		}
		this.withWindow(old, () => {
			this.useBuffer(log);
			this.cursor = {line: this.last, col: 0};
		});
	}

	private appendLog(lines: string[], join = false): void {
		this.changeLog((log) => {
			if (join && log.length === 1 && log[0] === "") {
				log.splice(0, 1, ...lines);
			} else {
				log.push(...lines);
			}
		});
	}

	private changeLog(change: (lines: string[]) => void): void {
		const log = this.agentLogBuffer();
		this.saveWindow();
		const following = this.windows
			.filter((window) => window.buffer === log)
			.filter((window) => this.withWindow(window.id, () => this.cursor.line >= this.last - 1))
			.map((window) => window.id);
		this.withBuffer(log, () => {
			change(this.lines);
			this.revisionCounter = ++revisions;
		});
		for (const id of following) {
			this.withWindow(id, () => {
				this.cursor = {line: this.last, col: 0};
				this.fixView();
			});
		}
	}

	private agentClient(): AgentClient {
		return {
			read: (path) => this.agentRead(path),
			write: (path, content) => this.agentWrite(path, content),
			permit: (title, choices) => this.agentPermit(title, choices),
			update: (update) => {
				this.agentUpdate(update);
				this.host.redraw?.();
			},
			exit: (reason) => {
				this.agentHandle = undefined;
				if (this.agentBusy) {
					this.agentBusy = false;
					this.error(`Agent: ${reason}`);
				}
				this.host.redraw?.();
			},
		};
	}

	private shownName(path: string): string {
		const near = relative(this.cwd(), path);
		return near.startsWith("..") || isAbsolute(near) ? path : near;
	}

	private bufferAt(path: string): Record<string, unknown> | undefined {
		return this.isCurrentFile(path) ? this.windowById(this.shown).buffer : this.bufferFor(path);
	}

	private agentRead(path: string): string | undefined {
		this.saveWindow();
		const buffer = this.bufferAt(path);
		if (buffer) {
			return this.withBuffer(buffer, () => this.text());
		}
		return this.host.read(path);
	}

	private agentWrite(path: string, content: string): void {
		const name = this.shownName(path);
		this.saveWindow();
		const buffer = this.bufferAt(name) ?? this.loadBuffer(name)!;
		this.withBuffer(buffer, () => {
			const text = content.replaceAll("\r\n", "\n");
			const eol = text.endsWith("\n");
			const next = (eol ? text.slice(0, -1) : text).split("\n");
			if (next.length !== this.lines.length || next.some((line, index) => line !== this.lines[index])) {
				this.closeChange();
				this.change();
				this.lines = next;
				this.closeChange();
				this.clampCursor();
			}
			this.eol = eol;
			this.host.write(name, this.text());
			this.savedVersion = this.version;
			this.host.startLanguageServer?.(name, this.lines.join("\n"));
		});
		this.fixView();
	}

	private agentPermit(title: string, choices: PermissionChoice[]): Promise<string | undefined> {
		return new Promise((answer) => {
			const reject = choices.find((choice) => choice.kind === "reject_once");
			this.openPicker(`Allow? ${title}`, choices.map((choice) => ({
				label: choice.name,
				run: () => answer(choice.id),
			})));
			this.pickerClosed = () => answer(reject?.id);
			this.host.redraw?.();
		});
	}

	private agentUpdate(update: AgentUpdate): void {
		const marks: Record<string, string> = {pending: "○", in_progress: "◐", completed: "●", failed: "✗"};
		switch (update.kind) {
			case "text": {
				const [first, ...rest] = update.text.split("\n");
				const tail = this.agentTail;
				this.changeLog((log) => {
					if (tail === "text") {
						log[log.length - 1] += first;
					} else {
						log.push("", first);
					}
					log.push(...rest);
				});
				this.agentTail = "text";
				return;
			}
			case "thought":
				this.message = {text: "The agent is thinking...", error: false};
				return;
			case "plan": {
				const now = update.entries.find((entry) => entry.status === "in_progress");
				if (now) {
					this.message = {text: `The agent is working: ${now.content}`, error: false};
				}
				return;
			}
			case "tool": {
				const known = this.agentTools.get(update.id);
				const title = update.title ?? known?.title ?? "tool";
				const status = update.status ?? known?.status ?? "pending";
				const row = `- ${marks[status] ?? "○"} ${title}`;
				if (known) {
					known.title = title;
					known.status = status;
					this.changeLog((log) => {
						log[known.line] = row;
					});
					return;
				}
				const tail = this.agentTail;
				let line = 0;
				this.changeLog((log) => {
					if (tail !== "tool") {
						log.push("");
					}
					log.push(row);
					line = log.length - 1;
				});
				this.agentTools.set(update.id, {line, title, status});
				this.agentTail = "tool";
				return;
			}
		}
	}

	private startRename(): void {
		const word = this.wordUnderCursor(this.cursor);
		if (!word || charClass(word.text[0], false) !== 2) {
			this.error("E348: No string under cursor");
			return;
		}
		const text = this.lines[this.cursor.line];
		if (this.cursor.col < word.start || this.cursor.col >= word.start + word.text.length || charClass(text[this.cursor.col], false) !== 2) {
			this.cursor.col = word.start;
		}
		this.startCmdline(":", `rename ${word.text}`);
	}

	private renameSymbol(name: string): void {
		const {host} = this;
		const {line, col} = this.cursor;
		if (!name) {
			this.error("E471: Argument required");
			return;
		}
		this.askServer(
			`Renaming to ${name}...`,
			host.rename && ((path) => host.rename!(path, this.lines.join("\n"), line, col, name)),
			(files) => {
				const places = this.applyFileEdits(files);
				if (!places) {
					this.error("Nothing to rename");
					return;
				}
				const others = files.filter((file) => file.edits.length && !this.isCurrentFile(file.path)).length;
				this.info(`Renamed ${places} ${places === 1 ? "place" : "places"}` +
					(others ? ` in ${files.length} files; :wa saves them` : ""));
			},
		);
	}

	private showCodeActions(): void {
		const {host} = this;
		const {line, col} = this.cursor;
		this.askServer(
			"Looking for fixes...",
			host.codeActions && ((path) => host.codeActions!(path, this.lines.join("\n"), line, col)),
			(actions) => {
				if (!actions.length) {
					this.info("No fixes or actions here");
					return;
				}
				const sorted = [...actions.filter((action) => action.preferred), ...actions.filter((action) => !action.preferred)];
				this.openPicker("Actions", sorted.map((action) => ({
					label: action.title,
					run: () => this.runCodeAction(action),
				})));
			},
		);
	}

	private runCodeAction(action: CodeAction): void {
		const waiting = {text: `${action.title}...`, error: false};
		this.message = waiting;
		const done = (show: () => void): void => {
			if (this.message === waiting) {
				this.message = undefined;
			}
			show();
			this.clampCursor();
			this.fixView();
			this.host.redraw?.();
		};
		action.run().then(
			(files) => done(() => {
				const places = this.applyFileEdits(files);
				const others = files.filter((file) => file.edits.length && !this.isCurrentFile(file.path)).length;
				if (!places) {
					this.info("The server made no changes");
				} else if (others) {
					this.info(`Changed ${others === 1 ? "another file" : `${others} other files`}; :wa saves them`);
				}
			}),
			(error: Error) => done(() => this.error(error.message)),
		);
	}

	private formatLines(lines: [number, number] | undefined): void {
		const {host, filename} = this;
		if (filename === undefined || !host.format || !host.hasLanguageServer?.(filename)) {
			if (!lines) {
				this.error("No language server formats this file");
				return;
			}
			const [from, to] = lines;
			const wrapped = wrapParagraphs(this.lines.slice(from, to + 1), 79);
			this.change();
			this.lines.splice(from, to - from + 1, ...wrapped);
			this.cursor = {line: Math.min(this.last, from + wrapped.length - 1), col: 0};
			this.cursor.col = firstNonBlank(this.lines[this.cursor.line]);
			return;
		}
		const options = {tabSize: this.options.shiftwidth || this.options.tabstop, insertSpaces: this.options.expandtab};
		this.askServer(
			"Formatting...",
			(path) => host.format!(path, this.lines.join("\n"), lines, options),
			(edits) => {
				if (!this.applyLines(edits)) {
					this.info("Already formatted");
				}
			},
		);
	}

	private isCurrentFile(path: string): boolean {
		return this.filename !== undefined && resolve(this.cwd(), path) === resolve(this.cwd(), this.filename);
	}

	private applyLines(edits: TextEdit[]): boolean {
		const next = applyTextEdits(this.lines, edits);
		if (next.length === this.lines.length && next.every((line, index) => line === this.lines[index])) {
			return false;
		}
		this.closeChange();
		this.change();
		this.lines = next;
		this.closeChange();
		this.clampCursor();
		return true;
	}

	private applyFileEdits(files: FileEdit[]): number {
		let places = 0;
		for (const file of files) {
			if (!file.edits.length) {
				continue;
			}
			if (this.isCurrentFile(file.path)) {
				this.applyLines(file.edits);
				places += file.edits.length;
				continue;
			}
			const buffer = this.bufferFor(file.path) ?? this.loadBuffer(file.path);
			if (!buffer) {
				continue;
			}
			this.withBuffer(buffer, () => {
				this.applyLines(file.edits);
				this.host.startLanguageServer?.(file.path, this.lines.join("\n"));
			});
			places += file.edits.length;
		}
		return places;
	}

	private loadBuffer(path: string): Record<string, unknown> | undefined {
		let content: string | undefined;
		try {
			content = this.host.read(path);
		} catch {
			return undefined;
		}
		const buffer = this.blankBuffer();
		const level = this.options.foldlevel;
		this.withBuffer(buffer, () => {
			this.filename = path;
			this.load(content ?? "\n");
			this.resetHistory();
			this.savedVersion = this.version;
			this.filetype = detectFiletype(path, this.lines[0]);
		});
		this.options.foldlevel = level;
		return buffer;
	}

	private startServer(): void {
		if (this.filename !== undefined) {
			this.host.startLanguageServer?.(this.filename, this.lines.join("\n"));
		}
	}

	private showHover(): void {
		const {host} = this;
		const {line, col} = this.cursor;
		const notes = this.lineDiagnostics(line).map((note) => `**${note.severity}:** ${note.message}`);
		this.askServer(
			"Looking up the docs...",
			host.hover && ((path) => host.hover!(path, this.lines.join("\n"), line, col)),
			(text) => {
				const parts = [...notes, ...(text ? [text] : [])];
				if (parts.length) {
					this.popup = parts.join("\n\n");
				} else {
					this.info("No docs for this");
				}
			},
		);
	}

	private showSymbols(query = ""): void {
		const {host, filename} = this;
		this.askServer(
			"Looking for symbols...",
			host.symbols && ((path) => host.symbols!(path, this.lines.join("\n"))),
			(symbols) => {
				if (!symbols.length) {
					this.error("No symbols found");
					return;
				}
				this.showInTree(listCommand("symbols", query), symbols.map((symbol) => ({
					label: `${symbol.line + 1}  ${symbol.name}  ${symbol.kind}${symbol.detail ? ` ${symbol.detail}` : ""}`,
					path: filename,
					line: symbol.line,
					col: symbol.col,
				})), {keep: true});
			},
		);
	}

	private showDiagnostics(query = ""): void {
		const items: PickerItem[] = [];
		for (const [path, list] of this.diagnostics) {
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
			this.showInTree(listCommand("errors", query), items, {keep: true});
			return;
		}
		if (this.filename !== undefined) {
			this.host.startLanguageServer?.(this.filename, this.lines.join("\n"));
		}
		this.info("No errors or warnings reported yet");
	}

	setDiagnostics(path: string, items: Diagnostic[]): void {
		if (items.length) {
			this.diagnostics.set(path, items);
		} else {
			this.diagnostics.delete(path);
		}
	}

	get fileDiagnostics(): Diagnostic[] {
		return (this.filename !== undefined && this.diagnostics.get(this.filename)) || [];
	}

	lineDiagnostics(line: number): Diagnostic[] {
		return this.fileDiagnostics.filter((note) => note.line <= line && line <= note.endLine);
	}

	private nextDiagnostic(from: Pos, forward: boolean, count: number): Pos | null {
		const notes = [...this.fileDiagnostics].sort((a, b) => a.line - b.line || a.col - b.col);
		if (!notes.length) {
			this.info("No errors or warnings here");
			return null;
		}
		let at: Pos = from;
		for (let i = 0; i < count; i++) {
			const after = (note: Diagnostic): boolean => note.line > at.line || (note.line === at.line && note.col > at.col);
			const beforeIt = (note: Diagnostic): boolean => note.line < at.line || (note.line === at.line && note.col < at.col);
			const note = forward
				? notes.find(after) ?? notes[0]
				: notes.findLast(beforeIt) ?? notes[notes.length - 1];
			at = {line: note.line, col: note.col};
		}
		return at;
	}

	private normalKey(key: string): void {
		if (key === "<Esc>" || key === "<C-c>") {
			if (this.pending.length === 0 && key === "<C-c>") {
				this.info("Type  :qa!  and press <Enter> to abandon all changes and exit Dim");
			}
			this.pending = [];
			return;
		}
		this.pending.push(key);
		let parsed: Parsed | null;
		try {
			parsed = this.parseNormal(new KeyReader(this.pending));
		} catch (error) {
			if (error === INCOMPLETE) {
				return;
			}
			this.pending = [];
			throw error;
		}
		const keys = this.pending;
		this.pending = [];
		if (!parsed) {
			return;
		}
		parsed.run();
		this.afterCommand();
		if (parsed.repeatable && !this.dotReplaying) {
			const {register, count, bodyStart} = this.lastParse;
			this.dot = {register, count, body: keys.slice(bodyStart)};
			if (this.mode === "insert" || this.mode === "replace") {
				this.dotRecording = this.dot.body;
			}
		}
	}

	private parseScroll(key: string, count: number | undefined): Parsed | null {
		const n = count ?? 1;
		switch (key) {
		case "<C-d>":
		case "<C-u>":
			return {
				run: () => {
					const amount = count ?? Math.max(1, Math.floor(this.height / 2));
					const sign = key === "<C-d>" ? 1 : -1;
					if (sign > 0 ? this.rowEnd(this.cursor.line) >= this.last : this.rowStart(this.cursor.line) <= 0) {
						return;
					}
					this.top = Math.min(this.lastTop(), this.moveRows(this.top, sign * amount));
					this.skip = 0;
					const line = this.moveRows(this.cursor.line, sign * amount);
					this.cursor = {line, col: firstNonBlank(this.lines[line])};
					this.scrolled = true;
				},
			};
		case "<C-f>":
		case "<PageDown>":
		case "<C-b>":
		case "<PageUp>":
			return {
				run: () => {
					const sign = key === "<C-f>" || key === "<PageDown>" ? 1 : -1;
					const page = Math.max(1, this.height - 2) * n;
					this.top = Math.min(this.lastTop(), this.moveRows(this.top, sign * page));
					this.skip = 0;
					this.scrolled = true;
					this.keepWant = false;
				},
			};
		case "<C-e>":
			return {
				run: () => {
					this.top = this.moveRows(this.top, n);
					this.skip = 0;
					this.scrolled = true;
				},
			};
		case "<C-y>":
			return {
				run: () => {
					this.top = this.moveRows(this.top, -n);
					this.skip = 0;
					this.scrolled = true;
				},
			};
		case "zz":
		case "z.":
		case "zt":
		case "z<CR>":
		case "zb":
		case "z-":
			return {
				run: () => {
					const line = this.cursor.line;
					const scrolloff = Math.min(
						this.options.scrolloff,
						Math.floor((this.height - 1) / 2),
					);
					const size = this.lineHeight(this.rowStart(line));
					if (key === "zz" || key === "z.") {
						this.top = this.topAbove(line, 0, Math.floor((this.height - size) / 2), true);
					} else if (key === "zt" || key === "z<CR>") {
						this.top = this.topAbove(line, 0, this.topMargin(scrolloff), false);
					} else {
						this.top = this.topAbove(line, 0, Math.max(0, this.height - size - scrolloff), true);
					}
					this.skip = 0;
					if (key.length > 2 || key === "z." || key === "z-") {
						this.cursor.col = firstNonBlank(this.lines[line]);
					}
					this.scrolled = true;
					this.keepWant = false;
				},
			};
		}
		return null;
	}

	private parseCount(k: KeyReader, key: string): {key: string; count?: number} {
		let digits = "";
		while (/^[1-9]$/.test(key) || (digits !== "" && key === "0")) {
			digits += key;
			key = k.next();
		}
		return {key, count: digits ? Number(digits) : undefined};
	}

	private parseNormal(k: KeyReader): Parsed | null {
		let key = k.next();
		let register: string | undefined;
		if (key === '"') {
			register = k.next();
			if (!/^[a-zA-Z0-9"_+*-]$/.test(register)) {
				return null;
			}
			key = k.next();
		}
		const parsedCount = this.parseCount(k, key);
		key = parsedCount.key;
		const count = parsedCount.count;
		this.lastParse = {register, count, bodyStart: k.i - 1};
		const n = count ?? 1;
		if (key === "g" || key === "z" || key === "Z" || key === "[" || key === "]" || key === "<C-g>") {
			key += k.next();
		}

		if (["d", "c", "y", ">", "<", "g~", "gu", "gU", "zf", "gq"].includes(key)) {
			return this.parseOperator(key, k, register, count);
		}

		if (key === "<C-n>") {
			return {run: () => this.ex("TreeToggle")};
		}
		if (key === "<C-p>") {
			return {run: () => this.findInTree()};
		}

		if (MARKER_KEYS.has(key) && this.isFoldMarker(this.cursor.line)) {
			return {run: () => this.moveOnMarker(key, count ?? 1)};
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
					this.openFoldAtCursor ||= FOLD_OPENING_MOTIONS.has(key);
				},
			};
		}

		const op = (operator: string, range: () => Range | null): Parsed => ({
			repeatable: operator !== "y",
			run: () => {
				const r = range();
				if (r) {
					this.applyOperator(operator, r, register);
				}
			},
		});
		const lineRange = (): Range => ({
			linewise: true,
			from: this.cursor.line,
			to: this.moveRows(this.cursor.line, n - 1),
		});
		const toEnd = (): Range | null => this.motionRange(this.simpleMotion("$"), count);

		switch (key) {
			case "x":
			case "<Del>":
				return op("d", () => {
					const {line, col} = this.cursor;
					const text = this.lines[line];
					if (text.length === 0) {
						return null;
					}
					return {
						linewise: false,
						start: {line, col},
						end: {line, col: charEnd(text, col, n)},
					};
				});
			case "X":
				return op("d", () => {
					const {line, col} = this.cursor;
					if (col === 0) {
						return null;
					}
					return {
						linewise: false,
						start: {line, col: charStart(this.lines[line], col, n)},
						end: {line, col},
					};
				});
			case "D":
				return op("d", toEnd);
			case "C":
				return op("c", toEnd);
			case "s":
				return op("c", () => {
					const {line, col} = this.cursor;
					return {
						linewise: false,
						start: {line, col},
						end: {line, col: charEnd(this.lines[line], col, n)},
					};
				});
			case "S":
				return op("c", lineRange);
			case "Y":
				return op("y", lineRange);
			case "p":
			case "P":
				return {repeatable: true, run: () => this.put(register, key === "P", n)};
			case "J":
			case "gJ":
				return {
					repeatable: true,
					run: () => {
						this.join(this.cursor.line, n, key === "J");
					},
				};
			case "r": {
				let ch = k.next();
				if (ch === "<Tab>") {
					ch = "\t";
				}
				if (ch !== "<CR>" && !isChar(ch)) {
					return null;
				}
				return {repeatable: true, run: () => this.replaceChars(ch, n)};
			}
			case "~":
				return {
					repeatable: true,
					run: () => {
						const {line, col} = this.cursor;
						const text = this.lines[line];
						if (!text.length) {
							return;
						}
						const end = charEnd(text, col, n);
						this.change();
						this.lines[line] =
							text.slice(0, col) + toggleCase(text.slice(col, end)) + text.slice(end);
						this.cursor = {line, col: end};
					},
				};
			case "u":
				return {
					run: () => {
						this.undo(n);
						this.openFoldAtCursor = true;
					},
				};
			case "<C-r>":
				return {
					run: () => {
						this.redo(n);
						this.openFoldAtCursor = true;
					},
				};
			case ".":
				return {run: () => this.repeatDot(count)};
			case "i":
			case "<Insert>":
				return {repeatable: true, run: () => this.startInsert(n)};
			case "a":
				return {
					repeatable: true,
					run: () => {
						const {line, col} = this.cursor;
						this.cursor.col = charEnd(this.lines[line], col);
						this.startInsert(n);
					},
				};
			case "I":
				return {
					repeatable: true,
					run: () => {
						this.cursor.col = leading(this.lines[this.cursor.line]).length;
						this.startInsert(n);
					},
				};
			case "gI":
				return {
					repeatable: true,
					run: () => {
						this.cursor.col = 0;
						this.startInsert(n);
					},
				};
			case "A":
				return {
					repeatable: true,
					run: () => {
						this.cursor.col = this.lines[this.cursor.line].length;
						this.startInsert(n);
					},
				};
			case "o":
			case "O":
				return {
					repeatable: true,
					run: () => {
						const below = key === "o";
						this.openLine(below);
						this.startInsert(n, () => this.openLine(below));
					},
				};
			case "R":
				return {
					repeatable: true,
					run: () => {
						this.startInsert(n);
						this.mode = "replace";
						this.replaced = [];
					},
				};
			case "v":
				return {run: () => this.startVisual("visual")};
			case "V":
				return {run: () => this.startVisual("visual-line")};
			case "gv":
				return {
					run: () => {
						const last = this.lastVisual;
						if (!last) {
							return;
						}
						this.mode = last.mode;
						this.anchor = {...last.anchor};
						this.cursor = {...last.cursor};
						this.message = undefined;
					},
				};
			case "<C-v>":
				return {run: () => this.error("Blockwise visual mode isn't supported yet")};
			case ":":
				return {
					run: () =>
						this.startCmdline(":", count ? (count === 1 ? "." : `.,.+${count - 1}`) : ""),
				};
			case "/":
			case "?":
				return {
					run: () => {
						this.startCmdline(key);
						this.cmdlineCount = count;
					},
				};
			case "m": {
				const name = k.next();
				if (!/^[a-zA-Z]$/.test(name)) {
					return null;
				}
				return {run: () => this.marks.set(name, {...this.cursor})};
			}
			case "q":
				if (this.recording) {
					return {run: () => this.stopRecording()};
				} else {
					const name = k.next();
					if (!/^[a-zA-Z0-9"]$/.test(name)) {
						return null;
					}
					return {run: () => (this.recording = {register: name, keys: []})};
				}
			case "@": {
				const name = k.next();
				return {run: () => this.playMacro(name === "@" ? this.lastMacro : name, n)};
			}
			case "zo":
			case "zO":
			case "zc":
			case "zC":
			case "za":
			case "zA":
			case "zv":
			case "zx":
			case "zX":
			case "zm":
			case "zM":
			case "zr":
			case "zR":
			case "zn":
			case "zN":
			case "zi":
			case "zd":
			case "zD":
			case "zE":
				return {run: () => this.foldCommand(key, n)};
			case "<M-o>":
				return {run: () => this.expandSelection()};
			case "gb":
				return {run: () => this.openBufferPicker()};
			case "gt":
			case "<C-PageDown>":
				return {run: () => this.goTab(count === undefined ? this.tabIndex + 1 : count - 1)};
			case "gT":
			case "<C-PageUp>":
				return {run: () => this.goTab(this.tabIndex - n)};
			case "<C-^>":
			case "<C-6>":
				return {
					run: () => {
						const buffer = this.findBuffer(count === undefined ? "#" : String(count));
						if (buffer) {
							this.switchBuffer(buffer, false);
						}
					},
				};
			case "<C-s>":
				return {run: () => this.openSearch("")};
			case "<C-t>":
				return {run: () => this.toggleTerminal()};
			case "<C-g>s":
			case "<C-g>b":
			case "<C-g>p":
			case "<C-g>r":
			case "<C-g>a":
				return {repeatable: key === "<C-g>r", run: () => this.gitCommand(key.slice(-1))};
			case "gO":
				return {run: () => this.showSymbols()};
			case "<C-q>":
				return {run: () => this.startCmdline(":", "agent ")};
			case "g!":
				return {run: () => this.showDiagnostics()};
			case "gr":
				return {run: () => this.findReferences()};
			case "K":
				return {run: () => this.showHover()};
			case "gd":
			case "<C-]>":
				return {run: () => this.goToDefinition()};
			case "gD":
				return {run: () => this.goToDefinition("declaration")};
			case "gy":
				return {run: () => this.goToDefinition("typeDefinition")};
			case "gi":
				return {run: () => this.goToDefinition("implementation")};
			case "ga":
				return {run: () => this.showCodeActions()};
			case "<C-o>":
				return {run: () => this.stepJumps(-n)};
			case "<C-i>":
			case "<Tab>":
				return {run: () => this.stepJumps(n)};
			case "zF":
				return {
					run: () => {
						const from = this.cursor.line;
						this.createFold(from, this.foldEnd(this.moveRows(from, n - 1)));
					},
				};
			case "<C-w>": {
				const next = k.next();
				return {run: () => this.windowCommand(next, count)};
			}
			case "ZZ":
				return {run: () => this.ex("x")};
			case "ZQ":
				return {run: () => this.ex("q!")};
			case "<C-g><C-g>":
				return {
					run: () => {
						const name = this.filename ?? "[No Name]";
						const percent = Math.floor(((this.cursor.line + 1) * 100) / this.lines.length);
						this.info(
							`"${name}"${this.modified ? " [Modified]" : ""} ${this.lines.length} line${
								this.lines.length === 1 ? "" : "s"
							} --${percent}%--`,
						);
					},
				};
			case "<C-a>":
			case "<C-x>":
				return {
					repeatable: true,
					run: () => this.increment(key === "<C-a>" ? n : -n),
				};
			case "&":
				return {
					repeatable: true,
					run: () => {
						if (!this.lastSub) {
							this.error("E35: No previous regular expression");
							return;
						}
						this.substitute(
							this.cursor.line,
							this.cursor.line,
							this.lastSub.pattern,
							this.lastSub.replacement,
							"",
						);
					},
				};
		}
		return null;
	}

	private simpleMotion(key: string): Motion {
		return this.parseMotion(key, new KeyReader([]))!;
	}

	private parseOperator(
		operator: string,
		k: KeyReader,
		register: string | undefined,
		count: number | undefined,
	): Parsed | null {
		const parsedCount = this.parseCount(k, k.next());
		let key = parsedCount.key;
		const total = count === undefined && parsedCount.count === undefined
			? undefined
			: (count ?? 1) * (parsedCount.count ?? 1);
		const n = total ?? 1;
		if (key === "g" || key === "z" || key === "[" || key === "]") {
			key += k.next();
		}
		if (operator === "c" && key === "r") {
			return {run: () => this.startRename()};
		}
		const repeatable = operator !== "y" && operator !== "zf";
		const apply = (range: Range | null): void => {
			if (range) {
				this.applyOperator(operator, range, register);
			}
		};

		if (operator !== "zf" && (key === operator || key === operator.slice(-1))) {
			return {
				repeatable,
				run: () => {
					const from = this.cursor.line;
					apply({linewise: true, from, to: this.moveRows(from, n - 1)});
				},
			};
		}
		if (key === "i" || key === "a") {
			const object = k.next();
			return {repeatable, run: () => apply(this.textObject(key, object, n))};
		}
		if (operator === "c" && (key === "w" || key === "W")) {
			const big = key === "W";
			return {repeatable, run: () => apply(this.changeWordRange(big, n))};
		}
		const motion = this.parseMotion(key, k);
		if (!motion) {
			return null;
		}
		return {repeatable, run: () => apply(this.motionRange(motion, total))};
	}

	private changeWordRange(big: boolean, count: number): Range | null {
		const {line, col} = this.cursor;
		const text = this.lines[line];
		if (col >= text.length || /\s/.test(text[col])) {
			return this.motionRange(this.simpleMotion(big ? "W" : "w"), count);
		}
		const cls = charClass(text[col], big);
		let end = col;
		while (end + 1 < text.length && charClass(text[end + 1], big) === cls) {
			end++;
		}
		let pos: Pos = {line, col: end};
		for (let i = 1; i < count; i++) {
			pos = this.wordEnd(pos, big) ?? pos;
		}
		return {linewise: false, start: {line, col}, end: {line: pos.line, col: pos.col + 1}};
	}

	private motionRange(motion: Motion, count: number | undefined): Range | null {
		const from = {...this.cursor};
		const to = motion.move(from, count, true);
		if (!to) {
			return null;
		}
		if (motion.jump) {
			this.setJump();
		}
		if (motion.kind === "linewise") {
			return {
				linewise: true,
				from: Math.min(from.line, to.line),
				to: Math.max(from.line, to.line),
			};
		}
		let [start, end] = before(to, from) ? [to, from] : [from, to];
		if (motion.kind === "inclusive") {
			end = {line: end.line, col: end.col + 1};
		} else if (end.line > start.line && end.col === 0) {
			const atIndent = start.col <= leading(this.lines[start.line]).length;
			end = {line: end.line - 1, col: this.lines[end.line - 1].length};
			if (atIndent && end.line >= start.line) {
				return {linewise: true, from: start.line, to: end.line};
			}
		}
		end = {line: end.line, col: Math.min(end.col, this.lines[end.line].length)};
		return {linewise: false, start, end};
	}

	private wholeChars(range: Range): Range {
		if (range.linewise) {
			return range;
		}
		const {start, end} = range;
		return {
			...range,
			start: {line: start.line, col: insideChar(this.lines[start.line], start.col) ? start.col - 1 : start.col},
			end: {line: end.line, col: insideChar(this.lines[end.line], end.col) ? end.col + 1 : end.col},
		};
	}

	private wholeFolds(range: Range): Range {
		if (!this.folds.hasClosed) {
			return range;
		}
		let from: number;
		let to: number;
		if (range.linewise) {
			({from, to} = range);
		} else {
			from = range.start.line;
			to = range.end.col === 0 && range.end.line > from ? range.end.line - 1 : range.end.line;
		}
		if (!this.folds.closedAt(from) && !this.folds.closedAt(to)) {
			return range;
		}
		return {linewise: true, from: this.foldStart(from), to: this.foldEnd(to)};
	}

	private applyOperator(operator: string, whole: Range, register?: string): void {
		const range = this.wholeFolds(this.wholeChars(whole));
		const empty = !range.linewise &&
			range.start.line === range.end.line &&
			range.start.col === range.end.col;
		switch (operator) {
			case "gq": {
				const [from, to] = range.linewise
					? [range.from, range.to]
					: [range.start.line, range.end.col === 0 && range.end.line > range.start.line ? range.end.line - 1 : range.end.line];
				this.formatLines([from, to]);
				return;
			}
			case "zf": {
				const [from, to] = range.linewise
					? [range.from, range.to]
					: [range.start.line, range.end.col === 0 && range.end.line > range.start.line ? range.end.line - 1 : range.end.line];
				this.createFold(from, to);
				return;
			}
			case "y": {
				if (empty) {
					return;
				}
				this.setRegister(register, this.rangeText(range), range.linewise, "yank");
				this.cursor = range.linewise
					? {line: range.from, col: this.cursor.col}
					: {...range.start};
				return;
			}
			case "d": {
				if (empty) {
					return;
				}
				this.setRegister(register, this.rangeText(range), range.linewise, "delete");
				this.deleteRange(range);
				if (range.linewise) {
					const line = Math.min(range.from, this.last);
					this.cursor = {line, col: firstNonBlank(this.lines[line])};
				} else {
					this.cursor = {...range.start};
				}
				return;
			}
			case "c": {
				if (!empty) {
					this.setRegister(register, this.rangeText(range), range.linewise, "delete");
				}
				this.change();
				if (range.linewise) {
					const indent = this.options.autoindent ? leading(this.lines[range.from]) : "";
					this.lines.splice(range.from, range.to - range.from + 1, indent);
					this.cursor = {line: range.from, col: indent.length};
				} else {
					this.deleteRange(range);
					this.cursor = {...range.start};
				}
				this.startInsert(1);
				return;
			}
			case ">":
			case "<": {
				const [from, to] = range.linewise
					? [range.from, range.to]
					: [range.start.line, range.end.line];
				this.shiftLines(from, to, operator === ">" ? 1 : -1);
				this.cursor = {line: from, col: firstNonBlank(this.lines[from])};
				return;
			}
			case "g~":
			case "gu":
			case "gU": {
				const map = operator === "g~"
					? toggleCase
					: operator === "gu"
						? (text: string) => text.toLowerCase()
						: (text: string) => text.toUpperCase();
				this.mapRange(range, map);
				this.cursor = range.linewise
					? {line: range.from, col: this.cursor.col}
					: {...range.start};
				return;
			}
		}
	}

	private mapRange(range: Range, map: (text: string) => string): void {
		this.change();
		if (range.linewise) {
			for (let i = range.from; i <= range.to; i++) {
				this.lines[i] = map(this.lines[i]);
			}
			return;
		}
		const {start, end} = range;
		for (let i = start.line; i <= end.line; i++) {
			const text = this.lines[i];
			const s = i === start.line ? start.col : 0;
			const e = i === end.line ? end.col : text.length;
			this.lines[i] = text.slice(0, s) + map(text.slice(s, e)) + text.slice(e);
		}
	}

	private indentWidth(whitespace: string): number {
		return displayCol(whitespace, whitespace.length, this.options.tabstop);
	}

	private softTab(): number {
		const {softtabstop, shiftwidth, tabstop} = this.options;
		return softtabstop < 0 ? shiftwidth || tabstop : softtabstop;
	}

	private retab(from: number, to: number, arg: string, bang: boolean): void {
		if (arg && !/^\d+$/.test(arg)) {
			this.error(`E475: Invalid argument: ${arg}`);
			return;
		}
		const old = this.options.tabstop;
		const tabstop = arg ? Number(arg) : old;
		if (tabstop === 0) {
			this.error(`E487: Argument must be positive: ${arg}`);
			return;
		}
		const {expandtab} = this.options;
		let changed = false;
		for (let i = from; i <= to; i++) {
			const text = this.lines[i];
			const result = text.replace(/[ \t]+/g, (run, index: number) => {
				if (!run.includes("\t") && (!bang || run.length < 2)) {
					return run;
				}
				const start = displayCol(text, index, old);
				const end = displayCol(text, index + run.length, old);
				return spanWhitespace(start, end, tabstop, expandtab);
			});
			if (result !== text) {
				if (!changed) {
					this.change();
					changed = true;
				}
				this.lines[i] = result;
			}
		}
		this.options.tabstop = tabstop;
		this.clampCursor();
	}

	private makeIndent(width: number): string {
		if (this.options.expandtab) {
			return " ".repeat(width);
		}
		return spanWhitespace(0, width, this.options.tabstop, false);
	}

	private shiftLines(from: number, to: number, amount: number): void {
		this.change();
		const shiftwidth = this.options.shiftwidth || this.options.tabstop;
		for (let i = from; i <= to; i++) {
			const text = this.lines[i];
			if (text === "") {
				continue;
			}
			const indent = leading(text);
			const width = Math.max(0, this.indentWidth(indent) + amount * shiftwidth);
			this.lines[i] = this.makeIndent(width) + text.slice(indent.length);
		}
	}

	private put(register: string | undefined, before: boolean, count: number): void {
		const name = register ?? '"';
		if (name === "_") {
			return;
		}
		const reg = this.getRegister(name);
		if (!reg) {
			this.error(`E353: Nothing in register ${name}`);
			return;
		}
		this.change();
		const {line, col} = this.cursor;
		if (reg.linewise) {
			const block = reg.text.split("\n");
			const all: string[] = [];
			for (let i = 0; i < count; i++) {
				all.push(...block);
			}
			const at = before ? line : this.foldEnd(line) + 1;
			this.lines.splice(at, 0, ...all);
			this.cursor = {line: at, col: firstNonBlank(this.lines[at])};
			return;
		}
		const text = reg.text.repeat(count);
		const at = before ? col : charEnd(this.lines[line], col);
		this.insertText({line, col: at}, text);
		this.cursor = text.includes("\n")
			? {line, col: at}
			: {line, col: at + text.length - 1};
	}

	private join(line: number, count: number, spaces: boolean): boolean {
		const last = Math.min(this.last, line + Math.max(1, count - 1));
		if (last === line) {
			return false;
		}
		this.change();
		let text = this.lines[line];
		let col = 0;
		for (let i = line + 1; i <= last; i++) {
			let next = this.lines[i];
			col = text.length;
			if (spaces) {
				next = next.replace(/^\s+/, "");
				if (next !== "" && text !== "" && !/\s$/.test(text) && !next.startsWith(")")) {
					text += " ";
				} else if (next !== "") {
					col = Math.max(0, text.length - 1);
				}
			}
			text += next;
		}
		this.lines.splice(line, last - line + 1, text);
		this.cursor = {line, col};
		return true;
	}

	private replaceChars(ch: string, count: number): void {
		const {line, col} = this.cursor;
		const text = this.lines[line];
		const end = charEnd(text, col, count);
		if ([...text.slice(col, end)].length < count) {
			return;
		}
		this.change();
		if (ch === "<CR>") {
			this.lines.splice(line, 1, text.slice(0, col), text.slice(end));
			this.cursor = {line: line + 1, col: 0};
			return;
		}
		this.lines[line] = text.slice(0, col) + ch.repeat(count) + text.slice(end);
		this.cursor = {line, col: col + ch.length * (count - 1)};
	}

	private increment(amount: number): void {
		const {line, col} = this.cursor;
		const text = this.lines[line];
		for (const match of text.matchAll(/-?\d+/g)) {
			const start = match.index;
			const end = start + match[0].length;
			if (end <= col) {
				continue;
			}
			let digits = match[0];
			let offset = start;
			if (digits.startsWith("-") && start > 0 && /\w/.test(text[start - 1])) {
				digits = digits.slice(1);
				offset++;
			}
			const value = String(Number(digits) + amount);
			this.change();
			this.lines[line] = text.slice(0, offset) + value + text.slice(end);
			this.cursor = {line, col: offset + value.length - 1};
			return;
		}
	}

	private openLine(below: boolean): void {
		this.change();
		const {line} = this.cursor;
		const indent = this.options.autoindent ? leading(this.lines[line]) : "";
		const at = below ? this.foldEnd(line) + 1 : line;
		this.lines.splice(at, 0, indent);
		this.cursor = {line: at, col: indent.length};
	}

	private startInsert(count: number, prelude?: () => void): void {
		this.mode = "insert";
		this.insertKeys = [];
		this.insertCount = count;
		this.insertPrelude = prelude;
		this.message = undefined;
	}

	private repeatDot(count: number | undefined): void {
		if (!this.dot) {
			return;
		}
		if (count !== undefined) {
			this.dot.count = count;
		}
		const {register, body, select} = this.dot;
		const repeat = select ? undefined : this.dot.count;
		if (select) {
			this.selectShape(select);
		}
		const keys = [
			...(register ? ['"', register] : []),
			...(repeat !== undefined ? [...String(repeat)] : []),
			...body,
		];
		this.dotReplaying++;
		this.replaying++;
		try {
			for (const key of keys) {
				this.feed(key);
			}
		} finally {
			this.dotReplaying--;
			this.replaying--;
		}
	}

	private stopRecording(): void {
		const recording = this.recording!;
		this.recording = undefined;
		recording.keys.pop();
		const text = keysToText(recording.keys);
		let name = recording.register;
		if (/^[A-Z]$/.test(name)) {
			name = name.toLowerCase();
			const old = this.registers.get(name);
			this.registers.set(name, {text: (old?.text ?? "") + text, linewise: false});
		} else {
			this.registers.set(name, {text, linewise: false});
		}
	}

	private playMacro(name: string | undefined, count: number): void {
		if (!name || this.replaying > 100) {
			return;
		}
		const register = this.getRegister(name);
		if (!register) {
			return;
		}
		this.lastMacro = name;
		const keys = parseKeys(register.text);
		this.replaying++;
		try {
			for (let i = 0; i < count; i++) {
				for (const key of keys) {
					this.feed(key);
				}
			}
		} finally {
			this.replaying--;
		}
	}

	private parseMotion(key: string, k: KeyReader): Motion | null | undefined {
		const length = (line: number) => this.lines[line].length;
		const vertical = (sign: number): Motion => ({
			kind: "linewise",
			vertical: true,
			move: (p, c) => {
				if (sign > 0 ? this.rowEnd(p.line) >= this.last : this.rowStart(p.line) <= 0) {
					return null;
				}
				return {line: this.moveRows(p.line, sign * (c ?? 1)), col: p.col};
			},
		});
		const lineStart = (sign: number): Motion => ({
			kind: "linewise",
			move: (p, c) => {
				if (sign > 0 ? this.rowEnd(p.line) >= this.last : this.rowStart(p.line) <= 0) {
					return null;
				}
				const line = this.moveRows(p.line, sign * (c ?? 1));
				return {line, col: firstNonBlank(this.lines[line])};
			},
		});
		const repeat = (
			step: (p: Pos) => Pos | null,
		): ((p: Pos, c: number | undefined) => Pos | null) => (p, c) => {
			let pos: Pos | null = p;
			for (let i = 0; i < (c ?? 1) && pos; i++) {
				pos = step(pos);
			}
			return pos;
		};

		switch (key) {
			case "h":
			case "<Left>":
			case "<BS>":
			case "<C-h>":
				return {
					kind: "exclusive",
					move: (p, c) => (p.col === 0 ? null : {line: p.line, col: charStart(this.lines[p.line], p.col, c ?? 1)}),
				};
			case "l":
			case "<Right>":
			case " ":
				return {
					kind: "exclusive",
					move: (p, c, op) => {
						const text = this.lines[p.line];
						const max = op ? text.length : charStart(text, text.length);
						if (p.col >= max) {
							return null;
						}
						return {line: p.line, col: Math.min(max, charEnd(text, p.col, c ?? 1))};
					},
				};
			case "j":
			case "<Down>":
			case "<C-n>":
			case "<C-j>":
				return vertical(1);
			case "k":
			case "<Up>":
			case "<C-p>":
				return vertical(-1);
			case "gj":
			case "gk": {
				const sign = key === "gj" ? 1 : -1;
				return {
					kind: "exclusive",
					move: (p, c, op) => (this.options.wrap ? this.screenStep(p, sign, c ?? 1) : vertical(sign).move(p, c, op)),
				};
			}
			case "+":
			case "<CR>":
			case "<C-m>":
				return lineStart(1);
			case "-":
				return lineStart(-1);
			case "_":
				return {
					kind: "linewise",
					move: (p, c) => {
						const line = Math.min(this.last, p.line + (c ?? 1) - 1);
						return {line, col: firstNonBlank(this.lines[line])};
					},
				};
			case "0":
			case "<Home>":
				return {kind: "exclusive", move: (p) => ({line: p.line, col: 0})};
			case "^":
				return {
					kind: "exclusive",
					move: (p) => ({line: p.line, col: firstNonBlank(this.lines[p.line])}),
				};
			case "$":
			case "<End>":
				return {
					kind: "inclusive",
					toEnd: true,
					move: (p, c) => {
						const line = Math.min(this.last, p.line + (c ?? 1) - 1);
						return {line, col: Math.max(0, length(line) - 1)};
					},
				};
			case "g_":
				return {
					kind: "inclusive",
					move: (p, c) => {
						const line = Math.min(this.last, p.line + (c ?? 1) - 1);
						return {line, col: Math.max(0, this.lines[line].trimEnd().length - 1)};
					},
				};
			case "|":
				return {
					kind: "exclusive",
					move: (p, c) => ({
						line: p.line,
						col: Math.min((c ?? 1) - 1, Math.max(0, length(p.line) - 1)),
					}),
				};
			case "w":
			case "W": {
				const big = key === "W";
				return {
					kind: "exclusive",
					move: (p, c, op) => {
						let pos = p;
						for (let i = 0; i < (c ?? 1); i++) {
							const next = this.nextWordStart(pos, big);
							if (op && i === (c ?? 1) - 1 && next.line > pos.line) {
								return {line: pos.line, col: length(pos.line)};
							}
							pos = next;
						}
						return pos;
					},
				};
			}
			case "b":
			case "B":
				return {kind: "exclusive", move: repeat((p) => this.prevWordStart(p, key === "B"))};
			case "e":
			case "E":
				return {kind: "inclusive", move: repeat((p) => this.wordEnd(p, key === "E"))};
			case "ge":
			case "gE":
				return {kind: "inclusive", move: repeat((p) => this.prevWordEnd(p, key === "gE"))};
			case "f":
			case "F":
			case "t":
			case "T": {
				let ch = k.next();
				if (ch === "<Tab>") {
					ch = "\t";
				}
				if (!isChar(ch)) {
					return null;
				}
				const find = {ch, forward: key === "f" || key === "t", till: key === "t" || key === "T"};
				return {
					kind: find.forward ? "inclusive" : "exclusive",
					move: (p, c) => {
						this.lastFind = find;
						return this.findChar(p, find, c ?? 1, false);
					},
				};
			}
			case ";":
			case ",": {
				const last = this.lastFind;
				if (!last) {
					return null;
				}
				const find = {...last, forward: key === ";" ? last.forward : !last.forward};
				return {
					kind: find.forward ? "inclusive" : "exclusive",
					move: (p, c) => this.findChar(p, find, c ?? 1, true),
				};
			}
			case "G":
				return {
					kind: "linewise",
					jump: true,
					move: (_p, c) => {
						const line = c === undefined ? this.last : Math.min(this.last, c - 1);
						return {line, col: firstNonBlank(this.lines[line])};
					},
				};
			case "gg":
				return {
					kind: "linewise",
					jump: true,
					move: (_p, c) => {
						const line = c === undefined ? 0 : Math.min(this.last, c - 1);
						return {line, col: firstNonBlank(this.lines[line])};
					},
				};
			case "H":
			case "L":
			case "M":
				return {
					kind: "linewise",
					jump: true,
					move: (_p, c) => {
						const scrolloff = Math.min(this.options.scrolloff, Math.floor((this.height - 1) / 2));
						const {screen, low, high} = this.cursorRows(scrolloff);
						const shown = screen.filter((row) => row.line <= this.last);
						const bottom = screen[this.cursorRows(0).high].line;
						let line: number;
						if (key === "H") {
							line = Math.max(screen[low].line, this.moveRows(this.top, (c ?? 1) - 1));
						} else if (key === "L") {
							line = c === undefined ? screen[high].line : this.moveRows(bottom, 1 - c);
						} else {
							line = shown[Math.floor((shown.length - 1) / 2)]?.line ?? this.top;
						}
						line = Math.max(this.top, Math.min(bottom, line));
						return {line, col: firstNonBlank(this.lines[line])};
					},
				};
			case "zj":
				return {
					kind: "linewise",
					move: (p) => {
						this.ensureFolds();
						const end = this.foldEnd(p.line);
						const fold = this.folds.list.find((candidate) => candidate.from > end);
						return fold ? {line: fold.from, col: p.col} : null;
					},
				};
			case "zk":
				return {
					kind: "linewise",
					move: (p) => {
						this.ensureFolds();
						const start = this.foldStart(p.line);
						const ends = this.folds.list.filter((candidate) => candidate.to < start).map((candidate) => candidate.to);
						return ends.length ? {line: Math.max(...ends), col: p.col} : null;
					},
				};
			case "[c":
			case "]c":
				return {
					kind: "linewise",
					jump: true,
					move: (p, c) => this.nextHunk(p, key === "]c", c ?? 1),
				};
			case "[d":
			case "]d":
				return {
					kind: "exclusive",
					jump: true,
					move: (p, c) => this.nextDiagnostic(p, key === "]d", c ?? 1),
				};
			case "[z":
			case "]z":
				return {
					kind: "linewise",
					jump: true,
					move: (p) => {
						this.ensureFolds();
						const chain = this.folds.chain(p.line).reverse();
						const fold = chain.find((candidate) => (key === "[z" ? candidate.from < p.line : candidate.to > p.line));
						return fold ? {line: key === "[z" ? fold.from : fold.to, col: p.col} : null;
					},
				};
			case "}":
			case "{": {
				const forward = key === "}";
				return {
					kind: "exclusive",
					jump: true,
					move: (p, c, op) => {
						let line = p.line;
						for (let i = 0; i < (c ?? 1); i++) {
							if (forward) {
								while (line < this.last && this.lines[line] === "") line++;
								while (line < this.last && this.lines[line] !== "") line++;
							} else {
								while (line > 0 && this.lines[line] === "") line--;
								while (line > 0 && this.lines[line] !== "") line--;
							}
						}
						if (forward && line === this.last && this.lines[line] !== "") {
							return {line, col: op ? length(line) : Math.max(0, length(line) - 1)};
						}
						return {line, col: 0};
					},
				};
			}
			case "%":
				return {kind: "inclusive", jump: true, move: (p) => this.matchBracket(p)};
			case "n":
			case "N":
				return {
					kind: "exclusive",
					jump: true,
					move: (p, c) => {
						if (!this.lastSearch) {
							this.error("E35: No previous regular expression");
							return null;
						}
						const forward = key === "n" ? this.lastSearch.forward : !this.lastSearch.forward;
						this.highlight = true;
						return this.findPattern(p, this.lastSearch.pattern, forward, c ?? 1);
					},
				};
			case "*":
			case "#":
				return {
					kind: "exclusive",
					jump: true,
					move: (p, c) => {
						const word = this.wordUnderCursor(p);
						if (!word) {
							this.error("E348: No string under cursor");
							return null;
						}
						const pattern = /^\w/.test(word.text)
							? `\\<${escapeVim(word.text)}\\>`
							: escapeVim(word.text);
						this.lastSearch = {pattern, forward: key === "*"};
						this.history["/"].push(pattern);
						this.highlight = true;
						return this.findPattern(
							{line: p.line, col: word.start},
							pattern,
							key === "*",
							c ?? 1,
						);
					},
				};
			case "'":
			case "`": {
				const name = k.next();
				const linewise = key === "'";
				return {
					kind: linewise ? "linewise" : "exclusive",
					jump: true,
					move: () => {
						const mark = this.getMark(name);
						if (!mark) {
							this.error("E20: Mark not set");
							return null;
						}
						return linewise
							? {line: mark.line, col: firstNonBlank(this.lines[mark.line])}
							: mark;
					},
				};
			}
		}
		return undefined;
	}

	private moveBy(motion: Motion, count: number | undefined): void {
		const from = {...this.cursor};
		const to = motion.move(from, count, false);
		if (!to) {
			return;
		}
		if (motion.jump) {
			this.setJump();
		}
		this.cursor = motion.vertical ? {line: to.line, col: this.wantCol(to.line)} : to;
		if (motion.vertical) {
			this.keepWant = true;
		} else if (motion.toEnd) {
			this.want = Infinity;
			this.keepWant = true;
		}
	}

	private nextWordStart(p: Pos, big: boolean): Pos {
		let {line, col} = p;
		const text = this.lines[line];
		if (col < text.length) {
			const cls = charClass(text[col], big);
			if (cls !== 0) {
				while (col < text.length && charClass(text[col], big) === cls) {
					col++;
				}
			}
		}
		while (true) {
			if (col >= this.lines[line].length) {
				if (line === this.last) {
					return {line, col: this.lines[line].length};
				}
				line++;
				col = 0;
				if (this.lines[line].length === 0) {
					return {line, col: 0};
				}
				continue;
			}
			if (charClass(this.lines[line][col], big) !== 0) {
				return {line, col};
			}
			col++;
		}
	}

	private stepBack(p: Pos): Pos | null {
		if (p.col > 0) {
			return {line: p.line, col: Math.min(p.col, this.lines[p.line].length) - 1};
		}
		if (p.line === 0) {
			return null;
		}
		return {line: p.line - 1, col: this.lines[p.line - 1].length};
	}

	private stepForward(p: Pos): Pos | null {
		if (p.col < this.lines[p.line].length) {
			return {line: p.line, col: p.col + 1};
		}
		if (p.line === this.last) {
			return null;
		}
		return {line: p.line + 1, col: 0};
	}

	private prevWordStart(p: Pos, big: boolean): Pos | null {
		let pos = this.stepBack(p);
		if (!pos) {
			return null;
		}
		while (true) {
			const text = this.lines[pos.line];
			if (text.length === 0) {
				return pos;
			}
			if (pos.col < text.length && charClass(text[pos.col], big) !== 0) {
				break;
			}
			const back = this.stepBack(pos);
			if (!back) {
				return {line: 0, col: 0};
			}
			pos = back;
		}
		const text = this.lines[pos.line];
		const cls = charClass(text[pos.col], big);
		let col = pos.col;
		while (col > 0 && charClass(text[col - 1], big) === cls) {
			col--;
		}
		return {line: pos.line, col};
	}

	private wordEnd(p: Pos, big: boolean): Pos | null {
		let pos = this.stepForward(p);
		if (!pos) {
			return null;
		}
		while (
			pos.col >= this.lines[pos.line].length ||
			charClass(this.lines[pos.line][pos.col], big) === 0
		) {
			const next = this.stepForward(pos);
			if (!next) {
				return {line: pos.line, col: Math.max(0, this.lines[pos.line].length - 1)};
			}
			pos = next;
		}
		const text = this.lines[pos.line];
		const cls = charClass(text[pos.col], big);
		let col = pos.col;
		while (col + 1 < text.length && charClass(text[col + 1], big) === cls) {
			col++;
		}
		return {line: pos.line, col};
	}

	private prevWordEnd(p: Pos, big: boolean): Pos | null {
		const text = this.lines[p.line];
		let col = p.col;
		const cls = charClass(text[col], big);
		if (cls !== 0) {
			while (col > 0 && charClass(text[col - 1], big) === cls) {
				col--;
			}
		}
		let pos = this.stepBack({line: p.line, col});
		while (pos) {
			const line = this.lines[pos.line];
			if (line.length === 0) {
				return pos;
			}
			if (pos.col < line.length && charClass(line[pos.col], big) !== 0) {
				return pos;
			}
			pos = this.stepBack(pos);
		}
		return {line: 0, col: 0};
	}

	private findChar(
		p: Pos,
		find: {ch: string; forward: boolean; till: boolean},
		count: number,
		repeat: boolean,
	): Pos | null {
		const text = this.lines[p.line];
		let col = p.col;
		const skip = repeat && find.till ? 1 : 0;
		if (find.forward) {
			col += skip;
			for (let i = 0; i < count; i++) {
				col = text.indexOf(find.ch, col + 1);
				if (col < 0) {
					return null;
				}
			}
			return {line: p.line, col: find.till ? charStart(text, col) : col};
		}
		col -= skip;
		for (let i = 0; i < count; i++) {
			col = col <= 0 ? -1 : text.lastIndexOf(find.ch, col - 1);
			if (col < 0) {
				return null;
			}
		}
		return {line: p.line, col: find.till ? charEnd(text, col) : col};
	}

	private scanBracket(from: Pos, open: string, close: string, forward: boolean): Pos | null {
		const step = (p: Pos): Pos | null => {
			if (forward) {
				if (p.col + 1 < this.lines[p.line].length) {
					return {line: p.line, col: p.col + 1};
				}
				for (let line = p.line + 1; line <= this.last; line++) {
					if (this.lines[line].length) {
						return {line, col: 0};
					}
				}
				return null;
			}
			if (p.col - 1 >= 0 && p.col - 1 < this.lines[p.line].length) {
				return {line: p.line, col: p.col - 1};
			}
			for (let line = p.line - 1; line >= 0; line--) {
				if (this.lines[line].length) {
					return {line, col: this.lines[line].length - 1};
				}
			}
			return null;
		};
		let depth = 0;
		let pos = step(from);
		while (pos) {
			const ch = this.lines[pos.line][pos.col];
			if (ch === (forward ? open : close)) {
				depth++;
			} else if (ch === (forward ? close : open)) {
				if (depth === 0) {
					return pos;
				}
				depth--;
			}
			pos = step(pos);
		}
		return null;
	}

	private matchBracket(p: Pos): Pos | null {
		const text = this.lines[p.line];
		const pairs: Record<string, [string, string, boolean]> = {
			"(": ["(", ")", true],
			")": ["(", ")", false],
			"[": ["[", "]", true],
			"]": ["[", "]", false],
			"{": ["{", "}", true],
			"}": ["{", "}", false],
		};
		for (let col = p.col; col < text.length; col++) {
			const pair = pairs[text[col]];
			if (pair) {
				return this.scanBracket({line: p.line, col}, pair[0], pair[1], pair[2]);
			}
		}
		return null;
	}

	private wordUnderCursor(p: Pos): {text: string; start: number} | undefined {
		const text = this.lines[p.line];
		let col = p.col;
		while (col < text.length && charClass(text[col], false) !== 2) {
			col++;
		}
		if (col >= text.length) {
			col = p.col;
			while (col < text.length && /\s/.test(text[col])) {
				col++;
			}
			if (col >= text.length) {
				return undefined;
			}
		}
		const cls = charClass(text[col], false);
		let start = col;
		let end = col;
		while (start > 0 && charClass(text[start - 1], false) === cls) start--;
		while (end < text.length && charClass(text[end], false) === cls) end++;
		return {text: text.slice(start, end), start};
	}

	private textObject(kind: string, object: string, count: number): Range | null {
		const inner = kind === "i";
		switch (object) {
			case "w":
			case "W":
				return this.wordObject(inner, object === "W", count);
			case '"':
			case "'":
			case "`":
				return this.quoteObject(inner, object);
			case "(":
			case ")":
			case "b":
				return this.bracketObject(inner, "(", ")", count);
			case "{":
			case "}":
			case "B":
				return this.bracketObject(inner, "{", "}", count);
			case "[":
			case "]":
				return this.bracketObject(inner, "[", "]", count);
			case "<":
			case ">":
				return this.bracketObject(inner, "<", ">", count);
			case "p":
				return this.paragraphObject(inner, count);
		}
		return null;
	}

	private wordObject(inner: boolean, big: boolean, count: number): Range | null {
		const {line, col} = this.cursor;
		const text = this.lines[line];
		if (!text.length) {
			return null;
		}
		const cls = (i: number) => charClass(text[i], big);
		const runEnd = (i: number) => {
			const c = cls(i);
			while (i < text.length && cls(i) === c) i++;
			return i;
		};
		let start = col;
		while (start > 0 && cls(start - 1) === cls(col)) start--;
		let end = runEnd(col);
		if (inner) {
			for (let i = 1; i < count && end < text.length; i++) {
				end = runEnd(end);
			}
		} else {
			if (cls(col) === 0) {
				if (end < text.length) end = runEnd(end);
			} else if (end < text.length && cls(end) === 0) {
				end = runEnd(end);
			} else {
				while (start > 0 && cls(start - 1) === 0) start--;
			}
			for (let i = 1; i < count && end < text.length; i++) {
				end = runEnd(end);
				if (end < text.length && cls(end) === 0) end = runEnd(end);
			}
		}
		return {linewise: false, start: {line, col: start}, end: {line, col: end}};
	}

	private quoteObject(inner: boolean, quote: string): Range | null {
		const {line, col} = this.cursor;
		const text = this.lines[line];
		const quotes: number[] = [];
		for (let i = 0; i < text.length; i++) {
			if (text[i] === quote && text[i - 1] !== "\\") {
				quotes.push(i);
			}
		}
		let open = -1;
		let close = -1;
		for (let i = 0; i + 1 < quotes.length; i += 2) {
			if (quotes[i] <= col && col <= quotes[i + 1]) {
				open = quotes[i];
				close = quotes[i + 1];
				break;
			}
		}
		if (open < 0) {
			const i = quotes.findIndex((q) => q > col);
			if (i < 0 || i + 1 >= quotes.length) {
				return null;
			}
			open = quotes[i];
			close = quotes[i + 1];
		}
		if (inner) {
			return {linewise: false, start: {line, col: open + 1}, end: {line, col: close}};
		}
		let start = open;
		let end = close + 1;
		if (end < text.length && /\s/.test(text[end])) {
			while (end < text.length && /\s/.test(text[end])) end++;
		} else {
			while (start > 0 && /\s/.test(text[start - 1])) start--;
		}
		return {linewise: false, start: {line, col: start}, end: {line, col: end}};
	}

	private bracketObject(inner: boolean, open: string, close: string, count: number): Range | null {
		const here = this.lines[this.cursor.line][this.cursor.col];
		let start: Pos | null;
		if (here === open) {
			start = {...this.cursor};
		} else if (here === close) {
			start = this.scanBracket(this.cursor, open, close, false);
		} else {
			start = this.scanBracket(this.cursor, open, close, false);
		}
		for (let i = 1; i < count && start; i++) {
			start = this.scanBracket(start, open, close, false);
		}
		if (!start) {
			return null;
		}
		const end = this.scanBracket(start, open, close, true);
		if (!end) {
			return null;
		}
		if (!inner) {
			return {linewise: false, start, end: {line: end.line, col: end.col + 1}};
		}
		let innerStart: Pos = {line: start.line, col: start.col + 1};
		if (innerStart.col >= this.lines[start.line].length && start.line < end.line) {
			if (this.lines[end.line].slice(0, end.col).trim() === "") {
				if (end.line - start.line < 2) {
					return {linewise: false, start: innerStart, end: innerStart};
				}
				return {linewise: true, from: start.line + 1, to: end.line - 1};
			}
			innerStart = {line: start.line + 1, col: 0};
		}
		return {linewise: false, start: innerStart, end};
	}

	private paragraphObject(inner: boolean, count: number): Range {
		const blank = (line: number) => this.lines[line].trim() === "";
		let from = this.cursor.line;
		let to = from;
		const kind = blank(from);
		while (from > 0 && blank(from - 1) === kind) from--;
		while (to < this.last && blank(to + 1) === kind) to++;
		const extend = () => {
			const next = blank(to + 1);
			to++;
			while (to < this.last && blank(to + 1) === next) to++;
		};
		for (let i = 1; i < count && to < this.last; i++) {
			extend();
		}
		if (!inner) {
			if (to < this.last) {
				extend();
			} else {
				while (from > 0 && blank(from - 1)) from--;
			}
		}
		return {linewise: true, from, to};
	}

	private findPattern(from: Pos, pattern: string, forward: boolean, count: number): Pos | null {
		let regexp: RegExp;
		try {
			regexp = vimToRegExp(pattern, this.options);
		} catch {
			this.error(`E383: Invalid search string: ${pattern}`);
			return null;
		}
		let pos = from;
		let wrapped = false;
		for (let i = 0; i < count; i++) {
			const next = this.findNext(pos, regexp, forward);
			if (!next) {
				this.error(`E486: Pattern not found: ${pattern}`);
				return null;
			}
			wrapped ||= next.wrapped;
			pos = {line: next.line, col: next.col};
		}
		if (wrapped) {
			this.error(forward ? "search hit BOTTOM, continuing at TOP" : "search hit TOP, continuing at BOTTOM");
		} else {
			this.info((forward ? "/" : "?") + pattern);
		}
		return pos;
	}

	private findNext(
		from: Pos,
		regexp: RegExp,
		forward: boolean,
	): (Pos & {wrapped: boolean}) | null {
		const total = this.lines.length;
		for (let i = 0; i <= total; i++) {
			const line = forward
				? (from.line + i) % total
				: (from.line - i + total * 2) % total;
			const wrapped = forward ? from.line + i >= total : from.line - i < 0;
			const starts = [...this.lines[line].matchAll(regexp)].map((m) => m.index);
			const ok = (col: number) => {
				if (i === 0) {
					return forward ? col > from.col : col < from.col;
				}
				if (i === total) {
					return forward ? col <= from.col : col >= from.col;
				}
				return true;
			};
			const candidates = starts.filter(ok);
			if (candidates.length) {
				const col = forward ? candidates[0] : candidates[candidates.length - 1];
				return {line, col, wrapped};
			}
		}
		return null;
	}

	private insertKey(key: string): void {
		if (this.dotRecording && !this.dotReplaying) {
			this.dotRecording.push(key);
		}
		if (key === "<Esc>" || key === "<C-c>") {
			this.finishInsert(key === "<Esc>");
			return;
		}
		if (!this.repeatingInsert) {
			this.insertKeys.push(key);
		}
		this.insertEdit(key);
		this.want = displayCol(this.lines[this.cursor.line], this.cursor.col, this.options.tabstop);
	}

	private finishInsert(repeat: boolean): void {
		this.dotRecording = undefined;
		const times = this.insertCount - 1;
		this.insertCount = 1;
		if (repeat && times > 0) {
			this.repeatingInsert = true;
			try {
				for (let i = 0; i < times; i++) {
					this.insertPrelude?.();
					for (const key of this.insertKeys) {
						this.insertEdit(key);
					}
				}
			} finally {
				this.repeatingInsert = false;
			}
		}
		this.mode = "normal";
		this.marks.set("^", {...this.cursor});
		this.cursor.col = charStart(this.lines[this.cursor.line], this.cursor.col);
		this.want = displayCol(this.lines[this.cursor.line], this.cursor.col, this.options.tabstop);
	}

	private insertEdit(key: string): void {
		const {line, col} = this.cursor;
		const text = this.lines[line];
		if (this.insertRegister) {
			this.insertRegister = false;
			const register = this.getRegister(key);
			if (register) {
				this.cursor = this.insertText(this.cursor, register.text + (register.linewise ? "\n" : ""));
			}
			return;
		}
		switch (key) {
			case "<CR>":
			case "<C-m>":
			case "<C-j>": {
				this.change();
				const head = text.slice(0, col);
				const tail = text.slice(col);
				const indent = this.options.autoindent ? leading(head) : "";
				this.lines.splice(line, 1, head.trim() === "" ? "" : head, indent + tail);
				this.cursor = {line: line + 1, col: indent.length};
				return;
			}
			case "<BS>":
			case "<C-h>":
				if (this.mode === "replace") {
					if (col === 0) {
						return;
					}
					const original = this.replaced.pop() ?? "";
					const previous = charStart(text, col);
					this.change();
					this.lines[line] = text.slice(0, previous) + original + text.slice(col);
					this.cursor.col = previous;
					return;
				}
				if (col > 0) {
					const step = this.softTab();
					let start = charStart(text, col);
					if (step && text[col - 1] === " ") {
						const {tabstop} = this.options;
						const column = displayCol(text, col, tabstop);
						const target = column - (column % step || step);
						start = col;
						while (start > 0 && text[start - 1] === " " && displayCol(text, start - 1, tabstop) >= target) {
							start--;
						}
					}
					this.change();
					this.lines[line] = text.slice(0, start) + text.slice(col);
					this.cursor.col = start;
				} else if (line > 0) {
					this.change();
					const previous = this.lines[line - 1];
					this.lines.splice(line - 1, 2, previous + text);
					this.cursor = {line: line - 1, col: previous.length};
				}
				return;
			case "<Del>":
				if (col < text.length) {
					this.change();
					this.lines[line] = text.slice(0, col) + text.slice(charEnd(text, col));
				} else if (line < this.last) {
					this.change();
					this.lines.splice(line, 2, text + this.lines[line + 1]);
				}
				return;
			case "<Tab>": {
				if (this.options.expandtab) {
					const step = this.softTab() || this.options.tabstop;
					const column = displayCol(text, col, this.options.tabstop);
					this.typeText(" ".repeat(step - (column % step)));
				} else {
					this.typeText("\t");
				}
				return;
			}
			case "<C-w>": {
				if (col === 0) {
					this.insertEdit("<BS>");
					return;
				}
				let start = col;
				while (start > 0 && /\s/.test(text[start - 1])) start--;
				const cls = charClass(text[start - 1], false);
				while (start > 0 && cls !== 0 && charClass(text[start - 1], false) === cls) start--;
				this.change();
				this.lines[line] = text.slice(0, start) + text.slice(col);
				this.cursor.col = start;
				return;
			}
			case "<C-u>": {
				if (col === 0) {
					this.insertEdit("<BS>");
					return;
				}
				const indent = leading(text).length;
				const start = col > indent ? indent : 0;
				this.change();
				this.lines[line] = text.slice(0, start) + text.slice(col);
				this.cursor.col = start;
				return;
			}
			case "<C-t>":
			case "<C-d>": {
				const before = text.length;
				this.shiftLines(line, line, key === "<C-t>" ? 1 : -1);
				this.cursor.col = Math.max(0, col + this.lines[line].length - before);
				return;
			}
			case "<C-r>":
				this.insertRegister = true;
				return;
			case "<Left>":
				this.cursor.col = charStart(text, col);
				return;
			case "<Right>":
				this.cursor.col = charEnd(text, col);
				return;
			case "<Up>":
			case "<Down>": {
				const target = line + (key === "<Up>" ? -1 : 1);
				if (target >= 0 && target <= this.last) {
					this.cursor = {line: target, col: colFromDisplay(this.lines[target], this.want, this.options.tabstop)};
				}
				return;
			}
			case "<Home>":
				this.cursor.col = 0;
				return;
			case "<End>":
				this.cursor.col = text.length;
				return;
		}
		if (isChar(key)) {
			this.typeText(key);
		}
	}

	private typeText(chars: string): void {
		const {line, col} = this.cursor;
		const text = this.lines[line];
		this.change();
		if (this.mode === "replace") {
			let end = col;
			for (const _ of chars) {
				const next = charEnd(text, end);
				this.replaced.push(end < text.length ? text.slice(end, next) : undefined);
				end = next;
			}
			this.lines[line] = text.slice(0, col) + chars + text.slice(end);
		} else {
			this.lines[line] = text.slice(0, col) + chars + text.slice(col);
		}
		this.cursor.col = col + chars.length;
	}

	private startVisual(mode: "visual" | "visual-line"): void {
		this.mode = mode;
		this.anchor = {...this.cursor};
		this.message = undefined;
	}

	private exitVisual(): void {
		const range = this.visualRange();
		this.lastVisual = {mode: this.mode, anchor: {...this.anchor}, cursor: {...this.cursor}};
		if (range.linewise) {
			this.marks.set("<", {line: range.from, col: 0});
			this.marks.set(">", {line: range.to, col: Math.max(0, this.lines[range.to].length - 1)});
		} else {
			this.marks.set("<", {...range.start});
			this.marks.set(">", {line: range.end.line, col: Math.max(0, range.end.col - 1)});
		}
		this.mode = "normal";
	}

	private visualKey(key: string): void {
		if ((key === "<Esc>" || key === "<C-c>") && this.pending.length === 0) {
			this.exitVisual();
			return;
		}
		this.pending.push(key);
		let parsed: Parsed | null;
		try {
			parsed = this.parseVisual(new KeyReader(this.pending));
		} catch (error) {
			if (error === INCOMPLETE) {
				return;
			}
			this.pending = [];
			throw error;
		}
		const keys = this.pending;
		this.pending = [];
		if (parsed) {
			const select = this.visualShape();
			parsed.run();
			this.afterCommand();
			if (parsed.repeatable && !this.dotReplaying) {
				this.dot = {body: keys, select};
				if (this.mode === "insert" || this.mode === "replace") {
					this.dotRecording = this.dot.body;
				}
			}
		}
	}

	private visualShape(): VisualShape {
		const [start, end] = before(this.anchor, this.cursor) ? [this.anchor, this.cursor] : [this.cursor, this.anchor];
		const lines = end.line - start.line;
		if (this.mode === "visual-line") {
			return {linewise: true, lines, col: 0};
		}
		return {linewise: false, lines, col: lines ? end.col : end.col - start.col};
	}

	private selectShape(shape: VisualShape): void {
		const line = Math.min(this.last, this.cursor.line + shape.lines);
		this.mode = shape.linewise ? "visual-line" : "visual";
		this.anchor = {...this.cursor};
		const col = shape.lines || shape.linewise ? shape.col : this.cursor.col + shape.col;
		this.cursor = {line, col: Math.max(0, Math.min(col, this.lines[line].length - 1))};
	}

	private parseVisual(k: KeyReader): Parsed | null {
		let key = k.next();
		let register: string | undefined;
		if (key === '"') {
			register = k.next();
			key = k.next();
		}
		const parsedCount = this.parseCount(k, key);
		key = parsedCount.key;
		const count = parsedCount.count;
		const n = count ?? 1;
		if (key === "g" || key === "z" || key === "[" || key === "]") {
			key += k.next();
		}
		const operate = (operator: string, linewise = false): Parsed => ({
			repeatable: operator !== "y" && operator !== "zf",
			run: () => {
				let range = this.visualRange();
				this.exitVisual();
				if (linewise && !range.linewise) {
					range = {linewise: true, from: range.start.line, to: range.end.line};
				}
				this.applyOperator(operator, range, register);
			},
		});
		switch (key) {
			case "<Esc>":
			case "<C-c>":
				return {run: () => this.exitVisual()};
			case "zf":
				return operate("zf", true);
			case "gq":
				return operate("gq", true);
			case "<M-o>":
				return {run: () => this.expandSelection()};
			case "<M-i>":
				return {run: () => this.shrinkSelection()};
			case "zo":
			case "zO":
			case "zc":
			case "zC":
			case "zd":
			case "zD":
				return {
					run: () => {
						const range = this.visualRange();
						this.exitVisual();
						const [from, to] = range.linewise
							? [range.from, range.to]
							: [range.start.line, range.end.line];
						this.foldRange(key, from, to);
					},
				};
			case "v":
			case "V": {
				const mode = key === "v" ? "visual" : "visual-line";
				return {
					run: () => {
						if (this.mode === mode) {
							this.exitVisual();
						} else {
							this.mode = mode;
						}
					},
				};
			}
			case "o":
			case "O":
				return {
					run: () => {
						[this.anchor, this.cursor] = [this.cursor, this.anchor];
					},
				};
			case "i":
			case "a": {
				const object = k.next();
				return {
					run: () => {
						const range = this.textObject(key, object, n);
						if (!range) {
							return;
						}
						if (range.linewise) {
							this.mode = "visual-line";
							this.anchor = {line: range.from, col: 0};
							this.cursor = {line: range.to, col: 0};
						} else {
							this.anchor = {...range.start};
							this.cursor = range.end.col > 0
								? {line: range.end.line, col: range.end.col - 1}
								: {...range.end};
						}
					},
				};
			}
			case "d":
			case "x":
			case "<Del>":
				return operate("d");
			case "X":
			case "D":
				return operate("d", true);
			case "y":
				return operate("y");
			case "Y":
				return operate("y", true);
			case "c":
			case "s":
				return operate("c");
			case "C":
			case "S":
			case "R":
				return operate("c", true);
			case "~":
				return operate("g~");
			case "u":
				return operate("gu");
			case "U":
				return operate("gU");
			case ">":
			case "<":
				return {
					repeatable: true,
					run: () => {
						const range = this.visualRange();
						this.exitVisual();
						const [from, to] = range.linewise
							? [range.from, range.to]
							: [range.start.line, range.end.line];
						for (let i = 0; i < n; i++) {
							this.shiftLines(from, to, key === ">" ? 1 : -1);
						}
						this.cursor = {line: from, col: firstNonBlank(this.lines[from])};
					},
				};
			case "J":
			case "gJ":
				return {
					repeatable: true,
					run: () => {
						const range = this.visualRange();
						this.exitVisual();
						const [from, to] = range.linewise
							? [range.from, range.to]
							: [range.start.line, range.end.line];
						this.join(from, Math.max(2, to - from + 1), key === "J");
					},
				};
			case "r": {
				let ch = k.next();
				if (ch === "<Tab>") {
					ch = "\t";
				}
				if (!isChar(ch)) {
					return null;
				}
				return {
					repeatable: true,
					run: () => {
						const range = this.visualRange();
						this.exitVisual();
						this.mapRange(range, (text) => text.replace(/[^\n]/g, ch));
						this.cursor = range.linewise ? {line: range.from, col: 0} : {...range.start};
					},
				};
			}
			case "p":
			case "P":
				return {
					run: () => {
						const name = register ?? '"';
						const reg = this.getRegister(name);
						if (!reg) {
							this.error(`E353: Nothing in register ${name}`);
							return;
						}
						const range = this.visualRange();
						this.exitVisual();
						const replacedText = this.rangeText(range);
						this.deleteRange(range);
						if (range.linewise) {
							const text = reg.text;
							this.insertLines(range.from, text.split("\n"));
							this.cursor = {line: range.from, col: firstNonBlank(this.lines[range.from])};
						} else {
							const text = reg.linewise ? `\n${reg.text}\n` : reg.text;
							this.insertText(range.start, text);
							this.cursor = reg.linewise
								? {line: range.start.line + 1, col: 0}
								: {line: range.start.line, col: range.start.col + Math.max(0, text.length - 1)};
						}
						if (key === "p") {
							this.setRegister(undefined, replacedText, range.linewise, "delete");
						}
					},
				};
			case ":":
				return {
					run: () => {
						this.exitVisual();
						this.startCmdline(":", "'<,'>");
					},
				};
		}
		const scroll = this.parseScroll(key, count);
		if (scroll) {
			return scroll;
		}
		const motion = this.parseMotion(key, k);
		if (!motion) {
			return null;
		}
		return {run: () => this.moveBy(motion, count)};
	}

	private insertLines(at: number, lines: string[]): void {
		this.change();
		if (this.lines.length === 1 && this.lines[0] === "" && at === 0) {
			this.lines.splice(0, 1, ...lines);
			return;
		}
		this.lines.splice(at, 0, ...lines);
	}

	private startCmdline(type: ":" | "/" | "?", initial = ""): void {
		this.mode = "cmdline";
		this.cmdline = {type, text: initial, cursor: initial.length};
		this.cmdlineCount = undefined;
		this.historyIndex = this.history[type === ":" ? ":" : "/"].length;
		this.message = undefined;
	}

	private cmdlineKey(key: string): void {
		const cmd = this.cmdline;
		const history = this.history[cmd.type === ":" ? ":" : "/"];
		if (this.cmdlineRegister) {
			this.cmdlineRegister = false;
			const register = this.getRegister(key);
			if (register) {
				const text = register.text.split("\n")[0];
				cmd.text = cmd.text.slice(0, cmd.cursor) + text + cmd.text.slice(cmd.cursor);
				cmd.cursor += text.length;
			}
			return;
		}
		switch (key) {
			case "<Esc>":
			case "<C-c>":
				this.mode = "normal";
				return;
			case "<CR>":
			case "<C-m>":
			case "<C-j>": {
				this.mode = "normal";
				const text = cmd.text;
				if (text && history[history.length - 1] !== text) {
					history.push(text);
				}
				if (cmd.type === ":") {
					this.ex(text);
				} else {
					this.search(text, cmd.type === "/", this.cmdlineCount ?? 1);
				}
				this.want = displayCol(this.lines[this.cursor.line], this.cursor.col, this.options.tabstop);
				return;
			}
			case "<BS>":
			case "<C-h>":
				if (cmd.text === "") {
					this.mode = "normal";
					return;
				}
				if (cmd.cursor > 0) {
					cmd.text = cmd.text.slice(0, cmd.cursor - 1) + cmd.text.slice(cmd.cursor);
					cmd.cursor--;
				}
				return;
			case "<Del>":
				cmd.text = cmd.text.slice(0, cmd.cursor) + cmd.text.slice(cmd.cursor + 1);
				return;
			case "<Left>":
				cmd.cursor = Math.max(0, cmd.cursor - 1);
				return;
			case "<Right>":
				cmd.cursor = Math.min(cmd.text.length, cmd.cursor + 1);
				return;
			case "<Home>":
			case "<C-b>":
				cmd.cursor = 0;
				return;
			case "<End>":
			case "<C-e>":
				cmd.cursor = cmd.text.length;
				return;
			case "<C-u>":
				cmd.text = cmd.text.slice(cmd.cursor);
				cmd.cursor = 0;
				return;
			case "<C-w>": {
				let start = cmd.cursor;
				while (start > 0 && /\s/.test(cmd.text[start - 1])) start--;
				const cls = charClass(cmd.text[start - 1], false);
				while (start > 0 && charClass(cmd.text[start - 1], false) === cls && cls !== 0) start--;
				cmd.text = cmd.text.slice(0, start) + cmd.text.slice(cmd.cursor);
				cmd.cursor = start;
				return;
			}
			case "<C-r>":
				this.cmdlineRegister = true;
				return;
			case "<Up>":
			case "<Down>": {
				const index = this.historyIndex + (key === "<Up>" ? -1 : 1);
				if (index < 0 || index > history.length) {
					return;
				}
				this.historyIndex = index;
				cmd.text = history[index] ?? "";
				cmd.cursor = cmd.text.length;
				return;
			}
			case "<Tab>":
				return;
		}
		if (isChar(key)) {
			cmd.text = cmd.text.slice(0, cmd.cursor) + key + cmd.text.slice(cmd.cursor);
			cmd.cursor += key.length;
		}
	}

	private search(pattern: string, forward: boolean, count: number): void {
		if (pattern === "") {
			if (!this.lastSearch) {
				this.error("E35: No previous regular expression");
				return;
			}
			pattern = this.lastSearch.pattern;
		}
		this.lastSearch = {pattern, forward};
		if (this.treeFocused) {
			this.treeSearch(pattern, forward, count);
			return;
		}
		this.highlight = true;
		const to = this.findPattern(this.cursor, pattern, forward, count);
		if (to) {
			this.setJump();
			this.cursor = to;
			this.openFoldAtCursor = true;
		}
	}

	ex(input: string): void {
		const s = input.replace(/^[\s:]+/, "");
		if (!s) {
			return;
		}
		let i = 0;
		let invalid = false;
		const address = (): number | undefined => {
			let base: number | undefined;
			const ch = s[i];
			if (ch !== undefined && /\d/.test(ch)) {
				const digits = /^\d+/.exec(s.slice(i))![0];
				base = Number(digits) - 1;
				i += digits.length;
			} else if (ch === ".") {
				base = this.cursor.line;
				i++;
			} else if (ch === "$") {
				base = this.last;
				i++;
			} else if (ch === "'") {
				const mark = this.getMark(s[i + 1] ?? "");
				i += 2;
				if (!mark) {
					this.error("E20: Mark not set");
					invalid = true;
					return undefined;
				}
				base = mark.line;
			}
			while (s[i] === "+" || s[i] === "-") {
				const sign = s[i] === "+" ? 1 : -1;
				i++;
				const digits = /^\d+/.exec(s.slice(i))?.[0];
				if (digits) {
					i += digits.length;
				}
				base = (base ?? this.cursor.line) + sign * (digits ? Number(digits) : 1);
			}
			return base;
		};

		let range: [number, number] | undefined;
		if (s[0] === "%") {
			range = [0, this.last];
			i = 1;
		} else {
			const first = address();
			if (invalid) {
				return;
			}
			if (s[i] === "," || s[i] === ";") {
				i++;
				const second = address();
				if (invalid) {
					return;
				}
				range = [first ?? this.cursor.line, second ?? this.cursor.line];
			} else if (first !== undefined) {
				range = [first, first];
			}
		}
		if (range) {
			if (range[0] > range[1]) {
				range = [range[1], range[0]];
			}
			if (range[0] < -1 || range[1] > this.last) {
				this.error("E16: Invalid range");
				return;
			}
			range = [Math.max(0, range[0]), Math.max(0, range[1])];
		}

		const rest = s.slice(i);
		const nameMatch = /^(?:[a-zA-Z]+|[<>]+|&)/.exec(rest);
		const name = nameMatch?.[0] ?? "";
		let after = rest.slice(name.length);
		const bang = after.startsWith("!");
		if (bang) {
			after = after.slice(1);
		}
		let arg = after.trim();

		if (!name) {
			if (arg) {
				this.error(`E492: Not an editor command: ${s}`);
				return;
			}
			if (range) {
				this.setJump();
				this.cursor = {line: range[1], col: firstNonBlank(this.lines[range[1]])};
			}
			return;
		}

		const [from, to] = range ?? [this.cursor.line, this.cursor.line];
		if (/^[<>]+$/.test(name)) {
			this.shiftLines(from, to, (name[0] === ">" ? 1 : -1) * name.length);
			this.cursor = {line: to, col: firstNonBlank(this.lines[to])};
			return;
		}
		if (name === "&") {
			if (!this.lastSub) {
				this.error("E35: No previous regular expression");
				return;
			}
			this.substitute(from, to, this.lastSub.pattern, this.lastSub.replacement, arg);
			return;
		}

		// Dim's own commands are lower-case like the rest; the capitalised
		// spellings they had as plugins still work.
		const own = name.toLowerCase();
		if (own === "files") {
			this.findInTree(arg, false);
			return;
		}
		if (own === "grep" || own === "search") {
			this.openSearch(arg);
			return;
		}
		if ("terminal".startsWith(name) && name.length >= 3) {
			this.openTerminal(arg);
			return;
		}
		if (own === "git") {
			this.runGit(arg);
			return;
		}
		if (own === "agent") {
			this.askAgent(arg.trim(), range);
			return;
		}
		if (own === "agentstop") {
			if (this.agentBusy) {
				this.agentHandle?.cancel();
				this.info("Stopping the agent...");
			} else {
				this.info("The agent isn't working on anything");
			}
			return;
		}
		if (own === "refs" || own === "references") {
			this.findReferences(arg.trim());
			return;
		}
		if (own === "symbols") {
			this.showSymbols(arg);
			return;
		}
		if (own === "errors") {
			this.showDiagnostics(arg);
			return;
		}
		if (own === "buffers") {
			this.openBufferPicker(arg);
			return;
		}
		if (own === "review") {
			this.review(arg.trim());
			return;
		}
		if (own === "changes") {
			this.openChangedFiles(arg);
			return;
		}
		if (own === "rename") {
			this.renameSymbol(arg.trim());
			return;
		}
		if (own === "format") {
			this.formatLines(undefined);
			return;
		}
		if (/^tree(toggle|focus|close|cwd|refresh|find)?$/.test(own)) {
			this.treeCommand(own, arg);
			return;
		}
		if ("syntax".startsWith(name) && name.length >= 2) {
			if (arg === "off") {
				this.syntax = false;
			} else if (arg === "on" || arg === "enable" || arg === "") {
				this.syntax = true;
			} else {
				this.error(`E28: No such highlight group name: ${arg}`);
			}
			return;
		}
		if (this.treeFocused && /^(q|qu|qui|quit|clo|clos|close)$/.test(name)) {
			this.closeTree();
			return;
		}
		if (this.terminalFocused && /^(q|qu|qui|quit|clo|clos|close)$/.test(name)) {
			this.closeTerminal();
			return;
		}

		const command = COMMANDS.find(
			([full, min]) => name.length >= min && full.startsWith(name),
		)?.[0];
		if (command && FILE_COMMANDS.has(command) && !(command === "edit" && arg === "#")) {
			const expanded = this.expandFile(arg);
			if (expanded === undefined) {
				return;
			}
			arg = expanded;
		}
		switch (command) {
			case "write":
				this.write(arg, bang);
				return;
			case "update":
				if (this.modified) {
					this.write(arg, bang);
				}
				return;
			case "quit":
				this.quit(bang);
				return;
			case "qall":
			case "quitall": {
				const changed = this.changedBuffers()[0];
				if (changed && !bang) {
					const window = this.windows.find((each) => each.buffer === changed);
					if (window) {
						this.focusWindow(window.id);
					}
					this.error(`E162: No write since last change for buffer "${this.bufferName(changed)}"`);
					return;
				}
				this.host.quit();
				return;
			}
			case "wq":
			case "xit":
			case "exit":
				if ((command !== "wq" && !this.modified) || this.write(arg, bang)) {
					this.quit(bang);
				}
				return;
			case "wqall":
			case "xall":
				if (this.writeAll(bang)) {
					this.host.quit();
				}
				return;
			case "split":
			case "vsplit":
			case "new":
			case "vnew":
				this.split(command[0] === "v" ? "row" : "column", arg || undefined, command.endsWith("new"));
				return;
			case "only":
				this.onlyWindow(bang);
				return;
			case "resize":
			case "vertical": {
				const parts = command === "resize" ? ["resize", arg] : /^(\w+)\s*(.*)$/.exec(arg)?.slice(1) ?? [];
				if (!parts[0] || !"resize".startsWith(parts[0]) || parts[0].length < 3) {
					this.error(`E492: Not an editor command: ${s}`);
					return;
				}
				const axis = command === "resize" ? "height" : "width";
				const amount = /^([+-]?)(\d*)$/.exec(parts[1].trim());
				if (!amount) {
					this.error(`E475: Invalid argument: ${parts[1]}`);
					return;
				}
				const value = amount[2] ? Number(amount[2]) : undefined;
				const extra = axis === "height" ? 1 : 0;
				const now = this.windowSize(axis);
				const size = value === undefined
					? Infinity
					: amount[1] === "+" ? now + value : amount[1] === "-" ? now - value : value + extra;
				this.resizeCurrent(axis, size);
				return;
			}
			case "close":
				this.closeWindow(bang);
				return;
			case "edit":
				if (arg === "#") {
					const buffer = this.findBuffer(arg);
					if (buffer) {
						this.switchBuffer(buffer, bang);
					}
					return;
				}
				this.edit(arg, bang);
				return;
			case "ls":
				this.listBuffers();
				return;
			case "buffer": {
				const buffer = arg ? this.findBuffer(arg) : undefined;
				if (buffer) {
					this.switchBuffer(buffer, bang);
				}
				return;
			}
			case "bnext":
				this.stepBuffer(Number(arg) || 1, bang);
				return;
			case "bprevious":
			case "bNext":
				this.stepBuffer(-(Number(arg) || 1), bang);
				return;
			case "bfirst":
			case "brewind":
				this.switchBuffer(this.buffers[0], bang);
				return;
			case "blast":
				this.switchBuffer(this.buffers[this.buffers.length - 1], bang);
				return;
			case "bdelete":
				this.deleteBuffer(arg, bang);
				return;
			case "tabnew":
			case "tabedit":
				this.newTab(arg || undefined);
				return;
			case "tabclose":
				this.closeTab(bang);
				return;
			case "tabonly":
				this.onlyTab(bang);
				return;
			case "tabnext":
				if (arg) {
					this.goTab(Number(arg) - 1);
				} else {
					this.goTab(this.tabIndex + 1);
				}
				return;
			case "tabprevious":
			case "tabNext":
				this.goTab(this.tabIndex - (Number(arg) || 1));
				return;
			case "tabfirst":
			case "tabrewind":
				this.goTab(0);
				return;
			case "tablast":
				this.goTab(this.tabs.length - 1);
				return;
			case "tabmove":
				this.moveTab(arg);
				return;
			case "tabs":
				this.listTabs();
				return;
			case "set":
				this.set(arg);
				return;
			case "nohlsearch":
				this.highlight = false;
				return;
			case "substitute":
				this.parseSubstitute(from, to, rest.slice(name.length));
				return;
			case "delete":
			case "yank": {
				const parts = /^([a-zA-Z"_+*-])?\s*(\d+)?$/.exec(arg);
				if (!parts) {
					this.error(`E488: Trailing characters: ${arg}`);
					return;
				}
				const register = parts[1];
				const lines = parts[2] ? Number(parts[2]) : undefined;
				const start = lines ? to : from;
				const end = lines ? Math.min(this.last, to + lines - 1) : to;
				const r: Range = {linewise: true, from: start, to: end};
				if (command === "delete") {
					this.setRegister(register, this.rangeText(r), true, "delete");
					this.deleteRange(r);
					const line = Math.min(start, this.last);
					this.cursor = {line, col: firstNonBlank(this.lines[line])};
				} else {
					this.setRegister(register, this.rangeText(r), true, "yank");
				}
				return;
			}
			case "join":
				this.join(from, Math.max(2, to - from + 1), !bang);
				return;
			case "put": {
				const register = this.getRegister(arg || '"');
				if (!register) {
					this.error(`E353: Nothing in register ${arg || '"'}`);
					return;
				}
				this.insertLines(to + 1, register.text.split("\n"));
				const line = to + register.text.split("\n").length;
				this.cursor = {line, col: firstNonBlank(this.lines[line])};
				return;
			}
			case "retab": {
				const [start, end] = range ?? [0, this.last];
				this.retab(start, end, arg, bang);
				return;
			}
			case "undo":
				this.undo(1);
				return;
			case "redo":
				this.redo(1);
				return;
			case "fold":
				this.createFold(from, to);
				return;
			case "foldopen":
				this.foldRange(bang ? "zO" : "zo", from, to);
				return;
			case "foldclose":
				this.foldRange(bang ? "zC" : "zc", from, to);
				return;
		}
		this.error(`E492: Not an editor command: ${s}`);
	}

	private write(arg: string, bang: boolean): boolean {
		if (!arg && this.windowById(this.shown).buffer.agent) {
			this.error("E382: The agent's log isn't a file; :w {file} saves a copy");
			return false;
		}
		const path = arg || this.filename;
		if (!path) {
			this.error("E32: No file name");
			return false;
		}
		const isNew = !this.host.exists(path);
		if (arg && arg !== this.filename && !bang && !isNew) {
			this.error("E13: File exists (add ! to override)");
			return false;
		}
		const text = this.text();
		try {
			this.host.write(path, text);
		} catch (error) {
			this.error(`"${path}" E212: Can't open file for writing: ${(error as Error).message}`);
			return false;
		}
		if (!this.filename) {
			this.filename = path;
		}
		if (path === this.filename) {
			this.savedVersion = this.version;
		}
		this.info(`"${path}" ${isNew ? "[New] " : ""}${this.lines.length}L, ${byteLength(text)}B written`);
		if (path === this.filename) {
			this.refreshGit();
		}
		return true;
	}

	private edit(arg: string, bang: boolean): void {
		const path = arg || this.filename;
		if (!path) {
			this.error("E32: No file name");
			return;
		}
		if (this.host.isDirectory?.(path)) {
			this.openTree(path, true);
			return;
		}
		if (isImagePath(path) && this.host.imageData) {
			this.open(path);
			return;
		}
		if (this.modified && !bang && (path === this.filename || (!this.options.hidden && !this.bufferShared()))) {
			this.error("E37: No write since last change (add ! to override)");
			return;
		}
		this.open(path);
	}

	private runGit(arg: string): void {
		const {git} = this.host;
		if (!git) {
			this.error("Git isn't available here");
			return;
		}
		const args = arg.match(/'[^']*'|"[^"]*"|\S+/g)?.map((part) => part.replace(/^(['"])(.*)\1$/, "$2")) ?? ["status", "--short"];
		const {output, ok} = git.run(args);
		this.refreshGit();
		const text = output.replace(/\n+$/, "");
		if (!text) {
			this.info(ok ? `git ${args.join(" ")}: done` : `git ${args.join(" ")} failed`);
		} else if (!text.includes("\n")) {
			if (ok) {
				this.info(text);
			} else {
				this.error(text);
			}
		} else {
			this.popup = [/^@@ /m.test(text) ? "```diff" : "```", text, "```"].join("\n");
		}
	}

	private treeCommand(name: string, arg: string): void {
		switch (name) {
			case "tree":
				this.openTree(arg || this.cwd(), true);
				return;
			case "treetoggle":
				if (this.treeOpen) {
					this.closeTree();
				} else {
					this.openTree(arg || undefined);
				}
				return;
			case "treefocus":
				if (this.treeOpen) {
					this.focusPane("tree");
				} else {
					this.openTree();
				}
				return;
			case "treeclose":
				this.closeTree();
				return;
			case "treecwd":
				this.openTree(this.cwd());
				return;
			case "treerefresh":
				this.refreshGitStatus();
				this.tree?.refreshAll();
				this.takeTreeError();
				return;
			case "treefind": {
				if (!this.filename) {
					this.error("No file to find in the tree");
					return;
				}
				const path = resolve(this.cwd(), this.filename);
				this.openTree();
				if (this.tree && !this.tree.reveal(path)) {
					this.error(`${this.filename} isn't in the tree`);
				}
				return;
			}
		}
		this.error(`E492: Not an editor command: ${name}`);
	}

	private set(arg: string): void {
		const clipboard = /^(?:clipboard|cb)(\?|=(.*))?$/.exec(arg);
		if (clipboard) {
			if (clipboard[1] === undefined || clipboard[1] === "?") {
				this.info(`  clipboard=${this.clipboard}`);
			} else if (["", "unnamed", "unnamedplus"].includes(clipboard[2])) {
				this.clipboard = clipboard[2];
			} else {
				this.error(`E474: Invalid argument: ${arg} (Dim takes unnamedplus, unnamed, or nothing)`);
			}
			return;
		}
		const foldmethod = /^(?:foldmethod|fdm)(\?|=(.*))?$/.exec(arg);
		if (foldmethod) {
			if (foldmethod[1] === undefined || foldmethod[1] === "?") {
				this.info(`  foldmethod=${this.foldmethod}`);
			} else if (foldmethod[2] === "manual" || foldmethod[2] === "indent" || foldmethod[2] === "syntax") {
				this.setFoldmethod(foldmethod[2]);
			} else {
				this.error(`E474: Invalid argument: ${arg} (Dim folds by syntax, indent, or manual)`);
			}
			return;
		}
		const filetype = /^(?:filetype|ft)=(.*)$/.exec(arg);
		if (filetype) {
			if (filetype[1] && !FILETYPES.includes(filetype[1])) {
				this.error(`Dim has no syntax for "${filetype[1]}" (it knows ${FILETYPES.join(", ")})`);
				return;
			}
			this.filetype = filetype[1];
			return;
		}
		if (arg === "ft?" || arg === "filetype?" || arg === "ft" || arg === "filetype") {
			this.info(`  filetype=${this.filetype}`);
			return;
		}
		if (!arg) {
			const changed = Object.entries(this.options)
				.map(([key, value]) => (typeof value === "boolean" ? (value ? key : `no${key}`) : `${key}=${value}`))
				.join("  ");
			this.info(changed);
			return;
		}
		const shown: string[] = [];
		for (const item of arg.split(/\s+/)) {
			const match = /^(no|inv)?([a-z]+)(!|\?|&|[=:](.*))?$/.exec(item);
			const key = match && OPTION_NAMES[match[2]];
			if (!match || !key) {
				this.error(`E518: Unknown option: ${item}`);
				return;
			}
			const [, prefix, , suffix, value] = match;
			const current = this.options[key];
			if (typeof current === "boolean") {
				if (value !== undefined) {
					this.error(`E474: Invalid argument: ${item}`);
					return;
				}
				if (suffix === "?") {
					shown.push(current ? key : `no${key}`);
				} else if (prefix === "inv" || suffix === "!") {
					(this.options[key] as boolean) = !current;
				} else {
					(this.options[key] as boolean) = prefix !== "no";
				}
			} else {
				if (prefix) {
					this.error(`E474: Invalid argument: ${item}`);
					return;
				}
				if (value === undefined) {
					shown.push(`${key}=${current}`);
					continue;
				}
				const number = Number(value);
				if (value === "" || !Number.isInteger(number) || number < (key === "softtabstop" ? -1 : 0) || (key === "tabstop" && number === 0)) {
					this.error(`E521: Number required after =: ${item}`);
					return;
				}
				(this.options[key] as number) = number;
			}
		}
		this.foldOptionsChanged();
		if (shown.length) {
			this.info(shown.join("  "));
		}
	}

	foldStart(line: number): number {
		return this.folds.closedAt(line)?.from ?? line;
	}

	foldEnd(line: number): number {
		return this.folds.closedAt(line)?.to ?? line;
	}

	rowStart(line: number): number {
		const fold = this.folds.closedAt(line);
		return !fold || line === fold.from ? line : fold.from + 1;
	}

	rowEnd(line: number): number {
		const fold = this.folds.closedAt(line);
		return !fold || line === fold.from ? line : fold.to;
	}

	isFoldMarker(line: number): boolean {
		const fold = this.folds.closedAt(line);
		return fold !== undefined && line === fold.from + 1;
	}

	nextRow(line: number): number {
		return this.rowEnd(line) + 1;
	}

	moveRows(line: number, count: number): number {
		if (!this.folds.hasClosed) {
			return Math.max(0, Math.min(this.last, line + count));
		}
		let at = this.rowStart(Math.max(0, Math.min(this.last, line)));
		for (let i = 0; i < count && this.rowEnd(at) < this.last; i++) {
			at = this.nextRow(at);
		}
		for (let i = 0; i < -count && at > 0; i++) {
			at = this.rowStart(at - 1);
		}
		return at;
	}

	rowCount(from: number, to: number): number {
		if (!this.folds.hasClosed) {
			return to - from;
		}
		return from <= to
			? to - from - this.folds.hiddenBetween(from, to)
			: -(from - to - this.folds.hiddenBetween(to, from));
	}

	foldPreview(line: number): number {
		const fold = this.folds.closedAt(line);
		if (!fold) {
			return line;
		}
		for (let at = fold.from + 1; at <= fold.to; at++) {
			if (this.lines[at].trim()) {
				return at;
			}
		}
		return fold.from + 1;
	}

	foldText(line: number): string {
		const fold = this.folds.closedAt(line);
		if (!fold) {
			return "";
		}
		const count = fold.to - this.foldPreview(line);
		return count ? `··· ${count} more line${count === 1 ? "" : "s"}` : "";
	}

	foldIndent(line: number): number {
		const shown = this.lines[this.foldPreview(line)];
		return displayCol(shown, shown.length - shown.trimStart().length, this.options.tabstop);
	}

	markerColumn(): number {
		return Math.min(this.want, this.foldIndent(this.cursor.line));
	}

	private moveOnMarker(key: string, count: number): void {
		const indent = this.foldIndent(this.cursor.line);
		const at = Math.min(this.want, indent);
		this.keepWant = true;
		if (key === "0" || key === "<Home>") {
			this.want = 0;
		} else if (key === "^") {
			this.want = indent;
		} else if (key === "l" || key === "<Right>") {
			if (at < indent) {
				this.want = Math.min(indent, at + count);
			} else {
				const line = this.foldPreview(this.cursor.line);
				this.cursor = {line, col: firstNonBlank(this.lines[line])};
				this.openFoldAtCursor = true;
				this.keepWant = false;
			}
		} else {
			this.want = Math.max(0, at - count);
		}
	}

	private enterFold(): void {
		if (this.isFoldMarker(this.cursor.line)) {
			this.cursor = {line: this.foldPreview(this.cursor.line), col: this.cursor.col};
		}
	}

	private dropFolds(): void {
		this.folds.set([]);
		this.foldLines = undefined;
	}

	private ensureFolds(): void {
		if (this.foldLines) {
			this.syncFolds();
			return;
		}
		this.foldLines = this.lines.slice();
		this.foldsRevision = this.revisionCounter;
		if (this.foldmethod !== "manual") {
			this.computeFolds();
		}
	}

	private syntaxFolds(): Fold[] {
		if (this.foldmethod !== "syntax" || !this.syntax || !this.filetype) {
			return [];
		}
		this.parsed.setFiletype(this.filetype);
		this.parsed.update(this.lines, this.revisionCounter);
		const folds: Fold[] = this.parsed.foldRanges().map(({from, to, closer}) => ({from, to, depth: 0, closed: false, closer}));
		const scratch = new Folds();
		scratch.set(folds);
		return scratch.list;
	}

	private computeFolds(): void {
		const known = new Map(this.folds.list.map((fold) => [`${fold.from}:${fold.depth}`, fold.closed]));
		const syntax = this.syntaxFolds();
		const folds = syntax.length ? syntax : indentFolds(this.lines, this.options.shiftwidth, this.options.tabstop);
		for (const fold of folds) {
			fold.closed = known.get(`${fold.from}:${fold.depth}`) ?? fold.depth > this.options.foldlevel;
		}
		this.folds.set(folds);
	}

	private syncFolds(): void {
		if (!this.foldLines || this.foldsRevision === this.revisionCounter) {
			return;
		}
		this.foldsRevision = this.revisionCounter;
		const change = patchLines(this.foldLines, this.lines);
		if (!change) {
			return;
		}
		this.folds.shift(change);
		if (this.foldmethod !== "manual") {
			this.computeFolds();
		}
	}

	private settleFolds(): void {
		this.syncFolds();
		const insert = this.mode === "insert" || this.mode === "replace";
		if (insert || this.openFoldAtCursor) {
			if (this.folds.closedAt(this.cursor.line)) {
				this.enterFold();
				this.openChain(this.cursor.line);
			}
		} else {
			const line = this.rowStart(Math.max(0, Math.min(this.last, this.cursor.line)));
			if (line !== this.cursor.line) {
				this.cursor = {line, col: this.cursor.col};
			}
		}
		this.openFoldAtCursor = false;
		if (
			this.foldLines &&
			this.foldmethod !== "manual" &&
			this.options.foldlevel >= OPEN_ALL_LEVEL &&
			!this.folds.list.some((fold) => fold.closed)
		) {
			this.dropFolds();
		}
	}

	private openChain(line: number): void {
		for (const fold of this.folds.chain(line)) {
			fold.closed &&= line > fold.to;
		}
		this.folds.rebuild();
	}

	private setFoldmethod(method: "syntax" | "indent" | "manual"): void {
		if (method === this.foldmethod) {
			return;
		}
		this.foldmethod = method;
		if (method !== "manual") {
			this.dropFolds();
			this.foldOptionsChanged();
		}
	}

	private foldOptionsChanged(): void {
		const {foldenable, foldlevel} = this.options;
		const levelChanged = foldlevel !== this.lastFoldLevel;
		this.lastFoldLevel = foldlevel;
		if (this.folds.enabled !== foldenable) {
			this.folds.enabled = foldenable;
			this.folds.rebuild();
		}
		if (this.foldmethod !== "manual" && !this.foldLines && foldlevel < OPEN_ALL_LEVEL) {
			this.ensureFolds();
		} else if (this.foldmethod !== "manual" && this.foldLines) {
			this.computeFolds();
		}
		if (levelChanged && this.foldLines) {
			this.folds.applyLevel(foldlevel);
		}
		this.cursorToClosedFold();
	}

	private createFold(from: number, to: number): void {
		this.ensureFolds();
		this.foldmethod = "manual";
		if (to > from) {
			this.folds.add(from, to);
			this.setFoldEnable(true);
			this.cursorToClosedFold();
		}
	}

	private setFoldEnable(enabled: boolean): void {
		this.options.foldenable = enabled;
		if (this.folds.enabled !== enabled) {
			this.folds.enabled = enabled;
			this.folds.rebuild();
		}
	}

	private cursorToClosedFold(): void {
		const fold = this.folds.closedAt(this.cursor.line);
		if (fold && this.cursor.line > fold.from + 1) {
			this.cursor = {line: fold.from + 1, col: this.wantCol(fold.from + 1)};
		}
	}

	private foldRange(key: string, from: number, to: number): void {
		this.ensureFolds();
		const {folds} = this;
		const targets = new Set<Fold>();
		const each = (visit: (line: number) => void): void => {
			for (let line = from; line <= to; line = this.nextRow(line)) {
				visit(line);
			}
		};
		switch (key) {
			case "zo":
				each((line) => {
					const closed = folds.closedAt(line);
					if (closed) {
						targets.add(closed);
					}
				});
				if (!targets.size && !folds.overlapping(from, to).length) {
					this.error("E490: No fold found");
				}
				for (const fold of targets) {
					fold.closed = false;
				}
				break;
			case "zO":
				if (!folds.overlapping(from, to).length) {
					this.error("E490: No fold found");
				}
				for (const fold of folds.overlapping(from, to)) {
					fold.closed = false;
				}
				break;
			case "zc":
				each((line) => {
					const chain = folds.chain(line);
					const closed = folds.closedAt(line);
					const target = closed ? chain[chain.indexOf(closed) - 1] : chain[chain.length - 1];
					if (target) {
						targets.add(target);
					}
				});
				if (!targets.size && !folds.closedAt(from)) {
					this.error("E490: No fold found");
				}
				for (const fold of targets) {
					fold.closed = true;
				}
				this.setFoldEnable(true);
				break;
			case "zC":
				if (!folds.overlapping(from, to).length) {
					this.error("E490: No fold found");
				}
				for (const fold of folds.overlapping(from, to)) {
					fold.closed = true;
				}
				this.setFoldEnable(true);
				break;
			case "zd":
			case "zD":
				each((line) => {
					const chain = folds.chain(line);
					const closed = folds.closedAt(line);
					const target = key === "zD" ? chain[0] : closed ?? chain[chain.length - 1];
					if (target) {
						targets.add(target);
					}
				});
				if (!targets.size) {
					this.error("E490: No fold found");
					return;
				}
				this.foldmethod = "manual";
				folds.list = folds.list.filter((fold) => {
					if (targets.has(fold)) {
						return false;
					}
					return key === "zd" || ![...targets].some((target) => target.from <= fold.from && fold.to <= target.to);
				});
				break;
		}
		folds.rebuild();
		this.cursorToClosedFold();
	}

	private foldCommand(key: string, count: number): void {
		this.ensureFolds();
		this.runFoldCommand(key, count);
		this.cursorToClosedFold();
	}

	private runFoldCommand(key: string, count: number): void {
		const {folds, options} = this;
		const line = this.cursor.line;
		const setLevel = (level: number): void => {
			options.foldlevel = Math.max(0, level);
			this.lastFoldLevel = options.foldlevel;
			folds.applyLevel(options.foldlevel);
			this.setFoldEnable(true);
		};
		switch (key) {
			case "zo":
				this.enterFold();
				for (let i = 0; i < count; i++) {
					this.foldRange("zo", this.cursor.line, this.cursor.line);
				}
				return;
			case "zc":
				for (let i = 0; i < count; i++) {
					this.foldRange("zc", this.foldStart(this.cursor.line), this.foldStart(this.cursor.line));
				}
				return;
			case "zO":
			case "zC":
			case "zd":
			case "zD":
				this.foldRange(key, line, line);
				return;
			case "za":
				this.foldRange(folds.closedAt(line) ? "zo" : "zc", line, line);
				return;
			case "zA":
				this.foldRange(folds.closedAt(line) ? "zO" : "zC", line, line);
				return;
			case "zv":
				this.openChain(line);
				return;
			case "zx":
				folds.applyLevel(options.foldlevel);
				this.openChain(line);
				return;
			case "zX":
				folds.applyLevel(options.foldlevel);
				return;
			case "zm":
				setLevel(Math.min(options.foldlevel, folds.deepest) - count);
				return;
			case "zM":
				setLevel(0);
				return;
			case "zr":
				setLevel(Math.min(folds.deepest, options.foldlevel + count));
				return;
			case "zR":
				setLevel(OPEN_ALL_LEVEL);
				return;
			case "zn":
				this.setFoldEnable(false);
				return;
			case "zN":
				this.setFoldEnable(true);
				return;
			case "zi":
				this.setFoldEnable(!options.foldenable);
				return;
			case "zE":
				this.foldmethod = "manual";
				folds.set([]);
				return;
		}
	}

	private parseSubstitute(from: number, to: number, text: string): void {
		text = text.trimStart();
		if (text === "" || /^[&cegiInp#lr]*$/.test(text)) {
			if (!this.lastSub) {
				this.error("E35: No previous regular expression");
				return;
			}
			this.substitute(from, to, this.lastSub.pattern, this.lastSub.replacement, text.replace(/^&/, ""));
			return;
		}
		const delimiter = text[0];
		if (/[\w\s\\"|]/.test(delimiter)) {
			this.error("E146: Regular expressions can't be delimited by letters");
			return;
		}
		const parts: string[] = [];
		let current = "";
		let flags = "";
		let i = 1;
		for (; i < text.length; i++) {
			const ch = text[i];
			if (ch === "\\" && text[i + 1] === delimiter) {
				current += delimiter;
				i++;
			} else if (ch === "\\" && i + 1 < text.length) {
				current += ch + text[i + 1];
				i++;
			} else if (ch === delimiter) {
				parts.push(current);
				current = "";
				if (parts.length === 2) {
					flags = text.slice(i + 1).trim();
					break;
				}
			} else {
				current += ch;
			}
		}
		if (parts.length < 2) {
			parts.push(current);
		}
		let pattern = parts[0];
		if (pattern === "") {
			if (!this.lastSearch) {
				this.error("E35: No previous regular expression");
				return;
			}
			pattern = this.lastSearch.pattern;
		}
		this.substitute(from, to, pattern, parts[1] ?? "", flags);
	}

	private substitute(from: number, to: number, pattern: string, replacement: string, flags: string): void {
		const global = flags.includes("g");
		let source = pattern;
		if (flags.includes("i")) {
			source += "\\c";
		} else if (flags.includes("I")) {
			source += "\\C";
		}
		let regexp: RegExp;
		try {
			regexp = vimToRegExp(source, this.options, global);
		} catch {
			this.error(`E383: Invalid search string: ${pattern}`);
			return;
		}
		this.lastSearch = {pattern, forward: true};
		this.lastSub = {pattern, replacement};
		this.highlight = true;
		const expand = (match: string, groups: Array<string | undefined>): string => {
			let out = "";
			for (let i = 0; i < replacement.length; i++) {
				const ch = replacement[i];
				if (ch === "\\" && i + 1 < replacement.length) {
					const next = replacement[++i];
					if (/\d/.test(next)) {
						out += next === "0" ? match : (groups[Number(next) - 1] ?? "");
					} else if (next === "r" || next === "n") {
						out += "\n";
					} else if (next === "t") {
						out += "\t";
					} else {
						out += next;
					}
				} else if (ch === "&") {
					out += match;
				} else {
					out += ch;
				}
			}
			return out;
		};
		let total = 0;
		let changedLines = 0;
		let lastChanged = -1;
		const result: string[] = [];
		for (let line = from; line <= to; line++) {
			let count = 0;
			const replaced = this.lines[line].replace(regexp, (match: string, ...args: unknown[]) => {
				count++;
				const offset = args.findIndex((arg) => typeof arg === "number");
				return expand(match, args.slice(0, offset) as Array<string | undefined>);
			});
			if (count) {
				total += count;
				changedLines++;
			}
			const split = replaced.split("\n");
			result.push(...split);
			if (count) {
				lastChanged = result.length - split.length;
			}
		}
		if (!total) {
			this.error(`E486: Pattern not found: ${pattern}`);
			return;
		}
		this.change();
		this.lines.splice(from, to - from + 1, ...result);
		const line = from + lastChanged;
		this.cursor = {line, col: firstNonBlank(this.lines[line])};
		if (total > 2) {
			this.info(`${total} substitution${total === 1 ? "" : "s"} on ${changedLines} line${changedLines === 1 ? "" : "s"}`);
		}
	}
}

export function isImagePath(path: string): boolean {
	return /\.(png|jpe?g|gif|bmp)$/i.test(path);
}

function samePlace(place: {anchor: Pos; cursor: Pos}, anchor: Pos, cursor: Pos): boolean {
	return place.anchor.line === anchor.line && place.anchor.col === anchor.col &&
		place.cursor.line === cursor.line && place.cursor.col === cursor.col;
}

function byteLength(text: string): number {
	return new TextEncoder().encode(text).length;
}
