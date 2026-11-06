import {type ChildProcess, spawn} from "node:child_process";
import {existsSync} from "node:fs";
import {delimiter, dirname, extname, join, resolve, sep} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";

export interface Location {
	path: string;
	line: number;
	col: number;
}

interface Server {
	commands: string[][];
	markers: string[];
	languageId: (extension: string) => string;
}

const TYPESCRIPT: Server = {
	commands: [["typescript-language-server", "--stdio"]],
	markers: ["tsconfig.json", "jsconfig.json", "package.json"],
	languageId(extension) {
		const react = extension.endsWith("x");
		return /^\.[cm]?js/.test(extension)
			? (react ? "javascriptreact" : "javascript")
			: (react ? "typescriptreact" : "typescript");
	},
};
const PYTHON: Server = {
	commands: [["pyright-langserver", "--stdio"], ["basedpyright-langserver", "--stdio"], ["pylsp"]],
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
	languageId: (extension) => (extension === ".c" || extension === ".h" ? "c" : "cpp"),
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
};

const TIMEOUT = 30000;
const FIRST_OPEN_WAIT = 500;
const LOADING_LIMIT = 20000;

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
	const dirs = [join(root, "node_modules", ".bin"), ...(process.env.PATH ?? "").split(delimiter)];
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
			locations.push({path: fileURLToPath(uri), line: range.start.line, col: range.start.character});
		}
	}
	return locations;
}

class Client {
	readonly root: string;
	readonly command: string;
	private child: ChildProcess;
	private nextId = 1;
	private pending = new Map<number, {resolve: (value: unknown) => void; reject: (error: Error) => void}>();
	private input = Buffer.alloc(0);
	private ready: Promise<unknown>;
	private document: {uri: string; text: string; version: number} | undefined;
	private opened = false;
	private loading = new Set<string | number>();
	private loaded: Array<() => void> = [];
	private gone: string | undefined;
	onExit: () => void = () => {};

	constructor(command: string, args: string[], root: string) {
		this.command = command;
		this.root = root;
		this.child = spawn(command, args, {cwd: root, stdio: ["pipe", "pipe", "ignore"]});
		this.child.stdout!.on("data", (chunk: Buffer) => this.receive(chunk));
		this.child.stdin!.on("error", () => {});
		this.child.on("error", (error) => this.closed(error.message));
		this.child.on("exit", () => this.closed(`${command} stopped`));
		this.ready = this.request("initialize", {
			processId: process.pid,
			rootUri: pathToFileURL(root).href,
			workspaceFolders: [{uri: pathToFileURL(root).href, name: root}],
			capabilities: {
				window: {workDoneProgress: true},
				textDocument: {
					synchronization: {didSave: false},
					definition: {linkSupport: true},
				},
			},
		}).then(() => this.notify("initialized", {}));
	}

	async definition(path: string, languageId: string, text: string, line: number, col: number): Promise<Location[]> {
		await this.ready;
		const uri = pathToFileURL(path).href;
		this.sync(uri, languageId, text);
		if (!this.opened) {
			this.opened = true;
			await new Promise((done) => setTimeout(done, FIRST_OPEN_WAIT));
		}
		await this.doneLoading();
		const result = await this.request("textDocument/definition", {
			textDocument: {uri},
			position: {line, character: col},
		});
		return toLocations(result);
	}

	stop(): void {
		this.onExit = () => {};
		this.child.kill();
	}

	private doneLoading(): Promise<void> {
		if (!this.loading.size) {
			return Promise.resolve();
		}
		return new Promise((done) => {
			this.loaded.push(done);
			setTimeout(done, LOADING_LIMIT).unref();
		});
	}

	private sync(uri: string, languageId: string, text: string): void {
		const current = this.document;
		if (current?.uri === uri) {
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
		if (current) {
			this.notify("textDocument/didClose", {textDocument: {uri: current.uri}});
		}
		this.document = {uri, text, version: 1};
		this.notify("textDocument/didOpen", {textDocument: {uri, languageId, version: 1, text}});
	}

	private request(method: string, params: unknown): Promise<unknown> {
		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			if (this.gone) {
				reject(new Error(this.gone));
				return;
			}
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`${this.command} did not answer in ${TIMEOUT / 1000} seconds`));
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

	private notify(method: string, params: unknown): void {
		this.send({method, params});
	}

	private send(message: object): void {
		const body = JSON.stringify({jsonrpc: "2.0", ...message});
		this.child.stdin!.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
	}

	private receive(chunk: Buffer): void {
		this.input = Buffer.concat([this.input, chunk]);
		for (;;) {
			const end = this.input.indexOf("\r\n\r\n");
			if (end < 0) {
				return;
			}
			const length = /content-length: *(\d+)/i.exec(this.input.toString("latin1", 0, end))?.[1];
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

	private handle(message: {
		id?: number;
		method?: string;
		params?: {items?: unknown[]; token?: string | number; value?: {kind?: string}};
		result?: unknown;
		error?: {message: string};
	}): void {
		if (message.method === "$/progress") {
			this.progress(message.params?.token, message.params?.value?.kind);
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

	private progress(token: string | number | undefined, kind: string | undefined): void {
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

	private finishLoading(): void {
		for (const done of this.loaded) {
			done();
		}
		this.loaded = [];
	}

	private closed(reason: string): void {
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
	private clients: Client[] = [];
	private servers: Record<string, Server>;
	private serverFor: (path: string) => Server | undefined;

	constructor(servers: Record<string, Server> = SERVERS) {
		this.servers = servers;
		this.serverFor = (path) => this.servers[extname(path).toLowerCase()];
	}

	async definition(file: string, text: string, line: number, col: number): Promise<Location[]> {
		const path = resolve(file);
		const server = this.serverFor(path);
		if (!server) {
			throw new Error(`Dim has no language server for ${extname(path) || "this file"}`);
		}
		const client = this.clientFor(path, server);
		return client.definition(path, server.languageId(extname(path).toLowerCase()), text, line, col);
	}

	stop(): void {
		for (const client of this.clients) {
			client.stop();
		}
		this.clients = [];
	}

	private clientFor(path: string, server: Server): Client {
		const names = server.commands.map((command) => command[0]);
		const running = this.clients.find((client) =>
			names.some((name) => client.command.endsWith(name)) && path.startsWith(client.root + sep));
		if (running) {
			return running;
		}
		const root = findRoot(path, server.markers);
		for (const [name, ...args] of server.commands) {
			const command = name.includes(sep) ? name : findCommand(name, root);
			if (command) {
				const client = new Client(command, args, root);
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
