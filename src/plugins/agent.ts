// A coding agent, spoken to over the Agent Client Protocol.
//
//   :agent message   asks it, with a link to the file in hand; with a range,
//                    those lines go too
//   :agent           shows the conversation
//   :agentstop       stops what it's doing
//
//   <C-q>   starts :agent on the command line
//
// The conversation is a buffer. What's typed under its last "You" is the
// next thing to say, and Enter in normal mode there says it.
import {relative, resolve} from "node:path";
import {pathToFileURL} from "node:url";

import {Edit} from "@b9g/revise/edit.js";

import type {AgentClient, AgentUpdate, PromptPart} from "../acp.ts";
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
}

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

		// The agent reads through Dim, so it sees text that isn't saved yet,
		// and what it writes is a change that can be undone.
		state.client = {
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
				dim.say("Type under You, and Enter says it");
				return;
			}
			if (state.busy) {
				dim.fail("The agent is still working; :agentstop stops it");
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
