// Builds the grammars named in sources.json into this folder, each as
// WebAssembly packed with Brotli:
//
//   bun grammars/build.ts            every grammar
//   bun grammars/build.ts python go  only these
//
// The tree-sitter CLI fetches the compiler it needs the first time.
import {spawnSync} from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";
import {brotliCompressSync, constants} from "node:zlib";

interface Source {
	npm?: string;
	git?: string;
	// The npm version, or the git commit.
	version: string;
}

const here = dirname(fileURLToPath(import.meta.url));
const sources: Record<string, Source> = JSON.parse(
	readFileSync(join(here, "sources.json"), "utf8"),
);
const asked = process.argv.slice(2);
const work = join(tmpdir(), "dim-grammars");
mkdirSync(join(work, "git"), {recursive: true});
if (!existsSync(join(work, "package.json"))) {
	writeFileSync(join(work, "package.json"), '{"private": true}\n');
}

const run = (command: string, args: string[], cwd = work): boolean => spawnSync(
	command,
	args,
	{cwd, stdio: ["ignore", "ignore", "inherit"]},
).status === 0;

const cli = join(work, "node_modules/.bin/tree-sitter");
if (!existsSync(cli)) {
	run("bun", ["add", "tree-sitter-cli@0.27.2"]);
	run("bun", ["pm", "trust", "tree-sitter-cli"]);
}

// The folder under a package that holds the grammar of this name.
function grammarDir(root: string, name: string, depth = 0): string | undefined {
	try {
		if (
			JSON.parse(readFileSync(join(root, "src/grammar.json"), "utf8")).name ===
			name && existsSync(join(root, "src/parser.c"))
		) {
			return root;
		}
	} catch (_err) {
		// Not a grammar's folder; look further in.
	}
	if (depth >= 2) {
		return undefined;
	}
	for (const entry of readdirSync(root)) {
		const path = join(root, entry);
		if (
			entry !== "node_modules" &&
			!entry.startsWith(".") &&
			statSync(path).isDirectory()
		) {
			const found = grammarDir(path, name, depth + 1);
			if (found) {
				return found;
			}
		}
	}
	return undefined;
}

let failed = 0;
for (const [name, source] of Object.entries(sources)) {
	if (asked.length && !asked.includes(name)) {
		continue;
	}
	let root: string;
	if (source.npm) {
		run("bun", ["add", "--ignore-scripts", `${source.npm}@${source.version}`]);
		root = join(work, "node_modules", source.npm);
	} else {
		root = join(work, "git", name);
		if (!existsSync(root)) {
			run("git", ["clone", "--quiet", source.git!, root]);
		}
		run("git", ["checkout", "--quiet", source.version], root);
	}
	let dir = existsSync(root) ? grammarDir(root, name) : undefined;
	// Some keep only the grammar, and leave its parser to be made.
	if (!dir && existsSync(join(root, "grammar.js"))) {
		run(cli, ["generate"], root);
		dir = grammarDir(root, name);
	}
	const wasm = join(work, `${name}.wasm`);
	if (!dir || !run(cli, ["build", "--wasm", "-o", wasm, dir])) {
		console.log(`${name}: failed`);
		failed++;
		continue;
	}
	const packed = brotliCompressSync(readFileSync(wasm), {
		params: {
			[constants.BROTLI_PARAM_QUALITY]: 11,
			[constants.BROTLI_PARAM_LGWIN]: 24,
		},
	});
	writeFileSync(join(here, `${name}.wasm.br`), packed);
	console.log(`${name}: ${Math.round(packed.length / 1024)} KB`);
}
process.exit(failed ? 1 : 0);
