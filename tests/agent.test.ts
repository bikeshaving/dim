import assert from "node:assert/strict";
import {test} from "node:test";
import {fileURLToPath} from "node:url";

import {Agent} from "../src/acp.ts";
import {Editor, type Host} from "../src/editor.ts";
import * as Plugging from "../src/plugging.ts";
import {agent as agentPlugin} from "../src/plugins/agent.ts";
import * as Screen from "../src/screen.ts";

const FAKE = fileURLToPath(new URL("fake-acp.mjs", import.meta.url));

async function until(check: () => boolean): Promise<void> {
	for (let i = 0; i < 200 && !check(); i++) {
		await new Promise((done) => setTimeout(done, 10));
	}
	assert.ok(check(), "timed out waiting");
}

function editor(t: {after(fn: () => void): void}): {
	dim: Editor;
	written: Record<string, string>;
} {
	const written: Record<string, string> = {};
	const agents: Agent[] = [];
	const host: Host = {
		read: (path) => (path === "a.txt" ? "quiet words\n" : undefined),
		write: (path, text) => {
			written[path] = text;
		},
		exists: () => true,
		quit: () => {},
		cwd: () => "/p",
	};
	t.after(() => {
		for (const agent of agents) {
			agent.stop();
		}
	});
	const dim = new Editor(host);
	Plugging.plug(dim, {
		agent: agentPlugin({
			connect(client) {
				const agent =
					new Agent([process.execPath, FAKE], process.cwd(), client);
				agents.push(agent);
				return agent;
			},
			read: (path) => host.read(path),
		}),
	});
	Screen.setSize(dim, 80, 23);
	dim.open("a.txt");
	return {dim, written};
}

test(":agent sends the prompt, and the agent reads unsaved text and writes through Dim once allowed", async (t) => {
	const {dim, written} = editor(t);
	dim.feedKeys("x:Agent make it loud<CR>");
	assert.equal(dim.windowCount, 2);
	await until(() => dim.ui.picker !== undefined);
	assert.equal(dim.ui.picker?.title, "Allow? Edit a.txt");
	assert.deepEqual(dim.ui.picker?.matches.map((match) => match.item.label), [
		"Allow",
		"Reject",
	]);
	dim.feedKeys("<CR>");
	await until(() => dim.ui.message?.text === "The agent is done");
	assert.deepEqual(dim.buffer.lines, ["UIET WORDS"]);
	assert.equal(written["a.txt"], "UIET WORDS\n");
	assert.equal(dim.buffer.modified, false);
	dim.feedKeys("u");
	assert.deepEqual(dim.buffer.lines, ["uiet words"]);
	dim.feedKeys("<C-w>l");
	assert.deepEqual(dim.buffer.lines, [
		"## You",
		"",
		"make it loud",
		"",
		"## Agent",
		"",
		"I'll make it loud.",
		"",
		"- ● Edit a.txt",
		"",
		"Done.",
		"Bye.",
		"",
		"## You",
		"",
		"",
	]);
	dim.feedKeys(":w<CR>");
	assert.match(dim.ui.message?.text ?? "", /E382/);
});

test("closing the permission list refuses, and the agent reports the step as failed", async (t) => {
	const {dim, written} = editor(t);
	dim.feedKeys(":agent make it loud<CR>");
	await until(() => dim.ui.picker !== undefined);
	dim.feedKeys("<Esc>");
	await until(() => dim.ui.message?.text === "The agent is done");
	assert.deepEqual(dim.buffer.lines, ["quiet words"]);
	assert.deepEqual(written, {});
	dim.feedKeys("<C-w>l");
	assert.equal(dim.buffer.lines.at(-5), "- ✗ Edit a.txt");
});

test("what's typed under You in the conversation is said with Enter", async (t) => {
	const {dim} = editor(t);
	dim.feedKeys(":agent<CR>");
	assert.equal(dim.windowCount, 2);
	dim.feedKeys("<C-w>l");
	assert.deepEqual(dim.buffer.lines, ["## You", "", ""]);
	// Nothing typed yet: Enter says nothing.
	dim.feedKeys("<CR>");
	assert.deepEqual(dim.buffer.lines, ["## You", "", ""]);
	dim.feedKeys("Gimake it<CR>loud<Esc><CR>");
	assert.deepEqual(dim.buffer.lines, [
		"## You",
		"",
		"make it",
		"loud",
		"",
		"## Agent",
	]);
	await until(() => dim.ui.picker !== undefined);
	dim.feedKeys("<CR>");
	await until(() => dim.ui.message?.text === "The agent is done");
	assert.deepEqual(dim.buffer.lines.slice(-5), ["Bye.", "", "## You", "", ""]);
	// Elsewhere Enter is the editor's own.
	dim.feedKeys("<C-w>h");
	dim.feedKeys("<CR>");
	assert.equal(dim.buffer.page, undefined);
});
