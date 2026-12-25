// GitHub, by way of its own program, gh, which holds the login.
//
//   :prs [search]          open pull requests, in the pane; Enter on one
//                          starts its review
//   :pr [123]              reviews that pull request, or this branch's, as
//                          :review 123 does: in the worktree that has its
//                          branch, or as copies. Its page tells what it
//                          is and what's been said, and its threads show
//                          under the lines they're on. With a review in
//                          hand, :pr goes back to its page
//   :comment [text]        writes a comment on the line in hand, a reply
//                          when a thread is there, or on the pull
//                          request's page what the review says. It's kept
//                          here until the review is sent
//   :pr submit [approve|changes]
//                          sends the review: every comment written, as one
//   :threads               the review threads, listed in the tree
//   :threads all           resolved ones too
//   :threads off           puts them away
import {isAbsolute, relative, resolve} from "node:path";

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
	id: string;
	path: string;
	line: number;
	resolved: boolean;
	outdated: boolean;
	comments: Array<{author: string; body: string}>;
}

// Something said on the pull request itself, not on a line.
interface Said {
	author: string;
	// What they did: commented, approved or asked for changes.
	did: string;
	body: string;
	at: string;
}

// A comment written here and not yet sent: on a file's line, or on the
// lines above it as far as the span, or as a reply to a thread.
interface Draft {
	path: string;
	anchor: Anchor;
	span: number;
	thread?: string;
	body: string;
	// The page it's written in.
	page: string;
}

// What's known of the pull request under review.
interface Review {
	root: string;
	number: number;
	id: string;
	// The commit GitHub has for it, which comments are made on.
	head: string;
	title: string;
	author: string;
	body: string;
	branch: string;
	base: string;
	url: string;
	state: string;
	conversation: Said[];
	threads: Thread[];
	// Whether threads show, and resolved ones too.
	shown: boolean;
	all: boolean;
	drafts: Draft[];
	// What the review says of itself.
	summary: string;
}

// A thread on a buffer, held to its line as the text around it changes.
interface Held {
	anchor: Anchor;
	thread: Thread;
}

const PULL = `query($owner: String!, $name: String!, $number: Int!) {
	repository(owner: $owner, name: $name) {
		pullRequest(number: $number) {
			id title body url state headRefOid headRefName baseRefName
			author { login }
			comments(first: 100) { nodes { author { login } body createdAt } }
			reviews(first: 100) {
				nodes { author { login } body state submittedAt }
			}
			reviewThreads(first: 100) {
				nodes {
					id isResolved isOutdated path line originalLine
					comments(first: 50) { nodes { author { login } body } }
				}
			}
		}
	}
}`;

const ADD = `mutation($pr: ID!, $commit: GitObjectID, $threads: [DraftPullRequestReviewThread]) {
	addPullRequestReview(input: {pullRequestId: $pr, commitOID: $commit, threads: $threads}) {
		pullRequestReview { id }
	}
}`;

const REPLY = `mutation($review: ID!, $thread: ID!, $body: String!) {
	addPullRequestReviewThreadReply(input: {pullRequestReviewId: $review, pullRequestReviewThreadId: $thread, body: $body}) {
		comment { id }
	}
}`;

const SUBMIT = `mutation($review: ID!, $event: PullRequestReviewEvent!, $body: String) {
	submitPullRequestReview(input: {pullRequestReviewId: $review, event: $event, body: $body}) {
		pullRequestReview { id }
	}
}`;

const DROP = `mutation($review: ID!) {
	deletePullRequestReview(input: {pullRequestReviewId: $review}) {
		clientMutationId
	}
}`;

const EVENTS: Record<string, string> = {
	"": "COMMENT",
	approve: "APPROVE",
	changes: "REQUEST_CHANGES",
};

const DID: Record<string, string> = {
	APPROVED: "approved",
	CHANGES_REQUESTED: "asked for changes",
	COMMENTED: "commented",
	DISMISSED: "commented",
};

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

