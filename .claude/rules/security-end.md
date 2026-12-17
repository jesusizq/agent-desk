---
paths:
  - "src/core/proc.ts"
  - "src/server/server.ts"
---

# Security: the end endpoint

Part of `security.md` (always loaded); it loads when you open a file it governs.

## Server

- Ending a session, one of the four exceptions in `security.md` to "no endpoint executes commands,
  spawns processes or reads arbitrary paths", only at the developer's own action on the page after
  a confirming click:
  - the end endpoint sends SIGTERM to a registered, live session's own process;
  - only after checking in /proc that the pid still has the start time the session recorded
    (`src/core/proc.ts`);
  - no other signal, and no process the session did not register as its own.
