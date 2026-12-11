// GitHub, by way of its own program, gh, which holds the login.
//
//   :prs [search]   open pull requests, in the pane; Enter on one starts
//                   its review
//   :pr 123         reviews that pull request, as :review 123 does: in
//                   the worktree that has its branch, or as copies
//   :threads        the review threads of this branch's pull request,
//                   listed in the tree and shown under the lines they're on
//   :threads all    resolved ones too
//   :threads off    puts them away
import {resolve} from "node:path";

import type {
	Anchor,
	Between,
	Buffer,
	Dim,
	Mark,
	Plugged,
	Row,
} from "../plugin.ts";

interface Thread {
	path: string;
	line: number;
	resolved: boolean;
	outdated: boolean;
	comments: Array<{author: string; body: string}>;
}

// What's known of the pull request under review.
interface Review {
	root: string;
	number: number;
	threads: Thread[];
}

// A thread on a buffer, held to its line as the text around it changes.
interface Held {
	anchor: Anchor;
	thread: Thread;
}

const THREADS = `query($owner: String!, $name: String!, $number: Int!) {
	repository(owner: $owner, name: $name) {
		pullRequest(number: $number) {
			reviewThreads(first: 100) {
				nodes {
					isResolved isOutdated path line originalLine
					comments(first: 50) { nodes { author { login } body } }
				}
			}
		}
	}
}`;

const WIDTH = 72;
const PRS = "Pull requests";

interface Listed {
	version: number;
	marks: Mark[];
}

function wrap(text: string): string[] {
	const lines: string[] = [];
	let line = "";
	for (const word of text.split(/\s+/).filter(Boolean)) {
		if (line && line.length + word.length + 1 > WIDTH) {
			lines.push(line);
			line = word;
		} else {
			line = line ? `${line} ${word}` : word;
		}
	}
	return line || !lines.length ? [...lines, line] : lines;
}

// A thread as rows: a bar down the side, and each comment under the name
// of whoever made it.
function threadRows({comments, resolved, outdated}: Thread): Row[] {
	const rows: Row[] = [];
	for (const [index, {author, body}] of comments.entries()) {
		const said = index
			? ""
			: [resolved && "resolved", outdated && "outdated"]
				.filter(Boolean)
				.join(", ");
		const name = said ? `${author} (${said})` : author;
		rows.push({
			text: `│ ${name}`,
			marks: [
				["faint", 0, 1],
				["bold", 2, 2 + author.length],
				["faint", 2 + author.length, 2 + name.length],
			],
		});
		for (const line of body.replaceAll("\r", "").split("\n").flatMap(wrap)) {
			rows.push({text: `│ ${line}`, marks: [["faint", 0, 1]]});
		}
	}
	return rows;
}

