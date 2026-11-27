// The commits of this branch and the others here, newest first and each
// branch's together, with a line down the page for each line of history.
//
//   :log [args]   your branches, or what git log would list for the args:
//                 :log --all   :log main..   :log -- src/view.ts
//
//   <C-g>l   the log
//   <CR>     on a commit, what it changed
import type {Buffer, Mark, Plugin} from "../plugin.ts";

export interface Commit {
	hash: string;
	parents: string[];
}

const LOG = "Log";
const COMMIT = "Commit";
const MOST = 2000;
const LANES = 6;

// What each column of a row joins: the rows above and below, and the
// columns to either side.
interface Joins {
	up?: boolean;
	down?: boolean;
	left?: boolean;
	right?: boolean;
}

function glyph({up, down, left, right}: Joins): string {
	if (up && down) {
		return left && right ? "┼" : left ? "┤" : right ? "├" : "│";
	}
	if (up) {
		return left && right ? "┴" : left ? "╯" : right ? "╰" : "│";
	}
	if (down) {
		return left && right ? "┬" : left ? "╮" : right ? "╭" : "│";
	}
	return left || right ? "─" : " ";
}

// A row of lines for each commit, given newest first with no parent before
// its child. Each line of history keeps a column, two characters wide,
// from the commit that starts it down to the parent it's waiting for.
export function graph(commits: Commit[]): string[] {
	// The commit each column waits for.
	let lanes: Array<string | undefined> = [];
	return commits.map(({hash, parents}) => {
		const before = lanes.slice();
		let at = lanes.indexOf(hash);
		if (at < 0) {
			at = lanes.indexOf(undefined);
			at = at < 0 ? lanes.length : at;
		}
		const joins: Joins[] = [];
		const join = (col: number): Joins => (joins[col] ??= {});
		// A line runs along the row from the commit to another column.
		const reach = (col: number): void => {
			for (let i = Math.min(at, col); i <= Math.max(at, col); i++) {
				join(i).left ||= i > Math.min(at, col);
				join(i).right ||= i < Math.max(at, col);
			}
		};
		// Every other column that waited for this commit ends in it.
		before.forEach((waiting, col) => {
			if (waiting !== undefined) {
				join(col).up = true;
			}
			if (waiting === hash && col !== at) {
				lanes[col] = undefined;
				reach(col);
			}
		});
		lanes[at] = parents[0];
		for (const parent of parents.slice(1)) {
			let col = lanes.indexOf(parent);
			if (col < 0) {
				col = lanes.findIndex((waiting, i) => waiting === undefined && i !== at);
				col = col < 0 ? Math.max(lanes.length, at + 1) : col;
				lanes[col] = parent;
			}
			reach(col);
		}
		while (lanes.length && lanes.at(-1) === undefined) {
			lanes.pop();
		}
		let row = "";
		for (let col = 0; col < Math.max(joins.length, lanes.length, at + 1); col++) {
			const each = join(col);
			each.down = lanes[col] !== undefined;
			row += (col === at ? "●" : glyph(each)) + (each.right ? "─" : " ");
		}
		return row.trimEnd();
	});
}

