# Dim

A batteries-included vim clone written with [TermDOM](https://termdom.org).

Dim works the way vim does, and comes with what most people add to vim
themselves: a file tree and finder, language servers, git diffs and branch
reviews, GitHub pull requests, a terminal, a coding agent, and syntax
highlighting for some 170 languages. It runs in any terminal, in tmux and
over SSH.

![Finding a file, reading a function's docs, going to its definition,
listing its references, and renaming it across files](demos/hero.gif)

Dim is in beta. APIs and interfaces are subject to change.

## Installing

```sh
brew install bikeshaving/tap/dim
# or
npm install -g @b9g/dim
```

Homebrew installs a single program for macOS and Linux, on Apple silicon,
Intel, and ARM, that needs nothing else installed. The npm package is
JavaScript: it runs on [Bun](https://bun.sh) when Bun is installed, and on
Node.js 22 or later otherwise.

On Debian and Ubuntu, the same program comes from the
[Bike Shaving apt repository](https://apt.bikeshaving.org), signed, and
`apt upgrade` keeps it current. Add the repository as that page says, then:

```sh
sudo apt install dim
```

## Contents

- [Vim, as you know it](#vim-as-you-know-it)
- Finding your way: [finding files](#finding-files), [lists in the
  tree](#lists-in-the-tree), [the file tree](#file-tree), [panes](#panes),
  [buffers](#buffers), [tabs](#tabs)
- Reading code: [folds](#folds), [wrapping](#wrapping), [context and the
  minimap](#context-and-the-minimap), [selecting by
  syntax](#selecting-by-syntax), [key hints](#key-hints), [images in
  Markdown](#images-in-markdown)
- Tools: [language servers](#language-servers), [completion](#completion),
  [checking with a compiler or linter](#checking-with-a-compiler-or-linter),
  [git](#git), [GitHub](#github), [the terminal](#terminal), [shell
  commands](#shell-commands), [the agent](#agent)
- Making it yours: [config and mappings](#config-and-mappings),
  [plugins](#plugins)
- [Working on Dim](#working-on-dim) and what's [not yet](#not-yet) there

## Vim, as you know it

### Modes and motions

- Normal, insert, replace, visual, visual line, and visual block (`<C-v>`)
  modes, all with counts.
- Motions: `h j k l w b e ge W B E gE 0 ^ $ g_ | f F t T ; , gg G H M L { }
  % n N * # g* g# ( ) [[ ]] [( [{ ]) ]} [m ]m [M ]M g0 g^ g$ gm gM go`, and
  `'` and `` ` `` to marks.
- Scrolling: `<C-d> <C-u> <C-f> <C-b> <C-e> <C-y> zz zt zb`.
- The mouse, as with vim's `mouse=a`: click to move, drag to select,
  double-click or triple-click for a word or a line, and the wheel to
  scroll.

### Changing text

- Operators: `d c y > < = ! g~ gu gU g? gq gw gc`, with a motion, a text
  object, or a search: `d/word<CR>` deletes up to the next `word`.
- Text objects: `iw aw iW aW is as ip ap it at`, the quotes and brackets
  (`i" a' i( a{ i[ a<` and the rest), and three of Dim's own: `ia aa` for an
  argument, `ii ai` for the lines at this indent, and `ae` for the whole
  file.
- `x X D C s S Y p P gp gP ]p [p J gJ r ~ u <C-r> . <C-a> <C-x> & g& o O i a
  I A gI R`.
- `=` lines text up under the brackets left open above it, and `!` filters
  lines through a shell command.
- `gn` selects the next match of the last search, so `cgn` then `.` changes
  one match after another.
- In visual block mode, `I` and `A` type on every line, `c` changes every
  line, `$` reaches each line's end, and a yanked block pastes as a block.
- In insert mode: `<C-w> <C-u> <C-t> <C-d> <C-r>`, `<C-o>` for one normal
  command, `<C-v>` for the next key as it is, and `<C-e>` and `<C-y>` for
  the character below or above. A line ending in an open bracket indents the
  next, and a closing bracket lines up with the line that opened it.
- In insert mode a backslash and a name, then `<Tab>`, is the symbol of that
  name, as Lean's editors have them: `\to` is `→`, `\lam` is `λ`, `\N` is
  `ℕ`, and `\<>` is `⟨⟩` with the cursor between. Part of a name stands for
  the shortest name beginning so. Until the key, a backslash is only a
  backslash, and after anything else `<Tab>` is a tab. `<C-]>` does the
  same, and also puts an `:iabbrev` abbreviation's text in place of it.

### Built in, where vim needs plugins

- Surround: `ysiw)` wraps a word in brackets, `yss"` a line in quotes,
  `cs"'` changes the pair around the cursor, `ds(` removes it, and `S` in
  visual mode wraps the selection. `(` pads with spaces and `)` doesn't; `t`
  or `<` asks for a tag (`ysiw<em>`).
- Comments: `gcc`, `gc{motion}`, and visual `gc` comment lines out and back
  in, in the file's own comment style.
- `gf` opens the file under the cursor (`name:12` included) and `gx` the
  link under it. `g;` and `g,` go to the places that changed, and `]<Space>`
  and `[<Space>` add a blank line below or above.
- Keyboards without Latin letters: with a Russian, Ukrainian, Greek,
  Hebrew, Arabic, Persian, Georgian, or Korean layout, keys in normal and
  visual mode are the keys in their places on a US keyboard, so `о` moves
  down as `j` does. What you type as text, and the character after `f`, `t`,
  and `r`, stay as they are.

### Registers, marks, macros, and the clipboard

- Registers `"a`–`"z` (capitals append), `"0`–`"9`, `"-`, `"_`, `"+` for the
  system clipboard, and `"% "# ": "/ ".`.
- Marks stay on their text as it's edited around them, and capital marks
  name a file.
- Macros: `q`, `@`, `@@`, and `Q`.
- Every yank also goes to the system clipboard, like vim's
  `clipboard=unnamedplus`, but deletes don't, so `x` and `dd` leave it
  alone. `p` puts whatever another program copied last, until Dim yanks or
  deletes something of its own. `:set clipboard=` turns both off, leaving
  `"+`. Copying goes over OSC 52, so it works over SSH and in tmux with
  `set-clipboard on`; reading needs `pbpaste`, `wl-paste`, or `xclip` on the
  machine Dim runs on.
- Pasting from the terminal (Cmd-V) replaces a selection, goes in at the
  cursor in insert mode, and after it otherwise, as `p` does.

### Search and replace

- `/` and `?` with vim's pattern syntax (`\v`, `\zs`, `\ze`, `\{n,m}`, `\@=`
  and its kin), highlighted, and shown as you type.
- `:s` takes `g i I c n e`, and `c` asks at each match (`y n a q l`). `\u \U
  \l \L \e` in the replacement change case.
- `:cnext`, `:cprev`, `:cc`, `:copen`, `:clist`, `]q`, and `[q` step through
  the list in the tree, whatever made it. `:cdo` runs a command at every
  place in it, and `:cfdo` once in every file: `:grep old`, then `:cfdo
  %s/old/new/g | update`.

### Ex commands

- `:w :q :wq :x :qa :wqa :wa :e :sav :f :sp :vs :new :vnew :ene :on :clo
  :set :s :d :y :j :> :< :pu :u :red :noh :g :v :sort :m :t :normal :r :reg
  :marks :delm :k :jumps :pwd :cd :so :ce :le :ri :p :nu :l :z := :find :mes
  :his :echo :a :i :c :undoj :windo :bufdo :tabdo`.
- Ranges (`%`, `*`, `.`, `$`, `'a`, `'<,'>`, `+N`, `/pattern/`), `|` between
  commands, command history, and `<Tab>` to finish a command, file, option,
  or buffer name.
- `:sort` takes `n x i u`, `!` to reverse, and a pattern: lines sort by what
  follows its match, or with `r` by the match itself.
- `:a`, `:i`, and `:c` open a line to type on, and Esc ends the text. Among
  other commands, one to a line, they take the lines after them as their
  text, up to a line that's only a dot.
- `:earlier 5m` and `:later 30s` move the text through its own history by
  the clock; without a unit they count undo steps.
- What needs Vimscript says so: `\=` in `:s`, `:echo` of anything but quoted
  text, `:execute`, `:if`, and the rest.

### Indentation

Dim matches each file's indentation when it opens (tabs, or 2 or 4 spaces),
and Backspace removes a whole indent step of spaces. Tabs show 2 columns
wide; `:set ts=8` gives vim's width. `:retab` converts between tabs and
spaces, and `:set list` shows tabs and trailing spaces.

### Syntax highlighting

Some 170 languages are highlighted, found by file name, extension, or `#!`
line: from JavaScript, TypeScript, Python, Rust, Go, C, and shell to Zig,
Nix, Terraform, Typst, Verilog, and Handlebars. One small set of rules
colours them all, by what each piece of code is: keywords are bold, and
comments, strings, types, and the names of functions where they're defined
have a colour each, taken from Neovim's default scheme. Scripts and styles
in HTML, and fenced code in Markdown, are highlighted as what they are.
`:syntax off` turns it off, and `:set ft=python` picks a language.

### Starting Dim

`dim file`, `dim +12 file`, `dim +/pattern file`, `dim file:12`, `dim -c
command file`, `dim -R` (read-only) and `dim -M` (can't be changed) work as
in vim, and several files open as buffers. An option Dim doesn't know, or
`-c` with no command, is an error that shows the usage, not a file to open;
after `--` everything is a file. `dim somedir` opens the file
tree. Quitting with files open prints `dim --resume <id>`, which opens the
session again as it was; see [config and mappings](#config-and-mappings).

## Finding files

The file tree has a box at the top. `/` in the tree, or `<C-p>` anywhere,
puts you in it, opening the tree if it was closed. `:files [text]` does the
same search from the command line and leaves you in the results. It searches
your project's files, using git's list when there is one, and your file
stays in view the whole time. Capital letters in what you type match
exactly.

As you type, the tree shows only the matching files, under their folders,
and sorts itself: the folder holding the best match moves to the top, and so
on down, so the best match is always first and the cursor starts on it.
Matched letters are highlighted. Folders with only one folder inside show as
one row, like `lib/deep/`.

Words separated by spaces each have to match, in any order and without
sharing letters, so `editor src` finds `src/editor.ts`. Each word matches
where it fits best: at the start of words, in a run, and in the file name
rather than its folders. Files you opened recently come first, and the file
you're in comes last.

In the search box, `<C-n>` and `<C-p>` or the arrows move between files,
Enter opens one, `<C-v>` opens it beside your file, and `<C-x>` below. Esc
or `<Tab>` leaves the box for the results, as Esc leaves insert mode: what
was found stays, the tree's own keys move through it, and `/` goes back to
the box. A second Esc puts the tree back as it was, and closes it if the
search opened it. `<C-l>` goes to your file and keeps the search, and
`<C-w>h` comes back. After you open a file, the tree shows it in place.
A list with files outside the folder the tree shows, such as a `:grep`
from the project or a review, moves the tree up to Dim's directory, so
none of them is left out.

`:deps [file]` shows what a JavaScript or TypeScript file imports, and
`:dependents [file]` shows the files that import it; with no file, they ask
about the one you're editing. Each file opens (`o` or Enter) to the names
that cross the import, with a count of their uses, and then to the files one
step further on. A name opens to the lines that use it, and Enter on a line
goes there. `go`, `s`, and `i` open a file's row as a file. A file that
leads back to one above it is marked `(cycle)` and goes no further. Packages
and anything not found among your files show by the name they're imported
by. Uses are found by name, so a local variable that shadows an import
counts too.

Images show as pictures, in the preview and when you open them. Any key
closes one.

`<C-s>` or `:grep [text]` searches the text of every file as you type, with
`git grep` when there is a repository and by reading the files when there
isn't. It finds the text as you typed it, spaces and all, in either case
unless you type a capital.

## Lists in the tree

Every list of places shows in the tree, in the same way: the search results,
references (`gr`), symbols (`gO`), errors (`g!`), open buffers (`gb`), and
changed files (`:changes`). Each line sits under its file, and each file
under its folders, sorted so the best match is on top. The file you're
editing stays in view.

The box at the top of the tree only narrows what's shown. `/` moves into
it, and what you type there filters the list as you type, by the text of a
line or the name of its file, and finds the files the list leaves out
by their paths too, as a review's unmodified ones. `:grep text` lists the
lines that hold the text, and the box narrows those; `:grep` with nothing
after it, and the file finder, search for what's typed in the box as you
type it. Enter leaves the box for the list, on the best match, and Enter
there opens it; in the file finder Enter opens the best match. Backspace
stops at the start of the box,
and Esc or `<Tab>` leaves it for the list, as `<Tab>` in the list goes to it. Commands are typed in one place,
the command line: `:grep text`, `:refs` for the word under the cursor or
`:refs name` for a word in this file, `:symbols`, `:errors`, `:buffers`, and
`:changes`. Text after `:symbols`, `:errors`, `:buffers`, or `:changes`
starts the list narrowed by it. The line under the list says what the list
is, and how many of its rows show.

A command leaves you in the list, where `j`, `k`, and Enter work. Enter goes
to the place, `<C-v>` opens it beside your file, and `<C-x>` or `<C-s>`
below. Lists of lines stay open after you pick one, so `<C-w>h` takes you
back to go through the rest. Lists of files close once you open one.

The tree remembers the commands of the lists of lines it has shown, the
last ten. `:colder` goes to the list before by running its command again,
so it's found as things are now, and from the first of them to the tree
itself; `:cnewer` goes forward again, and either takes a count. Esc or `q`
in a list ends it and leaves the tree, and `:cnewer` makes it again. Hiding the tree with
`<C-n>` ends nothing: the list is there when it shows again. A review ends
with `q` in its list.

## File tree

`<C-n>` shows and hides it. `dim somedir`, `:e somedir`, or `:tree` opens
it. `:treetoggle`, `:treefocus`, `:treeclose`, `:treefind` (show the current
file), `:treecwd`, and `:treerefresh` work too. `<C-w>w` (or `h`, `l`, `p`)
moves between the tree and the panes.

The tree's rows are a buffer's lines, so the keys that move the cursor,
count, scroll and search are the editor's: `5j`, `gg`, `G`, `<C-d>`, `}`,
`n`. Rows are selected as text is (`v`, `V`), and nothing typed there
changes them. Enter on a selection opens every file in it, each in a tab of
its own, and leaves you on the first. An open folder is a fold over what's
in it, as a branch is in the log. Enter opens a folder or shuts it, `l`
opens it, and `h` shuts the folder the cursor is in. The fold keys do the
same: `zo`, `zc`, `za`, `zO` for a folder and all below it, `zM` for every
folder shut. A folder is read when it's opened, so one that's shut has
nothing under it to find. In a list (`:grep`, `:refs`) each file is a fold
over the places found in it, and each folder over its files, shut and opened
by the same keys; Enter on a file's row still opens the file.

Besides those: `o` or Enter opens a file or folder, `go` opens a file but
stays in the tree, `s` opens a file in a new pane beside the current one and
`i` opens it below (`gs` and `gi` stay in the tree), `t` opens it in a tab
of its own (`T` stays in the tree and the tab you're in; `gt` and `gT`
change tab from the tree too), `O` opens a folder and every folder in it,
`x` closes the parent folder, `X` closes every folder below. `p` goes to the
parent, `P` to the root, `K` and `J` to the first and last sibling. `C`
makes a folder the root, `u` or `-` moves the root up (`U` keeps the old
root open), `r` and `R` refresh. `I` shows dotfiles, `F` hides files, `A` widens
the tree, `?` shows help, and `q` or `<C-n>` closes it. Double-click opens;
a click on a folder's arrow toggles it. Drag the border to resize the
sidebar.

`/` searches for a file (see "Finding files"). `n` and `N` repeat the file's
last search in the tree's rows, and `*` and `#` find the next row with the
same name.

`m` shows what can be done to the row's file or folder, as NERDTree's menu
does: `a` adds a file beside it (a name ending in `/` makes a folder), `m`
moves or renames it, `c` copies it, and `d` deletes it. Adding, moving and
copying ask on the command line with the path filled in, to change and
confirm with Enter; deleting, or writing over a file, asks y or n. Esc
leaves any of them. `dd` deletes too. On a selection, `d` and `m` take
every file and folder selected, and several are moved or copied into a
folder. `:treeadd`, `:treemove`, `:treecopy`, and `:treedelete` do the same
from the command line, and `:treemove!` and `:treecopy!` write over what's
there.

`:treeundo` takes back the last of these changes and `:treeredo` makes it
again. Nothing is deleted outright: a file that's
deleted or written over is moved to `~/.local/state/dim/trash`, where it
stays for a week. `y` copies the paths of the rows it's given (`yy`, `yj`,
or a selection), one to a line. `cd` makes the row's folder the working
directory.

Files and folders with uncommitted changes are colored: new ones green,
changed ones yellow. The tree is read again every few seconds, so what
another program adds, removes or changes shows without a key. Each file shows its number of lines, faint, at the
right edge of the tree. Binary files and files over 4 MB show none.

## Panes

`:vsplit [file]` (or `<C-w>v`) splits the editing area side by side, and
`:split [file]` (or `<C-w>s`) splits it top and bottom. `:vnew`, `:new`, and
`<C-w>n` open an empty pane instead. Each pane has its own cursor and scroll
position. Two panes on the same file share its text and undo, so an edit in
one shows in the other.

`<C-w>h`, `j`, `k`, and `l` move to the pane in that direction, reaching the
tree on the left and the terminal below. `<C-w>w` and `<C-w>W` go through
every pane in order, `<C-w>p` goes back to the last one, and `<C-w>t` and
`<C-w>b` go to the first and last. A click moves to the pane under the
mouse, and the wheel scrolls the pane under the mouse.

`:q` and `<C-w>q` close the current pane, and quit Dim only when it's the
last one. `:close` and `<C-w>c` close a pane but never quit. `:only` and
`<C-w>o` close the other panes and the tree. A pane with unsaved changes can
close, because its file stays open as a buffer (see below). `:q!` closes the
pane and throws its changes away. `:qa` quits everything, and `:wqa` or
`:xa` saves every changed file first.

`<C-w>+` and `<C-w>-` make a pane taller or shorter, and `<C-w>>` and
`<C-w><` make it wider or narrower, by one line or column or by a count
(`5<C-w>>`). `<C-w>_` and `<C-w>|` make it as tall or as wide as it can be,
and `<C-w>=` makes every pane the same size again. `:resize 10` sets the
height, `:resize +3` and `:resize -3` change it, and `:vertical resize` does
the same for the width. You can also drag the border between two panes or
the line at the top of the lower one. As in vim, a split or a close makes
the panes even again.

Every pane has a line across its top, where vim has one at the bottom of
some: the file's name, `[+]` if it's changed, the branch, and where the
cursor is and how far down. The line at the bottom of the screen is left for
what you type and what Dim has to say.

## Buffers

Every file you open stays open as a buffer until you close it, even when no
pane shows it. Leaving a file with unsaved changes is fine: the changes wait
in its buffer, and Dim won't quit until you save or drop them. `:set
nohidden` brings back vim's old rule, where you can't leave a changed file.

`:ls` lists the buffers. `%` marks the one you're in, `#` the one you were
in before, `a` the ones a pane shows, `h` the hidden ones, and `+` the ones
with unsaved changes. `gb` lists them in the tree, most recent first. `:b 2`
or `:b name` goes to a buffer by number or by part of its name, and `:bn`
and `:bp` go to the next and previous one. `<C-^>` and `:e #` go back to the
last buffer, so pressing it again goes back and forth. In a file name, `%`
means the current file and `#` the last one, as in vim: `:e %` reloads, `:e
%:h/other.ts` opens a file in the same folder, and `:h`, `:t`, `:r`, `:e`,
and `:p` take the folder, the name, the name without its extension, the
extension, and the full path. A buffer remembers where its cursor was. `:bd`
closes a buffer and shows another one in its panes. It won't close a buffer
with unsaved changes unless you add `!`.

## Tabs

A tab holds its own set of panes. `:tabnew [file]` or `:tabe file` opens
one, and `<C-w>T` moves the current pane into a new tab. `gt` and `gT` (or
`<C-PageDown>` and `<C-PageUp>`) go to the next and previous tab, and `3gt`
goes to the third. When there's more than one tab, a line at the top lists
them, with `+` on tabs with unsaved changes, and a click on a tab goes to
it. In a tab with one pane that line is the file's line too: the current tab
shows the file's path, and the branch and position are at the right. `:q` in
a tab's last pane closes the tab, and so does `:tabclose`. `:tabonly` closes
the others, `:tabmove 0` moves the current tab first, and `:tabs` lists
every tab and its panes. Tabs share the buffers, the tree, and the terminal.

## Folds

Folds work like vim's. Dim folds by syntax, with every fold open when a file
opens, so `zc` works right away, even on the line that starts a function.
Files Dim can't parse fold by indent, and `:set fdm=indent` asks for that
everywhere. `zc zo za` close, open, and toggle one level; `zC zO zA` do
every level; `zM` and `zR` close and open all; `zm` and `zr` go one level at
a time. `zv` shows the cursor's line, and `zn zN zi` turn folding off and
on. `zj zk [z ]z` move between folds. A closed fold shows its first line as
usual, and on the row below, the first non-empty line inside it followed by
how many more it hides, like `const step = 1; ··· 49 more lines`, in faint
text with the count in violet, the colour for anything collapsed. The cursor
can stop on that row and keeps its column there. `h`, `l`, `0`, and `^` move
through the indent before the text, and `l` past the indent, `zo`, or `i`
opens the fold on the line it shows. Closing a fold from inside it leaves
the cursor on that row, so the view doesn't move. `j` and `k` step over it,
and `dd` and `yy` take the whole fold. A block's closing line, like `}`,
stays visible and belongs to that block, so `zc` there closes the block
itself. Syntax and indent folds that would hide only one line are left out,
since closing them saves no room.

`zf{motion}`, `zF`, visual `zf`, and `:{range}fold` make a fold by hand, and
`zd zD zE` remove them. Using any of these switches the file to `:set
foldmethod=manual`. `:set fdm=syntax` goes back. `:set foldlevel=N`,
`:foldopen`, and `:foldclose` work too.

## Wrapping

In code, long lines wrap at the window's edge, as Vim's do; `:set
linebreak` breaks them at blanks instead, and a word wider than the window
breaks wherever it has to. Writing (Markdown, text) breaks at blanks from the
start. `:set linebreak` and `:set nolinebreak` say for the file showing, and
for code opened after. The rows a line wraps onto start at its indent: in
code one indent further, so they don't look like lines of their own, and
in Markdown under a list item's text. `gj` and `gk` move by screen row. `:set nowrap` keeps
each line on one row and scrolls sideways instead.

## Context and the minimap

When you scroll into a function or block, the lines that opened it stay
pinned at the top of the pane, in faint text. Click one to go there. They
take at most three rows; when there are more, you see the outermost and the
two innermost, with `··· N more` after the outermost marking the ones left
out. When it has to shrink, the inner lines go first and the outermost goes
last. A pinned line lets go as its block's closing line reaches it, and the
rows above it stay as they are. In files with syntax highlighting, the
header takes the place of `scrolloff` at the top: the cursor always keeps
three rows above it, filled by the header or by code, so it stays on the
same row while you scroll up. `:set nosticky` turns this off.

`:set minimap` shows the whole file beside the text as a small picture, with
the visible part shaded, the cursor line in yellow, and lines with errors in
red. Click or drag it to move.

## Selecting by syntax

`<M-o>` (Alt-o) selects the smallest piece of code around the cursor, and
pressing it again grows the selection to the next piece around that: a word,
a call, a block, a function. `<M-i>` steps back. Any visual mode command
works on the result, so `<M-o><M-o>d` deletes it.

## Key hints

Stop halfway through a command like `g`, `z`, `[`, `]`, or `<C-w>`, and
after a moment a box lists what can come next.

## Images in Markdown

In a Markdown file, an image the text links, as `![alt](path)`, is shown
under the line that links it. The path is read from the file's folder, and
only files on this machine are shown: PNG, JPEG, GIF and BMP. An image is
about the size it is, made smaller to fit the window's width and a third of
its height. The cursor steps over it, and the text stays as it is. `:set
noimages` hides them. An image is read once, so one changed on disk shows as
it was until Dim restarts.

## Language servers

Opening a file starts its language server, using the first of these Dim
finds in `node_modules/.bin` or on your `PATH`:

- JavaScript and TypeScript: the project's own `tsc --lsp` when it has
  TypeScript 7 or later, and `typescript-language-server` otherwise
- Python: `pyright-langserver`, `basedpyright-langserver`, or `pylsp`
- Rust: `rust-analyzer`
- Go: `gopls`
- Lean: `lake serve`, or `lean --server` where there's no Lake
- C and C++: `clangd`
- Zig: `zls`

The keys take over vim commands that do a rougher version of the same thing,
or nothing at all:

- `gd` or `<C-]>` goes to the definition, `gD` to the declaration (or the
  definition, for servers that don't know declarations), `gy` to the type,
  and `gi` to the implementation. `<C-o>` and `<C-i>` go back and forward
  through your jumps, across files.
- `gr` or `:refs` lists every reference in the tree, each line under its
  file. Lines that only import the name are faint, and files that do nothing
  but import it come last.
- `cr` renames the word under the cursor. It opens `:rename old` on the
  command line for you to change. Other files it changes stay open and
  unsaved, so `:wa` saves them and `u` in each undoes it.
- `ga` lists the fixes and other actions the server offers here, its
  preferred fix first.
- `gq{motion}`, `gqq`, and visual `gq` format those lines with the server.
  `:format` formats the whole file. In a file with no server, `gq` wraps the
  text at 79 columns, like vim.
- `K` shows the docs for the word under the cursor in a popup, with any
  error on that line. Any key closes it.
- `gO` lists the symbols in this file.
- Errors and warnings are underlined, with the message at the bottom when
  the cursor is on that line. The line number isn't coloured for them: red
  and green there mean deleted and added, and the cursor's line number is
  bold. `]d` and `[d` go to
  the next and previous one, and `g!` lists them all. As the file changes,
  in Dim or outside it, an error moves with its text; one whose text is
  changed goes until the server says again.

## Completion

`<C-n>` and `<C-p>` in insert mode complete the word being typed from the
open buffers, nearest first, in a menu; press again for the next one.
`<C-x><C-o>` asks the language server instead, `<C-x><C-l>` completes whole
lines, and `<C-x><C-f>` file names. `<C-y>` keeps the choice, `<C-e>` goes
back to what you typed, and any other key carries on typing. `<C-s>` shows
what the call under the cursor takes.

## Checking with a compiler or linter

`:check bunx tsc --noEmit` runs a program and reads what it prints. Each
line that begins with a place, as `path:3:7: message` or `path(3,7):
message`, becomes a note on that line, shown as a language server's errors
are, and the tree lists them all. `:check` alone runs the last one again,
and `:check off` puts the notes away. `]d` and `[d` step through them.

## Git

Inside a git repository, the gutter marks lines that differ from what's
staged, as you type: a green bar for added lines, a yellow one for changed
lines, and a red line where lines were deleted. Green and red mean added and
deleted wherever they show; nothing else is coloured with them but errors.
`]c` and `[c` go to the next and previous change. A file git calls new has
no marks: every line of it is new, and the tree shows it green. The marks sit in the gutter, so they need
line numbers on. The branch shows on the line at the top of the pane.

- `:diff` shows deleted lines in place, in red above where they were, and
  folds away what hasn't changed, as Vim's diff mode does. `zR` opens the
  folds, and `zi` turns folding off and on.
- `:diffoff` turns all of it off: no deleted lines, and nothing folded. In
  a review that's the file as it is, with only the gutter saying what
  changed, and `:diff` brings the review's view back.
- `:stage` stages the change the cursor is on, alone.
- `:revert` undoes it in the buffer (`u` brings it back).
- `:blame` shows who last changed the line, and when.
- `:changes` lists the changed files in the tree.
- `:log` shows the log. Enter on a commit shows what it changed; on
  several selected with `V`, what they changed between them, as one.

`:diff` also picks what the buffer is compared with: `:diff` for what's
staged, `:diff saved` for the last save, `:diff opened` for the file as it
was opened, and `:diff 5m` (or `30s`, `2h`) for the buffer that long ago.
The gutter, `]c` and `:revert` follow the same comparison, so `:revert` on a
change puts back what was there. Against the last save or the file as
opened, `:revert` takes back the edits that made the change and nothing
else, so what was typed beside it since stays. Text typed and replaced in
the same place goes too, so the old text doesn't come back. `:diffoff`
goes back to gutter marks against what's staged.

`:diff branch` compares with the same file as another branch has it. If a
worktree has the branch out, as a coding agent's may, that's the file there
as it is now, written down or not; otherwise it's the branch's last commit.
Then, as in Vim, `:diffget` or `do` takes the change the cursor is on from
the other side, and `:diffput` or `dp` puts yours there: into the file in
the other worktree, which is written for whatever works there to see.
Against what's staged, `dp` stages the change, as `:stage` does. A file
open from another worktree is called by where it is in that worktree, and
that worktree's branch: `src/layout.ts [worktree perf/layout]`, or its
folder's name when it has no branch out.

`:show [commit]` shows what a commit changed. The pane shows what the commit
says of itself and the files it touched, and the tree lists those files,
each with how many lines it gained and lost.
Choosing one there, or `<CR>` or `gf` on the line of the pane that names it,
shows it as the commit left it, compared with the file as the commit found
it, with deleted lines in place and what didn't change folded away. The
status line says `commit 4986c12e`. These are copies to read, not your
files: nothing typed changes them, and the language server doesn't know
them. On one of them `%` is the file itself, so `:e %` opens your own copy
at the line you were reading. `q` on any of them closes the commit and goes
back to where you were. A file the commit deleted is named on the first page
and not listed. With no name it shows the commit you're on.

`:review [base..][branch]` starts a review of what a branch changes since it
left another one: a pull request, as its reviewer sees it. It's written as
`git log` takes it: `:review` is your branch, `:review feature` is
`feature`, and either is compared with the remote's main branch unless a
base is named, as `:review release..feature` or `:review release..`. The pane shows the branch's commits
(Enter on one shows it), and the tree lists the files the branch changed.

Choosing a file opens the file itself, which you can edit as always. While
the review lasts, every file is compared with where the branch left the
other one, not with what's staged: the gutter, `]c`, and the status line,
which says `feature since main` for a branch named `feature`. Deleted
lines show in place, and what hasn't changed is folded away, three lines left on each side of every change. A
tinted bar stands for each hidden stretch, with how many lines it hides and
the class and function the next change is in, like `⋯ 83 lines  class Folds
› closedAt(line: number)`. Enter, `zo` or `l` on a bar opens it, and `zR`
opens them all. Once opened, a stretch stays open: `zc` and `zM` don't fold
it again. `zU` or `:diff` does, for every stretch at once. `zJ` and
`zK` open part of a bar and leave the rest folded: `zJ` shows twenty more
lines below the lines above the bar, and `zK` twenty more above the lines
below it, or as many as a count says, as `200zJ` does. Off a bar, `zJ`
works on the next bar down and `zK` on the last one up. The code's own folds
still work among what's shown: `zc` folds the block the cursor is in.
Staging is off during a review.

The review lasts until you end it: `q` in its list, `q` on its log, or
`:review off`. Then every file is as it was before. Until then the review's
list stands in for the tree. Hiding the tree keeps the review, and the list
is there when the tree comes back. Another list, like `:grep`'s, borrows the
tree and gives it back to the review when it closes. `:review` again reads
the branch afresh.

Out of a review, `:diff` folds away what hasn't changed since what's
staged, and `:diffoff` shows every line again.

The main branch isn't assumed to be `origin/main`. It's the branch the
remote says is its main one, on the remote your branch follows or any other
there is; failing that a branch there called what `init.defaultBranch` says,
`main` or `master`; and with no remote, a local branch of one of those
names. A review with no base compares with the same branch.

`:worktrees`, or `:worktree` alone, lists the repository's worktrees in the pane: each one's branch,
where it is, and how many files it has changed that aren't committed, with
a `*` on the one Dim is in. Enter on one goes there, as `:cd` would, and
`:worktree branch` does the same from anywhere. `:worktree add branch` makes
a worktree for the branch beside the repository, named for both, and makes
the branch if there isn't one; `:worktree add branch path` puts it where
it's told. `dd` on a line fills in `:worktree remove` for it, to send with
Enter. Removing is never forced: a worktree with work that isn't committed,
or the one Dim is in, stays, and the branch stays either way.

`:changes` lists what every worktree has changed, not only this one: each
other worktree's files are under a folder of its own at the top of the
list, named for its directory, and its files are coloured in the tree as
this one's are.

Reviewing a branch that isn't the one in hand checks nothing out. If a worktree has the branch, as a coding agent's does, the
review is held there: Dim's directory is that worktree until the review
ends, and the files are the ones in it, to change as well as read. What's
listed is what the branch has changed so far, committed or not. If none
has, the pane tells of the branch, its commits and the files it changed, and
each file is a copy to read, as `:show` gives.

## GitHub

These use GitHub's own program, `gh`, and its login.

`:review 123`, or `:pr 123`, reviews pull request 123 against the branch it
asks to join, as `:review base..branch` would: in the worktree that has its branch, or
as copies to read. Nothing is checked out. `:pr` alone reviews this branch's
pull request, or, with a review in hand, goes back to its page. `:prs` lists
the open pull requests in the pane, each with its author, branch, and
whether it's a draft or approved, and `<CR>` on one does the same; `:prs
words` searches them.

The pull request's page shows in the pane: its title, who wants to merge
what into what, its description, and what's been said on it since. Its
review threads show under the lines they're on, and stay with those lines as
you edit; the status line shows its number.

`:comment` writes a comment on the line the cursor is on, in a page that
opens beside, or `:comment text` writes it there and then. On a line with a
thread it's a reply to that thread; over a selection, `:'<,'>comment`, it's
on all those lines; on the pull request's page it's what your review says of
itself. What you write shows under its line, marked "not sent", and
`:comment` on that line again opens it to change. Nothing leaves Dim until
`:pr submit` sends it all as one review, or `:pr submit approve` or `:pr
submit changes` with your verdict. If GitHub refuses it, nothing is sent and
what you wrote is kept.

`:threads` lists the review threads in the tree, and fetches them again;
`:threads all` includes resolved threads, and `:threads off` puts them away.

## Terminal

`<C-t>` opens your shell in a panel below the file, and `:term [command]`
runs a command there instead, such as `:term npm test`. It's a real
terminal, from TermDOM's `<embed type="application/x-pty">`, so full-screen
programs like `vim` and `top` work, along with the mouse and scrollback.

Every key goes to the program except `<C-w>`, which works like it does in
vim's terminal: `<C-w>k` goes up to the file, `<C-w>j` comes back down,
`<C-w>w` and `<C-w>p` move between panes, `<C-w>:` opens Dim's command line,
`<C-w>.` sends a Ctrl-W to the program, and `<C-w>q` closes the terminal.
The panel sits below every pane, and `<C-w>s`, `<C-w>v`, and the other pane
keys work from it. Drag the line at its top to make it taller or shorter.
From inside it, `<C-w>+`, `<C-w>-`, `<C-w>_`, and `:resize` change its
height, and `<C-w>=` puts it back to 40% of the screen. `<C-t>` in the file
hides and shows the panel without stopping the program. When the program
ends, its last screen stays until you press a key.

A `dim` typed in Dim's terminal starts on a page that says you're about to
put a Dim inside a Dim, in place of the files you named: `:q` goes back to
the one you're in, and `<Enter>` opens them anyway. Everything Dim runs has
`DIM` set to its process id, which is how it knows.

## Shell commands

`:!cmd` runs a shell command in the terminal pane. With a range, the lines
go through the command and what it prints replaces them: `:%!sort` sorts the
file, `:'<,'>!sort -u` sorts the selection and drops repeats, and `:%!jq .`
reformats JSON. If the command fails, the lines stay as they were. `:r !cmd`
puts a command's output under the cursor, and `:r file` does the same with a
file. `%` in a command stands for the current file's name; write `\%` for a
percent sign.

## Agent

`<C-q>` or `:agent {message}` asks a coding agent, over the Agent Client
Protocol. Dim runs `claude-agent-acp` from `node_modules/.bin` or your
`PATH`, or `npx -y @agentclientprotocol/claude-agent-acp` without it; set
`DIM_AGENT` to run another agent. The message goes with a link to the
current file, and from a visual selection, `:'<,'>Agent` sends the selected
lines too.

The conversation shows in an `[Agent]` pane on the right, with a line for
each step the agent takes. The agent reads files through Dim, so it sees
unsaved changes, and its edits go into Dim's buffers, saved, so `u` undoes
them. When it asks permission, Dim lists the choices in the sidebar; closing
the list refuses. `:agentstop` stops it.

The conversation is a buffer you can write in. Each turn ends with a `You`
heading; type under it, as many lines as you like, and Enter in normal mode
sends it. Sent from there, the message goes with a link to the file in the
pane you came from.

The agent can also drive Dim, where you can watch. It's given three tools:
`run` for ex commands, `keys` to type as you would, and `look` to see the
file, the cursor and the lines about it. They act in the pane beside the
conversation, on the live buffer: `:g/console\.log/d`, `:40,80m 12`, `:grep`
then `:cfdo`. Each change is a step of undo, and nothing is saved until the
agent says `:w`. Dim asks once whether to allow it, since driving Dim is
everything you can do in it, the shell included. The tools travel over the
same pipe as the conversation, to an agent that can call them there, as
`claude-agent-acp` can.

## Config and mappings

Dim runs `~/.config/dim/init` when it starts (or
`$XDG_CONFIG_HOME/dim/init`). It holds ex commands, one to a line, and a
line starting with `"` is a comment:

```
" two-space indents, and jk leaves insert mode
set shiftwidth=2
inoremap jk <Esc>
nnoremap <Space>w :w<CR>
```

`:nmap`, `:imap`, `:vmap`, and `:map` (normal and visual) turn keys into
other keys, and the `nore` forms (`:nnoremap`) do it without applying
mappings to the result. `:nunmap` and its kin remove one. A key that could
begin a longer mapping waits a second for the next key (`:set
timeoutlen=300` changes how long, in milliseconds; 0 waits forever).
`<leader>` is backslash until `:let mapleader = " "` says otherwise.

- `:command Name text` makes a command of your own; `<args>`, `<q-args>` and
  `<bang>` in the text stand for what it was given.
- `:autocmd Event pattern command` runs a command when something happens to
  a file whose name fits the pattern. The events are `BufRead`,
  `BufNewFile`, `BufEnter`, `BufWritePre`, `BufWritePost`, `FileType` and
  `InsertLeave`; `:autocmd!` forgets them all.
- `:iab teh the` fixes a word as you type it.
- `:source file` runs another file of commands.

Dim has no scripting language: `:let` sets only `mapleader`, and `:if`,
`:function`, Lua and plugins aren't there.

Options beyond vim's usual ones (`number`, `tabstop`, `wrap`, `ignorecase`,
and so on): `textwidth` breaks lines as you type and sets the width `gq` and
`gw` wrap to, `cursorline`, `colorcolumn` (marks text that reaches the
column), `splitright`, `splitbelow`, `wrapscan`, `incsearch`, and three of
Dim's own, all off to start with:

- `autopairs` closes brackets and quotes as you type them.
- `autocomplete` shows the completion menu while you type.
- `undofile` keeps each file's history when you write it, so undo,
  `:earlier`, and `:diff 2h` reach back before this run.

And one that's on: `animate` draws folds opening and shutting, and the view
jumping, over a moment, where they'd change in a blink. Only the picture
moves: a key pressed meanwhile acts on where things are going. Pressed
again before the view comes to rest, as a key held down repeats, it goes
straight there, so moving fast is never slowed by drawing the way; the
wheel scrolls as it's turned. `:set noanimate` turns it off.

Each buffer has two of its own, as in vim. `:set nomodifiable` (`noma`)
keeps it from being changed at all, marked `[-]`, and `:set readonly`
(`ro`) lets you edit but keeps `:w` from writing over the file without `!`,
marked `[RO]`. A file you can't write opens read-only, and `dim -R` opens
files read-only and `dim -M` so they can't be changed.

Dim remembers command and search history, recent files (`:oldfiles`),
capital marks, and where the cursor was in each file, in
`~/.local/state/dim` (or `$XDG_STATE_HOME/dim`).

It also keeps what you haven't saved, a second after you stop typing and
when it's killed or its terminal closes. The next time you open the file
the changes are back, and `u` goes back to the file as saved. `:e!` gives
them up, and so does quitting with `:q!`. If the file has changed on the
same lines since, Dim leaves it as it is and says so, and `:recover` puts
the changes back in its place.

Sessions can be put down and picked up again. Quitting prints how to come
back, `Resume this session with: dim --resume 1a2b3c4d`, and that opens it
as it was, in the folder it was in: its tabs and panes, each on its file
with the cursor where it was, and the other files that were open. `dim --resume` with no name picks up the last session in the
folder you're in, and a session resumed keeps its name. `:q` closing the
last file there is lets the session go: there's nothing to come back to. `<C-c>` twice in
Normal mode, with nothing to cancel, quits and keeps what you haven't
saved, to come back to: the first says what the second does, and any other
key in between, or two seconds going by, starts over.

A bug in Dim or a plugin that gets away from what catches it doesn't end
Dim: its first line is an error on the message line, with the rest of it
in `:messages`, and you go on editing. Only if even saying it fails does
Dim stop, keeping what you haven't saved, and write the error once the
terminal is the shell's again.

When a file changes on disk while it's open, Dim takes in the new text,
and `u` passes over it: undo and redo take back and make again only what
you did in Dim, around what came in. It comes in a stretch at a time, so your
cursor and marks stay on their text and what's on the screen doesn't move,
and what came in glows a moment. If you have unsaved changes on other lines,
yours stay and the file's come in around them. If both changed the same
lines, or lines next to each other, Dim leaves the buffer alone and says
so. Changes kept from a run that stopped are merged the same way.

`:follow` makes the window you're in follow whatever changes files outside
Dim, like a coding agent, a formatter, or git, as following someone does in
a shared editor: the folder Dim is in and every worktree of its repository
are watched, all but what git ignores, like a build's output. When a file
changes, it opens in that window, at the change, which glows as it comes
in; the first time a file changes, what's come in is all it has changed
since it was staged. It's the file itself, to read or change. The status
line says `[following]` while it is. Move and edit in it as you like: it
goes on following until `:followoff`, or until the window closes. While
you're typing, in Insert mode or on the command line, it waits rather than
take the window from under you. Rows of files that change glow in the tree too.

## Plugins

A plugin is a TypeScript or JavaScript file in `~/.config/dim/plugins`. Its
default export is a function that takes Dim and gives back what it adds:

```ts
export default (dim) => ({
	commands: {
		hello(arg) {
			dim.say(`Hello, ${arg || "world"}`);
		},
	},
	status: (buffer) => `${buffer.lines.length} lines`,
});
```

That is all a plugin can add:

- `commands`: ex commands by name. One can be `async`. A plugin can't take
  the name of a command Dim has.
- `keys`: normal-mode keys, written as in a mapping, such as `"<Space>d"`.
  They're tried before Dim's own, and one that changes the text repeats with
  `.`. One that returns `false` leaves the key to Dim.
- `selected`: keys for a selection, each given the first line selected and
  the last. One that returns `false` leaves the key to Dim.
- `motions`: keys that move the cursor, alone or after an operator. Each is
  given the buffer, where the cursor is and a count, and gives back a place.
- `rows(buffer)`: rows to draw above or below lines, which are no part of
  the text. Deleted lines in `:diff` are drawn this way, and so are review
  threads.
- `folds(buffer)`: stretches of lines to fold away, beside the folds the
  code's shape gives. A review folds what hasn't changed this way.
- `signs(buffer)` and `marks(buffer)`: what the gutter shows beside lines,
  and parts of lines to show as a syntax group.
- `status(buffer)`: a word or two for the status line.
- `name(buffer)`: what the status line calls the buffer, in place of its
  path.
- `notes()`: things to say about places in files, as a compiler would. They
  show as a language server's errors and warnings do, and `:errors` lists
  them.
- `complete(buffer, at, typed)`: words to offer for what's being typed,
  beside a language server's. It can be `async`.
- `file(path)`: whether a file's name shows in the tree as new or changed.
- `changed(buffer, edit)`, `opened(buffer)`, `saved(buffer)`: what happened
  to a buffer. A change comes as the edit that made it.
- `refresh()`: what's outside Dim may have changed.

Everything under [Git](#git) is a plugin made of these, and so is `:check`.

Dim asks for rows, signs, marks and status again only after the text
changes, a command or key of a plugin's finishes, or the plugin calls
`dim.redraw()`. So a plugin keeps what it knows as plain data, on
`buffer.data` or `dim.data`, and answers from there; both are its own.
`buffer.anchor(line)` gives a line that stays
with its text as the buffer changes, and `buffer.since(version)` gives every
change since then as one edit.

`dim` also has `run(command)`, `say`, `fail`, `show(text)` for a popup,
`cursor()` and `go(place)`, `page(name, text)` for showing text in the pane
as a buffer with a name and no file, which only the plugin can change,
`list(command, places)` for the tree, `pick(title, choices)` for a menu, and
`exec(program, args)` for running something without holding Dim up.
`src/plugin.ts` has the types, and `src/plugins/check.ts` is the shortest
plugin to read. A plugin runs inside Dim with everything Dim can do, so only
install ones you'd run as programs. One that throws says so and is left out,
and so is one that takes more than two seconds to answer or hear of a
change, as one stuck in a loop would (`:set redrawtime=5000` changes how
long, in milliseconds; 0 waits forever). A command or key isn't stopped,
since one stopped halfway would leave the text half changed.

The plugin interface is new, and may change before Dim 1.0.

## Files changed by something else

Dim checks its open files once a second. When one changes on disk and the
buffer has nothing unsaved, the buffer takes the new text, which `u`
doesn't take back. With unsaved changes on other lines the file's come in
around yours; on the same lines it leaves the buffer alone and says so.

## Working on Dim

See [CONTRIBUTING.md](CONTRIBUTING.md): building, testing, how the code
is laid out, and releasing.

## Not yet

- Vimscript and Lua.
- Spell checking, digraphs, tags files, and the command-line window (`q:`).
- `U`, `<C-z>`, and `:mksession`.
- Imports added by a completion, snippets, and inlay hints.
- Multiple cursors.
