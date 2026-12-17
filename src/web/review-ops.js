// @ts-check
// A review page's changes to its saved state, as operations: the store applies them under the review's
// lock, the desk page folds them while they wait on a device, the service worker applies them to its
// offline copy. Each one sets one field to a value it carries whole (a key, a top-level property of the
// JSON object a key holds, an option's mark, a group's None of these), never a difference from a value
// it read: applied twice, or folded with a later one,
// it leaves the state as applying each once in order does, so retries, reloads and two devices cannot
// change what it means.

import { OPTION_LABEL_MAX, OPTION_NOTE_MAX, OPTIONS_KEY, REVIEW_KEY_MAX, REVIEW_STATE_MAX } from "./review-rules.js";

export const OPTION_PICKS = /** @type {const} */ (["choose", "iterate", "discard"]);
/** @typedef {(typeof OPTION_PICKS)[number]} Pick */
/** @typedef {{ pick: Pick, note?: string }} MarkValue */
/**
 * set, remove, clear: a whole key, or every key. prop: one top-level property of the JSON object a key holds,
 * `value` its JSON (none: deleted); a key holding no object is taken as an empty one. mark: one option's mark under OPTIONS_KEY, by its group's
 * question and its label (none: taken back). none: a group's None of these, with its why (none: taken back).
 * order: the page's order of a group's options (`group`), or of its groups (none), the same on every device
 * showing the round: the marks there are where it comes are put in it (the shim says it after the marks it changed).
 * @typedef {{ op: "set", key: string, value: string } | { op: "remove", key: string } | { op: "clear" }
 *   | { op: "prop", key: string, prop: string, value?: string }
 *   | { op: "mark", group: string, label: string, mark?: MarkValue }
 *   | { op: "none", group: string, none?: string }
 *   | { op: "order", group?: string, names: string[] }} ReviewOp
 */
/** @typedef {{ label: string, pick: Pick, note?: string }} Mark */
/** @typedef {{ name: string, none?: string, options: Mark[] }} Group */

/** The most groups of options a page's marks hold, and options a group. */
export const OPTION_GROUPS_MAX = 100;
export const OPTIONS_PER_GROUP_MAX = 100;
/** The most operations one change carries. */
export const REVIEW_OPS_MAX = 10_000;
/** A change's id, and its sender's, made by the desk page that sends it, so the desk applies a change sent again only once. */
export const CHANGE_ID = /^[A-Za-z0-9_-]{16,64}$/;
/**
 * How many senders' last change the desk remembers, per round's state and per round's late answers. A sender (one
 * desk page as loaded) sends its changes to each of them one at a time, in order, so its last one is all the desk
 * needs to know one sent again; past this many, the sender that wrote least recently is let go.
 */
export const SENDERS_MAX = 256;

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
/** @param {unknown} v @param {number} max */
const isText = (v, max) => typeof v === "string" && v.length <= max;
/** As src/core/check.ts says what it got. @param {unknown} v */
const described = (v) => (typeof v === "string" ? JSON.stringify(v.length > 60 ? `${v.slice(0, 60)}…` : v) : v === null ? "null" : Array.isArray(v) ? "a list" : typeof v === "object" ? "an object" : String(v));
/** What is wrong with `v` as text of at most `max` characters, if anything. @param {unknown} v @param {number} max */
const notText = (v, max) => (typeof v !== "string" ? `expected text, got ${described(v)}` : v.length > max ? `text longer than ${max} characters` : undefined);

/**
 * One operation as a page or a device sent it, checked against the review's limits: the operation, or what is
 * wrong with it, said as src/core/check.ts says it. Marks are checked whole once applied (src/core/options.ts).
 * @param {unknown} v @param {string} where @returns {{ op: ReviewOp } | { problem: string }}
 */
