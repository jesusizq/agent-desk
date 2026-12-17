# agent-desk: Product & Technical Specification

## 1. What it is

A local desk where one developer follows every AI coding session running on their machine, across
projects and across AI providers, and reaches the session that needs them in one click. It replaces
scrolling through several terminals to find a question an agent asked, a result it reported, or the
state of the agents it launched.

### The user

One developer who runs several AI coding sessions at once, often in different
projects, each session orchestrating many parallel sub-agents (worktrees, test slots, long
background runs). Messages from those sessions get lost in terminal feeds full of commands and
agent updates, and answering means finding the right terminal and scrolling back.

### Core functionality

- **Decisions first.** Every open question a session needs answered, oldest first, each with its
  project, session and options; the oldest is shown large as the next thing to do. It is answered
  on the desk (an option or free text, delivered at once and verbatim to the session that asked,
  while that session is waiting; a permission prompt is allowed or denied with a reason) or in the
  terminal, which one click brings to the front. The provider's own dialogs are answered there,
  except a dialog that asks the developer to choose (Claude Code's AskUserQuestion), shown on the
  desk as its questions and answered from either place. Once
  answered, the question leaves the list and goes to the history with the answer given. A session at
  work can be written to from the desk too: the message reaches it at its next step, as what the
  developer types in its terminal mid-turn does.
- **Results with pictures.** What finished, with its summary and its screenshots shown inline
  (not as links), and the place to see it live (a local URL) when there is one.
- **Reviews.** A page a session made for the developer to review or choose from (proposals, design
  variants) opens whole on the desk, on the computer and the phone; its progress is kept on the desk
  across devices and days without holding the session, and goes back when the developer sends it, to
  the session that asked or to any later one, with its answers kept as decisions. A new round tells
  the developer, as a question does, until it is opened; then it waits at their pace.
- **Work in progress.** Per session: the agents running, what each one does, its branch and commit,
  how long it has run, what it waits for, and when it stopped or failed.
- **Starting a session.** A session is started from the desk, on the computer or the phone: in a
  project, in a folder inside `~/Projects` or in a scratch folder, to go on with a card whose session
  ended, or to resume a past conversation. The desk opens it in a new tmux window with the provider's
  own command and the developer's first message, delivered verbatim, and it shows like any other
  session.
- **Past decisions and results** stay in the conversation of the session they belong to, searchable there.
- **Every project in one place,** with the session that needs the user most at the top.

### Principles

- **Provider-independent.** The desk knows nothing about any one AI tool. Sessions talk to it
  through a plain protocol (files and a small CLI, optionally a local HTTP API). Each provider gets
  a thin adapter (e.g. Claude Code hooks and a file watcher; another tool's equivalent).
- **The orchestrating session writes, its sub-agents do not.** Posting to the desk must cost a
  session almost nothing; sub-agents never carry the protocol in their context. Whatever can be
  recorded automatically (agent started, agent stopped) is recorded by the provider's hooks, not
  by the model.
- **Local and private.** Runs on the user's machine only, bound to 127.0.0.1, no account, no
  network calls, no telemetry, no third-party CDN; the developer's own devices reach it through
  their Tailscale tailnet when they enable it. The one exception, opt-in: a locked phone is told how
  many questions and review rounds not opened yet wait through its push service (Apple's, Google's or Mozilla's), encrypted for the phone and with no content. Its data lives outside every project repository.
- **Never writes into the projects it follows** (no state files, no rules files, no commits).
- **State, not a diary.** What the desk keeps of a project (its board, each card and its note) says
  how things stand now: a write replaces what changed, never appends to it, and no date already
  past, commit hash, round count or who-said-what stands in it. How it got there is in git, the
  archive and the desk's own audit, which no session is given as context.
- **Calm.** Only what needs the user is loud; everything else is one glance away.
