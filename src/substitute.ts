// :s, which puts one text in place of another on a range of lines, and
// the question it asks of each match when it's told to confirm.
import type {Editor} from "./editor.ts";
import {firstNonBlank, vimToRegExp} from "./text.ts";

// :s///c stops at each match and asks. The answer is one key.
export function confirmNext(editor: Editor): void {
	const state = editor.ex.subConfirm;
	if (!state) {
		return;
	}
	for (; state.line <= state.to; state.line++, state.col = 0) {
		state.regexp.lastIndex = state.col;
		const match = state.regexp.exec(editor.buffer.lines[state.line]);
		if (match && match[0].length) {
			state.match = match;
			editor.window.cursor = {line: state.line, col: match.index};
			editor.window.openFoldAtCursor = true;
			const groups = match.slice(1) as Array<string | undefined>;
			editor.ui.message = {
				text: `replace with ${state.expand(match[0], groups).replaceAll("\n", "^M")} (y/n/a/q/l)?`,
				error: false,
			};
			return;
		}
	}
	editor.ex.subConfirm = undefined;
	editor.closeChange();
	editor.info(
		state.count
			? `${state.count} substitution${state.count === 1 ? "" : "s"}`
			: "Nothing replaced",
	);
}

export function confirmKey(editor: Editor, key: string): void {
	const state = editor.ex.subConfirm!;
	const replace = (): void => {
		const match = state.match!;
		const text = editor.buffer.lines[state.line];
		const pieces = (text.slice(0, match.index) +
			state.expand(
				match[0],
				match.slice(1) as Array<string | undefined>,
			)).split("\n");
		const col = pieces[pieces.length - 1].length;
		pieces[pieces.length - 1] += text.slice(match.index + match[0].length);
		editor.change();
		editor.buffer.lines.splice(state.line, 1, ...pieces);
		state.line += pieces.length - 1;
		state.to += pieces.length - 1;
		state.col = col;
		state.count++;
	};
	const skip = (): void => {
		state.col = state.match!.index + state.match![0].length;
	};
	const advance = (): void => {
		if (!state.every) {
			state.line++;
			state.col = 0;
		}
	};
	if (key === "y" || key === "l") {
		replace();
		advance();
		if (key === "l") {
			state.line = state.to + 1;
		}
	} else if (key === "n") {
		skip();
		advance();
	} else if (key === "a") {
		while (editor.ex.subConfirm) {
			replace();
			advance();
			confirmNext(editor);
		}
		return;
	} else if (key === "q" || key === "<Esc>" || key === "<C-c>") {
		state.line = state.to + 1;
	}
	confirmNext(editor);
}

export function substitute(
	editor: Editor,
	from: number,
	to: number,
	pattern: string,
	replacement: string,
	flags: string,
): void {
	if (replacement.startsWith("\\=")) {
		editor.error("Dim has no expressions, so :s can't put \\= in");
		return;
	}
	const global = flags.includes("g");
	let source = pattern;
	if (flags.includes("i")) {
		source += "\\c";
	} else if (flags.includes("I")) {
		source += "\\C";
	}
	let regexp: RegExp;
	try {
		regexp = vimToRegExp(source, editor.options, global);
	} catch (_err) {
		editor.error(`E383: Invalid search string: ${pattern}`);
		return;
	}
	editor.search.last = {pattern, forward: true};
	editor.search.lastSub = {pattern, replacement};
	editor.search.highlight = true;
	const expand = (match: string, groups: Array<string | undefined>): string => {
		let out = "";
		// \u and \l change the case of the next letter; \U and \L of
		// everything up to \e or \E.
		let once = "";
		let run = "";
		const add = (text: string): void => {
			if (run) {
				text = run === "U" ? text.toUpperCase() : text.toLowerCase();
			}
			if (once && text) {
				text =
					(once === "u" ? text[0].toUpperCase() : text[0].toLowerCase()) +
					text.slice(1);
				once = "";
			}
			out += text;
		};
		for (let i = 0; i < replacement.length; i++) {
			const ch = replacement[i];
			if (ch === "\\" && i + 1 < replacement.length) {
				const next = replacement[++i];
				if (/\d/.test(next)) {
					add(next === "0" ? match : (groups[Number(next) - 1] ?? ""));
				} else if (next === "r" || next === "n") {
					out += "\n";
				} else if (next === "t") {
					out += "\t";
				} else if (next === "u" || next === "l") {
					once = next;
				} else if (next === "U" || next === "L") {
					run = next;
				} else if (next === "e" || next === "E") {
					run = "";
				} else {
					add(next);
				}
			} else if (ch === "&") {
				add(match);
			} else {
				add(ch);
			}
		}
		return out;
	};
	if (flags.includes("c")) {
		editor.ex.subConfirm = {
			regexp: vimToRegExp(source, editor.options, true),
			expand,
			every: global,
			line: from,
			col: 0,
			to,
			count: 0,
		};
		confirmNext(editor);
		return;
	}
	let total = 0;
	let changedLines = 0;
	let lastChanged = -1;
	const result: string[] = [];
	for (let line = from; line <= to; line++) {
		let count = 0;
		const replaced = editor.buffer.lines[line].replace(
			regexp,
			(match: string, ...args: unknown[]) => {
				count++;
				const offset = args.findIndex((arg) => typeof arg === "number");
				return expand(
					match,
					args.slice(0, offset) as Array<string | undefined>,
				);
			},
		);
		if (count) {
			total += count;
			changedLines++;
		}
		const split = replaced.split("\n");
		result.push(...split);
		if (count) {
			lastChanged = result.length - split.length;
		}
	}
	if (!total) {
		if (!flags.includes("e")) {
			editor.error(`E486: Pattern not found: ${pattern}`);
		}
		return;
	}
	if (flags.includes("n")) {
		editor.info(
			`${total} match${total === 1 ? "" : "es"} on ${changedLines} line${changedLines === 1 ? "" : "s"}`,
		);
		return;
	}
	editor.change();
	editor.buffer.lines.splice(from, to - from + 1, ...result);
	const line = from + lastChanged;
	editor.window.cursor = {line, col: firstNonBlank(editor.buffer.lines[line])};
	if (total > 2) {
		editor.info(
			`${total} substitution${total === 1 ? "" : "s"} on ${changedLines} line${changedLines === 1 ? "" : "s"}`,
		);
	}
}
