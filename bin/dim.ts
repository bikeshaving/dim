#!/usr/bin/env bun
import {spawnSync} from "node:child_process";

// Node 24's V8 runs out of memory optimizing the WebAssembly of a few
// grammars (Blade, LaTeX, LLVM IR, Vim script) once they run hot, and the
// process dies. Its baseline compiler is fine, but that can only be chosen
// when Node starts, so on Node 24 Dim starts again with it.
const FLAG = "--liftoff-only";
if (
	!process.versions.bun &&
	process.versions.node.startsWith("24.") &&
	!process.execArgv.includes(FLAG)
) {
	const {status} = spawnSync(
		process.execPath,
		[FLAG, ...process.execArgv, ...process.argv.slice(1)],
		{stdio: "inherit"},
	);
	process.exit(status ?? 1);
} else {
	await import("../src/main.ts");
}
