import {type ChildProcess, spawn} from "node:child_process";
import {existsSync, readFileSync} from "node:fs";
import {delimiter, dirname, extname, join, resolve, sep} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";

export interface Location {
	path: string;
	line: number;
	col: number;
}

const OWN_TYPESCRIPT = fileURLToPath(
	new URL("../node_modules/typescript/lib", import.meta.url),
);

export interface Diagnostic {
	line: number;
	col: number;
	endLine: number;
	endCol: number;
	severity: "error" | "warning" | "info";
	message: string;
}

export interface TextEdit {
	line: number;
	col: number;
	endLine: number;
	endCol: number;
	text: string;
}

export interface FileEdit {
	path: string;
	edits: TextEdit[];
}

export interface CodeAction {
	title: string;
	preferred: boolean;
	run: () => Promise<FileEdit[]>;
}

export interface Completion {
	label: string;
	// What goes into the text; the label unless the server says otherwise.
	insert: string;
	detail?: string;
}

export type LocationKind =
	"definition" | "declaration" | "typeDefinition" | "implementation";

export interface FormatOptions {
	tabSize: number;
	insertSpaces: boolean;
}

export interface SymbolEntry {
	name: string;
	kind: string;
	detail?: string;
	line: number;
	col: number;
}

const SYMBOL_KINDS: Record<number, string> = {
	1: "file",
	2: "module",
	3: "namespace",
	4: "package",
	5: "class",
	6: "method",
	7: "property",
	8: "field",
	9: "constructor",
	10: "enum",
	11: "interface",
	12: "function",
	13: "variable",
	14: "constant",
	15: "string",
	16: "number",
	17: "boolean",
	18: "array",
	19: "object",
	20: "key",
	21: "null",
	22: "enum member",
	23: "struct",
	24: "event",
	25: "operator",
	26: "type",
};

interface Server {
	commands: string[][] | ((root: string) => string[][]);
	markers: string[];
	languageId: (extension: string) => string;
	options?: (command: string) => object | undefined;
}

function typescriptMajor(
	root: string,
): {major: number; dir: string} | undefined {
	for (let dir = root; ; dir = dirname(dir)) {
		const file = join(dir, "node_modules", "typescript", "package.json");
		if (existsSync(file)) {
			try {
				const major = Number(
					/^(\d+)/.exec(JSON.parse(readFileSync(file, "utf8")).version)?.[1],
				);
				return Number.isFinite(major) ? {major, dir} : undefined;
			} catch (_err) {
				return undefined;
			}
		}
		if (dir === dirname(dir)) {
			return undefined;
		}
	}
}

const TYPESCRIPT: Server = {
	commands(root) {
		const found = typescriptMajor(root);
		if (found && found.major >= 7) {
			return [
				[join(found.dir, "node_modules", ".bin", "tsc"), "--lsp", "--stdio"],
			];
		}
		return [["typescript-language-server", "--stdio"]];
	},
	markers: ["tsconfig.json", "jsconfig.json", "package.json"],
	// The TypeScript beside Dim's source stands in where a project has none.
	// An installed or compiled Dim has none beside it.
	options: (command) =>
		command.endsWith("typescript-language-server") && existsSync(OWN_TYPESCRIPT)
			? {tsserver: {fallbackPath: OWN_TYPESCRIPT}}
			: undefined,
	languageId(extension) {
		const react = extension.endsWith("x");
		return /^\.[cm]?js/.test(extension)
			? (react ? "javascriptreact" : "javascript")
			: (react ? "typescriptreact" : "typescript");
	},
};
const PYTHON: Server = {
	commands: [
		["pyright-langserver", "--stdio"],
		["basedpyright-langserver", "--stdio"],
		["pylsp"],
	],
	markers: ["pyproject.toml", "setup.py", "requirements.txt"],
	languageId: () => "python",
};
const RUST: Server = {
	commands: [["rust-analyzer"]],
	markers: ["Cargo.toml"],
	languageId: () => "rust",
};
const GO: Server = {
	commands: [["gopls"]],
	markers: ["go.mod"],
	languageId: () => "go",
};
const C: Server = {
	commands: [["clangd"]],
	markers: ["compile_commands.json", "CMakeLists.txt"],
	languageId: (extension) =>
		(extension === ".c" || extension === ".h" ? "c" : "cpp"),
};

