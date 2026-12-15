// An outline of the branches, told from the one in hand: what it has that
// the main branch doesn't, then the main branch, then your other branches,
// each a heading over its commits and all but the first shut.
//
//   :log          that
//   :log [args]   what git log would list for the args, with a line down
//                 the page for each line of history:
//                 :log --all   :log main..   :log -- src/view.ts
//
//   <CR>     on a commit, :show it; on a heading, opens or shuts it;
//            on a selection, :show its commits as one
//   h        shuts the heading the cursor is under
//   ]] [[    the next heading and the last
import type {Buffer, Folded, Mark, Plugin} from "../plugin.ts";

export interface Commit {
	hash: string;
	parents: string[];
}

const LOG = "Log";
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
	const lanes: Array<string | undefined> = [];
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
				col = lanes.findIndex(
					(waiting, i) => waiting === undefined && i !== at,
				);
				col = col < 0 ? Math.max(lanes.length, at + 1) : col;
				lanes[col] = parent;
			}
			reach(col);
		}
		while (lanes.length && lanes.at(-1) === undefined) {
			lanes.pop();
		}
		let row = "";
		for (let col = 0;
			col < Math.max(joins.length, lanes.length, at + 1);
			col++) {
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
	return refs
		.split(", ")
		.filter((ref) => ref && !/^[^/]+\/HEAD$/.test(ref))
		.map((ref) => ref.replace(/^HEAD -> |^tag: /, ""))
		.join(", ");
}

const MONTHS = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
];

// A date as few letters as say it: the day, in the year of the newest
// commit, and the month of the year before that.
function day(date: string, year: string): string {
	const [y, month, d] = date.split("-");
	return y === year
		? `${MONTHS[Number(month) - 1]} ${d}`
		: `${y}-${month}`.slice(2).padStart(6);
}

interface Logged {
	version: number;
	marks: Mark[];
	// The commit on each line.
	hashes: string[];
	folds: Folded[];
	// The lines that are the branches' headings, in the outline.
	heads?: number[];
}

// A branch in the outline: its name, where it stands in words, and its
// commits, with what's nested under them.
interface Section {
	name: string;
	text: string;
	closed: boolean;
	commits: string[][];
	more?: Section;
}

// How many commits a branch lists at the most.
const PER = 200;

// How many commits one after another are folded away, at the least.
const RUN = 3;

