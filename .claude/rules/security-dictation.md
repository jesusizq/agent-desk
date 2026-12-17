---
paths:
  - "src/server/whisper.ts"
  - "src/server/dictation.ts"
  - "src/web/dictate.js"
  - "src/web/dictate-worklet.js"
  - "scripts/setup-whisper"
---

# Security: dictation

Part of `security.md` (always loaded); it loads when you open a file it governs.

## Server

- Dictation, one of the four exceptions in `security.md` to "no endpoint executes commands, spawns
  processes or reads arbitrary paths", only at the developer's own action on the page, without a
  confirming click:
  - The dictation endpoints, at a tap on a reply box's mic, run the installed speech engine
    (whisper.cpp's `whisper-server`, `src/server/whisper.ts`) as the desk's own child:
    - the fixed binary and model under `AGENT_DESK_WHISPER_HOME` (an absolute path);
    - an argument list, no shell;
    - listening only on a unix socket in the store's `run/` directory (0700, so no other user and
      no web page reaches it, and no port can be taken from it while its model loads);
    - a socket left at that path is removed before the start.
  - The engine is stopped with SIGTERM (SIGKILL 10 s later):
    - after 5 minutes idle;
    - when it is not ready within 120 s;
    - when it fails to answer (120 s at most);
    - or when its pid file cannot be written.
  - The engine is stopped with SIGTERM when the desk ends; one still running then is ended at the
    next desk's start (below).
  - Its pid and /proc start time are kept in `run/whisper.sock.pid` with those of the desk that
    started it.
  - A desk that finds there a process with that very pid, start time and arguments (read from its
    /proc `stat` and `cmdline`: one a desk killed before it could stop it left), started by a desk
    no longer running (or by this very desk), ends it the same way before starting its own.
  - This desk refuses to start the engine, signalling nothing:
    - while another desk recorded in the pid file still runs (two desks on one store);
    - or while that pid and start time run with other arguments.
  - Dictation signals no process but its own engine.
  - The desk sends the engine only the audio the developer recorded on the page (a checked 16 kHz
    mono PCM WAV of at most 120 s) with a checked prompt.
  - The desk keeps no audio or transcript: both stay in memory, never written or logged.
  - The text goes into the box, never sent on its own.