const ZIG: Server = {
	commands: [["zls"]],
	markers: ["build.zig", "build.zig.zon"],
	languageId: () => "zig",
};

// Lake starts the server with the project's own Lean and what it
// depends on; a file in no project is read by whichever Lean is installed.
const LEAN: Server = {
	commands: [["lake", "serve", "--"], ["lean", "--server"]],
	markers: ["lakefile.toml", "lakefile.lean", "lean-toolchain"],
	languageId: () => "lean4",
};

const SERVERS: Record<string, Server> = {
	".ts": TYPESCRIPT,
	".mts": TYPESCRIPT,
	".cts": TYPESCRIPT,
	".tsx": TYPESCRIPT,
	".js": TYPESCRIPT,
	".mjs": TYPESCRIPT,
	".cjs": TYPESCRIPT,
	".jsx": TYPESCRIPT,
	".py": PYTHON,
	".pyi": PYTHON,
	".rs": RUST,
	".go": GO,
	".c": C,
	".h": C,
	".cc": C,
	".cpp": C,
	".cxx": C,
	".hh": C,
	".hpp": C,
	".zig": ZIG,
	".zon": ZIG,
	".lean": LEAN,
};

const TIMEOUT = 30000;
const FIRST_OPEN_WAIT = 500;
const LOADING_LIMIT = 20000;
const UPDATE_DELAY = 300;

function findRoot(path: string, markers: string[]): string {
	const start = dirname(path);
	for (const list of [markers, [".git"]]) {
		for (let dir = start; ; dir = dirname(dir)) {
			if (list.some((marker) => existsSync(join(dir, marker)))) {
				return dir;
			}
			if (dir === dirname(dir)) {
				break;
			}
		}
	}
	return start;
}

function findCommand(name: string, root: string): string | undefined {
	const dirs = [
		join(root, "node_modules", ".bin"),
		...(process.env.PATH ?? "").split(delimiter),
	];
	for (const dir of dirs) {
		if (dir && existsSync(join(dir, name))) {
			return join(dir, name);
		}
	}
	return undefined;
}

function toLocations(result: unknown): Location[] {
	const items = Array.isArray(result) ? result : result ? [result] : [];
	const locations: Location[] = [];
	for (const item of items) {
		const uri: string | undefined = item.targetUri ?? item.uri;
		const range = item.targetSelectionRange ?? item.range;
		if (uri?.startsWith("file:") && range) {
			locations.push({
				path: fileURLToPath(uri),
				line: range.start.line,
				col: range.start.character,
			});
		}
	}
	return locations;
}

function toSymbols(result: unknown): SymbolEntry[] {
	const symbols: SymbolEntry[] = [];
	const visit = (
		item: {
			name: string;
			kind: number;
			detail?: string;
			containerName?: string;
			selectionRange?: {start: {line: number; character: number}};
			location?: {range: {start: {line: number; character: number}}};
			children?: unknown[];
		},
		parent: string,
	): void => {
		const start = item.selectionRange?.start ?? item.location?.range.start;
		if (start) {
			symbols.push({
				name: parent ? `${parent}.${item.name}` : item.name,
				kind: SYMBOL_KINDS[item.kind] ?? "symbol",
				detail: item.detail || undefined,
				line: start.line,
				col: start.character,
			});
		}
		for (const child of item.children ?? []) {
			visit(
				child as typeof item,
				parent ? `${parent}.${item.name}` : item.name,
			);
		}
	};
	for (const item of Array.isArray(result) ? result : []) {
		visit(item, "");
	}
	return symbols;
}

interface RawRange {
	start: {line: number; character: number};
	end: {line: number; character: number};
}

function toTextEdits(items: unknown): TextEdit[] {
	return (Array.isArray(items) ? items : []).map(
		(item: {range: RawRange; newText: string}) => ({
			line: item.range.start.line,
			col: item.range.start.character,
			endLine: item.range.end.line,
			endCol: item.range.end.character,
			text: item.newText,
		}),
	);
}

