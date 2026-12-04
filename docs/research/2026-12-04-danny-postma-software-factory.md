# Danny Postma's "software factory": what it is and what agent-desk could take from it

Source: "I Stopped Programming on My Laptop", Danny Postma, YouTube `KizdxBMZ6FE`, 14:03. Analysed on
2026-12-04 from the full transcript (YouTube's English captions) and the screen (1080p frames at every
scene change and every 2 s of screen recording). About 40% of the video is screen recording; the clock
shown runs from Tue 1 Dec 09:48 to 10:00.

**Verdict: some of it, not as a copy.** Worth taking: a per-project board as the source of truth
for pending work and work in progress, decoupled from agent-desk; starting a session from the desk;
a long batch's progress at a glance; secrets set up once that agents then use by themselves without
ever seeing them.
Depends on a decision: an always-on machine, recurring routines, outside intake. Every other piece
leaves a detail worth keeping (section 3). One design principle judges them all: once the system is
set up, an agent that needs the developer (a permission, a command, a secret) is a bad design.

## 1. What he does (audio and screen together)

### Where everything runs
- Development moved off his laptop to a Hetzner server ("bots-box"). Laptop and phone connect to it
  through Tailscale; no port is open.
- Reasons he gives: multi-day runs while he travels (the laptop cannot stay open), and every session
  runs with `--dangerously-skip-permissions`, which he will not do on his main computer.
- Orca (an IDE with a headless server mode) on the Mac shows each project's worktrees, each with a host
  chip ("bots-box" or "Local Mac"), its branch and its agent's status ("You are one session in a
  long-running goal loop… 1h"). Worktree menu: Sleep, Set Parent Worktree, Mark Unread, Pin, Delete.
  "Start preview server" button per terminal. Orca on the phone or on the server is never shown.

### Everything is markdown, in a vault
- `~/vault`, synced to GitHub automatically, openable locally. "The easiest thing all agents can work
  with." The Docs screen shows a sync-conflict banner ("6 sync conflicts. Both versions were kept…").

### Kanban
- One `todo.md` per project. Columns Ideas / Backlog / Doing / Done (+ archive). "Raw" shows the file
  itself as an editable textarea: subtasks are indented `- [ ]` lines, `[[doc]]` links tie docs.
- Cards: subtask progress (4/6), linked-doc count, HUMAN/BOT chip, a pill with the worktree working on
  it. Toolbar: "Mine", "Hide scheduled", "saved" (autosave while typing).
- Cards are also created from chat ("make a test card in bots box").

### Card detail
- Column, position, assignee (None / Human / Bot), due date with time, "CHECK: start when due",
  AGENT "▸ Start in Orca", markdown description, linked docs, subtasks.
- A per-card chat "Comment or ask Claude"; once an agent is attached it becomes "To the agent ●
  <worktree>: Answer or tell the agent". The card is locked to its agent by a `[lock]` line in the
  markdown; "Unlock" (with undo) releases it.

### Start
- Modal: 'Start "Tile usage count"? Claude Code will work on it in a new Orca worktree, with full
  permissions.' Run as Task ("One Claude Code session works on it") or Goal loop.
- The generated prompt is a template: board path, re-read before editing, the `[lock]` rule, tick
  subtasks, move to Done when finished, never commit in the vault.

### Goal loop with a definition of done
- With a `box-goal` skill the agent drafts a DoD in chat and waits for "yes". It writes
  `.bots-box/goals/<slug>/dod.md` and `progress.md` (with a "Decisions" section). The last DoD item is a
  bug pass (CRITICAL, HIGH and MEDIUM fixed).
- Before starting it shows model and effort (opus[1m], medium) and capacity ("1 of 3 goal slots in use").
- The loop is a CLI (`bots-goal`) with a session cap ("session 0/60"), "quiet hours", one log line per
  tool call. Audio only: a separate instance verifies, unticks what is not really done and the loop
  goes on; then a bug pass and a PR. One run took 3 days and brought about 100 commits.