// The runs of commits to fold away: each the only child of the one above
// it and the only parent listed for it, with nothing to mark it out. A
// run's first commit and its last stay in view, so a fold starts on the
// first, whose row still shows, and ends before the last.
export function runs(
	commits: Commit[],
	marked: (line: number) => boolean,
): Array<[number, number]> {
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
		// What git log lists for the arguments, with a line down the page for
		// each line of history.
		const graphed = (asked: string[]): void => {
			const read = (args: string[]): {records: string[][]; failed?: string} => {
				const {output, ok} = source.run([
					"log",
					"--topo-order",
					"--parents",
					`-n${MOST}`,
					"--format=%H%x00%P%x00%h%x00%D%x00%an%x00%as%x00%s",
					...args,
				]);
				return ok
					? {
						records: output
							.split("\n")
							.filter(Boolean)
							.map((line) => line.split("\0")),
					}
					: {
						records: [],
						failed: output.trim().split("\n")[0] || "git log failed",
					};
			};
			const main = source.main?.();
			const {records, failed} = read(asked);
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
			const pushed = main
				? new Set(
					source.run(["rev-list", `-n${5 * MOST}`, main]).output.split("\n"),
				)
				: new Set<string>();
			const commits = records.map(([hash, parents], index) => ({
				hash,
				parents: parents
					.split(" ")
					.filter((parent) => (listed.get(parent) ?? -1) > index),
			}));
			// What one branch has that another doesn't, as a review asks, is
			// read whole: only the branches merged into it are folded.
			const own = new Set<string>();
			if (asked.some((arg) => /[^.]\.\.(?!\.)/.test(arg))) {
				for (
					let each: Commit | undefined = commits[0];
					each;
					each = commits[listed.get(each.parents[0]) ?? -1]
				) {
					own.add(each.hash);
				}
			}
			// What's on the remote's main branch already has a mark of its own.
			const rows = graph(commits).map((row, line) =>
				(pushed.has(records[line][0]) ? row.replace("●", "◆") : row));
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
			let next = 0;
			commits.forEach(({hash, parents}, index) => {
				next += index > 0 && !waiting.size ? 1 : 0;
				const names = named(records[index][3]);
				if (names) {
					// Over the commit, a line goes on up only if it came from above.
					const lanes = [...rows[index]]
						.map((each) =>
							("│├┤┼╯╰┴".includes(each) ||
								(waiting.has(hash) && "●◆".includes(each))
								? "│"
								: " "))
						.join("");
					const lead = `${lanes.padEnd(wide)} `;
					for (let col = 0; col < lanes.length; col += 2) {
						if (lanes[col] !== " ") {
							marks.push([next, `lane-${(col / 2) % LANES}`, col, col + 2]);
						}
					}
					marks.push([next, "match", lead.length, lead.length + names.length]);
					hashes[next] = hash;
					lines[next++] = lead + names;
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
				text += (subject.length > room
					? `${subject.slice(0, room - 1)}…`
					: subject).padEnd(room + 2);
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
				// Long runs are folded.
				folds: runs(
					commits,
					(index) => named(records[index][3]) !== "" ||
						pushed.has(records[index][0]) ||
						own.has(records[index][0]),
				).map(([from, to]) => {
					const hidden = to - from;
					return {
						from: at[from],
						to: at[to],
						label: `${rows[from + 1].replace("●", "┆").padEnd(wide)} ⋯ ${hidden} more commit${hidden === 1 ? "" : "s"}`,
					};
				}),
			};
			dim.say(
				`${records.length}${records.length === MOST ? " newest" : ""} commit${records.length === 1 ? "" : "s"}`,
			);
		};

		const git = (args: string[]): string | undefined => {
			const {output, ok} = source.run(args);
			return ok ? output.trim() : undefined;
		};

		// The log as an outline, told from the branch in hand: what it has
		// that the main branch doesn't, then the main branch, then your other
		// branches. Each is a heading that says in words where it stands,
		// over its commits, and only the branch in hand is open. It says
		// whether there was a main branch and a branch in hand to tell it from.
		const outline = (): boolean => {
			const main = source.main?.();
			const here = main && git(["symbolic-ref", "--short", "-q", "HEAD"]);
			if (!main || !here) {
				return false;
			}
			const commits = (args: string[], most = PER): string[][] =>
				(git([
					"log",
					`-n${most}`,
					"--format=%H%x00%h%x00%an%x00%as%x00%s",
					...args,
				]) ?? "").split("\n").filter(Boolean).map((line) => line.split("\0"));
			const some = (count: number, what: string): string =>
				`${count} ${what}${count === 1 ? "" : "s"}`;
			// How many commits each branch has that the main one doesn't, and
			// the other way about.
			const names = [
				...new Set([
					here,
					...(git([
						"for-each-ref",
						"refs/heads",
						"--sort=-committerdate",
						"--format=%(refname:short)",
					]) ?? "").split("\n").filter(Boolean),
				]),
			].filter((name) => name !== main);
			const stands = new Map(
				names.map((name) => {
					const [behind, ahead] = (git([
						"rev-list",
						"--left-right",
						"--count",
						`${main}...${name}`,
					]) ?? "0\t0").split(/\s+/).map(Number);
					return [name, {ahead, behind}];
				}),
			);
			// A branch is measured against the nearest branch it's built on,
			// if there is one, and against the main branch if not.
			const section = (name: string, closed: boolean): Section => {
				const {ahead, behind} = stands.get(name)!;
				const under = (git([
					"for-each-ref",
					"refs/heads",
					`--merged=${name}`,
					"--format=%(refname:short)",
				]) ?? "").split("\n")
					.filter(
						(other) => other !== name &&
							stands.has(other) &&
							stands.get(other)!.ahead > 0 &&
							stands.get(other)!.ahead < ahead,
					)
					.sort(
						(one, other) => stands.get(other)!.ahead - stands.get(one)!.ahead,
					)[0];
				const own = ahead - (under ? stands.get(under)!.ahead : 0);
				const text = !ahead
					? (behind
						? `nothing of its own, ${behind} behind ${main}`
						: `at ${main}`)
					: under
? `${own} ahead of ${under}`
					: `${ahead} ahead of ${main}${behind ? `, ${behind} behind` : ""}`;
				return {
					name,
					text,
					closed,
					commits: own ? commits([`${under ?? main}..${name}`]) : [],
				};
			};
			const mine = section(here, false);
			// The commits of this branch that its copy on the remote doesn't have.
			const upstream = git([
				"rev-parse",
				"--abbrev-ref",
				"--symbolic-full-name",
				`${here}@{upstream}`,
			]);
			const unpushed = new Set(
				upstream && upstream !== main
					? (git(["rev-list", `-n${PER}`, `${upstream}..${here}`]) ?? "").split(
						"\n",
					)
					: [],
			);
			if (unpushed.size > (unpushed.has("") ? 1 : 0) && mine.commits.length) {
				mine.text += `, ${unpushed.size - (unpushed.has("") ? 1 : 0)} not pushed`;
			}
			const {ahead, behind} = stands.get(here)!;
			// The main branch holds what this one doesn't have yet, over its
			// earlier history. Where there's nothing of the first it's the
			// history alone, and that's open if this branch has nothing of
			// its own to show.
			const history = (from: string): string[][] =>
				commits(["--first-parent", from]);
			const trunk: Section = ahead && behind
				? {
					name: main,
					text: `${some(behind, "commit")} ${here} doesn't have`,
					closed: true,
					commits: commits([`${here}..${main}`]),
					more: {
						name: "earlier",
						text: "the main branch's history",
						closed: true,
						commits: history(git(["merge-base", here, main]) ?? main),
					},
				}
				: {
					name: main,
					text: "the main branch's history",
					closed: ahead > 0,
					commits: history(main),
				};
			const others = names
				.filter((name) => name !== here)
				.map((name) => section(name, true));
			const sections = [
				mine,
				trunk,
				...others.filter((each) => each.commits.length),
				...others.filter((each) => !each.commits.length),
			];

			const all = sections.flatMap((each) => [
				...each.commits,
				...(each.more?.commits ?? []),
			]);
			const authors = new Map<string, number>();
			for (const [, , author] of all) {
				authors.set(author, (authors.get(author) ?? 0) + 1);
			}
			const usual =
				[...authors].sort((one, other) => other[1] - one[1])[0]?.[0];
			const year =
				all.map(([, , , date]) => date.slice(0, 4)).sort().at(-1) ?? "";
			const across = dim.width();
			const wide =
				Math.min(
					40,
					Math.max(
						...sections.flatMap((each) => [
							each.name.length,
							each.more?.name.length ?? 0,
						]),
					),
				) + 3;
			const lines: string[] = [];
			const hashes: string[] = [];
			const marks: Mark[] = [];
			const folds: Folded[] = [];
			const heads: number[] = [];
			const write = (each: Section, indent: string): void => {
				const from = lines.length;
				// A heading nested in a shut one can't be gone to.
				if (!indent) {
					heads.push(from);
				}
				const body = each.commits.length > 0 || each.more !== undefined;
				const said = `${each.name.padEnd(wide)}${each.text}`;
				// A heading with something under it can be shut, and then a
				// bar stands for it and all it holds.
				const lead = `${indent}${body ? "▾ " : "  "}`;
				marks.push(
					[lines.length, "match", lead.length, lead.length + each.name.length],
					[
						lines.length,
						"faint",
						lead.length + wide,
						lead.length + said.length,
					],
				);
				lines.push(lead + said);
				for (const [hash, short, author, date, subject] of each.commits) {
					const line = lines.length;
					hashes[line] = hash;
					// An arrow marks a commit that isn't pushed yet.
					let text = `${indent}  ${each === mine && unpushed.has(hash) ? "↑ " : "  "}`;
					const part = (group: string, value: string, after: string): void => {
						marks.push([line, group, text.length, text.length + value.length]);
						text += value + after;
					};
					part("faint", day(date, year), "  ");
					// The hash ends each row at the pane's edge, after whoever
					// made the commit, and a subject too long to fit is cut.
					const end = author === usual ? short : `${author}  ${short}`;
					const room = Math.max(8, across - text.length - end.length - 2);
					text += (subject.length > room
						? `${subject.slice(0, room - 1)}…`
						: subject).padEnd(room + 2);
					part("faint", end, "");
					lines.push(text);
				}
				if (each.more) {
					write(each.more, `${indent}  `);
				}
				if (body) {
					folds.push({
						from,
						to: lines.length - 1,
						label: `${indent}▸ ${said}`,
						whole: true,
						open: !each.closed,
					});
				}
			};
			sections.forEach((each, index) => {
				// An empty line sets the branch in hand off from the rest.
				if (index === 1) {
					lines.push("");
				}
				write(each, "");
			});
			const buffer = dim.page(LOG, lines.join("\n"), {tabular: true, line: 0});
			(buffer.data as {log?: Logged}).log = {
				version: buffer.version,
				marks,
				hashes,
				folds,
				heads,
			};
			dim.say(`${mine.name}: ${mine.text}`);
			return true;
		};

		const show = (arg: string): void => {
			const asked = arg
				.match(/'[^']*'|"[^"]*"|\S+/g)
				?.map((part) => part.replace(/^(['"])(.*)\1$/, "$2"));
			if (asked || !outline()) {
				graphed(asked ?? ["HEAD"]);
			}
		};

		// Goes to the next heading of the outline, or the one before. On any
		// other page the key is Dim's own.
		const heading = (forward: boolean): void | false => {
			const buffer = dim.current();
			const heads = buffer.page === LOG
				? (buffer.data as {log?: Logged}).log?.heads
				: undefined;
			if (!heads) {
				return false;
			}
			const {line} = dim.cursor();
			const to = forward
				? heads.find((head) => head > line)
				: heads.findLast((head) => head < line);
			if (to !== undefined) {
				// Typed, as G would be, so that a shut heading stays shut.
				dim.feed(`${to + 1}G`);
			}
		};

		const commit = (buffer: Buffer): void => {
			const hash =
				(buffer.data as {log?: Logged}).log?.hashes[dim.cursor().line];
			if (!hash) {
				dim.say("No commit on this line");
				return;
			}
			// What it changed is read as a review is.
			dim.run(`show ${hash}`);
		};

		return {
			commands: {log: show},

			// Enter on a selection shows what its commits changed between
			// them, as one.
			selected: {
				"<CR>": ([from, to]) => {
					const buffer = dim.current();
					if (buffer.page !== LOG) {
						return false;
					}
					const hashes = [
						...new Set(
							(buffer.data as {log?: Logged}).log?.hashes
								.slice(from, to + 1)
								.filter(Boolean),
						),
					];
					if (!hashes.length) {
						dim.say("No commit on these lines");
					} else if (hashes.length === 1) {
						dim.run(`show ${hashes[0]}`);
					} else {
						// The newest is listed first.
						dim.run(`show ${hashes.at(-1)}^..${hashes[0]}`);
					}
					return undefined;
				},
			},

			keys: {
				"]]": () => heading(true),
				"[[": () => heading(false),
				// Anywhere else the key is Dim's own.
				"<CR>": () => {
					const buffer = dim.current();
					if (buffer.page !== LOG) {
						return false;
					}
					commit(buffer);
				},
			},

			folds: (buffer) =>
				(buffer.page === LOG
					? (buffer.data as {log?: Logged}).log?.folds
					: undefined),

			marks(buffer) {
				const logged = buffer.page === LOG
					? (buffer.data as {log?: Logged}).log
					: undefined;
				return logged?.version === buffer.version ? logged.marks : undefined;
			},
		};
	};
}
