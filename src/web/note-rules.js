// @ts-check
// The sections of a card's note and of a project's: one table for the core, which reads and writes notes
// (src/board/note.ts), and the page, which draws them; the desk also serves it.

/** A card's note: each section's key, its heading in a note file and on the page, whether it is one text or a list, and what goes there. */
export const CARD_NOTE = /** @type {const} */ ([
  { key: "next", heading: "Next step", kind: "text", about: "where to start, and how to know it is right" },
  { key: "state", heading: "State", kind: "text", about: "what is done and verified, and what is not" },
  { key: "decisions", heading: "Decisions", kind: "list", about: "what was decided, and why" },
  { key: "discarded", heading: "Discarded", kind: "list", about: "an approach dropped, and why" },
  { key: "keyFiles", heading: "Key files", kind: "list", about: "the files the work turns on" },
  { key: "verify", heading: "Verify", kind: "list", about: "how to check it works" },
  { key: "pitfalls", heading: "Pitfalls", kind: "list", about: "what goes wrong easily" },
  { key: "fromYou", heading: "From you", kind: "list", about: "the developer's own words that steer the work" },
]);

/** A project's note, true of all its tasks: lists only. */
export const PROJECT_NOTE = /** @type {const} */ ([
  { key: "verify", heading: "Verify", kind: "list", about: "how to check the project works" },
  { key: "standing", heading: "Standing instructions", kind: "list", about: "what the developer asks of every task" },
  { key: "pitfalls", heading: "Pitfalls", kind: "list", about: "what goes wrong easily in this project" },
  { key: "keep", heading: "Do not delete", kind: "list", about: "what must survive a clean-up" },
]);
