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
- **` #<id>`** at the end of the card's line, before `[lock]`, is its id (`- Pay button #a3f9c1 [lock] s1`):
  6 lowercase hex characters with a letter and a digit at least (`CARD_ID`, `src/web/board-rules.js`), so
  `#45` or a word of hex letters is part of the title. Drawn at random by the writer, unique on the board,
  kept through a rename, a move, an archive and a restore, and never given again, even after its card is
  deleted (`board.json` lists every id given). A card written by hand without one gets one at the next
  write of its board, whoever makes it, and the history says so. A title may not end in an id (`board
  add` and `board edit` refuse it); an id written after `[lock]` is refused, naming the line.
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
| `board note "<card>" [--from <file>]`, `board note --project-note [--from <file>]` | the card's note, or the project's: printed as a note file (none yet: the sections to write), or written from one (Notes) |
| `board brief "<card>"` | the card's brief (Notes); also printed after any command that gives the calling session a card's lock it did not hold |

A card is named by its exact title in any case, else by the one title the name begins; a subtask the
same way within its card. No match, or several, is an error listing the candidates (up to 30). A
command that would change nothing (a tick already done, a move to the card's own column without
`--before`, or to where it already is) says so and writes nothing. Card titles, subtasks and waits texts are one line of at most 300 characters, without
control characters.

## Notes

Each card keeps what only its sessions know in its **note**, `cards/<id>/note.json` beside the board,
kept by the card's id whatever column or archive holds it. A session writes it from a file of fixed
sections, each under its heading (`## Next step`), any order, any subset:

| Section | Kind | What |
| --- | --- | --- |
| Next step | text | where to start, and how to know it is right |
| State | text | what is done and verified, and what is not |
| Decisions, Discarded, Key files, Verify, Pitfalls, From you | list (`- ` items, further lines indented) | what was decided and why; an approach dropped and why; the files the work turns on; how to check it; what goes wrong easily; the developer's own words that steer it |

A text is replaced (an empty State removes it; an empty Next step is refused); a list is written
whole, each item written again keeping its stamp and one left out removed; a section the file leaves
out stays. A session's write of the project's note only adds items (none removed or moved), so no
session drops another's; the developer's own write (no session) lists each section whole. Each text and item is stamped with when and by which session; the note with its latest
write from a file and how the session's checkout stood then (`tree`, `src/project/tree.ts`). The file
is refused for an unknown or repeated heading, text before the first heading, a list line that is no
item, a hidden or control character (tabs too), more than 2000 characters in a text, 500 in an item, 30
items in a list or 32 KiB in all. A session writes a card's note only while it holds the card or no
running session does (`CardLocked` otherwise, nothing written); the developer's write (no session) always
goes through. A session's write is refused once when the note changed (another
session's write, or a turn's next step) since that session last read it (its brief, `board note`
printed, or its own write: `reads` in the facts); the refusal prints the note as it is, and the next
write goes through. The next step a session's reply ends with ("Next step: …") is written into the note
of the card it holds by its adapter at the end of the turn (docs/protocol.md, the desk's turn-end
rules), keeping the stamp of the last write from a file.

Beside it, `cards/<id>/facts.json` is what code records of the card: each spell a session held it
(`holders`: from the write that gave it the lock to the one that took it away, the latest 100; `passed`, the
session the developer continued the card in when that ended the spell), the note
revision each session last read (`reads`; a turn's next step counts as read only by a session that had
read the revision before, so a change it never read still refuses its next write), and the work since the note was last written from a file
(`since`: at a turn's end of a session holding it, the turns ended since (each once, however many of its ends were refused), the commits since the note's
tip, the lines not committed, and whether the checkout stands exactly as then).

The **project's note**, `note.json` beside `board.md`, holds what is true of every task of the project:
Verify, Standing instructions, Pitfalls, Do not delete, lists whose items each name their writer. It
travels only inside a card's brief; the developer sees it, and deletes its items, from the project's menu on the desk (Project note).

