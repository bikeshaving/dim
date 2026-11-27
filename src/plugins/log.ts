// The commits this branch has that the main branch doesn't, newest first,
// then the main branch, then what your other branches have, each folded
// under its newest commit. A line runs down the page for each line of
// history, and long runs are folded away.
//
//   :log          that
//   :log [args]   what git log would list for the args:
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
	folds: Array<[number, number, string]>;
}

// How many commits one after another are folded away, at the least.
const RUN = 3;

// The runs of commits to fold away: each the only child of the one above
// it and the only parent listed for it, with nothing to mark it out. A
// run's first commit and its last stay in view, so a fold starts on the
// first, whose row still shows, and ends before the last.
export function runs(commits: Commit[], marked: (line: number) => boolean): Array<[number, number]> {
	const children = new Map<string, number>();
	for (const {parents} of commits) {
		for (const parent of parents) {
			children.set(parent, (children.get(parent) ?? 0) + 1);
		}
	}
	const follows = (line: number): boolean =>
		line + 1 < commits.length &&
		commits[line].parents.length === 1 &&
		commits[line].parents[0] === commits[line + 1].hash &&
		children.get(commits[line + 1].hash) === 1 &&
		!marked(line + 1);
	const folds: Array<[number, number]> = [];
	for (let from = 0; from < commits.length; from++) {
		let last = from;
		while (follows(last)) {
			last++;
		}
		if (last - 1 - from >= RUN) {
			folds.push([from, last - 1]);
		}
		from = Math.max(from, last - 1);
	}
	return folds;
}

// Git, as much of it as the log asks.
export interface Source {
	run(args: string[]): {output: string; ok: boolean};
	// The branch work is measured against, if there is one.
	main?(): string | undefined;
}