// A comment as rows: a bar down the side, and what was said under the
// name of whoever said it, and what's known of it after.
function said(author: string, about: string, body: string): Row[] {
	const name = about ? `${author} (${about})` : author;
	return [
		{
			text: `│ ${name}`,
			marks: [
				["faint", 0, 1],
				["bold", 2, 2 + author.length],
				["faint", 2 + author.length, 2 + name.length],
			],
		},
		...body
			.replaceAll("\r", "")
			.split("\n")
			.flatMap(wrap)
			.map((line): Row => ({text: `│ ${line}`, marks: [["faint", 0, 1]]})),
	];
}

function threadRows({comments, resolved, outdated}: Thread): Row[] {
	const about = [resolved && "resolved", outdated && "outdated"]
		.filter(Boolean)
		.join(", ");
	return comments.flatMap(({author, body}, index) =>
		said(author, index ? "" : about, body));
}

function draftRows({span, anchor, body}: Draft): Row[] {
	const lines = span
		? `, lines ${anchor.line + 1 - span}-${anchor.line + 1}`
		: "";
	return said("you", `not sent${lines}`, body);
}

function pageName(number: number): string {
	return `Pull request #${number}`;
}

// The pull request's page: what it is, what it says of itself, and what's
// been said on it since.
function pageText(review: Review): string {
	const lines = [
		`# ${review.title}`,
		"",
		[
			`#${review.number}`,
			review.author &&
			`${review.author} wants to merge ${review.branch} into ${review.base}`,
			review.state.toLowerCase(),
		].filter(Boolean).join(" · "),
	];
	if (review.url) {
		lines.push(review.url);
	}
	lines.push("", review.body.replaceAll("\r", "").trim() || "No description.");
	if (review.conversation.length) {
		lines.push("", "## Conversation");
		for (const {author, did, body, at} of review.conversation) {
			lines.push("", `**${author}** ${did} · ${at.slice(0, 10)}`);
			if (body.trim()) {
				lines.push(body.replaceAll("\r", "").trim());
			}
		}
	}
	const open = review.threads.filter((thread) => !thread.resolved).length;
	if (review.threads.length) {
		lines.push(
			"",
			`${open} open thread${open === 1 ? "" : "s"}, ${review.threads.length - open} resolved. :threads lists them`,
		);
	}
	return lines.join("\n");
}

interface Found {
	data: {repository: {pullRequest: {
		id?: string;
		title?: string;
		body?: string;
		url?: string;
		state?: string;
		headRefOid?: string;
		headRefName?: string;
		baseRefName?: string;
		author?: {login: string} | null;
		comments?: {nodes: Array<{
			author: {login: string} | null;
			body: string;
			createdAt: string;
		}>;};
		reviews?: {nodes: Array<{
			author: {login: string} | null;
			body: string;
			state: string;
			submittedAt: string | null;
		}>;};
		reviewThreads: {nodes: Array<{
			id?: string;
			isResolved: boolean;
			isOutdated: boolean;
			path: string;
			line: number | null;
			originalLine: number | null;
			comments: {nodes: Array<{author: {login: string} | null; body: string}>};
		}>;};
	};};};
}

