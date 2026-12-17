// @ts-check
// The developer's unsent text as this tab has it and as the device keeps it for every tab: an entry of the storage for
// each box. A storage is no lock: a tab reads what another wrote only later, and may write over it meanwhile. So each
// text is known by its write, an entry says the last write of each tab seen by whoever wrote it, and one rule (merge)
// joins any two of them, at load, at each write and at each one heard of: a text goes only where one that had seen it
// has it no more. Written in two tabs, neither having seen the other, both stay: the newer in the box, the other aside.
import { SEND_ID } from "./input-rules.js";

/** A send from a conversation, until it is delivered: what it answers or writes to, its session, and why it did not go. @typedef {{ key: string, sid: string, error: string }} Sending */
/**
 * `about`: what it was written for, as last known; `at`: when it was last written (ms); `told`: when the status line
 * said its box is gone; `aside`: a newer one has its box. @typedef {{ text: string, images: string[], about: string, at: number, told?: number, send?: Sending, aside?: true }} Draft
 */
/**
 * What is kept of a box: its texts by the write each is («tab.ms»), and the last write seen of each tab. One seen and
 * not there was written over, sent or discarded; with none left, the entry only says so.
 * @typedef {{ saw: Record<string, number>, texts: Record<string, Draft> }} Entry
 */
/**
 * Whether a draft's box can show (`undefined`, the desk does not say now), what it is for, and whether what it says
 * went already, so nothing of it is unsent. @typedef {{ open: boolean | undefined, about: string, went: boolean }} Standing
 */
/**
 * `name`: the storage's keys of the drafts begin with it; `tab`: an id no other tab has, nor this one once loaded again;
 * `changed`: a box has another text now; `refused`: the device did not take a text (its storage threw: full, or locked
 * since), said once, and what it returns called once the device has all; `locked`: whether it takes none from this tab
 * now, its unlock having ended; `unreadable`: what was dropped for being so.
 * @typedef {{
 *   storage: Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">, name: string, tab: string, now: () => number,
 *   standing: (key: string, draft: Draft) => Standing,
 *   changed: (key: string) => void, refused: (error: unknown) => () => void, locked: () => boolean, unreadable: (what: string) => void,
 * }} Surroundings
 */

/** The kind of a message on its way or not sent, by the id of its send (conversation.js). */
export const SENT = "sent";

const DAY_MS = 24 * 60 * 60_000;
/** Unsent text is kept this long since it was last written and the developer told of it. */
const KEPT_MS = 30 * DAY_MS;

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isObject = (v) => typeof v === "object" && v !== null;
/** @param {unknown} v */
const isTexts = (v) => Array.isArray(v) && v.every((x) => typeof x === "string");
/** @param {unknown} v */
const isDraft = (v) =>
  isObject(v) &&
  typeof v.text === "string" &&
  isTexts(v.images) &&
  typeof v.about === "string" &&
  typeof v.at === "number" &&
  (v.told === undefined || typeof v.told === "number") &&
  (v.aside === undefined || v.aside === true) &&
  (v.send === undefined || (isObject(v.send) && isTexts([v.send.key, v.send.sid, v.send.error])));
/** @param {unknown} v @returns {v is Entry} */
const isEntry = (v) => isObject(v) && isObject(v.saw) && Object.values(v.saw).every((ms) => typeof ms === "number") && isObject(v.texts) && Object.entries(v.texts).every(([write, draft]) => /^[^.]+\.\d+$/.test(write) && isDraft(draft));

