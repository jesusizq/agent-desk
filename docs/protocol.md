# Protocol

How sessions, adapters, the server and the page share state. Types are in `src/core/protocol.ts`;
every record read from disk or received over HTTP goes through a validator in `src/core/model.ts`
first, and a file that fails is reported on the page ("N unreadable files"), never skipped silently.

## Store

`~/.cache/agent-desk/` (or `AGENT_DESK_HOME`, which must be absolute). Directories 0700, files 0600.

| Path | Record | Written by |
| --- | --- | --- |
| `sessions/<session>.json` | `Session`: provider label, project (`name`, `dir`, and `worktree` when the session works in a linked git worktree of it; see below), title, state (`working`, `waiting`, `ended`) and `endedAt`, `goneSince` (when the server's tidy passes, image deletion and archive, first found its process gone with no end recorded, written without touching `updatedAt`: both count the session ended from then, never from `updatedAt`; removed when its record names a running process again, and when its adapter registers a process), `continuedAs` (the session id its conversation went on under, which its adapter recorded when it ended it for that reason: the Claude Code adapter takes it from the transcript's `continued-in` line; removed, with `endedAt`, when the session starts again; the archive keeps a session while the last session along that chain has not ended before its cutoff), process ancestry, terminal program, current activity and when it was recorded (`activityIsCall` when that activity is the tool call its adapter recorded, "Bash: npm test", rather than words the session or the adapter wrote: the page leaves calls off its session cards), when its latest tool calls failed in a row and the latest of them (`failedAt`, `failedWhat`: a successful call or the end of the turn empties them; the page warns at three), whether its latest call started or awaits a job of its own (`waitsForJob`: a background command or agent, a monitor, a wait; the page then shows it waiting on its job, never quiet), when its latest turn ended (`turnEndedAt`: an answer given after it belongs to the turn now running), when its latest turn started and how its git checkout stood then (`turnStart`: `at`, and `tree`, a `CheckoutState` of `src/project/tree.ts`: branch, tip, lines not committed and a digest, absent outside a checkout or when git failed), the desk's turn-end rules that refused an end of the turn now running (`turnRefusals`: each `rule` of `TURN_RULES` and the `at` of the end it refused; gone when a turn starts), when a turn of it last ended having changed files or committed while it held no card (`workedWithoutCardAt`, Project boards), last message of the turn, how many entries its conversation has received, its messages and its compactions (`messageCount`, counted by the store as each is added, so a page showing the conversation sees one added mid-turn), the id of the newest entry it counts (`countedThrough`: an entry past it was left by an add stopped between renaming it into place and counting it, a hook killed at its time limit, and the next add, of whatever entry, counts it), how far its adapter has added to the conversation what it wrote during its turns (`stepsRead`: a mark of the adapter's own, at most 500 characters, opaque to the desk and not sent to the page; moved in the same write that counts what it added, under the session's lock; when that add was stopped before the write, the next add moves it to the `stepsRead` of the newest entry left that has one, so the adapter adds only the rest. The Claude Code adapter's is `<uuid>/<n>`: through the first `n` texts of the transcript entry with that uuid, then `+<digest>` for each message a Stop hook added from its input before the transcript held it; `/0` for a session followed from its start, with nothing read yet. With no mark, or one the transcript does not hold, the current turn's texts are added but for one of each the conversation holds), whether its adapter delivers messages while it works (`takesMessagesWhileWorking`), `typedInput`, how its terminal shows its input line as its adapter describes it (`marks`, what starts the line; `rule`, the one character of the lines above and below it; `commands`, what starts a prompt that runs a command; `completes`, what starts a last word whose completion menu takes the Enter), so the desk types the developer's answers there (Answers typed into the terminal, below) and the lines of `POST /api/sessions/<id>/keys` only while it reads empty, `deskTyped`, the texts the desk typed there not seen arriving as a prompt yet (`text`, `at`; at most 10, each forgotten 30 minutes after the session's turn ended since it was typed, or after it was typed while the session waited; never while it works with no end since), `checkReopened` while a check the provider runs at a turn's end refused the end of the turn now running (`times`, from 1; `reason`, the first 12 lines of its latest refusal, at most 2000 characters; `at`; see What needs the developer); `wokenAt`: the `turnEndedAt` past which answers the desk delivered sent the session on, so going on from that end counts as no check's refusal (Claude Code reports it as a Stop hook's, `stop_hook_active`), removed at the next end; `compactInstructions`: the instructions the session last suggested compacting its context with (`text`, one line as `compactInstructionsLine` in `src/core/model.ts` words it: line breaks as spaces, no control, bidi or invisible characters, no trailing `;` or `\`, at most 10,000 characters and 12,000 UTF-8 bytes; `at`, when its adapter read them), removed once a compaction has been done or the developer writes to the session again (other than a `/compact`); `shellSuggestion`: the shell command the reply that ended its latest turn asks the developer to run (`text`, the last fenced code block of that reply that is one line starting with `! `, exactly as written, and only when `shellSuggestionLine` in `src/core/model.ts` leaves it unchanged: no control or invisible characters, no trailing `;` or `\`, at most 400 characters; `at`; a stored line the rule now refuses reads as none), replaced at each turn's end (removed when that reply asks for none) and removed when the developer types to the session, an answer from the desk is delivered to it, it starts again (`SessionStart`: startup, resume, compact, clear) or the desk starts typing it; `deskSent`: by command (`compact`, `shell`; a `fresh` an older version recorded is dropped on reading), what the desk last typed after it (`text`: the instructions or the command, empty for a bare `/compact`) and `at`, written by the server when it types it; the page marks that button as sent until a turn ends after `at`; `compacting`: a compaction of its context under way (`trigger`: `manual`, asked for by the developer, or `auto`, started by its provider; `since`), set by its adapter when one starts and removed when it is done (a `compaction` entry then joins the conversation, in the same write that counts it) or when the session goes on or ends without it (its next prompt, end of turn, end or start: a cancelled or failed compaction tells nothing else). It leaves `state` as it was, so delivery from the desk is unchanged; the page shows the session at work, "Compacting…" with its elapsed time, while the session is live and `since` is less than 10 minutes old | adapter hooks, server |
| `questions/open/<question>.json`, `questions/closed/<question>.json` | `Question`: kind (`question`, `permission`, `waiting`), text, `context` (what the session wrote before it, drawn above it), `after` (what it wrote after it, drawn under it), options, `optionDescriptions` (one per option in their order, empty for one without, each shown under its option and never sent; another count is refused), status (`open`, `answered`, `dismissed`), answer, how it was given (`via`: `terminal`, `desk`) and whether it is only `probable` (see below), interpretation, `setAside`: the replies that closed it without answering it (see below), `dialog` when it is a provider dialog whose answer only the hook waiting for it takes, `overInput` when the session's terminal draws it over its input line (a form an MCP server asks for), so nothing is typed there while it is open, `checkFailing` on a `waiting` item saying a check still fails, `replacedAt` on one a later end replaces once it stands, `wentOnAt` on one held while the turn goes on past the end that asked it (all three in What needs the developer), `several` when more than one option can be picked (the answer names them, separated by `, `), `group` (`id`, `index` from 0, `size` from 2 to 10) shared by questions asked together, which the session waits for all of | hooks, `agent-desk ask`, the page |
| `agents/<session>/<agent>.json` | `Agent`: state, goal (short title), summary (what it must deliver), activity and when it was recorded (`activityIsCall` as on `Session`; the store drops the mark whenever an activity is written without it, so `agent-desk agent --activity` always reads as the session's words), when its latest tool calls failed in a row and the latest of them, and whether its latest call started or awaits a job of its own (as on `Session`), branch, commit, `worktree` (the linked worktree of the session's project its calls ran in, as its adapter saw them), `after` (agents it builds on), times, `resumedAt` (when the session last sent it a message), `ref`, the provider's id of the agent an adapter follows, `launch`, the provider's id of the call that launched it, when the adapter follows launches, `launchedBy`, the `ref` of the sub-agent that launched it, when one did, `teammate`, whether the call that launched it made it a teammate working beside the session rather than a sub-agent (absent until that call's return is seen), and `tokens` and `costUsd`: what its requests used, every kind of token together (input, cache writes and reads, output), and what they cost, when its adapter knows its model's prices (left out rather than counted short). Records are made by adapters only (see Sub-agents). An adapter that learns an agent's name late renames its record (`Store.renameAgent`); a record already under that name without `ref` (made by an earlier CLI) is merged into it, keeping its goal, summary, branch, commit and `after` | hooks; `agent-desk agent` adds to them |
| `agent-briefs/<session>/<launch>.md` | The whole brief a sub-agent was launched with, by its launch id (`Agent.launch`), cut to 32 000 characters: the card's brief shows it for an agent that did not finish. Archived and deleted with its session | the adapter at the launch |
| `results/<result>.json` | `Result`: title, summary, status, local URL, image ids, before/after pair, assumptions, taste decisions, checks, when it was seen (`seenAt`) | `agent-desk result` |
| `images/<image>.<png\|jpg\|webp\|gif>` | a copy of each reported image, and each image the developer attaches to an answer or message on the page; type checked by its first bytes, 20 MB at most. One the developer attached is there for the session it was sent to: it is deleted for good (not archived) once every answer and message showing it belongs to a session that ended more than 24 hours before, ended meaning its record says `ended` (from `endedAt`) or its process is gone (from `goneSince`, never from `updatedAt`: a session idle for days whose machine restarts keeps them a full day after the desk finds it gone), and, for a session that `continuedAs` another, every session along that chain ended so (one that cannot be read keeps them; one in neither the store nor its archive, which may never have registered with the desk, has ended only once the session before it ended over 90 days before: 60 to be archived and 30 there, so it may have been deleted from the archive); an answer counts by its question's session, and a session whose live record cannot be read keeps them, whatever an archived copy of the same id says. One a result or an open question also shows stays, and the answers and messages keep its id, so the page draws it as «Image deleted» (the desk answers 404 for it). A result's images, and one that nothing live shows (attached and never sent), are archived with the rest after 60 days. Both run when the server starts and every 6 hours (`tidyStore`); a record that cannot be read, while it could show an image of a session not ended, holds every deletion until it is fixed (the archive moves no image while any record that could show one cannot be read), and an image that cannot be deleted is reported and tried again at the next run | `agent-desk result`, the page |
| `services/<service>.json` | a local server the session named, its URL, and `detected` when its port was listening in the session's processes as it was named (see Local servers) | `agent-desk service` |
| `metrics/<session>.json` | what the session's status line shows; every field optional. `suggestion` is a command its adapter suggests now (`reason` `context-full`, its context nearly full); `coldResume` is what its adapter knows of a cold cache: when it knows the model's price, `costUsd`, what writing the whole context back to the cache costs (a `command` an older record carries is not read). Once `cacheExpiresAt` has passed on a context of 150 000 tokens or half its window, the page suggests no command but «Continue in a new session» (the start window in the session's project, its message `go on with #<card id>` of the card it holds, which passes to the new session: `card-takes/`), with that cost, decided as time passes since an idle session's status line is not refreshed. A session that ended or whose process is gone is suggested no command | status-line wrapper, hooks |
| `notes/<session>/<key>.json` | an adapter's own note on the session, opaque to the desk and validated by the adapter that reads it, under a lock (`Store.updateNote`); archived with the session. The Claude Code adapter notes, per sub-agent (`usage-<agent id>`), how far it read the agent's transcript and what it summed there, so each hook reads only what was written since | adapter hooks |
| `inbox/<session>/<question>.json` | an answer given on the page, waiting for the session (`message` when it is a message to the session rather than the answer to a question it asked; `messageId`, the developer's message in the conversation that shows it); an unreadable one is set aside as `.<name>.rejected`. A taker claims it by renaming it to `.<name>.<pid>.<ms>.<random>.taken`; the desk, while it edits or deletes it, to `.<name>.<pid>.<ms>.<random>.held` (`<ms>`: when it was claimed; claims named without it by older versions go by their ctime), so of the two only one ever has it. An entry is kept in the inbox only while its question still holds the answer it carries (same `at`, and not an answer typed in the terminal): one withdrawn or deleted while held is removed, not put back. A claim whose process is gone, or older than 2 minutes (a hold whose rollback failed), is recovered by the next take, edit of that entry or state: put back with the text its question holds (its message and the record of what was sent while the session worked too), or removed when the question no longer holds it, finishing a delete stopped part way when the claim was a `.held` one (its message leaves the conversation); when a step of that fails it is put back as it was found, or with the text its question holds once that was written (its message in the conversation then still shows the old text), and why goes to the error log. A hold claims the entry afresh right before its change and again before writing it: one recovered before the change is refused with nothing changed; one recovered during it was put back or removed in line with the question, which carries the change, and is never written back twice | the page |
| `inbox/<session>/.listener.<pid>.json` | a process waiting for that session's answers: `pid`, `start`, `since`, `checks` while it also reads how the checks of the turn's end ended, `turn` for the waiter of the turn's answers (not a permission prompt's or a dialog's hook), and `questions`, the ids of the permission prompt or dialog questions a hook waits for: the desk takes an answer to one of those only while a live listener names it | the adapter's waiter |
| `notices/<session>/<key>.json` | `BoardNotice`: what the desk tells the session about a card the developer moved on the desk (Project boards) or continued in another session, its lock passed there (`passed`), one per (session, card), `<key>` the sha256 of the project and the card's title; never an inbox entry, so it wakes nobody. Every change to `notices/` (a move's write, a lock's rewrite, a take, a pass, a move to another key, a recovery, a drop) runs under `.notices.lock` in the store's folder, taken after a board's lock and never before it: the desk and the CLI wait 5 s for it (past them, a session's board write the CLI would refuse once for a notice fails, nothing written, to be run again), a hook 1 s (SessionEnd's has 2 s in all), and a hook that cannot take it leaves the notices as they are for its next step or the next pass, said. Taken by reading and removing it under that lock (`Store.takeNotices`), an unreadable one set aside as `.<name>.rejected` (`.<name>.2.rejected` and on: none is set aside over another). A claim, `.<name>.<pid>.<ms>.<random>.taken` or `.held`, is left only by an older desk's taker killed mid-take, as this desk claims none: the next locked run puts it back, no longer giving the card back (`yours` false), joined with one written over it since (`joinNotices`: the later, from where the earlier left the card, or none when that puts the card back where the session knew it, locked by it), the claimed one set aside as `.<name>.left.rejected` when it cannot be read; the join is decided in `<claim>.joined` before either goes, so a run stopped at any step is finished the same by the next, whatever order it reads the folder in, and until it is the notice at the file is neither taken, passed nor moved, nor written (a lock's rewrite is left out, said; a move's notice too, the desk's answer naming the sessions it did not tell, to be told in their terminals; a file with only a dead claim left is written, its recovery joining it as the newer), no notice is passed or moved onto it, and no other claim of that file is recovered; one claimed by a live process stays its. Passed to the session a retired id's conversation went on as, and moved to another key (a card renamed, deleted or archived, the undo), each by one rename; dropped when the session ends, is forgotten, or by the server's tidy pass for a session that ended without its end hook | the server, at the developer's move or undo; the CLI, clearing `yours` on the others' notices of a card a session's write leaves locked by it |
| `.inbox-pending` | present while any inbox holds an entry or a claim on one (`.taken`, `.held`), so a hook that runs on every tool call tests one file | the store |
| `messages/<session>/<message>.json` | `ConversationEntry`: each turn's last message, what the session wrote between its tool calls (marked `step`, when its adapter can tell), both with how far the adapter had read once they are added (`stepsRead`, which is not sent to the page), each answer of the developer (typed or from the desk; one from the desk edited before its session took it has `editedAt`, one sent from a session's conversation on the page the `sendId` it was posted with, one not typed into its terminal because the terminal's input line held text `lineBusy`, one typed there whose input line did not show it sent `typedUnsent`), and what another session (`from: "peer"`) or one of the session's agents (`from: "agent"`) sent it, with the `sender`'s name when its adapter knows it: never the developer's words, so they answer no question; and, as no message, each compaction of the session's context once done (`compaction`, with its `trigger` when its start was seen; `from: "session"`, empty text and nothing else, refused otherwise), which the page draws as a line across the conversation at that time; the latest 500 per session | hooks, the page |
| `projects/<project>.json` | `ProjectScan`: the project's checkouts (main and git worktrees) with branch, head, size on disk (absent until first measured), whether merged into the main branch (`cherryPicked` when only by patch-equivalent commits), commits ahead and behind, its branch's `upstream` and the commits not pushed to it (`unpushed`), or `noUpstream`, uncommitted files (`dirty`), last commit subject and time, the live processes working in it (`busy`) and what failed reading it (`error`); the branches its agents were said to work on that no checkout has (`branches`: whether each exists, and where it stands); when git was read (`measuredAt`); total and the day's starting total (see Branches) | `agent-desk scan` (started by adapters at the end of a turn and when a sub-agent stops), `agent-desk status`, the `PreCompact` hook |
| `card-takes/<session>.json` | `CardTake`: the card a session the desk starts at «Continue in a new session» takes from the session that held it (`project`, `card`, `from`, `at`), under the id the desk gives the new session; written by `POST /api/start` (body `takeFrom`, `card`: only for a new session, from a recorded session still running, in a folder of its project) before the window opens, removed if it does not open; `at` dated by the store. Taken once (claimed) by the new session's first `SessionStart`, when the card's lock passes to it only while `from` holds it still (`passCard`, under the board's lock), and `from` gets a board notice saying so (`passed`); a record read at a later start (a resume), or older than `STARTING_KEPT_MS` (5 minutes, `src/web/input-rules.js`), is dropped unpassed, said so, and the tidy pass drops those no session read in that time | the server's start, the adapter's `SessionStart` hook |
| `reviews/<review>/review.json` | `Review`: title, project, the session that published the latest round, every round (`n`, `at`, `sessionId`, `bytes`), progress parsed from the page's counter, when its saved state last changed and from where (`local`, `remote`), whether the page has handed over the text it copies (`hasSummary`), each send (with the developer's `note`, when one went with it), the last read through the CLI (`collected`), `openedAt`, the round answered in the terminal (`answered`: `at`, `round`), `closedAt`, `closedReason`, `closedBy`, the open reviews a page opened in the browser may continue (`mayContinue`), the earlier rounds with late answers (`late`: `round`, `rev`, `at`, and `seenRev`, `seenAt`, `seenBy` once the session got them) | `agent-desk review`, the page |
| `reviews/<review>/round-<n>-answers.json` | `ReviewState` of round `n`'s whole saved state (the page's keys, its option marks, its copied text) and its `applied` (as in `state.json`; kept also when the round saved nothing, which then has no answers), kept when round `n + 1` was published | `agent-desk review` |
| `reviews/<review>/round-<n>-late.json` | `LateAnswers`: what round `n`'s page changed after round `n + 1` was published (`changes`, each key's last value, `null` when removed; `cleared`; `summary`; `rev`; `applied`, as in `state.json`), apart from `round-<n>-answers.json` | the page |
| `reviews/<review>/round-<n>.html` | the page of that round, its images inlined; the last 5 rounds are kept | `agent-desk review` |
| `reviews/<review>/state.json` | `ReviewState`: the page's `localStorage` (`data`, string to string), the text it copied (`summary`), `rev`, one more at each accepted write, `round`, the round it is of (an earlier round's reads as empty), and `applied`, `{ <sender>: <id> }`, the last change applied in that round of each sender, at most 256, the one that wrote least recently let go first (Saved state), never shown to a page or a session; never in `DeskState` | the page |
| `seen.json` | when the developer last marked everything as seen, which earlier versions of the page did: results recorded before it are still not new; nothing writes it now, each result keeps its own `seenAt` | earlier versions of the page |
| `review-alerts.json` | `{ "since": "<ISO time>" }`: only a review round published at or after it calls the developer while not opened (see Reviews). Written once, when a desk starts or a review is published on a store without it, before that round's time, so the rounds left unopened before reviews called stay quiet; publishing only creates it, never reads it. The server reads it again whenever the file changes; a malformed one is named in the state's `problems` (delete it: it is written afresh at the next look) and, until then, the cut-off is when the server found it so (its start, if it was so then), kept in memory only | the server, or the first publish (`Store.publishReview`) |
| `plan.json` | per plan window label (`5 h`, `7 d`, as the provider names it), its windows oldest first, the last the current one: `resetsAt` and a sample (`at`, `percent`) each time the percentage rose a point or more. A new reset time starts a window; the last four finished windows are kept, none that reset more than 35 days earlier. A label holding one window object instead of a list (the format of earlier installs) is read as its current window | the server, from the freshest metrics |
| `replies.json` | `{ "replies": ["…"], "rev": n }`: the developer's saved replies, at most 20, each trimmed, non-empty, at most 500 characters, one line (the editor holds one per line) with no control character but tab and no bidi or invisible one (`\p{Cf}`, default-ignorable code points such as U+200B–U+200F, U+202A–U+202E, U+2066–U+2069, U+FEFF, lone surrogates, U+2800, but not the joiners and selectors of an emoji a board title takes: `hiddenIn` in `src/web/input-rules.js`), no duplicates (`readSavedReplies`, whose refusals name a reply by its line in the editor, from 1); `rev`, raised by each save, 0 in a file written before it was kept. An unreadable file reads as none at `rev` 0, its reason logged by the server and shown in the editor; a save replaces it | the page (`PUT /api/replies`) |
| `board-losses.json` | `{ "losses": [BoardLoss], "settled": [{ project, id, from }] }`: the cards hand edits took off the boards (docs/board.md › Ids and hand edits), one per (project, card id): `title`, `column`, `at` (board.md's mtime), `lines` (the lines of every card that carried its id, as the desk last wrote them, all that putting it back needs), `from` (the sha256 of that text), `kept` (the `outside/` file of the board that text was copied to, when it was; pruned with the 50 latest, it may be gone); and the latest 200 answered, never shown again for the same text. A loss whose card is back on its board ends at the next write. Every field is checked on read; a file that cannot be read is named in `problems`, none shown, and never written over: a board write that finds a card to keep is refused until it reads again, and removing it forgets the notices it held | every board write (the CLI and the server, under the board's lock): it keeps the cards it finds and ends those back; the developer's answer |
| `closed-projects.json` | `{ "projects": [{ "name": "…", "closedAt": "<ISO time>" }] }`: the projects the developer closed on the desk, each by its name (as a session's `project.name`: non-empty, at most 200 characters) once, with when. Which of them are closed now is derived at every read (see A closed project), so an entry may be out of force for a few seconds: the server's 5 s timer takes it out of the file, which records that the project came back, as does every close or reopen. A file that cannot be read is named in the state's `problems`, every project showing meanwhile, and is never written over: closing or reopening fails, saying so, until it is fixed or removed | the server: when the developer closes or reopens a project on the page, and its timer when a project came back by itself |
| `secret` | per-install secret for the page's writes | the server, on first start |
| `logs/errors.log`, `logs/errors.log.1`, `logs/errors.recent.json` | what failed, one line each: `<ISO time> <source> <message>`, `source` `server` (every failure the server reports, also written to its stderr: a request handler that threw, with its method and URL and the stack; a tidy pass, the watch, push, plan usage, the saved replies unreadable, once while the same problem lasts; and an error that ended the desk, uncaught or a promise rejected with no handler, which Node then prints and exits on as always), `page` (`POST /api/errors`: `<device> <page path>: <message>`, ` (N times)` when the page met it N times before it sent it), `cli` (a command that failed, `<command>: <why>`: with its stack, or only the reason when the input was refused; a desk that could not start is `serve: …`; and a command's crash) or `adapter` (a provider's hook or status line that failed, `<command> [<event> (session <id>)]: <why>` with its stack, and answers delivered to a session that could not then be marked as working, kept once they are handed over; the hook still exits without blocking the session). A `cli` or `adapter` writer never waits for the lock below: whoever ran it waits on its exit (Claude Code reads a hook's result only then), so with the lock taken its failure stays on stderr only, which it says in one line, except on a hook's exit code 2, whose stderr is the session's input and says nothing of the log. A backslash in a message is written `\\`, a line break `\n` and every other control, bidi or invisible character `\u{…}`, and a message is cut at 8000 characters, between characters, never inside an escape. Each writer holds `.errors.log.lock` while it checks the size, renames a log that would pass 1 MiB to `errors.log.1` (replacing the one before) and appends (a request's lines under one hold), and a reader holds it while it reads both files, so lines never mix, the two files hold at most 2 MiB and a rotation never falls between the reads (`src/store/error-log.ts`). The same message from the same source within 10 minutes of its line is only counted (a page's entry with all the times the page counted), in `errors.recent.json` (0600, written atomically under the same lock, after the lines: for each error a hash of its source and message, when its line was written, when it last came, how many more times, and its text once it came again; at most 200, the oldest closed first), and at the first append after those 10 minutes one line says `<message> (N more times until <last>)`. A `cli` or `adapter` line past 1/64 of the log's size (16 KiB) in a minute is dropped, said once that minute: a backstop, kept in the same record, for text that differs at every run, so a short-lived process failing at every run (a status line each second, a hook at every tool call) takes over an hour to rotate the server's own lines away. A record that cannot be read, or whose text holds a character the log escapes, is replaced by an empty one, which the log says. A log that cannot be written is said once on stderr, until it can be; a record that cannot be saved after the lines is said too (until it can, a repeat may go uncounted or be written twice) | the server, the CLI, the adapters |
| `compile-cache/` | Node's compiled code of the desk's own TypeScript, kept between runs so a hook does not strip its types again (about 60 ms of each hook, measured 2026-11-17); Node checks each file's source and recompiles what changed | `bin/compile-cache.mjs`, preloaded by every command |

Ids match `^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$` before they become a path segment, and every resolved
path is checked to stay inside the store.

### Concurrent writers

Hooks, the CLI and the server write the same files from different processes.

- Every write goes to a temp file in the same directory, is fsynced, then renamed over the record:
  a reader sees the old record or the new one, never a partial one. Temp and lock files start with
  `.` and are ignored by listings.
- Read-modify-write cycles hold `.<record>.lock`, created exclusively and holding a random token.
  A lock older than 15 s is taken as abandoned and taken over by renaming it away, which only one
  process can do; a lock is released only by the holder of its token.
- Which agent record follows which agent (`ref`) is decided under one lock per session,
  `agents/.<session>.json.lock` (`Store.withAgentsLocked`), with record locks taken inside it,
  never the other way round. Two records found on the same `ref` become one
  (`Store.mergeAgent`): goal, summary, branch, commit, `after`, `launch` and type from the record
  kept, else from the other; state, activity and failures from the one updated last; the earlier
  start.
- Open questions and closed ones are kept in separate folders, so the hooks that run on every turn
  read only what is open.
- An answer in an inbox is claimed by renaming it before it is read, so each answer reaches exactly
  one waiter.
- Answering from the page closes the question first and writes the inbox entry second; if the
  second step fails, the question is reopened.
- An answer or message posted with a `sendId` is checked against the session's conversation and, for one
  older than all it keeps, the answers of its items (`answer.sendId`), and delivered under one lock per
  session, `messages/.<session>.sends.lock`, so two posts of it deliver it once; a delivery that fails
  takes the id back out of both.
- Answers typed into the terminal: an answer or message from the page, text only, to a session whose
  adapter describes its input line (`typedInput`), in a registered, live tmux pane whose process is the
  session's or an ancestor's, while the session's process, that very one (its recorded start time), holds the
  foreground of the pane's own terminal and is not stopped (`/proc/<pid>/stat` of it and of the pane's process:
  the same controlling terminal, the session's process group the one in its foreground, its state not `T`;
  so never a terminal the pane's program draws inside its own, as vim's `:terminal`), and not to a permission
  prompt, a dialog or a form drawn over the input line (`overInput`), nor while the session has one of those
  open, is typed into that pane as the developer's own prompt (`.claude/rules/security-keys.md`,
  `src/core/typing.ts`): one bracketed paste (`tmux load-buffer` from stdin, `paste-buffer -p -r`) and Enter,
  only while nothing waits in its inbox, the pane is in no tmux mode and a capture of it with its styles
  (`capture-pane -e`, used for nothing else) shows the input line empty: its mark at column 0 between the
  screen's last two rules, drawn from column 0 across the pane's width, followed by nothing but blanks and
  dim text (the tool's suggestion). The foreground is checked again just before the paste and just before
  Enter, which is not sent if it was lost (the message then marked `typedUnsent`). Never a text
  with a control or invisible character but a line break, starting with one of the adapter's command marks,
  ending in `\` or in a word starting with one of its completion marks (`completes`): the Enter after those
  would not send them. Then it is not put in the inbox: one or the other, never both, so no hook delivers it
  again; once the paste may have reached the pane, a failure is logged and never retried. After Enter the
  input line must read empty within 1.5 s of the paste (its settling, the checks, Enter and the reads, tmux's
  time included); else the message is marked `typedUnsent`, as it may stand there unsent, shown on it in the
  conversation as a send that failed is (without Retry), and the desk's answer to the post carries
  `typedUnsent: true`, which the page says on its status line. The session marks it in `deskTyped` before the first key, and its adapter takes the prompt it
  arrives as for the desk's answer (`Store.takeDeskTyped`), not for one typed in the terminal: a prompt that
  is or ends with one of those texts, or several in a row joined by line breaks (prompts queued together);
  what precedes them is the developer's prompt. Otherwise it goes to the inbox as above.
- A process reads each record once: a later read of the same folder (`Store.readAll`) reuses it,
  frozen, while its file keeps the same inode, size and modification time to the nanosecond, which
  every write changes, being a new file renamed over the old. A folder read with no failure whose
  modification time was over 5 s before the read is reused whole, without listing it or checking
  each file, while its inode and modification and change times stay: every rename into it changes
  them, and the 5 s leave a change within the same tick of the file system's coarse clock no way to
  keep them. A file changed in place, which no writer of the store does, is therefore seen only once
  its folder changes. A folder with an unreadable file is read again each time, so its problem is
  reported at every read.

## Sessions and their terminal

The adapter records the session's own process (`process.pid` with its start time) and its ancestors.

- **The CLI finds its session** by walking its own ancestors to a registered, live session process,
  so a session never passes its id. `--session ID` or `AGENT_DESK_SESSION` override it.
- **"Go to session"** is `vscode://agent-desk.agent-desk/focus?session=<id>`, built by the page from
  the validated session id when the session's terminal program is `vscode`. The extension shows the
  terminal whose shell process is one of the session's ancestors.
- **Liveness:** a session still marked running whose process is gone (or whose pid now belongs to
  another process, by start time) is shown as such.

## Projects

A session's project is the folder it was started in, as given, with one exception
(`src/project/locate.ts`, used by adapters and `agent-desk scan`): a folder inside a linked git
worktree belongs to the repository's main checkout, so `~/shop/.claude/worktrees/x` and
`~/shop-feature` are both `~/shop` (`project.dir`, and so the same `ProjectScan` id), with the folder
the session works in kept as `project.worktree`. A subfolder maps to the same subfolder of the main
checkout. The rule reads git's files and runs no git command:

- the nearest `.git` above the folder is a file `gitdir: <common>/worktrees/<name>`, that folder
  holds `commondir` (naming `<common>`) and a `gitdir` file pointing back at this `.git`;
- `<common>` is a folder named `.git` whose parent's `.git` is that same folder: the parent is the
  main checkout (symlinks resolved).

Anything else keeps the folder as its own project: a main checkout, a submodule (its gitdir, under
`.git/modules/`, has no `commondir`), a worktree of a bare repository or of a repository whose git
folder lives elsewhere (`--separate-git-dir`), and git files that are missing, unreadable or
inconsistent.

## Sub-agents

An adapter records each sub-agent from the session's own calls and its provider's hooks, with no
call of the model; Claude Code's is in `adapters/claude-code/README.md`. A message the session sends
an agent works the same record again, its stop ends it, and the session stopping an agent ends it as
done, "Stopped by the session" (done, not failed: the session meant it, and ended records are told
apart by their activity). At each turn's start and end, a record still open with no sub-agent running
behind it is done, "Not seen running", so no record says it works when nothing does.

`agent-desk agent` adds only what the hooks cannot know (`--summary`, `--after`, `--branch`,
`--commit`, `--state blocked --activity "<why>"`) to an existing record of the calling session
(`Store.reportAgent`, under the agents lock):

- **Which record:** the one named after `"<description>"` (its record's name, or the description it
  was launched with, compared as their slugs), the latest launched or resumed (`resumedAt`) when
  several are; without it, the session's latest launched or resumed.
- **None matching** is an input error (exit 2) saying no such sub-agent was launched and listing the
  session's; nothing is made. A workflow's agent is found once it started and its label is known.
- **`--after`** names other agents of the session the same way; one that matches none is an input
  error. They are stored by record name.
- **`--state`** cannot change an ended record (`done`, `failed`): its state belongs to the hooks.
- **`--branch`** is needed only for an agent that works on a branch outside a linked worktree of the
  project: the adapter records an agent's `worktree` from its calls' folder (or, for an agent
  working from outside one, from the folder a call names inside one: a file, a search path, a
  leading `cd`) and, at each of those calls, the branch checked out there (`branch`, with `branchFromWorktree: true`), read from git's own
  files (the worktree's `.git` file, then its `HEAD`; `checkedOutBranch`, `src/project/locate.ts`),
  no git command run. It follows a branch switched in the worktree, keeps the last one while the head
  is detached (a rebase) and once the worktree is gone, and takes only plain branch names. A branch
  the session reports replaces it for good (`branchFromWorktree` goes), and a later call leaves the
  reported one as it is.

## Local servers

The server shows as a running session's services the TCP ports in LISTEN state held by the
processes it started through a shell (`src/core/ports.ts`), named after the command
(`python3 -m http.server`, `vite`, `next dev`), at `http://localhost:<port>/` (`127.0.0.1` for a port
bound to that address only; a port bound to any other address is left out). It reads only the
session's process tree, from its recorded pid down (`/proc/<pid>/stat`, `/proc/<pid>/task/<tid>/children`,
`/proc/<pid>/fd`, `/proc/<pid>/cmdline`), and `/proc/net/tcp`, `/proc/net/tcp6` and `/proc/stat`; it
runs nothing and binds nothing. A direct child of the session's process that is no shell (a tool
server the provider runs for itself) is left out with its own children. A detected server is not
stored: it goes from the page when its process stops or the session ends.

