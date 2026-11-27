import assert from "node:assert/strict";
import {test} from "node:test";

import {
	commandNamed,
	COMMANDS,
	commands,
	FILE_COMMANDS,
	own,
} from "../src/ex.ts";
import {insert, normal, visual} from "../src/keys.ts";
import {motions} from "../src/motions.ts";

test("every name vim's commands can be typed by has a command, and every command a name", () => {
	const names = COMMANDS.map(([full]) => full);
	assert.deepEqual(names.filter((name) => !Object.hasOwn(commands, name)), []);
	assert.deepEqual(
		Object.keys(commands).filter((name) => !names.includes(name)),
		[],
	);
	assert.deepEqual(
		names.filter((name, index) => names.indexOf(name) !== index),
		[],
	);
	assert.deepEqual(
		[...FILE_COMMANDS].filter((name) => !Object.hasOwn(commands, name)),
		[],
	);
	for (const run of [...Object.values(commands), ...Object.values(own)]) {
		assert.equal(typeof run, "function");
	}
});

test("a command's name can be cut as short as vim lets it, and no shorter", () => {
	assert.equal(commandNamed("w"), "write");
	assert.equal(commandNamed("wa"), "wall");
	assert.equal(commandNamed("s"), "substitute");
	assert.equal(commandNamed("se"), "set");
	assert.equal(commandNamed("ter"), "terminal");
	assert.equal(commandNamed("te"), undefined);
	assert.equal(commandNamed("writes"), undefined);
	// Each whole name finds itself, and so does its shortest spelling.
	for (const [full, min] of COMMANDS) {
		assert.equal(commandNamed(full), full);
		const short = commandNamed(full.slice(0, min));
		assert.ok(
			short !== undefined && short.startsWith(full.slice(0, min)),
			full,
		);
	}
});

test("Dim's own commands aren't names vim's can be typed by", () => {
	assert.deepEqual(
		Object.keys(own).filter((name) => commandNamed(name) !== undefined),
		[],
	);
});

test("every key in the tables has something to do, and no motion is also a key of normal mode", () => {
	for (const table of [normal, visual, insert, motions]) {
		for (const [key, run] of Object.entries(table)) {
			assert.equal(typeof run, "function", key);
		}
	}
	// A motion is read first, so a normal-mode key by the same name would never run.
	assert.deepEqual(
		Object.keys(normal).filter((key) => Object.hasOwn(motions, key)),
		[],
	);
});