function toFileEdits(edit: unknown): FileEdit[] {
	const {changes, documentChanges} = (edit ?? {}) as {
		changes?: Record<string, unknown[]>;
		documentChanges?: Array<{textDocument?: {uri: string}; edits?: unknown[]}>;
	};
	const files = new Map<string, TextEdit[]>();
	const add = (uri: string, edits: unknown): void => {
		if (uri.startsWith("file:")) {
			const path = fileURLToPath(uri);
			files.set(path, [...(files.get(path) ?? []), ...toTextEdits(edits)]);
		}
	};
	for (const change of documentChanges ?? []) {
		if (change.textDocument && change.edits) {
			add(change.textDocument.uri, change.edits);
		}
	}
	if (!documentChanges) {
		for (const [uri, edits] of Object.entries(changes ?? {})) {
			add(uri, edits);
		}
	}
	return [...files].map(([path, edits]) => ({path, edits}));
}

function toHover(result: unknown): string | undefined {
	const contents = (result as {contents?: unknown} | null)?.contents;
	const part = (value: unknown): string => {
		if (typeof value === "string") {
			return value;
		}
		const {language, value: text} = (value ?? {}) as {
			language?: string;
			value?: string;
		};
		return language ? `\`\`\`${language}\n${text ?? ""}\n\`\`\`` : (text ?? "");
	};
	const text = (Array.isArray(contents)
		? contents.map(part).join("\n\n")
		: part(contents)).trim();
	return text || undefined;
}

const COMPLETION_KINDS = [
	"",
	"text",
	"method",
	"function",
	"constructor",
	"field",
	"variable",
	"class",
	"interface",
	"module",
	"property",
	"unit",
	"value",
	"enum",
	"keyword",
	"snippet",
	"color",
	"file",
	"reference",
	"folder",
	"member",
	"constant",
	"struct",
	"event",
	"operator",
	"type",
];

function toCompletions(result: unknown): Completion[] {
	const items = (Array.isArray(result)
		? result
		: (result as {items?: unknown[]} | null)?.items ?? []) as Array<{
		label: string;
		kind?: number;
		detail?: string;
		sortText?: string;
		insertText?: string;
		insertTextFormat?: number;
		textEdit?: {newText: string};
	}>;
	return items
		.slice()
		.sort((a, b) =>
			((a.sortText ?? a.label) < (b.sortText ?? b.label)
				? -1
				: (a.sortText ?? a.label) > (b.sortText ?? b.label) ? 1 : 0))
		.map((item) => {
			let insert = item.textEdit?.newText ?? item.insertText ?? item.label;
			if (item.insertTextFormat === 2) {
				// A snippet's tab stops are dropped, keeping the text they suggest.
				insert = insert
					.replace(/\$\{\d+:([^}]*)\}/g, "$1")
					.replace(/\$\{\d+\}|\$\d+/g, "");
			}
			const detail = [COMPLETION_KINDS[item.kind ?? 0], item.detail]
				.filter(Boolean)
				.join("  ");
			return {
				label: item.label,
				insert: insert.split("\n")[0],
				...(detail ? {detail} : {}),
			};
		});
}

function toSignature(result: unknown): string | undefined {
	const help = result as {
		signatures?: Array<{
			label: string;
			documentation?: unknown;
			activeParameter?: number;
			parameters?: Array<{label: string | [number, number]}>;
		}>;
		activeSignature?: number;
		activeParameter?: number;
	} | null;
	const signature = (help?.signatures ?? [])[help?.activeSignature ?? 0];
	if (!help || !signature) {
		return undefined;
	}
	const active = signature.activeParameter ?? help.activeParameter ?? 0;
	const parameter = (signature.parameters ?? [])[active]?.label;
	const name = typeof parameter === "string"
		? parameter
		: parameter ? signature.label.slice(parameter[0], parameter[1]) : undefined;
	const docs = toHover({contents: signature.documentation ?? ""});
	return [
		"```",
		signature.label,
		"```",
		...(name ? [`**${name}**`] : []),
		...(docs ? [docs] : []),
	].join("\n");
}

function toDiagnostics(items: unknown): Diagnostic[] {
	const severities: Record<number, Diagnostic["severity"]> = {
		1: "error",
		2: "warning",
	};
	return (Array.isArray(items) ? items : []).map((item) => ({
		line: item.range.start.line,
		col: item.range.start.character,
		endLine: item.range.end.line,
		endCol: item.range.end.character,
		severity: severities[item.severity] ?? "info",
		message: item.message,
	}));
}

