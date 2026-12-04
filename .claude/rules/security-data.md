---
paths:
  - "src/store/**"
  - "src/board/**"
  - "src/core/ids.ts"
  - "src/server/**"
  - "src/web/sw.js"
  - "src/web/boot.js"
---

# Security: data

Part of `security.md` (always loaded), moved here word for word; it loads when you open a file it governs.

## Data

- Store files 0600, directories 0700, under `~/.cache/agent-desk/` only.
- The boards (`~/boards/`: its mark `.agent-desk-boards`, each project's folder and its lock beside
  it, directories 0700, files 0600) are the only data outside the store: written atomically under a
  lock, then committed to their own local repository by `git` run as an argument list (no shell)
  with hooks, signing and discovery above the folder turned off; never pushed.
- The desk server only reads the boards, for the desk state: a validated project's `board.md`
  through the same guards as a write, with no git and no process (the repository's mark read from
  the start of its `.git/config`); a missing board creates nothing.
- A device that reached the desk through the tailnet keeps what it saved of the desk (the service
  worker's copy, images in its browser cache, review pages and their progress, drafts and unsent
  messages) only while its PIN unlock lasts: every answer to it carries the unlock's end
  (`X-Agent-Desk-Unlock-Ends`), and the device
  deletes all of it at a locked answer, at the push saying the PIN ended, or once that end has
  passed, never showing it after, even offline; only this computer keeps its copy without an end.
- Ids used in paths are validated against a strict pattern; resolved paths must stay inside the
  store (no traversal through project, session or image names).
- Images and review pages are copied into the store and served from it by id; never served from the
  path a session reported (a review page's own images, only from its folder, are inlined when it is
  copied).
- Writes are atomic (temp file + rename); readers survive partial and concurrent writes.
