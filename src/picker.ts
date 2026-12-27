export interface PickerItem {
	label: string;
	detail?: string;
	path?: string;
	group?: string;
	line?: number;
	col?: number;
	matchFrom?: number;
	boost?: number;
	run?: () => void;
	// Of less interest than the rest, and drawn so.
	faint?: boolean;
	// A folder to show it under when the tree doesn't hold it.
	root?: string;
	// What to show as matched while nothing narrows the list, as the
	// text a search found.
	marked?: number[];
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
	if (
		at === 0 ||
		before === "/" ||
		before === "_" ||
		before === "-" ||
		before === "." ||
		before === " "
	) {
		return 8;
	}
	return /[a-z]/.test(before) && /[A-Z]/.test(text[at]) ? 6 : 0;
}

export function fuzzyMatch(
	query: string,
	text: string,
	taken?: Set<number>,
): {score: number; positions: number[]} | undefined {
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

export function matchWords(
	query: string,
	text: string,
): {score: number; positions: number[]} | undefined {
	const words = query
		.split(/\s+/)
		.filter(Boolean)
		.sort((a, b) => b.length - a.length);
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

export interface PickerRow {
	depth: number;
	name: string;
	from: number;
	path: string;
	match?: number;
	file?: boolean;
	best: number;
}

interface Branch {
	name: string;
	from: number;
	path: string;
	score: number;
	order: number;
	children: Map<string, Branch>;
	file?: boolean;
	match?: PickerMatch;
}

function arrange(matches: PickerMatch[]): {
	matches: PickerMatch[];
	rows: PickerRow[];
} {
	const top: Branch = {
		name: "",
		from: 0,
		path: "",
		score: -Infinity,
		order: 0,
		children: new Map(),
	};
	matches.forEach((match, order) => {
		const {group, label} = match.item;
		const parts = group === undefined
			? label.split("/")
			: [...group.split("/"), label];
		let branch = top;
		let from = group === undefined ? 0 : -Infinity;
		parts.forEach((part, index) => {
			const leaf = index === parts.length - 1;
			if (leaf && group !== undefined) {
				from = 0;
			}
			const key = leaf ? `\u0000${group === undefined ? part : order}` : part;
			let next = branch.children.get(key);
			if (!next) {
				const path = leaf && group !== undefined
					? group
					: branch.path ? `${branch.path}/${part}` : part;
				next = {
					name: part,
					from,
					path,
					score: match.score,
					order,
					children: new Map(),
				};
				branch.children.set(key, next);
			}
			next.score = Math.max(next.score, match.score);
			if (leaf) {
				next.match = match;
			} else if (group !== undefined && index === parts.length - 2) {
				next.file = true;
			}
			from += part.length + 1;
			branch = next;
		});
	});
	const ordered: PickerMatch[] = [];
	const rows: PickerRow[] = [];
	const walk = (branch: Branch, depth: number): void => {
		const children = [...branch.children.values()].sort(
			(a, b) => b.score - a.score || a.order - b.order,
		);
		for (let child of children) {
			if (child.match) {
				rows.push({
					depth,
					name: child.name,
					from: child.from,
					path: child.path,
					match: ordered.length,
					best: ordered.length,
				});
				ordered.push(child.match);
				continue;
			}
			if (child.file) {
				rows.push({
					depth,
					name: child.name,
					from: child.from,
					path: child.path,
					file: true,
					best: ordered.length,
				});
				walk(child, depth + 1);
				continue;
			}
			let name = child.name;
			const from = child.from;
			while (child.children.size === 1) {
				const only = [...child.children.values()][0];
				if (only.match || only.file) {
					break;
				}
				name += `/${only.name}`;
				child = only;
			}
			rows.push({
				depth,
				name: `${name}/`,
				from,
				path: child.path,
				best: ordered.length,
			});
			walk(child, depth + 1);
		}
	};
	walk(top, 0);
	return {matches: ordered, rows};
}

export function editText(
	text: string,
	cursor: number,
	key: string,
): {text: string; cursor: number} | undefined {
	switch (key) {
		case "<Left>":
		case "<C-b>":
			return {text, cursor: Math.max(0, cursor - 1)};
		case "<Right>":
		case "<C-f>":
			return {text, cursor: Math.min(text.length, cursor + 1)};
		case "<Home>":
		case "<C-a>":
			return {text, cursor: 0};
		case "<End>":
		case "<C-e>":
			return {text, cursor: text.length};
		case "<BS>":
		case "<C-h>":
			return cursor > 0
				? {
					text: text.slice(0, cursor - 1) + text.slice(cursor),
					cursor: cursor - 1,
				}
				: {text, cursor};
		case "<C-u>":
			return {text: text.slice(cursor), cursor: 0};
		case "<C-w>": {
			const start = text.slice(0, cursor).search(/\S*\s*$/);
			return {text: text.slice(0, start) + text.slice(cursor), cursor: start};
		}
	}
	if (!key.startsWith("<") || key.length === 1) {
		return {
			text: text.slice(0, cursor) + key + text.slice(cursor),
			cursor: cursor + key.length,
		};
	}
	return undefined;
}

export class Picker {
	readonly title: string;
	items: PickerItem[];
	live: boolean;
	query: string;
	cursor: number;
	selected: number;
	matches: PickerMatch[];
	tree: boolean;
	rows: PickerRow[];
	// Whether lines that hold what's typed as it's typed are all that
	// show, when there are any: a list's are, a finder's of paths aren't.
	exact: boolean;
	// The files a list leaves out, found too when what's typed is in their
	// paths: got when first asked for, and kept.
	spare: (() => PickerItem[]) | PickerItem[] | undefined;

	constructor(title: string, items: PickerItem[], tree = false) {
		this.spare = undefined;
		this.exact = false;
		this.live = false;
		this.query = "";
		this.cursor = 0;
		this.selected = 0;
		this.matches = [];
		this.tree = false;
		this.rows = [];
		this.title = title;
		this.items = items;
		this.tree = tree;
		this.filter();
	}

	get current(): PickerItem | undefined {
		return this.matches[this.selected]?.item;
	}

	setItems(items: PickerItem[]): void {
		this.items = items;
		this.filter();
	}

	insert(text: string): void {
		this.query =
			this.query.slice(0, this.cursor) + text + this.query.slice(this.cursor);
		this.cursor += text.length;
		this.filter();
	}

	key(
		key: string,
	): "pick" | "pick-beside" | "pick-below" | "close" | undefined {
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
		}
		const edited = editText(this.query, this.cursor, key);
		if (edited) {
			const changed = edited.text !== this.query;
			this.query = edited.text;
			this.cursor = edited.cursor;
			if (changed) {
				this.filter();
			}
		}
		return undefined;
	}

	setQuery(query: string): void {
		if (query !== this.query) {
			this.query = query;
			this.cursor = query.length;
			this.filter();
		}
	}

	move(by: number): void {
		const count = this.matches.length;
		if (count) {
			this.selected = Math.abs(by) === 1
				? (this.selected + by + count) % count
				: Math.max(0, Math.min(count - 1, this.selected + by));
		}
	}

	filter(): void {
		const query = this.query.trim();
		// A live list is of lines that hold the text as typed.
		const held = (text: string): ReturnType<typeof fuzzyMatch> => {
			const at = /[A-Z]/.test(query)
				? text.indexOf(query)
				: text.toLowerCase().indexOf(query);
			return at < 0
				? undefined
				: {score: 0, positions: [...query].map((_, index) => at + index)};
		};
		const matches: PickerMatch[] = [];
		for (const item of this.items) {
			const from = item.matchFrom ?? 0;
			let match = this.live
				? held(from ? item.label.slice(from) : item.label)
				: matchWords(query, item.label);
			// A line is found by its file's name too, or by words of both.
			if (!match && !this.live && item.group) {
				const lead = item.group.length + 1;
				const both = matchWords(query, `${item.group} ${item.label}`);
				match =
					both && {
						score: both.score,
						positions: both.positions.filter((at) => at >= lead)
							.map((at) => at - lead),
					};
			}
			if (match) {
				const score = match.score + (query ? item.boost ?? 0 : 0);
				matches.push({
					item,
					score,
					positions: !query && item.marked
						? item.marked
						: from ? match.positions.map((at) => at + from) : match.positions,
				});
			} else if (this.live) {
				matches.push({item, score: -Infinity, positions: []});
			}
		}
		if (query && this.spare) {
			if (typeof this.spare === "function") {
				this.spare = this.spare();
			}
			const listed = new Set(this.items.map((item) => item.path));
			const words = query.split(/\s+/);
			const cased = /[A-Z]/.test(query);
			for (const item of this.spare) {
				const seen = cased ? item.label : item.label.toLowerCase();
				const match =
					!listed.has(item.path) &&
					words.every((word) => seen.includes(word)) &&
					matchWords(query, item.label);
				if (match) {
					matches.push({item, score: match.score, positions: match.positions});
				}
			}
		}
		if (query && this.exact && !this.live) {
			const words = query.split(/\s+/);
			const cased = /[A-Z]/.test(query);
			const holds = ({item}: PickerMatch): boolean => {
				const text = item.group ? `${item.group} ${item.label}` : item.label;
				const seen = cased ? text : text.toLowerCase();
				return words.every((word) => seen.includes(word));
			};
			const held = matches.filter(holds);
			if (held.length) {
				matches.splice(0, matches.length, ...held);
			}
		}
		if (query) {
			matches.sort((a, b) => b.score - a.score);
		} else if (this.tree) {
			matches.forEach((match, index) => {
				match.score = -index;
			});
		}
		if (this.tree) {
			({matches: this.matches, rows: this.rows} = arrange(matches));
		} else {
			this.matches = matches;
			this.rows = [];
		}
		this.selected = 0;
	}
}
