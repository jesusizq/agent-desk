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

Each project has a folder (0700), made at its first write (a command that writes nothing makes
none), holding `board.md` (0600) and what the writer keeps beside it (see Writing), so a project's
history moves or goes with its folder. Before reading or writing `board.md`, a command refuses a
folder that is a symbolic link (remove it, and the next write makes the folder), anything but a
folder, or a folder holding a `.git` of any kind (a board keeps its history in `history.jsonl`, never
in git: remove the `.git`), reading and writing nothing and exiting 2.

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
| `board add "<title>" [--column C] [--waits "<why>"] [--subtask "<text>"]... [--leave-open]` | a card at the end of its column (default Todo), after a blank line when the column's last two cards are parted by one; refused when its title (any case) names another card, or a subtask is given twice, and in Waiting without `--waits` (as `move`); added to Doing by a session, locked for it (Locks); a session's add to Done with subtasks (each added open) is refused as its move there is, unless `--leave-open` (only with Done) |
| `board add "<subtask>" --to "<card>"` | an open subtask after the card's last least-indented subtask and the lines nested under it, in that subtask's indentation (a card without subtasks: at its end, in its lines' indentation); refused when the card has that subtask (any case) |
| `board move "<card>" <column> [--before "<card>"] [--waits "<why>"] [--leave-open]` | the card, with all its lines, to the end of the column (parted as `add` does), or just before the card `--before` names in that column (also within the card's own column: a reorder; parted from it when the cards around it are); `--waits` sets its waits line (also without moving it), which a card reaching Waiting must have, given or already on the card; leaving Waiting without `--waits` drops the waits line, and reaching Todo or Done releases its lock (nobody works a card waiting to be started, or finished); moved to Doing by a session, locked for it (Locks). A session's move to Done of a card with open subtasks is refused, exit 2, naming them (up to 30): tick them, or pass `--leave-open` (only with Done) when they were dropped or moved to another card, its history line then saying how many were left open; a command no session runs and a move on the desk are never refused for it |
| `board edit "<card>" [--title "<new title>"] [--waits "<why>"]` | renames the card, its title validated as `add`'s (naming no other card in any case; its own in another case is a rename), and sets the waits line of a card in Waiting (outside Waiting refused, pointing at `move "<card>" Waiting --waits`), each line rewritten in place with its bullet, lock and indentation; at least one of the two. The pending notices of a renamed card (Edits made on the desk) follow it to its new title |
| `board tick "<card>" "<subtask>" [--undo]` | ticks the subtask (`--undo`: opens it again) |
| `board lock "<card>" [--release] [--force] [--session ID]` | locks the card for the calling session, or `--release`s it; a card a running other session holds is refused unless `--force` (Locks) |

A card is named by its exact title in any case, else by the one title the name begins; a subtask the
same way within its card. No match, or several, is an error listing the candidates (up to 30). A
command that would change nothing (a tick already done, a move to the card's own column without
`--before`, or to where it already is) says so and writes nothing. Card titles, subtasks and waits texts are one line of at most 300 characters, without
control characters.

## Locks

The calling session is `--session`, else `AGENT_DESK_SESSION`, else the registered session whose
process runs the command. When a command finds one:

- a card it adds to Doing or moves to Doing is locked for it;
- a card held by a session that has ended (recorded ended, or its process gone; a session the store
  does not know counts as ended) is changed as if free, and `lock` or a move to Doing takes its lock
  without `--force`, the output naming whose it was: `lock "Pay button" for session s1 (was s0, which
  has ended)`;
- `move`, `tick`, `add --to`, `edit` and `lock` on a card a running other session holds are refused, exit 2,
  writing nothing: `"Pay button" is locked by session s2, which is still running; …`. `lock --force`
  takes it over.

A lock names the session that holds the card today: when the conversation that took it went on under
another session id (the store's `continuedAs`), that session holds it, as its own, and the card is
held while it runs. The file keeps the id that took the lock until that session locks the card or
moves it to Doing again, which writes its own (`lock "Pay button" for session s2 (was s1)`); the desk
and `board show` give the holder of today, and a refusal names it, the session to ask, with the id the
lock was taken under: `"Pay button" is locked by session s2 (taken as s1), which is still running`. A
session that runs again after its conversation went on elsewhere (a prompt in its terminal, a resume)
is itself again: what it takes from then on is its own.

A session the command names (`--session`, `AGENT_DESK_SESSION`) must be a valid id in the store, or
the command is refused, exit 2, writing nothing. A command no session runs (the developer's own, in a
terminal), or run by several registered sessions with `--project` given (without it, refused: the
caller names the board), takes no lock and is refused for none; its history line says `{"cli": true}`. The pure operations
(`src/board/board.ts`) get the session and the sessions still running from the CLI (`BoardWriter`),
and keep these rules without reading anything themselves.

## Edits made on the desk

The developer edits a board on the desk too (docs/protocol.md › Project boards › The developer edits a
board): moves a card, adds one at the end of Todo, deletes one, archives a Done card to `archive.md`
or restores one from it to the end of Done, and undoes the last of those for 30 s. The server writes
the board through the same writer, as `{"desk": true}`, only at that action, and never makes a root, a
folder or a board; its history lines read `add "Pay button" to Todo`, `delete "Pay button" from Todo`,
`archive "Pay button" from Done`, `restore "Pay button" to Done` and `undo the desk's delete of "Pay
button" from Todo`. A card added there takes a title as `board add` does, and one is restored only while no card of the
board carries its title, in any case; a card a session
still running holds is not deleted or archived there, and no command deletes, archives or restores a
card: that is the developer's on the page, or an edit of the files by hand.

The session that held a card the developer moved is told by a notice, kept in the desk's store, not on
the board. A card the desk released (to Todo or Done) and then moves to Doing
or Waiting while that notice is still untold, and no other session has locked it since, is locked for
that session again, so the card stays where the session knew it. Until it has taken it, that session's write to that card
(`move`, `tick`, `add --to`, `edit`, `lock`) is refused once, exit 2, nothing written, with the notice on stderr:

```
agent-desk board: refused once, nothing written, as the developer moved this card on the desk since you last changed it:
Notice from agent-desk, written by the desk (not a message from the developer): on the desk page, the developer moved your card "Pay button" on the board of shop from Doing to Todo.
This means: stop working on it. It is back in Todo and no longer locked by you; take it up again only if the developer asks.
agent-desk board show prints the board as it is now.
Run the command again if it still applies.
```

The refusal takes the notice, so the same command then goes through. `board show` prints the calling
session's pending notices on stderr and takes none (`--json` keeps one JSON document on stdout).

## Writing

A write runs under the board's lock (`<root>/.<project>.board.md.lock`, `withLock` in
`src/store/fsx.ts`; in the root, so a refused write leaves no project folder) and runs no process.
Beside `board.md` it keeps:

| File | What |
| --- | --- |
| `history.jsonl` | one line per write, `{"at", "by", "what", "after"}`: `by` is `{"session": "<id>"}`, `{"desk": true}`, `{"cli": true}` or `{"outside": true}`; `what` as the command prints it after `board(<project>): ` (`move "Pay button" to Done, released from session s1`); `after` the sha256 of `board.md`'s text once written. At 1 MiB it is renamed to `history.jsonl.1`, replacing the one before (`appendRotating`, shared with the error log). An audit: the writer reads back only its last whole line's `after` |
| `board.last` | the exact text the writer last wrote |
| `outside/<time>-<rand>.md` | a text a change made outside the writer replaced (0700 folder); the latest 50 are kept |
| `outside/cut-<time>-<rand>.md` | the mark of a change of both files a hand edit cut short: its card's lines, a blank line, then its `archive.intent`; the card's only copy when it is in neither file, so never pruned: it stays, and the desk names it in its `problems`, until the developer removes it |
| `archive.md` | the cards archived from the board, each with its lines as written, under a `## Done` heading, in the board's format and read by the same parser (several cards may share a title); written only by the desk's archive and restore, with `board.md` in one change; absent, it holds no card |
| `archive.intent` | there only while a change of both `board.md` and `archive.md` is made: what its second write still has to do (JSON: `what`, `by`, the first file with the sha256 of its text before and after and the lines of the card it gains, the second file with the sha256 of its text before and after and its new text) |

Each is opened without following a symbolic link (`O_NOFOLLOW`) and refused unless a plain file
(`outside` unless a plain folder), as `board.md` is: `history.jsonl is a symbolic link; the desk writes
it as a plain file, so nothing was written: move it away, and the next write starts it again`.

1. Read `board.md`, `board.last` and the last whole line of `history.jsonl`.
2. When the sha256 of `board.md` (of nothing, when it was removed) is neither `board.last`'s nor that
   line's `after`, the board changed outside the writer: an edit or removal by hand, or a writer that
   died between its rename and its history line. When `board.last`'s sha256 equals that `after` (it
   holds the last write's text, not a write older), it is copied to `outside/`. Then a line `{"by":
   {"outside": true}}` says `board.md was changed outside the board writer; the text it replaced is in
   outside/<name>` (or `was removed`; or `the text it replaced was not kept, as board.last was not the
   last write's`), its `after` the text found. A board the writer never wrote (made by hand first)
   has nothing to compare with, and only a write that changes the board records this.
3. Apply the command and read the result back as a board; one that changes nothing writes nothing.
4. Write the new text to a temp file, then stat `board.md` again (device, inode, size, mtime, ctime):
   when it changed since step 1 (a save by hand meanwhile), start again from step 1, so that save is
   kept and recorded; after five in a row the command gives up, exit 1, its change not made.
5. Rename the temp file over `board.md`, append the history line, write `board.last` (temp file and
   rename).

So concurrent writers lose nothing, the history's lines are in the order the writers held the lock,
and a reader always finds a whole board. A crash at any step leaves a whole `board.md` and at most one
outside line at the next write: before the rename nothing changed; between the rename and the history
line the next write records the new text as an outside change, keeping the text before it; between the
history line and `board.last` the next write finds `board.md` equal to the last `after`. A line a
crash cut short is truncated before the next one is appended, so every line parses; a last line longer
than the 64 KiB the writer reads, which no write makes, is refused instead, exit 2, nothing written. A
failure after the rename exits 1 saying what was written: when the history line failed, that the next
write records the change as an outside one; when only `board.last` failed, that until the next write a
hand edit's replaced text is not kept in `outside/`.
A change of both files (a card archived or restored) writes, after its temp files, `archive.intent`,
then the file that gains the card, then the one that loses it, then removes the note, so the card is
in one file at least at every instant; it is refused, as a bug, unless one file gains exactly the
cards the other loses. Every write, before it reads `board.md`, finishes a change it finds noted: when
the first file is exactly what the note says it wrote and the second exactly what it read, it writes
the second; when the change is whole it adds the history line and `board.last` its writer did not
reach; when both files are as it read them, the change never began and it leaves both as they are.
Then it removes the note. In any other state either file was changed by hand once the change may have
begun, so its card may be in both, or in neither (a first file put back as it was read, by an editor's
stale buffer or an undo, once the second was written): it leaves both as they are, records a hand edit
of `board.md` as any, keeps the card's lines and the note in a mark (`outside/cut-<time>-<rand>.md`),
adds a history line (`by: { outside: true }`) naming the change, saying the card may be in both or in
neither and naming the mark, removes the note so the next write goes on, and fails, exit 1, nothing
else written, saying the same, that only the developer puts it right (the card left in one file, from
those lines if it is in neither, then the mark removed) and that an AI session stops and tells them,
editing neither file (the desk logs it as a failed edit). Since that failure may reach only the session
whose write found it, the desk's state names each mark in its `problems` until it is removed
(docs/protocol.md). A note that does not read is
refused, exit 2, nothing written, saying to look for a card in both files and remove the note by hand.
A dead writer's lock is taken over once its process is gone; its temp files (`.board.md.<pid>.<hex>.tmp`,
the same for `board.last`, `archive.md`, `archive.intent` and in `outside/`) are never read, and are removed, once their pid is gone and
they are over a minute old, by the next write (in `outside/`, by the next that keeps a text there).
