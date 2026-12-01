// A coding agent, spoken to over the Agent Client Protocol.
//
//   :agent message   asks it, with a link to the file in hand; with a range,
//                    those lines go too
//   :agent           shows the conversation
//   :agentstop       stops what it's doing
//
//   <C-q>   starts :agent on the command line
//
// The agent can drive Dim as well as talk: it's given tools that run ex
// commands and type keys in the pane beside the conversation, where they
// can be watched, and one to see where it is. It's asked about once.
//
// The conversation is a buffer. What's typed under its last "You" is the
// next thing to say, and Enter in normal mode there says it.
import {relative, resolve} from "node:path";
import {pathToFileURL} from "node:url";

import {Edit} from "@b9g/revise/edit.js";

import type {AgentClient, AgentUpdate, PromptPart, Tool} from "../acp.ts";
import type {Anchor, Buffer, Plugin} from "../plugin.ts";

export interface Handle {
	prompt(parts: PromptPart[]): Promise<string>;
	cancel(): void;
}

// What runs the agent, and reads the files no buffer holds.
export interface Source {
	connect(client: AgentClient): Handle;
	read(path: string): string | undefined;
}

interface State {
	handle?: Handle;
	// What the agent calls: the code that was loaded last, so a reload of
	// the plugin is heard by an agent that's already running.
	client?: AgentClient;
	busy?: boolean;
	// What the conversation ends with, which says how the next part joins it.
	tail?: "start" | "text" | "tool";
	// The line each step has, so it can be marked as it goes. It stays
	// with its text, whatever is changed above it.
	tools?: Record<string, {at: Anchor; title: string; status: string}>;
	// Whether the agent may drive Dim, once that's been answered.
	drives?: boolean;
}

const takes = (description: string): object => ({
	type: "object",
	properties: {text: {type: "string", description}},
	required: ["text"],
});

// What the agent is told it can do to Dim.
const TOOLS: Tool[] = [
	{
		name: "run",
		description:
			"Runs ex commands in Dim, the vim-like editor the user is watching, as if typed after a colon, one to a line. They act on the live buffer in the pane beside this conversation, unsaved changes included; each is a step of undo, and nothing is saved until :w or :update. Vim's ex commands work: ranges (%, ., $, 'a, /pat/), :s, :g, :v, :normal, :m, :t, :d, :y, :pu and registers, :sort, :e {file}, :b. Prefer them to rewriting text: :40,80m 12 moves lines without retyping them, and :g/pat/d or :%s does in one command what many edits would. :grep {text} lists matches, and :cfdo {command} | update then runs a command in every file listed. :a, :i and :c take the lines after them as text, up to a line that is only a dot. There is no Vimscript: no :execute, :if, variables, or \\= in :s. Returns what Dim said, then where the cursor is.",
		inputSchema: takes("The commands, without the colon."),
	},
	{
		name: "keys",
		description:
			"Types keys in Dim in normal mode, as vim would take them, in the pane beside this conversation. Special keys are written <Esc>, <CR>, <Tab>, <C-w>. Use it to move as the user would, so they can follow: gd, ]c, /text<CR>, gg. Returns where the cursor is.",
		inputSchema: takes("The keys."),
	},
	{
		name: "look",
		description:
			"Shows the file in the pane beside this conversation, the cursor, and the lines about it. Give a file's name to go to it first, with :{line} after it for a line.",
		inputSchema: {
			type: "object",
			properties: {
				file: {type: "string", description: "A file to open, if any."},
			},
		},
	},
];

const PAGE = "Agent";
const YOU = "## You";
const AGENT = "## Agent";
const MARKS: Record<string, string> = {
	pending: "○",
	in_progress: "◐",
	completed: "●",
	failed: "✗",
};