/** @param {unknown} a @param {unknown} b */
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** @param {Draft} d */
const blank = (d) => !d.text.trim() && !d.images.length;
/** @param {Entry} entry @param {string} write */
function saw(entry, write) {
  const dot = write.lastIndexOf(".");
  return (entry.saw[write.slice(0, dot)] ?? 0) >= Number(write.slice(dot + 1));
}
/** @type {Entry} */
const NOTHING = { saw: {}, texts: {} };
/** In one order: the same entry reads the same in every tab. @template T @param {Record<string, T>} of @returns {Record<string, T>} */
const sorted = (of) => Object.fromEntries(Object.entries(of).sort(([a], [b]) => (a < b ? -1 : 1)));
/** With other marks, a text is the same write. @param {Entry} entry @param {string} write @param {Draft} draft @returns {Entry} */
const marked = ({ saw, texts }, write, draft) => ({ saw, texts: { ...texts, [write]: draft } });
/** The write that has the box: none, all there are being aside. @param {Entry} entry */
const inBox = ({ texts }) => Object.keys(texts).find((write) => !texts[write]?.aside);

/** To be told of, whatever was said of its box before. @param {Draft} draft @returns {Draft} */
const setAside = ({ told: _, ...draft }) => ({ ...draft, aside: true });
/**
 * The one rule: what is known from both. The marks of a text (`told`, `about`, `send`) are no write: those of `b`.
 * @param {Entry} a @param {Entry} b @returns {Entry}
 */
function merge(a, b) {
  const known = { ...a.saw };
  for (const [tab, ms] of Object.entries(b.saw)) known[tab] = Math.max(ms, known[tab] ?? 0);
  const texts = Object.entries({ ...a.texts, ...b.texts }).filter(([write]) => (write in a.texts || !saw(a, write)) && (write in b.texts || !saw(b, write)));
  const [boxed] = texts.filter(([write, { aside }]) => !aside && !a.texts[write]?.aside).sort(([wa, da], [wb, db]) => db.at - da.at || (wa < wb ? 1 : -1));
  return { saw: sorted(known), texts: sorted(Object.fromEntries(texts.map(([write, draft]) => [write, write === boxed?.[0] || draft.aside ? draft : setAside(draft)]))) };
}

// ---------- The one value older pages kept every draft in ----------

/** @typedef {{ id: string, key: string, sid: string, text: string, images: string[], error: string }} OlderSend */
/** @typedef {{ drafts: [string, string][], images: [string, string[]][], unsent: OlderSend[] }} Older */
/** Its lists and their keys; what each draft holds is checked as any other's (isVersion). @param {string} raw @returns {Older} */
function parseOlder(raw) {
  /** @type {unknown} */
  const all = JSON.parse(raw);
  if (!isObject(all)) throw new Error("not an object");
  const { drafts = [], images = [], unsent = [] } = all;
  /** @param {unknown} v */
  const byKey = (v) => Array.isArray(v) && v.every((x) => Array.isArray(x) && typeof x[0] === "string");
  if (!byKey(drafts) || !byKey(images) || !Array.isArray(unsent) || !unsent.every(isObject)) throw new Error("not the lists of an older page");
  return /** @type {Older} */ ({ drafts, images, unsent });
}
/** A UUID, the same for the same words at any reading: the desk refuses the counter that was once a message's id. @param {OlderSend} o */
function olderSendKey({ id, key, sid, text, images }) {
  if (SEND_ID.test(id)) return `${SENT}-${id}`;
  const words = JSON.stringify([id, key, sid, text, images]);
  const hex = [1, 2, 3, 4].map((seed) => {
    let n = seed;
    for (let i = 0; i < words.length; i++) {
      n = Math.imul(n ^ words.charCodeAt(i), 0x5bd1e995);
      n ^= n >>> 15;
    }
    return (n >>> 0).toString(16).padStart(8, "0");
  }).join("");
  return `${SENT}-${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20)}`;
}
/** The write of every draft in it: none had a date, and each write of this page has seen them. */
const OLDER = "older.0";
/** Its drafts, each as the entry it would be, the same at each reading. @param {Older} older @returns {Map<string, unknown>} */
function entriesIn({ drafts, images, unsent }) {
  const undated = { text: "", images: [], about: "", at: 0 };
  /** @type {Map<string, object>} */
  const out = new Map(drafts.map(([key, text]) => [key, { ...undated, text }]));
  for (const [key, ids] of images) out.set(key, { ...undated, ...out.get(key), images: ids });
  for (const o of unsent) out.set(olderSendKey(o), { ...undated, text: o.text, images: o.images, send: { key: o.key, sid: o.sid, error: o.error } });
  return new Map([...out].map(([key, draft]) => [key, { saw: {}, texts: { [OLDER]: draft } }]));
}

