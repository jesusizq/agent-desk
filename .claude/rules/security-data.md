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
  it, directories 0700, files 0600) are the only data outside the store: `board.md`, its history, its
  archive (`archive.md`: the cards archived, in the board's format), its identity (`board.json`: the
  board's own id and every card id it has given), its last write (`board.last`),
  each card's folder (`cards/<id>/`: its `note.json` and `facts.json`, what code records of the
  card), the project's note (`note.json`),
  the note of a two-file change under way (`archive.intent`), the texts a change from outside
  replaced (`outside/`, the latest 50 kept) and the marks of a two-file change a hand edit cut short
  (`outside/cut-*.md`: the card's lines and the note, never pruned, kept until the developer removes
  them), each a plain file (never a link), written atomically
  under the board's lock by one board writer, in its own process: no git, no other process.
- The desk server reads the boards for the desk state through the same guards as a write, and
  writes one only through the board writer, only at the developer's own action on the page (moving
  a card, adding one, renaming one, setting what it waits for, adding, changing, ticking or removing
  one of its subtasks, deleting, archiving or restoring one, saving the board's whole text from «Edit
  file» after its review, putting back a card a hand edit took away, removing an item of the
  project's note, undoing the last of those), for a
  validated project whose board exists: it never makes a root, a project's folder or a board.
- A card's brief, printed to the session taking the card, may quote what was recorded of it: the
  developer's answers and messages to the sessions that held it, their turns' last messages, their
  unfinished agents' briefs, the card's and the project's notes; each part labelled with author and
  time, as data. No other session's conversation reaches a session.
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