export function agent(source: Source): Plugin {
	return (dim) => {
		const state = dim.data as State;
		const log = (): Buffer =>
			dim.page(PAGE, undefined, {
				filetype: "markdown",
				beside: true,
				editable: true,
			});

		const append = (buffer: Buffer, text: string): void => {
			const old = buffer.text();
			buffer.apply(Edit.builder(old).retain(old.length).insert(text).build());
		};

		// What's been typed to say next: the lines under the last "You",
		// when the agent hasn't answered them.
		const draft =
			(buffer: Buffer): {from: number; text: string} | undefined => {
				const from = buffer.lines.lastIndexOf(YOU);
				if (from < 0 || buffer.lines.lastIndexOf(AGENT) > from) {
					return undefined;
				}
				return {from, text: buffer.lines.slice(from + 1).join("\n").trim()};
			};

		// Leaves room to type the next thing to say.
		const invite = (buffer: Buffer): void => {
			if (!draft(buffer)) {
				append(buffer, `${buffer.text() ? "\n\n" : ""}${YOU}\n\n`);
			}
		};

		const update = (update: AgentUpdate): void => {
			const buffer = log();
			switch (update.kind) {
				case "text":
					append(
						buffer,
						state.tail === "text" ? update.text : `\n\n${update.text}`,
					);
					state.tail = "text";
					return;
				case "thought":
					dim.say("The agent is thinking...");
					return;
				case "plan": {
					const now = update.entries.find(
						(entry) => entry.status === "in_progress",
					);
					if (now) {
						dim.say(`The agent is working: ${now.content}`);
					}
					return;
				}
				case "tool": {
					const tools = (state.tools ??= {});
					const known = tools[update.id];
					const title = update.title ?? known?.title ?? "tool";
					const status = update.status ?? known?.status ?? "pending";
					const row = `- ${MARKS[status] ?? "○"} ${title}`;
					if (known) {
						known.title = title;
						known.status = status;
						const {lines} = buffer;
						const {line} = known.at;
						const before =
							lines.slice(0, line).join("\n").length + (line ? 1 : 0);
						const old = buffer.text();
						buffer.apply(
							Edit.builder(old)
								.retain(before)
								.delete(lines[line].length)
								.insert(row)
								.retain(old.length - before - lines[line].length)
								.build(),
						);
						return;
					}
					append(buffer, state.tail === "tool" ? `\n${row}` : `\n\n${row}`);
					tools[update.id] = {
						at: buffer.anchor(buffer.lines.length - 1),
						title,
						status,
					};
					state.tail = "tool";
					return;
				}
			}
		};

		// Where the cursor is and the lines about it, as the agent is shown
		// them.
		const view = (): string => {
			const buffer = dim.current();
			const {line, col} = dim.cursor();
			const first = Math.max(0, line - 12);
			const name = buffer.path === undefined
				? `[${buffer.page ?? "No Name"}]`
				: relative(dim.cwd(), buffer.path);
			return [
				`${name}${buffer.modified ? " [+]" : ""}, line ${line + 1} of ${buffer.lines.length}, column ${col + 1}`,
				...buffer
					.lines.slice(first, line + 13)
					.map((each, index) =>
						`${first + index === line ? ">" : " "}${String(first + index + 1).padStart(5)}  ${each}`,
					),
			].join("\n");
		};

		// What the agent does, it does in the pane the conversation is
		// beside, whichever of them the cursor is in.
		const beside = (act: () => string): string => {
			const away = dim.current().page === PAGE && dim.previous() !== undefined;
			if (away) {
				dim.run("wincmd p");
			}
			try {
				return act();
			} finally {
				if (away) {
					dim.run("wincmd p");
				}
			}
		};

		// The agent reads through Dim, so it sees text that isn't saved yet,
		// and what it writes is a change that can be undone.
		state.client = {
			tools: () => TOOLS,
			async call(name, args) {
				// Driving Dim is all the user can do in it, the shell included,
				// so it's theirs to allow.
				state.drives ??=
					(await dim.ask(
						"Let the agent drive Dim? It can do here whatever you can",
						["Yes", "No"],
					)) === 0;
				if (!state.drives) {
					throw new Error("The user doesn't want Dim driven");
				}
				const given = String(args.text ?? "");
				const answer = beside(() => {
					if (name === "run") {
						const said = dim.run(given);
						// What a command shows over the buffer goes to the agent,
						// and needn't stay in the way.
						dim.show("");
						if (said?.failed) {
							throw new Error(said.text);
						}
						return `${said ? `${said.text}\n\n` : ""}${view()}`;
					}
					if (name === "keys") {
						dim.feed(`<Esc>${given}`);
						return view();
					}
					if (name === "look") {
						const place = /^(.*?)(?::(\d+))?$/.exec(String(args.file ?? ""))!;
						if (place[1]) {
							dim.go({
								path: resolve(dim.cwd(), place[1]),
								line: Math.max(0, Number(place[2] ?? 1) - 1),
							});
						}
						return view();
					}
					throw new Error(`Dim has no tool called ${name}`);
				});
				dim.redraw();
				return answer;
			},
			read(path) {
				const buffer = dim
					.buffers()
					.find((each) => each.path === resolve(dim.cwd(), path));
				return buffer ? `${buffer.text()}\n` : source.read(path);
			},
			write(path, content) {
				const buffer = dim.file(path);
				const text = content.replaceAll("\r\n", "\n").replace(/\n$/, "");
				if (text !== buffer.text()) {
					buffer.apply(Edit.diff(buffer.text(), text));
				}
				buffer.write();
			},
			async permit(title, choices) {
				const chosen = await dim.ask(
					`Allow? ${title}`,
					choices.map((choice) => choice.name),
				);
				return (chosen === undefined
					? choices.find((choice) => choice.kind === "reject_once")
					: choices[chosen])?.id;
			},
			update(said) {
				update(said);
				dim.redraw();
			},
			exit(reason) {
				state.handle = undefined;
				if (state.busy) {
					state.busy = false;
					dim.fail(`Agent: ${reason}`);
					invite(log());
				}
				dim.redraw();
			},
		};

		// Says the text to the agent, after whatever was typed in the
		// conversation to say next.
		const ask = (typed: string, range?: [number, number]): void => {
			const waiting = draft(log());
			const text = [waiting?.text, typed].filter(Boolean).join("\n\n");
			if (!text) {
				invite(log());
				dim.say("Type under You, then Enter to send");
				return;
			}
			if (state.busy) {
				dim.fail("The agent is still working. :agentstop to stop it");
				return;
			}
			const parts: PromptPart[] = [{type: "text", text}];
			// Said from the conversation, it's about the file that was being
			// read before.
			const here = dim.current().page === PAGE
				? dim.previous() ?? dim.current()
				: dim.current();
			if (here.path !== undefined) {
				const name = relative(dim.cwd(), here.path);
				parts.push({
					type: "resource_link",
					uri: pathToFileURL(here.path).href,
					name,
				});
				if (range) {
					const lines = here.lines.slice(range[0], range[1] + 1).join("\n");
					parts.push({
						type: "text",
						text: `Lines ${range[0] + 1}-${range[1] + 1} of ${name}:\n\`\`\`\n${lines}\n\`\`\``,
					});
				}
			}
			const buffer = log();
			const old = buffer.text();
			const kept = waiting
				? buffer.lines.slice(0, waiting.from).join("\n").length +
					(waiting.from ? 1 : 0)
				: old.length;
			buffer.apply(
				Edit.builder(old)
					.retain(kept)
					.delete(old.length - kept)
					.insert(
						`${waiting || !old ? "" : "\n\n"}${YOU}\n\n${text}\n\n${AGENT}`,
					)
					.build(),
			);
			state.tail = "start";
			state.tools = {};
			state.handle ??= source.connect({
				tools: () => state.client?.tools() ?? [],
				call: async (name, args) => state.client!.call(name, args),
				read: (path) => state.client?.read(path),
				write: (path, content) => state.client?.write(path, content),
				permit: async (title, choices) => state.client?.permit(title, choices),
				update: (said) => state.client?.update(said),
				exit: (reason) => state.client?.exit(reason),
			});
			state.busy = true;
			dim.say("The agent is working...");
			const done = (show: () => void): void => {
				state.busy = false;
				show();
				invite(log());
				dim.redraw();
			};
			state.handle.prompt(parts).then((stop) => done(() => {
				if (stop === "cancelled") {
					append(log(), "\n\n(stopped)");
				} else if (stop !== "end_turn") {
					append(log(), `\n\n(stopped: ${stop})`);
				}
				dim.say("The agent is done");
			}), (error: Error) => done(() => dim.fail(`Agent: ${error.message}`)));
		};

		return {
			commands: {
				agent: (arg, {range}) => ask(arg, range),

				agentstop() {
					if (state.busy) {
						state.handle?.cancel();
						dim.say("Stopping the agent...");
					} else {
						dim.say("The agent isn't working on anything");
					}
				},
			},

			keys: {
				"<C-q>": () => dim.feed(":agent "),
				"<CR>": () => {
					if (dim.current().page !== PAGE) {
						return false;
					}
					ask("");
					return undefined;
				},
			},
		};
	};
}