export default (dim: Dim): Plugged => {
	const gh = (...args: string[]): Promise<string> => dim.exec("gh", args);
	const review = (): Review | undefined => dim.data.review as Review |
		undefined;

	// Finds the threads on a buffer's file and holds each to its line.
	const hold = (buffer: Buffer): void => {
		const {root, threads} = review() ?? {root: "", threads: []};
		const held = threads.filter(
			(thread) => resolve(root, thread.path) === buffer.path,
		);
		buffer.data.held = held.map((thread): Held => ({
			anchor: buffer.anchor(thread.line),
			thread,
		}));
	};

	return {
		commands: {
			async prs(search) {
				const found = await gh(
					"pr",
					"list",
					"--json",
					"number,title,author,isDraft,headRefName,updatedAt,reviewDecision",
					...(search ? ["--search", search] : []),
				);
				const prs = JSON.parse(found) as Array<{
					number: number;
					title: string;
					author: {login: string};
					isDraft: boolean;
					headRefName?: string;
					updatedAt?: string;
					reviewDecision?: string;
				}>;
				if (!prs.length) {
					dim.say("No open pull requests");
					return;
				}
				const width = Math.max(...prs.map((pr) => String(pr.number).length));
				const marks: Mark[] = [];
				const lines = prs.map((pr, line) => {
					let text = "";
					const part = (group: string, value: string): void => {
						marks.push([line, group, text.length, text.length + value.length]);
						text += value;
					};
					part("match", `#${pr.number}`.padStart(width + 1));
					text += ` ${pr.title}  `;
					const said = pr.isDraft
						? "draft"
						: pr.reviewDecision === "APPROVED"
						? "approved"
						: pr.reviewDecision === "CHANGES_REQUESTED" ? "changes asked" : "";
					part(
						"faint",
						[pr.author.login, pr.headRefName, said, pr.updatedAt?.slice(0, 10)]
							.filter(Boolean)
							.join(", "),
					);
					return text;
				});
				const buffer = dim.page(PRS, lines.join("\n"), {tabular: true});
				buffer.data.listed = {version: buffer.version, marks} satisfies Listed;
				dim.say(
					`${prs.length} open pull request${prs.length === 1 ? "" : "s"}. Enter to review`,
				);
			},

			// It's reviewed against the branch it asks to join: in the
			// worktree that has its branch, or else as copies to read, so
			// that nothing is checked out.
			async pr(arg) {
				const number = arg.replace("#", "");
				if (!/^\d+$/.test(number)) {
					dim.fail("Use :pr 123");
					return;
				}
				let found: string;
				try {
					found = await gh(
						"pr",
						"view",
						number,
						"--json",
						"baseRefName,headRefName",
						"--jq",
						".baseRefName, .headRefName",
					);
				} catch (error) {
					// GitHub's own words for a number it doesn't have are no
					// help to read.
					if (/Could not resolve/.test((error as Error).message)) {
						dim.fail(`This repository has no pull request #${number}`);
						return;
					}
					throw error;
				}
				const [base, head] = found.trim().split("\n");
				let from = `origin/${base}`;
				try {
					await dim.exec("git", ["fetch", "--quiet", "origin", base]);
					await dim.exec("git", ["rev-parse", "--verify", "--quiet", from]);
				} catch (_err) {
					from = base;
				}
				const held =
					(await dim.exec("git", ["worktree", "list", "--porcelain"]))
						.split("\n")
						.includes(`branch refs/heads/${head}`);
				if (held) {
					dim.run(`review of ${head} ${from}`);
					return;
				}
				await dim.exec("git", [
					"fetch",
					"--quiet",
					"origin",
					`pull/${number}/head`,
				]);
				const tip = (await dim.exec("git", ["rev-parse", "FETCH_HEAD"])).trim();
				dim.run(`review of ${tip} ${from} #${number}`);
			},

			async threads(arg) {
				if (arg === "off") {
					dim.data.review = undefined;
					dim.buffers().forEach(hold);
					return;
				}
				const number = Number(
					await gh("pr", "view", "--json", "number", "--jq", ".number"),
				);
				const root =
					(await dim.exec("git", ["rev-parse", "--show-toplevel"])).trim();
				const found = JSON.parse(
					await gh(
						"api",
						"graphql",
						"-F",
						"owner={owner}",
						"-F",
						"name={repo}",
						"-F",
						`number=${number}`,
						"-f",
						`query=${THREADS}`,
					),
				) as {data: {repository: {pullRequest: {reviewThreads: {nodes: Array<{
					isResolved: boolean;
					isOutdated: boolean;
					path: string;
					line: number | null;
					originalLine: number | null;
					comments: {nodes: Array<{
						author: {login: string} | null;
						body: string;
					}>;};
				}>;};};};};};
				const threads = found.data.repository.pullRequest.reviewThreads.nodes
					.filter((thread) => arg === "all" || !thread.isResolved)
					.map((thread): Thread => ({
						path: thread.path,
						line: (thread.line ?? thread.originalLine ?? 1) - 1,
						resolved: thread.isResolved,
						outdated: thread.isOutdated,
						comments: thread.comments.nodes.map((comment) => ({
							author: comment.author?.login ?? "ghost",
							body: comment.body,
						})),
					}));
				dim.data.review = {root, number, threads} satisfies Review;
				dim.buffers().forEach(hold);
				if (!threads.length) {
					dim.say(`#${number} has no ${arg === "all" ? "" : "open "}threads`);
					return;
				}
				dim.list(
					arg ? `threads ${arg}` : "threads",
					threads.map((thread) => ({
						path: resolve(root, thread.path),
						line: thread.line,
						label: `${thread.comments[0]?.author}: ${thread.comments[0]?.body.split("\n")[0]}`,
					})),
				);
			},
		},

		keys: {
			// Anywhere else the key is Dim's own.
			"<CR>": () => {
				const buffer = dim.current();
				if (buffer.page !== PRS) {
					return false;
				}
				const number = /^\s*#(\d+)/.exec(buffer.lines[dim.cursor().line])?.[1];
				if (number) {
					dim.run(`pr ${number}`);
				}
			},
		},

		marks(buffer) {
			const listed = buffer.page === PRS
				? (buffer.data.listed as Listed | undefined)
				: undefined;
			return listed?.version === buffer.version ? listed.marks : undefined;
		},

		opened: hold,

		rows(buffer): Between[] | undefined {
			const held = buffer.data.held as Held[] | undefined;
			return held?.map(({anchor, thread}) => ({
				line: anchor.line,
				below: threadRows(thread),
			}));
		},

		status: () => {
			const number = review()?.number;
			return number === undefined ? undefined : `#${number}`;
		},
	};
};