A card's **brief** (`src/board/brief.ts`) is what a session taking the card needs to go on without
reading the work again: the card; its note with each section's age and author and the work since it;
the checkout read with git as it is printed; what the developer and the sessions that held the card
said since the note (each turn's last message, steps left out, the latest 20); those sessions, with
their spells and how they ended; the developer's answers in them; the agents they left unfinished with
the whole brief each was launched with (`agent-briefs/` in the store); and the project's note. Every
part a session wrote says who and when, as data for the reader. Printed after any board command that
gives the calling session the lock of a card it did not hold, and by `board brief`; it counts as
reading the note. Between two machines, the brief goes to a file (`board brief "<card>" > brief.md`)
and the note comes back from one (`board note "<card>" --from <file>`).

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

## Ids and hand edits

Commands name a card by its id (`board move a3f9c1 Done`, with or without `#`) or by its title;
`board show` starts each card with `#<id>`. Two cards with one title stay refused. Whether `board.md` was
changed by hand is told from the writer's own files (Writing), and only then are its lost cards looked
for, by id, against `board.last`, the text of the writer's last write:

- **A card whose id a hand edit took away** (an id on `board.last`, whichever cards carried it, now
  neither on the board nor in `archive.md`) counts as deleted. The desk shows it from its next state,
  before any write. The next write keeps a notice of it (`board-losses.json` in the store, `BoardLoss`:
  its lines as last written, and the `outside/` text it was copied to) before its `outside` history line
  names it, until the developer answers, put it back or it is deleted. A notice ends at the next write
  that finds its card back on the board (put back by hand, restored), so deleting that card later shows
  no old notice. A write that cannot keep a notice (the store's file broken, a full disk) is refused,
  exit 1, nothing written, saying that only the developer puts it right and that an AI session stops and
  tells them, and the desk still shows the card from the board's files; a write that has nothing to keep
  goes on while the store's file does not parse or check, which the desk names in its `problems` (that
  write ends no notice, so one whose card is back meanwhile shows again if the card is deleted once the
  file is put right), and is refused while the file cannot be read at all (`EACCES`, `EIO`). A
  write that cannot tell which cards went (an `archive.md` that does not read) fails writing nothing; one
  given nowhere to keep them (a caller's bug) is refused the same way.
- **An id two cards carry** (a line copied by hand) is never renumbered: only a command naming that id
  is refused, `#<id> is on two cards of <project>'s board (lines L1 and L2): the developer chooses on the
  desk which keeps it. Name the card by its title meanwhile.` Everything else, naming either card by its
  title included, works.
- **An id the board never gave** (written by hand) stays the card's id for the commands, but is not listed
  as given: whether it is the card's id or part of its title is the developer's choice on the desk
  (`foreign` in the state). No card is given it while a card on the board, or in an archive that reads, carries it.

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

«Edit file», in a project's «⋯» menu, opens the whole `board.md` in a plain editor; saving it writes the
text through the same writer, only while `board.md` is still the text the editor read (a session's change
meanwhile is never overwritten), after a review that says per card by id what saving does and asks first
about every id lost, carried by two cards, never given by the board or carried by a card of its archive
(Ids and hand edits): nothing is renumbered without the developer's answer. What is typed stays in the
editor until saved or cancelled, also when the window closes otherwise. Its history line reads `save
board.md's text from the desk`, and its one undo puts the whole file back. A card a hand edit took away shows as a notice in its project
until answered: «Put it back» writes its lines as last written at the end of its column (`put back "Pay
button" in Todo`), once; «It is deleted», after a second click, ends the notice, writing nothing. Two cards carrying one id are
marked on the page, and «Choose» opens «Edit file» on that question.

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
| `history.jsonl` | one line per write, `{"at", "by", "what", "after"}`: `by` is `{"session": "<id>"}`, `{"desk": true}`, `{"cli": true}` or `{"outside": true}`; `what` as the command prints it after `board(<project>): ` (`move "Pay button" to Done, released from session s1`); `after` the sha256 of `board.md`'s text once written; an outside line also has `last`, the sha256 of `board.last`'s text when it was appended (of nothing when there was none). At 1 MiB it is renamed to `history.jsonl.1`, replacing the one before (`appendRotating`, shared with the error log). An audit: the writer reads back only its last whole line, its `after`, whether it is an outside line and its `last` |
| `board.last` | the exact text of the writer's last write, written just before `board.md` (just after it while there is none; not written again when it already is that text) |
| `outside/<time>-<rand>.md` | a text a change made outside the writer replaced (0700 folder); the latest 50 are kept |
| `outside/cut-<time>-<rand>.md` | the mark of a change of both files a hand edit cut short: its card's lines, a blank line, then its `archive.intent`; the card's only copy when it is in neither file, so never pruned: it stays, and the desk names it in its `problems`, until the developer removes it |
| `archive.md` | the cards archived from the board, each with its lines as written, under a `## Done` heading, in the board's format and read by the same parser (several cards may share a title); written only by the desk's archive and restore, with `board.md` in one change; absent, it holds no card |
| `board.json` | the board's identity: `{"id": "<16 hex>", "given": ["<card id>", …]}`, its own id (never its folder's name nor a hash of its path) and every card id it gave, in order. Made by the first write that finds none, listing the ids that write gives: an id-shaped ending already on the board or in its archive (`#ff0000` on a board older than its ids, or every id after `board.json` was moved away) is not one the board gave, so it stays the developer's to choose (see Ids and hand edits), and no card is given it while a card on the board, or in an archive that reads, carries it. Written before `board.md`, so an id `board.md` carries is always listed, even when that write fails, and only when the write gives an id. One that does not read is refused, writing nothing (the desk still shows the board, saying why its ids are not): put it right by hand, or move it away, and an id given to a card deleted since may then be given again |
| `cards/<id>/note.json`, `cards/<id>/facts.json` | a card's note and the facts code records of it (Notes), in a folder per card id (0700) |
| `note.json` | the project's note (Notes) |
| `color.json` | the project's colour on the desk, `{"color": "#rrggbb"}`: given once by the desk's server (Project colours, docs/protocol.md), then never changed by the desk. One that does not read is never replaced: the desk's `problems` name it and the project shows its name's colour; put it right by hand, or remove it and the server draws another. Not a field of `board.json`, which older code refuses with any field it does not know |
| `archive.intent` | there only while a change of both `board.md` and `archive.md` is made: what its second write still has to do (JSON: `what`, `by`, the first file with the sha256 of its text before and after and the lines of the card it gains, the second file with the sha256 of its text before and after and its new text) |

Each is opened without following a symbolic link (`O_NOFOLLOW`) and refused unless a plain file
(`outside` unless a plain folder), as `board.md` is: `history.jsonl is a symbolic link; the desk writes
it as a plain file, so nothing was written: move it away, and the next write starts it again`.

1. Read `board.md`, `board.last` and the last whole line of `history.jsonl`.
2. Make that line tell `board.md` as read. `board.md` was changed outside the writer when there is a
   `board.last` and `board.md` (its sha256; of nothing when it was removed) is neither `board.last`'s text
   nor the line's `after`, or is that `after` while no temp file of `board.md` holds `board.last`'s text
   and the line is a write's, or an outside line whose `last` is not `board.last`'s text: a hand put back
   the text a write replaced, the write's own line lost or not. An outside line without `last` (written
   before lines had it) tells `board.md` whatever `board.last` is. Then the
   cards it took away are kept (Ids and hand edits), `board.last` is copied to `outside/` when it is the
   line's `after` too (else what the hand changed is not known), and a line `{"by": {"outside": true}}`
   says `board.md was changed outside the board writer; the text it replaced is in outside/<name>` (or
   `was removed`; or `the text it replaced was not kept, as board.last was not the last write's`), its
   `after` the text found, naming the cards it took away. A `board.md` that is `board.last`'s text while
   the line's `after` is not (a write whose own line failed or was cut short, or a `history.jsonl` moved
   away) gets that write's line, by this write's writer: `board.md as the last write left it, which
   history.jsonl did not tell (its line failed, was cut short or is gone)`. A board the writer never wrote
   (no `board.last`) has nothing to compare with: no line.
