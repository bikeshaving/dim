import {existsSync, readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {brotliDecompressSync} from "node:zlib";

import {Edit, Language, type Node, Parser, type Tree} from "web-tree-sitter";

await Parser.init();

export const GROUPS = [
	"comment",
	"string",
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
	"diff-add",
	"diff-delete",
] as const;

type Group = (typeof GROUPS)[number];

export interface Span {
	line: number;
	from: number;
	to: number;
	group: Group;
}

// The grammar that reads each filetype, by the name of its file in
// grammars/, where each is WebAssembly packed with Brotli.
const GRAMMARS: Record<string, string> = {
	javascript: "javascript",
	javascriptreact: "javascript",
	typescript: "typescript",
	typescriptreact: "tsx",
	css: "css",
	scss: "scss",
	html: "html",
	vue: "vue",
	svelte: "svelte",
	json: "json",
	markdown: "markdown",
	python: "python",
	rust: "rust",
	go: "go",
	c: "c",
	cpp: "cpp",
	cs: "c_sharp",
	java: "java",
	kotlin: "kotlin",
	scala: "scala",
	swift: "swift",
	dart: "dart",
	ruby: "ruby",
	php: "php",
	perl: "perl",
	lua: "lua",
	sh: "bash",
	elixir: "elixir",
	erlang: "erlang",
	haskell: "haskell",
	lean: "lean",
	elm: "elm",
	clojure: "clojure",
	r: "r",
	zig: "zig",
	nix: "nix",
	sql: "sql",
	graphql: "graphql",
	prisma: "prisma",
	solidity: "solidity",
	yaml: "yaml",
	toml: "toml",
	xml: "xml",
	make: "make",
	dockerfile: "dockerfile",
	terraform: "hcl",
	nginx: "nginx",
	groovy: "groovy",
	ps1: "powershell",
	eruby: "embedded_template",
	cmake: "cmake",
	diff: "diff",
	fish: "fish",
	dosini: "ini",
	jproperties: "properties",
	proto: "proto",
	lisp: "commonlisp",
	julia: "julia",
	ocaml: "ocaml",
	ocamlinterface: "ocaml_interface",
	fsharp: "fsharp",
	fsharpsignature: "fsharp_signature",
	objc: "objc",
	dtd: "dtd",
	gitignore: "gitignore",
	gitattributes: "gitattributes",
};

const GRAMMAR_DIR = fileURLToPath(new URL("../grammars/", import.meta.url));

const languages = new Map<string, Language | undefined>();

function language(grammar: string): Language | undefined {
	if (!languages.has(grammar)) {
		let found: Language | undefined;
		try {
			found = Language.loadSync(
				new WebAssembly.Module(
					brotliDecompressSync(
						readFileSync(`${GRAMMAR_DIR}${grammar}.wasm.br`),
					),
				),
			);
		} catch (_err) {
			found = undefined;
		}
		languages.set(grammar, found);
	}
	return languages.get(grammar);
}

const parsers = new Map<string, Parser | undefined>();

// One parser for each grammar, shared by everything that reads it.
export function parserFor(grammar: string): Parser | undefined {
	if (!parsers.has(grammar)) {
		const found = language(grammar);
		let parser: Parser | undefined;
		if (found) {
			parser = new Parser();
			parser.setLanguage(found);
		}
		parsers.set(grammar, parser);
	}
	return parsers.get(grammar);
}

export function grammarFor(filetype: string): string | undefined {
	return GRAMMARS[filetype];
}

export const FILETYPES = Object.keys(GRAMMARS).filter((filetype) =>
	existsSync(`${GRAMMAR_DIR}${GRAMMARS[filetype]}.wasm.br`));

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
	scss: "scss",
	html: "html",
	htm: "html",
	vue: "vue",
	svelte: "svelte",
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
	cs: "cs",
	java: "java",
	kt: "kotlin",
	kts: "kotlin",
	scala: "scala",
	sc: "scala",
	swift: "swift",
	dart: "dart",
	rb: "ruby",
	rake: "ruby",
	gemspec: "ruby",
	php: "php",
	pl: "perl",
	pm: "perl",
	lua: "lua",
	sh: "sh",
	bash: "sh",
	zsh: "sh",
	ex: "elixir",
	exs: "elixir",
	erl: "erlang",
	hrl: "erlang",
	hs: "haskell",
	lean: "lean",
	elm: "elm",
	clj: "clojure",
	cljs: "clojure",
	cljc: "clojure",
	edn: "clojure",
	r: "r",
	zig: "zig",
	nix: "nix",
	sql: "sql",
	graphql: "graphql",
	gql: "graphql",
	prisma: "prisma",
	sol: "solidity",
	yaml: "yaml",
	yml: "yaml",
	toml: "toml",
	xml: "xml",
	svg: "xml",
	plist: "xml",
	mk: "make",
	tf: "terraform",
	hcl: "terraform",
	gradle: "groovy",
	groovy: "groovy",
	ps1: "ps1",
	erb: "eruby",
	cmake: "cmake",
	diff: "diff",
	patch: "diff",
	fish: "fish",
	ini: "dosini",
	cfg: "dosini",
	properties: "jproperties",
	proto: "proto",
	lisp: "lisp",
	cl: "lisp",
	jl: "julia",
	ml: "ocaml",
	mli: "ocamlinterface",
	fs: "fsharp",
	fsx: "fsharp",
	fsi: "fsharpsignature",
	m: "objc",
	mm: "objc",
	dtd: "dtd",
};

