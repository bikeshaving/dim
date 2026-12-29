import {
	type ChildProcess,
	execFile,
	execFileSync,
	spawn,
} from "node:child_process";
import {readFileSync} from "node:fs";
import {basename, dirname, join, relative, resolve} from "node:path";

export interface SearchHit {
	path: string;
	line: number;
	col: number;
	text: string;
}

const MAX_HITS = 3000;
const MAX_TEXT = 300;

const quiet = (): Record<string, string | undefined> => ({
	...process.env,
	GIT_EDITOR: "true",
	GIT_PAGER: "cat",
	GIT_TERMINAL_PROMPT: "0",
});

function git(cwd: string, args: string[], input?: string): string {
	return execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		input,
		maxBuffer: 1 << 28,
		stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
		env: quiet(),
		timeout: 10000,
	});
}

// How many paths git is asked about in one go, to keep within what a
// command line can hold.
const IGNORED_AT_ONCE = 500;

// The same, without waiting: for what's asked whenever a file is opened
// or saved, which mustn't hold up the keys.
function gitLater(cwd: string, args: string[]): Promise<string> {
	return new Promise((done, fail) => {
		execFile(
			"git",
			args,
			{cwd, encoding: "utf8", maxBuffer: 1 << 28, env: quiet(), timeout: 10000},
			(error, output) => (error ? fail(error) : done(output)),
		);
	});
}

// What :grep looks for: the text as typed, and in either case unless
// some of it is in capitals.
export function searchPattern(
	query: string,
): {source: string; ignoreCase: boolean} | undefined {
	const text = query.trim();
	if (!text) {
		return undefined;
	}
	return {
		source: text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
		ignoreCase: !/[A-Z]/.test(text),
	};
}

export class Git {
	roots: Map<string, string | undefined>;
	search: ChildProcess | undefined;
	cwd: () => string;

	constructor(cwd: () => string) {
		this.roots = new Map<string, string | undefined>();
		this.cwd = cwd;
	}

	root(dir = this.cwd()): string | undefined {
		if (!this.roots.has(dir)) {
			let root: string | undefined;
			try {
				root = git(dir, ["rev-parse", "--show-toplevel"]).trim() || undefined;
			} catch (_err) {
				root = undefined;
			}
			this.roots.set(dir, root);
		}
		return this.roots.get(dir);
	}

	locate(path: string): {root: string; name: string} | undefined {
		const full = resolve(this.cwd(), path);
		const root = this.root(dirname(full));
		return root ? {root, name: relative(root, full)} : undefined;
	}

	// Which of these files git ignores. A file that's tracked isn't, as
	// git has it, whatever .gitignore says.
	async ignored(paths: string[]): Promise<Set<string>> {
		const out = new Set<string>();
		// Asked from each file's own folder, by name: a path git would
		// spell another way, through a link, isn't outside the repository.
		const byFolder = new Map<string, string[]>();
		for (const path of paths) {
			const folder = dirname(path);
			byFolder.set(folder, [...(byFolder.get(folder) ?? []), basename(path)]);
		}
		for (const [folder, names] of byFolder) {
			for (let at = 0; at < names.length; at += IGNORED_AT_ONCE) {
				const some = names.slice(at, at + IGNORED_AT_ONCE);
				const said = await new Promise<string>((done) => {
					execFile(
						"git",
						["check-ignore", "--", ...some],
						{cwd: folder, encoding: "utf8", env: quiet(), timeout: 10000},
						// None ignored is a failure to git, and so is no git.
						(_error, output) => done(output ?? ""),
					);
				});
				for (const name of said.split("\n").filter(Boolean)) {
					out.add(join(folder, name));
				}
			}
		}
		return out;
	}

	// A file's text as staged, or as a commit has it.
	async base(path: string, commit = ""): Promise<string | undefined> {
		const place = this.locate(path);
		if (!place) {
			return undefined;
		}
		try {
			return await gitLater(place.root, ["show", `${commit}:${place.name}`]);
		} catch (_err) {
			return undefined;
		}
	}

	// Where this branch left another: the named one, or the main one.
	fork(name?: string): {name: string; commit: string} {
		const root = this.root();
		if (!root) {
			throw new Error("Not in a git repository");
		}
		for (const ref of name ? [name] : this.mainBranches(root)) {
			try {
				return {
					name: ref,
					commit: git(root, ["merge-base", ref, "HEAD"]).trim(),
				};
			} catch (_err) {
				continue;
			}
		}
		throw new Error(
			name
				? `Can't compare with ${name}`
				: "Can't find the main branch. Use :review branch",
		);
	}

