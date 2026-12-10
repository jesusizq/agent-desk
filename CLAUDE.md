# agent-desk

A local, provider-independent desk to follow and answer every AI coding session on this machine.
See @AGENTS.md for the product specification; `BRIEF.md` holds the original brief (the problems the
desk solves), read when a change needs its reasons.

## Hard constraints

- Provider-independent by design: every feature and plan is designed against the adapter contract,
  never against one tool's behaviour, and states how another provider would plug in. A provider
  enters only through its connector in `adapters/<provider>/`; the core (protocol, store, server, UI)
  names no provider, imports no adapter or SDK, and depends on no tool-specific event or format.
  Adding a provider means writing one adapter; a capability a tool lacks degrades through a typed
  capability flag, never a branch on the provider. Enforced by `test/architecture.test.ts`.
- Local only: AGENTS.md (Principles) and `.claude/rules/security.md` (with the path-scoped
  `security-*.md` beside it).
- Data outside every repository: `~/.cache/agent-desk/` (override with `AGENT_DESK_HOME`). The desk
  never writes into the projects it follows.
- Project boards: `~/boards/<project>/board.md` (override `AGENT_DESK_BOARDS`), outside every
  repository, with their history beside them in the same folder.
- Few dependencies: prefer the platform's standard library; every dependency needs a reason in the
  commit that adds it.

## Code quality

- Follow SOLID principles, avoid duplication (DRY).
- Refactor only for a concrete benefit (a bug, a duplication that already costs, a feature it unblocks).
- Strict TypeScript: no `any`; validate every external input at runtime (protocol files, CLI
  arguments, HTTP bodies) before use.
- Prefer `as const` objects over `enum`.
- Check the existing utilities before writing a new helper.
- No coloured side stripes on cards: emphasis goes in the border or background, a project's identity in its dot and name.

## Workflow

- Design before building: a clickable mock is reviewed before the real UI.
- Tests for the protocol and the store (concurrency, partial writes, malformed input) before the UI
  relies on them.
- Commit messages, code and comments in English; comments only for non-obvious technical
  constraints, 1-2 lines.
- A commit message is a subject of at most 72 characters saying what changed, a blank line, and a
  body with why, the root cause and how it was verified (runs, counts, what failed without the fix):
  the body keeps every detail needed to trace the change.
- Root cause always, never a workaround; no test is weakened to pass.
- Rules files (this file, AGENTS.md, `.claude/rules`, skills) change only with the owner's explicit approval.
- Commit finished work without asking.
