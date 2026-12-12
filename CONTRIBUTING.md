# Contributing

```sh
bun install
bun bin/dim.ts [file]        # run from source
bun run test                 # node + bun
bun run typecheck
bun run lint -- --fix
bun run build                # the npm package in dist/
bun run compile              # a dim binary for this machine in build/
bunx libuild compile --all   # binaries for macOS and Linux, arm64 and x64
bun run grammars             # build the grammars, and list them for the build
```

- libuild owns builds, tests, and publishing. `tsconfig.json` is for
  `tsc --noEmit` and editors only.
- The suite runs on Node as well as Bun, since the npm package runs on
  either: on Bun when it's installed, and on Node otherwise.
- Record what a release changes in `CHANGELOG.md` as you go, under the
  version's heading.

The build, the binaries, their archives, and the Homebrew formula come from
[libuild](https://github.com/bikeshaving/libuild). The grammars reach a
build through `src/grammarfiles.ts`, which `bun scripts/grammars.ts` writes.

To work on Dim in Dim, `bun run dev [file]` starts it so that saving a
source file loads the new code into the editor that's running. Buffers, undo
history, windows, and programs in the terminal pane carry on; the bottom
line says `Reloaded`. A field newly added to the editor gets its starting
value, but a change to how something already built is put together needs a
restart.

The GIF at the top of the README is a real session, recorded in the small
project in `demos/trails`: `python3 demos/record.py demos/hero.json`
records it again, with [tmux](https://github.com/tmux/tmux) and
[agg](https://github.com/asciinema/agg).

## Layout

- `src/editor.ts`: the editor. It knows nothing about terminals. Keys go in
  as vim names (`x`, `<Esc>`, `<C-r>`) through `feed()`, and files go
  through a `Host`, so tests drive it directly. The class holds the state
  and the heart of it; the rest is functions that take the editor, a chapter
  to a file (`windows.ts`, `folding.ts`, `operators.ts`, `insert.ts`,
  `commands.ts` and so on), which the comment at the top of `editor.ts`
  lists.
- `src/view.ts`: draws the editor into a TermDOM document and turns key
  events into vim names. The terminal's own cursor marks the cursor, as a
  block, bar, or underscore by mode.
  `tests/view.test.ts` mounts it on a terminal that's only a size, sends
  it key and mouse events, and reads the screen back as text: what the
  mouse does, and where things are drawn, is tested there.
- `src/tree.ts`: the file tree, also without a terminal.
- `src/diff.ts`: the line diff behind the change marks.
- `src/git.ts`: runs git: staged text, status, staging, blame, and search.
  What Dim does with them is a plugin, `src/plugins/git.ts`.
- `src/syntax.ts`: syntax highlighting with
  [tree-sitter](https://tree-sitter.github.io). It reparses only what
  changed. The grammars are in `grammars/`, built to WebAssembly by `bun run
  grammars` from the sources `grammars/sources.json` names.
- `bin/dim.ts`: what the `dim` command runs. Its first line names Bun,
  which is how libuild knows to compile it.
- `src/plugin.ts`: what a plugin is and what it's given. `src/plugins/` has
  the ones Dim comes with.
- `src/main.ts`: reads the file, opens the alternate screen, and quits.

The view draws each row as one text node. Syntax colors, search matches, the
visual selection, and the tree's colors are all ranges in the CSS Custom
Highlight API, styled with `::highlight()`. Each row stays with its line, so
scrolling moves rows instead of rebuilding them. `<C-l>` rebuilds them all.

The editor's own fields hold the current pane: its cursor and scroll, and
its file's text and undo. The other panes are saved as plain records, and
panes on the same file point at one record for the file.
`editor.withWindow(id, fn)` swaps a pane in, runs `fn`, and swaps back,
which is how the view draws every pane with the same code.

Undo uses Revise's `Edit` and `EditHistory`. Each key that changes the text
records an `Edit` in `editor.editLog`, and the edits of one vim change (a
command, or a whole insert) compose into one undo step.
`replay(editor.initialText, editor.editLog)` rebuilds the text from the log.

## Releasing

1. Set the version in `package.json`, date its section in `CHANGELOG.md`,
   and push a matching `v*` tag.
   `.github/workflows/release.yml` tests, builds the Linux binaries and
   their .debs (`scripts/deb.sh`), attests them, and drafts a GitHub
   release. A tag with a suffix
   (`v0.1.0-rc.1`) makes a prerelease.
2. On a Mac at that tag, `bun scripts/macos.ts` builds the macOS binaries,
   signs them with your Developer ID, has Apple notarize them, and adds
   them to the draft. It takes a notary profile's name
   (`bikeshaving-notary` if you leave it out).
3. Publish the draft. `.github/workflows/publish.yml` checks that all four
   archives are there, attested or notarized. It stages the JavaScript
   package on npm, as npm's trusted publisher for this workflow, where it
   goes live once you run `npm stage approve`, and it updates the Homebrew
   tap with the `TAP_TOKEN` organization secret. A prerelease goes to npm's
   `next` tag and leaves the tap alone.
4. For a release, not a prerelease, rebuild the apt repository from
   [bikeshaving.org](https://github.com/bikeshaving/bikeshaving.org):
   `apt/build.sh`, which checks each .deb's attestation and asks for the
   signing key's passphrase, then `cd apt && npx wrangler deploy`.