class Client {
	readonly root: string;
	readonly command: string;
	server: Server | undefined;
	child: ChildProcess;
	nextId: number;
	pending: Map<
		number,
		{resolve: (value: unknown) => void; reject: (error: Error) => void}
	>;

	input: Buffer<ArrayBuffer>;
	ready: Promise<unknown>;
	documents: Map<string, {text: string; version: number}>;
	diagnostics: Map<string, unknown[]>;
	applied: FileEdit[] | undefined;
	opened: boolean;
	loading: Set<string | number>;
	loaded: Array<() => void>;
	gone: string | undefined;
	onExit: () => void;
	onDiagnostics: (uri: string, items: Diagnostic[]) => void;

	constructor(command: string, args: string[], root: string, options?: object) {
		this.nextId = 1;
		this.pending = new Map<
			number,
			{resolve: (value: unknown) => void; reject: (error: Error) => void}
		>();
		this.input = Buffer.alloc(0);
		this.documents = new Map<string, {text: string; version: number}>();
		this.diagnostics = new Map<string, unknown[]>();
		this.opened = false;
		this.loading = new Set<string | number>();
		this.loaded = [];
		this.onExit = () => {};
		this.onDiagnostics = () => {};
		this.command = command;
		this.root = root;
		this.child = spawn(command, args, {
			cwd: root,
			stdio: ["pipe", "pipe", "ignore"],
		});
		this.child.stdout!.on("data", (chunk: Buffer) => this.receive(chunk));
		this.child.stdin!.on("error", () => {});
		this.child.on("error", (error) => this.closed(error.message));
		this.child.on("exit", () => this.closed(`${command} stopped`));
		this.ready = this.request("initialize", {
			processId: process.pid,
			// The protocol's own spelling.
			// eslint-disable-next-line acrocase/acrocase
			rootUri: pathToFileURL(root).href,
			workspaceFolders: [{uri: pathToFileURL(root).href, name: root}],
			initializationOptions: options,
			capabilities: {
				window: {workDoneProgress: true},
				textDocument: {
					synchronization: {didSave: false},
					definition: {linkSupport: true},
					declaration: {linkSupport: true},
					typeDefinition: {linkSupport: true},
					implementation: {linkSupport: true},
					references: {},
					rename: {},
					formatting: {},
					rangeFormatting: {},
					codeAction: {
						codeActionLiteralSupport: {
							codeActionKind: {
								valueSet: [
									"",
									"quickfix",
									"refactor",
									"refactor.extract",
									"refactor.inline",
									"refactor.rewrite",
									"source",
									"source.organizeImports",
									"source.fixAll",
								],
							},
						},
						resolveSupport: {properties: ["edit"]},
						dataSupport: true,
						isPreferredSupport: true,
					},
					hover: {contentFormat: ["markdown", "plaintext"]},
					completion: {completionItem: {snippetSupport: false}},
					signatureHelp: {
						signatureInformation: {
							documentationFormat: ["markdown", "plaintext"],
							parameterInformation: {labelOffsetSupport: true},
						},
					},
					documentSymbol: {hierarchicalDocumentSymbolSupport: true},
					publishDiagnostics: {},
				},
				workspace: {applyEdit: true, workspaceEdit: {documentChanges: true}},
			},
		}).then(() => this.notify("initialized", {}));
	}

	async ask(
		path: string,
		languageId: string,
		text: string,
		method: string,
		params: object,
	): Promise<unknown> {
		await this.ready;
		const uri = pathToFileURL(path).href;
		this.sync(uri, languageId, text);
		if (!this.opened) {
			this.opened = true;
			await new Promise((done) => setTimeout(done, FIRST_OPEN_WAIT));
		}
		await this.doneLoading();
		return this.request(method, {textDocument: {uri}, ...params});
	}

	diagnosticsOn(path: string, line: number): unknown[] {
		return (this.diagnostics.get(pathToFileURL(path).href) ?? []).filter(
			(item) => {
				const {range} = item as {range: RawRange};
				return range.start.line <= line && line <= range.end.line;
			},
		);
	}

