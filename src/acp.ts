import {type ChildProcess, spawn} from "node:child_process";

export interface PermissionChoice {
	id: string;
	name: string;
	kind: string;
}

export type AgentUpdate =
	{kind: "text"; text: string} |
	{kind: "thought"; text: string} |
	{kind: "tool"; id: string; title?: string; status?: string; path?: string} |
	{kind: "plan"; entries: Array<{content: string; status: string}>};

// Something of Dim's the agent can call, as an MCP tool.
export interface Tool {
	name: string;
	description: string;
	inputSchema: object;
}

export interface AgentClient {
	// What the agent can call, and a call: its answer, or a throw.
	tools(): Tool[];
	call(name: string, args: Record<string, unknown>): Promise<string>;
	read(path: string): string | undefined;
	write(path: string, content: string): void;
	permit(title: string, choices: PermissionChoice[]): Promise<
		string | undefined
	>;
	update(update: AgentUpdate): void;
	exit(reason: string): void;
}

export type PromptPart =
	{type: "text"; text: string} |
	{type: "resource_link"; uri: string; name: string};

const PROTOCOL_VERSION = 1;

export class Agent {
	child: ChildProcess;
	nextId: number;
	pending: Map<
		number,
		{resolve: (value: unknown) => void; reject: (error: Error) => void}
	>;

	input: string;
	session: Promise<string>;
	gone: string | undefined;
	asking: Set<() => void>;
	client: AgentClient;

	constructor(command: string[], cwd: string, client: AgentClient) {
		this.nextId = 1;
		this.pending = new Map<
			number,
			{resolve: (value: unknown) => void; reject: (error: Error) => void}
		>();
		this.input = "";
		this.asking = new Set<() => void>();
		this.client = client;
		const [name, ...args] = command;
		this.child = spawn(name, args, {cwd, stdio: ["pipe", "pipe", "ignore"]});
		this.child.stdout!.setEncoding("utf8");
		this.child.stdout!.on("data", (chunk: string) => this.receive(chunk));
		this.child.stdin!.on("error", () => {});
		this.child.on("error", (error) => this.closed(error.message));
		this.child.on("exit", () => this.closed(`${name} stopped`));
		this.session = this.request("initialize", {
			protocolVersion: PROTOCOL_VERSION,
			clientCapabilities: {
				fs: {readTextFile: true, writeTextFile: true},
				terminal: false,
			},
			clientInfo: {name: "dim", version: "0.0.0"},
		}).then((result) => {
			// Dim's tools are served to the agent over this same pipe, when
			// it's an agent that can call them there.
			const can = (result as {
				agentCapabilities?: {mcpCapabilities?: {acp?: boolean}};
			} | null)?.agentCapabilities;
			const served = can?.mcpCapabilities ?? {};
			return this.request("session/new", {
				cwd,
				mcpServers: served.acp
					? [{type: "acp", name: "dim", serverId: "dim"}]
					: [],
			});
		})
			.then((result) => (result as {sessionId: string}).sessionId);
		this.session.catch(() => {});
	}

	async prompt(parts: PromptPart[]): Promise<string> {
		const sessionId = await this.session;
		const result = await this.request(
			"session/prompt",
			{sessionId, prompt: parts},
			false,
		);
		return (result as {stopReason?: string} | null)?.stopReason ?? "end_turn";
	}

	async cancel(): Promise<void> {
		for (const answer of this.asking) {
			answer();
		}
		this.asking.clear();
		const sessionId = await this.session;
		this.notify("session/cancel", {sessionId});
	}

	stop(): void {
		this.client = {...this.client, exit: () => {}};
		this.child.kill();
	}

	request(method: string, params: unknown, timed = true): Promise<unknown> {
		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			if (this.gone) {
				reject(new Error(this.gone));
				return;
			}
			const timer = timed
				? setTimeout(() => {
					this.pending.delete(id);
					reject(new Error(`The agent did not answer ${method}`));
				}, 60000)
				: undefined;
			timer?.unref();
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
		this.child.stdin!.write(
			`${JSON.stringify({jsonrpc: "2.0", ...message})}\n`,
		);
	}

	receive(chunk: string): void {
		this.input += chunk;
		for (let end = this.input.indexOf("\n");
			end >= 0;
			end = this.input.indexOf("\n")) {
			const line = this.input.slice(0, end).trim();
			this.input = this.input.slice(end + 1);
			if (line) {
				try {
					this.handle(JSON.parse(line));
				} catch (_err) {
					continue;
				}
			}
		}
	}

