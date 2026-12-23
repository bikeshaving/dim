import assert from "node:assert/strict";
import {test} from "node:test";

import {toUsKey, toVimKey} from "../src/view.ts";

const key = (init: Partial<KeyboardEvent>): string | undefined =>
	toVimKey(
		{
			key: "",
			ctrlKey: false,
			altKey: false,
			metaKey: false,
			shiftKey: false,
			...init,
		} as KeyboardEvent,
	);

test("Shift and Ctrl on Enter, and Shift on Backspace and Escape, act like the plain key", () => {
	assert.equal(key({key: "Enter", shiftKey: true}), "<CR>");
	assert.equal(key({key: "Enter", ctrlKey: true}), "<CR>");
	assert.equal(key({key: "Backspace", shiftKey: true}), "<BS>");
	assert.equal(key({key: "Escape", shiftKey: true}), "<Esc>");
	assert.equal(key({key: "Tab", shiftKey: true}), "<S-Tab>");
	assert.equal(key({key: "A", shiftKey: true}), "A");
	assert.equal(key({key: "w", ctrlKey: true}), "<C-w>");
});

test("a key the terminal places on the keyboard is the US key there, and one it doesn't place is left to Dim", () => {
	const us = (init: Partial<KeyboardEvent>) =>
		toUsKey(
			{
				key: "",
				code: "",
				ctrlKey: false,
				altKey: false,
				metaKey: false,
				shiftKey: false,
				...init,
			} as KeyboardEvent,
		);
	assert.equal(us({key: "о", code: "KeyJ"}), "j");
	assert.equal(us({key: "Ч", code: "KeyX", shiftKey: true}), "X");
	assert.equal(us({key: "о", code: "KeyJ", ctrlKey: true}), "<C-j>");
	assert.equal(us({key: "ж", code: "Semicolon", shiftKey: true}), ":");
	assert.equal(us({key: "о", code: ""}), undefined);
	// Dvorak's keys are Latin letters already, wherever they are.
	assert.equal(us({key: "j", code: "KeyC"}), undefined);
});
