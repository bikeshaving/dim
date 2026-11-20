import {dirname, join} from "node:path";

import {parser} from "@lezer/javascript";

import {detectFiletype} from "./syntax.ts";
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

const DIALECTS: Record<string, string> = {
	javascript: "jsx",
	javascriptreact: "jsx",
	typescript: "ts",
	typescriptreact: "ts jsx",
};

const ENDINGS = [".ts", ".tsx", ".d.ts", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"];

// TypeScript lets an import name the file its source will compile to.
const COMPILED: Record<string, string[]> = {".js": [".ts", ".tsx"], ".jsx": [".tsx"], ".mjs": [".mts"], ".cjs": [".cts"]};

export function readsModules(path: string): boolean {
	return detectFiletype(path, "") in DIALECTS;
}

export function parseModule(path: string, text: string): Module {
	const tree = parser.configure({dialect: DIALECTS[detectFiletype(path, "")] ?? "jsx"}).parse(text);
	const lines = text.split("\n");
	const starts: number[] = [0];
	for (const line of lines) {
		starts.push(starts[starts.length - 1] + line.length + 1);
	}
	let last = 0;
	const place = (offset: number): Place => {
		if (starts[last] > offset) {
			last = 0;
		}
		while (starts[last + 1] <= offset) {
			last++;
		}
		return {line: last, col: offset - starts[last]};
	};
	const module: Module = {imports: [], uses: new Map(), lines};
	const seen: {from: number; text: string}[] = [];
	tree.iterate({
		enter(node) {
			const read = (from: number, to: number): string => text.slice(from, to);
			switch (node.name) {
				case "ImportDeclaration":
				case "ExportDeclaration": {
					const exporting = node.name === "ExportDeclaration";
					const source = node.node.getChild("String");
					const names: ImportedName[] = [];
					const top = node.node;
					// import a, * as b, {c, d as e} from: each name ends at a definition.
					const collect = (parent: typeof top): void => {
						let name: string | undefined;
						for (let child = parent.firstChild; child; child = child.nextSibling) {
							if (child.name === "Star") {
								name = "*";
							} else if (child.name === "VariableName" && !name) {
								name = read(child.from, child.to);
								if (exporting && child.nextSibling?.name !== "as") {
									names.push({name, ...place(child.from)});
									name = undefined;
								}
							} else if (child.name === "VariableName" && name !== undefined) {
								// export {a as b} from: the other module's name is a.
								names.push({name, ...place(child.from)});
								name = undefined;
							} else if (child.name === "VariableDefinition") {
								const local = read(child.from, child.to);
								names.push({name: name ?? (parent === top ? "default" : local), local, ...place(child.from)});
								name = undefined;
							} else if (child.name === "ImportGroup" || child.name === "ExportGroup") {
								collect(child);
							} else if (child.name === "from" && name === "*") {
								names.push({name, ...place(parent.from)});
							}
						}
					};
					if (source) {
						collect(top);
						module.imports.push({spec: read(source.from + 1, source.to - 1), names, ...place(node.from)});
						return false;
					}
					return undefined;
				}
				case "DynamicImport": {
					const source = node.node.getChild("String");
					if (source) {
						module.imports.push({spec: read(source.from + 1, source.to - 1), names: [], ...place(node.from)});
					}
					return undefined;
				}
				case "CallExpression": {
					const called = node.node.firstChild;
					const source = node.node.getChild("ArgList")?.getChild("String");
					if (source && called?.name === "VariableName" && read(called.from, called.to) === "require") {
						module.imports.push({spec: read(source.from + 1, source.to - 1), names: [], ...place(node.from)});
					}
					return undefined;
				}
				case "PropertyDefinition":
					// {name} alone in an object reads the variable of that name.
					if (node.node.parent?.name !== "Property" || node.node.nextSibling) {
						return undefined;
					}
				// Falls through.
				case "VariableName":
				case "TypeName":
				case "JSXIdentifier":
					if (text[node.from - 1] !== "." && node.node.parent?.name !== "JSXAttribute") {
						seen.push({from: node.from, text: read(node.from, node.to)});
					}
			}
			return undefined;
		},
	});
	for (const each of module.imports) {
		for (const name of each.names) {
			if (name.local !== undefined) {
				module.uses.set(name.local, []);
			}
		}
	}
	for (const each of seen) {
		module.uses.get(each.text)?.push(place(each.from));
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
export function resolveImport(host: GraphHost, from: string, spec: string): string | undefined {
	if (!spec.startsWith(".") && !spec.startsWith("/")) {
		return undefined;
	}
	const base = spec.startsWith("/") ? spec : join(dirname(from), spec);
	const file = (path: string): boolean => host.exists(path) && !host.isDirectory?.(path);
	const ending = /\.[cm]?jsx?$/.exec(base)?.[0];
	const candidates = [
		base,
		...(ending ? COMPILED[ending].map((other) => base.slice(0, -ending.length) + other) : []),
		...ENDINGS.map((other) => base + other),
		...ENDINGS.map((other) => join(base, `index${other}`)),
	];
	return candidates.find(file);
}

export class ModuleGraph {
	private host: GraphHost;
	private modules = new Map<string, Module | undefined>();
	private edges = new Map<string, Edge[]>();
	private reverse: Map<string, Edge[]> | undefined;

	constructor(host: GraphHost) {
		this.host = host;
	}

	module(path: string): Module | undefined {
		if (!this.modules.has(path)) {
			let text: string | undefined;
			try {
				text = readsModules(path) ? this.host.read(path) : undefined;
			} catch {
				text = undefined;
			}
			this.modules.set(path, text === undefined ? undefined : parseModule(path, text));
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
					found.set(to ?? each.spec, {...each, names: [...each.names], from: path, to});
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
						this.reverse.set(edge.to, [...(this.reverse.get(edge.to) ?? []), edge]);
					}
				}
			}
		}
		return this.reverse.get(path) ?? [];
	}
}

