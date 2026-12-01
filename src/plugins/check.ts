// Runs a program that checks the project, a compiler or a linter, and
// notes what it reports on the lines it names.
//
//   :check bunx tsc --noEmit   runs it, and lists what it found
//   :check                     runs the last one again
//   :check off                 puts the notes away
//
// Any line that begins with a place is read: path:3:7: message, as most
// programs print, or path(3,7): message, as TypeScript does.
import {resolve} from "node:path";

import type {Dim, Note, Plugged} from "../plugin.ts";

const PLACE = /^\s*([^\s:(][^:(]*?)(?::(\d+)(?::(\d+))?|\((\d+),(\d+)\))\s*:?\s+(.*)$/;

export function read(output: string, cwd: string): Map<string, Note[]> {
	const found = new Map<string, Note[]>();
	for (const line of output.split("\n")) {
		const [, path, row, col, row2, col2, message] = PLACE.exec(line) ?? [];
		if (path === undefined || !message) {
			continue;
		}
		const file = resolve(cwd, path);
		const severity = /^(\S+ )?warning\b/i.test(message)
			? "warning"
			: /^(\S+ )?(info|note|hint)\b/i.test(message) ? "info" : "error";
		found.set(file, [
			...(found.get(file) ?? []),
			{
				line: Number(row ?? row2) - 1,
				col: Math.max(0, Number(col ?? col2 ?? 1) - 1),
				severity,
				message: message.replace(/^(error|warning|info|note|hint)\b:?\s*/i, ""),
			},
		]);
	}
	return found;
}

export default (dim: Dim): Plugged => {
	const state = dim.data as {command?: string; notes?: Map<string, Note[]>};
	return {
		commands: {
			async check(arg) {
				if (arg === "off") {
					state.notes = undefined;
					return;
				}
				const command = arg || state.command;
				if (!command) {
					dim.fail("Usage: :check command, e.g. :check bunx tsc --noEmit");
					return;
				}
				state.command = command;
				dim.say(`Running ${command}...`);
				let output: string;
				try {
					output = await dim.exec("sh", ["-c", `${command} 2>&1`]);
				} catch (error) {
					// A checker that finds something fails, and says what.
					output =
						(error as {output?: string}).output ?? (error as Error).message;
				}
				state.notes = read(output, dim.cwd());
				const count = [...state.notes.values()].reduce(
					(sum, notes) => sum + notes.length,
					0,
				);
				if (count) {
					dim.run("errors");
				}
				dim.say(
					count
						? `${count} found by ${command}`
						: `Nothing found by ${command}`,
				);
			},
		},

		notes: () => state.notes,
	};
};