	async execute(command: unknown): Promise<FileEdit[]> {
		const {command: name, arguments: args} = command as {
			command: string;
			arguments?: unknown[];
		};
		this.applied = [];
		try {
			await this.request("workspace/executeCommand", {
				command: name,
				arguments: args,
			});
			return this.applied;
		} finally {
			this.applied = undefined;
		}
	}

	resolve(action: unknown): Promise<unknown> {
		return this.request("codeAction/resolve", action);
	}

	update(path: string, languageId: string, text: string): void {
		this.ready.then(
			() => this.sync(pathToFileURL(path).href, languageId, text),
			() => {},
		);
	}

	stop(): void {
		this.onExit = () => {};
		this.child.kill();
	}

	doneLoading(): Promise<void> {
		if (!this.loading.size) {
			return Promise.resolve();
		}
		return new Promise((done) => {
			this.loaded.push(done);
			setTimeout(done, LOADING_LIMIT).unref();
		});
	}

	sync(uri: string, languageId: string, text: string): void {
		const current = this.documents.get(uri);
		if (current) {
			if (current.text !== text) {
				current.text = text;
				current.version++;
				this.notify("textDocument/didChange", {
					textDocument: {uri, version: current.version},
					contentChanges: [{text}],
				});
			}
			return;
		}
		this.documents.set(uri, {text, version: 1});
		this.notify("textDocument/didOpen", {
			textDocument: {uri, languageId, version: 1, text},
		});
	}

