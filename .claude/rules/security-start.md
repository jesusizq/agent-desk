---
paths:
  - "src/core/start.ts"
  - "src/core/tmux.ts"
  - "src/server/start.ts"
  - "src/server/server.ts"
  - "src/project/places.ts"
  - "src/web/start.js"
  - "adapters/**"
---

# Security: starting a session

Part of `security.md` (always loaded); it loads when you open a file it governs.

## Server

- Starting a session is one of the four exceptions in `security.md` to "no endpoint executes
  commands, spawns processes or reads arbitrary paths", only at the developer's own action on the
  page after a confirming click.

## Starting a session

- Only at the developer's click on the page, confirmed by a second click.
- Runs `tmux new-window` with an argument list, never through a shell.
- The provider's adapter fixes the command in its code:
  - the tool;
  - the id the desk gives the session;
  - model and effort from the adapter's lists (its defaults read from the tool's own settings);
  - the first message after `--`, unchanged.
- Resumes only a conversation the desk recorded, in the folder it recorded.
- Opening the window runs the adapter only to read its lists and the tool's defaults, with no
  confirming click; it starts nothing.
- A message that is exactly one of the tool's own subcommand names (update, doctor…) is refused:
  the tool could run it instead of taking it as a message.
- Starts only in a validated folder, never a typed path:
  - a known project;
  - a recorded session's folder;
  - or at most two levels inside `~/Projects` (resolved, no link out).
- Lists folder names only.
- Each point is enforced by the start code's validation and its tests.
