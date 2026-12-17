---
paths:
  - "src/core/tmux.ts"
  - "src/server/server.ts"
  - "src/web/control.js"
  - "adapters/**"
---

# Security: the keys endpoint

Part of `security.md` (always loaded); it loads when you open a file it governs.

## Server

- Tmux keys, one of the four exceptions in `security.md` to "no endpoint executes commands, spawns
  processes or reads arbitrary paths", only at the developer's own action on the page after a
  confirming click:
  - The keys endpoint runs `tmux send-keys` (argument list, no shell) with:
    - keys from a fixed allow-list (`src/core/tmux.ts`: /compact, Escape, Enter, 1–5);
    - after /compact, optionally, the session's own stored suggestion as one literal line
      (`compactInstructionsLine`, typed in pieces of at most 400 characters), only when it equals
      what the page showed;
    - the shell command the reply that ended the session's turn asks the developer to run.
  - The shell command:
    - is a one-line `! ` code block (`shellSuggestionLine`): no control or invisible characters,
      at most 400 characters;
    - the provider runs it in a shell outside its permission checks, so the page shows it whole
      before the confirming click;
    - is typed only while the session waits, only when it equals what the page showed, and once.
  - The lines the keys endpoint types (/compact with its instructions, the shell command) are typed
    only while the session's input line is empty (check below), else refused saying so.
  - An option's digit (1–5) is never sent while the session's input line holds text (check below),
    where it would land after the text there: refused saying so.
  - No key at all while the pane is in tmux copy mode.
  - Everything the keys endpoint sends goes only to the pane of a registered, live session:
    - after checking that the pane's process is that session's process or one of its ancestors;
    - only while that session holds the foreground and is not stopped (check below).
  - The developer's answer or message to a session is pasted into that session's pane as one
    bracketed paste (`tmux load-buffer` from stdin, `paste-buffer -p`) and then Enter, only under
    all the conditions below; otherwise it is delivered as today:
    - exactly as the page showed it (no control or invisible characters);
    - only to the session it was written to;
    - only while its input line is empty and it holds the foreground and is not stopped (checks
      below);
    - once.
  - The two checks named above:
    - input line empty: read with `tmux capture-pane`, its text used for nothing else;
    - holds the foreground and is not stopped: that session's own process, the same one (by its
      start time), holds the foreground of the pane's own terminal and is not stopped (read from
      `/proc/<pid>/stat` of it and of the pane's process).