// Files known by their whole name.
const NAMES: Record<string, string> = {
	makefile: "make",
	gnumakefile: "make",
	dockerfile: "dockerfile",
	containerfile: "dockerfile",
	gemfile: "ruby",
	rakefile: "ruby",
	".bashrc": "sh",
	".zshrc": "sh",
	".profile": "sh",
	".bash_profile": "sh",
	".zprofile": "sh",
	"nginx.conf": "nginx",
	"cmakelists.txt": "cmake",
	".gitignore": "gitignore",
	".dockerignore": "gitignore",
	".npmignore": "gitignore",
	".gitattributes": "gitattributes",
	".gitconfig": "dosini",
	".editorconfig": "dosini",
	".npmrc": "dosini",
};

const SHEBANGS: Array<[RegExp, string]> = [
	[/^(node|deno|bun|tsx)$/, "javascript"],
	[/^python[0-9.]*$/, "python"],
	[/^(sh|bash|zsh|dash|ksh)$/, "sh"],
	[/^ruby$/, "ruby"],
	[/^perl$/, "perl"],
	[/^lua$/, "lua"],
	[/^php$/, "php"],
];

export function detectFiletype(
	filename: string | undefined,
	firstLine: string,
): string {
	const base = (filename ?? "").match(/[^/\\]+$/)?.[0].toLowerCase();
	if (base && NAMES[base]) {
		return NAMES[base];
	}
	const extension = (base ?? "").match(/\.([^.]+)$/)?.[1];
	if (extension && EXTENSIONS[extension]) {
		return EXTENSIONS[extension];
	}
	if (base?.startsWith("dockerfile.")) {
		return "dockerfile";
	}
	if (firstLine.startsWith("#!")) {
		// #!/usr/bin/env -S node --flag runs node.
		const words = firstLine
			.slice(2)
			.trim()
			.split(/\s+/)
			.map((word) => word.replace(/^.*\//, ""));
		const name = words[0] === "env"
			? words
				.slice(1)
				.find((word) => !word.startsWith("-") && !word.includes("=")) ?? ""
			: words[0];
		return SHEBANGS.find(([pattern]) => pattern.test(name))?.[1] ?? "";
	}
	return "";
}

// What a fenced block in Markdown calls its language, where that isn't the filetype.
const FENCE_NAMES: Record<string, string> = {
	js: "javascript",
	jsx: "javascriptreact",
	ts: "typescript",
	tsx: "typescriptreact",
	py: "python",
	rs: "rust",
	golang: "go",
	"c++": "cpp",
	h: "c",
	yml: "yaml",
	md: "markdown",
	htm: "html",
	svg: "xml",
	bash: "sh",
	shell: "sh",
	zsh: "sh",
	console: "sh",
	rb: "ruby",
	"c#": "cs",
	csharp: "cs",
	kt: "kotlin",
	hs: "haskell",
	docker: "dockerfile",
	makefile: "make",
	tf: "terraform",
	hcl: "terraform",
	powershell: "ps1",
	ex: "elixir",
};

// The text a parser reads, kept as the buffer's lines.
class LinesInput {
	readonly lines: string[];
	readonly starts: number[];
	length: number;
	lastLine: number;

	constructor() {
		this.lines = [""];
		this.starts = [0];
		this.length = 0;
		this.lastLine = 0;
	}

	update(from: number): void {
		const {lines, starts} = this;
		starts.length = lines.length;
		for (let i = Math.max(1, from); i < lines.length; i++) {
			starts[i] = starts[i - 1] + lines[i - 1].length + 1;
		}
		this.length = starts[lines.length - 1] + lines[lines.length - 1].length;
		this.lastLine = 0;
	}

	lineAt(pos: number): number {
		const {starts} = this;
		let line = this.lastLine;
		if (
			line < starts.length &&
			starts[line] <= pos &&
			(line + 1 === starts.length || starts[line + 1] > pos)
		) {
			return line;
		}
		if (
			line + 1 < starts.length &&
			starts[line + 1] <= pos &&
			(line + 2 === starts.length || starts[line + 2] > pos)
		) {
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
			if (!piece) {
				break;
			}
			out += piece.length > to - from ? piece.slice(0, to - from) : piece;
			from += piece.length;
		}
		return out;
	}
}

interface Change {
	fromA: number;
	toA: number;
	fromB: number;
	toB: number;
}

function position(
	offset: number,
	starts: number[],
): {line: number; col: number} {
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

const WORD = /^[A-Za-z_]+$/;
const VALUES = /^(true|false|null|nil|none|undefined|nullptr)$/i;
const DEFINES = /^(function|method|generator_function|func|constructor|singleton_method|sub|proc)(_\w+)?_(definition|declaration|item|signature|statement)$|^(function|method|function_signature|method_signature|abstract_method_signature|function_signature_item|local_function|function_definition_statement)$/;
const NAMES_TYPE = /^(class|struct|enum|interface|trait|union|type_alias|object|record|module|namespace|protocol|impl|mod)(_\w+)?_(declaration|definition|item|specifier|statement)$|^(class|module|type_spec|type_alias_declaration|struct_item|enum_item|trait_item)$/;
const LITERAL = /^(number|integer|float|int|decimal|hex|octal|binary|imaginary|rational|complex|boolean|bool|nil|null|none|date|time|local_date|local_time|offset_date_time|local_date_time|unit|color)(_literal|_value|_scalar)?$|^[a-z_]+_literal$|^(simple_|bare_)?symbol$|^keyword_literal$/;
const STRINGY = /string|^heredoc_(body|content)$|quoted?_scalar$|^block_scalar$|^(quoted_)?attribute_value$|^AttValue$|^(char|character|rune)(_literal)?$|^raw_text_literal$|^code_span$|^(indented|fenced)_code_block$|^quoted_(key|content|argument)$|^(str|char|regex)_lit$/;
const NOT_STRING = /^string_scalar$|_type$|^string_array$|_start$|_end$|_delimiter$/;
const CODE_INSIDE = /interpolation|^template_substitution$|^command_substitution$|^format_expression$|^embedded/;

// Node types that mean the same in every grammar that has them.
const TYPES: Record<string, Group> = {
	true: "constant",
	false: "constant",
	null: "constant",
	none: "constant",
	nil: "constant",
	undefined: "constant",
	this: "statement",
	self: "statement",
	super: "statement",
	type_identifier: "type",
	primitive_type: "type",
	predefined_type: "type",
	builtin_type: "type",
	sized_type_specifier: "type",
	integral_type: "type",
	floating_point_type: "type",
	boolean_type: "type",
	void_type: "type",
	tag_name: "statement",
	attribute_name: "type",
	escape_sequence: "special",
	regex: "special",
	regex_pattern: "special",
	hash_bang_line: "comment",
	doctype: "preproc",
	decorator: "preproc",
	marker_annotation: "preproc",
	attribute_item: "preproc",
	inner_attribute_item: "preproc",
	preproc_directive: "preproc",
	PI: "preproc",
	XMLDecl: "preproc",
	php_tag: "preproc",
	anchor: "preproc",
	tag: "type",
	// CSS
	class_name: "type",
	id_name: "type",
	at_keyword: "statement",
	important: "statement",
	integer_value: "constant",
	float_value: "constant",
	color_value: "constant",
	// Markdown
	atx_heading: "title",
	setext_heading: "title",
	emphasis: "emphasis",
	strong_emphasis: "strong",
	block_quote: "comment",
	link_destination: "underlined",
	uri_autolink: "underlined",
	email_autolink: "underlined",
	list_marker_minus: "preproc",
	list_marker_plus: "preproc",
	list_marker_star: "preproc",
	list_marker_dot: "preproc",
	list_marker_parenthesis: "preproc",
	thematic_break: "preproc",
	block_quote_marker: "preproc",
	fenced_code_block_delimiter: "preproc",
	info_string: "preproc",
	emphasis_delimiter: "preproc",
	code_span_delimiter: "preproc",
	html_block: "preproc",
	// A patch.
	addition: "diff-add",
	deletion: "diff-delete",
	location: "statement",
	old_file: "preproc",
	new_file: "preproc",
	// The name of an INI section.
	section_name: "type",
	// A Makefile's targets.
	targets: "identifier",
	// SQL writes its keywords as named nodes.
	keyword: "statement",
};

// Nodes taken whole: nothing inside them is looked at.
const WHOLE = new Set([
	"attribute_item",
	"inner_attribute_item",
	"doctype",
	"regex",
	"link_destination",
	"info_string",
	"PI",
	"XMLDecl",
]);

interface Seen {
	type: string;
	named: boolean;
	field: string | null;
	parent: string;
	leaf: boolean;
}

// The group a node shows in, undefined for none of its own, null for a
// place inside a string where code begins again, and false for a node
// that shows as nothing, whatever is inside it.
function groupOf({type, named, field, parent, leaf}: Seen): Group |
	null |
	undefined |
	false {
	if (!named) {
		// A word is a keyword, unless it is all there is to a node that has
		// a group of its own: the int of a type, the NULL of a null.
		if (WORD.test(type)) {
			return parent in TYPES
				? undefined
				: VALUES.test(type) ? "constant" : "statement";
		}
		if (/^#\w+$/.test(type)) {
			return "preproc";
		}
		if (/^@[\w-]+$/.test(type)) {
			return "statement";
		}
		if (
			type === "@" &&
			/^(decorator|annotation|marker_annotation|attribute)$/.test(parent)
		) {
			return "preproc";
		}
		return undefined;
	}
	if (/comment/i.test(type)) {
		return "comment";
	}
	const known = TYPES[type];
	if (known) {
		return known;
	}
	if (type.startsWith("keyword_")) {
		return "statement";
	}
	if (CODE_INSIDE.test(type)) {
		return null;
	}
	if (/^(num|kwd|bool|nil)_lit$/.test(type)) {
		return "constant";
	}
	if (STRINGY.test(type) && !NOT_STRING.test(type)) {
		// What names a value in JSON and its kin isn't shown as one.
		return field === "key" ? false : "string";
	}
	if (leaf && LITERAL.test(type)) {
		return "constant";
	}
	if (field === "name" && DEFINES.test(parent)) {
		return "identifier";
	}
	// Lean names a declaration's node after its keyword.
	if (
		field === "name" &&
		/^(def|theorem|abbrev|instance|opaque|axiom)$/.test(parent)
	) {
		return "identifier";
	}
	if (
		field === "name" && /^(structure|inductive|class_inductive)$/.test(parent)
	) {
		return "type";
	}
	if (field === "declarator" && parent === "function_declarator" && leaf) {
		return "identifier";
	}
	if (field === "name" && NAMES_TYPE.test(parent)) {
		return "type";
	}
	if (
		field === "name" &&
		/^jsx_(opening|closing|self_closing)_element$/.test(parent)
	) {
		return "statement";
	}
	if (type === "Name" && /^(STag|ETag|EmptyElemTag)$/.test(parent)) {
		return "statement";
	}
	if (type === "Name" && parent === "Attribute") {
		return "type";
	}
	// CMake names its keywords as nodes of their own.
	if (
		leaf && /_command$/.test(parent) && WORD.test(type) && type !== "identifier"
	) {
		return "statement";
	}
	if (type === "alias" && parent === "flow_node") {
		return "preproc";
	}
	// The name of a TOML table.
	if (/^table(_array_element)?$/.test(parent) && /_key$/.test(type)) {
		return "type";
	}
	if (
		leaf &&
		type === "identifier" &&
		/^(decorator|marker_annotation|annotation)$/.test(parent)
	) {
		return "preproc";
	}
	return undefined;
}

// A part of the text read by another grammar than the file's: a fenced
// block in Markdown, a script in a page.
interface Layer {
	key: string;
	tree: Tree;
	from: number;
	to: number;
	// A layer of code replaces what its host shows there; Markdown's
	// inline text only adds to it.
	covers: boolean;
}

interface Injection {
	grammar: string;
	ranges: Array<{from: number; to: number}>;
	covers: boolean;
}

export class Syntax {
	filetype: string;
	grammar: string | undefined;
	parser: Parser | undefined;
	tree: Tree | undefined;
	layers: Layer[];
	input: LinesInput;
	version: number;

	constructor() {
		this.filetype = "";
		this.layers = [];
		this.input = new LinesInput();
		this.version = -1;
	}

	get parses(): boolean {
		return this.parser !== undefined;
	}

	setFiletype(filetype: string): void {
		if (filetype === this.filetype) {
			return;
		}
		this.filetype = filetype;
		this.grammar = GRAMMARS[filetype];
		this.parser = this.grammar ? parserFor(this.grammar) : undefined;
		this.drop();
		this.version = -1;
		this.input = new LinesInput();
	}

	drop(): void {
		this.tree?.delete();
		this.tree = undefined;
		for (const layer of this.layers) {
			layer.tree.delete();
		}
		this.layers = [];
	}

	update(lines: string[], version: number): void {
		if (version === this.version) {
			return;
		}
		this.version = version;
		const before = this.tree ? this.input.starts.slice() : [];
		const change = this.copyLines(lines.length ? lines : [""]);
		if (!this.parser || (!change && this.tree)) {
			return;
		}
		const old = this.tree;
		if (old && change) {
			const point = (
				offset: number,
				starts: number[],
			): {row: number; column: number} => {
				const {line, col} = position(offset, starts);
				return {row: line, column: col};
			};
			const edit = new Edit({
				startIndex: change.fromA,
				oldEndIndex: change.toA,
				newEndIndex: change.toB,
				startPosition: point(change.fromA, before),
				oldEndPosition: point(change.toA, before),
				newEndPosition: point(change.toB, this.input.starts),
			});
			old.edit(edit);
			for (const layer of this.layers) {
				layer.tree.edit(edit);
			}
		}
		// The parser is shared, and may have read other ranges last.
		this.parser.reset();
		this.tree =
			this.parser.parse((index) => this.input.chunk(index) || undefined, old, {
				includedRanges: [],
			}) ?? undefined;
		old?.delete();
		this.inject();
	}

	copyLines(next: string[]): Change | undefined {
		const {input} = this;
		const old = input.lines;
		const shortest = Math.min(old.length, next.length);
		let first = 0;
		while (first < shortest && old[first] === next[first]) {
			first++;
		}
		let back = 0;
		while (
			first + back < shortest &&
			old[old.length - 1 - back] === next[next.length - 1 - back]
		) {
			back++;
		}
		if (first === old.length && first === next.length) {
			return undefined;
		}
		const oldLength = input.length;
		const oldLast = old.length - back - 1;
		const nextLast = next.length - back - 1;
		let start = first < shortest
			? input.starts[first]
			: input.starts[first - 1] + old[first - 1].length;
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
			const room = Math.min(
				c.length - (oldLast === first ? prefix : 0),
				d.length - (nextLast === first ? prefix : 0),
			);
			while (
				suffix < room &&
				c.charCodeAt(c.length - 1 - suffix) ===
				d.charCodeAt(d.length - 1 - suffix)
			) {
				suffix++;
			}
		}
		start += prefix;
		const tail = back
			? oldLength -
				input.starts[old.length - back] +
				(oldLast >= 0 && nextLast >= 0 ? 1 : 0)
			: 0;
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
		const shared = Math.min(
			suffix + tail,
			oldLength - start,
			newLength - start,
		);
		return {
			fromA: start,
			toA: oldLength - shared,
			fromB: start,
			toB: newLength - shared,
		};
	}

	// The parts of the tree that another grammar reads.
	injections(): Injection[] {
		const root = this.tree!.rootNode;
		const found: Injection[] = [];
		const span = (node: Node): {from: number; to: number} => ({
			from: node.startIndex,
			to: node.endIndex,
		});
		if (this.grammar === "markdown") {
			const inline = root
				.descendantsOfType("inline")
				.flatMap((node) => (node ? [span(node)] : []));
			if (inline.length) {
				found.push({grammar: "markdown_inline", ranges: inline, covers: false});
			}
			for (const block of root.descendantsOfType("fenced_code_block")) {
				const info = block?.descendantsOfType("language")[0];
				const content = block?.descendantsOfType("code_fence_content")[0];
				const name = info
					? this.input.read(info.startIndex, info.endIndex).toLowerCase()
					: "";
				const grammar = GRAMMARS[FENCE_NAMES[name] ?? name];
				if (content && grammar && grammar !== "markdown") {
					found.push({grammar, ranges: [span(content)], covers: true});
				}
			}
		} else if (
			this.grammar === "html" ||
			this.grammar === "vue" ||
			this.grammar === "svelte"
		) {
			for (const element of root.descendantsOfType([
				"script_element",
				"style_element",
			])) {
				const text = element?.descendantsOfType("raw_text")[0];
				if (!element || !text) {
					continue;
				}
				const tag = element.child(0);
				const opening = tag
					? this.input.read(tag.startIndex, tag.endIndex)
					: "";
				const script = element.type === "script_element";
				if (
					script &&
					/type\s*=\s*["']?(?!module|text\/javascript|text\/babel|application\/javascript)[\w/+-]+/.test(
						opening,
					) &&
					!/typescript|\bts\b/.test(opening)
				) {
					continue;
				}
				const grammar = !script
					? (/lang\s*=\s*["']?scss/.test(opening) ? "scss" : "css")
					: /typescript|lang\s*=\s*["']?ts/.test(opening)
					? "typescript"
					: "javascript";
				found.push({grammar, ranges: [span(text)], covers: true});
			}
		}
		return found;
	}

	// Each layer is read again from the tree it had, which has been told
	// of the edit: the nth block of a grammar from the nth before.
	inject(): void {
		const kept = new Map(this.layers.map((layer) => [layer.key, layer]));
		const layers: Layer[] = [];
		const counts = new Map<string, number>();
		const {starts} = this.input;
		const point = (offset: number): {row: number; column: number} => {
			const {line, col} = position(offset, starts);
			return {row: line, column: col};
		};
		for (const {
			grammar,
			ranges,
			covers,
		} of this.tree ? this.injections() : []) {
			const parser = parserFor(grammar);
			if (!parser || !ranges.length) {
				continue;
			}
			const count = counts.get(grammar) ?? 0;
			counts.set(grammar, count + 1);
			const key = `${grammar}\u0000${count}`;
			const old = kept.get(key);
			kept.delete(key);
			parser.reset();
			const tree = parser.parse(
				(index) => this.input.chunk(index) || undefined,
				old?.tree,
				{
					includedRanges: ranges.map((range) => ({
						startIndex: range.from,
						endIndex: range.to,
						startPosition: point(range.from),
						endPosition: point(range.to),
					})),
				},
			);
			old?.tree.delete();
			if (tree) {
				layers.push({
					key,
					tree,
					from: ranges[0].from,
					to: ranges[ranges.length - 1].to,
					covers,
				});
			}
		}
		for (const layer of kept.values()) {
			layer.tree.delete();
		}
		this.layers = layers;
	}

	position(offset: number): {line: number; col: number} {
		return position(offset, this.input.starts);
	}

	enclosing(
		start: {line: number; col: number},
		end: {line: number; col: number},
	): {start: {line: number; col: number}; end: {line: number; col: number}} |
		undefined {
		if (!this.tree) {
			return undefined;
		}
		const {starts} = this.input;
		const from = starts[start.line] + start.col;
		const to = starts[end.line] + end.col;
		let node: Node | null = this.tree.rootNode.descendantForIndex(from, to);
		while (
			node &&
			(node.startIndex > from ||
				node.endIndex < to ||
				(node.startIndex === from && node.endIndex === to))
		) {
			node = node.parent;
		}
		return node
			? {
				start: this.position(node.startIndex),
				end: this.position(node.endIndex),
			}
			: undefined;
	}

	// The lines a node folds to, going by its first and last characters.
	// colon is the line of the colon before a body that starts under it.
	foldable(
		type: string,
		start: number,
		finish: number,
		colon: number | undefined,
	): {from: number; to: number; comment: boolean; closer: boolean} | undefined {
		if (finish <= start) {
			return undefined;
		}
		const {lines} = this.input;
		const charAt = (offset: number): string => {
			const {line, col} = this.position(offset);
			return lines[line][col] ?? "";
		};
		const first = charAt(start);
		const comment = /comment/i.test(type) && first === "/";
		const body = colon !== undefined;
		if (!comment && !body && !"{[(<".includes(first)) {
			return undefined;
		}
		const from = body ? colon : this.position(start).line;
		const end = this.position(finish);
		let to = end.col === 0 ? end.line - 1 : end.line;
		const closer = !comment && !body;
		if (closer) {
			if (!"}])>".includes(charAt(finish - 1))) {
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
		const at = this.input.starts[line];
		let node: Node | null = this.tree.rootNode.descendantForIndex(at, at + 1);
		for (; node?.parent; node = node.parent) {
			let colon: number | undefined;
			if (node.type === "block") {
				for (let before = node.previousSibling;
					before;
					before = before.previousSibling) {
					if (before.type === ":") {
						colon = before.startPosition.row;
						break;
					}
				}
			}
			const range = this.foldable(
				node.type,
				node.startIndex,
				node.endIndex,
				colon,
			);
			const end = range ? range.to + (range.closer ? 1 : 0) : -1;
			if (range && !range.comment && range.from < line && end >= line) {
				found.set(range.from, Math.max(end, found.get(range.from) ?? -1));
			}
		}
		return [...found]
			.map(([from, end]) => ({from, end}))
			.sort((a, b) => a.from - b.from);
	}

	contextLines(line: number): number[] {
		return this.contextRanges(line).map((range) => range.from);
	}

	foldRanges(): Array<{from: number; to: number; closer: boolean}> {
		if (!this.tree) {
			return [];
		}
		const widest =
			new Map<number, {from: number; to: number; closer: boolean}>();
		const cursor = this.tree.walk();
		// A colon and the body after it are children of one node.
		const visit = (): void => {
			let colon: number | undefined;
			do {
				const type = cursor.nodeType;
				// Nothing on one line folds, nor anything inside it.
				if (cursor.startPosition.row === cursor.endPosition.row) {
					if (type === ":") {
						colon = cursor.startPosition.row;
					}
					continue;
				}
				const range = this.foldable(
					type,
					cursor.startIndex,
					cursor.endIndex,
					type === "block" ? colon : undefined,
				);
				if (
					range &&
					range.to > range.from + 1 &&
					range.to > (widest.get(range.from)?.to ?? -1)
				) {
					widest.set(range.from, {
						from: range.from,
						to: range.to,
						closer: range.closer,
					});
				}
				if (cursor.gotoFirstChild()) {
					visit();
					cursor.gotoParent();
				}
			} while (cursor.gotoNextSibling());
		};
		if (cursor.gotoFirstChild()) {
			visit();
		}
		cursor.delete();
		const ranges = [...widest.values()].sort((a, b) => a.from - b.from);
		const open: Array<{from: number; to: number}> = [];
		return ranges.filter((range) => {
			while (open.length && open[open.length - 1].to < range.from) {
				open.pop();
			}
			if (open.length && range.to > open[open.length - 1].to) {
				return false;
			}
			open.push(range);
			return true;
		});
	}

	spans(fromLine: number, toLine: number): Span[] {
		const {starts, lines} = this.input;
		if (!this.tree || fromLine >= starts.length) {
			return [];
		}
		toLine = Math.min(toLine, starts.length - 1);
		const first = starts[fromLine];
		const last = starts[toLine] + lines[toLine].length;
		// Each node paints over the ones around it.
		const paint: Array<Array<Group | undefined>> = [];
		for (let line = fromLine; line <= toLine; line++) {
			paint.push(new Array(lines[line].length));
		}
		const fill = (
			from: {row: number; column: number},
			to: {row: number; column: number},
			group: Group | undefined,
		): void => {
			for (let line = Math.max(fromLine, from.row);
				line <= Math.min(toLine, to.row);
				line++) {
				const row = paint[line - fromLine];
				const end = line === to.row
					? Math.min(to.column, row.length)
					: row.length;
				for (let col = line === from.row ? from.column : 0; col < end; col++) {
					row[col] = group;
				}
			}
		};
		const walk = (tree: Tree): void => {
			const cursor = tree.walk();
			const visit = (parent: string): void => {
				do {
					const start = cursor.startPosition;
					if (start.row > toLine) {
						break;
					}
					const end = cursor.endPosition;
					if (end.row < fromLine) {
						continue;
					}
					const type = cursor.nodeType;
					const named = cursor.nodeIsNamed;
					const field = cursor.currentFieldName;
					const inside =
						!WHOLE.has(type) && cursor.gotoFirstChildForIndex(first);
					const group = groupOf({type, named, field, parent, leaf: !inside});
					if (group !== undefined && group !== false) {
						fill(start, end, group ?? undefined);
					}
					if (inside) {
						if (group !== "comment" && group !== false) {
							visit(type);
						}
						cursor.gotoParent();
					}
				} while (cursor.gotoNextSibling());
			};
			if (cursor.gotoFirstChildForIndex(first)) {
				visit(cursor.nodeType);
			}
			cursor.delete();
		};
		walk(this.tree);
		for (const layer of this.layers) {
			if (layer.to < first || layer.from > last) {
				continue;
			}
			if (layer.covers) {
				const from = this.position(layer.from);
				const to = this.position(layer.to);
				fill(
					{row: from.line, column: from.col},
					{row: to.line, column: to.col},
					undefined,
				);
			}
			walk(layer.tree);
		}
		const spans: Span[] = [];
		paint.forEach((row, index) => {
			for (let col = 0; col < row.length; col++) {
				const group = row[col];
				if (group) {
					const from = col;
					while (col + 1 < row.length && row[col + 1] === group) {
						col++;
					}
					spans.push({line: fromLine + index, from, to: col + 1, group});
				}
			}
		});
		return spans;
	}
}