3. Apply the command and read the result back as a board; one that changes nothing writes nothing.
4. Write the new text to a temp file, then stat `board.md` again (device, inode, size, mtime, ctime):
   when it changed since step 1 (a save by hand meanwhile), start again from step 1, so that save is
   kept and recorded; after five in a row the command gives up, exit 1, its change not made.
5. Remove every other temp file of `board.md` that holds the new text (a dead writer's, or one a failed
   write left: once `board.md` is that text, it would make a hand putting back the text before read as a
   write between its renames). Rename `board.last`'s temp file, then `board.md`'s, then append the history
   line. When the rename over `board.md` fails, `board.last` is put back as it was; when that fails too, or
   `board.last` already was the new text (then not written again, and a temp file just removed may have
   been what told `board.md`), `board.md`'s temp file is left, as a crash there leaves it. With no
   `board.last` yet, `board.md` goes first, then `board.last`.
6. Remove the temp files of writers that died, once over a minute old.

So concurrent writers lose nothing, the history's lines are in the order the writers held the lock,
and a reader always finds a whole board. At every instant a writer leaves, whatever stops it, `board.md`
is `board.last`'s text, the `after` of an outside line appended beside that `board.last` (its `last`), or
the `after` of the last line while a temp file of `board.md` holds `board.last`'s text (a write between
its two renames: that temp file becomes `board.md` in one rename, and no other holds that text once it
has). So no write, crash or failure reads as a hand change, and every hand change does, one putting back
the text a write replaced included, also after that write's own line failed. The desk reads without the lock, so it reads
`board.last`, the last line, `board.md` and those temp files again until none of the three files changed
in between, and after five tries shows no lost card from the files for that state (those kept still
show). What the files cannot tell: after a crash between `board.last`'s rename and `board.md`'s, a hand
edit made before the next write is told, but `board.md` held the text before, not `board.last`'s, so a
card that write was adding, or giving an id, shows as taken away (answered as deleted), and one it was
deleting that the hand took away too does not; removing that dead writer's temp file by hand meanwhile
makes `board.md` read as changed by hand. A write that records a hand edit and writes back exactly
`board.last`'s text, its own line then failing, leaves `board.last` as the outside line's `last`: a stale
save of the hand's text before the next write is not told. A line a crash cut short is truncated before the next one is
appended, so every line parses; a last line longer than the 64 KiB the writer reads, which no write
makes, is refused instead, exit 2, nothing written. A failure of `board.last` exits 1, `board.md` not
written; a failure after the rename exits 1 saying what was written: when the history line failed, that
the history does not tell the change (the next write adds the line it lacks).
A change of both files (a card archived or restored) writes, after its temp files, `archive.intent`,
then the file that gains the card, then the one that loses it (`board.md` as any write, step 5), then
removes the note, so the card is
in one file at least at every instant; it is refused, as a bug, unless one file gains exactly the
cards the other loses. Every write, before it reads `board.md`, finishes a change it finds noted: when
the first file is exactly what the note says it wrote and the second exactly what it read, it writes
the second (`board.md` as any write); when the change is whole it adds the history line its
writer did not reach; when both files are as it read them, the change never began and it leaves both as they are.
Then it removes the note. In any other state either file was changed by hand once the change may have
begun, so its card may be in both, or in neither (a first file put back as it was read, by an editor's
stale buffer or an undo, once the second was written): it leaves both as they are, records a hand edit
of `board.md` as any (when its lost cards cannot be told, the write fails there, the note kept for the
next), keeps the card's lines and the note in a mark (`outside/cut-<time>-<rand>.md`),
adds a history line (`by: { outside: true }`) naming the change, saying the card may be in both or in
neither and naming the mark, removes the note so the next write goes on, and fails, exit 1, nothing
else written, saying the same, that only the developer puts it right (the card left in one file, from
those lines if it is in neither, then the mark removed) and that an AI session stops and tells them,
editing neither file (the desk logs it as a failed edit). Since that failure may reach only the session
whose write found it, the desk's state names each mark in its `problems` until it is removed
(docs/protocol.md). A note that does not read is
refused, exit 2, nothing written, saying to look for a card in both files and remove the note by hand.
A dead writer's lock is taken over once its process is gone; its temp files (`.board.md.<pid>.<hex>.tmp`,
the same for `board.last`, `archive.md`, `archive.intent` and in `outside/`) are read only for whether one
of `board.md` holds `board.last`'s text (step 2), and are removed, once their pid is gone and they are over
a minute old, by the next write once it wrote (in `outside/`, by the next that keeps a text there); one of
`board.md` holding a write's new text goes before that write renames anything (step 5).
