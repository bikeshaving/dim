import type {Sign} from "./plugin.ts";

export interface Hunk {
	oldStart: number;
	oldCount: number;
	newStart: number;
	newCount: number;
}

const MAX_EDITS = 2000;

// What changed from base to theirs, taken into mine, which has changes of
// its own from base: the lines, and where each of mine went. Changes on
// the same lines or ones next to each other are a conflict, and give
// nothing.
export function mergeLines(
	base: string[],
	mine: string[],
	theirs: string[],
): {lines: string[]; moved(line: number): number} | undefined {
	const ours = diffLines(base, mine);
	const other = diffLines(base, theirs);
	const end = (hunk: Hunk): number => hunk.oldStart + hunk.oldCount;
	if (other.some((hunk) =>
		ours.some((that) =>
			hunk.oldStart <= end(that) && that.oldStart <= end(hunk)))) {
		return undefined;
	}
	// Where each of their changes falls among mine.
	const placed = other.map((hunk) => ({
		hunk,
		at:
			hunk.oldStart +
			ours
				.filter((that) => end(that) < hunk.oldStart)
				.reduce((sum, that) => sum + that.newCount - that.oldCount, 0),
	}));
	const lines = [...mine];
	for (const {hunk, at} of placed.toReversed()) {
		lines.splice(
			at,
			hunk.oldCount,
			...theirs.slice(hunk.newStart, hunk.newStart + hunk.newCount),
		);
	}
	return {
		lines,
		moved: (line) =>
			line +
			placed
				.filter(({hunk, at}) => at + hunk.oldCount <= line)
				.reduce((sum, {hunk}) => sum + hunk.newCount - hunk.oldCount, 0),
	};
}

export function diffLines(a: string[], b: string[]): Hunk[] {
	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) {
		start++;
	}
	let endA = a.length;
	let endB = b.length;
	while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
		endA--;
		endB--;
	}
	if (start === endA && start === endB) {
		return [];
	}
	const n = endA - start;
	const m = endB - start;
	// Lines are told apart by number from here on: the search compares
	// them far more often than there are lines.
	const ids = new Map<string, number>();
	const number = (lines: string[], count: number): Int32Array =>
		Int32Array.from({length: count}, (_, i) => {
			const line = lines[start + i];
			let id = ids.get(line);
			if (id === undefined) {
				ids.set(line, id = ids.size);
			}
			return id;
		});
	const old = number(a, n);
	const now = number(b, m);
	const max = Math.min(n + m, MAX_EDITS);
	const offset = max + 1;
	const v = new Int32Array(2 * max + 3);
	// How far each diagonal had got before each round: the diagonals from
	// -d to d, which are all that round reads.
	const trace: Int32Array[] = [];
	let found = -1;
	for (let d = 0; d <= max && found < 0; d++) {
		trace.push(v.slice(offset - d, offset + d + 1));
		for (let k = -d; k <= d; k += 2) {
			let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])
				? v[offset + k + 1]
				: v[offset + k - 1] + 1;
			let y = x - k;
			while (x < n && y < m && old[x] === now[y]) {
				x++;
				y++;
			}
			v[offset + k] = x;
			if (x >= n && y >= m) {
				found = d;
				break;
			}
		}
	}
	if (found < 0) {
		return [{oldStart: start, oldCount: n, newStart: start, newCount: m}];
	}
	const ops: Array<"=" | "-" | "+"> = [];
	let x = n;
	let y = m;
	for (let d = found; d > 0; d--) {
		const before = trace[d];
		const k = x - y;
		const down = k === -d || (k !== d && before[d + k - 1] < before[d + k + 1]);
		const prevK = down ? k + 1 : k - 1;
		const prevX = before[d + prevK];
		const prevY = prevX - prevK;
		while (x > prevX && y > prevY) {
			ops.push("=");
			x--;
			y--;
		}
		ops.push(down ? "+" : "-");
		if (down) {
			y--;
		} else {
			x--;
		}
	}
	while (x > 0 && y > 0) {
		ops.push("=");
		x--;
		y--;
	}
	ops.reverse();
	const hunks: Hunk[] = [];
	let ai = start;
	let bi = start;
	let current: Hunk | undefined;
	for (const op of ops) {
		if (op === "=") {
			current = undefined;
			ai++;
			bi++;
			continue;
		}
		if (!current) {
			current = {oldStart: ai, oldCount: 0, newStart: bi, newCount: 0};
			hunks.push(current);
		}
		if (op === "-") {
			current.oldCount++;
			ai++;
		} else {
			current.newCount++;
			bi++;
		}
	}
	return hunks;
}

