---
paths:
  - "src/core/tmux.ts"
  - "src/server/server.ts"
  - "src/web/control.js"
  - "adapters/**"
---

# Security: the keys endpoint

Part of `security.md` (always loaded), moved here word for word; it loads when you open a file it governs.

## Server

- No endpoint executes commands, spawns processes or reads arbitrary paths, with four exceptions,
  each only at the developer's own action on the page (all but dictation after a confirming click):
  - the keys endpoint runs `tmux send-keys` (argument list, no shell) with keys from a fixed
    allow-list (`src/core/tmux.ts`: /compact, Escape, Enter, 1–5), /compact optionally followed by
    the session's own stored suggestion as one literal line (`compactInstructionsLine`, typed in
    pieces of at most 400 characters), only when it equals what the page showed; the command the
    session's adapter names to start it afresh (`/ahorro:handoff`), only when it is one slash command
    without arguments (`FRESH_COMMAND`) and equals what the page showed; and the shell command the
    reply that ended the session's turn asks the developer to run (a one-line `! ` code block,
    `shellSuggestionLine`: no control or invisible characters, at most 400), which the provider runs
    in a shell outside its permission checks, so the page shows it whole before the confirming
    click, and it is typed only while the session waits, only when it equals what the page showed,
    and once; the lines it types (/compact with its instructions, the fresh command, the shell
    command) only while the session's input line is empty (read with `tmux capture-pane`, its text
    used for nothing else), else refused saying so; no key at all while the pane is in tmux copy
    mode; all only to the pane of a registered, live session, after checking that the pane's process
    is that session's process or one of its ancestors, and only while that session's own process,
    the same one (by its start time), holds the foreground of the pane's own terminal and is not
    stopped (read from `/proc/<pid>/stat` of it and of the pane's process);
  - the developer's answer or message to a session, pasted into that session's pane as one
    bracketed paste (`tmux load-buffer` from stdin, `paste-buffer -p`) and then Enter, exactly as the
    page showed it (no control or invisible characters), only to the session it was written to, only
    while its input line is empty (read with `tmux capture-pane`, its text used for nothing else),
    only while that session's own process, the same one (by its start time), holds the foreground
    of the pane's own terminal and is not stopped (read from `/proc/<pid>/stat` of it and of the
    pane's process), and once; otherwise it is delivered as today.
