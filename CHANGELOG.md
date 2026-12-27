# Changelog

All notable changes to `@b9g/dim` are documented here. This project adheres to
[Semantic Versioning](https://semver.org).

## 0.1.0 - Unreleased

The first release: a vim that comes with what most people add to vim
themselves.

- Vim as you know it: the modes, motions, operators and text objects, counts,
  registers, marks, macros, `.`, search and `:s`, the ex commands, `:set`
  with Vim's defaults, mappings and abbreviations, a vimrc, and syntax
  highlighting for some 170 languages with tree-sitter.
- Finding your way: a file tree, a file finder, `:grep`, and lists in
  the tree (search results, references, a review's files) with a box that
  narrows them, `:colder`/`:cnewer`, and `:cnext` through them. Panes,
  buffers and tabs as in Vim.
- Reading code: folds by syntax or indent, wrapping with Vim's defaults and
  rows that start at the line's indent, sticky context and a minimap,
  selecting by syntax, key hints, and images in Markdown.
- Language servers, started for you when they're installed: hover, going to
  definitions, references, renaming, fixes, errors and warnings, and
  completion.
- Git: change marks, `:diff` against any revision or another worktree's
  branch with `:diffget`/`:diffput`, a branch's review with its files'
  `+N −M`, the log, blame, `:revert` and `:worktree`. GitHub pull requests
  have a page of their own, with their threads under their lines and
  `:comment` to answer them.
- A terminal pane, a coding agent (Claude, over ACP), and `:follow` and
  watching for what other programs change: what comes in glows, and undo
  takes back only what you did.
- Nothing is lost: unsaved changes are kept as you type and come back after a
  crash, merged with the file's own changes when they're on other lines.
  Every quit prints `dim --resume <id>`, which opens the session again with
  its tabs, panes and cursors, and Ctrl-C twice quits keeping what's
  unsaved.
- Plugins in JavaScript or TypeScript, from `~/.config/dim/plugins`.
- Installs from Homebrew (`bikeshaving/tap/dim`) and the Bike Shaving apt
  repository as one signed program with nothing else to install, and from
  npm as `@b9g/dim`. The binary ignores `BUN_BE_BUN`, `BUN_OPTIONS` and
  `BUN_INSPECT`, so it can't be made to run someone else's code under its
  signature.
- The npm package runs on Bun when it's installed, and on Node.js 22 or later
  otherwise, terminal pane included.