// ---------- The store ----------

/** The drafts of a tab, read from the device. @param {Surroundings} surroundings */
export function draftStore({ storage, name, tab, now, standing, changed, refused, locked, unreadable }) {
  /** @type {Map<string, Entry>} */
  const held = new Map();
  /** Those the device may not have as they are here: written with the next write. @type {Set<string>} */
  const behind = new Set();
  /** The boxes this tab said are gone, until each is back or its text went, with the write it marked `told`: once, as another tab that has the box takes that away. @type {Map<string, string>} */
  const saidGone = new Map();
  /** Takes back that the device refused a text, until it has all. @type {(() => void) | undefined} */
  let unsay;
  let last = 0;

  /** @param {string} key */
  const nameOf = (key) => `${name}:${key}`;
  /** @returns {Older | undefined} */
  function older() {
    const raw = storage.getItem(name);
    if (raw === null) return undefined;
    try {
      return parseOlder(raw);
    } catch (error) {
      storage.removeItem(name);
      unreadable(`all an older page kept (${/** @type {Error} */ (error).message})`);
      return undefined;
    }
  }
  /** A draft older pages kept is out of their value once it has an entry of its own, or went. @param {string} key */
  function leaveOlder(key) {
    const was = older();
    if (!was || !entriesIn(was).has(key)) return;
    const left = { drafts: was.drafts.filter(([k]) => k !== key), images: was.images.filter(([k]) => k !== key), unsent: was.unsent.filter((o) => olderSendKey(o) !== key) };
    if (entriesIn(left).size) storage.setItem(name, JSON.stringify(left));
    else storage.removeItem(name);
  }
  /** @param {string} key */
  function remove(key) {
    leaveOlder(key);
    storage.removeItem(nameOf(key));
  }
  /** @param {string} raw @returns {unknown} */
  function parse(raw) {
    try {
      return JSON.parse(raw);
    } catch {
      return null; // no entry, as any other value that is not one: read() drops it and says so
    }
  }
  /** The device's, as this tab sees it now. One that cannot be read goes alone. @param {string} key */
  function read(key) {
    const raw = storage.getItem(nameOf(key));
    const was = raw === null ? older() : undefined;
    const entry = raw === null ? was && entriesIn(was).get(key) : parse(raw);
    if (entry === undefined || isEntry(entry)) return entry;
    remove(key);
    unreadable(key);
    return undefined;
  }

  /** @param {string} key */
  const entryOf = (key) => held.get(key) ?? NOTHING;
  /** The draft in its box. @param {string} key */
  function get(key) {
    const entry = entryOf(key);
    return entry.texts[inBox(entry) ?? ""];
  }
  /** @param {string} key @param {Entry} entry */
  function hold(key, entry) {
    const was = get(key);
    held.set(key, entry);
    if (!same(was, get(key))) changed(key);
  }
  /** Knows what the device has. Nothing there says nothing, gone long ago or with the unlock, but of what an older page kept. @param {string} key */
  function look(key) {
    const theirs = read(key);
    learn(key, theirs ?? NOTHING);
    if (same(entryOf(key), theirs)) behind.delete(key);
    else if (theirs) behind.add(key);
  }
  /** @param {string} key @param {Entry} theirs */
  function learn(key, theirs) {
    const mine = held.get(key);
    hold(key, mine ? merge(mine, theirs) : theirs);
  }
  /** Writes on the device what is held of `key`; throws when refused. @param {string} key */
  function save(key) {
    storage.setItem(nameOf(key), JSON.stringify(entryOf(key)));
    leaveOlder(key);
    behind.delete(key);
  }
  /** Holds `entry` and writes it, with what the device refused before; `later`, at the next flush. @param {string} key @param {Entry} entry @param {boolean} [later] */
  function put(key, entry, later = false) {
    hold(key, entry);
    behind.add(key);
    if (!later) flush(key);
  }
  /** @param {string} key */
  function flush(key) {
    /** @type {{ error: unknown } | undefined} */
    let failed;
    for (const k of [...behind]) {
      const theirs = read(k) ?? NOTHING;
      const next = merge(theirs, entryOf(k));
      // Another's text comes to its box when heard of, never in the middle of what the developer does in this one.
      if (k !== key && inBox(next) !== inBox(entryOf(k))) continue;
      // Told of while only here, its 30 days begin where the other tabs can say that its box is back.
      for (const [write, draft] of Object.entries(next.texts)) if (draft.told && !theirs.texts[write]) next.texts[write] = { ...draft, told: now() };
      hold(k, next);
      try {
        save(k);
      } catch (error) {
        failed = { error };
      }
    }
    if (failed) unsay ??= refused(failed.error);
    else if (!behind.size) {
      unsay?.();
      unsay = undefined;
    }
  }
  /** The device dropped all it kept and takes writes again (unlocked again): what is held here goes back to it. */
  function keepAgain() {
    for (const [key, { texts }] of held) if (Object.keys(texts).length) behind.add(key);
    flush("");
  }

  /** The entry of `key` after a write of this tab, later than any it has seen there: `write` goes, `draft` is in its place. @param {string} key @param {string | undefined} write @param {Draft} [draft] @returns {Entry} */
  function written(key, write, draft) {
    const { saw, texts } = entryOf(key);
    last = Math.max(now(), last + 1, ...Object.values(saw).map((ms) => ms + 1));
    const { [write ?? ""]: _, ...left } = texts;
    return { saw: sorted({ ...saw, [tab]: last }), texts: sorted(draft ? { ...left, [`${tab}.${last}`]: { ...draft, at: last } } : left) };
  }
  /** The developer wrote: what `what` says of the draft `key`, now; `later` (typing), kept on the device at the next flush. @param {string} key @param {Partial<Draft>} what @param {boolean} [later] */
  function write(key, what, later = false) {
    const was = get(key);
    const next = { text: "", images: [], about: "", at: 0, ...was, ...what };
    const { open, about } = standing(key, next);
    const before = inBox(entryOf(key));
    const sameText = was && was.text === next.text && same(was.images, next.images);
    // Its box is back, told again if it goes; or another text, whose 30 days are its own.
    if (open || !sameText) delete next.told;
    if (open) saidGone.delete(key);
    const draft = { ...next, about };
    put(key, before && sameText ? marked(entryOf(key), before, draft) : written(key, before, draft), later);
  }
  /** @param {string} key @param {string} write @param {Draft} draft */
  const goneName = (key, write, draft) => (draft.aside ? `${key} ${write}` : key);
  /** The developer sent, saved, cancelled or discarded it, or its time is over: `write`, or the one in its box. @param {string} key @param {string} [write] */
  function drop(key, write = inBox(entryOf(key))) {
    const draft = entryOf(key).texts[write ?? ""];
    if (!write || !draft) return;
    saidGone.delete(goneName(key, write, draft));
    put(key, written(key, write));
    // Locked, as put() said: it went from there with the unlock, and what is there is not this tab's to change.
    const theirs = behind.has(key) && !locked() ? read(key) : undefined;
    if (!theirs) return;
    // Refused, for what else is here: it goes from there all the same, with what it was before. Less always fits.
    const left = Object.entries(theirs.texts).filter(([w]) => w !== write && (draft.aside || w in entryOf(key).texts));
    if (storage.getItem(nameOf(key)) !== null) storage.setItem(nameOf(key), JSON.stringify({ saw: theirs.saw, texts: Object.fromEntries(left) }));
    else if (!left.length) leaveOlder(key);
  }
  /** Marks a text the device has, whatever else of its entry was refused. @param {string} key @param {string} write @param {Draft} draft */
  function mark(key, write, draft) {
    const theirs = read(key);
    if (!theirs?.texts[write]) return;
    const entry = marked(theirs, write, draft);
    try {
      storage.setItem(nameOf(key), JSON.stringify(entry));
    } catch {
      return; // not marked here either: kept later, the mark would be older than what other tabs saw since
    }
    leaveOlder(key);
    learn(key, entry);
  }
  /**
   * Another tab wrote `value` in `storageKey`, where this one may have written since; with no `storageKey` all may be
   * another. With no `value`, as at the unlock's end, nothing is written: the device is not to keep it any more.
   * @param {string | null} storageKey @param {string | null} value
   */
  function hear(storageKey, value) {
    if (storageKey?.startsWith(nameOf(""))) {
      const key = storageKey.slice(nameOf("").length);
      const theirs = value === null ? undefined : parse(value);
      if (isEntry(theirs)) learn(key, theirs);
      look(key);
      if (theirs) flush(key);
    } else if (storageKey === null || storageKey === name) {
      const was = older();
      const names = Array.from({ length: storage.length }, (_, i) => storage.key(i) ?? "").filter((k) => k.startsWith(nameOf("")));
      for (const key of new Set([...held.keys(), ...(was ? entriesIn(was).keys() : []), ...names.map((k) => k.slice(nameOf("").length))])) look(key);
    }
  }

  /** What went is said for a day, for every open tab to hear, and for as long as its box may be written in: with no lock, what one took out could be what another has just written. @param {string} key */
  function forget(key) {
    if (behind.has(key) || now() - Math.max(0, ...Object.values(entryOf(key).saw)) < DAY_MS || standing(key, { text: "", images: [], about: "", at: 0 }).open !== false) return;
    remove(key);
    held.delete(key);
  }

  /**
   * The drafts with no box to show them now, last written first, and what each was for; `gone`, those whose box the
   * desk says is gone and nobody was told yet, told from now on. One the desk only does not have now (a question held
   * while its turn's end is checked, a board it cannot read) is listed too, untold, and never ages.
   * @returns {{ list: { key: string, write: string, draft: Draft, about: string }[], gone: boolean }}
   */
  function unsent() {
    const list = [];
    let gone = false;
    for (const key of held.keys()) {
      if (!Object.keys(entryOf(key).texts).length) {
        forget(key);
        continue;
      }
      look(key);
      for (const [write, draft] of Object.entries(entryOf(key).texts)) {
        const { open: boxOpen, about, went } = standing(key, draft);
        const open = draft.aside ? false : boxOpen;
        const name = goneName(key, write, draft);
        if (open) {
          saidGone.delete(name);
          // Its box is back: told again if it goes. Not at once: it may come and go.
          const { told = Infinity, ...back } = draft;
          if (now() - told > DAY_MS) mark(key, write, back);
          continue;
        }
        const nothing = went || blank(draft);
        // What the device refused does not age: no other tab could say that its box is back.
        if (open === false && same(read(key)?.texts[write], draft) && now() - Math.max(draft.at, nothing ? 0 : (draft.told ?? Infinity)) > KEPT_MS) {
          drop(key, write);
          continue;
        }
        if (nothing) continue;
        if (open === false && !draft.told && saidGone.get(name) !== write) {
          gone ||= !saidGone.has(name);
          saidGone.set(name, write);
          mark(key, write, { ...draft, about, told: now() });
        }
        list.push({ key, write, draft, about });
      }
    }
    return { list: list.sort((a, b) => b.draft.at - a.draft.at), gone };
  }

  hear(null, null);
  return {
    get,
    write,
    flush,
    keepAgain,
    drop,
    hear,
    unsent,
    /** Every one, also those aside, by the key of its box. @returns {[string, Draft][]} */
    all: () => [...held].flatMap(([key, { texts }]) => Object.values(texts).map((draft) => /** @type {[string, Draft]} */ ([key, draft]))),
  };
}
