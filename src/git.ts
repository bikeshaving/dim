import {
	type ChildProcess,
	execFile,
	execFileSync,
	spawn,
} from "node:child_process";
import {readFileSync} from "node:fs";
import {dirname, join, relative, resolve} from "node:path";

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
	reviewed: {name: string; commit: string} | undefined;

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

	async base(path: string): Promise<string | undefined> {
		const place = this.locate(path);
		if (!place) {
			return undefined;
		}
		try {
			return await gitLater(place.root, [
				"show",
				`${this.reviewed?.commit ?? ""}:${place.name}`,
			]);
		} catch (_err) {
			return undefined;
		}
	}

	// While reviewing, the base of every comparison is where this branch
	// left the named one, not the index.
	review(name?: string): string | undefined {
		const root = this.root();
		if (!root) {
			throw new Error("Not in a git repository");
		}
		for (const ref of name ? [name] : this.mainBranches(root)) {
			try {
				const commit = git(root, ["merge-base", ref, "HEAD"]).trim();
				this.reviewed = {name: ref, commit};
				return this.reviewed.name;
			} catch (_err) {
				continue;
			}
		}
		throw new Error(
			name
				? `Can't compare with ${name}`
				: "Can't tell which branch to compare with; name one",
		);
	}

	// A review lasts until it's ended or Dim closes: it's never on unless
	// it was asked for in this run.
	stopReview(): void {
		this.reviewed = undefined;
	}

	reviewing(): string | undefined {
		return this.reviewed?.name;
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

	async status(): Promise<Map<string, string>> {
		const out = new Map<string, string>();
		const root = this.root();
		if (!root) {
			return out;
		}
		let text: string;
		try {
			const {reviewed} = this;
			const listed = gitLater(root, [
				"status",
				"--porcelain=v1",
				"-z",
				"--untracked-files=all",
			]);
			// Not waited for yet, and not to be thrown where no one is
			// listening if the review's part fails first.
			listed.catch(() => {});
			if (reviewed) {
				// The other branch may have moved since it was last looked at,
				// by a push or a fetch, and where this one left it with it.
				try {
					reviewed.commit = (
						await gitLater(root, ["merge-base", reviewed.name, "HEAD"])
					).trim();
				} catch (_err) {
					// The branch is gone; the comparison stays where it was.
				}
				// Everything that differs from the base, committed or not,
				// in the codes status uses for unstaged changes.
				const changed = (
					await gitLater(root, [
						"diff",
						"--name-status",
						"--no-renames",
						"-z",
						reviewed.commit,
					])
				).split("\0");
				for (let i = 0; i + 1 < changed.length; i += 2) {
					out.set(
						join(root, changed[i + 1]),
						changed[i] === "A" ? "??" : ` ${changed[i][0]}`,
					);
				}
				text = (await listed)
					.split("\0")
					.filter((entry) => entry.startsWith("??"))
					.join("\0");
			} else {
				text = await listed;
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
		if (this.reviewed) {
			return ":review off first; a change can't be staged against another branch";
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