export function log(source: Source): Plugin {
	return (dim) => {
		const show = (arg: string): void => {
			const asked = arg.match(/'[^']*'|"[^"]*"|\S+/g)?.map((part) => part.replace(/^(['"])(.*)\1$/, "$2"));
			const read = (args: string[]): {records: string[][]; failed?: string} => {
				const {output, ok} = source.run(["log", "--topo-order", "--parents", `-n${MOST}`, "--format=%H%x00%P%x00%h%x00%D%x00%an%x00%as%x00%s", ...args]);
				return ok ? {records: output.split("\n").filter(Boolean).map((line) => line.split("\0"))} : {records: [], failed: output.trim().split("\n")[0] || "git log failed"};
			};
			// Unasked, the log is told from the branch in hand: what it has
			// that the main branch doesn't, then the main branch where it
			// stands, then what each of your other branches has, folded under
			// its newest commit. Where there's none of that, or no main
			// branch, it's this branch's history.
			const main = source.main?.();
			let {records, failed} = asked ? read(asked) : {records: [] as string[][]};
			// Where the main branch's row is, and how far ahead it is.
			let mainAt = -1;
			let ahead = 0;
			if (!asked && main) {
				const mine = read(["HEAD", "--not", main]);
				const others = read(["--branches", "--not", main, "HEAD"]);
				failed = mine.failed ?? others.failed;
				if (mine.records.length + others.records.length) {
					mainAt = mine.records.length;
					records = [...mine.records, ...read(["-n1", main]).records, ...others.records];
					ahead = Number(source.run(["rev-list", "--count", `HEAD..${main}`]).output) || 0;
				}
			}
			if (!asked && !records.length && !failed) {
				({records, failed} = read(["HEAD"]));
			}
			if (failed) {
				dim.fail(failed);
				return;
			}
			if (!records.length) {
				dim.say("No commits");
				return;
			}
			// A line runs down to a parent only if it has a row further on.
			const listed = new Map(records.map(([hash], index) => [hash, index]));
			const pushed = main ? new Set(source.run(["rev-list", `-n${5 * MOST}`, main]).output.split("\n")) : new Set<string>();
			const commits = records.map(([hash, parents], index) => ({
				hash,
				parents: parents.split(" ").filter((parent) => (listed.get(parent) ?? -1) > index),
			}));
			// What's on the remote's main branch already has a mark of its own.
			const rows = graph(commits).map((row, line) => (pushed.has(records[line][0]) ? row.replace("●", "◆") : row));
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
			const across = dim.width();
			const marks: Mark[] = [];
			// A commit that nothing above it leads down to starts a branch of
			// its own, and an empty line sets it off from the one before.
			// The branches and tags on a commit have the line above it to
			// themselves, with the lines of history running through.
			const at: number[] = [];
			const lines: string[] = [];
			const hashes: string[] = [];
			const waiting = new Set<string>();
			// Where each of the other branches starts, after the main one.
			const starts: number[] = [];
			let next = 0;
			commits.forEach(({hash, parents}, index) => {
				if (index > 0 && !waiting.size) {
					next++;
					if (mainAt >= 0 && index > mainAt) {
						starts.push(index);
					}
				}
				const names = named(records[index][3]) || (index === mainAt ? main ?? "" : "");
				if (names) {
					// Over the commit, a line goes on up only if it came from above.
					const lanes = [...rows[index]].map((each) => ("│├┤┼╯╰┴".includes(each) || (waiting.has(hash) && "●◆".includes(each)) ? "│" : " ")).join("");
					const lead = `${lanes.padEnd(wide)} `;
					for (let col = 0; col < lanes.length; col += 2) {
						if (lanes[col] !== " ") {
							marks.push([next, `lane-${(col / 2) % LANES}`, col, col + 2]);
						}
					}
					marks.push([next, "match", lead.length, lead.length + names.length]);
					hashes[next] = hash;
					// The main branch says how much it has that this one doesn't.
					const more = index === mainAt && ahead ? `  ${ahead} commit${ahead === 1 ? "" : "s"} ahead of this branch` : "";
					if (more) {
						marks.push([next, "faint", lead.length + names.length, lead.length + names.length + more.length]);
					}
					lines[next++] = lead + names + more;
				}
				at.push(next++);
				waiting.delete(hash);
				parents.forEach((parent) => waiting.add(parent));
			});
			records.forEach(([hash, , short, , author, date, subject], index) => {
				const row = rows[index];
				const line = at[index];
				hashes[line] = hash;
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
				// The hash ends each row at the pane's edge, after whoever made
				// the commit, and a subject too long to fit before them is cut.
				const end = author === usual ? short : `${author}  ${short}`;
				const room = Math.max(8, across - text.length - end.length - 2);
				text += (subject.length > room ? `${subject.slice(0, room - 1)}…` : subject).padEnd(room + 2);
				part("faint", end, "");
				lines[line] = text;
			});
			for (let line = 0; line < lines.length; line++) {
				lines[line] ??= "";
			}
			const buffer = dim.page(LOG, lines.join("\n"), {tabular: true});
			(buffer.data as {log?: Logged}).log = {
				version: buffer.version,
				marks,
				hashes,
				// Long runs are folded, and each of the other branches whole,
				// under its newest commit.
				folds: [
					...starts.flatMap((from, i): Array<[number, number]> => {
						const to = (starts[i + 1] ?? commits.length) - 1;
						return to > from ? [[from, to]] : [];
					}),
					...runs(commits, (index) => named(records[index][3]) !== "" || pushed.has(records[index][0])),
				].map(([from, to]) => {
					const hidden = to - from;
					return [at[from], at[to], `${rows[from + 1].replace("●", "┆").padEnd(wide)} ⋯ ${hidden} more commit${hidden === 1 ? "" : "s"}`];
				}),
			};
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

			folds: (buffer) => (buffer.page === LOG ? (buffer.data as {log?: Logged}).log?.folds : undefined),

			marks(buffer) {
				const logged = buffer.page === LOG ? (buffer.data as {log?: Logged}).log : undefined;
				return logged?.version === buffer.version ? logged.marks : undefined;
			},
		};
	};
}
