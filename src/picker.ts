export interface PickerItem {
	label: string;
	detail?: string;
	path?: string;
	line?: number;
	col?: number;
	matchFrom?: number;
}

export interface PickerMatch {
	item: PickerItem;
	positions: number[];
	score: number;
}

export function fuzzyMatch(query: string, text: string): {score: number; positions: number[]} | undefined {
	if (!query) {
		return {score: 0, positions: []};
	}
	const exact = /[A-Z]/.test(query);
	const haystack = exact ? text : text.toLowerCase();
	const positions: number[] = [];
	let at = 0;
	for (const ch of query) {
		const found = haystack.indexOf(ch, at);
		if (found < 0) {
			return undefined;
		}
		positions.push(found);
		at = found + ch.length;
	}
	for (let i = positions.length - 1; i > 0; i--) {
		const earlier = haystack.lastIndexOf(query[i - 1], positions[i] - 1);
		if (earlier >= positions[i - 1]) {
			positions[i - 1] = earlier;
		}
	}
	let score = -text.length / 100 - positions[0] / 10;
	positions.forEach((position, index) => {
		const before = text[position - 1];
		if (position === 0 || before === "/" || before === "_" || before === "-" || before === "." || before === " ") {
			score += 8;
		} else if (/[a-z]/.test(before) && /[A-Z]/.test(text[position])) {
			score += 6;
		}
		if (index > 0 && positions[index - 1] === position - 1) {
			score += 5;
		}
	});
	const slash = text.lastIndexOf("/");
	if (positions[0] > slash) {
		score += 4;
	}
	return {score, positions};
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
		const query = this.query.replace(this.live ? /\s+|(^|\s)'/g : /\s+/g, "");
		const matches: PickerMatch[] = [];
		for (const item of this.items) {
			const from = item.matchFrom ?? 0;
			const match = fuzzyMatch(query, from ? item.label.slice(from) : item.label);
			if (match) {
				matches.push({item, score: match.score, positions: from ? match.positions.map((at) => at + from) : match.positions});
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