	// The repository's worktrees, the one in hand among them: where each
	// is, and the branch it has out, if it has one.
	worktrees(): Array<{path: string; branch?: string}> {
		const root = this.root();
		if (!root) {
			return [];
		}
		let text: string;
		try {
			text = git(root, ["worktree", "list", "--porcelain"]);
		} catch (_err) {
			return [];
		}
		return text.split("\n\n").flatMap((each) => {
			const path = /^worktree (.*)$/m.exec(each)?.[1];
			const branch = /^branch refs\/heads\/(.*)$/m.exec(each)?.[1];
			return path ? [{path, ...(branch ? {branch} : {})}] : [];
		});
	}

	// A file's text as it is on disk.
	read(path: string): string | undefined {
		try {
			return readFileSync(resolve(this.cwd(), path), "utf8");
		} catch (_err) {
			return undefined;
		}
	}

	// The branches work may be measured against, likeliest first. None is
	// taken for granted: the remote is the one this branch follows, or any
	// there is, and its main branch is the one it says it has. Only where it
	// doesn't say are names tried, starting with the one git is set to give
	// a new repository's first branch.
	mainBranches(root: string): string[] {
		const said = (args: string[]): string[] => {
			try {
				return git(root, args)
					.split("\n")
					.map((line) => line.trim())
					.filter(Boolean);
			} catch (_err) {
				return [];
			}
		};
		const branch = said(["symbolic-ref", "--short", "-q", "HEAD"])[0];
		const remotes = [
			...new Set([
				...(branch ? said(["config", "--get", `branch.${branch}.remote`]) : []),
				...said(["remote"]),
			]),
		].filter((remote) => remote !== ".");
		const names = [
			...new Set([
				...said(["config", "--get", "init.defaultBranch"]),
				"main",
				"master",
			]),
		];
		return [
			...remotes.flatMap((remote) =>
				said(["symbolic-ref", "--short", "-q", `refs/remotes/${remote}/HEAD`])),
			...remotes.flatMap((remote) => names.map((name) => `${remote}/${name}`)),
			...names,
		];
	}

	// The branch work is measured against: the first of those that exists.
	main(): string | undefined {
		const root = this.root();
		return root && this.mainBranches(root).find((ref) => {
			try {
				git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
				return true;
			} catch (_err) {
				return false;
			}
		});
	}

	async branch(): Promise<string | undefined> {
		const root = this.root();
		if (!root) {
			return undefined;
		}
		try {
			return (await gitLater(root, ["symbolic-ref", "--short", "-q", "HEAD"]))
				.trim();
		} catch (_err) {
			try {
				return (await gitLater(root, ["rev-parse", "--short", "HEAD"])).trim();
			} catch (_err) {
				return undefined;
			}
		}
	}

	// Each changed file's two letters. Against a commit, they're for what's
	// been committed since: what's changed in the tree and not committed
	// isn't that commit's branch's yet. They're for the repository Dim is
	// in, or for the one at dir, like another worktree.
	async status(commit?: string, dir?: string): Promise<Map<string, string>> {
		const out = new Map<string, string>();
		const root = this.root(dir);
		if (!root) {
			return out;
		}
		let text: string;
		try {
			if (commit) {
				// What the files are now, written down or not: a branch under
				// review, an agent's say, is what it has so far.
				const [changed, untracked] = await Promise.all([
					gitLater(root, [
						"diff",
						"--name-status",
						"--no-renames",
						"-z",
						commit,
					]),
					gitLater(root, ["ls-files", "--others", "--exclude-standard", "-z"]),
				]);
				const parts = changed.split("\0");
				for (let i = 0; i + 1 < parts.length; i += 2) {
					out.set(
						join(root, parts[i + 1]),
						parts[i] === "A" ? "??" : ` ${parts[i][0]}`,
					);
				}
				for (const name of untracked.split("\0").filter(Boolean)) {
					// A folder is another repository, as a worktree inside
					// this one: its files aren't this one's.
					if (name.endsWith("/")) {
						continue;
					}
					out.set(join(root, name), "??");
				}
				text = "";
			} else {
				// Asked over and over as the tree is watched, it mustn't hold
				// the index against whatever else is using git.
				text = await gitLater(root, [
					"--no-optional-locks",
					"status",
					"--porcelain=v1",
					"-z",
					"--untracked-files=all",
				]);
			}
		} catch (_err) {
			return out;
		}
		const parts = text.split("\0");
		for (let i = 0; i < parts.length; i++) {
			const entry = parts[i];
			if (entry.length < 4) {
				continue;
			}
			const code = entry.slice(0, 2);
			if (code === "??" && entry.endsWith("/")) {
				continue;
			}
			out.set(join(root, entry.slice(3)), code);
			if (code[0] === "R" || code[0] === "C") {
				i++;
			}
		}
		return out;
	}

