---
paths:
  - "src/core/proc.ts"
  - "src/server/server.ts"
---

# Security: the end endpoint

Part of `security.md` (always loaded), moved here word for word; it loads when you open a file it governs.

## Server

- No endpoint executes commands, spawns processes or reads arbitrary paths, with four exceptions,
  each only at the developer's own action on the page (all but dictation after a confirming click):
  - the end endpoint sends SIGTERM to a registered, live session's own process, only after checking
    in /proc that the pid still has the start time the session recorded (`src/core/proc.ts`); no
    other signal, and no process the session did not register as its own;
