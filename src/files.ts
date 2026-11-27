// Changes to files on disk, made from the sidebar, and taking them back.
// Each change is kept as the renames that undo it: a file that's deleted
// or written over is moved to the trash, so nothing is lost by one.
import {basename, dirname, join, resolve} from "node:path";

import type {Editor} from "./editor.ts";
import * as Sidebar from "./sidebar.ts";
import * as Windows from "./windows.ts";

// Makes one change to the files that undoing takes back whole.
export function changeFiles(editor: Editor, run: () => void): void {
	const steps: Array<[string, string]> = [];
	editor.fileSteps = steps;
	try {
		run();
	} finally {
		editor.fileSteps = undefined;
		if (steps.length) {
			(editor.fileUndo ??= []).push(steps);
			editor.fileRedo = [];
		}
	}
}

export function rename(editor: Editor, from: string, to: string): void {
	const disk = editor.host.disk!;
	disk.mkdir(dirname(to));
	disk.rename(from, to);
	if (from.startsWith(disk.trash) || to.startsWith(disk.trash)) {
		return;
	}
	// Buffers on what moved follow it.
	Windows.saveWindow(editor);
	for (const buffer of editor.buffers) {
		const name = buffer.filename;
		if (
			typeof name === "string" && (name === from || name.startsWith(`${from}/`))
		) {
			buffer.filename = to + name.slice(from.length);
		}
	}
	Windows.loadWindow(editor, editor.shown);
}

// A place in the trash for a file or folder.
export function trashFor(editor: Editor, path: string): string {
	return join(
		editor.host.disk!.trash,
		`${Date.now()}-${++editor.trashed}`,
		basename(path),
	);
}

export function moveFile(editor: Editor, from: string, to: string): void {
	rename(editor, from, to);
	editor.fileSteps?.unshift([to, from]);
}

// Deleting is a move into the trash.
export function trashFile(editor: Editor, path: string): void {
	moveFile(editor, path, trashFor(editor, path));
}

// Notes a file or folder just made: undoing moves it into the trash.
export function madeFile(editor: Editor, path: string): void {
	editor.fileSteps?.unshift([path, trashFor(editor, path)]);
}

export function undoFiles(editor: Editor, redo: boolean): void {
	const steps = (redo ? editor.fileRedo : editor.fileUndo)?.pop();
	if (!steps || !editor.host.disk) {
		editor.info(
			redo ? "Nothing to redo in the files" : "Nothing to undo in the files",
		);
		return;
	}
	const back: Array<[string, string]> = [];
	try {
		for (const [from, to] of steps) {
			rename(editor, from, to);
			back.unshift([to, from]);
		}
	} catch (error) {
		editor.error((error as Error).message);
	}
	if (back.length) {
		((redo ? editor.fileUndo : editor.fileRedo) ?? []).push(back);
	}
	Sidebar.treeCommand(editor, "treerefresh", "");
	const shown = steps
		.map(([, to]) => to)
		.filter((path) => !path.startsWith(editor.host.disk!.trash));
	editor.info(
		redo
			? "Redid the last change to the files"
			: "Undid the last change to the files (Ctrl-r redoes)",
	);
	if (shown.length) {
		editor.tree?.reveal(resolve(editor.cwd(), shown[0]));
	}
}
