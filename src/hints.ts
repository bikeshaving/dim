export const HINTS: Record<string, Array<[string, string]>> = {
	" ": [
		["f", "find a file"],
		["s", "symbols in this file"],
		["d", "errors and warnings"],
	],
	g: [
		["g", "first line"],
		["d", "go to definition"],
		["r", "find references"],
		["j", "down a screen row"],
		["k", "up a screen row"],
		["e", "back to word end"],
		["_", "last non-blank"],
		["J", "join without spaces"],
		["u", "lowercase"],
		["U", "uppercase"],
		["~", "toggle case"],
		["I", "insert at column 1"],
	],
	z: [
		["c", "close fold"],
		["o", "open fold"],
		["a", "toggle fold"],
		["M", "close all folds"],
		["R", "open all folds"],
		["m", "close one level"],
		["r", "open one level"],
		["f", "make fold"],
		["d", "delete fold"],
		["j", "next fold"],
		["k", "previous fold"],
		["z", "center this line"],
		["t", "line to top"],
		["b", "line to bottom"],
	],
	"[": [
		["z", "start of fold"],
		["d", "previous error"],
	],
	"]": [
		["z", "end of fold"],
		["d", "next error"],
	],
	"<C-w>": [
		["w", "other pane"],
		["h", "file tree"],
		["o", "close the tree"],
		["q", "quit"],
	],
};

export function hintPrefix(pending: string[]): string | undefined {
	const keys = pending.join("").replace(/^"./, "").replace(/^[1-9]\d*/, "");
	return HINTS[keys] ? keys : undefined;
}