### What arrives at the end
- Audio: "the only thing I receive is a PR, a preview link and screenshots", to review from the phone.
- Screen: the PR shown (#192) has no screenshots and its Vercel preview failed. The done card keeps
  "Done …: PR #192 (merged)".

### Assignee, due date, auto-start
- A card assigned to Bot with today's date starts by itself. Configured on screen; the start itself is
  not shown.

### Recurring tasks
- Routines per project with an on/off toggle, schedule, linked docs and "Next … · Last … ran:
  <summary> · PR". Examples: "Sentry: fix new errors" every Monday (about 30 errors fixed in one PR),
  "Cold email: daily check"; audio adds weekly SEO tasks.
- What the agent proposes is born off: "Proposal, off until Danny says yes".

### Tasks from outside
- Audio: customer support has an API that creates bug cards. File names (`telegram.ts`, `mail.ts`,
  `dispatch.ts`) and done cards ("Email requests inbox") suggest mail and Telegram too (inference).

### Inbox, Docs, Files, Memory, Secrets
- Inbox: feed per project with counts, grouped by day, a "NEW · last opened yesterday 22:06" divider,
  PR/card/doc tags, "Archive all", "Nothing needs you" when empty. An "activity" doc per project logs
  comments and changes.
- Docs: tree per project (brainstorm, goals, reports, research…), search, "Make card", "Copy path", "Raw".
- Files: recent files with their origin (Box or Vault), "Upload", files an agent wants to show.
- Memory: memories scoped global or per project, tags, a length limit ("too long: 559/500"), "Run cleanup".
- Secrets: an agent's request with the name, where to get the value, the project, Dismiss / Save. Used
  as `bots-secrets run KEY -- <cmd>`: the value goes into the command without the model seeing it.

### Not shown
Orca on the phone or the server, the verify step running as a process, a routine or a due-date start
firing, the "Sessions" page.

## 2. Design principles

- **Agents should not need the developer often.** Every piece is judged also by the stops it saves:
  a permission prompt, a command only the developer can run, a secret asked again. The developer
  interrupting agents is fine; agents interrupting the developer is the cost to cut.
- **Secrets: set up once, then no friction anywhere.** After a secret is in place, an agent runs the
  commands that need it by itself, from a session started on the computer or from the phone, without
  asking the developer on either. The protection is against anyone else taking it: never in a model's
  context, a log or a page, masked in output, readable by no other user.
- **The board belongs to the project, not to agent-desk.** Any agent in a terminal reads and writes
  it without agent-desk; agent-desk is one more reader and writer that draws it.
- **Tried on a branch of its own.** Each piece is built on its own branch, used for some days and
  kept or dropped as a whole.

## 3. What fits this developer, piece by piece

Evidence from the desk's store for the last 30 days: 183 sessions across 11 projects, 179 of them
last active between 06:00 and 21:00 (each session file's last change); 137 review rounds and 78
results; 19 handoffs; long batches run through the `agent-orchestration` skill (worktrees, test
slots, load gate, cherry-pick merges); the desk is used from the phone through the tailnet;
dictation runs on the laptop's GPU; the VPS hosts live products.

| Piece | Verdict | What to take, and why |
|---|---|---|
| Board | Take | Seeing what is in progress and what is pending is missing today: handoffs are one agent's summary, `docs/backlog.md` holds only bugs. One markdown file per project (columns, subtasks, `[[doc]]` links); a small CLI and one rules line so a terminal agent uses it; the session working a card marks it as its own and ticks subtasks as it goes, so work in progress stays true by itself; handoffs hang from a card instead of being the backlog. |
| Start | Take (chosen) | One click starts a session on a card or a handoff (new tmux window in that repo), and a "New session" composer from the phone. The start prompt carries the board's rules (lock, tick, move to Done). Needs a fourth exception in `security.md`. |
| Goal loop / DoD | Take, adapted | Not his loop: the batch's own checklist (N of M done, verified, merged) on the session card, followed from the phone. From his loop: slots tied to `load-gate.sh`, a session cap, the DoD approved once and then no more stops. |
| Secrets | Take | The purpose is that agents never stop for a command that needs a credential: each secret is set up once, then the agent runs `run KEY -- cmd` by itself and never sees the value. Against others taking it: stored 0600 outside every repository, never in a model's context, a log or a page, masked if a command prints it, every use listed on the desk. A shell could still print it (`run KEY -- env`); binding each secret, at setup, to the commands that may use it closes that without adding a stop. Needs its own security review. |
| Permissions | Take | A batch started from the desk can run in a container on this computer (podman/Docker, `--rm`: created at start, removed at the end), with only its worktree mounted (no `~`, `~/.ssh`, other repositories or the VPS) and full permissions inside, so it never stops for a permission; secrets enter through `run KEY -- cmd`; its commits come back to `main` with review as today. Normal sessions keep their permissions. A container cannot write another project's board directly: it proposes a card through agent-desk on the host, born as a proposal. Cost: no VM on Linux, so CPU and memory are those of the agents (limits per container possible); one base image of a few GB built once; no extra tokens. |
| Always-on machine | Decide | His reason (multi-day runs while travelling) does not show in the data; it would cost local GPU dictation and local previews. Worth it if overnight or multi-day batches are wanted. |
| Recurring routines | Later | Plausible for the VPS products (errors, dependencies, log purges, capacity). From his: a routine an agent proposes is born off until the developer says yes; each keeps its last run's summary. |
| Outside intake | Later | Only if a product's users report bugs that should become cards; never starting by itself. |
| Inbox | Detail | The feed is out (the "while you were away" summary was removed unused). Keep: a card's own activity log, and "Nothing needs you" as the empty state. |
| Files | Detail | A list of what agents prepared for the developer (previews, HTML, screenshots) that outlives the session; today stored images expire 24 h after their session ends. |
| Memory | Detail | See section 4: no memory store, but his one-line rules, length limit and periodic cleanup fit. |
| Vault sync | Detail | The board as plain markdown under git, with a conflict notice if two machines edit it. |
| Quiet hours | Detail | No push at night. |
| Verify before reporting | Already there | Review rounds before a push are a rule. |

Board location: `~/boards/<project>/board.md`, outside the repositories, with a local git for history
and no push. One file for every worktree (inside a repo each worktree would get its own copy on its
own branch), written by any agent and by agent-desk.

### The UI

Built on the desk's own screens (Needs you, To review, Sessions), not on his board: the board view
per project; Start on each card and handoff; a "New session" composer reachable from the phone; the
batch's progress line on the session card. A clickable mock is reviewed before the real UI.

## 4. Standing knowledge: what the agents load

Audit of 2026-12-04 (characters / 4 ≈ tokens). Auto-memory is off; knowledge lives in reviewed rules
files, which stays. Sizes and counts below verified; the rest marked.

| What | Size | Loaded in | Proposal |
|---|---|---|---|
| miniaturz `.claude/rules/orchestration.md` | 9,546 chars (~2.4K tokens) | 41 sessions and ~2,800 subagents a month | Keep its "Always" part as the rule (~1.5K chars); move the project specifics, Release and QA to a file the orchestration skill reads at its start. Same for derivio and template-saas (~5K each). |
| Orchestrator-only parts of `~/.claude/CLAUDE.md` (Subagents, Compacting, agent-desk) | ~4.9K of 6,991 chars | every subagent too (inferred count ~3,300 a month) | Move to a SessionStart context, which main sessions get (also after a compaction) and subagents do not. |
| cooktops-ng `CLAUDE.local.md` | 34,181 chars (~8.5K tokens) | every session there | Move the work-laptop part into the `bsh-viaje` skill, the test-box part into `bsh-caja`, feature notes and the reference table into docs read on demand; target ≤12K chars. |
| agent-desk `.claude/rules/security.md` | 10,208 chars (~2.5K tokens) | every session here | A ~1K core always loaded; the detailed exceptions (tmux keys, SIGTERM, dictation, push, error log) in path-scoped rules for the files they govern. |
| 15 skill descriptions | ~5K chars | every session and subagent | Cut each to ≤200 chars, or move the landing-page skills to the projects with landing pages. |

Quality findings (proposals; rules files change only with the developer's approval):
- Handoffs repeat global rules (9 of 19 restate «dashboard»), and corrections that recur die with the
  handoff. The handoff skill could drop what CLAUDE.md already says and propose each repeated
  correction as a one-line rule.
- derivio's and template-saas's orchestration rules say "Sonnet by default (implementation…)",
  against the global rule that implementation touching money, data or privacy goes to Opus.
- Three old memory folders (March–April 2026) are left over; one derivio rule in them (never frame
  referrals as money) is in no rules file.
- psicolegalmente's `AGENTS.md` is not imported by its `CLAUDE.md`, so it is never loaded (inferred
  from how CLAUDE.md imports work).
- The same blocks are copied across projects (self-improvement protocol, "rules change only with
  approval", SOLID/DRY, "state, never chronicle"); they could be stated once globally, the docs one as
  a global path-scoped rule.
- From his practice, worth adding: a length limit per rule (flag bullets over ~500 chars) and a
  periodic cleanup that proposes a diff of duplicates, contradictions and stale numbers.