	request(method: string, params: unknown): Promise<unknown> {
		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			if (this.gone) {
				reject(new Error(this.gone));
				return;
			}
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(
					new Error(
						`${this.command} did not answer in ${TIMEOUT / 1000} seconds`,
					),
				);
			}, TIMEOUT);
			timer.unref();
			this.pending.set(id, {
				resolve(value) {
					clearTimeout(timer);
					resolve(value);
				},
				reject(error) {
					clearTimeout(timer);
					reject(error);
				},
			});
			this.send({id, method, params});
		});
	}

	notify(method: string, params: unknown): void {
		this.send({method, params});
	}

	send(message: object): void {
		const body = JSON.stringify({jsonrpc: "2.0", ...message});
		this.child.stdin!.write(
			`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
		);
	}

	receive(chunk: Buffer): void {
		this.input = Buffer.concat([this.input, chunk]);
		for (;;) {
			const end = this.input.indexOf("\r\n\r\n");
			if (end < 0) {
				return;
			}
			const length = /content-length: *(\d+)/i.exec(
				this.input.toString("latin1", 0, end),
			)?.[1];
			const start = end + 4;
			if (length === undefined) {
				this.input = this.input.subarray(start);
				continue;
			}
			if (this.input.length < start + Number(length)) {
				return;
			}
			const body = this.input.toString("utf8", start, start + Number(length));
			this.input = this.input.subarray(start + Number(length));
			this.handle(JSON.parse(body));
		}
	}

	handle(
		message: {
			id?: number;
			method?: string;
			params?: {
				items?: unknown[];
				token?: string | number;
				value?: {kind?: string};
				uri?: string;
				diagnostics?: unknown;
				edit?: unknown;
			};
			result?: unknown;
			error?: {message: string};
		},
	): void {
		if (message.method === "$/progress") {
			const {token, value} = message.params ?? {};
			this.progress(token, value?.kind);
			return;
		}
		if (message.method === "textDocument/publishDiagnostics") {
			const uri = message.params?.uri ?? "";
			const items = Array.isArray(message.params?.diagnostics)
				? message.params.diagnostics
				: [];
			this.diagnostics.set(uri, items);
			this.onDiagnostics(uri, toDiagnostics(items));
			return;
		}
		if (message.method === "workspace/applyEdit" && message.id !== undefined) {
			const applied = this.applied !== undefined;
			this.applied?.push(...toFileEdits(message.params?.edit));
			this.send({id: message.id, result: {applied}});
			return;
		}
		if (message.method !== undefined) {
			if (message.id !== undefined) {
				const result = message.method === "workspace/configuration"
					? (message.params?.items ?? []).map(() => null)
					: null;
				this.send({id: message.id, result});
			}
			return;
		}
		const pending = this.pending.get(message.id!);
		if (!pending) {
			return;
		}
		this.pending.delete(message.id!);
		if (message.error) {
			pending.reject(new Error(message.error.message));
		} else {
			pending.resolve(message.result);
		}
	}

	progress(token: string | number | undefined, kind: string | undefined): void {
		if (token === undefined) {
			return;
		}
		if (kind === "begin") {
			this.loading.add(token);
		} else if (kind === "end") {
			this.loading.delete(token);
			if (!this.loading.size) {
				this.finishLoading();
			}
		}
	}

	finishLoading(): void {
		for (const done of this.loaded) {
			done();
		}
		this.loaded = [];
	}

	closed(reason: string): void {
		this.gone = reason;
		this.loading.clear();
		this.finishLoading();
		for (const pending of this.pending.values()) {
			pending.reject(new Error(reason));
		}
		this.pending.clear();
		this.onExit();
	}
}

export class Lsp {
	clients: Client[];
	servers: Record<string, Server>;
	serverFor: (path: string) => Server | undefined;
	// A file's changed text waiting to be sent, by its path.
	updateTimers: Map<string, ReturnType<typeof setTimeout>>;
	onDiagnostics: (path: string, items: Diagnostic[]) => void;

	constructor(servers: Record<string, Server> = SERVERS) {
		this.clients = [];
		this.updateTimers = new Map<string, ReturnType<typeof setTimeout>>();
		this.onDiagnostics = () => {};
		this.servers = servers;
		this.serverFor = (path) => this.servers[extname(path).toLowerCase()];
	}

	async definition(
		file: string,
		text: string,
		line: number,
		col: number,
		kind: LocationKind = "definition",
	): Promise<Location[]> {
		const position = {line, character: col};
		if (kind === "declaration") {
			try {
				return toLocations(
					await this.ask(file, text, "textDocument/declaration", {position}),
				);
			} catch (_err) {
				return toLocations(
					await this.ask(file, text, "textDocument/definition", {position}),
				);
			}
		}
		return toLocations(
			await this.ask(file, text, `textDocument/${kind}`, {position}),
		);
	}

	async rename(
		file: string,
		text: string,
		line: number,
		col: number,
		name: string,
	): Promise<FileEdit[]> {
		const edit = await this.ask(file, text, "textDocument/rename", {
			position: {line, character: col},
			newName: name,
		});
		if (!edit) {
			throw new Error("The language server can't rename this");
		}
		return toFileEdits(edit);
	}

	async format(
		file: string,
		text: string,
		lines: [number, number] | undefined,
		options: FormatOptions,
	): Promise<TextEdit[]> {
		const params = lines
			? {
				range: {
					start: {line: lines[0], character: 0},
					end: {line: lines[1] + 1, character: 0},
				},
				options,
			}
			: {options};
		return toTextEdits(
			await this.ask(
				file,
				text,
				lines ? "textDocument/rangeFormatting" : "textDocument/formatting",
				params,
			),
		);
	}

	async codeActions(
		file: string,
		text: string,
		line: number,
		col: number,
	): Promise<CodeAction[]> {
		const path = resolve(file);
		const client = this.clientFor(
			path,
			this.serverFor(path) ?? this.missing(path),
		);
		const diagnostics = client.diagnosticsOn(path, line);
		const at = {line, character: col};
		const result = await this.ask(file, text, "textDocument/codeAction", {
			range: {start: at, end: at},
			context: {diagnostics, triggerKind: 1},
		});
		const items = (Array.isArray(result) ? result : []) as Array<{
			title: string;
			command?: unknown;
			edit?: unknown;
			data?: unknown;
			isPreferred?: boolean;
			disabled?: unknown;
		}>;
		return items.filter((item) => !item.disabled).map((item) => ({
			title: item.title,
			preferred: Boolean(item.isPreferred),
			run: async () => {
				if (typeof item.command === "string") {
					return client.execute(item);
				}
				let action = item;
				if (!action.edit && !action.command && action.data !== undefined) {
					action = (await client.resolve(item)) as typeof item;
				}
				const edits = toFileEdits(action.edit);
				return action.command
					? [...edits, ...(await client.execute(action.command))]
					: edits;
			},
		}));
	}

	has(file: string): boolean {
		return this.serverFor(resolve(file)) !== undefined;
	}

	missing(path: string): never {
		throw new Error(`No language server for ${extname(path) || "this file"}`);
	}

	async references(
		file: string,
		text: string,
		line: number,
		col: number,
	): Promise<Location[]> {
		return toLocations(
			await this.ask(file, text, "textDocument/references", {
				position: {line, character: col},
				context: {includeDeclaration: true},
			}),
		);
	}

	async hover(
		file: string,
		text: string,
		line: number,
		col: number,
	): Promise<string | undefined> {
		return toHover(
			await this.ask(file, text, "textDocument/hover", {
				position: {line, character: col},
			}),
		);
	}

	async completion(
		file: string,
		text: string,
		line: number,
		col: number,
	): Promise<Completion[]> {
		return toCompletions(
			await this.ask(file, text, "textDocument/completion", {
				position: {line, character: col},
			}),
		);
	}

	async signature(
		file: string,
		text: string,
		line: number,
		col: number,
	): Promise<string | undefined> {
		return toSignature(
			await this.ask(file, text, "textDocument/signatureHelp", {
				position: {line, character: col},
			}),
		);
	}

	async symbols(file: string, text: string): Promise<SymbolEntry[]> {
		return toSymbols(
			await this.ask(file, text, "textDocument/documentSymbol", {}),
		);
	}

	start(file: string, text: string): void {
		const path = resolve(file);
		const server = this.serverFor(path);
		if (!server) {
			return;
		}
		try {
			this.clientFor(path, server)
				.update(path, server.languageId(extname(path).toLowerCase()), text);
		} catch (_err) {
			return;
		}
	}

	update(file: string, text: () => string): void {
		// Each file waits on its own, so that a change to one isn't lost to
		// a change to another.
		const path = resolve(file);
		clearTimeout(this.updateTimers.get(path));
		if (!this.clients.length) {
			return;
		}
		const timer = setTimeout(() => {
			this.updateTimers.delete(path);
			const server = this.serverFor(path);
			if (!server) {
				return;
			}
			// With no server installed for it, the change has no one to hear
			// it, as when the file was opened.
			try {
				this.clientFor(path, server)
					.update(path, server.languageId(extname(path).toLowerCase()), text());
			} catch (_err) {
				return;
			}
		}, UPDATE_DELAY);
		timer.unref();
		this.updateTimers.set(path, timer);
	}

	ask(
		file: string,
		text: string,
		method: string,
		params: object,
	): Promise<unknown> {
		const path = resolve(file);
		const server = this.serverFor(path);
		if (!server) {
			return Promise.reject(
				new Error(`No language server for ${extname(path) || "this file"}`),
			);
		}
		try {
			const client = this.clientFor(path, server);
			return client.ask(
				path,
				server.languageId(extname(path).toLowerCase()),
				text,
				method,
				params,
			);
		} catch (error) {
			return Promise.reject(error);
		}
	}

	stop(): void {
		for (const client of this.clients) {
			client.stop();
		}
		this.clients = [];
	}

	clientFor(path: string, server: Server): Client {
		const running = this.clients.find(
			(client) => client.server === server &&
				path.startsWith(client.root + sep),
		);
		if (running) {
			return running;
		}
		const root = findRoot(path, server.markers);
		const commands = typeof server.commands === "function"
			? server.commands(root)
			: server.commands;
		const names = commands.map((command) => command[0].split(sep).pop());
		for (const [name, ...args] of commands) {
			const command = name.includes(sep)
				? (existsSync(name) ? name : undefined)
				: findCommand(name, root);
			if (command) {
				const client = new Client(
					command,
					args,
					root,
					server.options?.(command),
				);
				client.server = server;
				client.onDiagnostics = (uri, items) => {
					if (uri.startsWith("file:")) {
						this.onDiagnostics(fileURLToPath(uri), items);
					}
				};
				client.onExit = () => {
					this.clients = this.clients.filter((other) => other !== client);
				};
				this.clients.push(client);
				return client;
			}
		}
		throw new Error(`Language server not found: install ${names.join(" or ")}`);
	}
}
