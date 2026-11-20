import {type ChangedRange, type Input, type Parser, type SyntaxNode, type Tree, TreeFragment} from "@lezer/common";
import {highlightTree, tagHighlighter, tags} from "@lezer/highlight";
import {parser as cpp} from "@lezer/cpp";
import {parser as css} from "@lezer/css";
import {parser as go} from "@lezer/go";
import {configureNesting, parser as html} from "@lezer/html";
import {parser as java} from "@lezer/java";
import {parser as javascript} from "@lezer/javascript";
import {parser as json} from "@lezer/json";
import {parseCode, parser as markdown} from "@lezer/markdown";
import {parser as python} from "@lezer/python";
import {parser as rust} from "@lezer/rust";
import {parser as xml} from "@lezer/xml";
import {parser as yaml} from "@lezer/yaml";

export const GROUPS = [
	"comment",
	"constant",
	"special",
	"identifier",
	"statement",
	"preproc",
	"type",
	"title",
	"underlined",
	"error",
	"strong",
	"emphasis",
] as const;

type Group = (typeof GROUPS)[number];

export interface Span {
	line: number;
	from: number;
	to: number;
	group: Group;
}

const highlighter = tagHighlighter([
	{tag: [tags.comment, tags.quote], class: "comment"},
	{tag: [tags.literal, tags.monospace], class: "constant"},
	{tag: [tags.escape, tags.special(tags.string), tags.regexp], class: "special"},
	{tag: [tags.link, tags.url], class: "underlined"},
	{tag: [tags.keyword, tags.self, tags.tagName], class: "statement"},
	{tag: [tags.typeName, tags.className, tags.namespace, tags.attributeName], class: "type"},
	{tag: tags.function(tags.definition(tags.variableName)), class: "identifier"},
	{
		tag: [tags.meta, tags.processingInstruction, tags.documentMeta, tags.annotation],
		class: "preproc",
	},
	{tag: tags.heading, class: "title"},
	{tag: tags.strong, class: "strong"},
	{tag: tags.emphasis, class: "emphasis"},
	{tag: tags.invalid, class: "error"},
]);

// What a fenced block in Markdown calls its language, where that isn't the filetype.
const FENCE_NAMES: Record<string, string> = {
	js: "javascript", jsx: "javascriptreact", ts: "typescript", tsx: "typescriptreact", py: "python", rs: "rust",
	golang: "go", "c++": "cpp", h: "c", yml: "yaml", md: "markdown", htm: "html", svg: "xml",
};