export function readReviewOp(v, where) {
  if (!isObject(v)) return { problem: `${where}: expected an object, got ${described(v)}` };
  /** @param {string} field @param {unknown} value @param {number} max @returns {{ problem: string } | undefined} */
  const check = (field, value, max) => {
    const wrong = notText(value, max);
    return wrong === undefined ? undefined : { problem: `${where}.${field}: ${wrong}` };
  };
  switch (v.op) {
    case "clear":
      return { op: { op: "clear" } };
    case "set":
    case "remove": {
      const wrong = check("key", v.key, REVIEW_KEY_MAX) ?? (v.op === "set" ? check("value", v.value, REVIEW_STATE_MAX) : undefined);
      if (wrong || typeof v.key !== "string") return wrong ?? { problem: `${where}.key: expected text` };
      if (v.op === "remove") return { op: { op: "remove", key: v.key } };
      return typeof v.value === "string" ? { op: { op: "set", key: v.key, value: v.value } } : { problem: `${where}.value: expected text` };
    }
    case "prop": {
      const wrong = check("key", v.key, REVIEW_KEY_MAX) ?? check("prop", v.prop, REVIEW_KEY_MAX) ?? (v.value === undefined || v.value === null ? undefined : check("value", v.value, REVIEW_STATE_MAX));
      if (wrong || typeof v.key !== "string" || typeof v.prop !== "string") return wrong ?? { problem: `${where}: expected text` };
      if (v.key === OPTIONS_KEY) return { problem: `${where}.key: ${OPTIONS_KEY} changes mark by mark, not by property` };
      if (typeof v.value !== "string") return { op: { op: "prop", key: v.key, prop: v.prop } };
      try {
        JSON.parse(v.value);
      } catch (error) {
        return { problem: `${where}.value: not JSON (${/** @type {Error} */ (error).message})` };
      }
      return { op: { op: "prop", key: v.key, prop: v.prop, value: v.value } };
    }
    case "mark": {
      const wrong = check("group", v.group, OPTION_LABEL_MAX) ?? check("label", v.label, OPTION_LABEL_MAX);
      if (wrong || typeof v.group !== "string" || typeof v.label !== "string") return wrong ?? { problem: `${where}: expected text` };
      if (v.label.trim() === "") return { problem: `${where}.label: must not be empty` };
      if (v.mark === undefined || v.mark === null) return { op: { op: "mark", group: v.group, label: v.label } };
      const m = v.mark;
      if (!isObject(m)) return { problem: `${where}.mark: expected an object, got ${described(m)}` };
      const pick = OPTION_PICKS.find((p) => p === m.pick);
      if (!pick) return { problem: `${where}.mark.pick: expected one of ${OPTION_PICKS.join(", ")}, got ${described(m.pick)}` };
      const noteWrong = m.note === undefined || m.note === null ? undefined : check("mark.note", m.note, OPTION_NOTE_MAX);
      if (noteWrong) return noteWrong;
      const note = typeof m.note === "string" && m.note !== "" ? m.note : undefined;
      return { op: { op: "mark", group: v.group, label: v.label, mark: note === undefined ? { pick } : { pick, note } } };
    }
    case "none": {
      const wrong = check("group", v.group, OPTION_LABEL_MAX) ?? (v.none === undefined || v.none === null ? undefined : check("none", v.none, OPTION_NOTE_MAX));
      if (wrong || typeof v.group !== "string") return wrong ?? { problem: `${where}.group: expected text` };
      return { op: typeof v.none === "string" ? { op: "none", group: v.group, none: v.none } : { op: "none", group: v.group } };
    }
    case "order": {
      const wrong = v.group === undefined || v.group === null ? undefined : check("group", v.group, OPTION_LABEL_MAX);
      if (wrong) return wrong;
      if (!Array.isArray(v.names) || v.names.length > Math.max(OPTION_GROUPS_MAX, OPTIONS_PER_GROUP_MAX)) return { problem: `${where}.names: expected a list of at most ${Math.max(OPTION_GROUPS_MAX, OPTIONS_PER_GROUP_MAX)}` };
      /** @type {string[]} */
      const names = [];
      for (const [i, n] of v.names.entries()) {
        const bad = check(`names[${i}]`, n, OPTION_LABEL_MAX);
        if (bad || typeof n !== "string") return bad ?? { problem: `${where}.names[${i}]: expected text` };
        names.push(n);
      }
      return { op: typeof v.group === "string" ? { op: "order", group: v.group, names } : { op: "order", names } };
    }
    default:
      return { problem: `${where}.op: expected one of set, remove, clear, prop, mark, none, order, got ${described(v.op)}` };
  }
}

