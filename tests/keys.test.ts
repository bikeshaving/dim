import assert from "node:assert/strict";
import {test} from "node:test";

import {toVimKey} from "../src/view.ts";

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
