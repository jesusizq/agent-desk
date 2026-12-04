# Board

One board per project: the cards its sessions work on, in four columns, in a Markdown file that
agents change with `agent-desk board` and people edit by hand. It needs no desk server running. The
format and its operations are in `src/board/board.ts`; where the file lives and how it is written, in
`src/board/file.ts`.

## Where

`~/boards/<project>/board.md`, or `$AGENT_DESK_BOARDS/<project>/board.md` (`AGENT_DESK_BOARDS` must be
absolute). It lives outside every repository, so the main checkout and all its worktrees share one
board and no write ever touches a project.

`<project>` is, first that applies:

1. `--project <name>`;
2. the project the desk recorded for the calling session (found as `board lock` finds it: `--session`,
   `AGENT_DESK_SESSION`, or the registered session whose process runs the command), so the desk finds
   the board by the session's project;
3. the project of the current folder (`src/project/locate.ts`): the top folder of its git checkout, a
   linked worktree's being the main checkout's, so `~/shop/.claude/worktrees/pay/src` is `shop`;
   outside git, the folder itself.

A name is letters, digits, `.`, `_` and `-`, at most 128, not starting with `.` or `-`; any other (a
folder named `my shop`) is refused with a hint to pass `--project`.

The boards root is the desk's only when it holds `.agent-desk-boards` (0600, one line saying what the
folder is). The first write to a root that does not exist or is empty makes it (0700, an empty one it finds
included) with that file; a
root that holds anything else and no `.agent-desk-boards` (a folder of projects, a checkout) is refused
before anything in it is read or written: the command exits 2 with `<root> holds "<names>" and no
.agent-desk-boards, so it is not a boards folder the desk made and nothing was read or written: point
AGENT_DESK_BOARDS at a boards folder the desk made, or at an empty or new folder`. An empty root of
another user, which cannot be made 0700, is refused the same way (`cannot make <root> 0700, as it belongs
to another user, so nothing was written: …`). `board show` never writes the file, so it reads an empty or
missing root as one without boards.

Each project's folder is its own git repository, made at the first write and never pushed; a command
that writes nothing creates no folder. A folder per repository keeps writers of different projects
from contending for one repository's index lock, and a project's history moves or goes with its
folder. The folder is 0700 and the file 0600.

## Format

```markdown
# agent-desk

## Doing
- Questions survive later turns [lock] 5bae0093
  - [x] hold instead of dismiss
  - [ ] code review round 2
  [[docs/protocol.md]]

## Waiting
- Try feature/come-back for a few days
  waits: the owner decides whether to keep the branch

## Todo
- Board CLI (show, add, move, tick, lock)

## Done
- Tell sessions to end a decision as a question (cf647d1)
```

- **Columns** are `## Doing`, `## Waiting`, `## Todo` and `## Done` (closing hashes, `## Doing ##`,
  allowed), in any case and any order; a
  board may lack some (a write adds a missing one before the next column in that order, or at the
  end). A new board has all four, titled `# <project>`.
- **A card** is a line `- <title>` (or `* `, `+ `) under a column; a thematic break (`* * *`, `- - -`,
  `---`) is text, not a card. The lines indented under it (spaces
  or tabs) are its own:
  - `- [ ] <text>` and `- [x] <text>` (or `[X]`): subtasks, at any depth;
  - one `waits: <what it waits for>`;
  - `[[<path>]]`, one or more on a line: links;
  - anything else: notes, kept as written.
- **`[lock] <session id>`** ending the card's line names the session working it (letters, digits,
  `_` and `-`, at most 128). So a title never ends in `[lock]` and a word: `Fix [lock] parsing` reads
  as locked by `parsing`, and `board add` refuses such a title. Nor is a title only dashes (`--`,
  `- -`): its line would be a thematic break; `board add` refuses it, and a command that would drop the
  lock of such a card written by hand (`- - - [lock] s1`) refuses to, asking to reword the title.
