// What has changed: against git, or against the buffer's own past.
//
//   :diff [git|saved|opened|5m]       show deleted lines in place, and
//                                     fold away what hasn't changed,
//                                     compared with what's staged or with
//                                     the buffer as it was
//   :diff {branch}                    the same, compared with the file in
//                                     the worktree that has the branch out,
//                                     as it is there now, or with the
//                                     branch's last commit
//   :diffoff                          gutter marks against what's staged
//                                     only, every line shown
//   :diffget, do                      the change the cursor is on, as the
//                                     other side has it
//   :diffput, dp                      the change, put into the other side:
//                                     staged, or written into the file in
//                                     the other worktree
//   :stage                            stage the change the cursor is on
//   :revert                           put it back as it was
//   :blame                            who last changed this line
//   :changes                          the changed files, in the tree,
//                                     every worktree's
//   :review [base..][branch]          what a branch changes since it
//                                     left base, the main branch unless
//                                     named, as a pull request shows it:
//                                     its commits, and its changed files
//                                     in the tree. q on either ends it.
//                                     Another branch than this one is
//                                     reviewed in the worktree that has
//                                     it, or as copies to read
//   :show [commit]                    what a commit changed: what it says
//                                     of itself, and its files in the
//                                     tree, each as the commit left it
//   :worktrees                        the repository's worktrees, in the
//                                     pane: Enter goes to one, dd asks to
//                                     remove it. :worktree alone too
//   :worktree {branch}                goes to the worktree that has the
//                                     branch out
//   :worktree add {branch} [path]     a worktree for the branch, beside
//                                     the repository unless a path is
//                                     given; the branch is made if need be
//   :worktree remove {branch|path}    removes one, unless it has work
//                                     not committed
//   :git ...                          run git
//
//   ]c [c    the next and the last change
import {basename, dirname, join, relative, resolve} from "node:path";

import {Edit} from "@b9g/revise/edit.js";
import type {EditId} from "@b9g/revise/state.js";

import {diffLines, diffWords, type Hunk, hunkPatch, signs} from "../diff.ts";
import type {
	Between,
	Buffer,
	Folded,
	Mark,
	Plugin,
	Row,
	Sign,
	Where,
} from "../plugin.ts";
import {detectFiletype} from "../syntax.ts";

// An answer that may still be on its way.
type Soon<T> = T | Promise<T>;

// Git itself, as much of it as is asked. What's asked whenever a file is
// opened or saved may be answered later, so that nothing waits on git.
export interface Source {
	// A file's text as staged, or as a commit has it.
	base(path: string, commit?: string): Soon<string | undefined>;
	branch(): Soon<string | undefined>;
	// Each changed file's two letters, as git status gives them: for what
	// isn't committed, or for all that differs from a commit; in the
	// repository Dim is in, or in the one at dir.
	status(commit?: string, dir?: string): Soon<Map<string, string>>;
	stage(path: string, patch: (name: string) => string): string | undefined;
	blame(path: string, line: number): string;
	run(args: string[]): {output: string; ok: boolean};
	// Where this branch left another, the main one unless one is named.
	fork?(name?: string): {name: string; commit: string};
	// A file's text as it is on disk.
	read?(path: string): string | undefined;
	// The repository's worktrees, and the branch each has out.
	worktrees?(): Array<{path: string; branch?: string}>;
}

// The tree with nothing in it, which every repository has.
const EMPTY = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

// What a buffer is compared with: git, a point in its own history, or
// another branch, in its worktree if one has it out.
type Since = "git" | "saved" | "opened" | number | {branch: string};

interface State {
	branch?: string;
	status?: Map<string, string>;
	// Goes up each time git is read again; what was read before is stale.
	looked?: number;
	since?: Since;
	// A review: the branch this one is compared with, and the commit where
	// it left it. Every file is compared with that while it lasts.
	review?: {name: string; commit: string};
	// The branch whose review last showed its log.
	logged?: string;
	// Whether deleted lines show in place, above where they were, and
	// whether what hasn't changed is folded away. Until either is said, it's
	// so in a review and not otherwise.
	shown?: boolean;
	folded?: boolean;
	// Whether the folds :diff gives next start shut, those opened before
	// among them, as it was just turned on.
	fresh?: boolean;
	// Where the cursor was when a commit or a review was asked for: where
	// q goes back to.
	from?: {path: string; line: number; col: number};
	// Where Dim was when a review took it to another worktree.
	home?: string;
}

interface Notes {
	// The versions the text had as it opened and as it was last saved.
	opened?: number;
	saved?: number;
	staged?: {
		looked: number;
		path: string | undefined;
		lines: string[] | undefined;
	};
	// A page that's a file as a commit left it: what its status line says,
	// and the lines it's compared with.
	label?: string;
	found?: string[];
	// On the page for what a commit says of itself: its colours, and the
	// page of each file it names, by the line that names it.
	summary?: {marks: Mark[]; files: Map<number, string | undefined>};
	past?: {version: number; lines: string[] | undefined};
	// On the page of worktrees: where each line's worktree is, and its
	// colours.
	trees?: {version: number; paths: string[]; marks: Mark[]};
	// The file as another branch has it.
	other?: {
		looked: number;
		path: string | undefined;
		branch: string;
		lines: string[] | undefined;
	};
	diff?: Diff;
}

interface Diff {
	version: number;
	base: readonly string[] | undefined;
	hunks: Hunk[];
	signs: Map<number, Sign>;
	// Worked out when deleted lines are first shown.
	rows?: Between[];
	marks?: Mark[];
	folds?: Folded[];
}

// A line of a commit's page that names a file and counts its changes.
const NAMED = /^ (.*\S) +\| +(?:\d+ ?(\+*)(-*)|Bin.*)$/;

