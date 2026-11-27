import {fileURLToPath} from "node:url";

let input = "";
let nextId = 1000;
const waiting = new Map();
const send = (message) =>
	process.stdout.write(`${JSON.stringify({jsonrpc: "2.0", ...message})}\n`);
const ask = (method, params) => new Promise((done) => {
	const id = nextId++;
	waiting.set(id, done);
	send({id, method, params});
});
const update = (sessionId, value) =>
	send({method: "session/update", params: {sessionId, update: value}});

async function prompt(id, {sessionId, prompt: parts}) {
	const link = parts.find((part) => part.type === "resource_link");
	const path = fileURLToPath(link.uri);
	update(sessionId, {
		sessionUpdate: "agent_message_chunk",
		content: {type: "text", text: "I'll make "},
	});
	update(sessionId, {
		sessionUpdate: "agent_message_chunk",
		content: {type: "text", text: "it loud."},
	});
	update(sessionId, {
		sessionUpdate: "tool_call",
		toolCallId: "t1",
		title: `Edit ${link.name}`,
		status: "pending",
		locations: [{path}],
	});
	const {result: read} = await ask("fs/read_text_file", {sessionId, path});
	const {result: permission} = await ask("session/request_permission", {
		sessionId,
		toolCall: {toolCallId: "t1", title: `Edit ${link.name}`},
		options: [
			{optionId: "yes", name: "Allow", kind: "allow_once"},
			{optionId: "no", name: "Reject", kind: "reject_once"},
		],
	});
	if (
		permission.outcome.outcome === "selected" &&
		permission.outcome.optionId === "yes"
	) {
		await ask("fs/write_text_file", {
			sessionId,
			path,
			content: read.content.toUpperCase(),
		});
		update(sessionId, {
			sessionUpdate: "tool_call_update",
			toolCallId: "t1",
			status: "completed",
		});
		update(sessionId, {
			sessionUpdate: "agent_message_chunk",
			content: {type: "text", text: "Done.\nBye."},
		});
	} else {
		update(sessionId, {
			sessionUpdate: "tool_call_update",
			toolCallId: "t1",
			status: "failed",
		});
	}
	send({id, result: {stopReason: "end_turn"}});
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
	input += chunk;
	for (let end = input.indexOf("\n"); end >= 0; end = input.indexOf("\n")) {
		const message = JSON.parse(input.slice(0, end));
		input = input.slice(end + 1);
		if (message.method === "initialize") {
			send({
				id: message.id,
				result: {protocolVersion: 1, agentCapabilities: {}},
			});
		} else if (message.method === "session/new") {
			send({id: message.id, result: {sessionId: "s1"}});
		} else if (message.method === "session/prompt") {
			prompt(message.id, message.params);
		} else if (message.id !== undefined && waiting.has(message.id)) {
			waiting.get(message.id)(message);
			waiting.delete(message.id);
		}
	}
});
