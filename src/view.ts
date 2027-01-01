import type {TermDOM} from "@b9g/termdom";

import {type Editor, isImagePath, type WindowRect} from "./editor.ts";
import * as Folding from "./folding.ts";
import * as Follow from "./follow.ts";
import {hintPrefix, HINTS} from "./hints.ts";
import * as Language from "./language.ts";
import * as Motion from "./motion.ts";
import type {Picker, PickerItem} from "./picker.ts";
import * as Plugging from "./plugging.ts";
import * as Screen from "./screen.ts";
import * as Sidebar from "./sidebar.ts";
import {detectFiletype, GROUPS, Syntax} from "./syntax.ts";
import * as Tabs from "./tabs.ts";
import {charWidth, colFromDisplay, displayCol, type ScreenRow} from "./text.ts";
import * as Visual from "./visual.ts";
import * as Windows from "./windows.ts";

const TREE_WIDTH = 31;
const HINT_DELAY = 400;
// How often what moves is drawn, in milliseconds.
const FRAME = 16;
const PICKER_WIDTH = 60;
const TERMINAL_SHARE = 0.4;
const MAP_WIDTH = 10;
const MIN_MAP_PANE = 50;
const MIN_EDIT_WIDTH = 20;
const RULER_WIDTH = 18;
const SHOWCMD_WIDTH = 11;

const STYLE = `
	html, body { margin: 0; padding: 0; }
	.dim {
		display: flex; flex-direction: column; height: 100vh; overflow: hidden;
		outline: none; caret-shape: block;
	}
	.dim.insert, .dim.cmdline { caret-shape: bar; }
	.dim.replace { caret-shape: underscore; }
	.main { flex: 1; display: flex; flex-direction: row; overflow: hidden; }
	.pane { display: flex; flex-direction: column; overflow: hidden; }
	.pane.edit { flex: 1; }
	.pane.term { flex: none; }
	.pane.term embed { flex: 1; min-height: 0; width: 100%; }
	.divider { flex: none; width: 1ch; border-left: 1px solid #585858; }
	.windows > .divider { position: absolute; }
	.rows { flex: 1; overflow: hidden; }
	.row { white-space: pre; height: 1lh; overflow: hidden; }
	.row.folded { font-weight: lighter; }
	.row.bar { background-color: #1c2b41; color: #8b949e; }
	.row.cursorline { background-color: #303030; }
	/* What came in from outside Dim flashes, settles to a glow, and fades;
	   what undo and redo changed does the same in blue. */
	.row.flash { background-color: #a8821c; }
	.row.arrived { background-color: #5c4a12; transition: background-color 0.15s ease-out; }
	.row.undone.flash { background-color: #3f73b8; }
	.row.undone.arrived { background-color: #1d3557; }
	::highlight(dim-column) { background-color: #5f0000; }
	.count { font-weight: lighter; color: #808080; }
	.eob { color: #5f87ff; }
	.nr { color: #808080; }
	.nr-add { color: #5f9f5f; }
	.nr-change { color: #a08a3c; }
	.nr.current { color: CanvasText; font-weight: bold; }
	.status {
		display: flex; white-space: pre; height: 1lh; overflow: hidden;
		background-color: #303030; color: #9e9e9e;
	}
	.status.current { font-weight: bold; color: CanvasText; }
	.status .name { flex: 1; overflow: hidden; }
	.status .ruler { width: 18ch; display: flex; }
	.cmd { display: flex; white-space: pre; height: 1lh; overflow: hidden; }
	.cmd .left { flex: 1; overflow: hidden; }
	.cmd .showcmd { width: 11ch; overflow: hidden; }
	.cmd .ruler { width: 18ch; display: flex; }
	.ruler .position { flex: 1; }
	.mode { font-weight: bold; }
	.error { background-color: #d70000; color: white; }
	.note-error { color: #ff5f5f; }
	.note-warning { color: #d7af00; }
	.sign-add { color: #5faf5f; }
	.sign-change { color: #d7af00; }
	.sign-delete, .sign-delete-above { color: #ff5f5f; }
	.row.ghost { background-color: #3a1d1f; }
	.status .branch, .cmd .branch { padding-right: 2ch; }
	.cmd .branch { color: #808080; }
	.hints {
		position: absolute; bottom: 1lh; right: 1ch; z-index: 1;
		border: 1px solid #585858; background-color: Canvas; white-space: pre; padding: 0 1ch;
	}
	.hints .key { color: #d7af00; font-weight: bold; }
	.popup {
		position: absolute; z-index: 1; max-width: 72ch; max-height: 60vh; overflow: hidden;
		border: 1px solid #585858; background-color: Canvas; padding: 0 1ch;
	}
	.popup.listed {
		width: 100%; max-width: none; box-sizing: border-box; border-width: 1px 0 0;
		padding: 0;
	}
	.intro-area {
		position: absolute; top: 0; left: 0; width: 100%; height: 100%;
		display: flex; align-items: center; justify-content: center;
	}
	.intro {
		display: flex; flex-direction: column; align-items: center; white-space: pre;
		padding: 1lh 3ch; color: white;
		background: linear-gradient(to bottom left, #a88400, black);
	}
	.intro .title { text-align: center; margin-bottom: 1lh; }
	.popup .block { white-space: break-spaces; overflow-wrap: anywhere; min-height: 1lh; }
	.popup .heading { font-weight: bold; }
	.picker { flex: 1; min-height: 0; display: flex; flex-direction: column; }
	.pane.tree > .prompt { flex: none; white-space: pre; overflow: hidden; border-bottom: 1px solid #585858; }
	.picker .prompt { flex: none; white-space: pre; overflow: hidden; border-bottom: 1px solid #585858; }
	.picker .list { flex: 1; min-height: 0; overflow: hidden; }
	.tabline { flex: none; height: 1lh; display: flex; white-space: pre; overflow: hidden; background-color: #262626; }
	.tabline .tabs { flex: 1; min-width: 0; display: flex; overflow: hidden; }
	.tabline .branch { padding-right: 2ch; }
	.tabline .ruler { width: 18ch; display: flex; }
	.tabline .tab { font-weight: lighter; }
	.tabline .tab.current { font-weight: normal; background-color: Canvas; }
	.windows { flex: 1; min-height: 0; display: flex; position: relative; overflow: hidden; }
	.window { position: absolute; display: flex; flex-direction: column; overflow: hidden; }
	.edit-body { flex: 1; min-height: 0; display: flex; position: relative; overflow: hidden; }
	.edit-body .rows { min-width: 0; }
	.pictures { position: absolute; top: 0; left: 0; bottom: 0; overflow: hidden; pointer-events: none; }
	.pictures img { position: absolute; object-fit: contain; object-position: left top; }
	.minimap { flex: none; width: 10ch; }
	.context {
		position: absolute; top: 0; left: 0; z-index: 1;
		background-color: #262626; font-weight: lighter;
	}
	.context .ctx { white-space: pre; height: 1lh; overflow: hidden; }
	.preview { flex: 1; min-height: 0; overflow: hidden; }
	.preview .item { white-space: pre; height: 1lh; overflow: hidden; }
	.shown-image { flex: 1; min-height: 0; min-width: 0; width: 100%; object-fit: contain; }
	.pane.tree .row:hover, .picker .item:hover { background-color: #303030; }
	.picker .item { white-space: pre; height: 1lh; overflow: hidden; }
	.picker .item.selected { background-color: Highlight; color: HighlightText; }

	::highlight(dim-visual) { background-color: Highlight; color: HighlightText; }
	::highlight(dim-search) { background-color: #d7af00; color: black; }
	::highlight(dim-special) { color: #5f87ff; }
	::highlight(dim-whitespace) { color: #5f87ff; }
	::highlight(dim-cursorline) { text-decoration-line: underline; }
	::highlight(dim-directory) { color: #5f87ff; }
	::highlight(dim-treeroot) { color: #d7af00; font-weight: bold; }
	::highlight(dim-fold) { color: #808080; }
	::highlight(dim-collapsed) { color: #af87ff; }
	::highlight(dim-lane-0) { color: #5f87ff; }
	::highlight(dim-lane-1) { color: #af87ff; }
	::highlight(dim-lane-2) { color: #d7af00; }
	::highlight(dim-lane-3) { color: #ff87d7; }
	::highlight(dim-lane-4) { color: #8cf8f7; }
	::highlight(dim-lane-5) { color: #ff875f; }
	::highlight(dim-match) { color: #d7af00; font-weight: bold; }
	::highlight(dim-note-error) { color: #ff5f5f; text-decoration-line: underline; text-decoration-style: wavy; }
	::highlight(dim-note-warning) { color: #d7af00; text-decoration-line: underline; text-decoration-style: wavy; }
	::highlight(dim-note-info) { text-decoration-line: underline; text-decoration-style: dotted; }
	::highlight(dim-bold) { font-weight: bold; }
	::highlight(dim-faint) { font-weight: lighter; }
	::highlight(dim-code) { color: #87afd7; }
	::highlight(dim-target) { background-color: #303030; }
	::highlight(dim-git-new) { color: #5faf5f; }
	::highlight(dim-git-changed) { color: #d7af00; }
	::highlight(dim-diff-add) { color: #5faf5f; }
	::highlight(dim-diff-delete) { color: #9c575d; }
	::highlight(dim-diff-added) { background-color: #1f4a25; }
	::highlight(dim-diff-removed) { background-color: #7a2d33; }

	/* Neovim's own colours: its default scheme, dark and light. Numbers
	   and the like are left as plain text there, and here. Strings are
	   its magenta, not its green: green is for what was added and red for
	   what was taken away, and for nothing else but errors. */
	::highlight(dim-comment) { color: #fce094; }
	::highlight(dim-string) { color: #ffcaff; }
	::highlight(dim-special-syntax) { color: #8cf8f7; }
	::highlight(dim-identifier) { color: #8cf8f7; }
	::highlight(dim-statement) { font-weight: bold; }
	::highlight(dim-preproc) { color: #8cf8f7; }
	::highlight(dim-type) { color: #a6dbff; }
	::highlight(dim-title) { font-weight: bold; }
	::highlight(dim-underlined) { color: #a6dbff; text-decoration-line: underline; }
	::highlight(dim-error) { background-color: #d70000; color: white; }
	::highlight(dim-strong) { font-weight: bold; }
	::highlight(dim-emphasis) { font-style: italic; }

	@media (prefers-color-scheme: light) {
		::highlight(dim-comment) { color: #6b5300; }
		::highlight(dim-string) { color: #470045; }
		::highlight(dim-special-syntax) { color: #007373; }
		::highlight(dim-identifier) { color: #007373; }
		::highlight(dim-preproc) { color: #007373; }
		::highlight(dim-type) { color: #004c73; }
		::highlight(dim-underlined) { color: #004c73; }
		::highlight(dim-directory) { color: #005fd7; }
		::highlight(dim-treeroot) { color: #875f00; }
		::highlight(dim-fold) { color: #6c6c6c; }
		::highlight(dim-collapsed) { color: #8700d7; }
		::highlight(dim-lane-0) { color: #005fd7; }
		::highlight(dim-lane-1) { color: #8700d7; }
		::highlight(dim-lane-2) { color: #875f00; }
		::highlight(dim-lane-3) { color: #af005f; }
		::highlight(dim-lane-4) { color: #007373; }
		::highlight(dim-lane-5) { color: #af5f00; }
		::highlight(dim-match) { color: #875f00; }
		::highlight(dim-note-error) { color: #d70000; }
		::highlight(dim-note-warning) { color: #875f00; }
		::highlight(dim-code) { color: #005f87; }
		.nr-add { color: #3f8f3f; }
		.nr-change { color: #8f7a2f; }
		.note-error { color: #d70000; }
		.status { background-color: #e4e4e4; color: #6c6c6c; }
		.note-warning { color: #875f00; }
		.sign-add { color: #008700; }
		.sign-change { color: #875f00; }
		.sign-delete, .sign-delete-above { color: #d70000; }
		.row.ghost { background-color: #ffe4e4; }
		.row.cursorline { background-color: #e4e4e4; }
		.row.flash { background-color: #ffcf4d; }
		.row.arrived { background-color: #ffe9a8; }
		.row.undone.flash { background-color: #8fbfff; }
		.row.undone.arrived { background-color: #d8e8ff; }
		.row.bar { background-color: #ddf4ff; color: #57606a; }
		::highlight(dim-column) { background-color: #ffd7d7; }
		::highlight(dim-git-new) { color: #008700; }
		::highlight(dim-git-changed) { color: #875f00; }
		::highlight(dim-diff-add) { color: #008700; }
		::highlight(dim-diff-delete) { color: #b04a50; }
		::highlight(dim-diff-added) { background-color: #b8e6b8; }
		::highlight(dim-diff-removed) { background-color: #ffb0b0; }
		.hints .key { color: #875f00; }
		.context { background-color: #eeeeee; }
		.pane.tree .row:hover, .picker .item:hover { background-color: #e4e4e4; }
		::highlight(dim-target) { background-color: #e4e4e4; }
		::highlight(dim-special) { color: #005fd7; }
		::highlight(dim-whitespace) { color: #005fd7; }
		.eob { color: #005fd7; }
		.nr.current { color: CanvasText; }
	}
`;