// How a commit's page of itself is coloured: its names for things, its
// title, the files it changed and how much.
function summarize(lines: readonly string[]): Mark[] {
	const marks: Mark[] = [];
	let titled = false;
	for (const [line, text] of lines.entries()) {
		const head = /^(\w+:?)\s+/.exec(text);
		const named = NAMED.exec(text);
		if (head) {
			marks.push([line, "statement", 0, head[1].length]);
			if (line === 0) {
				marks.push([line, "identifier", head[0].length, text.length]);
			}
		} else if (named) {
			const [, name, plus = "", minus = ""] = named;
			const end = text.length - minus.length;
			marks.push([line, "underlined", 1, 1 + name.length]);
			if (plus) {
				marks.push([line, "diff-add", end - plus.length, end]);
			}
			if (minus) {
				marks.push([line, "diff-delete", end, text.length]);
			}
		} else if (!titled && text.startsWith("    ")) {
			titled = true;
			marks.push([line, "title", 4, text.length]);
		}
	}
	return marks;
}

// How many of a commit's files are shown at the most.
const FILES = 200;

// How many unchanged lines stay in view on each side of a change.
const CONTEXT = 3;

// The stretches between changes, less the lines that stay beside each
// change. A closed fold still shows its first line, so that's the last one
// kept under a change; the stretch at the top of the file shows none.
export function unchanged(hunks: Hunk[], count: number): Folded[] {
	const folds: Folded[] = [];
	const fold = (from: number, to: number): void => {
		if (to - from > 2) {
			folds.push({from, to, once: true});
		}
	};
	let from = 0;
	for (const hunk of hunks) {
		fold(from, hunk.newStart - 1 - CONTEXT);
		from = hunk.newStart + hunk.newCount + CONTEXT - 1;
	}
	fold(from, count - 1);
	return folds;
}

const UNITS = {s: 1000, m: 60_000, h: 3_600_000};

// The page that lists the worktrees.
const WORKTREES = "Worktrees";
// What a new file is compared with.
const NOTHING: string[] = [];

// A file's text as lines, its last line break and any \r left out.
function splitText(text: string | undefined): string[] | undefined {
	const plain = text?.replaceAll("\r\n", "\n");
	return plain === undefined
		? undefined
		: (plain.endsWith("\n") ? plain.slice(0, -1) : plain).split("\n");
}