- **Kept as written:** the text before the first column, a column's text before its first card,
  notes, blank lines, each line's own ending (a file mixing CRLF and LF keeps both; a new line takes
  the ending most lines have), a missing final newline and a leading UTF-8 BOM. A write changes only
  the lines it is about: the card's line for a lock, the box for a tick, the card's lines for a move.
- **Refused, naming the line and what to do:** a card before any column, an unknown or repeated
  column, a subtask outside a card or not written `- [ ] <text>` (`- [] x`, `- [y] x`, `- [x]x`), a
  `[lock]` without a valid session id, a card without a title, a second `waits:` or an empty one,
  and text after a card that is not indented under it. A board over 1 MiB, and a `board.md` that is a
  symbolic link or not a plain file, is refused whole. A command that finds any of these writes
  nothing, and its message names the board: `board of <project> (<file>): ...`.

## CLI

`agent-desk board --help` prints this list. Every command takes `--project <name>`.

| Command | What it does |
| --- | --- |
| `board show [--json]` | the board, column by column, with locks, `done/total` subtasks, waits, links and notes; `--json` gives `{ project, exists, title?, columns: [{ name, cards: [{ title, lock?, subtasks: [{ text, done }], waits?, links, notes }] }], file }`, always the four columns in order; the desk's state shows the same without `file` (`boards`, docs/protocol.md) |
| `board add "<title>" [--column C] [--waits "<why>"] [--subtask "<text>"]...` | a card at the end of its column (default Todo), after a blank line when the column's last two cards are parted by one; refused when its title (any case) names another card, or a subtask is given twice |
| `board add "<subtask>" --to "<card>"` | an open subtask after the card's last least-indented subtask and the lines nested under it, in that subtask's indentation (a card without subtasks: at its end, in its lines' indentation); refused when the card has that subtask (any case) |
| `board move "<card>" <column> [--waits "<why>"]` | the card, with all its lines, to the end of the column (parted as `add` does); `--waits` sets its waits line (also without moving it); leaving Waiting without `--waits` drops the waits line, and reaching Done releases its lock |
| `board tick "<card>" "<subtask>" [--undo]` | ticks the subtask (`--undo`: opens it again) |
| `board lock "<card>" [--release] [--force] [--session ID]` | locks the card for the calling session (as other commands find it: `--session`, `AGENT_DESK_SESSION`, or the registered session whose process runs the command), or `--release`s it; a card another session holds is refused unless `--force` |

A card is named by its exact title in any case, else by the one title the name begins; a subtask the
same way within its card. No match, or several, is an error listing the candidates (up to 30). A
command that would change nothing (a tick already done, a move to the card's own column) says so and
writes nothing. Card titles, subtasks and waits texts are one line of at most 300 characters, without
control characters.

## Writing

A write reads the board, changes it, reads the result back as a board, writes it (a temp file renamed
over it) and commits it, all under the board's lock (`<root>/.<project>.board.md.lock`, `withLock` in
`src/store/fsx.ts`; in the root so a refused write leaves no project folder), so concurrent writers
lose nothing and a reader always finds a whole board. A writer that died mid-write leaves at most its
lock, taken over once its process is gone, and a temp file `.board.md.<pid>.<hex>.tmp`, never read or
committed and removed by the next write once its pid is gone and it is over a minute old. A writer
killed between its write and its commit leaves the change uncommitted; the next write's commit takes
it in.

Only the folder's own `.git` folder, marked as a board repository, is ever used. The desk marks each
board repository it makes (`agentDesk.board = <project>` in its `.git/config`, set before `init` writes
`HEAD`, so an init cut short leaves no unmarked repository), and before reading or writing `board.md` it
refuses a folder that is not a board's, reading and writing nothing and exiting 2:

| Folder | Refused because |
| --- | --- |
| a symbolic link | a board's folder is a plain folder; the message says to remove the link, and the next write makes the folder |
| `.git` a symbolic link, a gitfile (`gitdir: <path>`), or a folder with a `commondir` file | git would use another repository (its objects, refs and config even with `--git-dir` given) |
| a repository (a `.git` with `HEAD` and `objects` and `refs` folders) without the mark of this project | another project's checkout, or another board's repository |
| no repository, and files besides `board.md` and its writers' temp files | a project's folder outside git (`main.py` beside it) |
| a `.git` that is not yet a repository holding more than a `config` with the mark alone (refused by a write only) | a config or attributes file the desk did not write (a filter, say), or an init cut short (git 2.34 writes `HEAD` before `objects`), could not be told from someone else's; the message says to remove that `.git` if the folder is a board whose first commit was cut short, and the next write makes it again. `board show` runs no git in such a folder, and may come while another writer's first commit is midway (its `config.lock`, `refs`, `HEAD`), so it reads `board.md` without looking in that `.git` |

Every other refusal says to move the folder out of the boards root or point `AGENT_DESK_BOARDS` at the
boards root. A folder holding only `board.md`, writers' temp files and a `.git` that is empty or holds
only the mark (an init cut short) is the board's: the write makes and marks its repository.

The commit is `board(<project>): <what>`, for example `board(shop): move "Pay button" to Doing` (a move
also names the waits line it dropped and the lock it released), of `board.md` alone (added with `-f`, so no ignore rule keeps it out), by `agent-desk
<agent-desk@localhost.invalid>` on branch `main`. Git reads no global or system config or attributes
(`GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_NOSYSTEM`, `GIT_ATTR_NOSYSTEM`), nor config passed down by a
parent git (`GIT_CONFIG_PARAMETERS`, `GIT_CONFIG_COUNT`), so the developer's excludes, filters, hooks
and identity change nothing; the identity is set through the environment, as an inherited `GIT_AUTHOR_*`
or `GIT_COMMITTER_*` would override it otherwise. Whatever the board repository's own `.git/config`
says, the commit runs with signing, every hook (`core.hooksPath=/dev/null`, and `init` copies no
template), fsmonitor, gc, line-ending conversion (`core.autocrlf`, `core.safecrlf`) and the attributes
file (`core.attributesFile`: no `text`/`eol` rewrite, no diff driver) off: in a local history nobody
pulls, a signing prompt or a slow hook would hold every writer of the board. The file is committed byte
for byte unless the board's folder itself holds a `.gitattributes` or a `.git/info/attributes` that says
otherwise (git has no setting to ignore those; the desk writes neither). Git runs from an argument list,
pinned to the folder's repository (`--git-dir <folder>/.git --work-tree <folder>`) and without the
variables that point it at another one or at other objects (those `git rev-parse --local-env-vars`
lists, `GIT_DIR` and the like, set when run from a git hook, and `GIT_NAMESPACE`), date its commit
(`GIT_AUTHOR_DATE`, `GIT_COMMITTER_DATE`) or read attributes from a tree (`GIT_ATTR_SOURCE`), so a
commit never lands in a repository holding `~/boards`. When the commit fails (git missing, a damaged
repository, an `index.lock` a killed git left), the command says so on stderr and in the error log
(`agent-desk errors`) and still exits 0: the file is the board, and the next write commits it too. Once
the folder has a repository, a command tells it from one that is not a board's by git: when git cannot read
the mark (git missing, an unreadable `.git/config`, a damaged `HEAD`), the command reads and writes nothing
and exits 1; with git installed, removing that `.git` starts the board's history afresh. The desk's
state, which runs no process, takes the repository as the board's only when its `.git/config` begins
with the mark as the desk writes it before `init` (`[agentDesk]`, then `board = <project>`), and shows any
other as unreadable.
Each git call is stopped after 2.5 s, so a first write's five (config, init, add, diff, commit) end
within the board lock's 15 s, after which another writer would take the lock over.
