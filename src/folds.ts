export interface Fold {
	from: number;
	to: number;
	depth: number;
	closed: boolean;
	closer?: boolean;
	// A plugin's fold, which is drawn as a bar across the pane and not as
	// the code's own folds are.
	given?: boolean;
	// What its bar says, where that isn't how many lines it hides.
	label?: string;
	// Shut, nothing of it shows but its bar: not its first line either.
	whole?: boolean;
	// Not a fold but lines a plugin hides, which no fold key opens or
	// shuts: they show when the cursor comes to them.
	hides?: boolean;
}

// How many of a fold's lines still show above its bar while it's shut.
export function kept(fold: Fold): number {
	return fold.whole ? 0 : 1;
}

export interface LineChange {
	first: number;
	oldLast: number;
	nextLast: number;
}

export function patchLines(
	saved: string[],
	lines: string[],
): LineChange | undefined {
	const shortest = Math.min(saved.length, lines.length);
	let first = 0;
	while (first < shortest && saved[first] === lines[first]) {
		first++;
	}
	if (first === saved.length && first === lines.length) {
		return undefined;
	}
	let back = 0;
	while (
		first + back < shortest &&
		saved[saved.length - 1 - back] === lines[lines.length - 1 - back]
	) {
		back++;
	}
	const count = saved.length;
	const oldLast = count - back - 1;
	const nextLast = lines.length - back - 1;
	const grown = nextLast - oldLast;
	if (grown > 0) {
		saved.length += grown;
	}
	saved.copyWithin(nextLast + 1, oldLast + 1, count);
	if (grown < 0) {
		saved.length += grown;
	}
	for (let i = first; i <= nextLast; i++) {
		saved[i] = lines[i];
	}
	return {first, oldLast, nextLast};
}

export function indentFolds(
	lines: string[],
	shiftwidth: number,
	tabstop: number,
): Fold[] {
	const step = Math.max(1, shiftwidth || tabstop);
	const levels: number[] = [];
	for (const line of lines) {
		let width = 0;
		let i = 0;
		for (; i < line.length; i++) {
			if (line[i] === " ") {
				width++;
			} else if (line[i] === "\t") {
				width += tabstop - (width % tabstop);
			} else {
				break;
			}
		}
		levels.push(i === line.length ? -1 : Math.floor(width / step));
	}
	let next = 0;
	for (let i = lines.length - 1; i >= 0; i--) {
		if (levels[i] >= 0) {
			next = levels[i];
		} else {
			levels[i] = -1 - next;
		}
	}
	let previous = 0;
	for (let i = 0; i < lines.length; i++) {
		levels[i] = levels[i] < 0 ? Math.min(previous, -1 - levels[i]) : levels[i];
		previous = levels[i];
	}
	const folds: Fold[] = [];
	const open: number[] = [];
	const finish = (to: number): void => {
		const depth = open.length;
		const from = open.pop()!;
		if (to > from + 1) {
			folds.push({from, to, depth, closed: false});
		}
	};
	for (let i = 0; i < lines.length; i++) {
		while (open.length > levels[i]) {
			finish(i - 1);
		}
		while (open.length < levels[i]) {
			open.push(i);
		}
	}
	while (open.length) {
		finish(lines.length - 1);
	}
	return folds;
}

export class Folds {
	list: Fold[];
	enabled: boolean;
	closed: Fold[];
	hidden: number;
	// The stretches of lines a plugin hides, which are shut beside the
	// folds that are.
	hiding: Fold[];

	constructor() {
		this.list = [];
		this.hiding = [];
		this.enabled = true;
		this.closed = [];
		this.hidden = 0;
	}

	get hasClosed(): boolean {
		return this.closed.length > 0;
	}

	get hiddenLines(): number {
		return this.hidden;
	}

	get deepest(): number {
		return this.list.reduce((deepest, fold) =>
			Math.max(deepest, fold.depth), 0);
	}

	set(list: Fold[]): void {
		this.list = list;
		this.rebuild();
	}

	rebuild(): void {
		this.list.sort((a, b) => a.from - b.from || b.to - a.to);
		const stack: Fold[] = [];
		const shut: Fold[] = [];
		let end = -1;
		for (const fold of this.list) {
			while (stack.length && stack[stack.length - 1].to < fold.from) {
				stack.pop();
			}
			stack.push(fold);
			fold.depth = stack.length;
			if (this.enabled && fold.closed && fold.from > end) {
				shut.push(fold);
				end = fold.to;
			}
		}
		this.closed = [];
		this.hidden = 0;
		end = -1;
		for (const fold of [...shut, ...this.hiding ?? []]
			.sort((a, b) => a.from - b.from)) {
			if (fold.from > end) {
				this.closed.push(fold);
				this.hidden += fold.to - fold.from - kept(fold);
				end = fold.to;
			}
		}
	}

	closedAt(line: number): Fold | undefined {
		const {closed} = this;
		let low = 0;
		let high = closed.length - 1;
		while (low <= high) {
			const middle = (low + high) >> 1;
			const fold = closed[middle];
			if (line < fold.from) {
				high = middle - 1;
			} else if (line > fold.to) {
				low = middle + 1;
			} else {
				return fold;
			}
		}
		return undefined;
	}

	hiddenBetween(from: number, to: number): number {
		let hidden = 0;
		for (const fold of this.closed) {
			if (fold.from + kept(fold) + 1 >= to) {
				break;
			}
			hidden += Math.max(
				0,
				Math.min(fold.to, to - 1) -
				Math.max(fold.from + kept(fold) + 1, from) +
				1,
			);
		}
		return hidden;
	}

	chain(line: number): Fold[] {
		return this.list.filter(
			(fold) => fold.from <= line && line <= fold.to + (fold.closer ? 1 : 0),
		);
	}

	overlapping(from: number, to: number): Fold[] {
		const first = this.closedAt(from)?.from ?? from;
		const last = this.closedAt(to)?.to ?? to;
		return this.list.filter((fold) => fold.from <= last && first <= fold.to);
	}

	add(from: number, to: number): void {
		for (let grew = true; grew;) {
			grew = false;
			for (const fold of this.list) {
				const crosses = fold.from <= to && from <= fold.to;
				const inside = from <= fold.from && fold.to <= to;
				const around = fold.from <= from && to <= fold.to;
				if (crosses && !inside && !around) {
					from = Math.min(from, fold.from);
					to = Math.max(to, fold.to);
					grew = true;
				}
			}
		}
		const same = this.list.find((fold) => fold.from === from && fold.to === to);
		if (same) {
			same.closed = true;
		} else {
			this.list.push({from, to, depth: 0, closed: true});
		}
		this.rebuild();
	}

	applyLevel(level: number): void {
		for (const fold of this.list) {
			fold.closed = fold.depth > level;
		}
		this.rebuild();
	}

	shift({first, oldLast, nextLast}: LineChange): void {
		const delta = nextLast - oldLast;
		if (!delta) {
			return;
		}
		const kept: Fold[] = [];
		for (const fold of this.list) {
			if (fold.from > oldLast) {
				fold.from += delta;
				fold.to += delta;
			} else if (fold.to >= first) {
				if (fold.from >= first && fold.to <= oldLast) {
					continue;
				}
				if (fold.to > oldLast) {
					fold.to += delta;
					if (fold.from >= first) {
						fold.from = Math.min(fold.from, nextLast + 1);
					}
				} else {
					fold.to = Math.min(fold.to, nextLast);
				}
			}
			if (fold.to > fold.from) {
				kept.push(fold);
			}
		}
		this.list = kept;
		this.rebuild();
	}
}
