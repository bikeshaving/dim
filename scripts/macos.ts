import {spawnSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {rm} from "node:fs/promises";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

// Builds, signs and notarizes the macOS binaries on this Mac and adds their
// archives to the draft release that the tag's workflow made. It needs a
// "Developer ID Application" certificate in the keychain and a notary profile:
//   xcrun notarytool store-credentials bikeshaving-notary \
//     --apple-id you@example.com --team-id TEAMID
//
//   bun scripts/macos.ts [notary-profile] [--no-upload]

const MAC = ["darwin-arm64", "darwin-x64"];
const root = fileURLToPath(new URL("..", import.meta.url));
const build = join(root, "build");

function run(command: string, args: string[]): string {
	const result = spawnSync(command, args, {
		cwd: root,
		stdio: ["ignore", "pipe", "inherit"],
	});
	if (result.status !== 0) {
		throw new Error(`${command} ${args.join(" ")} failed`);
	}

	return result.stdout.toString().trim();
}

function libuild(...args: string[]): void {
	const result = spawnSync(
		"bun",
		["x", "libuild", ...args],
		{cwd: root, stdio: "inherit"},
	);
	if (result.status !== 0) {
		throw new Error(`libuild ${args.join(" ")} failed`);
	}
}

function fail(message: string): never {
	process.stderr.write(`${message}\n`);
	process.exit(1);
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	const upload = !args.includes("--no-upload");
	const [profile = "bikeshaving-notary"] = args.filter((arg) =>
		!arg.startsWith("--"));
	const {version} = JSON.parse(
		readFileSync(join(root, "package.json"), "utf8"),
	) as {version: string};
	if (process.platform !== "darwin") {
		fail("The macOS binaries are signed on a Mac.");
	}

	// The binaries must be built from the commit the tag names, since the
	// other platforms' were.
	if (upload) {
		if (run("git", ["status", "--porcelain"])) {
			fail("There are changes that aren't committed.");
		}

		const tagged = run("git", ["rev-parse", `v${version}^{commit}`]);
		if (run("git", ["rev-parse", "HEAD"]) !== tagged) {
			fail(`This checkout isn't at v${version}.`);
		}
	}

	const identity = run("security", ["find-identity", "-v", "-p", "codesigning"])
		.match(/"(Developer ID Application: [^"]+)"/)?.[1];
	if (!identity) {
		fail("No Developer ID Application certificate in the keychain.");
	}

	process.stdout.write(`Signing dim ${version} as ${identity}\n`);

	// Only what this run makes is archived.
	await rm(build, {recursive: true, force: true});
	libuild("compile", ...MAC);
	for (const platform of MAC) {
		const binary = join(build, platform, "dim");
		run("codesign", [
			"--force",
			"--options",
			"runtime",
			"--timestamp",
			"--identifier",
			"org.bikeshaving.dim",
			"--entitlements",
			join(root, "scripts", "dim.entitlements"),
			"--sign",
			identity,
			binary,
		]);
		run("codesign", ["--verify", "--strict", "--verbose=2", binary]);

		// The notary takes a zip. A bare binary has nowhere to staple the
		// ticket, so macOS asks Apple about it the first time it runs.
		const zip = join(build, `dim-${platform}.zip`);
		run("ditto", ["-c", "-k", binary, zip]);
		process.stdout.write(`Notarizing ${platform}…\n`);
		run("xcrun", [
			"notarytool",
			"submit",
			zip,
			"--keychain-profile",
			profile,
			"--wait",
		]);
		await rm(zip);
		// What publish.yml will ask of it, asked here first.
		run("codesign", [
			"--verify",
			"--strict",
			"--check-notarization",
			'--test-requirement==notarized and anchor apple generic and certificate leaf[subject.OU] = "2R9XM4BRFZ"',
			binary,
		]);
	}

	libuild("archive");
	const archives = MAC.map((platform) =>
		join(build, `dim-${version}-${platform}.tar.gz`),
	);
	if (upload) {
		run("gh", ["release", "upload", `v${version}`, ...archives]);
		process.stdout.write(`Added to the draft of v${version}.\n`);
	} else {
		process.stdout.write(`${archives.join("\n")}\n`);
	}
}
