import {dirname, join} from "node:path";

import type {Node} from "web-tree-sitter";

import {detectFiletype, grammarFor, parserFor} from "./syntax.ts";
import type {OutlineNode} from "./tree.ts";

export interface Place {
	line: number;
	col: number;
}

// One name brought across an import: what the other module calls it
// ("default", or "*" for all of it) and what this one calls it. A name
// that is only passed on, as in export {a} from, has no local.
export interface ImportedName extends Place {
	name: string;
	local?: string;
}

export interface ModuleImport extends Place {
	spec: string;
	names: ImportedName[];
}

export interface Module {
	imports: ModuleImport[];
	// Where each imported name is used, by its local name.
	uses: Map<string, Place[]>;
	lines: string[];
}

// An import with its ends found: to is missing when the module is a
// package or can't be found among the files.
export interface Edge extends ModuleImport {
	from: string;
	to?: string;
}

// The filetypes whose imports can be read.
const READ = new Set([
	"javascript",
	"javascriptreact",
	"typescript",
	"typescriptreact",
]);

const ENDINGS = [
	".ts",
	".tsx",
	".d.ts",
	".js",
	".jsx",
	".mts",
	".cts",
	".mjs",
	".cjs",
];

// TypeScript lets an import name the file its source will compile to.
const COMPILED: Record<string, string[]> = {
	".js": [".ts", ".tsx"],
	".jsx": [".tsx"],
	".mjs": [".mts"],
	".cjs": [".cts"],
};

export function readsModules(path: string): boolean {
	return READ.has(detectFiletype(path, ""));
}

// Names that are being given, not used: a declaration's, a parameter's.
const DECLARES = /^(variable_declarator|function_declaration|generator_function_declaration|class_declaration|function_expression|class)$/;

export function parseModule(path: string, text: string): Module {
	const lines = text.split("\n");
	const module: Module = {imports: [], uses: new Map(), lines};
	const filetype = detectFiletype(path, "");
	const parser = parserFor(
		grammarFor(READ.has(filetype) ? filetype : "javascriptreact") ?? "",
	);
	parser?.reset();
	const tree = parser?.parse(text, undefined, {includedRanges: []});
	if (!tree) {
		return module;
	}
	const place = (node: Node): Place => ({
		line: node.startPosition.row,
		col: node.startPosition.column,
	});
	const spec = (source: Node): string =>
		text.slice(source.startIndex + 1, source.endIndex - 1);
	const read = (node: Node): string =>
		text.slice(node.startIndex, node.endIndex);
	const seen: Array<{text: string; place: Place}> = [];
	// An import or an export that names its module; anything else is looked
	// through for the names it uses.
	const statement = (node: Node): boolean => {
		const source = node.childForFieldName("source");
		if (
			!source ||
			(node.type !== "import_statement" && node.type !== "export_statement")
		) {
			return false;
		}
		const names: ImportedName[] = [];
		const exporting = node.type === "export_statement";
		for (const child of node.namedChildren) {
			if (!child) {
				continue;
			}
			if (child.type === "import_clause") {
				for (const part of child.namedChildren) {
					if (part?.type === "identifier") {
						names.push({name: "default", local: read(part), ...place(part)});
					} else if (part?.type === "namespace_import") {
						const local = part.namedChildren.find(
							(each) => each?.type === "identifier",
						);
						if (local) {
							names.push({name: "*", local: read(local), ...place(local)});
						}
					} else if (part?.type === "named_imports") {
						for (const each of part.namedChildren) {
							const name = each?.childForFieldName("name");
							const local = each?.childForFieldName("alias") ?? name;
							if (name && local) {
								names.push({
									name: read(name),
									local: read(local),
									...place(local),
								});
							}
						}
					}
				}
			} else if (child.type === "export_clause") {
				// export {a as b} from: the other module's name is a.
				for (const each of child.namedChildren) {
					const name = each?.childForFieldName("name");
					if (name) {
						names.push({
							name: read(name),
							...place(each?.childForFieldName("alias") ?? name),
						});
					}
				}
			} else if (child.type === "namespace_export") {
				names.push({
					name: "*",
					...place(
						child.namedChildren.find((each) => each?.type === "identifier") ??
						child,
					),
				});
			}
		}
		if (
			exporting &&
			!names.length &&
			node.children.some((child) => child?.type === "*")
		) {
			names.push({name: "*", ...place(node)});
		}
		module.imports.push({spec: spec(source), names, ...place(node)});
		return true;
	};
	const cursor = tree.walk();
	const visit = (parent: string): void => {
		do {
			const type = cursor.nodeType;
			if (type === "import_statement" || type === "export_statement") {
				if (statement(cursor.currentNode)) {
					continue;
				}
			} else if (type === "call_expression") {
				const node = cursor.currentNode;
				const called = node.childForFieldName("function");
				const source = node.childForFieldName("arguments")?.namedChildren[0];
				if (
					called &&
					source?.type === "string" &&
					(called.type === "import" ||
						(called.type === "identifier" && read(called) === "require"))
				) {
					module.imports.push({spec: spec(source), names: [], ...place(node)});
				}
			} else if (
				type === "identifier" ||
				type === "type_identifier" ||
				type === "shorthand_property_identifier"
			) {
				const field = cursor.currentFieldName;
				const given =
					type === "identifier" &&
					((field === "name" && DECLARES.test(parent)) ||
						field === "pattern" ||
						field === "parameter" ||
						parent === "formal_parameters");
				if (!given && text[cursor.startIndex - 1] !== ".") {
					const start = cursor.startPosition;
					seen.push({
						text: text.slice(cursor.startIndex, cursor.endIndex),
						place: {line: start.row, col: start.column},
					});
				}
				continue;
			}
			if (cursor.gotoFirstChild()) {
				visit(type);
				cursor.gotoParent();
			}
		} while (cursor.gotoNextSibling());
	};
	if (cursor.gotoFirstChild()) {
		visit(cursor.nodeType);
	}
	cursor.delete();
	tree.delete();
	for (const each of module.imports) {
		for (const name of each.names) {
			if (name.local !== undefined) {
				module.uses.set(name.local, []);
			}
		}
	}
	for (const each of seen) {
		module.uses.get(each.text)?.push(each.place);
	}
	return module;
}