export function git(source: Source): Plugin {
	return (dim) => {
		const state = dim.data as State;
		const notes = (buffer: Buffer): Notes => buffer.data as Notes;

		// The repository's worktrees, read again each time git is.
		let trees: {looked: number; list: Array<{path: string; branch?: string}>} |
			undefined;
		const worktrees = (): Array<{path: string; branch?: string}> => {
			if (trees?.looked !== (state.looked ?? 0)) {
				trees = {looked: state.looked ?? 0, list: source.worktrees?.() ?? []};
			}
			return trees.list;
		};
		// The worktree a file is in: the deepest that holds it, as one may be
		// inside another.
		const worktreeAt = (
			path: string,
		): {path: string; branch?: string} | undefined => worktrees()
			.filter((tree) => !relative(tree.path, path).startsWith(".."))
			.sort((a, b) => b.path.length - a.path.length)[0];
		// Each changed file's two letters, in every worktree of the
		// repository, so what an agent does in another shows as what's done
		// in this one does. A review is of this one's branch alone.
		const statuses = (): Soon<Map<string, string>> => {
			trees = undefined;
			const here = worktreeAt(dim.cwd())?.path;
			const all = [
				...(state.review ? [] : worktrees())
					.filter((tree) => tree.path !== here)
					.map((tree) => source.status(undefined, tree.path)),
				source.status(state.review?.commit),
			];
			const merged = (maps: Array<Map<string, string>>): Map<string, string> =>
				new Map(maps.flatMap((map) => [...map]));
			return all.some((one) => one instanceof Promise)
				? Promise.all(all).then(merged)
				: merged(all as Array<Map<string, string>>);
		};

		// Git is asked again. While an answer is on its way another isn't
		// asked for, but once it's here git is asked once more.
		let asking = false;
		let again = false;
		let quiet = true;
		// A look that only watches finds, most times, all as it was left,
		// and then nothing is read or drawn again for it.
		const look = (watching = false): void => {
			quiet &&= watching;
			if (asking) {
				again = true;
				return;
			}
			const sure = !quiet;
			quiet = true;
			// Whether anything is other than it was.
			const take = (
				branch: string | undefined,
				status: Map<string, string>,
			): boolean => {
				const had = state.status;
				if (
					!sure &&
					had &&
					branch === state.branch &&
					had.size === status.size &&
					[...status].every(([path, code]) => had.get(path) === code)
				) {
					return false;
				}
				state.branch = branch;
				state.status = status;
				state.looked = (state.looked ?? 0) + 1;
				return true;
			};
			const branch = source.branch();
			const status = statuses();
			if (!(branch instanceof Promise) && !(status instanceof Promise)) {
				take(branch, status);
				return;
			}
			asking = true;
			Promise.all([branch, status])
				.then(([name, files]) => take(name, files), () => false)
				.then((changed) => {
					asking = false;
					if (again) {
						again = false;
						look(true);
					}
					if (changed) {
						dim.redraw();
					}
				});
		};
		if (state.looked === undefined) {
			look();
		}

		const staged = (buffer: Buffer): string[] | undefined => {
			const data = notes(buffer);
			const path = buffer.path;
			const had = data.staged;
			// Before git has first answered, it's looked 0 times: kept as
			// undefined, every draw would ask again, and every answer draw.
			if (had?.looked !== (state.looked ?? 0) || had?.path !== path) {
				const text = path === undefined
					? undefined
					: source.base(path, state.review?.commit);
				// Until git answers, the file is compared with what it was
				// compared with before.
				const now = {
					looked: state.looked ?? 0,
					path,
					lines: text instanceof Promise
						? had && had.path === path ? had.lines : undefined
						: splitText(text),
				};
				data.staged = now;
				if (text instanceof Promise) {
					text.then((late) => {
						if (notes(buffer).staged === now) {
							now.lines = splitText(late);
							dim.redraw();
						}
					}, () => {});
				}
			}
			return data.staged?.lines;
		};

		// The same file in the worktree that has a branch out.
		const across = (path: string, branch: string): string | undefined => {
			const here = worktreeAt(path);
			const there = worktrees().find((tree) => tree.branch === branch);
			return here && there
				? join(there.path, relative(here.path, path))
				: undefined;
		};

		// The file as another branch has it: as it is in the worktree that
		// has the branch out, written down or not, or as the branch's last
		// commit left it. A file the branch doesn't have is empty there.
		const other = (buffer: Buffer, branch: string): string[] | undefined => {
			const data = notes(buffer);
			const {path} = buffer;
			const had = data.other;
			if (
				had?.looked === (state.looked ?? 0) &&
				had.path === path &&
				had.branch === branch
			) {
				return had.lines;
			}
			const now: NonNullable<Notes["other"]> = {
				looked: state.looked ?? 0,
				path,
				branch,
				lines: had && had.path === path && had.branch === branch
					? had.lines
					: undefined,
			};
			data.other = now;
			if (path === undefined) {
				now.lines = undefined;
				return undefined;
			}
			const file = across(path, branch);
			if (file !== undefined) {
				now.lines = splitText(source.read?.(file)) ?? NOTHING;
				return now.lines;
			}
			const text = source.base(path, branch);
			if (text instanceof Promise) {
				text.then((late) => {
					if (notes(buffer).other === now) {
						now.lines = splitText(late) ?? NOTHING;
						dim.redraw();
					}
				}, () => {});
			} else {
				now.lines = splitText(text) ?? NOTHING;
			}
			return now.lines;
		};

		// The lines a buffer is compared with. The text it had at a point in
		// its own history is reached by undoing every change since.
		const base = (buffer: Buffer): string[] | undefined => {
			const {found} = notes(buffer);
			if (found) {
				return found;
			}
			const since = state.since ?? "git";
			if (since === "git") {
				return staged(buffer);
			}
			if (typeof since === "object") {
				return other(buffer, since.branch);
			}
			const data = notes(buffer);
			const opened = data.opened ?? 0;
			const version = since === "saved"
				? data.saved ?? opened
				: since === "opened" ? opened : buffer.at(since);
			if (data.past?.version !== version) {
				const edit = buffer.since(version);
				data.past = {
					version,
					lines: edit?.invert().apply(buffer.text()).split("\n"),
				};
			}
			return data.past?.lines;
		};

		const diff = (buffer: Buffer): Diff => {
			const data = notes(buffer);
			// A file git says is new has nothing to be compared with, so
			// every line of it is one that was added: one change, and no
			// marks, since a bar down every line picks out none of them.
			const code = buffer.path === undefined
				? undefined
				: state.status?.get(buffer.path);
			const from =
				base(buffer) ??
				((state.since ?? "git") === "git" &&
				(code === "??" || code?.includes("A"))
					? NOTHING
					: undefined);
			const version = buffer.version;
			if (data.diff?.version !== version || data.diff.base !== from) {
				const hunks = from ? diffLines(from, buffer.lines as string[]) : [];
				data.diff = {
					version,
					base: from,
					hunks,
					signs: from === NOTHING ? new Map() : signs(hunks),
				};
			}
			return data.diff;
		};

		// Deleted lines as rows above where they were, and what's new in the
		// lines that took their place.
		const inline = (buffer: Buffer): {rows: Between[]; marks: Mark[]} => {
			const found = diff(buffer);
			if (!found.rows || !found.marks) {
				const from = found.base ?? [];
				const {lines} = buffer;
				const rows: Between[] = [];
				const marks: Mark[] = [];
				for (const hunk of found.hunks) {
					if (!hunk.oldCount) {
						continue;
					}
					// Lines changed one for one are read against each other by
					// words: those that went are underlined in the old line, and
					// those that came in the new one, whose colours stay its own.
					const gone = new Map<number, Array<[number, number]>>();
					for (let i = 0;
						hunk.oldCount === hunk.newCount && i < hunk.oldCount;
						i++) {
						const words = diffWords(
							from[hunk.oldStart + i],
							lines[hunk.newStart + i],
						);
						if (words) {
							const old = from[hunk.oldStart + i];
							const ends = [0, ...words.kept.flat(), old.length];
							gone.set(
								hunk.oldStart + i,
								words.kept
									.concat([[old.length, old.length]])
									.map(([start], at): [number, number] => [ends[2 * at], start])
									.filter(([start, end]) => start < end),
							);
							marks.push(
								...words.added.map(([start, end]): Mark => [
									hunk.newStart + i,
									"diff-added",
									start,
									end,
								]),
							);
						}
					}
					const old = from
						.slice(hunk.oldStart, hunk.oldStart + hunk.oldCount)
						.map((text, i): Row => ({
							text,
							number: hunk.oldStart + i + 1,
							tone: "deleted",
							marks: gone
								.get(hunk.oldStart + i)
								?.map(([start, end]) => ["diff-removed", start, end]),
						}));
					// Lines deleted from the end of the file show under its last line.
					rows.push(
						hunk.newStart >= lines.length
							? {line: lines.length - 1, below: old}
							: {line: hunk.newStart, above: old},
					);
				}
				found.rows = rows;
				found.marks = marks;
			}
			return {rows: found.rows, marks: found.marks};
		};

		// A commit's pages are read with what didn't change folded away and
		// deleted lines in place, whatever else is so.
		const folded = (buffer?: Buffer): boolean => (buffer &&
			notes(buffer).found !== undefined) ||
			(state.folded ?? state.review !== undefined);
		const shown = (buffer?: Buffer): boolean => (buffer &&
			notes(buffer).found !== undefined) ||
			(state.shown ?? state.review !== undefined);

		const said = (args: string[]): string | undefined => {
			const {output, ok} = source.run(args);
			return ok ? output : undefined;
		};

		// Where q goes back to.
		const leave = (): void => {
			const here = dim.current();
			if (here.path !== undefined) {
				state.from = {path: here.path, ...dim.cursor()};
			}
		};

		// Shows what a commit holds that another doesn't, without checking
		// either out: a page that tells of it, and each file as a copy to
		// read, compared with the file as the other has it.
		const copies = (
			commit: string,
			parent: string | undefined,
			short: string,
			label: string,
			about: string,
		): void => {
			const listed = (said(
				parent
					? ["diff", "--name-status", "--no-renames", parent, commit]
					: ["show", "--name-status", "--no-renames", "--format=", commit],
			) ?? "")
				.split("\n").filter(Boolean).map((line) => line.split("\t"));
			const root = said(["rev-parse", "--show-toplevel"])?.trim();
			// Asked for from the log, it's read in the pane the log was in.
			const stay = dim.current().page === "Log";
			if (!state.review) {
				leave();
			}
			// What each file gained and lost, as a review lists it.
			const counts = new Map<string, string>();
			for (const line of (said(
				parent
					? ["diff", "--numstat", "--no-renames", parent, commit]
					: ["show", "--numstat", "--no-renames", "--format=", commit],
			) ?? "").split("\n")) {
				const [added, taken, path] = line.split("\t");
				if (path) {
					counts.set(path, added === "-" ? "binary" : `+${added} −${taken}`);
				}
			}
			const places: Array<{path: string; page: string; detail?: string}> = [];
			for (const [code, path] of listed.slice(0, FILES)) {
				const text = code === "D"
					? undefined
					: said(["show", `${commit}:${path}`]);
				// A file it deleted, or one that isn't text, is only named.
				if (text === undefined || text.includes("\0")) {
					continue;
				}
				const before = parent && code !== "A"
					? said(["show", `${parent}:${path}`])
					: undefined;
				const title = `${short}:${path}`;
				const page = dim.page(title, text, {
					filetype: detectFiletype(path, text.slice(0, text.indexOf("\n"))),
					hidden: true,
					of: root && join(root, path),
				});
				notes(page).label = label;
				notes(page).found = before === undefined
					? []
					: before.replace(/\n$/, "").split("\n");
				if (root) {
					places.push({
						path: join(root, path),
						page: title,
						detail: code === "A" ? "new" : counts.get(path),
					});
				}
			}
			const summary = dim.page(short, about.replace(/\n+$/, ""), {line: 0});
			const titles = new Set(places.map((place) => place.page));
			notes(summary).label = label;
			notes(summary).summary = {
				marks: summarize(summary.lines),
				files: new Map(
					summary.lines.flatMap((text, line) => {
						const named = NAMED.exec(text);
						const title = named && `${short}:${named[1]}`;
						return title
							? [[line, titles.has(title) ? title : undefined] as const]
							: [];
					}),
				),
			};
			dim.list("show", places, {keep: true, others: "untouched", stay});
			dim.say(
				`${short}: ${listed.length} file${listed.length === 1 ? "" : "s"} changed${listed.length > FILES ? `, the first ${FILES} shown` : ""}. q to close`,
			);
		};

		// The worktree that has a branch checked out, if one has.
		const held = (branch: string): string | undefined => {
			const has = (said(["worktree", "list", "--porcelain"]) ?? "")
				.split("\n\n")
				.find((each) =>
					each.split("\n").includes(`branch refs/heads/${branch}`));
			return has && /^worktree (.*)$/m.exec(has)?.[1];
		};

		// A review in another worktree ends where it was asked for.
		const goHome = (): void => {
			if (state.home !== undefined) {
				dim.run(`cd ${state.home}`);
				state.home = undefined;
			}
		};

		// Reviews a branch that isn't checked out anywhere: what it has
		// that the main branch doesn't, or another that's named.
		const apart = (
			name: string,
			against: string | undefined,
			called: string,
		): void => {
			const tip =
				said(["rev-parse", "--verify", "--quiet", `${name}^{commit}`])?.trim();
			if (!tip) {
				dim.fail(`No such branch: ${name}`);
				return;
			}
			let from: string | undefined;
			try {
				from = source.fork?.(against).name;
			} catch (error) {
				dim.fail((error as Error).message);
				return;
			}
			const base = from && said(["merge-base", from, tip])?.trim();
			if (!base) {
				dim.fail(`Can't compare ${called} with ${from ?? "the main branch"}`);
				return;
			}
			copies(
				tip,
				base,
				called,
				`review of ${called}`,
				[
					`review ${called}, since ${from}`,
					"",
					(said(["log", "--format=%h %s", `${base}..${tip}`]) ?? "").trimEnd(),
					"",
					said([
						"diff",
						"--stat=200",
						"--stat-graph-width=40",
						"--no-renames",
						base,
						tip,
					]) ?? "",
				].join("\n"),
			);
		};

		// Ends a review: files are compared with what's staged again.
		const settle = (): void => {
			goHome();
			state.review = undefined;
			state.folded = state.shown = undefined;
			look();
			dim.say("Review ended");
			dim.redraw();
		};

		// A review's list stands in for the tree until the review is ended.
		// Each file with what the branch changed in it, as a pull request
		// shows it: lines added and taken out, or that it's new or gone.
		const listReview = (): void => {
			const fork = state.review;
			const root = said(["rev-parse", "--show-toplevel"])?.trim();
			const counts = new Map<string, string>();
			const numstat = fork && root
				? said(["diff", "--numstat", "--no-renames", fork.commit])
				: undefined;
			for (const line of (numstat ?? "").split("\n")) {
				const [added, taken, path] = line.split("\t");
				if (path && root) {
					counts.set(
						join(root, path),
						added === "-" ? "binary" : `+${added} −${taken}`,
					);
				}
			}
			dim.list(
				"review",
				[...(state.status ?? [])].map(([path, code]) => ({
					path,
					detail: code.includes("D")
						? "deleted"
						: code === "??" ? "new" : counts.get(resolve(path)),
				})),
				{
					keep: true,
					others: "unmodified",
					base: true,
					closed() {
						if (state.review === fork) {
							settle();
						}
					},
				},
			);
		};

		const follow = (): void | false => {
			const files = notes(dim.current()).summary?.files;
			const {line} = dim.cursor();
			if (!files?.has(line)) {
				return false;
			}
			const title = files.get(line);
			if (title) {
				dim.page(title);
			} else {
				dim.say("Not shown: the commit deleted it, or it isn't text");
			}
			return undefined;
		};

		// Shows what the commits after one, up to another, changed between
		// them, as a commit is shown.
		const several = (after: string, last: string): void => {
			const name = (rev: string, short = false): string | undefined =>
				said([
					"rev-parse",
					"--verify",
					"--quiet",
					...(short ? ["--short"] : []),
					`${rev}^{commit}`,
				])?.trim();
			const tip = name(last);
			const from = name(after);
			// The first commit there is has nothing before it but the empty tree.
			const base =
				from ??
				(after.endsWith("^") && name(after.slice(0, -1)) ? EMPTY : undefined);
			if (!tip || !base) {
				dim.fail(`No such commit: ${tip ? after : last}`);
				return;
			}
			if (from && !source.run(["merge-base", "--is-ancestor", from, tip]).ok) {
				dim.fail("Those commits aren't one line of history");
				return;
			}
			const commits =
				(said(["log", "--format=%h %s", `${base}..${tip}`]) ?? "").trimEnd();
			const count = commits ? commits.split("\n").length : 0;
			// Named as git would be asked for them.
			const before = after.endsWith("^");
			const short = `${name(before ? after.slice(0, -1) : after, true) ?? after}${before ? "^" : ""}..${name(last, true)}`;
			copies(
				tip,
				base,
				short,
				`${count} commit${count === 1 ? "" : "s"}`,
				[
					`${count} commit${count === 1 ? "" : "s"}, ${short}`,
					"",
					commits,
					"",
					said([
						"diff",
						"--stat=200",
						"--stat-graph-width=40",
						"--no-renames",
						base,
						tip,
					]) ?? "",
				].join("\n"),
			);
		};

		// Shows what a commit changed: a page for what it says of itself,
		// and its files in the tree. Choosing one shows it as the commit left
		// it, compared with the file as it was before.
		const show = (arg: string): void => {
			const between = /^(\S+)\.\.(\S+)$/.exec(arg.trim());
			if (between) {
				several(between[1], between[2]);
				return;
			}
			const commit = said([
				"rev-parse",
				"--verify",
				"--quiet",
				`${arg.trim() || "HEAD"}^{commit}`,
			])?.trim();
			if (!commit) {
				dim.fail(`No such commit: ${arg.trim()}`);
				return;
			}
			const short =
				said(["rev-parse", "--short", commit])?.trim() ?? commit.slice(0, 8);
			// A merge is shown against the branch it was merged into.
			const parent =
				said(["rev-parse", "--verify", "--quiet", `${commit}^`])?.trim();
			// Wide enough that no file's name is cut short.
			copies(
				commit,
				parent,
				short,
				`commit ${short}`,
				said([
					"show",
					"--stat=200",
					"--stat-graph-width=40",
					"--no-renames",
					"--format=fuller",
					commit,
				]) ?? "",
			);
		};

		// Starts a review: the branch's commits in the pane, and in the tree
		// the files it changed. While the list is up, every file is compared
		// with where the branch left the other one.
		const review = (arg: string): void => {
			// A pull request is GitHub's to fetch.
			if (/^#?\d+$/.test(arg)) {
				dim.run(`pr ${arg.replace("#", "")}`);
				return;
			}
			if (arg === "off") {
				dim.list("review", []);
				return;
			}
			// As git writes it: base..branch, either left out. A third word
			// is what the review is called, as a pull request's number.
			const given = /^(?:(\S*?)\.{2,3})?(\S*)(?:\s+(\S+))?$/.exec(arg);
			if (!given) {
				dim.fail(`Not a branch to review: ${arg}`);
				return;
			}
			const [, against, name, called] = given;
			const base = against || undefined;
			if (name && name !== "HEAD") {
				const there = held(name);
				const here = dim.cwd();
				// A worktree that has the branch is where it's reviewed, its
				// files as they are there.
				if (there && there !== said(["rev-parse", "--show-toplevel"])?.trim()) {
					if (!state.review) {
						leave();
					}
					dim.run(`cd ${there}`);
					if (dim.cwd() !== here) {
						state.home = here;
						review(base ? `${base}..` : "");
						return;
					}
				} else if (there) {
					review(base ? `${base}..` : "");
					return;
				}
				apart(name, base, called ?? name);
				return;
			}
			if (!source.fork) {
				dim.fail("Git isn't available here");
				return;
			}
			let fork: {name: string; commit: string};
			try {
				fork = source.fork(base);
			} catch (error) {
				goHome();
				dim.fail((error as Error).message);
				return;
			}
			const begin = (status: Map<string, string>): void => {
				if (!status.size) {
					goHome();
					dim.say(`No changes since ${fork.name}`);
					return;
				}
				if (!state.review) {
					leave();
				}
				state.review = fork;
				state.folded = state.shown = undefined;
				state.status = status;
				state.looked = (state.looked ?? 0) + 1;
				listReview();
				// The branch's commits are shown when its review first starts.
				// Started again, it's as it was left.
				if (state.logged !== fork.name) {
					state.logged = fork.name;
					dim.run(`log ${fork.name}..`);
				}
				dim.say(
					`Review vs ${fork.name}: ${status.size} file${status.size === 1 ? "" : "s"} changed. q to end`,
				);
			};
			const status = source.status(fork.commit);
			if (status instanceof Promise) {
				status.then((late) => {
					begin(late);
					dim.redraw();
				}, () => {});
			} else {
				begin(status);
			}
		};

		const folds = (buffer: Buffer): Folded[] | undefined => {
			const found = diff(buffer);
			// A file with no changes is read whole.
			if (!folded(buffer) || !found.hunks.length) {
				return undefined;
			}
			found.folds ??= unchanged(found.hunks, buffer.lines.length);
			if (state.fresh) {
				state.fresh = false;
				return found.folds.map((fold) => ({...fold, open: false}));
			}
			return found.folds;
		};

		const hunkStart = (hunk: Hunk): number =>
			(hunk.newCount === 0 ? Math.max(0, hunk.newStart - 1) : hunk.newStart);

		const step = (
			buffer: Buffer,
			from: {line: number},
			forward: boolean,
			count: number,
		): Where | undefined => {
			const found = diff(buffer);
			const starts = found.hunks.map(hunkStart);
			if (!starts.length) {
				dim.say(
					found.base
						? "No changes in this file"
						: "This file isn't tracked by git",
				);
				return undefined;
			}
			let at = from.line;
			for (let i = 0; i < count; i++) {
				const next = forward
					? starts.find((line) => line > at)
					: starts.findLast((line) => line < at);
				if (next === undefined) {
					break;
				}
				at = next;
			}
			return at === from.line ? undefined : {line: at};
		};

		// The change the cursor is on, with the lines it's a change from.
		const here = (): {buffer: Buffer; hunk: Hunk; base: readonly string[]} |
			undefined => {
			const buffer = dim.current();
			const found = diff(buffer);
			if (!found.base) {
				dim.fail("This file isn't tracked by git");
				return undefined;
			}
			const {line} = dim.cursor();
			const hunk = found.hunks.find((each) =>
				(each.newCount === 0
					? line === hunkStart(each)
					: each.newStart <= line && line < each.newStart + each.newCount));
			if (!hunk) {
				dim.say("No change on this line");
				return undefined;
			}
			return {buffer, hunk, base: found.base};
		};

		// The edits since the file opened or was written that made a change,
		// by where it is in the text now. Taking them back takes back the
		// change and leaves alone whatever came after it, but an edit is
		// taken back everywhere it changed the text: none are given when one
		// of them changed something else too.
		const editsAt = (
			buffer: Buffer,
			since: "opened" | "written",
			hunk: Hunk,
		): EditId[] => {
			const from = hunk.newStart;
			const to = hunk.newStart + Math.max(hunk.newCount, 1) - 1;
			const inside = new Map<string, EditId>();
			const outside = new Set<string>();
			let line = 0;
			for (const {text, change, by} of buffer.changes(since)) {
				const start = line;
				if (change !== "delete" && change !== "gone") {
					line += text.split("\n").length - 1;
				}
				if (!change) {
					continue;
				}
				for (const id of by) {
					if (start <= to && line >= from) {
						inside.set(id.join(), id);
					}
					if (start < from || line > to) {
						outside.add(id.join());
					}
				}
			}
			return [...inside.keys()].some((key) => outside.has(key))
				? []
				: [...inside.values()];
		};

		const revert = (): void => {
			const at = here();
			const since = state.since ?? "git";
			if (at && (since === "opened" || since === "saved")) {
				const {buffer, hunk} = at;
				const ids = editsAt(
					buffer,
					since === "saved" ? "written" : "opened",
					hunk,
				);
				if (ids.length) {
					buffer.revert(ids);
					dim.go({
						line: Math.min(hunk.newStart, buffer.lines.length - 1),
						col: 0,
					});
					return;
				}
			}
			if (at) {
				const {buffer, hunk, base: from} = at;
				const lines = [...buffer.lines];
				lines.splice(
					hunk.newStart,
					hunk.newCount,
					...from.slice(hunk.oldStart, hunk.oldStart + hunk.oldCount),
				);
				buffer.apply(Edit.diff(buffer.text(), lines.join("\n")));
				dim.go({
					line: Math.min(hunk.newStart, buffer.lines.length - 1),
					col: 0,
				});
			}
		};

		const stage = (): void => {
			const at = here();
			if (!at) {
				return;
			}
			if (state.review) {
				dim.fail("Can't stage during a review. End the review first");
				return;
			}
			if ((state.since ?? "git") !== "git") {
				dim.fail(
					"Can't stage while comparing with something else. Run :diff git first",
				);
				return;
			}
			const {buffer, hunk, base: from} = at;
			const failed = source.stage(buffer.path ?? "", (name) =>
				hunkPatch(name, from as string[], buffer.lines as string[], hunk));
			if (failed) {
				dim.fail(failed);
				return;
			}
			look();
			dim.say("Staged this change");
		};

		// Puts the change the cursor is on into the other side: what's
		// staged, or the file in the worktree that has the branch out,
		// written there for whatever works in it to see.
		const diffput = (): void => {
			const since = state.since ?? "git";
			if (since === "git") {
				stage();
				return;
			}
			if (typeof since !== "object") {
				dim.fail(
					"Can't put a change into the file's past. :diff {branch} first",
				);
				return;
			}
			const at = here();
			if (!at) {
				return;
			}
			const {buffer, hunk, base: from} = at;
			const file = buffer.path === undefined
				? undefined
				: across(buffer.path, since.branch);
			if (file === undefined) {
				dim.fail(`No worktree has ${since.branch} out to put the change in`);
				return;
			}
			const there = dim.file(file);
			if (there.text() !== from.join("\n")) {
				dim.fail(
					`${dim.cwd() === file ? file : relative(dim.cwd(), file)} has changes Dim hasn't written`,
				);
				return;
			}
			const lines = [...from];
			lines.splice(
				hunk.oldStart,
				hunk.oldCount,
				...buffer.lines.slice(hunk.newStart, hunk.newStart + hunk.newCount),
			);
			there.apply(Edit.diff(there.text(), lines.join("\n")));
			there.write();
			look();
			dim.say(`Put this change in ${since.branch}`);
		};

		// Where a worktree is said to be: from here, when that's shorter.
		const told = (path: string): string => {
			const near = relative(dim.cwd(), path) || ".";
			return near.length < path.length ? near : path;
		};

		// The worktree a branch or a path names.
		const named =
			(what: string): {path: string; branch?: string} | undefined => {
				const path = resolve(dim.cwd(), what);
				return worktrees().find((tree) => tree.branch === what) ??
					worktrees().find((tree) => tree.path === path);
			};

		// The worktrees, a line each: its branch, where it is, and how much
		// it has that isn't committed. The one Dim is in is marked.
		const listTrees = (): void => {
			look();
			// Read afresh: one may have come or gone since git was last read.
			trees = undefined;
			const listed = worktrees();
			if (!listed.length) {
				dim.fail("Not in a git repository");
				return;
			}
			const here = worktreeAt(dim.cwd());
			const width = Math.max(
				...listed.map((tree) => (tree.branch ?? "(detached)").length),
			);
			const marks: Mark[] = [];
			const lines = listed.map((tree, line) => {
				const branch = tree.branch ?? "(detached)";
				const status = said(["-C", tree.path, "status", "--porcelain"]);
				const count = status === undefined
					? undefined
					: status.split("\n").filter(Boolean).length;
				const where = told(tree.path);
				const changed = count === undefined
					? "can't be read"
					: count === 0 ? "clean" : `${count} changed`;
				const mine = tree.path === here?.path;
				marks.push([line, mine ? "match" : "identifier", 2, 2 + branch.length]);
				const text = `${mine ? "*" : " "} ${branch.padEnd(width)}  ${where}  `;
				marks.push([line, "faint", text.length, text.length + changed.length]);
				return text + changed;
			});
			const page = dim.page(WORKTREES, lines.join("\n"), {tabular: true});
			notes(page).trees = {
				version: page.version,
				paths: listed.map((tree) => tree.path),
				marks,
			};
			dim.say(
				`${listed.length} worktree${listed.length === 1 ? "" : "s"}. Enter to go to one, dd to remove one`,
			);
		};

		// The worktree on the line the cursor is on, on the page of them.
		const treeHere = (): string | undefined => {
			const buffer = dim.current();
			const {trees} = notes(buffer);
			return buffer.page === WORKTREES && trees?.version === buffer.version
				? trees.paths[dim.cursor().line]
				: undefined;
		};

		// Said from where Dim was, which is where it's thought of from.
		const goTo = (path: string): void => {
			const where = told(path);
			const tree = worktreeAt(path);
			dim.run(`cd ${path}`);
			look();
			dim.say(`In ${tree?.branch ?? "a detached worktree"}, at ${where}`);
		};

		const worktree = (arg: string): void => {
			const [verb, ...rest] = arg.trim().split(/\s+/).filter(Boolean);
			if (!verb) {
				listTrees();
				return;
			}
			const again = (): void => {
				trees = undefined;
				look();
				if (dim.current().page === WORKTREES) {
					listTrees();
				}
			};
			trees = undefined;
			if (verb === "add") {
				const [branch, at] = rest;
				const main = worktrees()[0];
				if (!branch || !main) {
					dim.fail(
						main
							? "Use :worktree add {branch} [path]"
							: "Not in a git repository",
					);
					return;
				}
				if (named(branch)) {
					dim.fail(`${branch} is out in ${told(named(branch)!.path)} already`);
					return;
				}
				// Beside the repository, named for it and the branch.
				const path = at
					? resolve(dim.cwd(), at)
					: join(
						dirname(main.path),
						`${basename(main.path)}-${branch.replaceAll("/", "-")}`,
					);
				const exists = said([
					"rev-parse",
					"--verify",
					"--quiet",
					`refs/heads/${branch}`,
				]);
				const {output, ok} = source.run(
					exists
						? ["worktree", "add", path, branch]
						: ["worktree", "add", "-b", branch, path],
				);
				if (!ok) {
					dim.fail(output.trim().split("\n").at(-1) ?? `Can't add ${branch}`);
					return;
				}
				again();
				dim.say(
					`${exists ? "Added" : "Made"} ${branch} at ${told(path)}: :worktree ${branch} to go there`,
				);
				return;
			}
			if (verb === "remove") {
				const what = rest.join(" ");
				const tree = what ? named(what) : undefined;
				if (!tree) {
					dim.fail(
						what
							? `No worktree is ${what}`
							: "Use :worktree remove {branch|path}",
					);
					return;
				}
				if (tree.path === worktreeAt(dim.cwd())?.path) {
					dim.fail("Dim is in that worktree. Go to another first");
					return;
				}
				// Never forced: work that isn't committed stays.
				const {output, ok} = source.run(["worktree", "remove", tree.path]);
				if (!ok) {
					dim.fail(
						/modified or untracked/.test(output)
							? `${tree.branch ?? told(tree.path)} has work not committed: commit or drop it there first`
							: output.trim().split("\n").at(-1) ?? "Can't remove it",
					);
					return;
				}
				again();
				dim.say(
					`Removed ${told(tree.path)}${tree.branch ? `; the branch ${tree.branch} stays` : ""}`,
				);
				return;
			}
			const tree = named(arg.trim());
			if (!tree) {
				dim.fail(
					`No worktree has ${arg.trim()} out. :worktree add ${arg.trim()} makes one`,
				);
				return;
			}
			goTo(tree.path);
		};

		const blame = (): void => {
			const {path} = dim.current();
			if (path === undefined) {
				dim.fail("This buffer has no file");
			} else {
				dim.say(source.blame(path, dim.cursor().line));
			}
		};

		const changes = (query = ""): void => {
			const list = (status: Map<string, string>): void => {
				state.status = status;
				// A name's colour says whether its file is new or changed.
				// A file in another worktree is shown under that worktree.
				const home = worktreeAt(dim.cwd())?.path;
				const places = [...status]
					.filter(([, code]) => !code.includes("D"))
					.map(([path]) => {
						const tree = worktreeAt(path)?.path;
						return tree === undefined || tree === home
							? {path}
							: {path, root: tree};
					});
				if (!places.length) {
					dim.say("No changed files");
					return;
				}
				dim.list(query ? `changes ${query}` : "changes", places, {
					others: "unmodified",
				});
			};
			const status = statuses();
			if (status instanceof Promise) {
				status.then((late) => {
					list(late);
					dim.redraw();
				}, () => {});
			} else {
				list(status);
			}
		};

		return {
			commands: {
				diff(arg) {
					const unit = /^(\d+)([smh])$/.exec(arg);
					if (
						arg === "" || arg === "git" || arg === "saved" || arg === "opened"
					) {
						state.since = arg || "git";
					} else if (unit) {
						state.since =
							Date.now() -
							Number(unit[1]) * UNITS[unit[2] as keyof typeof UNITS];
					} else if (
						/^\S+$/.test(arg) &&
						(worktrees().some((tree) => tree.branch === arg) ||
							said(["rev-parse", "--verify", "--quiet", `${arg}^{commit}`]))
					) {
						state.since = {branch: arg};
					} else {
						dim.fail(
							"Use :diff, :diff saved, :diff opened, :diff 5m or :diff {branch}, and :diffoff",
						);
						return;
					}
					// As in Vim, what hasn't changed is folded away: every stretch
					// is shut, those opened before among them, but for the lines
					// around the cursor; zR, zn or zi show it all.
					state.shown = state.folded = state.fresh = true;
					dim.redraw();
					const {since} = state;
					const what = since === "git"
						? state.review?.name ?? "staged"
						: typeof since === "object"
						? worktrees().some((tree) => tree.branch === since.branch)
							? `${since.branch}, as its worktree has it`
							: since.branch
						: since === "saved"
						? "last save"
						: since === "opened" ? "file as opened" : `${arg} ago`;
					const count = diff(dim.current()).hunks.length;
					dim.say(
						`Diff on: ${count} change${count === 1 ? "" : "s"} vs ${what}`,
					);
				},

				// Off is all of it off: no deleted lines, and nothing folded.
				diffoff() {
					state.shown = state.folded = false;
					state.since = "git";
					dim.say("Diff off");
				},

				changes,

				stage,

				revert,

				worktree,

				worktrees: () => listTrees(),

				diffget: revert,

				diffput,

				blame,

				show,

				review,

				git(arg) {
					const args =
						arg
							.match(/'[^']*'|"[^"]*"|\S+/g)
							?.map((part) => part.replace(/^(['"])(.*)\1$/, "$2")) ??
						["status", "--short"];
					const {output, ok} = source.run(args);
					look();
					const text = output.replace(/\n+$/, "");
					if (!text) {
						dim.say(
							ok
								? `git ${args.join(" ")}: done`
								: `git ${args.join(" ")} failed`,
						);
					} else if (text.includes("\n")) {
						dim.show(
							[/^@@ /m.test(text) ? "```diff" : "```", text, "```"].join("\n"),
						);
					} else if (ok) {
						dim.say(text);
					} else {
						dim.fail(text);
					}
				},
			},

			keys: {
				do: revert,
				dp: diffput,
				// On the line of a commit's page that names a file, that file
				// as the commit left it.
				"<CR>"() {
					const path = treeHere();
					if (path === undefined) {
						return follow();
					}
					goTo(path);
					return undefined;
				},
				// On the page of worktrees, the command to remove the one on
				// the line, to be read and sent with Enter.
				dd() {
					const path = treeHere();
					if (path === undefined) {
						return false;
					}
					const tree = worktreeAt(path);
					dim.feed(`:worktree remove ${tree?.branch ?? path}`);
					return undefined;
				},
				gf: follow,
				// q ends a review from its log, and closes a commit's pages:
				// back to where they were asked for.
				q() {
					const buffer = dim.current();
					if (state.review && buffer.page === "Log") {
						dim.list("review", []);
					} else if (notes(buffer).label === undefined) {
						return false;
					} else {
						dim.list("show", []);
						// A commit shown from a review's log gives way to the
						// review again.
						if (state.review) {
							dim.page("Log");
							dim.say(`Review vs ${state.review.name}. q to end`);
							return undefined;
						}
					}
					if (state.from) {
						dim.go(state.from);
					} else {
						dim.run("bdelete");
					}
					return undefined;
				},
			},

			motions: {
				"]c": (buffer, from, count) => step(buffer, from, true, count),
				"[c": (buffer, from, count) => step(buffer, from, false, count),
			},

			rows: (buffer) => (shown(buffer) ? inline(buffer).rows : undefined),

			folds,

			marks: (buffer) =>
				(notes(buffer).trees?.version === buffer.version
					? notes(buffer).trees?.marks
					: undefined) ??
					notes(buffer).summary?.marks ??
					(shown(buffer) ? inline(buffer).marks : undefined),

			// A deleted line that shows in place needs no sign as well.
			signs(buffer) {
				const all = diff(buffer).signs;
				return shown(buffer)
					? new Map([...all].filter(([, sign]) => !sign.startsWith("delete")))
					: all;
			},

			// A file in another worktree is called by where it is in that
			// worktree, and which one it is.
			name(buffer) {
				const tree = buffer.path === undefined
					? undefined
					: worktreeAt(buffer.path);
				const home = worktreeAt(dim.cwd());
				return tree && home && tree.path !== home.path
					? `${relative(tree.path, buffer.path!)} [worktree ${
						tree.branch ?? basename(tree.path)
					}]`
					: undefined;
			},

			// The branch, and what the buffer is compared with when that isn't
			// what's staged.
			status(buffer) {
				const {label} = notes(buffer);
				if (label) {
					return label;
				}
				const since = state.since ?? "git";
				// A file in another worktree says its branch in its name.
				const tree = buffer.path === undefined
					? undefined
					: worktreeAt(buffer.path);
				const home = worktreeAt(dim.cwd());
				const branch = tree && home && tree.path !== home.path
					? undefined
					: state.branch;
				if (since === "git") {
					return state.review
						? `${branch ?? "review"} since ${state.review.name}`
						: branch;
				}
				if (typeof since === "object") {
					return [branch, `vs ${since.branch}`].filter(Boolean).join(", ");
				}
				const when = since === "saved"
					? "last save"
					: since === "opened"
					? "opened"
					: new Date(since).toTimeString().slice(0, 5);
				return [branch, `since ${when}`].filter(Boolean).join(", ");
			},

			file(path) {
				const status = state.status ?? new Map<string, string>();
				const code = status.get(path);
				if (code) {
					return code === "??" || code[0] === "A" ? "new" : "changed";
				}
				const inside = path.endsWith("/") ? path : `${path}/`;
				for (const key of status.keys()) {
					if (key.startsWith(inside)) {
						return "changed";
					}
				}
				return undefined;
			},

			opened(buffer) {
				const data = notes(buffer);
				data.opened = data.saved = buffer.version;
				look();
			},

			saved(buffer) {
				notes(buffer).saved = buffer.version;
				look();
			},

			refresh: () => look(),
			watch: () => look(true),
		};
	};
}