function shownName(each: ImportedName): string {
	return each.local === undefined || each.local === each.name ? each.name : `${each.name} as ${each.local}`;
}

// The tree :deps and :dependents show: under each file the names that
// cross to it, each opening to the lines that use it, then the files one
// step further on.
export function moduleOutline(graph: ModuleGraph, path: string, dependents: boolean): OutlineNode {
	const further = (file: string, above: string[]): OutlineNode[] =>
		(dependents ? graph.importers(file) : graph.imports(file)).map((edge) => fileNode(edge, above));
	const fileNode = (edge: Edge, above: string[]): OutlineNode => {
		const file = dependents ? edge.from : edge.to;
		const cycle = file !== undefined && above.includes(file);
		const user = graph.module(edge.from);
		const names = edge.names.map((each): OutlineNode => {
			const uses = each.local === undefined ? [] : user?.uses.get(each.local) ?? [];
			return {
				id: `#${shownName(each)}`,
				name: shownName(each),
				detail: each.local === undefined ? "passed on" : String(uses.length),
				path: edge.from,
				line: each.line,
				col: each.col,
				children: uses.length
					? () => uses.map((use) => ({
						id: `@${use.line}:${use.col}`,
						name: `${use.line + 1}  ${user!.lines[use.line].trim()}`,
						path: edge.from,
						line: use.line,
						col: use.col,
					}))
					: undefined,
			};
		});
		const detail = [cycle ? "(cycle)" : "", edge.names.map(shownName).join(", ")].filter(Boolean).join(" ");
		return {
			id: file ?? edge.spec,
			name: file ?? edge.spec,
			detail,
			kind: "directory",
			// A module that isn't a file here opens where it is imported.
			path: file ?? edge.from,
			line: file === undefined ? edge.line : undefined,
			col: file === undefined ? edge.col : undefined,
			children: () => [...names, ...(file === undefined || cycle ? [] : further(file, [...above, file]))],
		};
	};
	return {id: path, name: path, kind: "directory", path, children: () => further(path, [path])};
}
