// @ts-check
// What the page keeps of the desk in this device's storage, all of it gone once the device's PIN unlock ends: its
// keys, the one way to write them, and the mark that tells a page whether the device was wiped since it last knew it
// unlocked. A page may miss a wipe (another tab's, or asleep): it checks the mark at each write instead of being told.
import { TEXT } from "./text.js";

/** What begins the name of each draft kept on this device (draft-store.js). */
export const DRAFTS_KEY = "agent-desk:drafts";
/**
 * What begins the keys where the page keeps, per review, the changes not saved to the desk yet (a key a desk page,
 * `<REVIEWS_KEY>:<sender>`; the key alone holds what an older desk page kept) and where it was scrolled
 * (`<REVIEWS_KEY>:device`).
 */
export const REVIEWS_KEY = "agent-desk:reviews";
/** Where the page keeps the projects chosen in its filter on this device. */
export const PROJECTS_KEY = "agent-desk:projects";
/** Whether `key` is one of those above, or begins with one. @param {string} key */
export const ofTheDesk = (key) => [DRAFTS_KEY, REVIEWS_KEY, PROJECTS_KEY].some((kept) => key === kept || key.startsWith(`${kept}:`));

/**
 * The mark: written anew at each wipe and at each unlock (markDevice). A browser may show a tab in another process what
 * is written here only once the task that tab runs ends, so a write of that very task can still land after the wipe
 * (the PIN page wipes it then).
 */
export const FORGOTTEN_KEY = "agent-desk:forgotten";
/** The mark on the device now. */
export const deviceMark = () => localStorage.getItem(FORGOTTEN_KEY);
/** The mark this page may write under: the one it loaded with or last knew the device unlocked under (unlockedUnder); undefined once this page marked the device anew. @type {string | null | undefined} */
let own = deviceMark();
/** Whether this page may write to the device: no page marked it anew since the mark this one has. */
export const keepsDevice = () => deviceMark() === own;

/** Marks the device anew: each page must ask the desk before it writes there again, and what a request sent before is answered says nothing of the unlock since. */
export function markDevice() {
  own = undefined;
  localStorage.setItem(FORGOTTEN_KEY, crypto.randomUUID());
}

/** Drops what a device behind the PIN keeps of the desk in its storage, its unlock over (endUnlock, the PIN page); throws when only the mark, for the other tabs to know, could not be written. */
export function forgetDevice() {
  own = undefined;
  for (const key of Object.keys(localStorage)) if (ofTheDesk(key)) localStorage.removeItem(key);
  markDevice();
}

const again = new EventTarget();
/** Runs `run` when this page may write again to a device wiped meanwhile, which has nothing this page wrote before. @param {() => void} run */
export const onKeepsAgain = (run) => again.addEventListener("again", run);
/**
 * The desk answered, as to an unlocked device, a request this page sent after it read `mark`: the device was unlocked
 * after that wipe, so the page may write under it, unless another wipe came since.
 * @param {string | null} mark
 */
export function unlockedUnder(mark) {
  if (own === undefined || own === mark || mark !== deviceMark()) return;
  own = mark;
  again.dispatchEvent(new Event("again"));
}

/** The device's storage for the keys above, the only way they are written: it refuses (throws), as a full one does, what a page that may not write would put back. */
export const deviceStorage = {
  /** @param {string} key @param {string} value */
  setItem(key, value) {
    if (!keepsDevice()) throw new Error(TEXT.lockedSince);
    localStorage.setItem(key, value);
  },
  /** @param {string} key */
  getItem: (key) => localStorage.getItem(key),
  /** @param {string} key */
  removeItem: (key) => localStorage.removeItem(key),
  /** @param {number} i */
  key: (i) => localStorage.key(i),
  get length() {
    return localStorage.length;
  },
};