const PARSERS: Record<string, () => Parser> = {
	javascript: () => javascript,
	javascriptreact: () => javascript.configure({dialect: "jsx"}),
	typescript: () => javascript.configure({dialect: "ts"}),
	typescriptreact: () => javascript.configure({dialect: "ts jsx"}),
	css: () => css,
	// A page's scripts and styles are read as what they are.
	html: () => html.configure({
		wrap: configureNesting([
			{tag: "script", attrs: (attrs) => !attrs.type || /javascript|module|babel/.test(attrs.type), parser: javascript},
			{tag: "script", attrs: (attrs) => /typescript/.test(attrs.type ?? ""), parser: javascript.configure({dialect: "ts"})},
			{tag: "style", parser: css},
		]),
	}),
	json: () => json,
	markdown: () => markdown.configure(parseCode({
		codeParser(info) {
			const name = info.trim().split(/[\s,{]/)[0].toLowerCase();
			const filetype = FENCE_NAMES[name] ?? name;
			return filetype === "markdown" ? null : PARSERS[filetype]?.() ?? null;
		},
	})),
	python: () => python,
	rust: () => rust,
	go: () => go,
	c: () => cpp,
	cpp: () => cpp,
	java: () => java,
	yaml: () => yaml,
	xml: () => xml,
};

export const FILETYPES = Object.keys(PARSERS);

const EXTENSIONS: Record<string, string> = {
	js: "javascript",
	mjs: "javascript",
	cjs: "javascript",
	jsx: "javascriptreact",
	ts: "typescript",
	mts: "typescript",
	cts: "typescript",
	tsx: "typescriptreact",
	css: "css",
	html: "html",
	htm: "html",
	json: "json",
	jsonc: "json",
	md: "markdown",
	markdown: "markdown",
	py: "python",
	pyi: "python",
	rs: "rust",
	go: "go",
	c: "c",
	h: "c",
	cc: "cpp",
	cpp: "cpp",
	cxx: "cpp",
	hpp: "cpp",
	hh: "cpp",
	java: "java",
	yaml: "yaml",
	yml: "yaml",
	xml: "xml",
	svg: "xml",
	plist: "xml",
};

export function detectFiletype(filename: string | undefined, firstLine: string): string {
	const extension = filename?.match(/\.([^./\\]+)$/)?.[1]?.toLowerCase();
	if (extension && EXTENSIONS[extension]) {
		return EXTENSIONS[extension];
	}
	const shebang = /^#!.*\b(node|deno|bun|tsx|python[0-9.]*)\b/.exec(firstLine);
	if (shebang) {
		return shebang[1].startsWith("python") ? "python" : "javascript";
	}
	return "";
}

class LinesInput implements Input {
	readonly lineChunks = true;
	readonly lines: string[] = [""];
	readonly starts: number[] = [0];
	length = 0;
	private lastLine = 0;

	update(from: number): void {
		const {lines, starts} = this;
		starts.length = lines.length;
		for (let i = Math.max(1, from); i < lines.length; i++) {
			starts[i] = starts[i - 1] + lines[i - 1].length + 1;
		}
		this.length = starts[lines.length - 1] + lines[lines.length - 1].length;
		this.lastLine = 0;
	}

	private lineAt(pos: number): number {
		const {starts} = this;
		let line = this.lastLine;
		if (line < starts.length && starts[line] <= pos && (line + 1 === starts.length || starts[line + 1] > pos)) {
			return line;
		}
		if (line + 1 < starts.length && starts[line + 1] <= pos && (line + 2 === starts.length || starts[line + 2] > pos)) {
			return (this.lastLine = line + 1);
		}
		let low = 0;
		let high = starts.length - 1;
		while (low < high) {
			line = (low + high + 1) >> 1;
			if (starts[line] <= pos) {
				low = line;
			} else {
				high = line - 1;
			}
		}
		return (this.lastLine = low);
	}

	chunk(from: number): string {
		if (from >= this.length) {
			return "";
		}
		const line = this.lineAt(from);
		const text = this.lines[line];
		const at = from - this.starts[line];
		return at < text.length ? (at ? text.slice(at) : text) : "\n";
	}

	read(from: number, to: number): string {
		let out = "";
		while (from < to) {
			const piece = this.chunk(from);
			out += piece.length > to - from ? piece.slice(0, to - from) : piece;
			from += piece.length;
		}
		return out;
	}
}

export class Syntax {
	filetype = "";
	private parser: Parser | undefined;
	private tree: Tree | undefined;
	private fragments: readonly TreeFragment[] = [];
	private input = new LinesInput();
	private version = -1;

	get parses(): boolean {
		return this.parser !== undefined;
	}

	setFiletype(filetype: string): void {
		if (filetype === this.filetype) {
			return;
		}
		this.filetype = filetype;
		this.parser = PARSERS[filetype]?.();
		this.tree = undefined;
		this.fragments = [];
		this.version = -1;
		this.input = new LinesInput();
	}

	update(lines: string[], version: number): void {
		if (version === this.version) {
			return;
		}
		this.version = version;
		const change = this.copyLines(lines.length ? lines : [""]);
		if (!this.parser || (!change && this.tree)) {
			return;
		}
		if (this.tree && change) {
			this.fragments = TreeFragment.applyChanges(TreeFragment.addTree(this.tree, this.fragments), [change]);
		}
		this.tree = this.parser.parse(this.input, this.fragments);
	}

	private copyLines(next: string[]): ChangedRange | undefined {
		const {input} = this;
		const old = input.lines;
		const shortest = Math.min(old.length, next.length);
		let first = 0;
		while (first < shortest && old[first] === next[first]) {
			first++;
		}
		let back = 0;
		while (first + back < shortest && old[old.length - 1 - back] === next[next.length - 1 - back]) {
			back++;
		}
		if (first === old.length && first === next.length) {
			return undefined;
		}
		const oldLength = input.length;
		const oldLast = old.length - back - 1;
		const nextLast = next.length - back - 1;
		let start = first < shortest ? input.starts[first] : input.starts[first - 1] + old[first - 1].length;
		let prefix = 0;
		let suffix = 0;
		if (first <= oldLast && first <= nextLast) {
			const a = old[first];
			const b = next[first];
			const max = Math.min(a.length, b.length);
			while (prefix < max && a.charCodeAt(prefix) === b.charCodeAt(prefix)) {
				prefix++;
			}
			const c = old[oldLast];
			const d = next[nextLast];
			const room = Math.min(c.length - (oldLast === first ? prefix : 0), d.length - (nextLast === first ? prefix : 0));
			while (suffix < room && c.charCodeAt(c.length - 1 - suffix) === d.charCodeAt(d.length - 1 - suffix)) {
				suffix++;
			}
		}
		start += prefix;
		const tail = back ? oldLength - input.starts[old.length - back] + (oldLast >= 0 && nextLast >= 0 ? 1 : 0) : 0;
		const oldCount = old.length;
		const grown = nextLast - oldLast;
		if (grown > 0) {
			old.length += grown;
		}
		old.copyWithin(nextLast + 1, oldLast + 1, oldCount);
		if (grown < 0) {
			old.length += grown;
		}
		for (let i = first; i <= nextLast; i++) {
			old[i] = next[i];
		}
		input.update(first);
		const newLength = input.length;
		const shared = Math.min(suffix + tail, oldLength - start, newLength - start);
		return {fromA: start, toA: oldLength - shared, fromB: start, toB: newLength - shared};
	}

	private position(offset: number): {line: number; col: number} {
		const {starts} = this.input;
		let low = 0;
		let high = starts.length - 1;
		while (low < high) {
			const middle = (low + high + 1) >> 1;
			if (starts[middle] <= offset) {
				low = middle;
			} else {
				high = middle - 1;
			}
		}
		return {line: low, col: offset - starts[low]};
	}

	enclosing(
		start: {line: number; col: number},
		end: {line: number; col: number},
	): {start: {line: number; col: number}; end: {line: number; col: number}} | undefined {
		if (!this.tree) {
			return undefined;
		}
		const {starts} = this.input;
		const from = starts[start.line] + start.col;
		const to = starts[end.line] + end.col;
		let node: SyntaxNode | null = this.tree.resolveInner(from, 1);
		while (node && (node.from > from || node.to < to || (node.from === from && node.to === to))) {
			node = node.parent;
		}
		return node ? {start: this.position(node.from), end: this.position(node.to)} : undefined;
	}

	private foldable(node: SyntaxNode): {from: number; to: number; comment: boolean; closer: boolean} | undefined {
		if (node.type.isTop || node.to <= node.from) {
			return undefined;
		}
		const {lines} = this.input;
		const charAt = (offset: number): string => {
			const {line, col} = this.position(offset);
			return lines[line][col] ?? "";
		};
		const first = charAt(node.from);
		const comment = node.name.includes("Comment") && first === "/";
		// A colon opens a Python body. Elsewhere it starts a type, whose
		// own brackets fold and leave their closing line showing.
		if (!comment && (first === ":" ? node.name !== "Body" : !"{[(<".includes(first))) {
			return undefined;
		}
		const from = this.position(node.from).line;
		const end = this.position(node.to);
		let to = end.col === 0 ? end.line - 1 : end.line;
		const closer = !comment && first !== ":";
		if (closer) {
			if (!"}])>".includes(charAt(node.to - 1))) {
				return undefined;
			}
			to--;
		}
		return to > from ? {from, to, comment, closer} : undefined;
	}

	// The blocks around a line, outermost first: each one's first line and
	// its last, which is its closing line when it has one.
	contextRanges(line: number): Array<{from: number; end: number}> {
		if (!this.tree || line >= this.input.starts.length) {
			return [];
		}
		const found = new Map<number, number>();
		let node: SyntaxNode | null = this.tree.resolveInner(this.input.starts[line], 1);
		for (; node; node = node.parent) {
			const range = this.foldable(node);
			const end = range ? range.to + (range.closer ? 1 : 0) : -1;
			if (range && !range.comment && range.from < line && end >= line) {
				found.set(range.from, Math.max(end, found.get(range.from) ?? -1));
			}
		}
		return [...found].map(([from, end]) => ({from, end})).sort((a, b) => a.from - b.from);
	}

	contextLines(line: number): number[] {
		return this.contextRanges(line).map((range) => range.from);
	}

	foldRanges(): Array<{from: number; to: number; closer: boolean}> {
		if (!this.tree) {
			return [];
		}
		const widest = new Map<number, {from: number; to: number; closer: boolean}>();
		this.tree.iterate({
			enter: (node) => {
				const range = this.foldable(node.node);
				if (range && range.to > range.from + 1 && range.to > (widest.get(range.from)?.to ?? -1)) {
					widest.set(range.from, {from: range.from, to: range.to, closer: range.closer});
				}
			},
		});
		const ranges = [...widest.values()].sort((a, b) => a.from - b.from);
		const open: Array<{from: number; to: number}> = [];
		const nested = ranges.filter((range) => {
			while (open.length && open[open.length - 1].to < range.from) {
				open.pop();
			}
			if (open.length && range.to > open[open.length - 1].to) {
				return false;
			}
			open.push(range);
			return true;
		});
		return nested;
	}

	spans(fromLine: number, toLine: number): Span[] {
		const spans: Span[] = [];
		const {starts, length} = this.input;
		if (!this.tree || fromLine >= starts.length) {
			return spans;
		}
		toLine = Math.min(toLine, starts.length - 1);
		const from = starts[fromLine];
		const to = toLine + 1 < starts.length ? starts[toLine + 1] - 1 : length;
		let line = fromLine;
		highlightTree(
			this.tree,
			highlighter,
			(start, end, classes) => {
				const group = classes.split(" ")[0] as Group;
				while (line > fromLine && starts[line] > start) line--;
				while (line + 1 < starts.length && starts[line + 1] <= start) line++;
				for (let l = line; l <= toLine && starts[l] < end; l++) {
					const lineEnd = l + 1 < starts.length ? starts[l + 1] - 1 : length;
					const a = Math.max(start, starts[l]);
					const b = Math.min(end, lineEnd);
					if (b > a) {
						spans.push({line: l, from: a - starts[l], to: b - starts[l], group});
					}
				}
			},
			from,
			to,
		);
		return spans;
	}
}
