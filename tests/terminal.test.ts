import assert from "node:assert/strict";
import {test} from "node:test";

import {Editor, type Host} from "../src/editor.ts";
import * as Screen from "../src/screen.ts";
import * as Windows from "../src/windows.ts";

const host: Host = {
	read: () => "a\nb\nc\n",
	write: () => {},
	exists: () => true,
	quit: () => {},
	shell: "/bin/zsh",
	list: () => [],
	cwd: () => "/p",
};

function editor(): Editor {
	const made = new Editor(host);
	Screen.setSize(made, 80, 23);
	made.open("a.txt");
	return made;
}

test("<C-t> opens a shell, hides it, and shows it again", () => {
	const dim = editor();
	dim.feedKeys("<C-t>");
	assert.deepEqual(dim.term.pane, {command: "/bin/zsh", run: 1, open: true});
	assert.equal(dim.layout.focus, "terminal");
	dim.feedKeys("<C-t>");
	assert.equal(dim.term.pane.open, true);
	dim.feedKeys("<C-w>k");
	assert.equal(dim.layout.focus, "editor");
	dim.feedKeys("<C-t>");
	assert.equal(dim.term.pane?.open, false);
	assert.equal(dim.layout.focus, "editor");
	dim.feedKeys("<C-t>");
	assert.equal(dim.term.pane?.run, 1);
	assert.equal(dim.term.pane?.open, true);
});

test(":term runs a command, and any key closes it after it exits", () => {
	const dim = editor();
	dim.feedKeys(":term make test<CR>");
	assert.equal(dim.term.pane?.command, "make test");
	Windows.terminalExited(dim, 2);
	dim.feedKeys("x");
	assert.equal(dim.term.pane, undefined);
	assert.equal(dim.layout.focus, "editor");
});

test("<C-w> moves between the tree, the file and the terminal", () => {
	const dim = editor();
	dim.feedKeys(":tree<CR>");
	dim.feedKeys("<C-w>l:term<CR>");
	assert.equal(dim.layout.focus, "terminal");
	dim.feedKeys("<C-w>w");
	assert.equal(dim.layout.focus, "tree");
	dim.feedKeys("<C-w>w");
	assert.equal(dim.layout.focus, "editor");
	dim.feedKeys("<C-w>j");
	assert.equal(dim.layout.focus, "terminal");
	dim.feedKeys("<C-w>p");
	assert.equal(dim.layout.focus, "editor");
	dim.feedKeys("<C-w>j<C-w>.");
	assert.deepEqual(dim.term.input, ["\x17"]);
	dim.feedKeys("<C-w>:q<CR>");
	assert.equal(dim.term.pane, undefined);
	assert.equal(dim.layout.focus, "editor");
});

test("<C-w>+, <C-w>-, :resize and <C-w>= set the terminal's height", () => {
	const dim = editor();
	dim.feedKeys("<C-t>");
	dim.term.shownRows = 9;
	dim.feedKeys("<C-w>+");
	assert.equal(dim.term.rows, 10);
	dim.feedKeys("<C-w>-");
	assert.equal(dim.term.rows, 8);
	dim.feedKeys("<C-w>:resize 5<CR>");
	assert.equal(dim.term.rows, 6);
	dim.feedKeys("<C-w>=");
	assert.equal(dim.term.rows, undefined);
	dim.feedKeys("<C-w>k<C-w>+");
	assert.equal(dim.term.rows, undefined);
});

test("<C-w>h from the terminal goes to the tree", () => {
	const dim = editor();
	dim.feedKeys(":tree<CR><C-w>l:term<CR>");
	assert.equal(dim.layout.focus, "terminal");
	dim.feedKeys("<C-w>h");
	assert.equal(dim.layout.focus, "tree");
});
