// Symbols by name, as Lean's editors have them: \to is → and \<> is ⟨⟩.
//
// The names are those of the Lean extension for VS Code, whose table
// lean.json is, unchanged: lean4-unicode-input/src/abbreviations.json of
// https://github.com/leanprover/vscode-lean4, under the Apache License 2.0.
import table from "./lean.json" with {type: "json"};

const SYMBOLS: Record<string, string> = table;

// Shortest first, so that part of a name stands for the shortest it begins.
const NAMES = Object.keys(SYMBOLS)
	.sort((one, other) => one.length - other.length || (one < other ? -1 : 1));

// Where the cursor goes in a symbol that's a pair to type between.
const CURSOR = "$CURSOR";

// The symbol for what's typed after a backslash, by its name or by the
// shortest name beginning so, and how far into it the cursor is left.
export function symbol(typed: string): {text: string; at: number} | undefined {
	const name = Object.hasOwn(SYMBOLS, typed)
		? typed
		: typed ? NAMES.find((each) => each.startsWith(typed)) : undefined;
	if (name === undefined) {
		return undefined;
	}
	const found = SYMBOLS[name];
	const at = found.indexOf(CURSOR);
	return at < 0
		? {text: found, at: found.length}
		: {text: found.replace(CURSOR, ""), at};
}