const NAMED: Record<string, string> = {
	Escape: "Esc",
	Enter: "CR",
	Backspace: "BS",
	Tab: "Tab",
	Delete: "Del",
	Insert: "Insert",
	ArrowLeft: "Left",
	ArrowRight: "Right",
	ArrowUp: "Up",
	ArrowDown: "Down",
	Home: "Home",
	End: "End",
	PageUp: "PageUp",
	PageDown: "PageDown",
};

export function toVimKey(event: KeyboardEvent): string | undefined {
	const {key, ctrlKey, altKey, metaKey, shiftKey} = event;
	let name: string;
	let named = false;
	if (key in NAMED) {
		name = NAMED[key];
		named = true;
		if (
			!altKey &&
			!metaKey &&
			(name === "CR"
				? !(ctrlKey && shiftKey)
				: (name === "BS" || name === "Esc") && !ctrlKey)
		) {
			return `<${name}>`;
		}
	} else if (/^F\d+$/.test(key)) {
		name = key;
		named = true;
	} else if ([...key].length === 1) {
		if (ctrlKey) {
			name = key === " " ? "Space" : key.toLowerCase();
		} else if (altKey || metaKey) {
			name = key;
		} else {
			return key;
		}
	} else {
		return undefined;
	}
	let modifiers = "";
	if (ctrlKey) {
		modifiers += "C-";
	}
	if (altKey || metaKey) {
		modifiers += "M-";
	}
	if (shiftKey && named) {
		modifiers += "S-";
	}
	return `<${modifiers}${name}>`;
}

// The US keys by where they are, as KeyboardEvent.code names them, then
// with Shift.
const US_CODES: Record<string, [string, string]> = {
	Backquote: ["`", "~"],
	Minus: ["-", "_"],
	Equal: ["=", "+"],
	BracketLeft: ["[", "{"],
	BracketRight: ["]", "}"],
	Backslash: ["\\", "|"],
	Semicolon: [";", ":"],
	Quote: ["'", "\""],
	Comma: [",", "<"],
	Period: [".", ">"],
	Slash: ["/", "?"],
};
const US_DIGITS = ")!@#$%^&*(";

// A key whose character isn't on a US keyboard, as the key in its place
// there, when the terminal says where it is: with a Russian layout, the
// key that types о is j.
export function toUsKey(event: KeyboardEvent): string | undefined {
	const {key, code, ctrlKey, altKey, metaKey, shiftKey} = event;
	if ([...key].length !== 1 || key <= "~") {
		return undefined;
	}
	const letter = /^Key([A-Z])$/.exec(code)?.[1];
	const digit = /^Digit(\d)$/.exec(code)?.[1];
	const us = letter
		? shiftKey ? letter : letter.toLowerCase()
		: digit
		? shiftKey ? US_DIGITS[Number(digit)] : digit
		: US_CODES[code]?.[shiftKey ? 1 : 0];
	return us === undefined
		? undefined
		: toVimKey({key: us, ctrlKey, altKey, metaKey, shiftKey} as KeyboardEvent);
}

const INTRO = ["dim - batteries included vim 🔦", "", "version 0.0.0"];
const INTRO_KEYS = [
	"type  :q<Enter>         to exit",
	"type  :e file<Enter>    to open a file",
	"type  :tree<Enter>      to browse files",
];
// The page a Dim in a Dim's terminal starts on.
const NESTED = [
	"Hello. You are about to nest dim 🪆",
	"",
	"This will break your brain.",
];
const NESTED_KEYS = [
	"type  :q<Enter>   to go back to the Dim you're in",
	"type  <Enter>     to start this one anyway",
];

type Mark = [name: string, start: number, end: number];

interface Label {
	text: string;
	className: string;
	sign: string;
	signClass: string;
}

interface RowText {
	text: Text;
	offsets: number[];
	columns: number;
}

interface Segment {
	element: HTMLElement;
	row: RowText;
	from: number;
	to: number;
	last: boolean;
}

