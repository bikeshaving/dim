export interface PickerItem {
	label: string;
	detail?: string;
	path?: string;
	line?: number;
	col?: number;
	matchFrom?: number;
	boost?: number;
	run?: () => void;
}

export interface PickerMatch {
	item: PickerItem;
	positions: number[];
	score: number;
}

const CONSECUTIVE = 5;
const GAP_OPEN = 1;
const GAP_EXTEND = 0.1;

function bonusAt(text: string, at: number): number {
	const before = text[at - 1];
	if (at === 0 || before === "/" || before === "_" || before === "-" || before === "." || before === " ") {
		return 8;
	}
	return /[a-z]/.test(before) && /[A-Z]/.test(text[at]) ? 6 : 0;
}

export function fuzzyMatch(query: string, text: string, taken?: Set<number>): {score: number; positions: number[]} | undefined {
	if (!query) {
		return {score: 0, positions: []};
	}
	const exact = /[A-Z]/.test(query);
	const haystack = exact ? text : text.toLowerCase();
	const needle = [...query];
	const m = needle.length;
	const n = haystack.length;
	let at = 0;
	for (const ch of needle) {
		at = haystack.indexOf(ch, at);
		while (at >= 0 && taken?.has(at)) {
			at = haystack.indexOf(ch, at + 1);
		}
		if (at < 0) {
			return undefined;
		}
		at += ch.length;
	}
	const slash = text.lastIndexOf("/");
	const score = new Float64Array(m * n).fill(-Infinity);
	const from = new Int32Array(m * n).fill(-1);
	const lead = new Float64Array(m * n);
	for (let i = 0; i < m; i++) {
		let carried = -Infinity;
		let carriedFrom = -1;
		for (let j = i; j < n; j++) {
			if (i > 0 && j >= 2) {
				const opened = score[(i - 1) * n + j - 2] - GAP_OPEN;
				carried -= GAP_EXTEND;
				if (opened >= carried) {
					carried = opened;
					carriedFrom = j - 2;
				}
			}
			if (haystack[j] !== needle[i] || taken?.has(j)) {
				continue;
			}
			const bonus = bonusAt(text, j);
			const named = j > slash ? 1 : 0;
			if (i === 0) {
				score[j] = 1 + bonus + named - j / 10;
				lead[j] = bonus;
				continue;
			}
			const previous = (i - 1) * n + j - 1;
			const chunk = Math.max(bonus, lead[previous], CONSECUTIVE);
			const joined = score[previous] + 1 + chunk + named;
			const gapped = carried + 1 + bonus + named;
			if (joined >= gapped && joined > -Infinity) {
				score[i * n + j] = joined;
				from[i * n + j] = j - 1;
				lead[i * n + j] = Math.max(bonus, lead[previous]);
			} else if (gapped > -Infinity) {
				score[i * n + j] = gapped;
				from[i * n + j] = carriedFrom;
				lead[i * n + j] = bonus;
			}
		}
	}
	let best = -Infinity;
	let end = -1;
	for (let j = m - 1; j < n; j++) {
		if (score[(m - 1) * n + j] > best) {
			best = score[(m - 1) * n + j];
			end = j;
		}
	}
	if (end < 0) {
		return undefined;
	}
	const positions: number[] = [];
	for (let i = m - 1, j = end; i >= 0; j = from[i * n + j], i--) {
		positions.unshift(j);
	}
	return {score: best - text.length / 100, positions};
}

export function matchWords(query: string, text: string): {score: number; positions: number[]} | undefined {
	const words = query.split(/\s+/).filter(Boolean).sort((a, b) => b.length - a.length);
	let score = 0;
	const positions = new Set<number>();
	for (const word of words) {
		const match = fuzzyMatch(word, text, positions);
		if (!match) {
			return undefined;
		}
		score += match.score;
		for (const position of match.positions) {
			positions.add(position);
		}
	}
	return {score, positions: [...positions].sort((a, b) => a - b)};
}

export class Picker {
	readonly title: string;
	items: PickerItem[];
	live = false;
	query = "";
	cursor = 0;
	selected = 0;
	matches: PickerMatch[] = [];

	constructor(title: string, items: PickerItem[]) {
		this.title = title;
		this.items = items;
		this.filter();
	}

	setItems(items: PickerItem[]): void {
		this.items = items;
		this.filter();
	}

	get current(): PickerItem | undefined {
		return this.matches[this.selected]?.item;
	}

	insert(text: string): void {
		this.query = this.query.slice(0, this.cursor) + text + this.query.slice(this.cursor);
		this.cursor += text.length;
		this.filter();
	}

	key(key: string): "pick" | "pick-beside" | "pick-below" | "close" | undefined {
		switch (key) {
			case "<Esc>":
			case "<C-c>":
			case "<C-g>":
				return "close";
			case "<CR>":
				return this.current ? "pick" : undefined;
			case "<C-v>":
				return this.current ? "pick-beside" : undefined;
			case "<C-x>":
			case "<C-s>":
				return this.current ? "pick-below" : undefined;
			case "<Down>":
			case "<C-n>":
			case "<C-j>":
			case "<Tab>":
				this.move(1);
				return undefined;
			case "<Up>":
			case "<C-p>":
			case "<C-k>":
			case "<S-Tab>":
				this.move(-1);
				return undefined;
			case "<PageDown>":
				this.move(10);
				return undefined;
			case "<PageUp>":
				this.move(-10);
				return undefined;
			case "<Left>":
			case "<C-b>":
				this.cursor = Math.max(0, this.cursor - 1);
				return undefined;
			case "<Right>":
			case "<C-f>":
				this.cursor = Math.min(this.query.length, this.cursor + 1);
				return undefined;
			case "<Home>":
			case "<C-a>":
				this.cursor = 0;
				return undefined;
			case "<End>":
			case "<C-e>":
				this.cursor = this.query.length;
				return undefined;
			case "<BS>":
			case "<C-h>":
				if (this.cursor > 0) {
					this.query = this.query.slice(0, this.cursor - 1) + this.query.slice(this.cursor);
					this.cursor--;
					this.filter();
				}
				return undefined;
			case "<C-u>":
				this.query = this.query.slice(this.cursor);
				this.cursor = 0;
				this.filter();
				return undefined;
			case "<C-w>": {
				const start = this.query.slice(0, this.cursor).search(/\S*\s*$/);
				this.query = this.query.slice(0, start) + this.query.slice(this.cursor);
				this.cursor = start;
				this.filter();
				return undefined;
			}
		}
		if (!key.startsWith("<") || key.length === 1) {
			this.insert(key);
		}
		return undefined;
	}

	private move(by: number): void {
		const count = this.matches.length;
		if (count) {
			this.selected = Math.abs(by) === 1
				? (this.selected + by + count) % count
				: Math.max(0, Math.min(count - 1, this.selected + by));
		}
	}

	private filter(): void {
		const query = this.live ? this.query.replace(/\s+|(^|\s)'/g, "") : this.query.trim();
		const matches: PickerMatch[] = [];
		for (const item of this.items) {
			const from = item.matchFrom ?? 0;
			const match = this.live ? fuzzyMatch(query, from ? item.label.slice(from) : item.label) : matchWords(query, item.label);
			if (match) {
				const score = match.score + (query ? item.boost ?? 0 : 0);
				matches.push({item, score, positions: from ? match.positions.map((at) => at + from) : match.positions});
			} else if (this.live) {
				matches.push({item, score: -Infinity, positions: []});
			}
		}
		if (query) {
			matches.sort((a, b) => b.score - a.score);
		}
		this.matches = matches;
		this.selected = 0;
	}
}