export default (dim: Dim): Plugged => {
	const gh = (...args: string[]): Promise<string> => dim.exec("gh", args);
	const review = (): Review | undefined => dim.data.review as Review |
		undefined;

	// The file of the pull request a buffer is: one in the repository, or
	// a copy of one, as a review apart gives.
	const fileAt = (buffer: Buffer): string | undefined => {
		const known = review();
		if (!known) {
			return undefined;
		}
		const copy = `#${known.number}:`;
		if (buffer.page !== undefined) {
			return buffer.page.startsWith(copy)
				? buffer.page.slice(copy.length)
				: undefined;
		}
		if (buffer.path === undefined) {
			return undefined;
		}
		const near = relative(known.root, buffer.path);
		return near.startsWith("..") || isAbsolute(near) ? undefined : near;
	};

	// Finds the threads on a buffer's file and holds each to its line.
	const hold = (buffer: Buffer): void => {
		const known = review();
		const path = fileAt(buffer);
		buffer.data.held = known && known.shown && path !== undefined
			? known.threads
				.filter((thread) =>
					thread.path === path && (known.all || !thread.resolved))
				.map((thread): Held => ({anchor: buffer.anchor(thread.line), thread}))
			: [];
	};

	// Asks GitHub for all there is of a pull request, this branch's unless
	// one is named. What's been written here for it is kept.
	const load = async (number?: number): Promise<Review> => {
		number ??= Number(
			await gh("pr", "view", "--json", "number", "--jq", ".number"),
		);
		const root =
			(await dim.exec("git", ["rev-parse", "--show-toplevel"])).trim();
		const found = (JSON.parse(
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
				`query=${PULL}`,
			),
		) as Found).data.repository.pullRequest;
		const before = review();
		const kept = before && before.number === number ? before : undefined;
		const comments = found.comments ? found.comments.nodes : [];
		const reviews = found.reviews ? found.reviews.nodes : [];
		return {
			root,
			number,
			id: found.id ?? "",
			head: found.headRefOid ?? "",
			title: found.title ?? "",
			author: found.author ? found.author.login : "",
			body: found.body ?? "",
			branch: found.headRefName ?? "",
			base: found.baseRefName ?? "",
			url: found.url ?? "",
			state: found.state ?? "",
			conversation: [
				...comments.map((comment): Said => ({
					author: comment.author ? comment.author.login : "ghost",
					did: "commented",
					body: comment.body,
					at: comment.createdAt,
				})),
				// A review that only left comments on lines has nothing to say
				// here.
				...reviews
					.filter(
						(each) =>
							each.submittedAt &&
							(each.body.trim() || each.state !== "COMMENTED"),
					)
					.map((each): Said => ({
						author: each.author ? each.author.login : "ghost",
						did: DID[each.state] ?? "commented",
						body: each.body,
						at: each.submittedAt ?? "",
					})),
			].sort((a, b) => a.at.localeCompare(b.at)),
			threads: found.reviewThreads.nodes.map((thread): Thread => ({
				id: thread.id ?? "",
				path: thread.path,
				line: (thread.line ?? thread.originalLine ?? 1) - 1,
				resolved: thread.isResolved,
				outdated: thread.isOutdated,
				comments: thread.comments.nodes.map((comment) => ({
					author: comment.author ? comment.author.login : "ghost",
					body: comment.body,
				})),
			})),
			shown: kept ? kept.shown : true,
			all: kept ? kept.all : false,
			drafts: kept ? kept.drafts : [],
			summary: kept ? kept.summary : "",
		};
	};

	const take = (loaded: Review): void => {
		dim.data.review = loaded;
		dim.buffers().forEach(hold);
	};

	// Sends every comment written as one review, and what the review says,
	// as GitHub has it done: a pending review made with the new threads,
	// the replies added to it, and then it's submitted. One that fails on
	// the way is taken back, and nothing written here is lost.
	const submit = async (word: string): Promise<void> => {
		const event = EVENTS[word];
		if (event === undefined) {
			dim.fail("Use :pr submit, :pr submit approve or :pr submit changes");
			return;
		}
		const known = review();
		if (!known) {
			dim.fail("No pull request in hand. :pr 123 reviews one");
			return;
		}
		const ready = known.drafts.filter((draft) => draft.body);
		if (event === "COMMENT" && !ready.length && !known.summary) {
			dim.fail("Nothing to send. :comment writes a comment");
			return;
		}
		const call = async (
			query: string,
			variables: Record<string, unknown>,
		): Promise<Record<string, Record<string, Record<string, string>>>> =>
			(JSON.parse(
				await dim.exec(
					"gh",
					["api", "graphql", "--input", "-"],
					JSON.stringify({query, variables}),
				),
			) as {data: Record<string, Record<string, Record<string, string>>>})
				.data;
		let id: string | undefined;
		try {
			const added = await call(ADD, {
				pr: known.id,
				commit: known.head || null,
				threads: ready
					.filter((draft) => !draft.thread)
					.map((draft) => ({
						path: draft.path,
						line: draft.anchor.line + 1,
						side: "RIGHT",
						...(draft.span
							? {
								startLine: draft.anchor.line + 1 - draft.span,
								startSide: "RIGHT",
							}
							: {}),
						body: draft.body,
					})),
			});
			id = added.addPullRequestReview.pullRequestReview.id;
			for (const draft of ready.filter((each) => each.thread)) {
				await call(REPLY, {review: id, thread: draft.thread, body: draft.body});
			}
			await call(SUBMIT, {review: id, event, body: known.summary || null});
		} catch (error) {
			if (id !== undefined) {
				await call(DROP, {review: id}).catch(() => {});
			}
			const why = ((error as Error).message.split("\n")[0] ?? "")
				.replace(/^GraphQL: /, "");
			dim.fail(`GitHub didn't take the review: ${why}`);
			return;
		}
		// What was written is GitHub's now: its pages are for new comments.
		for (const buffer of dim.buffers()) {
			buffer.data.draft = undefined;
		}
		known.drafts = [];
		known.summary = "";
		take(await load(known.number));
		const loaded = review()!;
		dim.page(pageName(loaded.number), pageText(loaded), {
			filetype: "markdown",
			hidden: true,
		});
		const done = event === "APPROVE"
			? ", approved"
			: event === "REQUEST_CHANGES" ? ", changes asked for" : "";
		dim.say(
			`Sent to #${known.number}: ${ready.length} comment${ready.length === 1 ? "" : "s"}${done}`,
		);
	};

	// Opens a page beside to write in, holding what it's for.
	const write =
		(name: string, text: string, draft: Draft | "summary"): void => {
			const page = dim.page(name, text, {
				filetype: "markdown",
				beside: true,
				editable: true,
				focus: true,
			});
			page.data.draft = draft;
			dim.say("Kept until the review's sent: :pr submit sends it");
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
					const state = pr.isDraft
						? "draft"
						: pr.reviewDecision === "APPROVED"
						? "approved"
						: pr.reviewDecision === "CHANGES_REQUESTED" ? "changes asked" : "";
					part(
						"faint",
						[pr.author.login, pr.headRefName, state, pr.updatedAt?.slice(0, 10)]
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
				const [word, rest] = arg.split(/\s+(.*)/);
				if (word === "submit") {
					await submit(rest ?? "");
					return;
				}
				let number = word.replace("#", "");
				// The one in hand is gone back to.
				const known = review();
				if (!number && known) {
					dim.page(pageName(known.number), pageText(known), {
						filetype: "markdown",
					});
					return;
				}
				if (!number) {
					try {
						number = (await gh(
							"pr",
							"view",
							"--json",
							"number",
							"--jq",
							".number",
						)).trim();
					} catch (_err) {
						dim.fail("This branch has no pull request. Use :pr 123");
						return;
					}
				}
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
				} else {
					await dim.exec("git", [
						"fetch",
						"--quiet",
						"origin",
						`pull/${number}/head`,
					]);
					const tip =
						(await dim.exec("git", ["rev-parse", "FETCH_HEAD"])).trim();
					dim.run(`review of ${tip} ${from} #${number}`);
				}
				const loaded = await load(Number(number));
				take(loaded);
				dim.page(pageName(loaded.number), pageText(loaded), {
					filetype: "markdown",
					line: 0,
				});
			},

			comment(arg, typed) {
				const known = review();
				if (!known) {
					dim.fail("No pull request in hand. :pr 123 reviews one");
					return;
				}
				const buffer = dim.current();
				if (buffer.page === pageName(known.number)) {
					if (arg) {
						known.summary = arg;
						return;
					}
					write(`Review of #${known.number}`, known.summary, "summary");
					return;
				}
				const path = fileAt(buffer);
				if (path === undefined) {
					dim.fail(`Comments go on #${known.number}'s files, or on its page`);
					return;
				}
				const line = typed.range ? typed.range[1] : dim.cursor().line;
				const span = typed.range ? typed.range[1] - typed.range[0] : 0;
				const there = (buffer.data.held as Held[] | undefined ?? [])
					.find((each) => each.anchor.line === line);
				const thread = there && !span ? there.thread.id : undefined;
				let draft = known.drafts.find(
					(each) =>
						each.path === path &&
					each.anchor.line === line &&
					each.span === span &&
					each.thread === thread,
				);
				if (!draft) {
					draft = {
						path,
						anchor: buffer.anchor(line),
						span,
						thread,
						body: "",
						page: `${thread ? "Reply" : "Comment"} ${path}:${line + 1}`,
					};
					known.drafts.push(draft);
				}
				if (arg) {
					draft.body = arg;
					return;
				}
				write(draft.page, draft.body, draft);
			},

			async threads(arg) {
				if (arg === "off") {
					const known = review();
					if (known) {
						known.shown = false;
						dim.buffers().forEach(hold);
					}
					return;
				}
				const before = review();
				const loaded = await load(before && before.number);
				loaded.shown = true;
				loaded.all = arg === "all";
				take(loaded);
				const threads = loaded.threads.filter((thread) =>
					loaded.all || !thread.resolved);
				if (!threads.length) {
					dim.say(
						`#${loaded.number} has no ${loaded.all ? "" : "open "}threads`,
					);
					return;
				}
				dim.list(
					arg ? `threads ${arg}` : "threads",
					threads.map((thread) => ({
						path: resolve(loaded.root, thread.path),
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

		// What's written in a comment's page is the comment.
		changed(buffer) {
			const known = review();
			const draft = buffer.data.draft as Draft | "summary" | undefined;
			if (!known || draft === undefined) {
				return;
			}
			const body = buffer.text().trim();
			if (draft === "summary") {
				known.summary = body;
			} else {
				draft.body = body;
			}
		},

		opened: hold,

		// Each thread under its line, with any reply written to it, then
		// the comments written on lines with no thread.
		rows(buffer): Between[] | undefined {
			const known = review();
			if (!known) {
				return undefined;
			}
			const rows: Between[] = [];
			if (buffer.page === pageName(known.number) && known.summary) {
				rows.push({
					line: buffer.lines.length - 1,
					below: said("you", "not sent", known.summary),
				});
			}
			const path = fileAt(buffer);
			const drafts = known.drafts.filter((draft) =>
				draft.body && draft.path === path);
			const held = buffer.data.held as Held[] | undefined ?? [];
			for (const {anchor, thread} of held) {
				rows.push({line: anchor.line, below: threadRows(thread)});
				for (const draft of drafts.filter(
					(each) => each.thread === thread.id,
				)) {
					rows.push({line: anchor.line, below: draftRows(draft)});
				}
			}
			const shown = new Set(held.map(({thread}) => thread.id));
			for (const draft of drafts) {
				if (!draft.thread || !shown.has(draft.thread)) {
					rows.push({line: draft.anchor.line, below: draftRows(draft)});
				}
			}
			return rows.length ? rows : undefined;
		},

		status: () => {
			const known = review();
			if (!known) {
				return undefined;
			}
			const pending =
				known.drafts.filter((draft) => draft.body).length +
				(known.summary ? 1 : 0);
			return pending
				? `#${known.number}, ${pending} not sent`
				: `#${known.number}`;
		},
	};
};
