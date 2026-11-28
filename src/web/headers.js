// @ts-check
// The desk's own headers, by name: one module for the server, the page and its service worker, which
// the desk also serves.

/** On every write the page sends: the per-install secret (src/server/security.ts checks it). */
export const SECRET_HEADER = "X-Agent-Desk-Secret";
/** What the desk answers a device whose unlock ended: the PIN page, or 401 to anything else. */
export const LOCKED_HEADER = "X-Agent-Desk-Locked";
/** When the unlock of a device that entered the PIN ends (ms); this computer's answers never carry it. */
export const UNLOCK_ENDS_HEADER = "X-Agent-Desk-Unlock-Ends";
/** On an answer the service worker gave from its saved copy: when it saved it (ISO time). */
export const SAVED_AT_HEADER = "X-Agent-Desk-Saved-At";
