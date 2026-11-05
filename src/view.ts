import type {TermDOM} from "@b9g/termdom";

import {charWidth, type Editor} from "./editor.ts";
import {GROUPS, Syntax} from "./syntax.ts";
import type {TreeRow} from "./tree.ts";

const TREE_WIDTH = 31;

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
	.pane.tree { border-right: 1px solid #585858; }
	.rows { flex: 1; overflow: hidden; }
	.row { white-space: pre; height: 1lh; overflow: hidden; }
	.eob { color: #5f87ff; }
	.nr { color: #808080; }
	.nr.current { color: #d7af00; }
	.status {
		display: flex; white-space: pre; height: 1lh; overflow: hidden;
		background-color: Highlight; color: HighlightText;
	}
	.status.current { font-weight: bold; }
	.status .name { flex: 1; overflow: hidden; }
	.status .ruler { width: 18ch; display: flex; }
	.cmd { display: flex; white-space: pre; height: 1lh; overflow: hidden; }
	.cmd .left { flex: 1; overflow: hidden; }
	.cmd .showcmd { width: 11ch; overflow: hidden; }
	.cmd .ruler { width: 18ch; display: flex; }
	.ruler .position { flex: 1; }
	.mode { font-weight: bold; }
	.error { background-color: #d70000; color: white; }

	::highlight(dim-visual) { background-color: Highlight; color: HighlightText; }
	::highlight(dim-search) { background-color: #d7af00; color: black; }
	::highlight(dim-special) { color: #5f87ff; }
	::highlight(dim-whitespace) { color: #5f87ff; }
	::highlight(dim-cursorline) { text-decoration-line: underline; }
	::highlight(dim-directory) { color: #5f87ff; }
	::highlight(dim-treeroot) { color: #d7af00; font-weight: bold; }

	::highlight(dim-comment) { color: #5fd7ff; }
	::highlight(dim-constant) { color: #ff87af; }
	::highlight(dim-special-syntax) { color: #ffaf5f; }
	::highlight(dim-identifier) { color: #5fffff; }
	::highlight(dim-statement) { color: #ffff5f; }
	::highlight(dim-preproc) { color: #d787ff; }
	::highlight(dim-type) { color: #87ff87; }
	::highlight(dim-title) { color: #ff87ff; font-weight: bold; }
	::highlight(dim-underlined) { color: #87afff; text-decoration-line: underline; }
	::highlight(dim-error) { background-color: #d70000; color: white; }

	@media (prefers-color-scheme: light) {
		::highlight(dim-comment) { color: #005fd7; }
		::highlight(dim-constant) { color: #d70000; }
		::highlight(dim-special-syntax) { color: #af5f00; }
		::highlight(dim-identifier) { color: #008787; }
		::highlight(dim-statement) { color: #875f00; }
		::highlight(dim-preproc) { color: #8700af; }
		::highlight(dim-type) { color: #008700; }
		::highlight(dim-title) { color: #af00af; }
		::highlight(dim-underlined) { color: #5f00d7; }
		::highlight(dim-directory) { color: #005fd7; }
		::highlight(dim-treeroot) { color: #875f00; }
		::highlight(dim-special) { color: #005fd7; }
		.eob { color: #005fd7; }
		.nr.current { color: #875f00; }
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

const INTRO = [
	"DIM - Dim IMitates vim",
	"",
	"version 0.0.0",
	"a vim clone written with TermDOM",
	"",
	"type  :q<Enter>         to exit",
	"type  :e file<Enter>    to open a file",
	"type  :NERDTree<Enter>  to browse files",
];

interface RowText {
	text: Text;
	offsets: number[];
}

export function mountView(term: TermDOM, editor: Editor): () => void {
	const {document, window} = term;
	const {CSS, Highlight, StaticRange} = window;

	const style = document.createElement("style");
	style.textContent = STYLE;
	document.head.append(style);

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
	highlight("cursorline", 2);
	highlight("search", 3);
	highlight("visual", 4);

	const element = (tag: string, className: string, ...children: Node[]): HTMLElement => {
		const node = document.createElement(tag);
		node.className = className;
		node.append(...children);
		return node;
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

	const treeRows = element("div", "rows");
	const treeStatus = element("div", "status");
	const treePane = element("div", "pane tree", treeRows, treeStatus);
	const editRows = element("div", "rows");
	const editName = element("span", "name");
	const editPosition = element("span", "position");
	const editPercent = element("span", "");
	const editStatus = element("div", "status", editName, element("span", "ruler", editPosition, editPercent));
	const editPane = element("div", "pane edit", editRows, editStatus);
	const main = element("div", "main", treePane, editPane);
	const left = element("span", "left");
	const showcmd = element("span", "showcmd");
	const position = element("span", "position");
	const percent = element("span", "");
	const cmd = element("div", "cmd", left, showcmd, element("span", "ruler", position, percent));
	const root = element("div", "dim", main, cmd);
	root.spellcheck = false;
	root.contentEditable = "true";
	document.body.replaceChildren(root);

	const syntax = new Syntax();
	let editRowElements: HTMLElement[] = [];
	let treeRowElements: HTMLElement[] = [];
	let caret: {node: Node; offset: number} | undefined;
	let windowTop = 0;
	let rowsTop = 0;
	let rowState = new WeakMap<HTMLElement, {key: string; row: RowText | undefined}>();
	let layoutWidth = 0;

	function rowsOf(container: HTMLElement, rows: HTMLElement[], count: number): HTMLElement[] {
		while (rows.length < count) {
			const row = element("div", "row");
			container.append(row);
			rows.push(row);
		}
		for (const row of rows.splice(count)) {
			row.remove();
		}
		return rows;
	}

	function layout(): {paneHeight: number} {
		const width = Math.max(1, Math.floor(window.innerWidth));
		const height = Math.max(3, Math.floor(window.innerHeight));
		const tree = editor.treeOpen ? editor.tree : undefined;
		const split = tree !== undefined;
		const paneHeight = Math.max(1, height - 1 - (split ? 1 : 0));
		const zoomed = split && tree.zoomed;
		const treeWidth = zoomed
			? width - 1
			: Math.min(TREE_WIDTH, Math.max(1, Math.floor((width - 1) / 2)));
		treePane.style.display = split ? "flex" : "none";
		treePane.style.width = `${treeWidth}ch`;
		editPane.style.display = zoomed ? "none" : "flex";
		editStatus.style.display = split ? "flex" : "none";
		layoutWidth = split ? treeWidth + 1 : 0;
		editor.setSize(Math.max(1, width - layoutWidth), paneHeight);
		editor.setTreeHeight(paneHeight);
		editRowElements = rowsOf(editRows, editRowElements, paneHeight);
		treeRowElements = rowsOf(treeRows, treeRowElements, split ? paneHeight : 0);
		return {paneHeight};
	}

	function addRange(name: string, node: Text, start: number, end: number): void {
		if (end <= start) {
			return;
		}
		highlight(name).add(
			new StaticRange({startContainer: node, startOffset: start, endContainer: node, endOffset: end}),
		);
	}

	function gutterLabel(line: number, gutter: number): {text: string; current: boolean} | undefined {
		if (!gutter) {
			return undefined;
		}
		const {number, relativenumber} = editor.options;
		const current = line === editor.cursor.line;
		let label: string;
		if (relativenumber && !current) {
			label = String(Math.abs(line - editor.cursor.line));
		} else if (relativenumber && !number) {
			label = "0";
		} else {
			label = String(line + 1);
		}
		const padded = relativenumber && number && current
			? label.padEnd(gutter - 1)
			: label.padStart(gutter - 1);
		return {text: padded + " ", current};
	}

	function bufferRow(line: number, gutter: number): {nodes: Node[]; row: RowText} {
		const nodes: Node[] = [];
		const label = gutterLabel(line, gutter);
		if (label) {
			nodes.push(span(label.text, label.current ? "nr current" : "nr"));
		}
		const source = editor.lines[line];
		const {tabstop, list} = editor.options;
		const trailing = list ? source.replace(/ +$/, "").length : source.length;
		const start = editor.left;
		const end = start + editor.textWidth();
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
				out += " ".repeat(Math.min(end, column + width) - Math.max(start, column));
			}
			column += width;
		}
		while (offsets.length <= source.length) {
			offsets.push(out.length);
		}
		if (column >= start && column < end) {
			out += " ";
		}
		const text = document.createTextNode(out);
		nodes.push(text);
		return {nodes, row: {text, offsets}};
	}

	function renderBuffer(paneHeight: number): void {
		const gutter = editor.gutterWidth();
		const top = editor.top;
		const bottom = Math.min(editor.last, top + paneHeight - 1);
		const rows = new Map<number, RowText>();
		shiftRows(top);
		const width = editor.textWidth();
		const {tabstop} = editor.options;
		editRowElements.forEach((rowElement, index) => {
			const line = top + index;
			if (line > editor.last) {
				if (rowState.get(rowElement)?.key !== "~") {
					rowElement.replaceChildren(span("~", "eob"));
					rowState.set(rowElement, {key: "~", row: undefined});
				}
				return;
			}
			const label = gutterLabel(line, gutter);
			const key = `${line}\u0000${label?.text ?? ""}\u0000${label?.current ?? ""}\u0000${editor.left}\u0000${width}\u0000${tabstop}\u0000${editor.options.list}\u0000${editor.lines[line]}`;
			const state = rowState.get(rowElement);
			if (state?.key === key && state.row) {
				rows.set(line, state.row);
				return;
			}
			const {nodes, row} = bufferRow(line, gutter);
			rowElement.replaceChildren(...nodes);
			rowState.set(rowElement, {key, row});
			rows.set(line, row);
		});

		const offsetOf = (row: RowText, col: number): number => {
			return col >= row.offsets.length ? row.text.data.length : row.offsets[col];
		};

		const mark = (name: string, line: number, from: number, to: number) => {
			const row = rows.get(line);
			if (!row) {
				return;
			}
			const length = row.text.data.length;
			addRange(name, row.text, offsetOf(row, from), Math.min(length, offsetOf(row, to)));
		};

		if (editor.syntax && editor.filetype) {
			syntax.setFiletype(editor.filetype);
			syntax.update(editor.lines, editor.revision);
			for (const piece of syntax.spans(top, bottom)) {
				mark(piece.group === "special" ? "special-syntax" : piece.group, piece.line, piece.from, piece.to);
			}
		}

		for (const line of rows.keys()) {
			const source = editor.lines[line];
			const {list} = editor.options;
			const trailing = source.replace(/ +$/, "").length;
			for (let i = 0; i < source.length; i++) {
				const code = source.charCodeAt(i);
				if ((code < 0x20 && code !== 9) || code === 0x7f) {
					mark("special", line, i, i + 1);
				} else if (list && (code === 9 || code === 0xa0 || (code === 32 && i >= trailing))) {
					mark("whitespace", line, i, i + 1);
				}
			}
		}

		const search = editor.options.hlsearch && editor.highlight ? editor.searchRegExp() : undefined;
		if (search) {
			for (const line of rows.keys()) {
				for (const match of editor.lines[line].matchAll(search)) {
					if (match[0].length) {
						mark("search", line, match.index, match.index + match[0].length);
					}
				}
			}
		}

		if (editor.mode === "visual" || editor.mode === "visual-line") {
			const range = editor.visualRange();
			for (const line of rows.keys()) {
				const length = editor.lines[line].length;
				if (range.linewise) {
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

		if (editor.focus === "editor" && editor.mode !== "cmdline") {
			const row = rows.get(editor.cursor.line);
			if (row) {
				const {col} = editor.cursor;
				const source = editor.lines[editor.cursor.line];
				const length = row.text.data.length;
				let offset = offsetOf(row, col);
				const insert = editor.mode === "insert" || editor.mode === "replace";
				if (!insert && source[col] === "\t") {
					offset = Math.min(length - 1, (row.offsets[col + 1] ?? offset + 1) - 1);
				}
				caret = {node: row.text, offset: Math.min(offset, length)};
			}
		}
	}

	function shiftRows(top: number): void {
		const delta = top - rowsTop;
		const count = editRowElements.length;
		if (delta > 0 && delta < count) {
			const moved = editRowElements.splice(0, delta);
			editRows.append(...moved);
			editRowElements.push(...moved);
		} else if (delta < 0 && -delta < count) {
			const moved = editRowElements.splice(count + delta, -delta);
			editRows.prepend(...moved);
			editRowElements.unshift(...moved);
		}
		rowsTop = top;
	}

	function renderIntro(): void {
		for (const row of editRowElements) {
			rowState.delete(row);
		}
		const top = Math.max(0, Math.floor((editRowElements.length - INTRO.length) / 2));
		const width = Math.max(1, Math.floor(window.innerWidth));
		editRowElements.forEach((row, index) => {
			if (index === 0) {
				const text = document.createTextNode(" ");
				row.replaceChildren(text);
				caret = {node: text, offset: 0};
				return;
			}
			const line = INTRO[index - top];
			if (line === undefined) {
				row.replaceChildren(span("~", "eob"));
				return;
			}
			const pad = Math.max(1, Math.floor((width - line.length) / 2));
			row.replaceChildren(span("~", "eob"), document.createTextNode(" ".repeat(pad - 1) + line));
		});
	}

	function treeRowText(row: TreeRow, rootPath: string): {text: string; name: number; kind: string} {
		switch (row.kind) {
			case "help":
				return {text: row.text, name: 0, kind: "comment"};
			case "blank":
				return {text: "", name: 0, kind: ""};
			case "up":
				return {text: ".. (up a dir)", name: 0, kind: "directory"};
			case "root":
				return {text: rootPath.endsWith("/") ? rootPath : `${rootPath}/`, name: 0, kind: "treeroot"};
			case "node": {
				const {node} = row;
				const indent = "  ".repeat(node.depth);
				if (node.directory) {
					const arrow = editor.tree?.expanded.has(node.path) ? "▾ " : "▸ ";
					return {text: `${indent}${arrow}${node.name}/`, name: indent.length + 2, kind: "directory"};
				}
				return {text: `${indent}  ${node.name}`, name: indent.length + 2, kind: ""};
			}
		}
	}

	function renderTree(): void {
		const tree = editor.tree;
		if (!tree || !editor.treeOpen) {
			return;
		}
		treeRowElements.forEach((rowElement, index) => {
			const at = tree.top + index;
			const row = tree.rows[at];
			if (!row) {
				rowElement.replaceChildren(span("~", "eob"));
				return;
			}
			const info = treeRowText(row, tree.root);
			const text = document.createTextNode(info.text + " ");
			rowElement.replaceChildren(text);
			if (info.kind) {
				addRange(info.kind, text, 0, info.text.length);
			}
			if (at === tree.cursor) {
				addRange("cursorline", text, 0, info.text.length);
				if (editor.treeFocused && editor.mode !== "cmdline") {
					caret = {node: text, offset: Math.min(info.name, info.text.length)};
				}
			}
		});
		treeStatus.className = editor.treeFocused ? "status current" : "status";
		treeStatus.textContent = tree.root;
	}

	function renderStatus(): void {
		editStatus.className = editor.focus === "editor" ? "status current" : "status";
		const name = editor.filename ?? "[No Name]";
		editName.textContent = `${name}${editor.modified ? " [+]" : ""}`;
		const info = editor.ruler();
		editPosition.textContent = info.position;
		editPercent.textContent = info.percent;
	}

	function renderCmd(): void {
		const split = editor.treeOpen && editor.tree !== undefined;
		if (editor.mode === "cmdline") {
			const {type, text: value, cursor} = editor.cmdline;
			const text = document.createTextNode(`${type}${value} `);
			left.replaceChildren(text);
			caret = {node: text, offset: 1 + cursor};
			showcmd.textContent = "";
			position.textContent = "";
			percent.textContent = "";
			return;
		}
		const nodes: Array<HTMLElement | Text> = [];
		const message = editor.message;
		const modeName = {
			insert: "-- INSERT --",
			replace: "-- REPLACE --",
			visual: "-- VISUAL --",
			"visual-line": "-- VISUAL LINE --",
			normal: "",
			cmdline: "",
		}[editor.mode];
		if (message) {
			const room = Math.max(1, Math.floor(window.innerWidth) - (split ? 11 : 29));
			const text = message.text.length > room
				? `<${message.text.slice(message.text.length - room + 1)}`
				: message.text;
			nodes.push(span(text, message.error ? "error" : ""));
		} else if (modeName) {
			nodes.push(span(modeName, "mode"));
		}
		if (editor.recording) {
			nodes.push(span(`recording @${editor.recording.register}`, ""));
		}
		left.replaceChildren(...nodes);
		const pending = editor.treeFocused ? (editor.tree?.pending ?? []) : editor.pending;
		showcmd.textContent = pending.join("").slice(-10);
		if (split) {
			position.textContent = "";
			percent.textContent = "";
		} else {
			const info = editor.ruler();
			position.textContent = info.position;
			percent.textContent = info.percent;
		}
	}

	function render(): void {
		const {paneHeight} = layout();
		for (const value of highlights.values()) {
			value.clear();
		}
		caret = undefined;
		if (editor.untouched && editor.mode === "normal" && !editor.treeOpen) {
			renderIntro();
		} else {
			renderBuffer(paneHeight);
		}
		renderTree();
		renderStatus();
		renderCmd();
		root.className = `dim ${editor.mode}`;
		const target = caret as {node: Node; offset: number} | undefined;
		if (target) {
			const host = (target.node instanceof window.Element ? target.node : target.node.parentElement)
				?.closest("[contenteditable]") as HTMLElement | null;
			if (host && document.activeElement !== host) {
				host.focus();
			}
			document.getSelection()?.collapse(target.node, target.offset);
		}
		const name = editor.filename ?? "[No Name]";
		document.title = `${name}${editor.modified ? " +" : ""} - DIM`;
	}

	document.addEventListener("keydown", (event) => {
		if (event.ctrlKey && event.key === "l") {
			rowState = new WeakMap();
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
		event.preventDefault();
		editor.feed(key);
		render();
	});

	root.addEventListener("beforeinput", (event) => {
		event.preventDefault();
	});

	document.addEventListener("paste", (event) => {
		event.preventDefault();
		editor.paste(event.clipboardData?.getData("text/plain") ?? "");
		render();
	});

	main.addEventListener("mousedown", (event) => {
		event.preventDefault();
		const row = Math.floor(event.clientY);
		const x = Math.floor(event.clientX);
		if (row >= editRowElements.length) {
			return;
		}
		if (editor.treeOpen && x < layoutWidth) {
			editor.clickTree(row, x, event.detail);
		} else {
			const column = x - layoutWidth - editor.gutterWidth() + editor.left;
			editor.click(editor.top + row, Math.max(0, column));
		}
		render();
	});

	document.addEventListener("wheel", (event) => {
		event.preventDefault();
		const lines = Math.sign(event.deltaY) * 3;
		if (editor.treeOpen && Math.floor(event.clientX) < layoutWidth) {
			editor.scrollTree(lines);
		} else {
			editor.scrollLines(lines);
		}
		render();
	});

	window.addEventListener("resize", () => {
		render();
	});

	root.focus();
	render();
	return render;
}