// The branches and tags on a commit, as git lists them, less what says
// nothing: HEAD beside the branch it's on, and a remote's own HEAD.
function named(refs: string): string {
	return refs.split(", ").filter((ref) => ref && !/^[^/]+\/HEAD$/.test(ref)).map((ref) => ref.replace(/^HEAD -> |^tag: /, "")).join(", ");
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// A date as few letters as say it: the day, in the year of the newest
// commit, and the month of the year before that.
function day(date: string, year: string): string {
	const [y, month, d] = date.split("-");
	return y === year ? `${MONTHS[Number(month) - 1]} ${d}` : `${y}-${month}`.slice(2).padStart(6);
}

interface Logged {
	version: number;
	marks: Mark[];
	// The commit on each line.
	hashes: string[];
}

// Git, as much of it as the log asks.
export interface Source {
	run(args: string[]): {output: string; ok: boolean};
}

export function log(source: Source): Plugin {
	return (dim) => {
		const show = (arg: string): void => {
			const args = arg.match(/'[^']*'|"[^"]*"|\S+/g)?.map((part) => part.replace(/^(['"])(.*)\1$/, "$2")) ?? ["HEAD", "--branches"];
			const {output, ok} = source.run(["log", "--topo-order", "--parents", `-n${MOST}`, "--format=%H%x00%P%x00%h%x00%D%x00%an%x00%as%x00%s", ...args]);
			if (!ok) {
				dim.fail(output.trim().split("\n")[0] || "git log failed");
				return;
			}
			const records = output.split("\n").filter(Boolean).map((line) => line.split("\0"));
			if (!records.length) {
				dim.say("No commits");
				return;
			}
			const rows = graph(records.map(([hash, parents]) => ({hash, parents: parents.split(" ").filter(Boolean)})));
			// A row reads as git's one-line log does: the lines of history,
			// the day, any branches and tags, and the subject. After those,
			// faint, come whoever made it, if that isn't who made most of
			// them, and its hash.
			// Rows with more lines than a few push their text aside, so that
			// one busy stretch doesn't indent the whole page.
			const wide = Math.min(8, Math.max(...rows.map((row) => row.length)));
			const authors = new Map<string, number>();
			for (const [, , , , author] of records) {
				authors.set(author, (authors.get(author) ?? 0) + 1);
			}
			const usual = [...authors].sort((one, other) => other[1] - one[1])[0][0];
			const year = records[0][5].slice(0, 4);
			const marks: Mark[] = [];
			const lines = records.map(([, , short, refs, author, date, subject], line) => {
				const row = rows[line];
				// Each column of lines takes a colour, so one can be followed down.
				for (let col = 0; col < row.length; col += 2) {
					if (row[col] !== " " || row[col + 1] === "─") {
						marks.push([line, `lane-${(col / 2) % LANES}`, col, col + 2]);
					}
				}
				let text = `${row.padEnd(wide)} `;
				const part = (group: string, value: string, after = "  "): void => {
					marks.push([line, group, text.length, text.length + value.length]);
					text += value + after;
				};
				part("faint", day(date, year));
				const names = named(refs);
				if (names) {
					part("match", names, " ");
				}
				text += `${subject}  `;
				if (author !== usual) {
					part("faint", author);
				}
				part("faint", short, "");
				return text;
			});
			const buffer = dim.page(LOG, lines.join("\n"), {tabular: true});
			(buffer.data as {log?: Logged}).log = {version: buffer.version, marks, hashes: records.map(([hash]) => hash)};
			dim.say(`${records.length}${records.length === MOST ? " newest" : ""} commit${records.length === 1 ? "" : "s"}`);
		};

		const commit = (buffer: Buffer): void => {
			const hash = (buffer.data as {log?: Logged}).log?.hashes[dim.cursor().line];
			if (!hash) {
				dim.say("No commit on this line");
				return;
			}
			// A merge is shown against the branch it was merged into.
			const {output, ok} = source.run(["show", "--stat", "--patch", "--first-parent", hash]);
			if (!ok) {
				dim.fail(output.trim().split("\n")[0] || "git show failed");
				return;
			}
			dim.page(COMMIT, output.replace(/\n+$/, ""), {filetype: "diff", line: 0});
		};

		return {
			commands: {
				log: show,
			},

			keys: {
				"<C-g>l": () => show(""),
				// Anywhere else the key is Dim's own.
				"<CR>": () => {
					const buffer = dim.current();
					if (buffer.page !== LOG) {
						return false;
					}
					commit(buffer);
				},
			},

			marks(buffer) {
				const logged = buffer.page === LOG ? (buffer.data as {log?: Logged}).log : undefined;
				return logged?.version === buffer.version ? logged.marks : undefined;
			},
		};
	};
}