// With a signal, the view can be taken down again, for a newer one to
// be mounted in its place when the code is reloaded.
export function mountView(
	term: TermDOM,
	editor: Editor,
	signal?: AbortSignal,
): () => void {
	const {document, window} = term;
	const {CSS, Highlight, StaticRange} = window;
	const on = <K extends keyof DocumentEventMap>(
		type: K,
		handler: (event: DocumentEventMap[K]) => void,
	): void => document.addEventListener(type, handler, {signal});

	const style = document.createElement("style");
	style.textContent = STYLE;
	document.head.append(style);
	signal?.addEventListener("abort", () => style.remove());

	const highlights = new Map<string, Highlight>();
	const highlight = (name: string, priority = 0): Highlight => {
		let value = highlights.get(name);
		if (!value) {
			value = new Highlight();
			value.priority = priority;
			highlights.set(name, value);
			CSS.highlights.set(`dim-${name}`, value);
		}
		return value;
	};
	for (const group of GROUPS) {
		highlight(group === "special" ? "special-syntax" : group, 0);
	}
	highlight("special", 1);
	highlight("whitespace", 1);
	highlight("directory", 1);
	highlight("treeroot", 1);
	highlight("fold", 1);
	highlight("collapsed", 1);
	for (let lane = 0; lane < 6; lane++) {
		highlight(`lane-${lane}`, 1);
	}
	highlight("cursorline", 2);
	highlight("search", 3);
	highlight("visual", 4);
	highlight("target", 0);
	highlight("column", 0);
	highlight("match", 5);
	highlight("note-info", 2);
	highlight("note-warning", 2);
	highlight("note-error", 2);
	highlight("bold", 1);
	highlight("faint", 1);
	highlight("code", 0);
	highlight("git-new", 2);
	highlight("git-changed", 2);
	highlight("diff-add", 1);
	highlight("diff-delete", 1);
	highlight("diff-added", 1);
	highlight("diff-removed", 1);

	const element = (
		tag: string,
		className: string,
		...children: Node[]
	): HTMLElement => {
		const node = document.createElement(tag);
		node.className = className;
		node.append(...children);
		return node;
	};
	const setText = (node: HTMLElement, value: string): void => {
		const text = node.firstChild;
		if (text instanceof window.Text && text === node.lastChild) {
			if (text.data !== value) {
				text.data = value;
			}
		} else if (node.textContent !== value) {
			node.textContent = value;
		}
	};
	const setClass = (node: HTMLElement, value: string): void => {
		if (node.className !== value) {
			node.className = value;
		}
	};
	const setStyle = (node: HTMLElement, name: string, value: string): void => {
		if (node.style.getPropertyValue(name) !== value) {
			node.style.setProperty(name, value);
		}
	};
	const span = (text: string, className: string): HTMLElement | Text => {
		if (!className) {
			return document.createTextNode(text);
		}
		const node = document.createElement("span");
		node.className = className;
		node.textContent = text;
		return node;
	};

	const treeQuery = element("div", "prompt");
	const treeRows = element("div", "rows");
	const treeStatus = element("div", "status");
	const pickerQuery = element("div", "prompt");
	const pickerList = element("div", "list");
	const pickerBox = element("div", "picker", pickerQuery, pickerList);
	const treePane = element(
		"div",
		"pane tree",
		treeQuery,
		treeRows,
		pickerBox,
		treeStatus,
	);
	const pickerPreview = element("div", "preview");
	const shownImage = document.createElement("img");
	shownImage.className = "shown-image";
	const coverName = element("span", "name");
	const coverStatus = element("div", "status", coverName);
	const introTitle = element(
		"div",
		"title",
		document.createTextNode(INTRO.join("\n")),
	);
	const introKeys = element(
		"div",
		"",
		document.createTextNode(INTRO_KEYS.join("\n")),
	);
	const introArea = element(
		"div",
		"intro-area",
		element("div", "intro", introTitle, introKeys),
	);
	setStyle(introArea, "display", "none");
	const windowArea = element(
		"div",
		"windows",
		pickerPreview,
		shownImage,
		introArea,
	);
	const termStatus = element("div", "status");
	const termPane = element("div", "pane term", termStatus);
	setStyle(termPane, "display", "none");
	// The tab line, which is also the file line of a tab with one pane:
	// the tab in hand names the file, and what else its line would say
	// is at the right.
	const tabList = element("span", "tabs");
	const tabBranch = element("span", "branch");
	const tabPosition = element("span", "position");
	const tabPercent = element("span", "");
	const tabRuler = element("span", "ruler", tabPosition, tabPercent);
	const tabLine = element("div", "tabline", tabList, tabBranch, tabRuler);
	const editPane = element(
		"div",
		"pane edit",
		tabLine,
		coverStatus,
		windowArea,
		termPane,
	);
	const sideDivider = element("div", "divider");
	const main = element("div", "main", treePane, sideDivider, editPane);
	const left = element("span", "left");
	const showcmd = element("span", "showcmd");
	const cmd = element("div", "cmd", left, showcmd);
	const root = element("div", "dim", main, cmd);
	root.style.setProperty("position", "relative");
	setStyle(pickerBox, "display", "none");
	setStyle(pickerPreview, "display", "none");
	setStyle(shownImage, "display", "none");
	const hintBox = element("div", "hints");
	const popupBox = element("div", "popup");
	setStyle(hintBox, "display", "none");
	setStyle(popupBox, "display", "none");
	root.append(hintBox, popupBox);
	root.spellcheck = false;
	root.contentEditable = "true";
	// A program still running under an earlier view is moved into this
	// one, since taking its element out of the page would end it.
	const running = document.querySelector<HTMLElement>("embed");
	const earlier = [...document.body.childNodes];
	document.body.append(root);
	if (running) {
		termPane.append(running);
	}
	for (const node of earlier) {
		node.remove();
	}

	let caret: {node: Node; offset: number} | undefined;
	const rowMarks = new Map<
		HTMLElement,
		{node: Text; key: string; ranges: Array<[Highlight, StaticRange]>}
	>();
	let sidebarWidth = TREE_WIDTH;
	let treeTextWidth = TREE_WIDTH - 1;
	let drag: ((event: MouseEvent) => void) | undefined;
	let areaHeight = 0;
	let areaTop = 0;
	let tabsKey: string | undefined;
	// Whether the tab line stands in for the one pane's file line, and
	// what that line would have named.
	let merged = false;
	let mergedName = "";
	let pickerFirst = 0;
	let leftKey: string | undefined;

	function fillRows(
		container: HTMLElement,
		rows: HTMLElement[],
		count: number,
	): HTMLElement[] {
		while (rows.length < count) {
			const row = element("div", "row");
			container.append(row);
			rows.push(row);
		}
		for (const row of rows.splice(count)) {
			setMarks(row, undefined, []);
			row.remove();
		}
		return rows;
	}

	interface Pane {
		id: number;
		box: HTMLElement;
		divider: HTMLElement;
		body: HTMLElement;
		rows: HTMLElement;
		rowElements: HTMLElement[];
		// The images under lines of Markdown, over the rows they take.
		pictures: HTMLElement;
		rowState: WeakMap<HTMLElement, {key: string; row: RowText | undefined}>;
		screen: ScreenRow[];
		rowKeys: string[];
		context: HTMLElement;
		contextKey: string;
		minimap: HTMLCanvasElement;
		mapKey: string;
		status: HTMLElement;
		name: HTMLElement;
		position: HTMLElement;
		percent: HTMLElement;
		branch: HTMLElement;
		rect: WindowRect;
		height: number;
	}

	function press(
		target: HTMLElement,
		handler: (event: MouseEvent) => void,
	): void {
		target.addEventListener("mousedown", (event) => {
			if (editor.ui.picker && !pickerBox.contains(event.target as Node)) {
				return;
			}
			handler(event);
			render();
		});
	}

	// The pane being drawn or acted on.
	let pane: Pane;

	function makePane(id: number): Pane {
		const rows = element("div", "rows");
		const name = element("span", "name");
		const position = element("span", "position");
		const percent = element("span", "");
		const branch = element("span", "branch");
		const status = element(
			"div",
			"status",
			name,
			branch,
			element("span", "ruler", position, percent),
		);
		const context = element("div", "context");
		setStyle(context, "display", "none");
		const minimap = document.createElement("canvas");
		minimap.className = "minimap";
		setStyle(minimap, "display", "none");
		const pictures = element("div", "pictures");
		const body = element("div", "edit-body", rows, pictures, minimap, context);
		const box = element("div", "window", status, body);
		const divider = element("div", "divider");
		windowArea.append(box, divider);
		const made: Pane = {
			id,
			box,
			divider,
			body,
			rows,
			rowElements: [],
			pictures,
			rowState: new WeakMap(),
			screen: [],
			rowKeys: [],
			context,
			contextKey: "",
			minimap,
			mapKey: "",
			status,
			name,
			position,
			percent,
			branch,
			rect: {id, x: 0, y: 0, width: 1, height: 1},
			height: 1,
		};
		const focus = (): void => {
			if (id !== editor.layout.current || editor.layout.focus !== "editor") {
				Windows.focusWindow(editor, id);
			}
			pane = made;
		};
		press(divider, () => {
			drag = (event) => {
				Windows.moveEdge(
					editor,
					id,
					"left",
					Math.floor(event.clientX - divider.getBoundingClientRect().left),
				);
			};
		});
		press(status, () => {
			const moved = (event: MouseEvent): number =>
				Math.floor(event.clientY - status.getBoundingClientRect().top);
			// The line is the edge between this pane and the one over it.
			if (Windows.hasEdge(editor, id, "top")) {
				drag = (event) => {
					Windows.moveEdge(editor, id, "top", moved(event));
				};
			} else {
				focus();
			}
		});
		press(rows, (event) => {
			focus();
			const at = pointer(event);
			if (event.detail >= 2) {
				editor.selectAt(at.line, at.column, event.detail);
			} else {
				editor.click(at.line, at.column);
			}
			if (event.button === 0) {
				drag = (moved) => {
					const to = pointer(moved);
					editor.drag(to.line, to.column);
				};
			}
		});
		press(context, (event) => {
			focus();
			const row = (event.target as Element).closest?.(".ctx") as HTMLElement |
				null |
				undefined;
			if (row) {
				editor.click(Number(row.dataset.line), 0);
			}
		});
		press(minimap, (event) => {
			focus();
			jumpFromMap(event);
			drag = jumpFromMap;
		});
		return made;
	}

	const panes = new Map<number, Pane>();
	// What each pane last drew, and what's moving in it.
	const motions = new WeakMap<Pane, Motion.Motion>();
	let moving = false;
	let frameTimer: ReturnType<typeof setTimeout> | undefined;
	pane = makePane(editor.layout.current);
	// The tree's rows are drawn as a pane's are, though it's no window of
	// the layout: the rows are all it has of a pane.
	const side = {
		id: 0,
		rows: treeRows,
		rowElements: [],
		// No list in the tree links an image: this is never shown.
		pictures: element("div", "pictures"),
		rowState: new WeakMap(),
		screen: [],
		rowKeys: [],
	} as unknown as Pane;
	panes.set(pane.id, pane);

	function dropPane(gone: Pane): void {
		fillRows(gone.rows, gone.rowElements, 0);
		for (const old of [...gone.context.children] as HTMLElement[]) {
			setMarks(old, undefined, []);
		}
		gone.box.remove();
		gone.divider.remove();
		panes.delete(gone.id);
	}

	function paneAt(event: MouseEvent): Pane | undefined {
		const target = event.target as Element | null;
		const box = target?.closest(".window");
		return [...panes.values()].find((candidate) => candidate.box === box);
	}

	// What's typed on the command line, a question asked over it, or a
	// choice, cut into rows the screen's width as vim wraps them, with
	// where the cursor falls among them. The panes above give up the rows
	// while it's there, and keep their cursors in view. The panes keep
	// some rows whatever is asked: of more rows than there's room for,
	// those shown are the ones the cursor is in.
	function bottomText():
		{text: string; at: number; rows: number} | undefined {
		const width = Math.max(1, Math.floor(window.innerWidth));
		const room = Math.max(1, Math.floor(window.innerHeight) - 4);
		const {choice, asked} = editor.command;
		let text: string;
		let at = -1;
		if (editor.mode === "cmdline") {
			const {type, text: value, cursor} = editor.command.line;
			const head = type === "@" ? `${asked?.lines.join("\n") ?? ""}\n` : type;
			text = `${head}${value} `;
			at = head.length + cursor;
		} else if (choice) {
			text = choice.lines.join("\n");
		} else {
			return undefined;
		}
		let out = "";
		let col = 0;
		let rows = 1;
		let found = -1;
		for (let index = 0; index < text.length; index++) {
			const char = text[index];
			if (char === "\n") {
				out += char;
				col = 0;
				rows++;
				continue;
			}
			if (col === width) {
				out += "\n";
				col = 0;
				rows++;
			}
			if (index === at) {
				found = out.length;
			}
			out += char;
			col++;
		}
		if (rows > room) {
			const lines = out.split("\n");
			const row = found < 0 ? 0 : out.slice(0, found).split("\n").length - 1;
			const first = Math.max(0, row - room + 1);
			const before = lines.slice(0, first).join("\n").length + (first ? 1 : 0);
			out = lines.slice(first, first + room).join("\n");
			found = found < 0 ? -1 : found - before;
			rows = room;
		}
		return {text: out, at: found, rows};
	}

	function layout(): Pane[] {
		const width = Math.max(1, Math.floor(window.innerWidth));
		const height = Math.max(3, Math.floor(window.innerHeight));
		const cmdRows = bottomText()?.rows ?? 1;
		setStyle(cmd, "height", `${cmdRows}lh`);
		const tree = editor.sidebar.open ? editor.sidebar.tree : undefined;
		const {picker} = editor.ui;
		const covered =
			picker?.items.some((item) => item.path !== undefined) === true ||
			editor.ui.viewing !== undefined;
		const split = tree !== undefined || picker !== undefined;
		const terminal = editor.term.pane?.open ? editor.term.pane : undefined;
		const termHeight = terminal
			? Math.max(
				4,
				Math.min(
					height - 6,
					editor.term.rows ?? Math.floor(height * TERMINAL_SHARE),
				),
			)
			: 0;
		editor.term.shownRows = termHeight;
		setStyle(termPane, "display", terminal ? "flex" : "none");
		setStyle(termPane, "height", `${termHeight}lh`);
		areaTop = editor.tabCount > 1 ? 1 : 0;
		setStyle(tabLine, "display", areaTop ? "flex" : "none");
		areaHeight = Math.max(1, height - cmdRows - termHeight - areaTop);
		const zoomed = !picker && tree?.zoomed === true;
		const wanted = picker
			? Math.max(sidebarWidth, Math.min(PICKER_WIDTH, Math.floor(width * 0.45)))
			: sidebarWidth;
		const treeWidth = zoomed
			? width
			: Math.min(wanted, Math.max(1, width - MIN_EDIT_WIDTH));
		treeTextWidth = treeWidth - 1;
		setStyle(treeRows, "display", picker ? "none" : "block");
		// The box shows only while it's typed in or narrows the list: an
		// empty one says nothing.
		const asking =
			!picker && tree !== undefined && (tree.typing || tree.query !== "");
		setStyle(treeQuery, "display", asking ? "block" : "none");
		setStyle(pickerBox, "display", picker ? "flex" : "none");
		setStyle(treePane, "display", split ? "flex" : "none");
		setStyle(treePane, "width", `${treeTextWidth}ch`);
		setStyle(sideDivider, "display", split ? "block" : "none");
		setStyle(editPane, "display", zoomed ? "none" : "flex");
		setStyle(coverStatus, "display", covered ? "flex" : "none");
		const rects = Windows.windowRects(
			editor,
			Math.max(1, width - (split ? treeWidth : 0)),
			areaHeight,
		);
		merged = areaTop > 0 && rects.length === 1 && !covered;
		const ids = new Set(rects.map((rect) => rect.id));
		for (const old of [...panes.values()]) {
			if (!ids.has(old.id)) {
				dropPane(old);
			}
		}
		const placed: Pane[] = [];
		for (const rect of rects) {
			let target = panes.get(rect.id);
			if (!target) {
				target = makePane(rect.id);
				panes.set(rect.id, target);
			}
			target.rect = rect;
			target.height = Math.max(1, rect.height - (merged ? 0 : 1));
			setStyle(target.status, "display", merged ? "none" : "flex");
			setStyle(target.box, "display", covered ? "none" : "flex");
			setStyle(target.box, "left", `${rect.x}ch`);
			setStyle(target.box, "top", `${rect.y}lh`);
			setStyle(target.box, "width", `${rect.width}ch`);
			setStyle(target.box, "height", `${rect.height}lh`);
			setStyle(
				target.divider,
				"display",
				rect.x > 0 && !covered ? "block" : "none",
			);
			setStyle(target.divider, "left", `${rect.x - 1}ch`);
			setStyle(target.divider, "top", `${rect.y}lh`);
			setStyle(target.divider, "height", `${rect.height}lh`);
			setClass(
				target.rows,
				Windows.withWindow(editor, rect.id, () => editor.wraps)
					? "rows wrap"
					: "rows",
			);
			const mapWidth =
				editor.options.minimap &&
				!covered &&
				!zoomed &&
				rect.width >= MIN_MAP_PANE
					? MAP_WIDTH
					: 0;
			setStyle(target.minimap, "display", mapWidth ? "block" : "none");
			setStyle(target.context, "right", `${mapWidth}ch`);
			setStyle(target.pictures, "right", `${mapWidth}ch`);
			if (!covered) {
				Windows.withWindow(editor, rect.id, () =>
					Screen.setSize(
						editor,
						Math.max(1, rect.width - mapWidth),
						target.height,
					));
				target.rowElements = fillRows(
					target.rows,
					target.rowElements,
					target.height,
				);
			}
			placed.push(target);
		}
		if (!covered) {
			// The tree's rows have the status line taken out of the pane's
			// height, and the box and the rule under it while they show.
			const treeHeight = areaHeight + areaTop - (asking ? 3 : 1);
			Sidebar.setTreeSize(editor, treeTextWidth, treeHeight);
			side.rowElements = fillRows(
				treeRows,
				side.rowElements,
				split ? treeHeight : 0,
			);
		}
		pane = panes.get(editor.layout.current) ?? placed[0];
		return placed;
	}

	function setMarks(
		row: HTMLElement,
		node: Text | undefined,
		marks: Mark[],
	): void {
		const key = marks.join(" ");
		const current = rowMarks.get(row);
		if (current?.node === node && current?.key === key) {
			return;
		}
		for (const [value, range] of current?.ranges ?? []) {
			value.delete(range);
		}
		if (!node || !marks.length) {
			rowMarks.delete(row);
			return;
		}
		const ranges: Array<[Highlight, StaticRange]> = [];
		for (const [name, start, end] of marks) {
			if (end > start) {
				const value = highlight(name);
				const range = new StaticRange({
					startContainer: node,
					startOffset: start,
					endContainer: node,
					endOffset: end,
				});
				value.add(range);
				ranges.push([value, range]);
			}
		}
		rowMarks.set(row, {node, key, ranges});
	}

	const SIGNS: Record<string, string> = {
		add: "▎",
		change: "▎",
		delete: "▁",
		"delete-above": "▔",
	};

	function gutterLabel(line: number, gutter: number): Label | undefined {
		if (!gutter) {
			return undefined;
		}
		const {number, relativenumber} = editor.options;
		const current = line === editor.window.cursor.line;
		let label: string;
		if (relativenumber && !current) {
			label = String(
				Math.abs(
					Folding.rowCount(editor.buffer, line, editor.window.cursor.line),
				),
			);
		} else if (relativenumber && !number) {
			label = "0";
		} else {
			label = String(line + 1);
		}
		const padded = relativenumber && number && current
			? label.padEnd(gutter - 1)
			: label.padStart(gutter - 1);
		// The number says only what git says of the line, and whether the
		// cursor is on it: red and green there are deleted and added, and an
		// error is told by the underline in the text.
		const sign = Plugging.sign(editor, line);
		return {
			text: padded,
			className: `nr${sign === "add" || sign === "change" ? ` nr-${sign}` : ""}${current ? " current" : ""}`,
			sign: sign ? SIGNS[sign] : " ",
			signClass: sign ? `sign-${sign}` : "sign",
		};
	}

	function setLabel(nr: HTMLElement, label: Label): void {
		setClass(nr, label.className);
		const [number, sign] = nr.childNodes;
		if (
			nr.childNodes.length === 2 &&
			number instanceof window.Text &&
			sign instanceof window.HTMLElement
		) {
			if (number.data !== label.text) {
				number.data = label.text;
			}
			setClass(sign, label.signClass);
			setText(sign, label.sign);
		} else {
			nr.replaceChildren(
				document.createTextNode(label.text),
				span(label.sign, label.signClass),
			);
		}
	}

	function bufferRow(line: number): {
		out: string;
		offsets: number[];
		columns: number;
	} {
		const source = editor.buffer.lines[line];
		const {tabstop, list, wrap} = editor.options;
		const trailing = list ? source.replace(/ +$/, "").length : source.length;
		const start = editor.window.left;
		const end = wrap ? Infinity : start + Screen.textWidth(editor);
		const offsets: number[] = [];
		let out = "";
		let column = 0;
		let i = 0;
		for (; i < source.length; i++) {
			offsets.push(out.length);
			if (column >= end) {
				break;
			}
			const width = charWidth(source, i, column, tabstop);
			const code = source.charCodeAt(i);
			if (width === 0) {
				if (column > start && !(code >= 0xdc00 && code <= 0xdfff)) {
					out += source[i];
				}
				continue;
			}
			if (code === 9) {
				for (let c = 0; c < width; c++) {
					if (column + c >= start && column + c < end) {
						out += list && c === 0 ? ">" : " ";
					}
				}
			} else if (column >= start && column + width <= end) {
				if (list && ((code === 32 && i >= trailing) || code === 0xa0)) {
					out += code === 32 ? "-" : "+";
				} else if (code < 0x20 || code === 0x7f) {
					out += `^${String.fromCharCode(code ^ 0x40)}`;
				} else if (code >= 0xd800 && code <= 0xdbff) {
					out += source.slice(i, i + 2);
				} else {
					out += source[i];
				}
			} else if (column < end && column + width > start) {
				out += " ".repeat(
					Math.min(end, column + width) - Math.max(start, column),
				);
			}
			column += width;
		}
		while (offsets.length <= source.length) {
			offsets.push(out.length);
		}
		if (column >= start && column < end) {
			out += " ";
		}
		return {out, offsets, columns: column + 1};
	}

	function fillRow(
		rowElement: HTMLElement,
		label: Label | undefined,
		out: string,
		offsets: number[],
		columns: number,
		old: RowText | undefined,
	): RowText {
		const first = rowElement.firstChild;
		const reusable =
			old &&
			old.text === rowElement.lastChild &&
			old.text.parentNode === rowElement &&
			(label
				? rowElement.childNodes.length === 2 &&
					first instanceof window.HTMLElement
				: rowElement.childNodes.length === 1);
		if (reusable) {
			if (label) {
				setLabel(first as HTMLElement, label);
			}
			if (old.text.data !== out) {
				old.text.data = out;
			}
			return {text: old.text, offsets, columns};
		}
		const text = document.createTextNode(out);
		if (label) {
			const nr = element("span", "");
			setLabel(nr, label);
			rowElement.replaceChildren(nr, text);
		} else {
			rowElement.replaceChildren(text);
		}
		return {text, offsets, columns};
	}

	// Draws the buffer in hand on the rows of the pane.
	// Each image on screen, laid over the rows it takes: from the row its
	// first shows on, less the rows of it scrolled away above.
	function renderPictures(screen: ScreenRow[], gutter: number): void {
		const shown: Array<{
			src: string;
			top: number;
			columns: number;
			rows: number;
		}> = [];
		for (const [index, at] of screen.entries()) {
			const picture = at.between?.picture;
			if (picture && (picture.part === 0 || index === 0)) {
				shown.push({...picture, top: index - picture.part});
			}
		}
		const images = [...pane.pictures.children] as HTMLImageElement[];
		for (const [i, each] of shown.entries()) {
			let image = images[i];
			if (!image) {
				image = document.createElement("img");
				pane.pictures.append(image);
			}
			if (image.getAttribute("src") !== each.src) {
				image.setAttribute("src", each.src);
			}
			setStyle(image, "top", `${each.top}lh`);
			setStyle(image, "left", `${gutter}ch`);
			setStyle(image, "width", `${each.columns}ch`);
			setStyle(image, "height", `${each.rows}lh`);
		}
		for (const extra of images.slice(shown.length)) {
			extra.remove();
		}
	}

	function renderBuffer(): void {
		const elements = pane.rowElements;
		const gutter = Screen.gutterWidth(editor);
		// The tree's rows are never drawn moving.
		const drawn = pane === side
			? undefined
			: Motion.frame(editor, motions.get(pane), Date.now());
		const screen = drawn ? drawn.rows : Screen.screenRows(editor);
		if (drawn) {
			motions.set(pane, drawn.motion);
			moving ||= drawn.moving;
		}
		const top = screen[0]?.line ?? editor.window.top;
		pane.screen = screen;
		const bottom = Math.min(
			editor.buffer.last,
			screen[screen.length - 1]?.line ?? top,
		);
		const rows = new Map<number, Segment[]>();
		const markerRows = new Map<
			number,
			{row: RowText; indent: number; marks: Mark[]}
		>();
		const marks = new Map<Segment, Mark[]>();
		const built = new Map<
			number,
			{out: string; offsets: number[]; columns: number}
		>();
		shiftRows(screen);
		renderPictures(screen, gutter);
		const width = Screen.textWidth(editor);
		const {tabstop} = editor.options;
		const blank = gutter
			? {
				text: " ".repeat(gutter - 1),
				className: "nr",
				sign: " ",
				signClass: "sign",
			}
			: undefined;
		elements.forEach((rowElement, index) => {
			const at =
				screen[index] ??
				{line: editor.buffer.last + 1, part: 0, from: 0, to: 0};
			const {line} = at;
			if (line > editor.buffer.last) {
				setMarks(rowElement, undefined, []);
				if (pane.rowState.get(rowElement)?.key !== "~") {
					setClass(rowElement, "row");
					rowElement.replaceChildren(span("~", "eob"));
					pane.rowState.set(rowElement, {key: "~", row: undefined});
				}
				return;
			}
			if (at.between) {
				// A row that's no part of the buffer: a deleted line, shown
				// where it was in red, or one a plugin put there.
				const {tone = "note", marks = []} = at.between;
				let text = "";
				const places = [0];
				for (let i = 0;
					i < at.between.text.length &&
					text.length < editor.window.left + width;
					i++) {
					text += at.between.text[i] === "\t"
						? " ".repeat(tabstop - (text.length % tabstop))
						: at.between.text[i];
					places.push(text.length);
				}
				text =
					text.slice(editor.window.left, editor.window.left + width) || " ";
				const place = (col: number): number =>
					Math.max(
						0,
						Math.min(
							text.length,
							(places[col] ?? Infinity) - editor.window.left,
						),
					);
				const number =
					at.between.number !== undefined &&
					(editor.options.number || editor.options.relativenumber)
						? String(at.between.number)
						: "";
				const label =
					blank &&
					{
						...blank,
						text: number.padStart(gutter - 1),
						...(tone === "deleted"
							? {sign: SIGNS.add, signClass: "sign-delete"}
							: {}),
					};
				const key = `${tone}\u0000${gutter}\u0000${number}\u0000${text}`;
				const state = pane.rowState.get(rowElement);
				const row = state?.key === key && state.row
					? state.row
					: fillRow(rowElement, label, text, [], text.length, state?.row);
				pane.rowState.set(rowElement, {key, row});
				setClass(rowElement, tone === "deleted" ? "row ghost" : "row note");
				setMarks(
					rowElement,
					row.text,
					marks.flatMap(([group, from, to]): Mark[] =>
						(place(to) > place(from) ? [[group, place(from), place(to)]] : [])),
				);
				return;
			}
			const wrapped = at.from > 0;
			let label = wrapped ? blank : gutterLabel(line, gutter);
			if (blank && wrapped) {
				const sign = Plugging.sign(editor, line);
				if (sign === "add" || sign === "change") {
					label = {...blank, sign: SIGNS[sign], signClass: `sign-${sign}`};
				}
			}
			const bar = Folding.isFoldMarker(editor.buffer, line)
				? Folding.foldBar(editor, line)
				: undefined;
			if (bar) {
				const lead = bar.count;
				const text = (bar.scope ? `${lead}  ${bar.scope}` : lead).slice(
					0,
					width,
				);
				const key = `bar\u0000${gutter}\u0000${text}`;
				const state = pane.rowState.get(rowElement);
				const row = state?.key === key && state.row
					? state.row
					: fillRow(rowElement, blank, text, [], text.length, state?.row);
				pane.rowState.set(rowElement, {key, row});
				setClass(rowElement, "row bar");
				markerRows.set(line, {
					row,
					indent: 0,
					marks: [["collapsed", 0, Math.min(text.length, lead.length)]],
				});
				return;
			}
			if (Folding.isFoldMarker(editor.buffer, line)) {
				const shown = Folding.foldPreview(editor.buffer, line);
				const suffix = Folding.foldText(editor.buffer, line);
				const {out, offsets} = bufferRow(shown);
				const whole = out.trimEnd();
				const room = Math.max(0, width - suffix.length - 1);
				const code = suffix && whole.length > room
					? whole.slice(0, room)
					: whole;
				const text = suffix ? `${code} ${suffix}` : code || " ";
				const source = editor.buffer.lines[shown];
				const indent = Math.min(
					code.length,
					offsets[source.length - source.trimStart().length] ?? 0,
				);
				const key = `marker\u0000${gutter}\u0000${shown}\u0000${text}`;
				const state = pane.rowState.get(rowElement);
				const row = state?.key === key && state.row
					? state.row
					: fillRow(rowElement, blank, text, [], text.length, state?.row);
				pane.rowState.set(rowElement, {key, row});
				setClass(rowElement, "row folded");
				const spans = editor.syntax && editor.buffer.filetype
					? editor.buffer.parsed.spans(shown, shown)
					: [];
				const marks = spans.map((piece): Mark => [
					piece.group === "special" ? "special-syntax" : piece.group,
					Math.min(code.length, offsets[piece.from] ?? 0),
					Math.min(code.length, offsets[piece.to] ?? 0),
				]);
				if (suffix) {
					marks.push(["collapsed", text.length - suffix.length, text.length]);
				}
				markerRows.set(line, {row, indent, marks});
				return;
			}
			const source = editor.buffer.lines[line];
			const last = at.to >= source.length;
			// A file's row in the tree ends with how many lines it has.
			const count = pane === side ? Sidebar.treeCount(editor, line) : "";
			const key = `${line}\u0000${at.from}\u0000${at.to}\u0000${label?.text ?? ""}\u0000${label?.className ?? ""}\u0000${label?.signClass ?? ""}\u0000${editor.window.left}\u0000${width}\u0000${tabstop}\u0000${editor.options.list}\u0000${editor.wraps}\u0000${count}\u0000${wrapped ? Screen.wrapLead(editor, line) : 0}\u0000${source}`;
			const state = pane.rowState.get(rowElement);
			const node = pane === side ? editor.sidebar.tree?.rows[line] : undefined;
			setClass(
				rowElement,
				(editor.options.cursorline &&
					line === editor.window.cursor.line &&
					pane.id === editor.layout.current
					? "row cursorline"
					: "row") +
					(node?.kind === "node"
						? Follow.fileGlow(editor, node.node.path)
						: pane === side ? "" : Follow.glow(editor.buffer, line)),
			);
			let row = state?.key === key ? state.row : undefined;
			if (!row) {
				let whole = built.get(line);
				if (!whole) {
					whole = bufferRow(line);
					built.set(line, whole);
				}
				const start = whole.offsets[at.from] ?? 0;
				const end = last ? whole.out.length : whole.offsets[at.to];
				// A wrapped row starts as far in as the line's rows do.
				const lead = wrapped ? " ".repeat(Screen.wrapLead(editor, line)) : "";
				const offsets = whole
					.offsets.slice(at.from, at.to + 1)
					.map((offset) => offset - start + lead.length);
				row = fillRow(
					rowElement,
					label,
					lead + whole.out.slice(start, end),
					offsets,
					whole.columns,
					count ? undefined : state?.row,
				);
				const pad = width - row.text.data.length - count.length;
				if (count && pad >= 1) {
					rowElement.append(span(" ".repeat(pad) + count, "count"));
				}
				pane.rowState.set(rowElement, {key, row});
			}
			const segment = {
				element: rowElement,
				row,
				from: at.from,
				to: at.to,
				last,
			};
			const list = rows.get(line);
			if (list) {
				list.push(segment);
			} else {
				rows.set(line, [segment]);
			}
		});

		const offsetAt = (segment: Segment, col: number): number => {
			const local = col - segment.from;
			const {row} = segment;
			return local < 0
				? 0
				: local >= row.offsets.length
				? row.text.data.length
				: row.offsets[local];
		};

		const mark = (name: string, line: number, from: number, to: number) => {
			for (const segment of rows.get(line) ?? []) {
				const start = Math.max(from, segment.from);
				const end = segment.last ? to : Math.min(to, segment.to);
				if (end <= start) {
					continue;
				}
				let list = marks.get(segment);
				if (!list) {
					list = [];
					marks.set(segment, list);
				}
				list.push([
					name,
					offsetAt(segment, start),
					Math.min(segment.row.text.data.length, offsetAt(segment, end)),
				]);
			}
		};

		for (const line of rows.keys()) {
			for (const [group, from, to] of Plugging.marksOn(editor, line)) {
				mark(group, line, from, to);
			}
		}

		const {colorcolumn} = editor.options;
		if (colorcolumn > 0) {
			// The column is marked where text reaches it.
			for (const line of rows.keys()) {
				const text = editor.buffer.lines[line];
				const col = colFromDisplay(text, colorcolumn - 1, tabstop);
				if (col < text.length) {
					mark("column", line, col, col + 1);
				}
			}
		}

		if (editor.syntax && editor.buffer.filetype) {
			editor.buffer.parsed.setFiletype(editor.buffer.filetype);
			editor.buffer.parsed.update(
				editor.buffer.lines,
				editor.buffer.revisionCounter,
			);
			// Each stretch of lines in view is coloured by itself, so the
			// lines folded away between them aren't read.
			const lines = [...rows.keys()].sort((a, b) => a - b);
			for (let i = 0; i < lines.length; i++) {
				const from = lines[i];
				while (lines[i + 1] === lines[i] + 1) {
					i++;
				}
				for (const piece of editor.buffer.parsed.spans(from, lines[i])) {
					mark(
						piece.group === "special" ? "special-syntax" : piece.group,
						piece.line,
						piece.from,
						piece.to,
					);
				}
			}
		}

		for (const line of rows.keys()) {
			const source = editor.buffer.lines[line];
			const {list} = editor.options;
			const trailing = source.replace(/ +$/, "").length;
			for (let i = 0; i < source.length; i++) {
				const code = source.charCodeAt(i);
				if ((code < 0x20 && code !== 9) || code === 0x7f) {
					mark("special", line, i, i + 1);
				} else if (
					list &&
					(code === 9 || code === 0xa0 || (code === 32 && i >= trailing))
				) {
					mark("whitespace", line, i, i + 1);
				}
			}
		}

		for (const note of editor.fileDiagnostics) {
			for (let line = Math.max(note.line, top);
				line <= Math.min(note.endLine, bottom);
				line++) {
				if (rows.has(line)) {
					const from = line === note.line ? note.col : 0;
					const to = line === note.endLine
						? Math.max(note.endCol, from + 1)
						: editor.buffer.lines[line]?.length ?? 0;
					mark(`note-${note.severity}`, line, from, to);
				}
			}
		}

		const search = editor.options.hlsearch && editor.search.highlight
			? editor.searchRegExp()
			: undefined;
		if (search) {
			for (const line of rows.keys()) {
				for (const match of editor.buffer.lines[line].matchAll(search)) {
					if (match[0].length) {
						mark("search", line, match.index, match.index + match[0].length);
					}
				}
			}
		}

		const active = pane === side
			? editor.treeFocused
			: pane.id === editor.layout.current;
		// A selection made in the tree is no pane's.
		const selection = active && (pane === side || !editor.treeFocused)
			? Visual.shownSelection(editor)
			: undefined;
		if (selection) {
			const {range, block} = selection;
			for (const line of rows.keys()) {
				const length = editor.buffer.lines[line].length;
				if (block) {
					const [from, to] = Visual.blockCols(editor, line, block);
					if (line >= block.from && line <= block.to && to > from) {
						mark("visual", line, from, to);
					}
				} else if (range.linewise) {
					if (line >= range.from && line <= range.to) {
						mark("visual", line, 0, length + 1);
					}
				} else if (line >= range.start.line && line <= range.end.line) {
					const from = line === range.start.line ? range.start.col : 0;
					const to = line === range.end.line ? range.end.col : length + 1;
					mark("visual", line, from, to);
				}
			}
		}

		const selected = (line: number): boolean => {
			if (!selection) {
				return false;
			}
			const {range} = selection;
			const [from, to] = range.linewise
				? [range.from, range.to]
				: [range.start.line, range.end.line];
			return line - 1 >= from && line - 1 <= to;
		};
		for (const segments of rows.values()) {
			for (const segment of segments) {
				setMarks(segment.element, segment.row.text, marks.get(segment) ?? []);
			}
		}
		elements.forEach((rowElement, index) => {
			const line = screen[index]?.line ?? -1;
			const marker = markerRows.get(line);
			if (marker) {
				const {length} = marker.row.text.data;
				setMarks(
					rowElement,
					marker.row.text,
					selected(line) ? [["visual", marker.indent, length]] : marker.marks,
				);
			}
		});

		if (
			active &&
			(pane === side
				? !editor.sidebar.tree?.typing
				: editor.layout.focus === "editor") &&
			editor.mode !== "cmdline"
		) {
			const marker = markerRows.get(editor.window.cursor.line);
			if (marker) {
				caret = {
					node: marker.row.text,
					offset: Math.max(
						0,
						Math.min(
							marker.indent,
							Folding.markerColumn(editor) - editor.window.left,
						),
					),
				};
			}
			const {col} = editor.window.cursor;
			const segment = rows
				.get(editor.window.cursor.line)
				?.find((each) => col >= each.from && (each.last || col < each.to));
			if (segment) {
				const source = editor.buffer.lines[editor.window.cursor.line];
				const length = segment.row.text.data.length;
				let offset = offsetAt(segment, col);
				const insert = editor.mode === "insert" || editor.mode === "replace";
				if (!insert && source[col] === "\t") {
					offset = Math.min(length - 1, offsetAt(segment, col + 1) - 1);
				}
				caret = {
					node: segment.row.text,
					offset: Math.max(0, Math.min(offset, length)),
				};
			}
		}
	}

	function pointer(event: MouseEvent): {line: number; column: number} {
		const y = Math.floor(event.clientY);
		const x = Math.floor(event.clientX);
		const box = pane.rows.getBoundingClientRect();
		const row = Math.max(
			0,
			Math.min(pane.rowElements.length - 1, y - Math.floor(box.top)),
		);
		const at = pane.screen[row];
		const line = at && at.line <= editor.buffer.last
			? at.line
			: editor.buffer.last;
		const start = at && at.line <= editor.buffer.last
			? displayCol(editor.buffer.lines[line], at.from, editor.options.tabstop)
			: 0;
		// On a wrapped row, the lead it starts with is before its text, and
		// a click in it is at the text's start.
		const lead = at && at.from > 0 ? Screen.wrapLead(editor, line) : 0;
		const column =
			x -
			Math.floor(box.left) -
			Screen.gutterWidth(editor) +
			editor.window.left -
			lead;
		return {line, column: start + Math.max(0, column)};
	}

	function shiftRows(screen: ScreenRow[]): void {
		const keys = screen.map((row) => `${row.line}:${row.part}`);
		const ahead = pane.rowKeys.indexOf(keys[0]);
		const delta = ahead > 0
			? ahead
			: -Math.max(0, keys.indexOf(pane.rowKeys[0] ?? ""));
		const count = pane.rowElements.length;
		if (delta > 0 && delta < count) {
			const moved = pane.rowElements.splice(0, delta);
			pane.rows.append(...moved);
			pane.rowElements.push(...moved);
		} else if (delta < 0 && -delta < count) {
			const moved = pane.rowElements.splice(count + delta, -delta);
			pane.rows.prepend(...moved);
			pane.rowElements.unshift(...moved);
		}
		pane.rowKeys = keys;
	}

	function renderIntro(): void {
		const nested = editor.ui.nested !== undefined;
		setText(introTitle, (nested ? NESTED : INTRO).join("\n"));
		setText(introKeys, (nested ? NESTED_KEYS : INTRO_KEYS).join("\n"));
		for (const row of pane.rowElements) {
			pane.rowState.delete(row);
			setMarks(row, undefined, []);
		}
		pane.rowElements.forEach((row, index) => {
			if (index === 0) {
				const text = document.createTextNode(" ");
				row.replaceChildren(text);
				caret = {node: text, offset: 0};
			} else {
				row.replaceChildren(span("~", "eob"));
			}
		});
	}

	function renderTree(): void {
		const tree = editor.sidebar.tree;
		if (!tree || !editor.sidebar.open) {
			return;
		}
		const drawn = pane;
		pane = side;
		Sidebar.withTree(editor, () => renderBuffer());
		pane = drawn;
		const finder = tree.finder;
		if (finder && (tree.typing || tree.query !== "")) {
			// The line is the box and nothing else: what the list is, the
			// line under the list says.
			setText(treeQuery, `/${tree.query} `);
			setMarks(treeQuery, treeQuery.firstChild as Text, [["fold", 0, 1]]);
			if (tree.typing && editor.treeFocused && editor.mode !== "cmdline") {
				caret = {
					node: treeQuery.firstChild as Text,
					offset: tree.queryCursor + 1,
				};
			}
		}
		setClass(treeStatus, editor.treeFocused ? "status current" : "status");
		setText(
			treeStatus,
			tree.finding && finder
				? `${tree.position ? `[${tree.position}] ` : ""}${tree.title}${
					finder.items.length ? ` ${finder.matches.length}/${finder.items.length}` : ""
				}`
				: tree.root,
		);
	}

	let embed: HTMLElement | undefined;
	let embedRun = 0;

	function watchProgram(created: HTMLElement, run: number): void {
		const current = (): boolean => editor.term.pane?.run === run;
		created.addEventListener(
			"close",
			(event) => {
				if (current()) {
					Windows.terminalExited(editor, (event as CloseEvent).code);
					render();
				}
			},
			{signal},
		);
		created.addEventListener(
			"error",
			(event) => {
				if (current()) {
					Windows.terminalExited(editor, -1);
					editor.ui.message = {
						text: (event as ErrorEvent).message || "The terminal didn't start",
						error: true,
					};
					render();
				}
			},
			{signal},
		);
		created.addEventListener(
			"titlechange",
			(event) => {
				if (current()) {
					Windows.setTerminalTitle(
						editor,
						String((event as CustomEvent).detail ?? ""),
					);
					render();
				}
			},
			{signal},
		);
	}

	if (running && editor.term.pane) {
		embed = running;
		embedRun = editor.term.pane.run;
		watchProgram(running, embedRun);
	}

	function renderTerminal(): void {
		const {pane: terminal} = editor.term;
		if (embed && (!terminal || terminal.run !== embedRun)) {
			embed.remove();
			embed = undefined;
			embedRun = 0;
		}
		if (!terminal) {
			return;
		}
		if (!embed) {
			const created = document.createElement("embed");
			created.setAttribute("type", "application/x-pty");
			embedRun = terminal.run;
			watchProgram(created, terminal.run);
			termPane.append(created);
			created.setAttribute("src", terminal.command);
			embed = created;
		}
		const name = terminal.title || terminal.command;
		const state = terminal.exited === undefined
			? ""
			: `  [exited ${terminal.exited}, any key closes]`;
		setText(termStatus, `${name}${state}`);
		setClass(termStatus, editor.terminalFocused ? "status current" : "status");
		for (const data of editor.term.input.splice(0)) {
			try {
				(embed as unknown as {postMessage(message: string): void}).postMessage(
					data,
				);
			} catch (_err) {
				break;
			}
		}
	}

	function renderStatus(): void {
		setClass(
			pane.status,
			editor.layout.focus === "editor" && pane.id === editor.layout.current
				? "status current"
				: "status",
		);
		const {buffer} = editor;
		// As Vim marks them: changed, can't be changed, read-only.
		const name = `${Plugging.pluginName(editor) || buffer.displayName}${
			buffer.modified ? " [+]" : ""
		}${
			buffer.modifiable ? "" : " [-]"
		}${buffer.readonly ? " [RO]" : ""}${
			Follow.follows(editor, pane.id) ? " [following]" : ""
		}`;
		const width = pane.rect.width;
		// On the tab line, the other tabs take room too.
		const taken = merged
			? Tabs.tabLabels(editor).reduce(
				(sum, label, index) =>
					sum +
					String(index + 1).length +
					3 +
					(label.current
						? name.length
						: label.name.length + (label.modified ? 2 : 0)),
				0,
			)
			: name.length;
		const ruler = width > taken + RULER_WIDTH || width >= 2 * RULER_WIDTH
			? RULER_WIDTH
			: 0;
		// What plugins have to say about the buffer, its branch among it.
		const shown = Plugging.pluginStatus(editor);
		const branch = shown && width >= taken + shown.length + 2 + ruler
			? shown
			: "";
		const info = Screen.ruler(editor);
		setStyle(tabBranch, "display", merged && branch ? "inline" : "none");
		setStyle(tabRuler, "display", merged && ruler ? "flex" : "none");
		if (merged) {
			mergedName = name;
			setText(tabBranch, branch);
			setText(tabPosition, info.position);
			setText(tabPercent, info.percent);
			return;
		}
		// It stops a space short of the ruler.
		const room = Math.max(1, width - (ruler ? ruler + 1 : 0));
		setText(
			pane.name,
			name.length > room ? `<${name.slice(name.length - room + 1)}` : name,
		);
		setText(pane.branch, branch);
		setStyle(pane.branch, "display", branch ? "inline" : "none");
		setStyle(
			pane.position.parentElement as HTMLElement,
			"display",
			ruler ? "flex" : "none",
		);
		setText(pane.position, info.position);
		setText(pane.percent, info.percent);
	}

	function renderTabs(): void {
		if (!areaTop) {
			tabsKey = undefined;
			return;
		}
		// The tab in hand says all its file line would: the path, not only
		// the name.
		const labels = Tabs.tabLabels(editor).map((label) =>
			(merged && label.current
				? {...label, name: mergedName, modified: false}
				: label));
		const key = JSON.stringify(labels);
		if (key === tabsKey) {
			return;
		}
		tabsKey = key;
		tabList.replaceChildren(
			...labels.map((label, index) => {
				const node = element("span", label.current ? "tab current" : "tab");
				node.textContent = ` ${index + 1} ${label.name}${label.modified ? " +" : ""} `;
				node.dataset.index = String(index);
				return node;
			}),
		);
	}

	function renderCmd(): void {
		const bottom = bottomText();
		// The keys being typed aren't shown beside what's asked.
		setStyle(showcmd, "display", bottom ? "none" : "block");
		if (bottom) {
			if (
				leftKey !== `:${bottom.text}` ||
				!(left.firstChild instanceof window.Text)
			) {
				left.replaceChildren(document.createTextNode(bottom.text));
				leftKey = `:${bottom.text}`;
			}
			if (bottom.at >= 0) {
				caret = {node: left.firstChild!, offset: bottom.at};
			}
			setText(showcmd, "");
			return;
		}
		const nodes: Array<HTMLElement | Text> = [];
		let key = "";
		const message = editor.ui.message;
		const modeName = {
			insert: "-- INSERT --",
			replace: "-- REPLACE --",
			visual: "-- VISUAL --",
			"visual-line": "-- VISUAL LINE --",
			"visual-block": "-- VISUAL BLOCK --",
			normal: editor.terminalFocused ? "-- TERMINAL --" : "",
			cmdline: "",
		}[editor.mode];
		let showKeys = true;
		if (message) {
			const width = Math.max(1, Math.floor(window.innerWidth));
			const room = (): number => width - (showKeys ? SHOWCMD_WIDTH : 0);
			showKeys = message.text.length <= room();
			const fit = Math.max(1, room());
			const half = Math.floor((fit - 3) / 2);
			const text = message.text.length > fit
				? `${message.text.slice(0, fit - 3 - half)}...${message.text.slice(message.text.length - half)}`
				: message.text;
			nodes.push(span(text, message.error ? "error" : ""));
			key = `${message.error ? "!" : "m"}${text}`;
		} else if (modeName) {
			nodes.push(span(modeName, "mode"));
			key = `=${modeName}`;
		} else if (editor.fileDiagnostics.length) {
			const [note] = Language.lineDiagnostics(
				editor,
				editor.window.cursor.line,
			);
			if (note) {
				const room = Math.max(1, Math.floor(window.innerWidth) - SHOWCMD_WIDTH);
				const text = note.message.split("\n")[0].slice(0, room);
				nodes.push(span(text, `note-${note.severity}`));
				key = `?${note.severity}${text}`;
			}
		}
		if (editor.repeat.recording) {
			nodes.push(span(`recording @${editor.repeat.recording.register}`, ""));
			key += `@${editor.repeat.recording.register}`;
		}
		if (leftKey !== key) {
			left.replaceChildren(...nodes);
			leftKey = key;
		}
		const pending = editor.keys.pending;
		setText(showcmd, pending.join("").slice(-10));
		setStyle(showcmd, "display", showKeys ? "block" : "none");
	}

	let previewPath: string | undefined;
	let imagePath: string | undefined;
	let previewLines: string[] = [];
	let previewVersion = 0;
	const previewSyntax = new Syntax();

	function rowsIn(container: HTMLElement, count: number): HTMLElement[] {
		const rows = [...container.children] as HTMLElement[];
		while (rows.length < count) {
			const row = element("div", "item");
			container.append(row);
			rows.push(row);
		}
		for (const row of rows.splice(count)) {
			setMarks(row, undefined, []);
			row.remove();
		}
		return rows;
	}

	function fillItem(row: HTMLElement, value: string, marks: Mark[]): void {
		let text = row.firstChild;
		if (!(text instanceof window.Text) || text !== row.lastChild) {
			text = document.createTextNode(value);
			row.replaceChildren(text);
		} else if ((text as Text).data !== value) {
			(text as Text).data = value;
		}
		setMarks(row, text as Text, marks);
	}

	function renderContext(): void {
		const {lines: visible, skipped} = Screen.header(editor);
		const marked = skipped && visible.length >= 2 ? 0 : -1;
		const gutter = Screen.gutterWidth(editor);
		const key =
			visible
				.map((line) =>
					`${line}\u0000${gutterLabel(line, gutter)?.text ?? ""}\u0000${editor.buffer.lines[line]}`,
				)
				.join("\u0001") +
			`\u0002${skipped}` +
			`\u0002${editor.window.left}\u0002${Screen.textWidth(editor)}\u0002${editor.buffer.revisionCounter}`;
		if (key === pane.contextKey) {
			return;
		}
		pane.contextKey = key;
		for (const old of [...pane.context.children] as HTMLElement[]) {
			setMarks(old, undefined, []);
		}
		setStyle(pane.context, "display", visible.length ? "block" : "none");
		pane.context.replaceChildren(
			...visible.map((line, index) => {
				const {out, offsets} = bufferRow(line);
				const label = gutterLabel(line, gutter);
				const code = index === marked ? out.trimEnd() : out;
				const more = index === marked ? ` ··· ${skipped} more` : "";
				const text = document.createTextNode(
					`${code}${more}`.padEnd(Screen.textWidth(editor)),
				);
				const row = element(
					"div",
					"ctx",
					...(label ? [span(`${label.text} `, "nr")] : []),
					text,
				);
				row.dataset.line = String(line);
				const marks = editor
					.buffer.parsed.spans(line, line)
					.map((piece): Mark => [
						piece.group === "special" ? "special-syntax" : piece.group,
						offsets[piece.from] ?? 0,
						offsets[piece.to] ?? 0,
					]);
				if (more) {
					marks.push(["collapsed", code.length, code.length + more.length]);
				}
				setMarks(row, text, marks);
				return row;
			}),
		);
	}

	function renderMinimap(paneHeight: number): void {
		if (
			!editor.options.minimap ||
			pane.minimap.style.getPropertyValue("display") === "none"
		) {
			return;
		}
		const height = paneHeight * 2;
		const notes = editor.fileDiagnostics;
		const lastRow =
			pane
				.screen.filter((row) => row.line <= editor.buffer.last)
				.at(-1)
				?.line ??
			editor.window.top;
		const key = `${height}\u0000${editor.buffer.revisionCounter}\u0000${editor.window.top}\u0000${lastRow}\u0000${notes.length}\u0000${editor.window.cursor.line}`;
		if (key === pane.mapKey) {
			return;
		}
		pane.mapKey = key;
		if (
			pane.minimap.width !== MAP_WIDTH * 2 || pane.minimap.height !== height
		) {
			pane.minimap.width = MAP_WIDTH * 2;
			pane.minimap.height = height;
			pane.minimap.style.setProperty("height", `${paneHeight}lh`);
		}
		const ctx = pane.minimap.getContext("2d")!;
		const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
		const scale = Math.max(1, editor.buffer.lines.length / height);
		const errors = new Set(
			notes
				.filter((note) => note.severity === "error")
				.map((note) => note.line),
		);
		ctx.clearRect(0, 0, MAP_WIDTH * 2, height);
		ctx.fillStyle = dark ? "#303030" : "#e4e4e4";
		const bandTop = Math.floor(editor.window.top / scale);
		const bandBottom = Math.ceil(
			(Folding.foldEnd(editor.buffer, Math.min(editor.buffer.last, lastRow)) +
				1) / scale,
		);
		ctx.fillRect(0, bandTop, MAP_WIDTH * 2, Math.max(1, bandBottom - bandTop));
		const {tabstop} = editor.options;
		for (let y = 0; y < height; y++) {
			const first = Math.floor(y * scale);
			if (first > editor.buffer.last) {
				break;
			}
			const end = Math.min(editor.buffer.last, Math.ceil((y + 1) * scale) - 1);
			let error = false;
			for (let line = first; line <= end; line++) {
				error ||= errors.has(line);
			}
			const source = editor.buffer.lines[first];
			const indent = displayCol(
				source,
				source.length - source.trimStart().length,
				tabstop,
			);
			const width = Math.min(
				MAP_WIDTH * 2 - indent / 4,
				source.trim().length / 4,
			);
			ctx.fillStyle = error
				? (dark ? "#ff5f5f" : "#d70000")
				: first === editor.window.cursor.line
				? (dark ? "#d7af00" : "#875f00")
				: (dark ? "#6c6c6c" : "#a8a8a8");
			if (width > 0) {
				ctx.fillRect(
					Math.floor(indent / 4),
					y,
					Math.max(1, Math.ceil(width)),
					1,
				);
			}
		}
	}

	function showImage(path: string | undefined): boolean {
		const data = path !== undefined && isImagePath(path)
			? editor.host.imageData?.(path)
			: undefined;
		setStyle(shownImage, "display", data ? "block" : "none");
		if (data && imagePath !== path) {
			imagePath = path;
			shownImage.src = data;
		}
		return data !== undefined;
	}

	function renderPreview(item: PickerItem | undefined): void {
		const path = item?.path;
		if (showImage(path)) {
			setStyle(pickerPreview, "display", "none");
			return;
		}
		setStyle(pickerPreview, "display", "block");
		const height = Math.max(
			1,
			Math.floor(pickerPreview.getBoundingClientRect().height),
		);
		if (path !== previewPath || path === editor.buffer.filename) {
			previewPath = path;
			previewVersion++;
			let content: string | undefined;
			try {
				content = path === undefined ? undefined : editor.host.read(path);
			} catch (_err) {
				content = undefined;
			}
			previewLines = path === editor.buffer.filename && path !== undefined
				? editor.buffer.lines
				: content === undefined || content.includes("\u0000")
				? []
				: content.split("\n");
			if (editor.syntax) {
				previewSyntax.setFiletype(detectFiletype(path, previewLines[0] ?? ""));
				previewSyntax.update(previewLines, previewVersion);
			}
		}
		const target = item?.line ?? 0;
		const first = Math.max(0, target - Math.floor(height / 3));
		const rows = rowsIn(pickerPreview, height);
		const {tabstop} = editor.options;
		const expanded: Array<{out: string; offsets: number[]}> = [];
		const marks: Mark[][] = [];
		for (let index = 0; index < height; index++) {
			const source = previewLines[first + index] ?? "";
			const offsets: number[] = [];
			let out = "";
			for (let i = 0; i < source.length; i++) {
				offsets.push(out.length);
				out += source[i] === "\t"
					? " ".repeat(tabstop - (out.length % tabstop))
					: source[i];
			}
			offsets.push(out.length);
			expanded.push({out: out || " ", offsets});
			marks.push(
				item?.line === first + index ? [["target", 0, out.length || 1]] : [],
			);
		}
		if (editor.syntax && previewLines.length) {
			for (const piece of previewSyntax.spans(first, first + height - 1)) {
				const {offsets} = expanded[piece.line - first];
				marks[piece.line - first].push([
					piece.group === "special" ? "special-syntax" : piece.group,
					offsets[piece.from] ?? 0,
					offsets[piece.to] ?? 0,
				]);
			}
		}
		rows.forEach((row, index) =>
			fillItem(row, expanded[index].out, marks[index]));
	}

	function renderPicker(picker: Picker | undefined): void {
		if (!picker) {
			if (previewPath !== undefined || pickerList.firstChild) {
				previewPath = undefined;
				rowsIn(pickerPreview, 0);
				rowsIn(pickerList, 0);
				setStyle(pickerPreview, "display", "none");
			}
			if (!editor.ui.viewing) {
				showImage(undefined);
			}
			return;
		}
		const box = pickerList.getBoundingClientRect();
		const height = Math.max(1, Math.floor(box.height));
		const width = Math.max(1, Math.floor(box.width));
		setText(pickerQuery, `${picker.query} `);
		const first = Math.max(
			0,
			Math.min(
				picker.selected - Math.floor(height / 2),
				picker.matches.length - height,
			),
		);
		pickerFirst = first;
		rowsIn(pickerList, height).forEach((row, index) => {
			const match = picker.matches[first + index];
			if (!match) {
				setClass(row, "item");
				fillItem(row, " ", []);
				return;
			}
			setClass(
				row,
				first + index === picker.selected ? "item selected" : "item",
			);
			const {label, detail, path} = match.item;
			let text = `${label}${detail ? `  ${detail}` : ""}`;
			let shift = 0;
			if (path === label && text.length > width) {
				shift = text.length - width + 1;
				text = `…${text.slice(shift)}`;
				shift--;
			}
			const context = path === label
				? label.lastIndexOf("/") + 1
				: match.item.matchFrom ?? 0;
			const faint: Mark[] = context - shift > 0
				? [["fold", 0, context - shift]]
				: [];
			fillItem(row, `${text} `, [
				...faint,
				...match.positions
					.filter((position) => position - shift >= 1 || !shift)
					.map((position): Mark => [
						"match",
						position - shift,
						position - shift + 1,
					]),
			]);
		});
		setText(
			treeStatus,
			`${picker.title} ${picker.matches.length}/${picker.items.length}`,
		);
		setClass(treeStatus, "status current");
		setText(coverName, picker.current?.path ?? "");
		renderPreview(picker.current);
		caret = {node: pickerQuery.firstChild as Text, offset: picker.cursor};
	}

	let hintShown: string | undefined;
	let hintWaiting: string | undefined;
	let hintTimer: ReturnType<typeof setTimeout> | undefined;

	function renderHints(): void {
		const blocked =
			editor.ui.picker ||
			editor.treeFocused ||
			editor.terminalFocused ||
			editor.mode === "insert" ||
			editor.mode === "replace" ||
			editor.mode === "cmdline";
		const prefix = blocked ? undefined : hintPrefix(editor.keys.pending);
		if (prefix !== hintWaiting) {
			hintWaiting = prefix;
			clearTimeout(hintTimer);
			hintShown = undefined;
			if (prefix !== undefined) {
				hintTimer = setTimeout(() => {
					hintShown = prefix;
					render();
				}, HINT_DELAY);
				hintTimer.unref();
			}
		}
		setStyle(hintBox, "display", hintShown === undefined ? "none" : "block");
		if (hintShown !== undefined && hintBox.dataset.prefix !== hintShown) {
			hintBox.dataset.prefix = hintShown;
			hintBox.replaceChildren(
				...HINTS[hintShown].map(([key, label]) =>
					element(
						"div",
						"",
						span(key.padEnd(2), "key"),
						document.createTextNode(label),
					)),
			);
		}
	}

	function inlineMarks(source: string): {out: string; marks: Mark[]} {
		const marks: Mark[] = [];
		let out = "";
		const pattern = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\([^)]*\)|\*([^*\s][^*]*)\*|_([^_\s][^_]*)_/g;
		let last = 0;
		for (const match of source.matchAll(pattern)) {
			out += source.slice(last, match.index);
			const inner = match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5];
			const name = match[1]
				? "bold"
				: match[2] ? "code" : match[3] ? "underlined" : "emphasis";
			marks.push([name, out.length, out.length + inner.length]);
			out += inner;
			last = match.index + match[0].length;
		}
		return {out: out + source.slice(last), marks};
	}

	let popupKey: string | undefined;
	const popupSyntax = new Syntax();
	let popupVersion = 0;

	function fillPopup(text: string): void {
		const blocks: HTMLElement[] = [];
		const add = (value: string, marks: Mark[], className = "block"): void => {
			const node = document.createTextNode(value || " ");
			const block = element("div", className, node);
			blocks.push(block);
			setMarks(block, node, marks);
		};
		const lines = text.split("\n");
		for (let i = 0; i < lines.length; i++) {
			const fence = /^\s*```(\w*)/.exec(lines[i]);
			if (fence) {
				const code: string[] = [];
				for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) {
					code.push(lines[i]);
				}
				const language =
					({
						ts: "typescript",
						tsx: "typescriptreact",
						js: "javascript",
						py: "python",
					} as Record<string, string>)[fence[1]] ?? fence[1];
				const marks: Mark[][] = code.map(() => []);
				if (editor.syntax && code.length) {
					popupSyntax.setFiletype(language);
					popupSyntax.update(code, ++popupVersion);
					for (const piece of popupSyntax.spans(0, code.length - 1)) {
						marks[piece.line].push([
							piece.group === "special" ? "special-syntax" : piece.group,
							piece.from,
							piece.to,
						]);
					}
				}
				if (language === "menu") {
					code.forEach((value, index) => {
						if (value.startsWith(">")) {
							marks[index].push(["visual", 0, value.length]);
						}
					});
				}
				if (language === "diff") {
					code.forEach((value, index) => {
						const kind = value.startsWith("+")
							? "diff-add"
							: value.startsWith("-")
							? "diff-delete"
							: value.startsWith("@@") ? "directory" : "";
						if (kind) {
							marks[index].push([kind, 0, value.length]);
						}
					});
				}
				code.forEach((value, index) => add(value, marks[index]));
				continue;
			}
			const heading = /^#{1,6}\s+(.*)$/.exec(lines[i]);
			if (heading) {
				const {out, marks} = inlineMarks(heading[1]);
				add(out, marks, "block heading");
				continue;
			}
			const {out, marks} = inlineMarks(lines[i]);
			add(out, marks);
		}
		for (const old of [...popupBox.children] as HTMLElement[]) {
			setMarks(old, undefined, []);
		}
		popupBox.replaceChildren(...blocks);
	}

	function renderPopup(): void {
		const text = editor.ui.popup;
		setStyle(
			popupBox,
			"display",
			text === undefined || editor.ui.picker ? "none" : "block",
		);
		if (text === undefined || editor.ui.picker) {
			if (popupKey !== undefined) {
				popupKey = undefined;
				for (const old of [...popupBox.children] as HTMLElement[]) {
					setMarks(old, undefined, []);
				}
				popupBox.replaceChildren();
			}
			return;
		}
		if (popupKey !== text) {
			popupKey = text;
			fillPopup(text);
		}
		// What a command typed at the command line lists is shown over that
		// line, across the screen.
		const listed = text === editor.ui.listed;
		setClass(popupBox, listed ? "popup listed" : "popup");
		if (listed) {
			const rows = Math.floor(popupBox.getBoundingClientRect().height);
			setStyle(popupBox, "left", "0ch");
			setStyle(
				popupBox,
				"top",
				`${Math.max(0, Math.floor(window.innerHeight) - 1 - rows)}lh`,
			);
			return;
		}
		if (!caret) {
			return;
		}
		const range = document.createRange();
		range.setStart(caret.node, caret.offset);
		range.collapse(true);
		const at = range.getBoundingClientRect();
		const height = Math.floor(window.innerHeight);
		const box = popupBox.getBoundingClientRect();
		const below = at.bottom + box.height <= height - 1;
		const left = Math.max(
			0,
			Math.min(Math.floor(at.left), Math.floor(window.innerWidth - box.width)),
		);
		const top = below
			? Math.floor(at.bottom)
			: Math.max(0, Math.floor(at.top - box.height));
		setStyle(popupBox, "left", `${left}ch`);
		setStyle(popupBox, "top", `${top}lh`);
	}

	function render(): void {
		moving = false;
		const placed = layout();
		const current = pane;
		caret = undefined;
		const shown =
			editor.ui.picker?.items.some((item) => item.path !== undefined) ||
			editor.ui.viewing;
		const intro =
			!shown &&
			editor.buffer.untouched &&
			editor.mode === "normal" &&
			!editor.sidebar.open &&
			placed.length === 1;
		setStyle(introArea, "display", intro ? "flex" : "none");
		if (shown) {
			showImage(editor.ui.viewing);
		} else if (intro) {
			renderIntro();
		} else {
			for (const target of [
				...placed.filter((other) => other !== current),
				current,
			]) {
				pane = target;
				Windows.withWindow(editor, target.id, () => {
					renderBuffer();
					renderContext();
					renderMinimap(target.height);
				});
			}
		}
		for (const target of placed) {
			pane = target;
			Windows.withWindow(editor, target.id, renderStatus);
		}
		pane = current;
		if (!editor.ui.picker) {
			renderTree();
		}
		renderTerminal();
		renderTabs();
		renderCmd();
		renderPicker(editor.ui.picker);
		renderHints();
		renderPopup();
		const typing =
			editor.ui.picker || (editor.treeFocused && editor.sidebar.tree?.typing);
		setClass(root, typing ? "dim cmdline" : `dim ${editor.mode}`);
		const target = caret as {node: Node; offset: number} | undefined;
		if (embed && editor.terminalFocused && editor.mode !== "cmdline") {
			if (document.activeElement !== embed) {
				embed.focus();
			}
		} else if (target) {
			const host = (target.node instanceof window.Element
				? target.node
				: target.node.parentElement)
				?.closest("[contenteditable]") as HTMLElement | null;
			if (host && document.activeElement !== host) {
				host.focus();
			}
			document.getSelection()?.collapse(target.node, target.offset);
		}
		// While something moves, it's drawn again a frame later.
		if (moving && !frameTimer) {
			frameTimer = setTimeout(() => {
				frameTimer = undefined;
				render();
			}, FRAME);
		}
		const name = editor.buffer.displayName;
		const title = `${name}${editor.buffer.modified ? " +" : ""} - DIM`;
		if (document.title !== title) {
			document.title = title;
		}
	}

	on("keydown", (event) => {
		if (
			event.ctrlKey &&
			event.key === "l" &&
			!(editor.treeFocused && editor.sidebar.tree?.typing)
		) {
			for (const each of panes.values()) {
				each.rowState = new WeakMap();
			}
			render();
			return;
		}
		if (event.ctrlKey && event.key === "z") {
			return;
		}
		const key = toVimKey(event);
		if (key === undefined) {
			return;
		}
		if (
			editor.terminalFocused &&
			editor.mode !== "cmdline" &&
			key !== "<C-w>" &&
			!editor.keys.pending.length &&
			editor.term.pane?.exited === undefined
		) {
			return;
		}
		event.preventDefault();
		editor.feed(key, toUsKey(event));
		render();
	});

	root.addEventListener("beforeinput", (event) => {
		event.preventDefault();
	});

	on("paste", (event) => {
		if (editor.terminalFocused && editor.mode !== "cmdline") {
			return;
		}
		event.preventDefault();
		editor.paste(event.clipboardData?.getData("text/plain") ?? "");
		render();
	});

	function jumpFromMap(event: MouseEvent): void {
		const box = pane.minimap.getBoundingClientRect();
		const scale = Math.max(1, editor.buffer.lines.length / (box.height * 2));
		const y = Math.max(0, Math.min(box.height - 1, event.clientY - box.top));
		editor.click(Math.min(editor.buffer.last, Math.floor(y * 2 * scale)), 0);
		editor.feed("zz");
	}

	main.addEventListener("mousedown", (event) => {
		if (!termPane.contains(event.target as Node)) {
			event.preventDefault();
		}
	});

	termPane.addEventListener("mousedown", () => {
		Windows.focusPane(editor, "terminal");
		render();
	});

	press(pickerList, (event) => {
		const item = (event.target as Element).closest?.(".item") as HTMLElement |
			null |
			undefined;
		const index = item && item.parentElement === pickerList
			? [...pickerList.children].indexOf(item)
			: -1;
		if (index >= 0) {
			editor.clickPicker(pickerFirst + index, event.detail);
		}
	});

	press(treeQuery, () => {
		Sidebar.focusTreeFind(editor);
	});

	press(treeRows, (event) => {
		const row = (event.target as Element).closest?.(".row") as HTMLElement |
			null |
			undefined;
		const index = row ? side.rowElements.indexOf(row) : -1;
		if (index >= 0) {
			Sidebar.clickTree(
				editor,
				index,
				Math.floor(event.clientX - row!.getBoundingClientRect().left),
				event.detail,
			);
		}
	});

	// The terminal's line is the edge between it and the panes over it.
	press(termStatus, () => {
		drag = (event) => {
			editor.term.rows =
				editor.term.shownRows -
				Math.floor(event.clientY - termStatus.getBoundingClientRect().top);
		};
	});
	press(sideDivider, () => {
		drag = (event) => {
			const width =
				Math.floor(event.clientX - treePane.getBoundingClientRect().left) + 1;
			sidebarWidth = Math.max(
				10,
				Math.min(Math.floor(window.innerWidth) - MIN_EDIT_WIDTH, width),
			);
		};
	});

	press(tabLine, (event) => {
		const tab = (event.target as Element).closest?.(".tab") as HTMLElement |
			null |
			undefined;
		if (tab) {
			Tabs.goTab(editor, Number(tab.dataset.index));
		}
	});

	on("mousemove", (event) => {
		if (!(event.buttons & 1)) {
			drag = undefined;
		}
		if (drag) {
			drag(event);
			render();
		}
	});

	on("mouseup", () => {
		drag = undefined;
	});

	on("wheel", (event) => {
		if (termPane.contains(event.target as Node)) {
			return;
		}
		event.preventDefault();
		if (editor.ui.picker) {
			editor.feed(event.deltaY > 0 ? "<Down>" : "<Up>");
			render();
			return;
		}
		const lines = Math.sign(event.deltaY) * 3;
		const target = paneAt(event);
		if (treePane.contains(event.target as Node)) {
			Sidebar.scrollTree(editor, lines);
		} else if (target) {
			Windows.withWindow(editor, target.id, () => {
				Screen.scrollLines(editor, lines);
				// The wheel turns in steps of its own, and each step drawn
				// on the spring would trail behind it: it scrolls as it's
				// turned.
				const motion = motions.get(target);
				if (motion) {
					const {top, skip} = editor.window;
					motions.set(target, {...motion, top, skip, shift: undefined});
				}
			});
		}
		render();
	});

	window.addEventListener(
		"resize",
		() => {
			render();
		},
		{signal},
	);

	root.focus();
	render();
	return render;
}
