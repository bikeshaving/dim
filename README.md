# Dim

A vim clone written with [TermDOM](https://termdom.org).

```sh
bun install
bun src/main.ts [file]
bun test
bun run typecheck
```

Dim needs TermDOM 0.2.6 or later. Escape arrives as its own key there; in
0.2.5 it can merge with the key after it.

## Layout

- `src/editor.ts`: the editor. It knows nothing about terminals. Keys go in
  as vim names (`x`, `<Esc>`, `<C-r>`) through `feed()`, and files go
  through a `Host`, so tests drive it directly.
- `src/view.ts`: draws the editor into a TermDOM document and turns key
  events into vim names. The terminal's own cursor marks the cursor, as a
  block, bar, or underscore by mode.
- `src/tree.ts`: the file tree, also without a terminal.
- `src/diff.ts`: the line diff behind the change marks.
- `src/git.ts`: runs git for the host: staged text, status, staging, blame,
  and search.
- `src/syntax.ts`: syntax highlighting with [Lezer](https://lezer.codemirror.net),
  CodeMirror's parser. It reparses only what changed.
- `src/main.ts`: reads the file, opens the alternate screen, and quits.

The view draws each row as one text node. Syntax colors, search matches,
the visual selection, and the tree's colors are all ranges in the CSS Custom
Highlight API, styled with `::highlight()`. Each row stays with its line, so
scrolling moves rows instead of rebuilding them. `<C-l>` rebuilds them all.

The editor's own fields hold the current pane: its cursor and scroll, and its
file's text and undo. The other panes are saved as plain records, and panes on
the same file point at one record for the file. `editor.withWindow(id, fn)`
swaps a pane in, runs `fn`, and swaps back, which is how the view draws every
pane with the same code.

Undo uses Revise's `Edit` and `EditHistory`. Each key that changes the text
records an `Edit` in `editor.editLog`, and the edits of one vim change (a
command, or a whole insert) compose into one undo step.
`replay(editor.initialText, editor.editLog)` rebuilds the text from the log.

## What works

- Normal, insert, replace, visual, and visual line modes, with counts.
- Motions: `h j k l w b e ge W B E gE 0 ^ $ g_ | f F t T ; , gg G H M L { } %
  n N * #`, and jumps to marks with `'` and `` ` ``.
- Operators `d c y > < g~ gu gU` with any motion or text object
  (`iw aw iW aW i" a" i' a' i( a( i{ a{ i[ a[ i< a< ip ap`).
- `x X D C s S Y p P J gJ r ~ u <C-r> . <C-a> <C-x> & o O i a I A gI R`.
- Registers (`"a`–`"z`, appending with capitals, `"0`–`"9`, `"-`, `"_`, and
  `"+` copying to the system clipboard), marks, and macros (`q`, `@`, `@@`).
- Every yank also goes to the system clipboard, like vim's
  `clipboard=unnamedplus`. Deletes don't, so `x` and `dd` leave it alone.
  `:set clipboard=` turns this off. The copy travels over OSC 52, so it
  works over SSH and in tmux with `set-clipboard on`.
- Search with `/` and `?`, using vim's pattern syntax, highlighted.
- `:w :q :wq :x :qa :wqa :e :sp :vs :new :vnew :on :clo :set :s :d :y :j :> :< :pu :u :red :noh`, line ranges
  (`%`, `.`, `$`, `'a`, `'<,'>`, `+N`), and command history.
- Tabs: tabs show 2 columns wide (`:set ts=8` for vim's width). Dim matches each file's indentation when it opens (tabs, or 2 or 4
  spaces), and Backspace removes a whole indent step of spaces. `:retab`
  converts between tabs and spaces, and `:set list` shows tabs and trailing
  spaces.
- Scrolling (`<C-d> <C-u> <C-f> <C-b> <C-e> <C-y> zz zt zb`), the wheel, and
  paste.
- The mouse works like vim's `mouse=a`: click to move, drag to select, and
  double-click or triple-click to select a word or a line.
- Syntax highlighting for JavaScript, TypeScript, JSX, CSS, HTML, JSON,
  Markdown, and Python, found by file extension or `#!` line. `:syntax off`
  turns it off and `:set ft=python` picks a language.

## Finding files

The file tree has a box at the top. `/` in the tree, or `<C-p>` anywhere,
puts you in it, opening the tree if it was closed. `:files [text]` does the
same search from the command line and leaves you in the results.
It searches your project's files, using git's list when there is one, and
your file stays in view the whole time. Capital letters in what you type
match exactly.

As you type, the tree shows only the matching files, under their folders,
and sorts itself: the folder holding the best match moves to the top, and
so on down, so the best match is always first and the cursor starts on it.
Matched letters are highlighted. Folders with only one folder inside show
as one row, like `lib/deep/`.

Words separated by spaces each have to match, in any order and without
sharing letters, so `editor src` finds `src/editor.ts`. Each word matches
where it fits best: at the start of words, in a run, and in the file name
rather than its folders. Files you opened recently come first, and the file
you're in comes last.

In the search box, `<C-n>` and `<C-p>` or the arrows move between files,
Enter opens one, `<C-v>` opens it beside your file, and `<C-x>` below.
`<Tab>` moves into the results, where the tree's own keys work, and `/` or
`<Tab>` goes back to the box. `<C-l>` goes to your file and keeps the search, and
`<C-w>h` comes back. Esc puts the tree back as it was, and closes it if the
search opened it. After you open a file, the tree shows it in place.

Images show as pictures, in the preview and when you open them. Any key closes
one.

`<C-s>` or `:grep [text]` searches the text of every file as you type, with
`git grep` when there is a repository and by reading the files when there
isn't. The search is fuzzy: `fdtx` finds `foldText`, and the closest matches
come first. Start a word with `'` to match it exactly, as in fzf.

## Lists in the tree

Every list of places shows in the tree, in the same way: the search
results, references (`gr`), symbols (`gO`), errors (`g!`), open buffers
(`gb`), and changed files (`<C-g>s`). Each line sits under its file, and each
file under its folders, sorted so the best match is on top. The file you're
editing stays in view.

The box at the top of the tree holds the command that made the list, the
same text you would type on the command line: `/text` for files,
`:grep text`, `:refs` for the word under the cursor or `:refs name` for a
word in this file, `:symbols`, `:errors`, `:buffers`, and `:changes`. Text
after `:symbols`, `:errors`, `:buffers`, or `:changes` narrows the list.

A command leaves you in the list, where `j`, `k`, and Enter work. `/` or
`<Tab>` moves into the box, and all of it can be edited: change the text to
narrow the list as you type, or change the command and press Enter to run
it and show another list.

The keys are the same as for finding a file. Enter goes to the place,
`<C-v>` opens it beside your file, and `<C-x>` or `<C-s>` below. Lists of
lines stay open after you pick one, so `<C-w>h` takes you back to go through
the rest, and Esc closes them. Lists of files close once you open one.

## Panes

`:vsplit [file]` (or `<C-w>v`) splits the editing area side by side, and
`:split [file]` (or `<C-w>s`) splits it top and bottom. `:vnew`, `:new`,
and `<C-w>n` open an empty pane instead. Each pane has its own cursor and
scroll position. Two panes on the same file share its text and undo, so an
edit in one shows in the other.

`<C-w>h`, `j`, `k`, and `l` move to the pane in that direction, reaching the
tree on the left and the terminal below. `<C-w>w` and `<C-w>W` go through
every pane in order, `<C-w>p` goes back to the last one, and `<C-w>t` and
`<C-w>b` go to the first and last. A click moves to the pane under the
mouse, and the wheel scrolls the pane under the mouse.

`:q` and `<C-w>q` close the current pane, and quit Dim only when it's the
last one. `:close` and `<C-w>c` close a pane but never quit. `:only` and
`<C-w>o` close the other panes and the tree. A pane with unsaved changes
can close, because its file stays open as a buffer (see below). `:q!` closes
the pane and throws its changes away. `:qa` quits everything, and `:wqa` or
`:xa` saves every changed file first.

`<C-w>+` and `<C-w>-` make a pane taller or shorter, and `<C-w>>` and
`<C-w><` make it wider or narrower, by one line or column or by a count
(`5<C-w>>`). `<C-w>_` and `<C-w>|` make it as tall or as wide as it can be,
and `<C-w>=` makes every pane the same size again. `:resize 10` sets the
height, `:resize +3` and `:resize -3` change it, and `:vertical resize`
does the same for the width. You can also drag the border between two panes
or a pane's status line. As in vim, a split or a close makes the panes even
again.

## Buffers

Every file you open stays open as a buffer until you close it, even when no
pane shows it. Leaving a file with unsaved changes is fine: the changes wait
in its buffer, and Dim won't quit until you save or drop them. `:set
nohidden` brings back vim's old rule, where you can't leave a changed file.

`:ls` lists the buffers. `%` marks the one you're in, `#` the one you were in
before, `a` the ones a pane shows, `h` the hidden ones, and `+` the ones with
unsaved changes. `gb` lists them in the tree, most recent first.
`:b 2` or `:b name` goes to a buffer by number or by part of its name, and
`:bn` and `:bp` go to the next and previous one. `<C-^>` and `:e #` go back
to the last buffer, so pressing it again goes back and forth. In a file
name, `%` means the current file and `#` the last one, as in vim: `:e %`
reloads, `:e %:h/other.ts` opens a file in the same folder, and `:h`, `:t`,
`:r`, `:e`, and `:p` take the folder, the name, the name without its
extension, the extension, and the full path. A buffer
remembers where its cursor was. `:bd` closes a buffer and shows another one
in its panes. It won't close a buffer with unsaved changes unless you add
`!`.

## Tabs

A tab holds its own set of panes. `:tabnew [file]` or `:tabe file` opens
one, and `<C-w>T` moves the current pane into a new tab. `gt` and `gT` (or
`<C-PageDown>` and `<C-PageUp>`) go to the next and previous tab, and `3gt`
goes to the third. When there's more than one tab, a line at the top lists
them, with `+` on tabs with unsaved changes, and a click on a tab goes to
it. `:q` in a tab's last pane closes the tab, and so does `:tabclose`.
`:tabonly` closes the others, `:tabmove 0` moves the current tab first, and
`:tabs` lists every tab and its panes. Tabs share the buffers, the tree,
and the terminal.

## Git

Inside a git repository, the gutter marks lines that differ from what's
staged, as you type: a green bar for added or changed lines, and a red line
where lines were deleted. `]c` and `[c` go to the next and
previous change. The marks sit in the gutter, so they need line numbers on.
The branch shows at the bottom right.

`<C-g>` then:

- `p` shows deleted lines in place, in red above where they were, and hides
  them again.
- `a` stages that change alone.
- `r` undoes it in the buffer (`u` brings it back).
- `b` shows who last changed the line, and when.
- `s` lists the changed files in the tree.
- `<C-g>` shows the file name and position, which `<C-g>` alone does in vim.

`:diff` shows deleted lines in place too, and picks what the buffer is compared
with: `:diff` for what's staged, `:diff saved` for the last save, `:diff
opened` for the file as it was opened, and `:diff 5m` (or `30s`, `2h`) for
the buffer that long ago. The gutter, `]c` and `<C-g>r` follow the same
comparison, so `<C-g>r` on a change puts back what was there. `:diff off`
goes back to gutter marks against what's staged.

`:review [branch]` compares with where your branch left another one instead
of with what's staged, so the gutter, `]c`, `:diff`, the tree's marks, and
`:changes` all show what the branch changes: a pull request, as its reviewer
sees it. With no name it picks the remote's main branch. The bottom line
shows `main...yours` while it's on, staging is off, and `:review off` ends
it.

`:git args` runs any git command, such as `:git commit -m "Fix it"` or
`:git log --oneline`. Short output shows on the command line and long output
in a popup. `:git` alone shows a short status. `commit` needs `-m`, since
Dim doesn't open an editor for git.

## Selecting by syntax

`<M-o>` (Alt-o) selects the smallest piece of code around the cursor, and
pressing it again grows the selection to the next piece around that: a word, a
call, a block, a function. `<M-i>` steps back. Any visual mode command works on
the result, so `<M-o><M-o>d` deletes it.

## Context and the minimap

When you scroll into a function or block, the lines that opened it stay pinned
at the top of the pane, in faint text. Click one to go there. They take at
most three rows; when there are more, you see the outermost and the two
innermost, with `··· N more` after the outermost marking the ones left out. When it
has to shrink, the inner lines go first and the outermost goes last. A pinned
line lets go as its block's closing line reaches it, and the rows above it
stay as they are. In files
with syntax highlighting, the header takes the place of `scrolloff` at the
top: the cursor always keeps three rows above it, filled by the header or by
code, so it stays on the same row while you scroll up. `:set nosticky` turns
this off.

`:set minimap` shows the whole file beside the text as a small picture, with
the visible part shaded, the cursor line in yellow, and lines with errors in
red. Click or drag it to move.

## Key hints

Stop halfway through a command like `g`, `z`, `[`, `]`, `<C-w>`, or `<C-g>`,
and after a moment a box lists what can come next.

## Wrapping

Long lines wrap at word boundaries, and a word wider than the window breaks
wherever it has to. `gj` and `gk` move by screen row. `:set nowrap` keeps each
line on one row and scrolls sideways instead.

## Folds

Folds work like vim's. Dim folds by syntax, with every fold open when a file
opens, so `zc` works right away, even on the line that starts a function. Files
Dim can't parse fold by indent, and `:set fdm=indent` asks for that everywhere. `zc zo za` close, open, and toggle one level;
`zC zO zA` do every level; `zM` and `zR` close and open all; `zm` and `zr` go
one level at a time. `zv` shows the cursor's line, and `zn zN zi` turn folding
off and on. `zj zk [z ]z` move between folds. A closed fold shows its first line as usual,
and on the row below, the first non-empty line inside it followed by how many
more it hides, like `const step = 1; ··· 49 more lines`, in faint text. The cursor can stop
on that row and keeps its column there. `h`, `l`, `0`, and `^` move through
the indent before the text, and `l` past the indent, `zo`, or `i` opens the
fold on the line it shows. Closing a fold from inside it leaves the cursor on
that row, so the view doesn't move. `j` and `k` step over it, and `dd` and `yy` take the whole fold. A block's closing
line, like `}`, stays visible and belongs to that block, so `zc` there closes
the block itself. Syntax and indent folds that would hide only one line are
left out, since closing them saves no room.

`zf{motion}`, `zF`, visual `zf`, and `:{range}fold` make a fold by hand, and
`zd zD zE` remove them. Using any of these switches the file to
`:set foldmethod=manual`. `:set fdm=syntax` goes back. `:set foldlevel=N`,
`:foldopen`, and `:foldclose` work too.

## Language servers

Opening a file starts its language server, using the first of these Dim finds
in `node_modules/.bin` or on your `PATH`:

- JavaScript and TypeScript: the project's own `tsc --lsp` when it has
  TypeScript 7 or later, and `typescript-language-server` otherwise
- Python: `pyright-langserver`, `basedpyright-langserver`, or `pylsp`
- Rust: `rust-analyzer`
- Go: `gopls`
- C and C++: `clangd`
- Zig: `zls`

The keys take over vim commands that do a rougher version of the same thing,
or nothing at all:

- `gd` or `<C-]>` goes to the definition, `gD` to the declaration (or the
  definition, for servers that don't know declarations), `gy` to the type, and
  `gi` to the implementation. `<C-o>` and `<C-i>` go back and forward through
  your jumps, across files.
- `gr` or `:refs` lists every reference in the tree, each line under its file.
- `cr` renames the word under the cursor. It opens `:rename old` on the command
  line for you to change. Other files it changes stay open and unsaved, so
  `:wa` saves them and `u` in each undoes it.
- `ga` lists the fixes and other actions the server offers here, its
  preferred fix first.
- `gq{motion}`, `gqq`, and visual `gq` format those lines with the server.
  `:format` formats the whole file. In a file with no server, `gq` wraps the
  text at 79 columns, like vim.
- `K` shows the docs for the word under the cursor in a popup, with any error
  on that line. Any key closes it.
- `gO` lists the symbols in this file.
- Errors and warnings are underlined, with the line number colored and the
  message at the bottom when the cursor is on that line. `]d` and `[d` go to
  the next and previous one, and `g!` lists them all.

## Agent

`<C-q>` or `:agent {message}` asks a coding agent, over the Agent Client
Protocol. Dim runs `claude-agent-acp` from `node_modules/.bin` or your `PATH`,
or `npx -y @agentclientprotocol/claude-agent-acp` without it; set `DIM_AGENT`
to run another agent. The message goes with a link to the current file, and
from a visual selection, `:'<,'>Agent` sends the selected lines too.

The conversation shows in an `[Agent]` pane on the right, with a line for each
step the agent takes. The agent reads files through Dim, so it sees unsaved
changes, and its edits go into Dim's buffers, saved, so `u` undoes them. When
it asks permission, Dim lists the choices in the sidebar; closing the list
refuses. `:agentstop` stops it.

## Terminal

`<C-t>` opens your shell in a panel below the file, and `:term [command]`
runs a command there instead, such as `:term npm test`. It's a real terminal,
from TermDOM's `<embed type="application/x-pty">`, so full-screen programs
like `vim` and `top` work, along with the mouse and scrollback.

Every key goes to the program except `<C-w>`, which works like it does in
vim's terminal: `<C-w>k` goes up to the file, `<C-w>j` comes back down,
`<C-w>w` and `<C-w>p` move between panes, `<C-w>:` opens Dim's command line,
`<C-w>.` sends a Ctrl-W to the program, and `<C-w>q` closes the terminal.
The panel sits below every pane, and `<C-w>s`, `<C-w>v`, and the other pane
keys work from it. Drag the status line just above it to make it taller or
shorter. From inside it, `<C-w>+`, `<C-w>-`, `<C-w>_`, and `:resize` change
its height, and `<C-w>=` puts it back to 40% of the screen.
`<C-t>` in the file hides and shows the panel without stopping the
program. When the program ends, its last screen stays until you press a key.

## File tree

`<C-n>` shows and hides it. `dim somedir`, `:e somedir`, or `:tree` opens
it. `:treetoggle`, `:treefocus`, `:treeclose`, `:treefind` (show the current
file), `:treecwd`, and `:treerefresh` work too. `<C-w>w` (or `h`, `l`, `p`) moves between the tree
and the panes.

In the tree: `o` or Enter opens a file or folder, `go` opens a file but stays
in the tree, `s` opens a file in a new pane beside the current one and `i`
opens it below (`gs` and `gi` stay in the tree), `O` opens a folder and every folder in it, `x` closes the parent
folder, `X` closes every folder below. `p` goes to the parent, `P` to the
root, `K` and `J` to the first and last sibling. `C` makes a folder the root,
`u` moves the root up (`U` keeps the old root open), `r` and `R` refresh.
`I` shows dotfiles, `F` hides files, `A` widens the tree, `?` shows help, and
`q` or `<C-n>` closes it. Double-click opens; a click on a folder's arrow toggles it.
Drag the border to resize the sidebar.

`/` searches for a file (see "Finding files"). `n` and `N` repeat the
file's last search in the tree's names, `*` and `#` find the next row with
the same name, and counts work as usual.

Files and folders with uncommitted changes are colored: new ones green,
changed ones yellow. Each file shows its number of lines, faint, at the right edge of the
tree. Binary files and files over 4 MB show none.

## Not yet

- Blockwise visual mode (`<C-v>`).
- `d/pattern` and other searches after an operator.
- The tree's file menu (`m`: add, move, delete) and `cd`.
- Code inside HTML `<script>` and `<style>` isn't highlighted.
- Completion and a config file.
- Marks don't move when lines are added or removed above them.