export interface GraphHost {
	read(path: string): string | undefined;
	exists(path: string): boolean;
	isDirectory?(path: string): boolean;
	listFiles?(): string[];
}

// Which module an import names, among the files there are.
export function resolveImport(
	host: GraphHost,
	from: string,
	spec: string,
): string | undefined {
	if (!spec.startsWith(".") && !spec.startsWith("/")) {
		return undefined;
	}
	const base = spec.startsWith("/") ? spec : join(dirname(from), spec);
	const file = (path: string): boolean => host.exists(path) &&
		!host.isDirectory?.(path);
	const ending = /\.[cm]?jsx?$/.exec(base)?.[0];
	const candidates = [
		base,
		...(ending
			? COMPILED[ending].map((other) => base.slice(0, -ending.length) + other)
			: []),
		...ENDINGS.map((other) => base + other),
		...ENDINGS.map((other) => join(base, `index${other}`)),
	];
	return candidates.find(file);
}

export class ModuleGraph {
	host: GraphHost;
	modules: Map<string, Module | undefined>;
	edges: Map<string, Edge[]>;
	reverse: Map<string, Edge[]> | undefined;

	constructor(host: GraphHost) {
		this.modules = new Map<string, Module | undefined>();
		this.edges = new Map<string, Edge[]>();
		this.host = host;
	}

	module(path: string): Module | undefined {
		if (!this.modules.has(path)) {
			let text: string | undefined;
			try {
				text = readsModules(path) ? this.host.read(path) : undefined;
			} catch (_err) {
				text = undefined;
			}
			this.modules.set(
				path,
				text === undefined ? undefined : parseModule(path, text),
			);
		}
		return this.modules.get(path);
	}

	// What a file imports, one edge to each module however many lines name it.
	imports(path: string): Edge[] {
		let edges = this.edges.get(path);
		if (!edges) {
			const found = new Map<string, Edge>();
			for (const each of this.module(path)?.imports ?? []) {
				const to = resolveImport(this.host, path, each.spec);
				const edge = found.get(to ?? each.spec);
				if (edge) {
					edge.names.push(...each.names);
				} else {
					found.set(to ?? each.spec, {
						...each,
						names: [...each.names],
						from: path,
						to,
					});
				}
			}
			edges = [...found.values()];
			this.edges.set(path, edges);
		}
		return edges;
	}

	// The files that import this one, which means reading every file once.
	importers(path: string): Edge[] {
		if (!this.reverse) {
			this.reverse = new Map();
			for (const file of this.host.listFiles?.() ?? []) {
				for (const edge of readsModules(file) ? this.imports(file) : []) {
					if (edge.to !== undefined) {
						this.reverse.set(edge.to, [
							...(this.reverse.get(edge.to) ?? []),
							edge,
						]);
					}
				}
			}
		}
		return this.reverse.get(path) ?? [];
	}
}

function shownName(each: ImportedName): string {
	return each.local === undefined || each.local === each.name
		? each.name
		: `${each.name} as ${each.local}`;
}

// The tree :deps and :dependents show: under each file the names that
// cross to it, each opening to the lines that use it, then the files one
// step further on.
export function moduleOutline(
	graph: ModuleGraph,
	path: string,
	dependents: boolean,
): OutlineNode {
	// Each of the two finds its rows with the other.
	function further(file: string, above: string[]): OutlineNode[] {
		return (dependents ? graph.importers(file) : graph.imports(file)).map(
			(edge) => fileNode(edge, above),
		);
	}

	function fileNode(edge: Edge, above: string[]): OutlineNode {
		const file = dependents ? edge.from : edge.to;
		const cycle = file !== undefined && above.includes(file);
		const user = graph.module(edge.from);
		const names = edge.names.map((each): OutlineNode => {
			const uses = each.local === undefined
				? []
				: user?.uses.get(each.local) ?? [];
			return {
				id: `#${shownName(each)}`,
				name: shownName(each),
				detail: each.local === undefined ? "passed on" : String(uses.length),
				path: edge.from,
				line: each.line,
				col: each.col,
				children: uses.length
					? () =>
						uses.map((use) => ({
							id: `@${use.line}:${use.col}`,
							name: `${use.line + 1}  ${user!.lines[use.line].trim()}`,
							path: edge.from,
							line: use.line,
							col: use.col,
						}))
					: undefined,
			};
		});
		const detail = [
			cycle ? "(cycle)" : "",
			edge.names.map(shownName).join(", "),
		].filter(Boolean).join(" ");
		return {
			id: file ?? edge.spec,
			name: file ?? edge.spec,
			detail,
			kind: "directory",
			// A module that isn't a file here opens where it is imported.
			path: file ?? edge.from,
			line: file === undefined ? edge.line : undefined,
			col: file === undefined ? edge.col : undefined,
			children: () => [
				...names,
				...(file === undefined || cycle ? [] : further(file, [...above, file])),
			],
		};
	}

	;
	return {
		id: path,
		name: path,
		kind: "directory",
		path,
		children: () => further(path, [path]),
	};
}
