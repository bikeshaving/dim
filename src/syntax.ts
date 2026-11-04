import {type Parser, type Tree, TreeFragment} from "@lezer/common";
import {highlightTree, tagHighlighter, tags} from "@lezer/highlight";
import {parser as css} from "@lezer/css";
import {parser as html} from "@lezer/html";
import {parser as javascript} from "@lezer/javascript";
import {parser as json} from "@lezer/json";
import {parser as markdown} from "@lezer/markdown";
import {parser as python} from "@lezer/python";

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
] as const;

export type Group = (typeof GROUPS)[number];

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
	{
		tag: [
			tags.function(tags.definition(tags.variableName)),
			tags.function(tags.variableName),
			tags.function(tags.propertyName),
		],
		class: "identifier",
	},
	{
		tag: [tags.meta, tags.processingInstruction, tags.documentMeta, tags.annotation],
		class: "preproc",
	},
	{tag: tags.heading, class: "title"},
	{tag: tags.invalid, class: "error"},
]);

const PARSERS: Record<string, () => Parser> = {
	javascript: () => javascript,
	javascriptreact: () => javascript.configure({dialect: "jsx"}),
	typescript: () => javascript.configure({dialect: "ts"}),
	typescriptreact: () => javascript.configure({dialect: "ts jsx"}),
	css: () => css,
	html: () => html,
	json: () => json,
	markdown: () => markdown,
	python: () => python,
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

export class Syntax {
	filetype = "";
	private parser: Parser | undefined;
	private tree: Tree | undefined;
	private fragments: readonly TreeFragment[] = [];
	private text = "";
	private version = -1;
	private lineStarts: number[] = [0];

	setFiletype(filetype: string): void {
		if (filetype === this.filetype) {
			return;
		}
		this.filetype = filetype;
		this.parser = PARSERS[filetype]?.();
		this.tree = undefined;
		this.fragments = [];
		this.version = -1;
	}

	update(lines: string[], version: number): void {
		if (version === this.version) {
			return;
		}
		const text = lines.join("\n");
		if (this.parser) {
			if (this.tree) {
				const old = this.text;
				const max = Math.min(old.length, text.length);
				let start = 0;
				while (start < max && old.charCodeAt(start) === text.charCodeAt(start)) {
					start++;
				}
				let oldEnd = old.length;
				let newEnd = text.length;
				while (
					oldEnd > start &&
					newEnd > start &&
					old.charCodeAt(oldEnd - 1) === text.charCodeAt(newEnd - 1)
				) {
					oldEnd--;
					newEnd--;
				}
				this.fragments = TreeFragment.applyChanges(
					TreeFragment.addTree(this.tree, this.fragments),
					[{fromA: start, toA: oldEnd, fromB: start, toB: newEnd}],
				);
			}
			this.tree = this.parser.parse(text, this.fragments);
		}
		this.text = text;
		this.version = version;
		this.lineStarts = [0];
		for (let i = 0; i < lines.length - 1; i++) {
			this.lineStarts.push(this.lineStarts[i] + lines[i].length + 1);
		}
	}

	spans(fromLine: number, toLine: number): Span[] {
		const spans: Span[] = [];
		if (!this.tree || fromLine >= this.lineStarts.length) {
			return spans;
		}
		const starts = this.lineStarts;
		toLine = Math.min(toLine, starts.length - 1);
		const from = starts[fromLine];
		const to = toLine + 1 < starts.length ? starts[toLine + 1] - 1 : this.text.length;
		let line = fromLine;
		highlightTree(
			this.tree,
			highlighter,
			(start, end, classes) => {
				const group = classes.split(" ")[0] as Group;
				while (line > fromLine && starts[line] > start) line--;
				while (line + 1 < starts.length && starts[line + 1] <= start) line++;
				for (let l = line; l <= toLine && starts[l] < end; l++) {
					const lineEnd = l + 1 < starts.length ? starts[l + 1] - 1 : this.text.length;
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