	handle(
		message: {
			id?: number;
			method?: string;
			params?: Record<string, unknown>;
			result?: unknown;
			error?: {message: string};
		},
	): void {
		if (message.method === "session/update") {
			this.onUpdate(
				message.params?.update as Record<string, unknown> | undefined,
			);
			return;
		}
		if (message.method !== undefined) {
			if (message.id !== undefined) {
				this.answer(message.id, message.method, message.params ?? {});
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

	async answer(
		id: number,
		method: string,
		params: Record<string, unknown>,
	): Promise<void> {
		const fail = (text: string): void =>
			this.send({id, error: {code: -32603, message: text}});
		try {
			if (method === "fs/read_text_file") {
				const text = this.client.read(String(params.path));
				if (text === undefined) {
					fail(`No such file: ${params.path}`);
					return;
				}
				const line = typeof params.line === "number" ? params.line : undefined;
				const limit = typeof params.limit === "number"
					? params.limit
					: undefined;
				const content = line || limit
					? text
						.split("\n")
						.slice((line ?? 1) - 1, limit ? (line ?? 1) - 1 + limit : undefined)
						.join("\n")
					: text;
				this.send({id, result: {content}});
			} else if (method === "fs/write_text_file") {
				this.client.write(String(params.path), String(params.content));
				this.send({id, result: null});
			} else if (method === "mcp/message") {
				// A message of the Model Context Protocol in an envelope: the
				// answer goes back in one, a failure of the tool's as well.
				const inner = (params.params ?? {}) as {
					name?: string;
					arguments?: Record<string, unknown>;
				};
				let result: unknown;
				if (params.method === "server/discover") {
					result = {
						supportedVersions: ["2026-07-28"],
						capabilities: {tools: {}},
						serverInfo: {name: "dim", version: "0.0.0"},
					};
				} else if (params.method === "tools/list") {
					result = {tools: this.client.tools()};
				} else if (params.method === "tools/call") {
					try {
						const text = await this.client.call(
							String(inner.name),
							inner.arguments ?? {},
						);
						result = {content: [{type: "text", text}]};
					} catch (error) {
						result = {
							content: [{type: "text", text: (error as Error).message}],
							isError: true,
						};
					}
				} else {
					this.send({
						id,
						result: {
							error: {code: -32601, message: `Dim has no ${params.method}`},
						},
					});
					return;
				}
				this.send({id, result: {result}});
			} else if (method === "session/request_permission") {
				const call = (params.toolCall ?? {}) as {title?: string};
				const choices = ((params.options ?? []) as Array<{
					optionId: string;
					name: string;
					kind: string;
				}>)
					.map((option) => ({
						id: option.optionId,
						name: option.name,
						kind: option.kind,
					}));
				let cancel: () => void = () => {};
				const cancelled = new Promise<undefined>((done) => {
					cancel = () => done(undefined);
					this.asking.add(cancel);
				});
				const choice = await Promise.race([
					this.client.permit(call.title ?? "The agent wants to act", choices),
					cancelled,
				]);
				this.asking.delete(cancel);
				this.send({
					id,
					result: {
						outcome: choice
							? {outcome: "selected", optionId: choice}
							: {outcome: "cancelled"},
					},
				});
			} else {
				this.send({
					id,
					error: {code: -32601, message: `Dim doesn't support ${method}`},
				});
			}
		} catch (error) {
			fail((error as Error).message);
		}
	}

	onUpdate(update: Record<string, unknown> | undefined): void {
		const content = update?.content as {type?: string; text?: string} |
			undefined;
		switch (update?.sessionUpdate) {
			case "agent_message_chunk":
				if (content?.type === "text" && content.text) {
					this.client.update({kind: "text", text: content.text});
				}
				return;
			case "agent_thought_chunk":
				if (content?.type === "text" && content.text) {
					this.client.update({kind: "thought", text: content.text});
				}
				return;
			case "tool_call":
			case "tool_call_update": {
				const [location] = (update.locations ?? []) as Array<{path?: string}>;
				this.client.update({
					kind: "tool",
					id: String(update.toolCallId),
					title: typeof update.title === "string" ? update.title : undefined,
					status: typeof update.status === "string" ? update.status : undefined,
					path: location?.path,
				});
				return;
			}
			case "plan":
				this.client.update({
					kind: "plan",
					entries: ((update.entries ?? []) as Array<{
						content: string;
						status: string;
					}>)
						.map((entry) => ({content: entry.content, status: entry.status})),
				});
				return;
		}
	}

	closed(reason: string): void {
		if (this.gone) {
			return;
		}
		this.gone = reason;
		for (const pending of this.pending.values()) {
			pending.reject(new Error(reason));
		}
		this.pending.clear();
		this.client.exit(reason);
	}
}