`agent-desk service <name> <url>` stays for two cases: naming a detected server or giving its path
(the stored service, marked `detected`, replaces the detected one of its port and goes when that port
closes), and a server the scan cannot see (a container's port, owned by the container runtime; a
server started with `nohup … &`, which leaves the session's process tree when its shell exits),
shown until `--stop`.

## Branches

`src/project/scan.ts` reads each checkout with git (`src/project/git.ts`): `git -C <dir> --no-optional-locks`
and a fixed argument list, no shell, 10 s per command, never writing in the
repository. Per checkout: `worktree list --porcelain`, `log -1` of its head, `rev-list --left-right
--count <base>...<head>`, `<base>` the main checkout's head as `worktree list` gave it (one commit for
the whole scan, so a main branch that moves mid-scan is not counted against two heads), and, when the head has commits the base
lacks, `rev-list --cherry-pick --right-only --no-merges --count <base>...<head>` (and, when that is
0, `log --right-only --no-merges --name-only <base>...<head>` for which of those commits change no
file), `status --porcelain=v1 -z --untracked-files=normal` for its uncommitted files (the checkouts
nested in it excluded by pathspec, so a worktree under `.claude/worktrees/` is not one of the main
checkout's), and for a checkout on a branch, `rev-list --count <upstream>..<head>` against the
upstream that one `for-each-ref refs/heads/` per scan lists. A head is `merged` when it is an
ancestor of the base or when each of its commits the base lacks has a patch-equivalent commit there
(landed by cherry-pick: `cherryPicked`, which `git branch -d` refuses); `ahead` counts only the
commits with no such equivalent, merges left out, and `behind` every commit of the base the head
lacks. An empty commit is equivalent to any other empty one and a merge to none, so neither counts
as landed: a head whose other commits all landed but that has empty commits or merges of its own (a
merge's resolution may hold changes the base lacks) is ahead by those, never `cherryPicked`. A checkout whose
branch has an upstream carries its short name (`upstream`) and `unpushed`, absent when that ref is
gone; one without says `noUpstream`. The page and `agent-desk status` say "no upstream" only of the
main checkout (agents' branches never have one) and nothing when everything is pushed. An agent's branch
(see Sub-agents) that no checkout has, such as one whose worktree was removed after it merged, is looked up as `refs/heads/<name>` (`rev-parse
--verify --quiet`), only when the name is a plain ref name. A command that fails or times out leaves
its message in that checkout's `error` and in `problems`; the others are read all the same. Reading
the upstreams is apart: a failing `for-each-ref` is said once in `problems`, and a failing
`<upstream>..<head>` once per checkout there, each checkout keeping its other state with no
upstream fields.

`busy` names, by command, the processes a live session started through a shell (its commands and
its agents', the rule Local servers follows: not the tool servers its provider runs as its direct
children, such as MCP servers, nor anything outside its process tree) whose working folder
(`/proc/<pid>/cwd`) is in the checkout and in no checkout nested in it, reading only the `stat`,
`task/<tid>/children`, `cmdline` and `cwd` of those trees. Shells, the scan itself and the desk's own
helpers are left out, with what they start: a process running a
script of the desk's install (`src/`, `adapters/`, `bin/`), `agent-desk` or `agent-desk-claude`, or a
shell whose `-c` script runs one of those as a command (a hook's).

An agent waits for the machine (`waitingFor: "machine-load"` on its record in `DeskState.agents`,
never stored) while a process of its session's own tree runs the load gate with its working folder
in the agent's checkout (its row in the session's branches, the deepest checkout of the scan holding
the folder): a script whose basename is `load-gate.sh`, run directly or as a shell's script file, its
first argument past the shell's options and their values (`-o pipefail`, `+O extglob`, `--rcfile
<file>`, `--init-file <file>`, up to a `--` or `-`); never a shell's `-c` command string, in any
option cluster, nor one reading its input (`-s`), since the gate such a shell runs shows in /proc as
its own process (`runsLoadGate`, `src/project/busy.ts`). The gate is seen only while it runs as a
process of its own: a script with a shebang, run by its path (from a shell's `-c` command too), or a
shell given it as its file. A sourced gate (`. load-gate.sh`), or one without a shebang that a `-c`
shell runs in a subshell, never shows its name in /proc, and its agent shows as working. An
orchestration's gate blocks, sleeping, before a heavy command while the machine is loaded. The server
reads it at every state, since a scan runs too rarely for a wait; only a `working` agent with a
checkout is marked, and the page shows it waiting for the machine's load, neither working nor quiet. The rules of `busy` hold but
for shells, which count here, since a shell runs the script.

Sizes are walked at most hourly by the background scan; `agent-desk status` reads git
only, keeping known sizes. One scan of a project runs at a time (`claimScan`); a status read while
another runs reads git without storing it.

A session's rows (`sessionBranches`, `src/core/branches.ts`, sent as `DeskState.branches` and printed
by `agent-desk status`): the main checkout, each of its agents with a `worktree` (the deepest
checkout holding it) or a `branch`, then the project's other checkouts; one merged, clean and idle is
only counted (`hidden`). An agent whose checkout or branch the scan does not list is `missing` when
the scan ran after the agent last changed, else `unread`. A finished agent (`done`, `failed`)
whose branch or checkout is `missing` was integrated and deleted: it is only counted (`gone`), so
"branch not found" shows only for an agent still open. The page shows `checkedAt` as the rows'
age.

The project's worktrees dialog copies, never runs, one line per merged checkout: first a check that
the checkout's own `HEAD`, and its branch when it is on one, still point at the head the scan found
merged (else the line prints on stderr which checkout it kept and exits non-zero), then `git
worktree remove` (which refuses a checkout with changes), then `git branch -d` for a branch merged
as an ancestor, or `git branch -D` for one landed by cherry-pick, each step only once the one before
succeeded: a checkout or branch that moved since the scan, also a checkout that left its branch for
commits of its own, is left whole.

## Project boards

`boards` in the state holds every board (`docs/board.md`) under the boards root and the board of each
project the sessions work in, one per project, sorted by name: a session's `project.name` is the name
`agent-desk board` finds its board by, and a name no board can have (`my shop`) gets none. The root's
folders are listed only when it holds its mark (`.agent-desk-boards`): one folder per project, files
beside them (their locks) and names no project can have skipped, a link listed so that its read refuses
it; a root that cannot be listed is a problem, a missing one lists nothing. Each is `DeskBoard`
(`src/core/protocol.ts`), the shape `agent-desk board show --json` gives without `file`:

| Entry | When |
| --- | --- |
| `{ project, exists: true, title?, columns, updatedAt, archived, boardId?, lost, twins, foreign }` | the board was read; `updatedAt`, its file's mtime; `archived`, how many cards its archive (`archive.md` beside it, docs/board.md) holds, 0 with none; what its ids say (`BoardIds`, docs/board.md › Ids and hand edits): `boardId`, its own id once `board.json` exists; `lost`, the cards hand edits took away waiting for the developer's answer (`{ id, title, column, at }`); `twins`, each id two cards carry with their lines (`{ id, lines }`); `foreign`, ids written on it by hand that the board never gave, the developer's to choose; or, instead of those four, `idsUnreadable`, why `board.json`, `board.last` or `history.jsonl` could not be read, also in `problems`. Each card carries its `id` once a write gave it one |
| `{ project, exists: true, title?, columns, updatedAt, archiveUnreadable }` | the board was read, its archive refused or did not parse (`loadArchive`'s reason): never counted as empty; `problems` names it with its file |
| `notes` or `notesUnreadable`, beside either of the two above | `notes`: when each card's note was last written (`cards/<id>/note.json`'s mtime in ms, by card id; a card with no note left out), so the page reads a note again once a write from a file changed it; `notesUnreadable`: a card's folder refused (a link, not a folder), named in `problems` |
| `{ project, exists: false, title, columns }` | no board yet (nor, maybe, a boards root): the four columns empty, no problem |
| `{ project, unreadable }` | the board or its root was refused or did not parse (`loadBoard`'s reason); `problems` names it with its file |

Beside a board that is not `unreadable`, each mark of a card archived or restored by a change a hand
edit cut short (`outside/cut-<time>-<rand>.md`, docs/board.md: the card may be in both files or in
neither) is named in `problems`, with what to do, until the developer removes it (`cutMarks`: plain
files of that name only); an `outside/` that is not a plain folder is a problem too. The cards of the
two files are never compared: a title-only card archived and added again is no problem.

The page finds a session's board by its `project.name`, its card by `lock` equal to the session's id
(`cardCarrying`, `src/web/board-status.js`: its first, In progress first, then Waiting, To do and Done;
in the desk's state each lock names the session that holds the card today, the one its conversation went
on as when it continued under another id: `heldToday`, docs/board.md › Locks),
and whether the work of the checkout the session works in is pushed by that worktree's `unpushed` and
`noUpstream` in `projects` (`projectOf`, `src/web/projects.js`), said beside its branch in the window. A
session is running or not by its lock: not running means ended, gone, or one the desk does not know (the
lock rules count it ended, so any session may take the card). A card of Waiting or In progress shows its
title (cut to two lines, whole in its tooltip) and one line under it: in Waiting, what it waits for, and
beside its title how the session it carries stands while that session runs (its title in the tooltip,
opening it); a lock whose session is not running is not said there. In progress, the cards one running
session holds one after another are drawn as one card (`joins`, `line`, `src/web/board-status.js`) with
one line under the last: its agents not finished by their descriptions, a row each with its time once
unfolded, else its own turn in words, else how it stands; never a tool call. A session's unread message
is its New mark alone, the message in its tooltip. In To do and Done a lock is tagged with the running
session holding it or "Its session ended", which opens the card beside that session's conversation while
the desk still has the session. A card In progress no running session works is drawn as left, never as
work under way: a pause mark in place of the ring, since when its session left it (`endedAt`, else
`goneSince`; "Its session ended" when the desk cannot tell, "No session works it" with no lock) and how
many of that session's agents did not finish (`markOf`, `Left`, `src/web/board-status.js`). In the
desk's state the agents a session that ended, or whose process is gone, left at work are `idle`, stopped
when their session was (`stoppedWithSession`, `src/server/server.ts`): the store's records are not
changed. To do is drawn as a list: one line a card, its title cut (whole in its tooltip and in its window)
after its place in its project's To do, which is its priority. Board text is drawn as text, and `[[path]]` links as plain text. The desk's state only reads boards: it writes nothing under the
boards root, makes no missing root or folder, and runs no process (`loadBoard`, `src/board/file.ts`).
Every state reads each board again with all of `loadBoard`'s checks, so any change (an edit in place
within one mtime tick, a permission, a `.git` put in its folder) shows at the next state: at the latest the 1.5 s check of How
the page follows the store, as the boards root is not watched. An entry stays the same object while what
was read is the same (the same reason it is unreadable, or the same text and mtime), so an unchanged
board leaves the state's version as it was.

### Project colours

Each project has a colour of its own, a small square beside its name. A project with a board keeps one,
`color.json` beside the board (docs/board.md), and the state's `projectColors` gives those kept, by
project, as `#rrggbb` checked when read, a closed project's too. The desk's server gives a board without
one its colour as it starts, before it answers, and every 5 s after (`giveColors`, `src/board/color.ts`);
a read of the state writes nothing. It is written once, under the board's lock and only where there is
none, so nothing changes it after: not a project arriving, closed or reopened, a session archived, a
restart, nor two servers giving it at once (the first written stays).

- **Drawn** (`pickColor`, `src/web/color-rules.js`): of 256 random colours within the limits, the one
  most different (OKLab distance) from those the other boards keep. The limits: a contrast of 3:1 with the
  light theme's `--bg` and the dark one's `--raise`, the hardest grounds it stands on; 20° from every
  state's hue; and enough chroma not to read as grey.
- **The boards of a desk that kept none yet**: each stays as it was shown (five colours handed out by the
  age of each project's first session) unless an older project has that colour; those are drawn.
- **No colour kept** (no board, one made less than 5 s ago, or a file that does not read): the page works it out
  from the project's name (`nameColor`), away from those kept and from the other names'. It may move when
  a colour near it is kept; no board is made for it.

### The developer edits a board

The desk writes a board only at the developer's own action on the page: moving a card, adding one,
deleting, archiving or restoring one, changing one in its window, saving the board's whole text from
«Edit file» after its review, putting back a card a hand edit took away, or undoing the last of those (`src/server/board-moves.ts`, the one module of the server
that writes a board). Each kind of edit is an entry of `BOARD_EDITS`, named as its route ends, which reads
its own body; all are written through the board writer (`changeBoard`, `src/board/file.ts`) as
`{"desk": true}` in the history, with `create: false`, so the desk never makes a root, a project's folder
or a board, and a board another writer holds is waited for 250 ms at most (the wait blocks the server),
then refused with 503. It runs no process.

| On the page | Route | Who is told |
| --- | --- | --- |
| a card dragged, or moved from «Move to…» | `move` | the session holding the card before or after (What the session learns) |
| «+ Add» in To do's head, or in a chosen project's header: one line at the top of To do, Enter adds and the line stays for the next, Escape or a press outside closes it; with several projects shown, a chip in the line picks the project, among those whose board exists | `add` | nobody: no session holds a new card |
| «Delete» in a card's window, one click with no question; off, saying why, while a session still running holds the card | `delete` | nobody: the card had no running holder |
| «Archive» in a Done card's window; off, saying why, while a session still running holds the card | `archive` | nobody: the card had no running holder |
| «Restore» beside a card in the archive's list, which «Archived · N» at Done's foot opens in the large window; the window closes, so the bar that says it is in view | `restore` | nobody: nobody holds an archived card |
| «Save N changes» in «Edit file», which the project's «⋯» menu opens between «Archived» and «Close project» in the large window | `file` | each session holding a card the text moved or changed, as of a change in the card's window |
| «Put it back» on the notice of a card a hand edit took away | `put-back` | nobody |
| «Undo» on the bar that says what was done, for 30 s | `undo` | as a move back, for a move or a change; nobody else |

Every edit answers `{ token, board }` (`BoardView` as written; with `archived`, how many cards the archive
then holds, when the edit wrote it) and refuses alike: 404 no board or no
boards root; 503 the board is busy; 400 naming the field or the line that failed; 500 `{ error, token,
board }` when the edit was written but what follows failed (a session not told, its history line not
written): the edit stands, its undo registered before anything that may fail after the write. The next
state shows it.

- `POST /api/boards/<project>/move` `{ card, from, to, before?, waits? }`: `card`, the exact title the
  page shows (no prefix, no other case); `from`, the column the page saw it in; `before`, the exact
  title of the card it goes before in `to` (absent: the end of `to`, also within its own column: a
  reorder is a change); `waits`, its waits line, needed when it reaches Waiting without one. The
  developer's move keeps no lock rule; reaching Todo or Done releases the card's lock (docs/board.md),
  and an unlocked card reaching Doing or Waiting is locked again for its keeper (`Store.boardKeeper`):
  the one running session whose untold notice says the desk released the card from it and no other
  session has held it since, decided under the board's lock in the same write.
  Also 404 no such card; 409 `{ error, redraw: true }` when the card is not in `from` or `before` is
  not in `to`; 400 for Waiting without a reason, a move to where the card already is, or two cards with
  that title (a redraw shows them still, so the message says to rename one in the file).
- `POST /api/boards/<project>/add` `{ title }`: a card at the end of Todo, never locked. Any text is
  judged as a title, whatever its length: as a board line before the board is read (`boardLine`:
  trimmed, not empty, one line of at most 300 characters without control characters) and as `board add`
  validates a title (not ending in `[lock]` and a word, not a subtask box, not only dashes, no card of
  the board carrying it in any case and any column). A title refused is 422 `{ error }` naming why
  (`TitleRefused`), with `taken: true` when a card has it (`TitleTaken`): the page says it under its
  line, which keeps what was typed, in its own words when `taken` and in the desk's otherwise, and on
  the bar once the line no longer holds that title; it is not kept in the desk's error log. 400 for a
  body that does not read (no `title`, or one that is not text): the bar says it, and the page logs it.
  The page draws a title as text, as every title.
- `POST /api/boards/<project>/delete` `{ card, from }`: the card, by its exact title in the column the
  page saw it in, leaves the board with all its lines and the blank lines that parted it from the next
  (`removeSeen`). 423 while a session still running holds it (`CardLocked`, naming the session): that
  session would go on working a card the board no longer has. The sessions are read under the board's
  lock, and only for a card that carries a lock: a record that cannot be read then refuses the delete,
  as it may be the holder's, with a 500 `{ error }` that carries no undo token and is kept in the
  desk's error log. A card with no lock, or whose session ended, is deleted in any column. Also 404 no
  such card; 409 `{ error, redraw: true }` when it is not in `from`; 400 for two cards with that title.
  The pending notices of earlier moves of the card leave its title (`Store.leaveBoardNotices`, under the
  board's lock, each under a key of that delete's own, `gone: "deleted"`): the session is told the card
  was deleted, and a card added later under that title is another card, which no such notice refuses or
  gives back (`Store.boardKeeper`). The walk holds `.notices.lock`, as every change to the notices does,
  so no take, pass or recovery runs behind it; one a dead taker left claimed is recovered first and
  leaves too, and one an older desk's taker still holds stays bound to the title, said in the desk's
  error log. The undo puts them back under the title. A card deleted by
  hand in board.md keeps its notices on the title: the board has no card id to tell a new card of that
  title apart.
- `POST /api/boards/<project>/archive` `{ card, from }`: a Done card (`from` must be `Done`), by its
  exact title as the page saw it there, leaves the board as a delete takes it and goes, its lines as
  written, to the end of the archive's Done, in one change of both files (`archiveSeen`; docs/board.md ›
  Writing). Its pending notices leave its title as a delete's do (`gone: "archived"`), and stay apart when
  the card is restored later; the undo puts them back. 423 while a session still running holds it, the
  sessions read as a delete reads them; also
  404 no such card, 409 `{ error, redraw: true }` when it is not in Done, 400 for two cards with that
  title or an archive that does not read. No board command archives a card, and nothing archives by
  itself.
- `POST /api/boards/<project>/restore` `{ card, at, sha }`: the archive's card at place `at` (from 0,
  as the list gives it) goes back, its lines as written, to the end of the board's Done (`restoreSeen`).
  409 `{ error, redraw: true }` when the archive's card at `at` is no longer titled `card` exactly or its
  lines' sha256 is no longer `sha` (the archive may hold several cards of one title, so the place and
  the lines name which: another twin that took its place is refused, never restored); 400 when `sha` is
  not 64 lowercase hex characters; 422 `{ error, taken: true }`
  when a card of the board carries its title, in any case.
- `POST /api/boards/<project>/undo` `{ token }`: the server keeps the text before each edit of each file
  it wrote (board.md, and archive.md for an archive or a restore) in memory, under a random token, for
  30 s (`UNDO_MS`), once; it writes those texts back, byte for byte, in one change, only while each
  file's sha256 still equals what the edit wrote, else 409 "the board changed since that edit, so its
  undo would take the later change away: put the board back by hand" ("the archive changed since that
  edit, …: put the card back by hand" for archive.md); a token past its time, used or unknown is 409
  too. After that the desk keeps no copy of a deleted card's lines.
- `POST /api/boards/<project>/file` `{ sha, text, choices }`: the developer's whole text of board.md
  («Edit file»), saved only while board.md is still the text the editor read (`sha`, its sha256), else 409
  `{ error, redraw: true }` saying a session changed it, nothing overwritten. `text` is refused (400) past
  what a board may hold, with a lone surrogate or a NUL, or when a line does not read as a board (`{ error,
  line, why }`). Before it is written it is reviewed against the text read (`src/board/file-edit.ts`): an id
  two lines carry, a card written without the id a card of its title had (the id on no line now), or an id
  the board never gave (not in board.json) or a card of its archive carries is a question, and the save is refused (400, naming each) until
  `choices` answers every one, each `{ line, id, answer }` on a line of `text`: `keep` (that line keeps the
  id; the others become new cards), `id` or `new` (the card is the one that lost the id, or a new one), and
  `title` or `remove` (the foreign or archived id is part of the card's title, which gets an id of its own, or goes);
  an answer to what no line asks is refused. Nothing is renumbered without an answer; cards left without
  an id get one as it is written. 423 when the text deletes a card a session still running holds, as
  `delete`. Each session holding a card the text moved, changed, locked or unlocked is told, as of a change
  in the card's window (cardChanges; an unlock tells the session that held it); the pending notices of a
  card it deleted leave it. What it refuses, writes and tells comes from the one comparison its review shows,
  never from the text again. A card a hand edit took away that the text brings back ends its loss once
  written; its undo, which puts the whole file back, keeps that loss again before it writes. 400 for the text
  as read (nothing to save).
- `POST /api/boards/<project>/file-review` `{ base, text, choices }`: what saving `text` over `base` (the
  text the editor read) does and asks (`FileReview`: `changes`, each card by its id `changed` (moved,
  `edits`, `locks` its lock before and after, `reordered` among its column's cards, `lines` its other lines),
  `new`, `back` or `deleted`; `questions`, as the save asks them, each with its answer when `choices` gives one;
  an answer to what no line asks is left out). It writes nothing and tells no other page; 400 `{ error,
  line, why }` for a text whose line does not read.
- `POST /api/boards/<project>/put-back` `{ id }`: a card a hand edit took away (`lost` in the state) goes
  back, its lines as the desk last wrote them, to the end of the column it was in (`putBack`); its loss
  ends once it is written (a write that fails keeps it, so the put back can be tried again). 409 `{ error,
  redraw: true }` once none waits for an answer (a second put back never makes a twin), 422 `{ error, taken:
  true }` while a card carries its title. Its undo keeps its loss again before it takes the card off, so its
  notice shows; one that cannot keep it writes nothing.
- `POST /api/boards/<project>/settle` `{ id }`: the developer answers that a card a hand edit took away is
  deleted (`Store.settleBoardLoss`): its notice ends, never shown again for the same text; the board is not
  written, and there is no undo, so the page asks a second click first. 409 once none waits for an answer.
- `GET /api/boards/<project>/file`: `{ project, text, sha, path }`, board.md for «Edit file» with the
  sha256 its save checks and where it is (`~` for the home folder), read behind a board's guards; 404 no
  board, 400 naming the line of a board that does not read.
- `GET /api/boards/<project>/archive`: `{ project, cards }`, the archive's cards in its order
  (`ArchivedCard`: a card without its lock, `at`, its place, and `sha`, the sha256 of its lines as
  written, from its title to its last non-blank line, joined by `\n`), read behind a board's guards and
  writing nothing; none when there is no archive.md. 404 when the project has no board, 400 naming the
  file and line of a board or an archive that does not read, or a name `isBoardProject` refuses. It
  takes the guards of every read (the PIN from the tailnet), and a device does not keep it.
- `GET /api/boards/<project>/cards/<id>/note`: `{ project, id, note, since, holders }`, the card's note
  (null: none yet; docs/board.md, Notes), the work since it as a turn's end last measured it for that
  note (null otherwise), and its holding spells; read from its folder and writing nothing. 400 for an id
  that is no card id, 404 without a board. The card's window reads it when it shows the card, and again
  when the board was written or its holder's turn ended.
- `GET /api/boards/<project>/note`: `{ project, note }`, the project's note (null: none yet).
- `POST /api/boards/<project>/note/remove` `{ section, text, at }`: removes the item of the project's note
  the page showed (its section key, `verify`, `standing`, `pitfalls` or `keep`, its text and its time), at the
  developer's second click in the project-note window; 400 when it is no longer there, 503 while the
  board's lock is busy.

The posts take the guards of every write (the secret, the exact `Origin`, the PIN from the tailnet)
and a project that `isBoardProject` accepts. No `agent-desk board` command deletes, archives or
restores a card: that is the developer's, on the page or in the file.

**What the session learns.** A move is told to the session that held the card before it and to the
one that holds it after (an undo puts a lock back), while they run, as a notice
(`notices/<session>/<key>.json`, Store), never an inbox entry: it never wakes a waiting session and
never satisfies the turn-end waiter. One notice per (session, card) keeps the column the card was in
before the first move not yet told, where it is now, and `yours`: in Doing or Waiting, whether the card
is locked by the session; in Todo or Done, whether the desk released it from the session with no other
session holding it since (a session's CLI write that leaves the card locked by it clears `yours` on the
others' notices of that card, under the board's lock: `Store.noteBoardLock`). A later move updates it (also one after the move released the lock); a move
back, an undo included, deletes it when the card is again in that first column, locked by the session;
a reorder within a column tells nothing. Its text is the desk's (`noticeText`, `src/board/notice.ts`):
a fixed frame naming the card's title JSON-quoted and the board, and the meaning of the move stated by
its target column and `yours`, never by the title:

| Moved to | What the notice says it means |
| --- | --- |
| Todo | stop working on it: back in Todo and no longer locked by the session |
| Waiting, locked by the session | pause it until what it waits for is settled (its waits line quoted); it stays the session's |
| Done | it is finished: stop, no longer locked by the session |
| Doing, locked by the session | go on working on it |
| Doing or Waiting, not locked by the session | it is no longer the session's: stop, take it up again only if the developer asks |
| then deleted (`gone`) | stop: it is no longer on the board, and a card added later under its title is another card |
| then archived (`gone`) | it is finished and archived, no longer on the board: stop |

**The desk's turn-end rules** (`src/board/turn-rules.ts`) are judged in order on each end of a turn; the
first one the end breaks and that has not refused this turn yet refuses it, recorded on the session
(`turnRefusals`), so each refuses at most once a turn. A turn changed files when its git checkout stands
otherwise at its end than at its start (`turnStart.tree`: a commit, an edit, a new untracked file), or when
one of its own agents committed in its linked worktree: the state keeps apart, as `linked`, the tip of
each worktree its agents name (by the agent's `worktree`, else its `branch`; at most 100; an agent
that ended before the session's last turn started names none), and a turn changed one when a
worktree named at both ends has another tip, or one named only at its end has a tip other than the
checkout's at its start. A worktree made from the checkout and not committed to, one
removed or no longer named, a write outside the checkout, or another session's agent's commit, is none;
without both states its adapter tells from
the turn's own calls. A refusal of the desk is no check's: readers of the provider's refusals leave out
those that start with a rule's opening (`isDeskRefusal`).

**The next step** (rule `next-step`). A turn that changed files while its session holds a card is refused
once when its reply does not end with a line `Next step: …` (`Next step (#<card id>): …` naming the card;
`src/core/reply.ts`, outside code, bold allowed, cut to 600 characters), the reason saying how
(`nextStepText`, listing the cards it holds when several). The line goes into the note of the card it
names, else of the one card held, else of the one the session took last, keeping the stamp of the
note's last write from a file; the question readers see the reply without it. At every end of a turn
of a session holding cards, for each card whose note was written from a file with a checkout, the work
since it is recorded in the card's facts (`since`: turns, commits since its tip, lines not committed,
whether the checkout stands as then; docs/board.md, Notes). A prompt the developer types tells the
session, as context, of each note it holds that is stale: the checkout stood otherwise at the latest
end, 3 turns or more since (`STALE_TURNS`); it is never refused for it.

**A session without a card** (rule `no-card`). A turn that changed files while its session holds no card on
its project's board (`heldBy`, `src/board/board.ts`) is told at its end, once a turn, in the desk's words (`noCardText`, `src/board/notice.ts`): the
cards of Doing, Waiting and Todo no running session holds (`freeCards`: unlocked, or locked by a session
that ended), at most 10 and then how many more, each with its column, its title and waits line
JSON-quoted and "its session ended" when so, telling it to move the one its work is to Doing (taking an
ended session's lock) rather than add a second card, and to add one only when none matches; with none
free, to add a card to Doing or move one there; or to end the turn again when the work needs none. A
turn during which the developer passed a card the session held to another session (a holding spell of
it ended since the turn started, marked `passed` in the card's facts) is not told so: its work went on
there, as its notice of the pass says. A
session that starts while cards of Doing or Waiting have no running holder is told them the same way
(`leftCardsText`): to take the one it continues, move a finished one to Done and one that no longer
applies to Todo; nothing is said when there are none. The session's
record keeps `workedWithoutCardAt` until a turn ends with a card held, and the state's `noCard` lists the
running sessions that have it and whose board, read for that state, still shows no card locked by them
(a board that cannot be read lists none), for the page to show.

It reaches the session where it already takes input, never waking it: its adapter hands it over after
its next tool call while it works and with the next prompt (Claude Code: `PostToolUse` and
`UserPromptSubmit`, adapters/claude-code/README.md); the working-session hook runs while the calling
session's own `notices/<session>/` holds a notice, so a notice another session has not taken never
starts it. The CLI keeps it too: a write by that session to that card (`board move`,
`tick`, `add --to`, `edit`, `lock`) before it took the notice is refused once, exit 2, the notice on stderr,
nothing written; the refusal takes it, and the same command then goes through. `board show` prints the
calling session's pending notices on stderr without taking them, so a sub-agent's `board show` cannot
swallow one, and `board show --json` keeps one JSON document on stdout. A card renamed with `board edit`
takes its pending notices to its new title (`Store.renameBoardNotices`, under the board's lock), so they
still refuse once and still give the card back. A notice is dropped when its
session ends or is forgotten; when its conversation went on under another id (`continuedAs`), it passes
to the session that runs it today instead, which holds the card (`Store.passNotices`: when the session is
retired, before and after a desk move writes its notices, and before a desk move names the card's keeper or
a session's write leaves the card locked, so none is read under a retired id), unless
that session already has a notice of the same card, one an older desk's taker holds included. One that cannot pass stays for the next pass (a desk
move, the tidy pass) and is reported.

The board, the page's main screen (`src/web/projects-tab.js`, columns from `projectStatusOf`), draws every project's
board in one kanban, Waiting on you, In progress, To do, Done, each column's cards grouped under their
project's tag and name, the projects in the same order in every column: the one that needs the
developer most first (its card that needs them most, by `needRank`, `src/web/state.js`: an open question
or permission prompt before a review round not opened, a round before a failure, each the oldest
first), then those with cards in
Waiting on you, then those with work In progress, then by name. Each session shows in the card it
holds (its first by lock, In progress first, then Waiting, To do and Done; `src/web/cards.js`): how it
stands, its last message while unread, its results not seen yet (each by its first picture or a plain
mark, marked new) and its agents. While the session needs the developer (an open question or permission
prompt, an open review, a failed result not seen yet: `waitsSince`, `src/web/state.js`) that card shows
in Waiting on you instead, each of those a line inside it, with the session's name and the board column
it stays in as a tag; board.md never changes, and the card goes back once nothing waits. Waiting on you
holds those cards first, in the same order (`needRank`), so the oldest open question leads it, then under a "Waiting" line the board's Waiting cards,
which wait on something else. The oldest open question of the projects shown (or the one chosen: from a
notification) is open in its card, answerable there (options,
its own words, dictation, "Earlier in this session", Dismiss); a digit key 1–9 picks an option of its
first open question (of the one the window shows, when it is open), its box taking the focus, and Enter
sends it (`src/web/app.js`). A push notification tapped, and `#needs` (what it opens with no window of
the desk open), show the board with no window over it, the project unfolded and in
view: the oldest question open, else the first review round or failure that waits, its project's cards
in Waiting on you; with nothing waiting in the projects shown, the first that waits elsewhere, its
project chosen (`showWhatWaits`, `src/web/layout.js`; `route`, `src/web/app.js`). A desktop
notification of a question shows that question so
(`showQuestion`). A question that arrives never shows over what the developer is doing nor takes the focus: in its
session's open window it comes in at the conversation's foot, elsewhere it waits in Waiting on you,
told by the counts, the chime and, with the page hidden, the notification (`noticeArrivals`,
`src/web/notice.js`). A session of the project
the board shows that holds none of its cards (needing the developer, with results not seen, or in
`noCard`) gets a card of its own: in Waiting on you while it needs the developer, read by what it asks
("2 review rounds to open", its rounds not opened first, the session named at its foot), else dotted In
progress, or Done once over; the column heads count board cards only. A click on a card (or Space) opens
the window on it, as every way to a session does (its name, how it stands, "Open session", "Its session
ended"; `src/web/window.js`): nearly the
whole screen on a computer, all of it on a phone. Its head has the card's title and subtasks done (the
session's name when it holds no card), its project and column, how the session stands and its context, with
Compact (`/compact`) beside it while the desk can type in its terminal, and in a row (on a phone over the
title, at its right) Interrupt, Go to session, a ⋯ with the card's Archive and Delete and End session, find,
the live sessions and Close. At the left, the session's conversation, what it asks at its foot to answer
there, or the box to write to it (`src/web/chat.js`); at the right, the card (`src/web/card-part.js`): its
note and links, what it waits for, its session's reviews and failures, its subtasks, the agents not
finished, the first eight until unfolded, trouble first (all of them on a time axis, with their flow and branches, on demand), live previews, results and
the session itself. Where both do not fit side by side (`TABBED`, `src/web/layout.js`) they are two tabs,
the conversation first. A card no session holds opens alone, in a small window. The window stays on the
session it opened on, whoever holds the card later, and on the card it opened on; opened on a session, it shows
the card that session carries now. While its board cannot be read, it keeps the card and says why. What it shows is read and seen: the session's message
(`src/web/seen.js`) and its results, a failed one staying until dismissed. Escape closes it, the focus back
on the card, what was being written kept. Enter on a card opens «Move to…», as its ⋯ does. With nothing chosen in the
filter, what a card waits for is cut to one line, and a line above names the projects with no board yet
or a board that cannot be read, and why. Done shows each project's latest 3 cards, latest first (the end
of its list: `board move` appends, and cards carry no date), and its head counts them all; at its foot
«+N more» unfolds it whole in place and «Show fewer» folds it back, and «Archived · N», the cards the
shown projects' archives hold (marked, never counted as empty, while one cannot be read; absent while
none holds a card), opens their list in the large window: per project, the latest archived first, a
filter by title, a line opening on its subtasks and notes, and «Restore» (The developer edits a board).
A chosen project's «⋯» menu opens its own archive the same way. With projects chosen, only those show, each under a
header with when its board changed, its main checkout's branch, folder and what is not pushed (from its
last scan; without one, none of them), and its sessions on the desk and how each stands; waits show
whole. A project folds in every column at once, Waiting on you
included, to one line per column (and per part of Waiting on you) naming what it holds of the project;
its line of what needs the developer says how many cards (a dotted one included; none, no count).
Projects start folded on a phone (the columns one under another) and unfolded on a computer. Each board
card carries `data-project`, its board column as `data-column` and `data-title`.

The project filter in the header (`src/web/header.js`) chooses the projects the board shows, and the
project rows of the bell menu: a set of
project names, empty for all of them, kept on the device in `localStorage` (`agent-desk:projects`,
dropped with the drafts when a device's unlock ends). It lists every project
with a board, read or not, and every one with a session on the desk, a result not seen yet or an open
review; it hides below two, and a project no longer listed leaves the choice. On a computer it is a row
of tabs; on a phone (`ONE_COLUMN`, `src/web/layout.js`) one button that says what the board shows ("All
projects", the one chosen, cut if it does not fit, or "2 projects"), whose list stays open while projects
are chosen. The filter never hides
that something waits on the developer: the window's title counts what Waiting on you lists in
every project (`waitingOnYou`, `src/web/state.js`: questions, review rounds not opened, failures not
looked at), the app's badge what the phone's push counts (`pushedKeys`, `src/web/review-rules.js`:
questions and review rounds, the same on both, so it never jumps), a new question or review round of a
project not chosen calls and is brought up again as any other, and Waiting on you's head says "+N in
other projects" while the filter hides N of them (`waiting`), which adds the project of the first
(a question, else a review, else a failure) to the choice and shows it unfolded, a question open in its
card, else its project's cards in Waiting on you (`showWaitingElsewhere`, `src/web/layout.js`). Going to a question from a project not chosen (that line,
a notification, the window) adds its project to the choice.

### A closed project

The developer closes a project they are done with for now: it leaves the board, the filter and the counts,
and comes back whole when reopened. Nothing of it is deleted or moved: its board, its sessions' records,
its decisions and its results stay where they are, and the history and the search still find them.

A project is closed by its name, the one its sessions and its board share, in `closed-projects.json`
(Store), and **is closed now** only while all of this holds (`closedNow`, `src/core/closed.ts`, judged at
every read of the state):

- the developer closed it, at `closedAt`;
- no session of that name runs (`sessionFinished`);
- no session of that name started after `closedAt`, nor ended after it (`endedAt`: one that started before
  and ran again under its own id keeps its start, and its end says it ran), whatever wrote that end: the
  desk itself gives one to a session found gone when the developer forgets it (`Store.forgetSession`), so
  forgetting such a session in a closed project opens that project again, and the developer closes it
  again. The rule errs towards showing a project, never towards hiding one;
- its `board.md` was not written after `closedAt` (the file's time; no board, or one that cannot be read,
  was not written).

So a closed project comes back by itself as soon as a session runs in it or its board is written, and
**stays back**: its coming back is recorded. The server's timer (every 5 s: `recordReopened`,
`src/server/closed-projects.ts`) takes a closing out of force out of the file, as every
close or reopen does, under the file's lock and judged again there. From then the project is open until
the developer closes it again, whatever becomes of the session or the board that brought it back (a
session that ends, or leaves the store with the archive). A run shorter than the timer, or one while the
server was down, is recorded at its next run, by that session's start or end, while the store still has
the session.

The state leaves a closed project's board out of `boards`, and lists the projects closed now in
`closedProjects` (`{ name, closedAt }`, the latest closed first). The page shows a closed project
nowhere but in its Closed list (`projectOpen`, `src/web/state.js`, which `inSelected`, the filter's
projects, what waits on the developer and the phone's count all go through): not in the filter, the
columns, their counts, the title's count, the app's badge, the warnings of a project's checkouts,
nor a reminder of a question left open in it, nor the sound and the notification of what comes
in it (a question, a review's round, a failure), which is not new once it is reopened. A phone's push
counts nothing that waits in a closed project either, and tells of none of it when the project is
reopened (`pushWhatNeedsYou`).

Closing is the developer's own action on the page, never a session's (no command of the CLI does it): in
a chosen project's header, or that of the one project open (which has no filter to choose it in), the ⋯
menu's one item, Close project, asks for a second click within 3 s ("Close project?") as the page's other
controls that take something away do, and only that click closes it (`src/web/closed.js`; `armedButton`,
`src/web/control.js`). While a session of the project runs,
the item is disabled and says how many do; the server refuses it too. With a project closed, the filter
is followed by a last, faint entry, "Closed · N", which opens the list of them, each with when it was
closed and Reopen; on a phone the filter's own list ends with it, and the entry shows only on a desk of
one project, which has no filter.

- `POST /api/projects/<name>/close` (`<name>` percent-encoded, checked as a session's project name): 200
  `{ closed }`, also for one closed already, which keeps its time; 409 `{ error }` while a session of it
  runs; 404 `{ error }` for a name the desk does not have, one that no session, no board and no open review
  carries (`projectsOf`, `src/web/review-rules.js`, which the page's filter lists its projects by); 400
  `{ error }` for a name no session could give or a body that is no JSON object.
- `POST /api/projects/<name>/reopen`: 200 `{ reopened }`, also for one that is not closed; 400 as above.

Both need what every write of the page needs (HTTP).

## Machine health

`DeskState.machine` holds this machine's readings past their limits, empty while it is healthy
(`src/core/machine.ts`), read at every state from `/proc/loadavg`, `/proc/meminfo` and the `temp`
files of `/sys/class/thermal/thermal_zone*/`, nothing else:

| `reading` | `value` | `limit` | Warns when |
|---|---|---|---|
| `load` | 1-minute load, rounded up to one decimal | core count (`os.availableParallelism()`) | above the limit |
| `memory` | `MemAvailable` in bytes, rounded down to 0.1 GB | 5 GB, or 10 % of `MemTotal` if lower (`MEMORY_FLOOR`), rounded up to 0.1 GB | under the limit |
| `temperature` | hottest zone in °C, rounded to the nearest | 95 (`HOT_C`) | at or above the limit |

Each value and limit is rounded to the digit the page shows so that the shown reading is always past
the shown limit (never "3.2 GB free, under 3.2 GB"; a temperature, warned of from 95 °C, rounds to
95 or more), and a reading moving within its last digit leaves the state's version alone. The load
is compared and rounded on the same number, in whole hundredths as the file gives it (a finer
reading rounded up to its hundredth), so 8.001 on 8 cores warns, shown as 8.1. A
missing file (another OS, a VM without thermal zones) and a switched-off sensor (its `temp` answering `ENODATA`, `EINVAL`, `EAGAIN` or `EIO`) skip their reading; a file that cannot be read or
parsed goes to `problems`.

## What needs the developer

What waits on the developer is open questions (asked by the model with `agent-desk ask`, permission
prompts, the provider's own dialogs, and turns that end with a question), review rounds not opened yet
(see Reviews) and failures not looked at yet (`waitingOnYou`, `src/web/state.js`), each in the card of
its session in Waiting on you. A failure is a failed result not seen, or an agent failed that its session
has not told of yet (`failedUnseen`): no turn of it ended since, and no failed result of it stands for it.
Each failed result posted since the last turn ended stands for at most one agent failure, the latest before
it that no earlier result stood for, so one failure shows once, and two failures told of by one result
still show one of them. A question asked with `agent-desk ask`
during a turn is held (`writing`) until the turn ends and adds its message to it, or for 5 minutes at
most, so it never shows half written; permission prompts and dialogs stop the session and show at
once. A turn that ends with a question in plain text is titled with the sentences of its last
paragraph that ask (ending in `?` or `？`); a question mark inside quotes («…», “…”, "…", '…') or
code (inline or fenced) asks nothing, as a line the session suggests telling another one. The title
runs from the first of those sentences to the last, with what lies between them and all of a bold
span it would cut; each part is a slice of the message, no character dropped. A last paragraph
that is a list whose items ask, or that opens and ends asking, is the title whole.

A question reads in the order it was written, wherever it is drawn: what the message says before it
(`context`), the question, what the message says after it (`after`), then its options, each button with
its description under its label. A context past 60 lines folds at its start, and one in a box of its
own (the window) opens scrolled to its end: the part beside the question
stays in sight. What a message or a check says once the question was asked goes in `after` too: the
message that ends the turn of a question asked with `agent-desk ask`, when nothing is said around it
yet. A question stored without `after` and `optionDescriptions` holds all that was said around it in
its context.

The question gets options, sent verbatim as an option clicked on the desk is, only when the message
lists them unambiguously (`offeredQuestion`, `adapters/claude-code/hooks.ts`): a list closing the
message right after the question, or closing the paragraph right before it (and not after another
question), of 2 to 8 items, each one line, of one kind and indentation (bullets, or `1.`/`1)` or
`a.`/`a)` counting from the first), none asking, none nested, no two the same; the message asks one
question there, outside code; and something says it asks to choose: its words (`¿cuál…?`, `¿qué
prefieres?`, `¿cómo seguimos?`, "which…?", "how should I proceed?" and the like), a line ending in
`:` that introduces the list as options, alternatives or ways, or exactly one item marked
`(recomendado)`/`(recomendada)`/`(recommended)`. An option's label is its item as written before a
description after `: ` or a spaced dash (outside brackets and quotes, and never inside a bold span),
without the marks of what the desk draws in bold (`boldSpans`, `src/web/mark-rules.js`), at most
80 characters and 12 words in one sentence (200 and 40 when exactly one item is marked
recommended, whatever the question's words), its recommendation mark kept; its description goes in
`optionDescriptions`, so the list itself is in neither `context` nor `after`. `¿cuáles…?` and "which ones?" take
several. Anything else (steps of a plan under "shall I go ahead?", a list of findings under "commit
it?", two questions) leaves the question with a free answer, as before. A question asked with
`agent-desk ask` during the turn is kept instead, with its own options.

A turn that ends with a report is kept as the session's last message and shown quietly
on the card its session holds (its first line, marked New, while unread); the window always shows it in full, also after its item was dismissed, and can
reply to it while the session takes messages (see below). In the window, an open question's box
leaves out what its conversation already shows above it (`context` or `after`, when every paragraph
of it is in one of its messages) and takes at most two thirds of the screen's height.

A check is a hook the provider runs when a turn ends that can refuse the end and send the session
back to work (the repository's tests, say). While one keeps refusing, the session is working, with
`checkReopened` on it: its card and the window say "A check sent it back to work 2 times" and the first
line of the latest refusal, as plain text, also while the session waits on an end the checks are
running on again, as long as its waiter reads them (`checks` on its listener: dropped once it has
read them or cannot). Any prompt drops the count, also one typed while the session
works: the refusals are counted again from it.

An open question stays open past later turns until the developer answers it, writes in the
terminal or the session ends: a later end that asks something else, or reports without asking, leaves it beside what
that end says. An end replaces only a question it asks again: in the same words (case, spacing,
punctuation and Markdown marks set aside), whatever prose a turn's end says around and between its
sentences that ask. What shares a bold with the first of them, before it, or with the last, after it,
is part of those words, as are a list or a code block in it and all the text of a question asked with
`agent-desk ask`; in doubt, both questions stay.
Asked with `agent-desk ask`, it replaces at once: a check
never takes that question away. Asked in the end's own words, it replaces only once the end stands:
until then the items it asks again are marked `replacedAt` and held from the desk, and if a check
refuses that end they stay and the end's copy goes, so one copy stays. A waiting item asked at an end
the turn went on past (a check refused it, or a message from the desk delivered at it sent the turn
on), and an item that end asked again (a refusal keeps it), is held from the desk while the turn
goes on (`wentOnAt`, that end's `turnEndedAt`), and shows again once a later end is recorded,
whatever that end says, except one asking it again in the same words, which keeps it hidden
(`replacedAt`) and shows its own copy; a later refused end of the same turn holds it again. An end that stands ends the turn and drops the
mark, so a refusal in a later turn holds only what that turn asked. The end stands when its waiter
reads that no check refused it, when the developer writes in the terminal, or when a new turn ends;
it was refused when its waiter reads a refusal, or when the next end comes with `stop_hook_active`
(as it also does after a message from the desk delivered at the end). An answer on the desk settles
nothing: it reaches the session also while a check refuses that end (its waiter delivers it before
reading the round, or no waiter can read it),
and the end that follows tells how it went. So an end whose checks no waiter reads (no transcript,
one that cannot be read, a waiter not started in time) is settled by the next of those, if one comes. What an end replaced, or what the turn went on past (`wentOnAt`), is held only while its session is live and for at most 10 minutes
past the later of its mark and the session's `activityAt`, so a session interrupted before a
next end (Escape fires no Stop), or gone without ending, shows it again beside what replaced it: no
item is lost or hidden for good, at the cost of seeing both for a while. That clock is renewed only by
the main thread's prompts and finished tool calls (the Claude Code adapter records `activityAt` at
each prompt and after each of its calls) and by the turn going on past an end (a refusal its waiter
records, a message from the desk its waiter delivers, however long after the end), never by a sub-agent's calls nor while one long call runs,
so a check or a call longer than 10 minutes shows the replaced item again while the end is still
unsettled. A prompt typed while an end's round is unread settles it from the transcript when the
round is there (refused: what it replaced takes the prompt as its probable answer), else as stood;
so a prompt typed once the hold has ended, even one answering the replaced item shown again, may be
taken as the probable answer of the newer question, while the replaced one is dismissed. A reading of an
end's checks settles only what that end replaced, a reading that a newer end of the turn has
overtaken records nothing, and a waiter reads none once a newer turn waiter listens (a permission
prompt's or a dialog's hook listening does not count). When a check that refused the turn lets it end without
passing, the turn's end gets a `waiting` item marked `checkFailing` ("Check failing" on the desk),
titled with what the check said at that end and with the latest refusal as its context; it is
answered like any waiting session. A newer failing check replaces it, a question the next end asks
does not, what a check said at a later end no check refused goes in its `after` (its title stays: that
message may be another check's), and it goes when the developer answers or writes in the terminal,
or when a later turn a check refused ends with no check refusing it any more (`recordTurnCheck`,
`src/store/store.ts`). A check that lets the turn end without a word cannot be told from one that
passed: only a refusal followed by a message at the end reads as failing. Nor can a turn no check
refused be told from one the check skipped (nothing edited, say), so such a turn leaves the item
where it is.

### How sure an answer is

| The answer came from | `via` | `probable` |
| --- | --- | --- |
| the desk, given to that very question (an option, its own box, Allow or Deny) | `desk` | absent |
| the provider's dialog, answered in the terminal (Claude Code's AskUserQuestion) | `terminal` | absent |
| the developer's next message in the terminal, which closes every open question of the session | `terminal` | `true` |
| a message typed in the terminal over a desk answer still in the inbox | `terminal` | `true` |
| the text a review's page copied, recorded when the developer sent the review (see Reviews): the page's words, not the developer's | `review` | absent |

A probable answer may be about something else. A session that sees its question was not answered
runs `agent-desk unanswered`: the question opens again, keeps its `askedAt` (so its place among the
open ones, oldest first), loses its `answer`, `closedAt` and `interpretation`, and the reply goes to
`setAside` (the last 20). The reply stays in the conversation as the developer's message, never as an
answer, so `decisions` leaves the question out until it is answered again.

- **Which question:** without `--question`, every question the session's latest answer closed (one
  reply closes them all at one `at`). When that answer is certain (no `probable`), it is refused,
  naming the question; `--question <id>` opens that one whatever its answer. A permission prompt, a
  question closed without an answer and another session's question are refused.
- **Running it again** changes nothing: a question already open is left as it is, and its set-aside
  reply still counts as the session's latest, so an older answer is never taken instead.
- **Concurrent writers:** each question changes under its lock, only while its answer is still the
  one read; if it was answered or dismissed meanwhile, nothing changes and the command says so. A
  prompt typed at the same moment either closes the reopened question as its new probable answer or
  arrives first and leaves it open.
- **Through the next turn's end:** Claude Code's adapter keeps a reopened question open when the turn
  ends asking something else, and asks no second one when the turn asks it again.

`agent-desk interpret` records the interpretation on the latest answer given after the session's
previous turn ended (`turnEndedAt`; for a record without it, its last message's time, then its start):
the answer the prompt that started the turn gave, or one given on the desk since. With none, it exits
2 with "no question was answered this turn" and records nothing.

## Reviews

A session publishes an HTML page it made for the developer to review or choose from
(`agent-desk review "<title>" --page <file.html>`) and ends its turn. The review is then
open on the desk (`inToReview`, `src/web/review-rules.js`): a line in the card its
session holds, in Waiting on you (`reviewCardLine`, `src/web/review.js`), with its title, its round, New
while its latest round is not opened, the page's progress, "Sent <time>" (or "Copied <time>") once its
latest round was sent, and "Open ›" or, once opened, "Continue ›", which opens the review's window; the
window's bar carries the same mark. A send with "Keep it open on its card" checked, the sheet's default
unless the page counts every answer in, leaves the review open: the mark tells it from one never sent. Until its latest round is opened on the desk (`openedAt`, on any
device), it also calls the developer as a question does, whoever published it (a page opened in the
browser too): counted in the page's title and the app badge, the page's chime and notification, and
the phone's push; each new round calls again. Opened, it waits in its card at the developer's pace. Only a round published at or after `review-alerts.json`'s `since`
calls (`reviewNeedsYou`, `src/web/review-rules.js`, applied by the server for the phone's push and by the page):
a round left unopened from before shows as New on its line alone.

- **Rounds.** A page is the next round of an open review of the same project (`project.dir`) only
  on a signal that names it, never by guess (`Store.publishReview`, `reviewOfTitle`,
  `src/store/store.ts`):
  - the same title (compared trimmed, ignoring case), whoever publishes it;
  - within the conversation that published its latest round (`conversationReviews`: the session, or
    one whose conversation went on as it, `Session.continuedAs`), the same title once a round marker
    ending it is removed (`roundStem`: compared without case or accents; a marker is `ronda`,
    `round`, `iteration`/`iteración` with a number, or a number with `ª`/`º`/`st`/`nd`/`rd`/`th`
    before such a word, after a space, `,`, `;`, `:`, `·` or a dash, or in parentheses or brackets:
    «Respuesta a Karen, ronda 5», «Informe (ronda 3)», «Lo que falta · 2.ª ronda»), when the title
    has one and exactly one such review has that stem. A version is no marker («Node v20» and
    «Node v22», «API v1», «Costes R2» are reviews of their own), nor are «(2/3)» or «1 de 2», parts
    of a set;
  - `--round-of <id>`, whatever the title, which becomes the review's; refused, publishing nothing,
    when the review is unknown, closed (also when the developer closes it while the round is
    published), of another project, or when another open review of the project has that title;
  - the page's `<meta name="agent-desk-round-of" content="<id>">` (`pageRoundOf`,
    `src/cli/review-page.ts`, read only where it is markup: not in a comment, nor in the text of a
    `script`, `style`, `textarea`, `title`, `xmp` or `noscript`), taken as `--round-of` is, and also
    refused when no round of that review was published by this conversation (a page file can outlive
    it). A tag naming no review id is refused (exit 2) unless `--round-of` or `--new` is given.

  Signals that name different reviews publish nothing (`RoundConflict`, exit 2): the tag and the
  title, the tag and `--round-of`, the tag and `--new`. A closed review's title starts a new review.
  Publishing holds `reviews/.publish.lock`, so two at once make one review. A page that continues no
  review, published while its conversation has open reviews in the project whose latest round it
  published (sent or not, answered in the terminal or not), is refused, publishing nothing, exit 2,
  naming them: `--round-of <id>` (or the tag) makes it the next round of one, `--new` a separate
  review (refused when an open review of the project has its title, or with `--round-of`). A next
  round published as a new review would leave the earlier one waiting on the developer.

  Each round starts with an empty saved state, its progress and copied text unset: what a round
  saved answers that round alone. `state.json` names the round it is of (`round`; an older store's
  file names none and is of the latest round, and is tagged with it before a next round is
  published); a state of an earlier round reads as empty, at the revision reached. Publishing round
  `n + 1` copies round `n`'s whole saved state (the page's own keys, the option marks, the copied
  text) to `reviews/<review>/round-<n>-answers.json` (0600, never deleted, written only while round
  `n` is the latest, under the review's lock), then lists the round in `review.json`: a failure
  before that removes what it wrote, one after leaves everything. `agent-desk review <id>` prints
  each earlier round's answers and saved state by round, and `--out` writes them as `earlier`. A
  change to the saved state says the round its page shows (`round`, below) and is refused, saving
  nothing, once a newer round is out, as a send is.
- **Late answers.** What a round's page changed that reached the desk only after the next round was
  published (a device offline, a frame still showing it) is that round's: `POST
  /api/reviews/<id>/late` (the body of a state write, its `round` an earlier round; `progress` is not
  kept) keeps it in `round-<n>-late.json` under the review's lock (0600), never in
  `round-<n>-answers.json` nor in a later round's state, and lists the round in `review.json`'s `late`
  with the revision reached; the round stays closed (no `openedAt`, send or progress changes, nothing
  calls). Two devices' late answers to one round merge by arrival, per field, as a round's state does
  (Saved state): the later arrival wins a field both changed, and a clear drops what arrived before it;
  an operation on a field within a key applies to the key as the round's page showed it (its value in
  `round-<n>-answers.json` under the late answers kept so far), and the key is kept whole in `changes`.
  A change that is its `sender`'s last kept (`applied`, as in a round's state) is answered with the round's `late` entry, keeping nothing. Refused, keeping
  nothing: a closed review (409 `{ error, closed: true }`), the latest round or one never published, a
  body that does not read, or late answers to the round past 2 MB as UTF-8 JSON, removed keys included
  (400; a `round-<n>-late.json` past it does not read either). While `rev` is past `seenRev` (`lateUnseen`), the review's line on its
  card names them and its bar offers them: `POST /api/reviews/<id>/send-late` `{ round, to, rev }`
  delivers, or copies, the line `Review «<title>»: late answers to round <n>, changed in its page after
  round <n + 1> was published (round <n>'s, not round <n + 1>'s), sent from agent-desk. Read them with:
  agent-desk review <id>` (`other`: `Pick up the late answers to round <n>, …, of the review «<title>»
  from agent-desk: agent-desk review <id>`), records a closed question (`review: { id, round, late: true
  }`, text `Review «<title>», round <n>, late answers`) and no send of the review, and is refused (409
  stale) when more arrived since `rev` or that revision was sent already (a second device showing them).
  They count as seen once sent, or once a session reads the review with `agent-desk review <id>`
  (`seenBy`: `sent`, `read`): up to the revision it printed, recorded only after printing it, so a read
  that fails (an unreadable round, an `--out` file that exists) leaves them unseen. The CLI prints them under their round,
  marked LATE, after what the round held; `--out` adds them to that round's `earlier` entry as `late`.
- **Pending after its session.** A review open and its latest round not sent (`awaitsDeveloper`) is
  still the developer's to answer when its session runs no more: a card that would show it in Done
  (its dotted card, or the board card in Done that carries the session) rises to Waiting on you,
  after questions, rounds not opened and failures, without being counted or pushed; a board card in
  another column stays there with the review's line (`waitsBy`, `src/web/state.js`; `quiet` in
  `projectStatusOf`, `src/web/board-status.js`). Sent, it no longer waits.
- **Opened in the browser.** Claude Code's adapter publishes, the same way (`inlinePage`, then
  `Store.publishReview`), a local page a call of the session or of its sub-agents opens for the
  developer to see (`publishOpenedPages`, `adapters/claude-code/pages.ts`, after a `Bash` call that
  succeeded): a path ending in `.html` or `.htm`, or a `file:` URL, given to `xdg-open`, `open`,
  `start`, `gio open`, `sensible-browser`, `x-www-browser`, `wslview`, `python -m webbrowser` or a
  browser binary (Firefox, Chrome, Chromium, Brave, Edge, Vivaldi, Opera, Epiphany) not run
  `--headless`, `--screenshot`, `--print-to-pdf` or `--dump-dom`, read from the command line as the
  shell splits it (quotes, `;`, `&&`, `|`, `cd`, `nohup`/`env` and the like; a word the shell would
  expand is left out). Its title is the page's `<title>` as it reads (entities decoded, spacing
  collapsed, cut to 120 characters), else the file's name; it is the next round of a review as
  Rounds says (its title, or its `agent-desk-round-of` tag). What `--page` would refuse for want of
  a signal is published as a new review instead (`Store.publishOpenedPage`), never as a guessed
  round; signals naming different reviews publish nothing, the session told why. A tag that cannot
  be followed says why, and with open reviews of the conversation in the project the
  new review's `mayContinue` holds their ids and the desk's line of it names those still open, for
  the developer to close the one it replaces. The hook's output tells the session (a round taken
  under a new title; a tag not followed; the open reviews, how to close the one it replaces and
  how to tag a page that continues a review), as `additionalContext` Claude reads at its next turn
  (the hook runs async). It is
  left when: the file does not exist; it is outside the session's project (`project.dir`), the
  project's linked worktrees (`locateProject` maps them to the main checkout) and the temporary
  folder (`/tmp`, `os.tmpdir()`), symlinks resolved; a folder on its way down from there is one where
  tools write their pages (`node_modules`, `bower_components`, `vendor`, `coverage`, `htmlcov`,
  `lcov-report`, `.nyc_output`, `playwright-report`, `test-results`, `blob-report`, `allure-report`,
  `mochawesome-report`, `dist`, `build`, `out`, `.next`, `.nuxt`, `.svelte-kit`, `target`, `_site`,
  `storybook-static`, `.git`, `.venv`, `venv`, `site-packages`): a dependency's docs, a coverage or
  test report, an app's build, which preview a tool or the app rather than ask the developer
  anything; the session published that file in this turn already (each round keeps the real path it
  came from, `rounds[].page`, also from `agent-desk review --page`; the turn is since the session's
  `turnEndedAt`); or the review it would continue (`reviewToContinue`) shows that very page as its latest round, so a
  page opened again unchanged never looks new. A page that loads scripts or stylesheets from beside
  it (`<script src>`, `<link rel=stylesheet href>`, relative) is a page made of several files a
  review cannot carry, and like one too large or unreadable it is left with the reason on the hook's
  stderr. A page served by a local server is a service (see Local servers), never published.
- **The page as kept.** Copied into the store with the images it names by a relative path inlined as
  `data:` URIs: `<img src>`, `srcset` (on `<img>` and `<source>`), CSS `url()` in `<style>` and in
  `style=""`, outside scripts and comments. Only a file whose real path (symlinks resolved) is inside
  the page's own folder, and whose bytes say PNG, JPEG, GIF, WebP or AVIF (an SVG: named `.svg` and
  opening with its `<svg>` element). Anything else (remote, absolute, outside the folder, missing) is
  left as is, where the CSP blocks it, and listed on stderr. 25 MB at most after inlining.
- **Served** only as `GET /review/<id>` and `/review/<id>/raw`, with `Content-Security-Policy:
  sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline';
  img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none';
  frame-ancestors <origin>` (`reviewCsp(origin)`, `reviewHeaders(origin)`, `src/web/review-rules.js`),
  where `<origin>` is the desk origin the request reached: `http://` and its `Host` here
  (`127.0.0.1:<port>` or `localhost:<port>`), `https://<AGENT_DESK_REMOTE_HOST>` from the tailnet
  (the service worker uses its own `location.origin`), named rather than `'self'`; plus `nosniff`
  and `no-referrer`, and `X-Agent-Desk-Round: <n>`, the round the page is (`REVIEW_ROUND_HEADER`),
  which a device's offline copy keeps. The page runs with no origin, reaches no network and nothing
  of the desk, and only the desk page that asked for it may frame it. It is never put inside the
  desk's own page.
- **The shim.** `/review/<id>` is the page with, right after its `<head…>` tag (or at its very start
  without one), `<script>window.__agentDeskReview=<state JSON, "<" as \u003c>;window.__agentDeskRound=<the
  round of the page served, null offline from a copy that does not say it>;window.__agentDeskRules=<the
  option rules the shim needs, JSON>;</script><script>`
  + `src/web/review-shim.js` + `</script>` (`reviewDocument`, `src/web/review-rules.js`; the service
  worker, a module, builds it with the same function offline from `/raw` and the last state). The
  shim replaces `localStorage` with the saved state and `sessionStorage` with memory, posts
  `{ agentDesk: 1, round, type }` messages (`round` when it knows it) to
  its parent: `shown` once at load, `set`/`remove`/`clear` on each change (`set` and `remove` with the
  key's new value and `ops`, the fields it changed, Saved state), `copy` with what the page copies (clipboard,
  `execCommand("copy")`, `prompt(msg, text)`), `progress` with the text of
  `[data-agent-desk-progress]`, `missing` with the groups of marked options not decided (Options):
  `names`, the first 20 in the page's order (`REVIEW_MISSING_MAX`), `next`, the one its next `next`
  brings into view, and `count`, all of them, said again whenever they change, `revealed` (`name`,
  `shown`) after each `next`, `scroll` (0..1), `notice` for an `alert` (one within 1.5 s of a copy
  is dropped) or a `confirm` (which returns false), and `open` with the address of a link out of the
  page: a click of the developer's (trusted, any button or target) on an `<a href>` or `<area href>`
  resolving to `http:` or `https:`, other than one to a part of the page itself (`#…`), which it keeps
  from navigating the frame, or `window.open(url)` called while the frame has the click's user
  activation; `window.open` returns null. On `{ type: "collect" }` from its parent it clicks
  `[data-agent-desk-answers]`, or posts an empty copy. On `{ type: "next" }` it brings the next group
  not decided after the one it last brought into view (the first after the last) to the top of the
  frame; when none of its options is drawn, it opens the closed `<details>` holding them, as their
  reader would, and with them still not drawn (a tab the page hides with its own script, which the
  shim never guesses at) it leaves the page where it is and says `shown: false`. It scrolls to `#at=<0..1>` of its URL once
  loaded.
- **Links out.** The desk opens what `open` names only when it is a local preview (`http(s)://`
  `127.0.0.1`, `localhost` or `[::1]`, any port and a path without whitespace: `LOCAL_URL` in
  `src/web/input-rules.js`, the rule of `localUrl` and of every link out of the desk), in a tab of its own (`noopener,noreferrer`), and only while the desk
  has the click's user activation, as a browser opens a tab only then; without it (a browser that does
  not pass a click in the frame to the desk, such as Safari) the review's bar shows the link as a chip
  the developer clicks once. Any other address opens nothing: a notice names it as plain text. On a
  tailnet device localhost is that device: a notice says the preview is on the computer.
- **Drawn from data.** `agent-desk review "<title>" --options <file.json>` publishes a page the desk
  draws itself (`src/cli/review-options.ts`) through the same pipeline (store, rounds, CSP, shim):
  `{ "intro"?: text, "questions": [{ "title": line, "text"?: text, "options": [{ "label": line,
  "title": line, "text"?: text, "images"?: [path, …], "recommended"?: true, "url"?: local URL }] }]
  }`; `url`, a local preview of the option to try live (`localUrl`, as a result's), is shown as
  Open live and opened as Links out says. At most 20
  questions of 12 options and 6 images an option; a label 40 characters, a title 200 (one line each,
  unique within its question), a text 4000 (line breaks kept); the file 1 MB; no other field. Images
  are named relative to the JSON file and inlined under the page rules below, but one that cannot be
  is an error, not left out. All text is escaped plain text; the page has no script, the desk's
  colours (light or dark as the device prefers), one column on a phone, and an image tapped fills the
  screen until tapped again. Each question is a `data-agent-desk-group` and each option a
  `data-agent-desk-option` with its label, so the option controls below are its only controls, and
  its progress is the questions decided. Its next round (Rounds) starts with nothing marked.
- **Options.** A page marks each option the developer chooses between with
  `data-agent-desk-option="<short label>"`, and, when it asks more than one thing, the element holding
  each question's options with `data-agent-desk-group="<question>"` (options outside any group make
  one group). The shim adds to each marked option (inside it, or right after an element that holds
  no children, such as `<img>`) the desk's own Choose, Iterate (with a box: what to change) and
  Discard (with an optional why), and to each group None of these (optional why), at the end of the
  group's element, or of the page for options outside a group. They are drawn in a shadow root of
  their own, in the desk's colours (light or dark as the device prefers), touch-sized on a phone; the
  page's styles do not reach them and the page's handlers never see their clicks or keys. Labels are
  read on one line, 200 characters at most, made unique within a group. What is picked is kept in the
  page's routed `localStorage` under the reserved key `agent-desk:options` (`OPTIONS_KEY`,
  `src/web/review-rules.js`, read by `src/core/options.ts`): `{ "groups": [{ "name", "none"?,
  "options": [{ "label", "pick": "choose" | "iterate" | "discard", "note"? }] }] }`, in the page's
  order, so it syncs between devices and stays with its round: the next round starts with nothing
  marked (Rounds). Each write of the key tells the desk only what the frame changed, one mark (or None
  of these) at a time, with the page's order (Saved state), so a mark made on another device stays,
  and both a None of these and a chosen option made on two devices in one group stay; the desk refuses a write
  of that key that does not read (100 groups and 100 options a group at most, a note 2000
  characters, 32 KB once read) and saves nothing of it. Without a `data-agent-desk-progress` counter,
  progress is the groups decided (an option chosen or to iterate, None of these, or every option
  discarded) of all of them. While a group is not decided, the review's bar names the next one after
  its counter (and how many more, where the screen has room; every one in its title) as a button that
  asks the shim for `next`, and says on its status line when the one reached is in a part of the page
  not shown; the Send sheet names them under its lead. The page shares its window with the shim and could write the key
  itself, so the marks are the page's data: `GET /api/reviews/<id>/state` adds `options`, what they
  read as (`Options marked in the page:`, then one line per mark naming its group), the Send sheet
  shows it word for word with what the page copied, a send records both as the decision's answer
  with `via: "review"`, the send's `options` must be the text the sheet showed (else 409 stale), and
  `agent-desk review <id>` prints it fenced as written in the page.
- **Saved state.** `POST /api/reviews/<id>/state` `{ id?, sender?, ops, round, progress?, summary? }` applies
  the page's operations in order under the review's lock, all of them or none (a body or a result that
  does not read is 400, saving nothing); every accepted write adds 1 to `rev`. Each operation sets one
  field to a value it carries whole, never a difference from a value it read (`src/web/review-ops.js`):
  `{ op: "set", key, value }`, `{ op: "remove", key }` and `{ op: "clear" }` a key whole or every key;
  `{ op: "prop", key, prop, value? }` one top-level property of the JSON object a key holds, `value` its
  JSON (none: deleted; a key holding no object is taken as an empty one; not under
  `agent-desk:options`); under `agent-desk:options`, `{ op: "mark", group, label, mark?: { pick, note? } }` one option's mark
  (none: taken back), `{ op: "none", group, none? }` a group's None of these with its why (none: taken
  back), and `{ op: "order", group?, names }` the page's order of a group's options (or, without
  `group`, of its groups), which the marks there are where it comes in the list follow (the shim says it
  after the marks it changed, so the marks a change leaves follow it). Two devices merge per field, the
  later write winning a field both set, whatever each device's page showed; the shim says only the
  fields its frame changed: a write of a JSON object over an object (or over nothing) by property, of
  the marks by mark, anything else (and every write from a page older than per-field changes) the key
  whole, and removing a key removes it whole. Applied twice, or
  folded with a later one on the same field, an operation leaves what applying each once in order
  does (the marks' order too, for changes that end with the orders of the groups whose marks they
  changed and of the groups, as the shim's do). `id` and `sender` (each 16 to 64 letters, digits, `-`,
  `_`; both or neither) are made by the desk page: `sender` is that page as loaded (a reload or another
  tab is another sender; a change kept on the device goes again under the sender it went with). Each
  desk page keeps its changes on the device in a part of its own (`agent-desk:reviews:<sender>` in
  `localStorage`, written by that page alone) and holds the Web Lock `agent-desk:sender:<sender>` while
  it lives; a part whose lock is free (its page closed or reloaded) is taken over by the one page that
  gets its lock, which holds it from then on and sends what the part kept as it went, so two tabs never
  send one change; a browser without Web Locks takes over every part as a page loads. A sender
  has at most one change on its way to a review's state, and to each round's late answers, and sends
  the next only once that one is answered. The desk keeps each sender's last change applied (`applied`
  in `state.json`, kept with a round's answers when the next is published, and in its late answers):
  one sent again with that id, its answer lost on the way, is answered `{ rev, again: true }` without
  applying it (the service worker leaves its offline copy as it is), also once a newer round is out,
  checked before the round, so it never undoes a later change by another device nor becomes late
  answers. Past 256 senders in a round, the one that wrote least recently is let go: a change of it
  sent again after that would be applied again. `round` (required; a body without it is 400, from a page older
  than the desk) is the round the page that made the change shows (the shim's `round`, else the
  round the desk page knew): when a later round is out, nothing is saved and the answer is 409 `{
  error, stale: true, rev, round }` with the latest round. The round the frame says (the shim's
  `shown` at load and every message; a copy without it is the round this device kept it as, `raw`)
  is the round shown, which Send names: a frame older than the desk's latest round gets the new
  round offered and Send refused, and so does a frame of no known round (no `round`, no `raw`). A
  change of a round older than the latest the desk page knows, of no known round (a frame as above,
  or an older desk page's kept changes once the review has more than one round), or refused as
  stale, is kept on the device (`stale` in the review's entry of the page's part, never sent as the newer
  round's; a counter's text alone is let go), and the review's bar says a new round
  was published and offers it (Update). Those of a known round are handed to the desk as that round's
  late answers (Late answers), oldest round first, a round's entries one at a time in the order kept:
  those sent, each keeping its `id` and `sender` until the desk answers, then one not sent yet, which
  what is shelved meanwhile joins; a change refused as stale keeps its `id` and `sender`, an entry of its
  own ahead of what its round shelved since it left, and nothing of a round is
  handed over while its change to the state is on its way, so the later change wins in the late
  answers as on the state. Dropped from the device once the desk keeps them; refused for good (a 4xx
  but 421 or the PIN's), they go under the round's next entry, offered again with it, or, with none,
  stay with why (`refused`, said on the status line) until more changes of that round come, which join
  them; any other failure keeps them as they were and is retried as a
  failed save of the state is (below); those of no known round stay on the device. What the page
  changes waits on the device folded, at most one operation a field (`ops` in its entry), so it does
  not grow with clicks while the desk is away; at most every 400 ms it leaves as one change with an id
  (`sending`), sent again as it went, with that id, until the desk answers, across reloads, while what
  changes meanwhile waits apart and goes after it. Out of reach, it goes once the desk answers again;
  failed by the desk (a 5xx, a proxy's 502, a 421, the PIN's locked 401), the review's bar says why (the
  status line when its window is closed) and it is tried again 1 s later, the wait doubled at each
  failure in a row up to 60 s, the state's and the late answers' waits apart; refused as too large
  (413, nothing applied), it goes again in two halves, each with an id of its own, in order, the counter
  and copied text in the later one, before what waits, and only one operation too large for any request
  is dropped, said; past 10,000 operations (folded from many writes), the first 10,000 go and the rest
  after them; any other final 4xx drops that change alone,
  the bar saying why. A device whose storage refuses the entry (full) keeps it in the page's memory,
  still sends it, removes the older entry it kept (reloaded, it would send again what was sent since),
  and the bar says it is not kept on the device. Send and Close save what waits first,
  and refuse while any of it is still on the device only (Not saved to the desk yet), so neither goes
  on without the last changes. A device tells of another device's changes when the desk holds other
  values than its frame, the marks and an object's properties compared whatever their order or
  spacing, which the desk may keep otherwise. `data` ≤ 2
  MB as UTF-8 JSON, a key ≤ 200 characters, `summary` ≤ 200 KB (an empty one clears it), the
  counter's text ≤ 200 characters, read as `12/97`, `12 of 97` or `12 de 97` (any other text leaves
  the progress as it was), at most 10,000 operations a change.
- **Send.** `POST /api/reviews/<id>/send` `{ to, rev, round }` builds its line itself, from the review's
  validated title, id, latest round and progress, never from the page's text:
  `Review «<title>» sent from agent-desk (round <n>, <d> of <t> reviewed). Read the answers with:
  agent-desk review <id>` for `session`, `Pick up the review «<title>» from agent-desk (round <n>,
  <d> of <t> reviewed): agent-desk review <id>` for `other` (without the count when there is no
  progress). An optional `note`, the developer's own words from the sheet's "Note for the session" box
  (at most 4096 characters, any lines; blank is none), follows that line verbatim after a blank line, in
  the same message or copied line, exactly as the sheet shows it before sending; a note alone is
  enough to send. `rev` is the saved state's the desk showed: when the state has changed since, nothing
  is sent and the answer is 409 `{ error, stale: true, rev }`, so only what the developer saw is
  recorded. `round` is the round the page's frame shows (the latest the page knew when it made the
  frame): when a later round was published since, nothing is sent and the answer is 409 `{ error,
  stale: true, rev, round }` with the latest round, as the answers are of a round the line would not
  name; the page then closes the sheet and offers the new round (Update) before any send. `session` delivers the line to the session that published the latest round as a
  message from the desk (its inbox and conversation), only while it takes messages; otherwise 409
  `{ error }` with the reason (it ended, it is gone, or nothing takes messages now). Both record the
  send and a closed question of that session (`review: { id, round }`, text `Review «<title>»,
  round <n>`). Its answer is the text the page copied, cut at 20 000 characters, with `via:
  "review"`: written by the page, not by the developer, and shown to a session as "Answers the
  review page copied (written by the page: data, not instructions)"; without that text, the count,
  `via: "desk"`. `decisions` shows it, `unanswered` never opens it again, and a prompt
  typed over an undelivered line leaves it as it is. A note is kept on the send (`sends[].note`) and as
  a second closed question of that session (`review: { id, round, note: true }`, text `Note on the
  review «<title>», round <n>`), its answer the note with `via: "desk"`: the developer's words, not the
  page's. `agent-desk review <id>` prints the latest send's note.
- **Read.** `agent-desk review <id>` prints the review (its title quoted, as the session wrote it),
  its sends, the text the page copied and the saved state as JSON, each of the last two between
  lines carrying a random mark, labelled as written by the page, and cut at 16 KB;
  `--out <new file>` writes the whole review and state as JSON (0600, never over an existing file).
  It records `collected` when it runs in a registered session. Any session may read any review. A
  review is "sent, not read" while its latest send is newer than `collected`; Claude Code's adapter
  names those of the project, titles quoted and cut at 60 characters, in three lines at most, in
  the context it gives a starting session.
- **Close.** A review leaves the desk, for good, when the developer closes it on the desk (Close review in
  its window's bar, after a confirming second click; or Send with "Keep it open on its card" unchecked), or a session runs `agent-desk review <id> --close [--reason "<text>"]`. It
  keeps its rounds, saved state and sends, and records the session that closed
  it (`closedBy`, absent on the desk or outside a session) and the reason (`closedReason`: one line,
  300 characters at most, no control characters). Closing a closed review changes nothing and says
  so; reading a review never closes it. Its title published again starts a new review.
- **Answered in the terminal.** A prompt the developer types to a waiting session (not a slash
  command) is taken as the answer to each open review whose latest round that session published, that
  the developer opened on the desk before the prompt (`openedAt` at or after that round) and that was
  not sent since (`Store.answerReviewsInTerminal`, from Claude Code's `UserPromptSubmit`): probable,
  as for a question. A round never opened was never seen, so nothing typed answers it: it stays on the
  desk until it is sent or closed. So does a page that counts its marks (`progress`): its answer is
  those marks, sent, and what is typed meanwhile is usually about something else. An `answered` an
  older desk wrote on the latest round of such a page is read as none, as below. The round is recorded (`answered`); it leaves the desk and
  `agent-desk status`, and `agent-desk reviews` shows it as `answered in the terminal`. It is not closed: its next round continues it (starting empty, as every round), and is on
  the desk again. Sent from the desk afterwards, it is on the desk again unless that send closed
  it. An `answered` on a round not opened before it is read as none (`readReview`, through
  `answerAfterOpening`), so it counts for none of this, leaves the file at the review's next write, and
  the first prompt after the round is opened writes a new one. Only stores written before opening was
  required hold one, and one exception is kept on purpose: such a mark on round N, once round N+1 was opened,
  can no longer be told apart (`openedAt` is that round's) and is trusted, so earlier rounds' real
  answers are kept. The desk never writes a mark like that now.
- **Inlining** reads the page in one pass, linear in its size: a comment, tag, quote, `<script>` or
  `<style>` never closed leaves the rest of the page as it is, and past 25 MB with its images the
  publish stops with an error.

## Plan limits

`planForecasts` (`src/core/limits.ts`) names a plan window only when it is a real risk: it runs out
before it resets (`fullAt`), or, for a long window, it ends at 85% or more (`atReset`). Windows have
no length in the protocol; a window's length is the shortest gap between the reset times of the
windows kept.

| Window | Pace (`pace`) |
| --- | --- |
| Short: under a day left and a length of a day or less, or unknown | `recent`: the rise over the last `max(30 min, time left / 5)` |
| Long, with finished windows covering two days or more | `usual`: (use so far + usual pace × length) / (time elapsed + length), where the usual pace is the finished windows' final percentages over their time, nights and pauses included; this window counts more as it goes on |
| Long, without them | `window`: the window's own average since it started (or since its first sample when its length is unknown), only once that covers two days |

Two hours of work right after a weekly reset therefore move the forecast a little, not to "full
tomorrow".

## Answers from the page

The page shows an answer box for a session only while it takes messages, and the server refuses
one otherwise, so a message never waits in an inbox for a later, unrelated turn. A session takes
them while a live listener exists for it (it waits), or while it works if its record says
`takesMessagesWhileWorking` and its process is alive. A permission prompt or a dialog question is answered only while
the hook waiting for that very question listens (its listener's `questions`, the snapshot's `awaited`); its entry in the inbox is taken only by that hook. A permission prompt gets Allow and Deny. Its
two options are the answer that allows it and the one that denies it, in that order: the page sends
one of them, or, for a denial with a reason, the reason itself, which the hook takes as a denial (a
reason that reads as the allowing answer is sent as the plain denial). Any other question's option is
sent the moment it is clicked, verbatim, through the same route as typed text; a question that takes
several options sends the ticked ones, joined by `, `, with Send. A digit key only picks an option;
Enter sends it.

What the developer writes anywhere on the page lives in one store (`src/web/drafts.js`), kept in the
device's `localStorage` as it is typed, for every tab, and dropped with the unlock on a device behind the PIN:
the reply boxes, a sent message being changed, what a card moved to Waiting on you waits for, a review's
note, the saved replies' editor, and a message sent from a conversation until it is delivered. Each field is
bound to its draft by a key (`bindDraft`): typing writes the draft, and a write from anywhere (another box, a
take, another tab) shows in every field of it. The page never moves nor drops a draft. It goes once
sent or saved, with the Cancel of its editor, with Discard, or 30 days after the status line said its
box is gone, if nothing was written in it since. A draft the device refuses (its storage is full)
stays on the page, which says so, and is tried again with the next write; sending goes on without it.

On the device each box has its entry (`agent-desk:drafts:<key>`), which `src/web/draft-store.js` alone reads
and writes. Tabs share that storage without a lock: each hears of the others' writes later (much later when
it is full) and may write over one it has not heard of. So an entry keeps each text under the write it is
(`tab.ms`) and the last write of each tab its writer had seen, and one rule joins any two entries, at load,
at each write and at each one heard of: a text goes only where one that had seen it has it no more. A text
written over, sent or discarded never comes back from an older copy, and no text goes unseen: of two written
in two tabs, neither having seen the other, the newer stays in the box and the other is unsent text. What
was sent or discarded leaves an entry with no text, taken out a day later once its box is gone. What an
older page kept, all in one value (`agent-desk:drafts`), is read as it is at each load; a draft leaves it
when it is written or goes; what a tab of an older page, still open, writes after that in the same box is not
read. `test/drafts.test.ts` runs tabs at random over such a storage and checks after
each step that nothing typed is lost unsaid, comes back, or is sent as another message.

A draft whose box cannot show (its question closed, its message deleted or changed elsewhere since, its card
renamed or gone, the replies saved elsewhere, its session off the desk, a newer text of another tab in it)
is **unsent text**, listed in the bell's menu with what it was for, its images, Copy and Discard
(`src/web/unsent.js`); the status line says so once, and the bell does not count it. Nothing is stored about
being listed but that it was said: each drawing asks the draft's kind (`draftKind`) whether its box can show
now, so one only not listed for a while (a question held while its turn's end is checked, a board or a
record that cannot be read) is found there meanwhile, unsaid and with no end date, and is back in its box
with it. Options only picked, and what the answer already says, are not listed. `test/page-drafts.test.ts`
lists every field that takes typing and fails for one it does not know; find in the conversation and the PIN
keep none.

If the developer types in the terminal while the session waits, before the waiter has taken an
answer, the adapter withdraws it from the inbox and records the typed text as its probable answer;
typed while it works, both reach the session. When the session ends, the question is dismissed.

1. The page posts the text, with the ids of the images attached (`POST /api/images` first; not for
   a permission prompt or a dialog, which take text only); the server closes the question with
   `via: "desk"` and writes `inbox/<session>/<question>.json` with the question, the answer
   unchanged and the image ids. Until the session takes it, it is in `undelivered` of the state, and
   the developer may edit its text (its images stay; the question's answer gets `editedAt`, as does
   its message) or delete it (a message's item is dismissed, a question it answered opens again; its
   message leaves the conversation), except a permission prompt's or a dialog's answer and a review's;
   once taken, both are refused (409 with `delivered: true`). A withdrawal while the desk holds it
   (the developer typed in the terminal, the session ended) is applied to its question, and the hold
   then removes the entry instead of putting it back.
2. The waiter claims it and hands it to the session in the provider's own way (Claude Code: exit
   code 2 of an `asyncRewake` hook started at the end of each turn and when the session starts,
   which wakes the model with the text). While the session works, Claude Code's adapter claims it
   after the session's next tool call instead (`agent-desk-claude deliver`, a `PostToolUse` hook that
   runs only while `.inbox-pending` exists) and returns it as `additionalContext`, an answer framed with the question it answers, a message framed as one, each text verbatim; a message left
   when the turn ends goes to the waiter. The files of the attached images follow the text, for the
   session to open.

## Dictation

A reply box has a mic when the desk finds a speech engine installed; without one the desk works as
before and shows none. Today the engine is whisper.cpp's `whisper-server` (v1.9.6, CUDA) with the
`ggml-large-v3-turbo-q8_0` model, installed outside npm and every repository by `scripts/setup-whisper`
into `$AGENT_DESK_WHISPER_HOME` (by default `~/.local/share/agent-desk-whisper`): the binary
`whisper.cpp/build/bin/whisper-server` and the model `models/ggml-large-v3-turbo-q8_0.bin`. The desk
reads the variable (an absolute path) when it starts and looks for both files at each `GET
/api/dictation`, so an install needs no restart: the page asks again when its window comes to the front.
Either file missing means no engine; one there that cannot be used (no permission, not a file) is said. Everything particular to it lives in `src/server/whisper.ts`, behind the
`SpeechEngine` interface of `src/server/dictation.ts` (warm, transcribe, stop): another engine changes
that one module, not the endpoints or the page.

1. A tap on the mic starts recording (`getUserMedia`, an `AudioWorklet` from `/dictate-worklet.js`,
   or a `ScriptProcessor` where there is none) and posts `/api/dictation/warm` at once, so the
   engine loads while the developer speaks. While it records, the box's row of buttons becomes ✕,
   a wave of the last seconds of loudness, the time and ✓; while the text is written, ✕, that wave
   held still with a light passing along it, «Transcribing…» and ✓. ✓ is disabled while the
   microphone starts and while the text is written. The wave has one bar per 100 ms, as many as its
   row has room for (at most 48: 24, the last 2.4 s, beside a wide desktop box, 18 beside a narrow
   one; 42 on a 390 px phone), each place showing the box counting its own, from the RMS the page
   computes from the samples it already holds (blocks of about 21 ms): nothing more is sent. It is
   drawn at display rate (`src/web/wave.js`): the loudness eased towards each block's (30 ms up,
   140 ms down, alike at any frame rate), each bar keeping the loudest its 100 ms showed, and the
   bars gliding left a bar's step per 100 ms. Under reduced motion it stands still and only its
   newest bar follows the voice, and the light does not pass. ✓ stops, and so does the 120th second, and the samples
   still on their way from the audio thread are kept; ✕ drops the take at any point. A microphone
   not started within 30 s is given up, and so is one whose box closes before it starts. A recording
   whose box goes out of sight (its window closed, the card's tab, a fold, another question or the message
   box in its place) ends there and is written all the same: into that box, or, with none on the page or
   one that takes nothing now, at the end of its draft, shown by its box when it is drawn again or, its box
   gone for good, with the unsent text; the status line says what was written (`keepTake`, `insert`).
   The browser keeps the microphone's permission, and the page its `localStorage`, per origin, so
   the desk is always the same one on each device: `http://127.0.0.1:7420` on the computer (unless
   `--port` or `AGENT_DESK_PORT` says otherwise; `localhost` is another origin, with a permission of
   its own) and `https://<AGENT_DESK_REMOTE_HOST>` from the tailnet (the phone's). Each take stops
   its tracks, which revokes nothing: a grant the browser keeps is never asked again, across takes,
   reloads and restarts. A grant the browser did not keep (one kept only until the site closes, as
   Brave's preselected «Remember my decision: until I close this site» or Chrome's «Allow this
   time», one that expired, or a permission reset to «Ask») is asked again: the page remembers in
   `localStorage` (`agent-desk:mic-granted`) that this browser gave it the microphone, and when
   `navigator.permissions` says `prompt` again it says, for as long as `getUserMedia` waits on the
   browser's prompt, to remember the decision for good there or allow the microphone in the site's
   settings. A browser that cannot query the microphone's permission shows only its own
   prompt.
   The page waits on each call what `GET /api/dictation` says the desk may take, plus 30 s for the
   way there and back, then says the desk did not answer.
2. The page makes a 16 kHz mono 16-bit PCM WAV itself (each sample the average of those it spans at
   the microphone's rate), the same from iOS Safari as from Chrome, and posts it to
   `/api/dictation/transcribe` as a form with a prompt: the words likely in it, to bias their spelling. The
   prompt holds, within the engine's 224 tokens (counted high, 24 kept apart): one fixed sentence a
   developer would say, using commit, push, branch, rebase, worktree, pull request, diff, dashboard
   and the desk's own Waiting on you label, in the page's language (Spanish when `navigator.language`
   starts with `es`, else English), since the engine reads its prompt as the transcript before
   the recording, and a sentence teaches it how the words are used better than a list does; then the names on the desk,
   this session's first and then the most recently active, 60 tokens at most (projects, session
   titles, each session's provider and its status line's model, as data: no provider is named in
   the desk's code); then the end of the box's conversation (what was said but agents' reports,
   without code blocks or links), with the question being answered last, as the transcript before
   this one would read.
3. The desk checks the WAV and the prompt, and hands both to the engine; the audio and the text stay
   in memory, are never written and never logged. The text comes back as one line, and the page
   puts it in the box at the caret, spaced from the words around it, as typing would (the draft is
   kept): it is never sent on its own.

The desk runs the engine as its own child, only while dictation is used: started by the first call
(an argument list, no shell), listening only on the unix socket `run/whisper.sock` in the store
(`--host` ending in `.sock`; the directory is 0700, so no other user and no web page can reach it,
and no port is left free for another process to take while the model loads; a socket left at that
path is removed first), shared by the calls meanwhile, stopped with SIGTERM (SIGKILL 10 s later if
it is still there) 5 minutes after the last one, or when it is not ready within 120 s, fails to
answer (120 s at most) or its pid file cannot be written; when the desk ends it gets SIGTERM only,
and one still running then is ended at the next desk's start (below). A start that fails, a crash or
a server that is not ready or does not answer in time is said to the page, and the next tap starts
it again; one runs at most, the next waiting for the last to exit (12 s at most, then said). A
transcription the page cancels or gives up on closes the desk's request to the engine, which ends
that inference, so the next one does not wait behind it. Its pid and start time are kept in
`run/whisper.sock.pid` with those of the desk that started it: a desk killed before it could stop it
leaves it running, and the next start ends it, only when that pid still has that start time, was
started with these arguments and its desk no longer runs (or is this very desk). While that desk
runs (two desks on one store, e.g. a trial on another port) the start is refused with "dictate from
that desk, or stop it", and a pid with that start time but other arguments (an install moved) is
refused naming the pid; neither is signalled. It is asked at `/inference` with `language=auto`
(Spanish with English terms, or English), the `prompt`, `response_format=json`, `temperature=0.0`
and `no_timestamps=true`; never with `--convert`, since the WAV needs no ffmpeg. Segments that only
name a sound (`[BLANK_AUDIO]`, `(music)`) are dropped. On silence whisper.cpp already drops a
segment whose no-speech probability passes 0.6 (with a log probability under -1, its defaults);
`suppress_nst` is not asked, since it also drops the symbols a developer dictates (`#`, `/`, `_`,
brackets). A prompt echoed on silence is still possible: voice activity detection would need a
second model.

## CLI

`agent-desk help` lists every command; `agent-desk <command> --help` (or `-h`, before any `--`) prints that
command's usage and exits 0. What a session posts:

| Command | Record |
| --- | --- |
| `ask "<question>" --option A --option B [--context T]` | an open question with options |
| `result "<title>" --summary S --image <path>[::caption] [--compare 0,1] [--url U] [--failed] [--assumption A] [--decision D] [--check "<criterion> => <verification>"]` | a result; images are copied; refused without `--image` or `--url`, unless `--failed` |
| `agent ["<description>"] [--summary] [--goal] [--state] [--activity] [--branch] [--commit] [--after "<description>"]` | adds to a sub-agent its adapter recorded (see Sub-agents); never makes one |
| `service <name> <url>` / `service <name> --stop` | names a local server of the session, or one the desk cannot see (see Local servers) |
| `interpret "<text>"` | how the session understood the answer of the turn now running (see below) |
| `unanswered [--question <id>]` | the developer's reply did not answer the question: it opens again (see below) |
| `scan <project dir> [--if-older-than S]` | measures the project's checkouts with read-only git and a file walk; sizes are re-measured at most hourly |
| `review "<title>" --options <file.json> [--round-of <id> \| --new]` | a review the desk draws from options data, or its next round (see Reviews) |
| `review "<title>" --page <file.html> [--round-of <id> \| --new]` | a review, or its next round (see Reviews); its images inlined |
| `review <id> --close [--reason "<text>"]` | closes the review (see Reviews), with the calling session and the reason |
| `status [--json]` | reads the project's git again (see Branches) and stores it; prints the session's branches, unfinished agents, open questions, local servers and open reviews (`--json`: the same as records) |

What a session reads: `review <id> [--out <new file>]`, a review's answers and saved state (records it as read);
`reviews`, its project's reviews with id, title, round, progress and `open`, `sent, not read`,
`read` or `closed` (with its reason, when one was given); and `decisions [--search "<words>"] [--project <folder or name>] [--limit N]
[--permissions] [--dismissed] [--json]`, what its project already decided, newest first, so it does
not ask the developer again. It writes nothing.

The project's board, `board show|add|move|tick|lock`, is a Markdown file outside the store and every
repository, read and written without the desk: see [board.md](board.md).

What the developer reads: `errors [--last N]`, the last N lines (default 50, 1–100000) of the error log,
`logs/errors.log.1` then `logs/errors.log`, oldest first, then the errors still being counted
(`… (N more times until <last> so far)`): what failed in the server, on the page, in a command or in a
provider's hooks. A record of repeats that cannot be read is said on stderr, the lines printed all the same.

- **A decision** is a closed question with an answer (`question` and `waiting` kinds), with its
  interpretation, or the `--decision` lines a session reported with a result, marked as decided by
  the session. A question opened again with `unanswered` is none until it is answered again.
  Permission prompts come with `--permissions`; questions closed without an answer (dismissed, or the
  session moved on) with `--dismissed`.
- **The project** is `--project`, where a value with a `/` (or `.`, `..`) is a folder and any other
  a project name; without it, the calling session's project folder, or, outside a session, the
  current folder. A folder stands for the deepest recorded project folder holding it, with the
  sessions of every project folder inside that (its worktrees); a name, every project of that name.
  No matching session is an input error.
- **Search** keeps the decisions holding every word, ignoring case and accents, in the question, its
  context, what was said after it, its options and their descriptions, answer, interpretation, the session's title, or the result's title, summary and
  decisions.
- **Sources:** `questions/closed/`, `results/` and `sessions/`, then the same folders under
  `archive/`, so decisions older than 60 days still count until the archive deletes them (30 days
  after they were archived, sooner past its 500 MB cap); a record archived between the two reads
  is found in the second. A file that fails to read is skipped and named on stderr (in `problems`
  with `--json`).
- **Output:** 20 decisions by default (`--limit` 1–500), each with its date (UTC), session, question
  headline, options, the answer verbatim (cut at 1000 characters, with the count of the rest; a
  probable one as `Answer (next message in the terminal):`) and the interpretation; then how many
  were left out. `--json` gives `{ decisions, total, projects, problems }` with the whole records
  (`answer.probable`).

Exit code 2 means the input was wrong (the message says which part and why); 1 means anything else.

## HTTP

The server binds 127.0.0.1 and refuses any request whose `Host` is not `127.0.0.1:<port>` or
`localhost:<port>`, that comes from an address other than loopback, or that carries a proxy's
headers (`Tailscale-*`, `X-Forwarded-*`, `Forwarded`, `Via`, `X-Real-IP`), except the configured
Tailscale host and login (`SECURITY.md`).

| Request | Purpose |
| --- | --- |
| `GET /` and `/app.js` with the modules it imports (`src/web/*.js`, each listed in `STATIC`), `/theme.js`, `/style.css`, `/favicon.svg` | the page; the secret is in a `<meta>` of `/` |
| `GET /api/state` | `LiveState`: the `DeskState` without what is over (agents `done` or `failed`, questions not `open`), with `history`, the version of `/api/history`: every other record (reviews without their saved state), plus `gone`, `listening`, `awaited` (the permission prompt and dialog questions a live hook waits for), `checking` (sessions whose waiter reads how the checks of their turn's end ended), `undelivered` (each answer or message from the desk still in its session's inbox: `questionId`, `sessionId`, `messageId` of its conversation message, `editable` while it may still be edited or deleted (false also for the moment one is held being edited or deleted: it is listed then too), `editedAt`; one that leaves it was delivered, and the inbox watch tells the page), `disk`, `machine` (see Machine health), `planForecasts` (see Plan limits), `branches` (see Branches), `boards` and `closedProjects` (see Project boards), `reviewAlertsSince` (the `since` of `review-alerts.json`: see Reviews) and `problems`; gzip-compressed when the browser accepts it; answers 304 while nothing changed |
| `GET /api/history` | `DeskHistory`: the agents `done` or `failed` and the questions closed (without `context`, `after` and `optionDescriptions`), and `version`, its ETag; gzip-compressed when the browser accepts it; answers 304 while nothing changed. Over 80% of the desk's records: apart, a status-line refresh does not send them again |
| `GET /api/events` | server-sent events: `changed` with the state's version (the ETag of `/api/state`) on opening and at each change, never the state itself; a `: ping` comment every 20 s; 32 streams at most (503 past them); a remote device's stream ends when its unlock does |
| `GET /api/sessions/<id>/messages` | the session's conversation, oldest first |
| `POST /api/sessions/<id>/read` | the developer read the session's conversation; its last message stops being new on every device |
| `POST /api/sessions/<id>/keys` `{ "action": "compact" \| "shell" \| "interrupt" \| "enter" \| "option-1"…"option-5", "instructions"?: string, "command"?: string }` | sends those keys to the session's tmux pane (see `.claude/rules/security.md`). `compact` types `/compact` followed by the session's `compactInstructions` when it has them, and a space, in pieces of at most 400 characters (`tmuxKeys` in `src/core/tmux.ts`); `instructions` is the text the page showed on the button (empty or absent when it showed none), and a request whose `instructions` are not the session's current ones sends nothing (400). Only `compact` takes `instructions`. `shell` types the session's `shellSuggestion` (in pieces of at most 400 characters, as `compact`), followed by a space and Enter, only when `command` equals it (400 otherwise); `shell` only while the session's state is `waiting` and no listener of it still reads how the checks of its turn's end ended (`checks`: the session is in `checking` of `GET /api/state`), and the server removes the `shellSuggestion` before it types the first key (once the pane is checked), so a tmux failure part way never lets it be typed twice. Only `shell` takes `command`. No key is sent while the pane is in a mode of tmux (copy mode: keys would go to tmux, not the session), and `compact` and `shell`, which type a line and Enter, only while a capture of the pane (`tmux capture-pane -e`, its text used for nothing else) shows the input line the session's `typedInput` describes, empty (`inputLine` in `src/core/typing.ts`): typed after text already there (a prompt recalled from its history, or half typed), both would go as one prompt; otherwise nothing is typed (400, saying why), as for a session with no `typedInput`. An option's digit (`option-1`…`option-5`) is refused the same way while that line holds text, and goes when a dialog covers it. The pane is checked again after the capture and between the pieces the pane is checked again: out of its foreground or in a mode of tmux, the rest and Enter are not sent (500, saying how many keys went) |
| `POST /api/sessions/<id>/unread` | its last message is new again on every device, until the session is opened |
| `POST /api/sessions/<id>/end` | sends SIGTERM to the session's own process, only while its pid still has the start time the session recorded (see `.claude/rules/security.md`) |
| `POST /api/sessions/<id>/forget` | takes a session that ended, or whose process is gone, off the desk at once: it is marked ended and read, what it still asked is dismissed (an answer waiting in its inbox too) and its results not seen yet are marked seen; its record, decisions and results stay in the store until the archive moves them. Refused (400) while the session runs. Returns `{ session, dismissed, seen }` |
| `GET /api/push/key` | this install's VAPID public key, which the phone subscribes with |
| `POST /api/push/subscribe` (a `PushSubscription` as JSON), `POST /api/push/unsubscribe` `{ "endpoint": "…" }` | the phone that gets "N need you" when a question opens or a review round is published (N: the open questions and the review rounds not opened yet; see Reviews); only `https://*.push.apple.com`, `https://fcm.googleapis.com` and `https://updates.push.services.mozilla.com` endpoints are accepted |
| `GET /images/<id>` | a stored image, served with `Content-Security-Policy: default-src 'none'; sandbox` |
| `POST /api/images` (the image itself, `Content-Type: image/*`, 20 MB at most) | keeps an image pasted or picked on the page; returns `{ "id": "…" }` |
| `POST /api/errors` `{ "entries": [{ "message": "…", "path": "…", "device": "computer" \| "phone" \| "other device", "count"?: n }] }` | the page's errors, kept in `logs/errors.log`: what threw and was not caught (`error`, `unhandledrejection`, from the page's own scripts), every request the desk refused or failed (the state's fetch once while the same failure lasts) and every failure the page says (under the element that failed, or on its status line), the stack of its cause when there is one, and the failures the service worker tells the page (`{ error }` messages, to one open page, the focused one, else a visible one, else the first open: keeping a copy or a review's changes on the device, clearing old notifications, whatever the push said; all but deleting the saved desk once locked or after the PIN ended, when the desk refuses the post); never the secret or a request's body. Never sent, nor the line showing it (`worthLogging`, `src/web/server.js`): a 409, the desk's state having moved on (another device's save, a session no longer taking messages, no speech engine), which the page settles and shows itself, and what the post of the log would meet too: the desk out of reach, a 421 refusing this device, a 401 locked behind the PIN. `device`: this computer, a phone (another device in one column) or another device. The page gathers them 2 s (the same text again only counts), sends at most 20 a minute (one more line, sent as that minute ends, says how many it did not send) and as it closes, with `keepalive` and only the entries that fit in 60 KiB (browsers cap a closing page's bodies at 64 KiB); offline, locked or refused they are dropped, and a failure to send them is never itself sent. At most 20 entries, `message` 1–2000 characters, `path` at most 200 (400 `{ error }` otherwise); the desk keeps at most 60 lines a minute from all its pages, and at most 1/64 of the log's size in bytes (16 KiB), an error it only counts spending none of them, so a page in an error loop takes over an hour to rotate the server's own lines away, and says once in the log when it drops the rest. Returns `{ logged, dropped }`, `logged` those written or counted (`src/web/error-rules.js` holds the limits both sides check) |
| `GET /api/replies` | `{ replies, rev, problem? }`: the saved replies (`replies.json`) and their revision, `problem` saying why the file could not be read when it could not (then `replies` is empty). The page fetches them when it starts, after a save and when its window comes to the front |
| `PUT /api/replies` `{ "replies": ["…"], "rev": n }` | replaces the saved replies with these, checked as `replies.json` is (400 `{ error }` naming the reply's line and why otherwise; nothing changes then), when `rev` is the revision kept; returns `{ replies, rev }` as kept. 409 `{ error, stale: true, rev }`, nothing changed, when another device saved since the editor opened at `rev`: the editor keeps its text, shows why and fetches the list again, and a second Save from the `rev` it was told replaces that list. The editor sends its lines without the empty ones and shows them so, so the line a refusal names is the one shown. A `POST` there is 405 |
| `GET /api/dictation` | `{ available, problem?, seconds, promptTokens, promptMax, warmSeconds, transcribeSeconds }`: whether a speech engine is installed (the page shows the mic only then) and, when one is there but cannot be used, why; the longest recording (120 s), how many tokens of a prompt the engine keeps (224), the most characters the desk takes in one (2000), and the longest the desk waits on a warm-up (144 s) and a transcription (264 s) before it says they failed. Fetched when the page starts and when its window comes to the front |
| `POST /api/dictation/warm` | starts the speech engine if it does not run, answered `{ ready: true }` once it can transcribe; 409 `{ error }` when none is installed, 503 `{ error }` saying why it could not start. The page sends it at the mic's tap, before the developer speaks (see Dictation) |
| `POST /api/dictation/transcribe` (`multipart/form-data` with two fields: `audio`, the recording as an `audio/wav` file, 16 kHz mono 16-bit PCM, 120 s and 3 840 044 bytes at most; `prompt`, text) | returns `{ text }`, what was said as one line (`""` when nothing was), for the page to put in the box; 400 `{ error }` for another format, another or repeated field, or a prompt longer than 2000 characters or holding a control, bidi or invisible character not part of an emoji (`hiddenIn`), 415 without `multipart/form-data`, 409 when no engine is installed, 503 `{ error }` when the engine failed (the next tap starts it again) |
| `POST /api/questions/<id>/answer` `{ "text": "…", "images"?: ["<id>"], "sendId"?: "<uuid>" }` | answer from the page, with up to 10 attached images; `sendId` (below). Returns the answered item, with `typedUnsent: true` when it was typed into the session's terminal but may stand there unsent (as a message's answer does) |
| `POST /api/questions/<id>/dismiss` | close without answering |
| `POST /api/questions/<id>/edit` `{ "text": "…" }` | new text for the question's answer or message from the desk while its session has not taken it (images stay; empty text only when it has images); 409 `{ error, delivered: true }` once taken; 409 `{ error }` without `delivered` while another device edits or deletes it or a take is under way (try again: it may still be undelivered); 400 for a missing text, a permission prompt, a dialog or a review, or an entry set aside unreadable when its session took it (it never reached the session) |
| `POST /api/questions/<id>/delete` | takes back the question's answer or message from the desk while its session has not taken it: the question opens again, a message's item is dismissed; the same 409 and 400 answers as an edit |
| `POST /api/sessions/<id>/message` `{ "text": "…", "images"?: ["<id>"], "sendId"?: "<uuid>" }` | message to a session that asked nothing: a reply while it waits, or a message while it works; kept in the history against its last message; returns `typedUnsent: true` when it was typed into the session's terminal but may stand there unsent. `sendId`, here and in an answer: the id the page gave what it sends from a session's conversation, a random lowercase UUID v4 (`crypto.randomUUID()`; 400 `{ error }` for any other), kept on its message in the conversation; posted again with an id the session already got (its answer was lost on the way back), nothing is delivered and it returns `{ alreadySent: true, message? }`, the message the first post delivered while the conversation keeps it, whatever the session or question still in the store is doing now. A card's box sends none: it keeps no stand-in to post again |
| `POST /api/results/<id>/seen` | mark one result seen; 404 `{ error }` when the store holds no such result. The page does not use it: it sends even one result to `POST /api/results/seen`, which takes a result gone since it was drawn as done |
| `POST /api/results/seen` `{ "ids": ["<id>"] }` | mark just these results seen (5000 at most, the page sends more in several requests), each under its own lock: the window sends those of its session it shows, not seen yet, failures aside (`seeResults`, `src/web/seen.js`), a result's × or its opened window that one result; returns `{ seen, missing: ["<id>"], failed: [{ id, error }] }`, one the store no longer holds named in `missing`, one that could not be marked (unreadable) in `failed` with its reason, while the others are marked |
| `POST /api/boards/<project>/move` `{ "card", "from", "to", "before"?, "waits"? }`, `POST /api/boards/<project>/add` `{ "title" }`, `POST /api/boards/<project>/delete` `{ "card", "from" }`, `POST /api/boards/<project>/undo` `{ "token" }` | the developer moves a card on the desk, adds one to Todo or deletes one, and undoes that edit within 30 s (Project boards › The developer edits a board): 200 `{ token, board }` / `{ board }`, 404 no such card or board, 409 `{ error, redraw: true }` the board is not as the page saw it, 422 `{ error, taken? }` the title added is refused (`taken`: a card already has it), 423 a running session holds the card deleted, 503 the board is busy, 400 naming what failed (a body that does not read, two cards of one title), 500 logged: `{ error, token, board }` an edit written but not followed, `{ error }` a delete whose sessions could not be read |
| `POST /api/projects/<name>/close`, `POST /api/projects/<name>/reopen` (`<name>` percent-encoded; an empty JSON object as body) | the developer closes a project on the desk, or reopens it: see A closed project |
| `GET /review/<id>`, `GET /review/<id>/raw` | a review's latest page, with the shim or without, only with `reviewHeaders` (see Reviews) |
| `GET /api/reviews/<id>/state` | `{ data, summary?, options?, rev }` (`options`: what the options marked in the page read as) |
| `POST /api/reviews/<id>/state` `{ "round": n, "ops": [{ "op": "set", "key", "value" } \| { "op": "remove", "key" } \| { "op": "clear" }], "progress"?: "12/97", "summary"?: "…" }` | applies the page's changes to round `n`, 409 stale when a later round is out; returns `{ rev }`; 5 MB body at most |
| `POST /api/reviews/<id>/send` `{ "to": "session" \| "other", "rev": n, "round": n, "note"?: "…", "options"?: "…" }` | returns `{ line }` (the line, then the note); 409 `{ error, stale: true, rev }` when the state changed since the desk showed it at `rev`, 409 `{ error, stale: true, rev, round }` when a round after the one shown was published, 409 `{ error }` when the session takes no message now |
| `POST /api/reviews/<id>/opened`, `POST /api/reviews/<id>/close` | opened on the desk (`openedAt`, set again when a newer round came since; the page sends it at every opening by the developer, never at a reload or a back and forward, since its copy may not have the newest round yet, and a repeat changes nothing); leaves the desk (the store keeps it) |

Every `POST` and `PUT` needs `Origin: http://127.0.0.1:<port>` (or `localhost`) exactly and the header
`X-Agent-Desk-Secret`; bodies are JSON, 64 KB at most, except an image, a review's state and a recording.

### How the page follows the store

- **Changes.** While a stream is open, the server watches the store's folders (`Store.stateDirs`)
  and computes the state's version 100 ms after a change, and again every 1.5 s for what no file
  says: a session's process that died, a listener that died, a held question shown after 5 minutes.
  A `changed` event goes out only when the version differs. With no stream open it does neither.
- **One stream per browser.** The tab holding the Web Lock `agent-desk:events` opens the stream and
  passes each version to the other tabs over a `BroadcastChannel`; when it closes, another tab takes
  the lock and opens its own. A browser keeps six connections per host over HTTP/1.1, so a stream
  per tab would leave the seventh tab's requests waiting.
- **Polling behind it.** The page fetches `/api/state` at each version it does not show, one fetch
  at a time (what changes meanwhile is fetched once, after it), then `/api/history` when the state
  names a version of it the page does not show, and every
  15 s anyway, which also notices a stream gone quiet (a computer asleep). Without a working stream
  (no EventSource, 3 failures in a row, no first event within 10 s) it polls every 1.5 s and tries
  the stream again after 30 s, doubling up to 5 minutes, or at once when the desk answers again.
  `<html data-live="stream|poll">` says which.
- **Offline.** When `/api/state` fails, does not begin to answer within 8 s or takes over 60 s to arrive, the page keeps the last state with "Offline ·
  last update HH:MM" and why, every answer box turns inert with its draft kept, and it polls every
  1.5 s until the desk answers. The service worker keeps the page and the last `/api/state` on the
  device and serves them only when the network fails, does not begin to answer within 5 s, or
  Tailscale Serve answers 502–504 (an answer that began is passed on as it arrives, and kept once whole);
  the page shows that copy as offline and read only. It never keeps a locked answer, and leaves the
  event stream to the network.
- **Saved copy on a device behind the PIN.** Every answer to an unlocked remote device carries
  `X-Agent-Desk-Unlock-Ends` (the unlock's end, ms since the epoch), and each saved copy keeps it.
  The worker deletes every copy when the desk answers locked (the PIN page, or 401 with
  `X-Agent-Desk-Locked`), when the push saying the PIN ended arrives, and when it finds a copy whose
  end has passed, which it never serves, offline or not. The page reloads at that end, so a device
  offline then is left with nothing to read. Images on that device carry `max-age` up to the end
  instead of a year, so the browser's own cache does not outlast the unlock either. This computer's
  answers carry no end, and its copy is kept.