export type Span = [from: number, to: number];

// How one line became another, by words: the parts of the old line that
// stayed, and the parts of the new one that are new. Nothing when the
// lines share too little to be worth reading against each other.
export function diffWords(
	old: string,
	now: string,
): {kept: Span[]; added: Span[]} | undefined {
	const words = (text: string): string[] => text.match(/\w+|\s+|[^\w\s]/g) ??
		[];
	const a = words(old);
	const b = words(now);
	const starts = (tokens: string[]): number[] => {
		const at = [0];
		for (const token of tokens) {
			at.push(at[at.length - 1] + token.length);
		}
		return at;
	};
	const from = starts(a);
	const to = starts(b);
	const kept: Span[] = [];
	const added: Span[] = [];
	const push = (spans: Span[], start: number, end: number): void => {
		const last = spans[spans.length - 1];
		if (end <= start) {
			return;
		}
		if (last && last[1] === start) {
			last[1] = end;
		} else {
			spans.push([start, end]);
		}
	};
	let at = 0;
	let same = 0;
	for (const hunk of diffLines(a, b)) {
		push(kept, from[at], from[hunk.oldStart]);
		same += a.slice(at, hunk.oldStart).join("").replace(/\s/g, "").length;
		push(added, to[hunk.newStart], to[hunk.newStart + hunk.newCount]);
		at = hunk.oldStart + hunk.oldCount;
	}
	push(kept, from[at], old.length);
	same += a.slice(at).join("").replace(/\s/g, "").length;
	const size = Math.min(
		old.replace(/\s/g, "").length,
		now.replace(/\s/g, "").length,
	);
	return size > 0 && same * 3 >= size ? {kept, added} : undefined;
}

export function signs(hunks: Hunk[]): Map<number, Sign> {
	const out = new Map<number, Sign>();
	for (const hunk of hunks) {
		if (hunk.newCount === 0) {
			if (hunk.newStart === 0) {
				out.set(0, "delete-above");
			} else {
				out.set(hunk.newStart - 1, "delete");
			}
			continue;
		}
		const changed = Math.min(hunk.oldCount, hunk.newCount);
		for (let i = 0; i < hunk.newCount; i++) {
			out.set(hunk.newStart + i, i < changed ? "change" : "add");
		}
	}
	return out;
}

export function hunkPatch(
	path: string,
	base: string[],
	lines: string[],
	hunk: Hunk,
): string {
	const old = base.slice(hunk.oldStart, hunk.oldStart + hunk.oldCount);
	const added = lines.slice(hunk.newStart, hunk.newStart + hunk.newCount);
	const oldRange = hunk.oldCount
		? `${hunk.oldStart + 1},${hunk.oldCount}`
		: `${hunk.oldStart},0`;
	const newRange = hunk.newCount
		? `${hunk.oldStart + 1},${hunk.newCount}`
		: `${hunk.oldStart},0`;
	return [
		`diff --git a/${path} b/${path}`,
		`--- a/${path}`,
		`+++ b/${path}`,
		`@@ -${oldRange} +${newRange} @@`,
		...old.map((line) => `-${line}`),
		...added.map((line) => `+${line}`),
		"",
	].join("\n");
}
