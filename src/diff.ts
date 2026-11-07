export interface Hunk {
	oldStart: number;
	oldCount: number;
	newStart: number;
	newCount: number;
}

export type Sign = "add" | "change" | "delete" | "delete-above";

const MAX_EDITS = 2000;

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
	const max = Math.min(n + m, MAX_EDITS);
	const offset = max + 1;
	let v = new Int32Array(2 * max + 3);
	const trace: Int32Array[] = [];
	let found = -1;
	for (let d = 0; d <= max && found < 0; d++) {
		trace.push(v.slice());
		const next = v.slice();
		for (let k = -d; k <= d; k += 2) {
			let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])
				? v[offset + k + 1]
				: v[offset + k - 1] + 1;
			let y = x - k;
			while (x < n && y < m && a[start + x] === b[start + y]) {
				x++;
				y++;
			}
			next[offset + k] = x;
			if (x >= n && y >= m) {
				found = d;
				break;
			}
		}
		v = next;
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
		const down = k === -d || (k !== d && before[offset + k - 1] < before[offset + k + 1]);
		const prevK = down ? k + 1 : k - 1;
		const prevX = before[offset + prevK];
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

export function hunkPatch(path: string, base: string[], lines: string[], hunk: Hunk): string {
	const old = base.slice(hunk.oldStart, hunk.oldStart + hunk.oldCount);
	const added = lines.slice(hunk.newStart, hunk.newStart + hunk.newCount);
	const oldRange = hunk.oldCount ? `${hunk.oldStart + 1},${hunk.oldCount}` : `${hunk.oldStart},0`;
	const newRange = hunk.newCount ? `${hunk.oldStart + 1},${hunk.newCount}` : `${hunk.oldStart},0`;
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