	stage(path: string, patch: (name: string) => string): string | undefined {
		const place = this.locate(path);
		if (!place) {
			return `${path} isn't in a git repository`;
		}
		try {
			git(
				place.root,
				["apply", "--cached", "--unidiff-zero", "-"],
				patch(place.name),
			);
			return undefined;
		} catch (error) {
			return ((error as {stderr?: string}).stderr || (error as Error).message)
				.trim()
				.split("\n")[0];
		}
	}

	blame(path: string, line: number): string {
		const place = this.locate(path);
		if (!place) {
			return `${path} isn't in a git repository`;
		}
		let text: string;
		try {
			text = git(place.root, [
				"blame",
				"--porcelain",
				"-L",
				`${line + 1},${line + 1}`,
				"--",
				place.name,
			]);
		} catch (error) {
			return ((error as {stderr?: string}).stderr || (error as Error).message)
				.trim()
				.split("\n")[0];
		}
		const field = (
			name: string,
		): string => new RegExp(`^${name} (.*)$`, "m").exec(text)?.[1] ??
			"";
		const hash = text.slice(0, 8);
		if (/^0+$/.test(hash)) {
			return "Not committed yet";
		}
		const when = new Date(Number(field("author-time")) * 1000)
			.toISOString()
			.slice(0, 10);
		return `${hash} ${field("author")}, ${when}: ${field("summary")}`;
	}

	run(args: string[]): {output: string; ok: boolean} {
		const root = this.root() ?? this.cwd();
		try {
			return {output: git(root, args), ok: true};
		} catch (error) {
			const failed = error as {
				stdout?: string;
				stderr?: string;
				message: string;
			};
			return {
				output: `${failed.stdout ?? ""}${failed.stderr ?? failed.message}`,
				ok: false,
			};
		}
	}

	grep(
		query: string,
		files: () => string[],
		done: (hits: SearchHit[]) => void,
	): () => void {
		this.search?.kill();
		this.search = undefined;
		const pattern = searchPattern(query);
		if (!pattern) {
			done([]);
			return () => {};
		}
		const root = this.root();
		const cwd = this.cwd();
		if (!root) {
			done(scan(pattern, files()));
			return () => {};
		}
		const args = [
			"grep",
			"-n",
			"--column",
			"-I",
			"-E",
			"--untracked",
			"--exclude-standard",
			"--no-color",
			"-z",
		];
		if (pattern.ignoreCase) {
			args.push("-i");
		}
		args.push("-e", pattern.source, "--", ".");
		const child =
			spawn("git", args, {cwd, stdio: ["ignore", "pipe", "ignore"]});
		this.search = child;
		const hits: SearchHit[] = [];
		let rest = "";
		let finished = false;
		const finish = (): void => {
			if (!finished) {
				finished = true;
				if (this.search === child) {
					this.search = undefined;
				}
				done(hits);
			}
		};
		child.stdout!.setEncoding("utf8");
		child.stdout!.on("data", (chunk: string) => {
			const lines = (rest + chunk).split("\n");
			rest = lines.pop()!;
			for (const line of lines) {
				const [path, row, col, ...text] = line.split("\0");
				if (text.length) {
					hits.push({
						path,
						line: Number(row) - 1,
						col: Number(col) - 1,
						text: text.join("\0").slice(0, MAX_TEXT),
					});
				}
			}
			if (hits.length >= MAX_HITS) {
				child.kill();
				finish();
			}
		});
		child.on("close", finish);
		child.on("error", () => {
			hits.push(...scan(pattern, files()));
			finish();
		});
		return () => {
			finished = true;
			child.kill();
		};
	}
}

function scan(
	pattern: {source: string; ignoreCase: boolean},
	files: string[],
): SearchHit[] {
	const regexp = new RegExp(pattern.source, pattern.ignoreCase ? "i" : "");
	const hits: SearchHit[] = [];
	for (const path of files) {
		let text: string;
		try {
			text = readFileSync(path, "utf8");
		} catch (_err) {
			continue;
		}
		if (text.includes("\0")) {
			continue;
		}
		const lines = text.split("\n");
		for (let i = 0; i < lines.length && hits.length < MAX_HITS; i++) {
			const match = regexp.exec(lines[i]);
			if (match) {
				hits.push({
					path,
					line: i,
					col: match.index,
					text: lines[i].slice(0, MAX_TEXT),
				});
			}
		}
		if (hits.length >= MAX_HITS) {
			break;
		}
	}
	return hits;
}