/** The key an operation changes; none for a clear, which changes every key. @param {ReviewOp} op */
export const opKey = (op) => (op.op === "clear" ? undefined : op.op === "mark" || op.op === "none" || op.op === "order" ? OPTIONS_KEY : op.key);
/** The field within its key an operation sets; none when it sets the key whole. @param {ReviewOp} op */
const fieldOf = (op) =>
  op.op === "prop"
    ? JSON.stringify(["prop", op.prop])
    : op.op === "mark"
      ? JSON.stringify(["mark", op.group, op.label])
      : op.op === "none"
        ? JSON.stringify(["none", op.group])
        : op.op === "order"
          ? JSON.stringify(["order", op.group ?? null])
          : undefined;

/**
 * `later` after `earlier`, as one list of at most one operation a field: a later one overwrites every earlier one
 * it sets again (a field, its key's whole value, or everything for a clear), so applying the result is applying
 * both lists in order. A field set again takes the earlier one's place, where the mark it sets was put among the
 * others, so an order that came after it still puts it; an order, and a key whole, go after what they overwrite.
 * Marks taken back and set again in between are put where the last order says: changes that end with their orders,
 * as the shim's do, fold exactly, the marks' order too.
 * @param {readonly ReviewOp[]} earlier @param {readonly ReviewOp[]} later @returns {ReviewOp[]}
 */
export function foldOps(earlier, later) {
  /** @type {ReviewOp[]} */
  let ops = [];
  for (const op of [...earlier, ...later]) {
    const key = opKey(op);
    const field = fieldOf(op);
    const at = key === undefined || field === undefined || op.op === "order" ? -1 : ops.findIndex((o) => opKey(o) === key && fieldOf(o) === field);
    if (at >= 0) ops[at] = op;
    else {
      ops = key === undefined ? [] : ops.filter((o) => opKey(o) !== key || (field !== undefined && fieldOf(o) !== field));
      ops.push(op);
    }
  }
  return ops;
}

/** @typedef {{ get(key: string): string | undefined, set(key: string, value: string): void, remove(key: string): void, clear(): void }} StateView */

/**
 * The marks a saved value holds, read leniently: a value the page itself wrote over the key that does not read
 * as marks holds none, so the next mark replaces it, as the shim's next pick does. @param {string | undefined} raw @returns {Group[]}
 */
export function readGroups(raw) {
  if (raw === undefined) return [];
  /** @type {unknown} */
  let v;
  try {
    v = JSON.parse(raw);
  } catch {
    return []; // not marks: replaced by the next mark (the desk validates every write of the key whole)
  }
  if (!isObject(v) || !Array.isArray(v.groups)) return [];
  return v.groups.filter(isObject).flatMap((g) => {
    if (typeof g.name !== "string" || !Array.isArray(g.options)) return [];
    const options = g.options.filter(isObject).flatMap((o) => {
      const pick = OPTION_PICKS.find((p) => p === o.pick);
      if (typeof o.label !== "string" || !pick) return [];
      return [typeof o.note === "string" ? { label: o.label, pick, note: o.note } : { label: o.label, pick }];
    });
    return [group(g.name, typeof g.none === "string" ? g.none : undefined, options)];
  });
}
/** As the shim writes a group. @param {string} name @param {string | undefined} none @param {Mark[]} options @returns {Group} */
const group = (name, none, options) => (none === undefined ? { name, options } : { name, none, options });

/** `items` in the order of their names in `names`; those it does not name after them, as they were. @template T @param {T[]} items @param {(x: T) => string} name @param {string[]} names */
const ordered = (items, name, names) => {
  const at = (/** @type {T} */ x) => {
    const i = names.indexOf(name(x));
    return i < 0 ? names.length : i;
  };
  return items.toSorted((a, b) => at(a) - at(b));
};

/**
 * The groups with one mark or None of these set or taken back; a group left with neither stays, in its place,
 * until they are written. @param {Group[]} groups @param {Extract<ReviewOp, { op: "mark" | "none" }>} op
 */
