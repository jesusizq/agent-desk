# Security

The desk shows text written by AI sessions and turns clicks into text typed into those sessions:
anything that reaches it can steer an agent. Treat every input as untrusted and every output as a
command.

- Bind 127.0.0.1 only; the developer's other devices only through Tailscale Serve, behind the PIN.
- No outbound network calls but the opt-in Web Push, never carrying a session's text.
- No endpoint executes commands, spawns processes or reads arbitrary paths, with four exceptions,
  each only at the developer's own action on the page (all but dictation after a confirming click):
  tmux keys, ending a session, dictation, starting a session.
- Store files 0600, directories 0700, under `~/.cache/agent-desk/` only; writes atomic.
- Ids used in paths validated; resolved paths inside the store.
- Session text renders as plain text or sanitised Markdown under a strict CSP.
- An answer is delivered exactly as shown, never rewritten, and only to the session that asked (a
  card's brief quotes the card's past: `security-data.md`).
- A board notice (the developer moved a card a session holds):
  - reaches only that session;
  - arrives in a frame the desk writes with the card's own text quoted, never as the developer's
    words;
  - never wakes that session.

The full rules are in `security-*.md` beside this file, each loaded when you open a file it
governs (server, push, keys, end, dictation, start, proc-reads, data, error-log, ui,
editor-extension, supply-chain); before changing one of those areas from a file outside its paths,
read its file.