function changeMarks(groups, op) {
  const was = groups.find((g) => g.name === op.group) ?? group(op.group, undefined, []);
  let next = was;
  if (op.op === "none") next = group(was.name, op.none, was.options);
  else {
    const mark = op.mark && (op.mark.note === undefined ? { label: op.label, pick: op.mark.pick } : { label: op.label, pick: op.mark.pick, note: op.mark.note });
    const at = was.options.findIndex((o) => o.label === op.label);
    const options = !mark ? was.options.filter((o) => o.label !== op.label) : at < 0 ? [...was.options, mark] : was.options.map((o, i) => (i === at ? mark : o));
    next = group(was.name, was.none, options);
  }
  return groups.includes(was) ? groups.map((g) => (g === was ? next : g)) : [...groups, next];
}

/**
 * Applies operations in order to a saved state. The marks are read once for a run of mark operations and written
 * once after it, without the groups left with nothing (none left: the key goes). An order puts the marks there are
 * at that point in it, as applying the list a change at a time does: a mark that comes after it in a folded list
 * (made by a later change that did not reorder) goes where that later change put it.
 * @param {StateView} view @param {readonly ReviewOp[]} ops
 */
export function applyOps(view, ops) {
  /**
   * The objects of the keys a run of prop operations changes, read once and written once after it; no prototype,
   * so a property such as __proto__ stays a property, in the order JSON.stringify gives the page's own objects.
   * @type {Map<string, Record<string, unknown>>}
   */
  const objects = new Map();
  const writeObjects = () => {
    for (const [key, o] of objects) view.set(key, JSON.stringify(o));
    objects.clear();
  };
  /** @type {Group[] | undefined} */
  let marks;
  const writeMarks = () => {
    if (marks === undefined) return;
    const groups = marks.filter((g) => g.options.length > 0 || g.none !== undefined);
    if (groups.length) view.set(OPTIONS_KEY, JSON.stringify({ groups }));
    else view.remove(OPTIONS_KEY);
    marks = undefined;
  };
  for (const op of ops) {
    if (op.op === "prop") {
      let o = objects.get(op.key);
      if (!o) objects.set(op.key, (o = objectOf(view.get(op.key))));
      if (op.value === undefined) delete o[op.prop];
      else own(o, op.prop, JSON.parse(op.value));
      continue;
    }
    writeObjects();
    if (op.op === "order") {
      const { group: name, names } = op;
      const was = marks ?? readGroups(view.get(OPTIONS_KEY));
      marks = name === undefined ? ordered(was, (g) => g.name, names) : was.map((g) => (g.name === name ? group(g.name, g.none, ordered(g.options, (o) => o.label, names)) : g));
      continue;
    }
    if (op.op === "mark" || op.op === "none") {
      marks = changeMarks(marks ?? readGroups(view.get(OPTIONS_KEY)), op);
      continue;
    }
    writeMarks();
    if (op.op === "clear") view.clear();
    else if (op.op === "set") view.set(op.key, op.value);
    else view.remove(op.key);
  }
  writeObjects();
  writeMarks();
}

/** The JSON object a saved value holds, as one without a prototype; empty when it holds none (absent, or something else). @param {string | undefined} raw @returns {Record<string, unknown>} */
function objectOf(raw) {
  /** @type {Record<string, unknown>} */
  const o = Object.create(null);
  if (raw === undefined) return o;
  /** @type {unknown} */
  let v;
  try {
    v = JSON.parse(raw);
  } catch {
    return o; // not JSON: a property set on it starts the key anew, as the later write
  }
  if (isObject(v)) for (const [k, x] of Object.entries(v)) own(o, k, x);
  return o;
}
/** Sets a property as JSON.parse does: "__proto__" stays a property. @param {Record<string, unknown>} o @param {string} k @param {unknown} v */
const own = (o, k, v) => void Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true });

/** A saved state's data as a view that applyOps changes in place. @param {Map<string, string>} data @returns {StateView} */
export const mapView = (data) => ({
  get: (key) => data.get(key),
  set: (key, value) => void data.set(key, value),
  remove: (key) => void data.delete(key),
  clear: () => data.clear(),
});
