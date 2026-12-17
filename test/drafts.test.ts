// What keeps the developer's unsent text on the device and between tabs (src/web/draft-store.js): no text typed is ever
// lost in silence, whatever the device refuses and however late each tab hears of the others.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type Draft, draftStore, SENT } from "../src/web/draft-store.js";

const NAME = "drafts";
/** The key this test gives an older page's message, whose id the store makes. */
const OLDER = `${SENT}-older`;
const DAY = 24 * 60 * 60_000;
const START = 1_700_000_000_000;

type Entry = { saw: Record<string, number>; texts: Record<string, Draft> };
type Change = { key: string; value: string | null };
/**
 * A browser's storage, as its tabs have it, each in a process of its own: a tab writes in its own copy at once, the
 * device takes the writes of each in their order but later, and every tab hears of each, in the device's order, later
 * still. Meanwhile a tab reads its own copy, where its own writes not heard back yet stay over the others'. Only a
 * value that grows can be refused.
 */
class Device {
  values = new Map<string, string>();
  quota = Infinity;
  writes = 0;
  views = new Set<View>();
  take(from: View, change: Change) {
    set(this.values, change);
    this.writes++;
    for (const view of this.views) view.coming.push({ ...change, own: view === from });
  }
}
const set = (values: Map<string, string>, { key, value }: Change) => void (value === null ? values.delete(key) : values.set(key, value));
const sizeOf = (values: Map<string, string>) => [...values].reduce((n, [k, v]) => n + k.length + v.length, 0);
class View {
  values;
  going: Change[] = [];
  coming: (Change & { own: boolean })[] = [];
  device;
  constructor(device: Device) {
    this.device = device;
    this.values = new Map(device.values);
    device.views.add(this);
  }
  get length() {
    return this.values.size;
  }
  key = (i: number) => [...this.values.keys()][i] ?? null;
  getItem = (key: string) => this.values.get(key) ?? null;
  setItem = (key: string, value: string) => {
    const was = this.values.get(key);
    const grows = value.length - (was === undefined ? -key.length : was.length);
    if (grows > 0 && sizeOf(this.values) + grows > this.device.quota) throw new Error("full");
    if (was !== value) this.change({ key, value });
  };
  removeItem = (key: string) => {
    if (this.values.has(key)) this.change({ key, value: null });
  };
  change(change: Change) {
    set(this.values, change);
    this.going.push(change);
  }
  /** The device takes its oldest write. */
  send() {
    const change = this.going.shift();
    if (change) this.device.take(this, change);
  }
  /** The next write the device took, as a tab hears of it: none for its own. */
  next(): Change | undefined {
    const change = this.coming.shift();
    if (!change || change.own) return undefined;
    const waits = [...this.going, ...this.coming.filter((c) => c.own)].some((c) => c.key === change.key);
    if (!waits) set(this.values, change);
    return change;
  }
}
/** Every draft among `values`, also those of an older page with no entry of their own. */
function draftsOf(values: Iterable<[string, string | null]>): [string, Draft][] {
  const out: [string, Draft][] = [];
  const entries = new Set([...values].map(([key]) => key));
  for (const [key, value] of values) {
    if (value === null) continue;
    if (key === NAME) {
      const older = JSON.parse(value) as { drafts: [string, string][]; unsent: { id: string; text: string }[] };
      for (const [k, text] of older.drafts) if (!entries.has(`${NAME}:${k}`)) out.push([k, { text, images: [], about: "", at: 0 }]);
      for (const { text } of older.unsent) out.push([OLDER, { text, images: [], about: "", at: 0 }]);
    } else for (const draft of Object.values((JSON.parse(value) as Entry).texts)) out.push([key.slice(NAME.length + 1), draft]);
  }
  return out;
}

/** A page: its store, what it knows of each box, and what it said. */
class Tab {
  open: Record<string, boolean | undefined> = {};
  /** Times it says now that the device refused a text. */
  refused = 0;
  /** Its unlock ended, the device takes nothing of it (device.js). */
  locked = false;
  dropped: string[] = [];
  view;
  store;
  id;
  /** Loaded again from a full device, which may lack what the others know: they tell with their next write. */
  lags = false;
  constructor(device: Device, clock: { now: number }, id: string) {
    this.id = id;
    this.view = new View(device);
    this.store = draftStore({
      storage: this.view,
      name: NAME,
      tab: id,
      now: () => clock.now,
      standing: this.standing,
      changed: () => {},
      refused: () => {
        this.refused++;
        return () => void this.refused--;
      },
      locked: () => this.locked,
      unreadable: (what) => void this.dropped.push(what),
    });
  }
  standing = (key: string, draft: Draft) => ({ open: key in this.open ? this.open[key] : true, about: draft.about || key, went: false });
  hear() {
    const change = this.view.next();
    if (change) this.store.hear(change.key, change.value);
  }
  text = (key: string) => this.store.get(key)?.text ?? "";
}
/** Every write reaches the device, and every tab hears of it. */
function settled(tabs: Tab[]): void {
  for (let rounds = 0; tabs.some(({ view }) => view.going.length || view.coming.length); rounds++) {
    assert.ok(rounds < 20, "the tabs answer each other for ever");
    for (const tab of tabs) {
      while (tab.view.going.length) tab.view.send();
      while (tab.view.coming.length) tab.hear();
    }
  }
}

/** The same numbers in [0, 1) for the same seed. */
function randomly(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const wordsOf = (text: string) => text.split(" ").filter(Boolean);
const KEYS = ["message-a", "message-b", "answer-c"];

/** One developer in up to three tabs, at random; every promise of the store is checked after each step. */
function live(seed: number, steps: number): void {
  const random = randomly(seed);
  const below = (n: number) => Math.floor(random() * n);
  const one = <T>(of: T[]): T => of[below(of.length)] as T;
  const device = new Device();
  const clock = { now: START };
  let n = 0;
  const word = () => `w${++n}${"x".repeat(below(30))}`;
  /** Every word typed that the developer did not send, discard or type over, and that was not told of 30 days ago. */
  const alive = new Set<string>();
  const kill = (text: string) => wordsOf(text).forEach((w) => alive.delete(w));
  /** Each message by the id of its send. */
  const sends = new Map<string, string>();
  /** Each text sent or discarded in a tab, and whether the device took it, for every tab to hear: full, it may not, and the tab then close. */
  let finished: { tab: Tab; key: string; text: string; after: number; there: string | undefined; heard: boolean }[] = [];
  let healthy = false;
  /** The boxes a page said are gone; those of a text put aside, by it. */
  const told = new Set<string>();
  /** When a page last drew a text with its box there, as «key text». */
  const inBox = new Map<string, number>();
  /** Words a page said it could not keep, and then closed. */
  const said = new Set<string>();
  const trace: string[] = [];

  if (seed % 3 === 0) {
    const [draft, message] = [word(), word()];
    [draft, message].forEach((w) => alive.add(w));
    device.values.set(NAME, JSON.stringify({ drafts: [["message-a", draft]], images: [], unsent: [{ id: "1", key: "message-b", sid: "b", text: message, images: [], error: "busy" }] }));
    if (seed % 2) device.quota = sizeOf(device.values);
  }
  let pages = 0;
  const opened = () => new Tab(device, clock, `t${++pages}`);
  const tabs = Array.from({ length: 2 + (seed % 2) }, opened);
  for (const t of tabs) assert.deepEqual(new Set(t.store.all().flatMap(([, d]) => wordsOf(d.text))), alive, "each page has what an older one kept");
  for (const [key, { text }] of tabs[0]?.store.all() ?? []) if (key.startsWith(SENT)) sends.set(key, text);

  const type = (tab: Tab, key = one(KEYS)) => {
    const w = word();
    const before = tab.text(key);
    const over = random() < 0.15;
    if (over) kill(before);
    alive.add(w);
    tab.store.write(key, { text: over || !before ? w : `${before} ${w}` });
  };
  const entryIn = (values: Map<string, string>, key: string) => JSON.parse(values.get(`${NAME}:${key}`) ?? '{"saw":{},"texts":{}}') as Entry;
  /** The last write of `tab` that `values` have in `key`. */
  const lastOf = (tab: Tab, values: Map<string, string>, key: string) => entryIn(values, key).saw[tab.id] ?? 0;
  /** The write that `text` is on the device. */
  const writeOf = (key: string, text: string) => Object.entries(entryIn(device.values, key).texts).find(([, d]) => d.text === text)?.[0];
  const knows = (key: string, write: string) => (entryIn(device.values, key).saw[write.split(".")[0] ?? ""] ?? 0) >= Number(write.split(".")[1]);
  const drop = (tab: Tab, key: string, text = tab.text(key), write?: string) => {
    if (!text) return;
    kill(text);
    finished.push({ tab, key, text, after: Math.max(lastOf(tab, tab.view.values, key), ...tab.store.all().map(([k, d]) => (k === key ? d.at : 0))), there: writeOf(key, text), heard: false });
    if (write || tab.text(key) === text) tab.store.drop(key, write);
  };
  const render = (tab: Tab) => {
    // The one moment left to chance: an entry that only says what went is taken out a day later, its box gone, as
    // another tab writes in that very box. The text is in that tab, and on the device with its next letter.
    const forgets = KEYS.some((key) => tab.open[key] === false && clock.now - Math.max(0, ...Object.values(entryIn(tab.view.values, key).saw)) >= DAY);
    if (forgets) settled(tabs);
    const before = tab.store.all();
    // Over 30 days told, a text may go in the moment in which another tab says that its box is back.
    const unheard = new Set(tabs.flatMap(({ view }) => [...view.going, ...view.coming].map(({ key }) => key)));
    const { list, gone } = tab.store.unsent();
    for (const [key, d] of tab.store.all()) {
      const box = d.aside ? `${key} ${d.text}` : key;
      if (gone && (d.aside || tab.standing(key, d).open === false)) told.add(box);
      assert.ok(d.told !== clock.now || told.has(box), `${key} is marked as told, and was not`);
      if (!d.aside && tab.standing(key, d).open && !unheard.has(`${NAME}:${key}`)) inBox.set(`${key} ${d.text}`, clock.now);
    }
    // Gone from here with no word of another tab: its time is over.
    for (const [key, d] of [...before, ...draftsOf(tab.view.values)]) {
      if (!overdue(d) || tab.store.all().some(([, left]) => left.text === d.text)) continue;
      assert.ok(d.told, `${key} went untold`);
      assert.ok(unheard.has(`${NAME}:${key}`) || (d.told ?? 0) >= (inBox.get(`${key} ${d.text}`) ?? 0) - DAY, `${key} went with nothing said since its box was back`);
      kill(d.text);
    }
    if (forgets) settled(tabs);
    return list;
  };
  const overdue = (d: Draft) => clock.now - Math.max(d.at, d.told ?? Infinity) > 30 * DAY;
  /** What is on its way between the device and the tabs. */
  const flying = (of = tabs) => of.flatMap(({ view }) => draftsOf([...view.going, ...view.coming].map(({ key, value }) => [key, value])));
  const reload = (i: number) => {
    const tab = tabs[i] as Tab;
    // Closed within the moment in which two tabs write over each other, a text of it would be in neither.
    settled(tabs);
    const wordsIn = (drafts: [string, Draft][]) => new Set(drafts.flatMap(([, d]) => wordsOf(d.text)));
    const [kept, others] = [wordsIn(draftsOf(device.values)), wordsIn(tabs.flatMap((t) => (t === tab ? [] : t.store.all())))];
    const here = new Set(draftsOf(device.values).map(([key, d]) => `${key === OLDER ? [...sends].find(([, text]) => text === d.text)?.[0] : key} ${d.text}`));
    const only = [...wordsIn(tab.store.all().filter(([key, d]) => !here.has(`${key} ${d.text}`)))].filter((w) => alive.has(w));
    const lost = only.filter((w) => !kept.has(w) && !others.has(w) && !said.has(w));
    assert.ok(!lost.length || tab.refused > 0, `a reload lost ${lost.join()}, which the page did not say it could not keep`);
    // Another tab may still show an older copy of it, to go when it hears.
    if (tab.refused) only.forEach((w) => said.add(w));
    check();
    finished = finished.filter((f) => f.tab !== tab || f.heard);
    device.views.delete(tab.view);
    tabs[i] = Object.assign(opened(), { lags: device.quota !== Infinity });
  };
  /** Days of open pages, each drawing more than once a day. */
  const later = (days: number) => {
    for (let i = 0; i < days; i++) {
      round();
      clock.now += DAY + below(DAY / 100);
    }
    round();
  };
  const acts: [weight: number, name: string, act: (tab: Tab, i: number) => void][] = [
    [30, "type", (tab) => type(tab)],
    [25, "send", (tab) => tab.view.send()],
    [25, "hear", (tab) => tab.hear()],
    [5, "settled", () => settled(tabs)],
    [12, "render", (tab) => void render(tab)],
    [6, "sent", (tab) => {
      const key = one(KEYS);
      const text = tab.text(key);
      if (!text) return;
      const id = `${SENT}-${seed}-${sends.size}`;
      sends.set(id, text);
      tab.store.write(id, { text, send: { key, sid: "s", error: "interrupted" } });
      // Its box is free, if it still has that text; the message is alive until delivered.
      drop(tab, key, text);
      wordsOf(text).forEach((w) => alive.add(w));
    }],
    [6, "delivered or failed", (tab) => {
      const sent = tab.store.all().filter(([key]) => key.startsWith(SENT));
      if (!sent.length) return;
      const [key, d] = one(sent);
      if (random() < 0.6) return drop(tab, key);
      tab.store.write(key, { text: d.text, send: { key: "message-a", sid: "s", error: `failed ${n++}` } });
    }],
    [4, "discard", (tab) => {
      const list = render(tab);
      if (!list.length) return;
      const { key, write, draft } = one(list);
      drop(tab, key, draft.text, write);
    }],
    [10, "a box goes or is back", (tab) => void (tab.open[one(KEYS)] = one([true, true, false, false, undefined]))],
    [4, "full", () => void (device.quota = sizeOf(device.values))],
    [4, "nearly full", () => void (device.quota = sizeOf(device.values) + below(600))],
    [6, "freed", () => void (device.quota = Infinity)],
    [3, "reload", (_tab, i) => reload(i)],
    [25, "a moment", () => void (clock.now += below(3))],
    [3, "a day", () => later(1)],
    [1, "a month", () => later(31)],
  ];
  const total = acts.reduce((sum, [weight]) => sum + weight, 0);

  const check = () => {
    const held = [...draftsOf(device.values), ...tabs.flatMap((t) => t.store.all()), ...flying()];
    const words = new Set(held.flatMap(([, d]) => wordsOf(d.text)));
    for (const w of alive) {
      if (words.has(w)) continue;
      assert.ok(said.has(w), `${w} vanished`);
      alive.delete(w);
    }
    for (const t of tabs) for (const [key, d] of t.store.all()) if (key.startsWith(SENT)) assert.equal(d.text, sends.get(key), `${key} is another message, or one with another id`);
    if (tabs.some(({ view }) => view.going.length || view.coming.length)) return;
    for (const f of finished) {
      // Full, the device may be left with what a tab that had not heard wrote last: each open tab still knows.
      const back = (healthy ? held : tabs.flatMap((t) => (t.lags ? [] : t.store.all()))).some(([key, d]) => d.text === f.text && key === f.key);
      f.heard ||= healthy || lastOf(f.tab, device.values, f.key) > f.after || (f.there !== undefined && !writeOf(f.key, f.text) && knows(f.key, f.there));
      assert.ok(!f.heard || !back, `${f.key}, sent or discarded, is back`);
    }
  };
  /** Every tab draws and hears of the others; returns what they wrote meanwhile. */
  const round = () => {
    const before = device.writes;
    for (const t of tabs) {
      render(t);
      check();
    }
    settled(tabs);
    check();
    return device.writes - before;
  };

  try {
    for (let i = 0; i < steps; i++) {
      const at = below(tabs.length);
      let left = random() * total;
      const [, name, act] = acts.find(([weight]) => (left -= weight) < 0) as (typeof acts)[number];
      trace.push(`${i} tab ${at} ${name}`);
      act(tabs[at] as Tab, at);
      check();
    }
    // Once the device takes everything and each tab wrote again, all agree; with time alone, they fall silent.
    trace.push("healthy");
    device.quota = Infinity;
    for (let i = 0; i < 2; i++)
      for (const t of tabs) {
        settled(tabs);
        type(t);
        check();
      }
    for (let i = 0; i < 4; i++) round();
    healthy = true;
    assert.equal(round(), 0, "the tabs go on writing");
    if (!device.values.has(NAME)) for (const t of tabs) assert.deepEqual(t.store.all().sort(), draftsOf(device.values).sort(), "the tabs and the device agree");
    for (let i = 0; i < 32; i++) {
      clock.now += 2 * DAY;
      if (i < 15) one(tabs).open[one(KEYS)] = one([true, false]);
      round();
    }
    clock.now += 2 * DAY;
    assert.equal(round(), 0, "the tabs undo each other for ever");
  } catch (error) {
    throw new Error(`seed ${seed}, after ${trace.slice(-12).join("; ")}: ${(error as Error).message}`, { cause: error });
  }
}

describe("unsent text on the device and between tabs", () => {
  it("loses, brings back, doubles and rewrites nothing, whatever the tabs do in whatever order", () => {
    for (let seed = 0; seed < 400; seed++) live(seed, 100);
  });

  const desk = (...values: [string, string][]) => {
    const device = new Device();
    for (const [key, value] of values) device.values.set(key, value);
    const clock = { now: START };
    return { device, clock, open: (id: string) => new Tab(device, clock, id) };
  };
  const textsOf = (tab: Tab) => tab.store.all().map(([key, d]) => [key, d.text]).sort();

  it("takes from a full device what was sent and what it was before, whatever else it has no room for", () => {
    const { device, open } = desk();
    const [a, b] = [open("a"), open("b")];
    a.store.write("message-a", { text: "short" });
    settled([a, b]);
    device.quota = sizeOf(device.values);
    b.store.write("message-a", { text: "short, and then more" });
    a.store.write("message-a", { text: "short, or otherwise" });
    b.store.drop("message-a");
    settled([a, b]);
    assert.deepEqual(draftsOf(device.values), [], "nothing of it for a reload to bring back");
    assert.deepEqual(textsOf(a), [["message-a", "short, or otherwise"]], "what another tab wrote meanwhile is its own");

    const { device: full, clock, open: page } = desk();
    const [c, d] = [page("c"), page("d")];
    c.store.write("message-a", { text: "first" });
    settled([c, d]);
    full.quota = sizeOf(full.values);
    d.store.write("message-a", { text: "refused, so here only" });
    clock.now += 1000;
    c.store.write("message-a", { text: "newer" });
    settled([c, d]);
    assert.deepEqual([d.text("message-a"), draftsOf(full.values).map(([, draft]) => draft.text)], ["newer", ["newer"]]);
    d.store.drop("message-a");
    settled([c, d]);
    assert.deepEqual([draftsOf(full.values), textsOf(c), textsOf(d)], [[], [], [["message-a", "refused, so here only"]]], "it goes though the other does not fit");
  });

  it("takes from a full device the text one refused was written over, once that one is sent, whatever is aside", () => {
    const { device, clock, open } = desk();
    const [a, b] = [open("a"), open("b")];
    device.quota = 0;
    b.store.write("message-a", { text: "refused, so here only" });
    device.quota = Infinity;
    clock.now += 1000;
    a.store.write("message-a", { text: "short" });
    a.view.send();
    device.quota = sizeOf(device.values);
    settled([a, b]);
    b.store.write("message-a", { text: "short, and then more" });
    assert.deepEqual(draftsOf(device.values).map(([, draft]) => draft.text), ["short"], "refused");
    b.store.drop("message-a");
    settled([a, b]);
    assert.deepEqual([draftsOf(device.values), textsOf(a), textsOf(b)], [[], [], [["message-a", "refused, so here only"]]]);
  });

  it("says the device locked since takes nothing, drops there no text of another's, and gives back all it holds once unlocked", () => {
    const { device, open } = desk();
    const a = open("a");
    a.store.write("message-a", { text: "before the wipe" });
    settled([a]);
    // Wiped, then written under a new unlock the tab does not know of: its storage refuses any write (device.js).
    for (const key of [...device.values.keys()]) device.take(a.view, { key, value: null });
    a.view.values.clear();
    const b = open("b");
    b.store.write("message-b", { text: "under the new unlock" });
    settled([b]);
    while (a.view.coming.length) a.view.next(); // there for it to read, no word of it yet
    const { setItem } = a.view;
    a.locked = true;
    a.view.setItem = () => {
      throw new Error("locked");
    };
    a.store.write("message-c", { text: "meanwhile" });
    a.store.write("message-b", { text: "in the same box" });
    a.store.drop("message-b");
    assert.equal(a.refused, 1, "said once");
    assert.deepEqual(draftsOf(device.values).map(([, draft]) => draft.text), ["under the new unlock"]);
    a.view.setItem = setItem;
    a.locked = false;
    a.store.keepAgain();
    assert.equal(a.refused, 0, "no more, the device having all");
    settled([a, b]);
    assert.deepEqual(draftsOf(device.values).map(([key, draft]) => [key, draft.text]).sort(), [["message-a", "before the wipe"], ["message-b", "under the new unlock"], ["message-c", "meanwhile"]]);
  });

  it("says the device refused a text until it has that one, not once it takes another", () => {
    const { device, clock, open } = desk();
    const [a, b] = [open("a"), open("b")];
    device.quota = 0;
    a.store.write("message-a", { text: "refused" });
    device.quota = Infinity;
    clock.now++;
    b.store.write("message-a", { text: "newer, in the same box" });
    while (b.view.going.length) b.view.send();
    const word = a.view.next(); // there for it to read, told of it later
    assert.ok(word);
    a.store.write("message-b", { text: "taken" });
    assert.deepEqual([draftsOf(device.values).map(([, { text }]) => text), a.refused], [["newer, in the same box"], 1]);
    a.store.hear(word.key, word.value);
    settled([a, b]);
    assert.deepEqual([draftsOf(device.values).map(([, { text }]) => text).sort(), a.refused], [["newer, in the same box", "refused", "taken"], 0]);
  });

  it("keeps what a tab now closed wrote, its write gone from the device before this one heard of it", () => {
    const { device, open } = desk();
    const [a, b] = [open("a"), open("b")];
    b.store.write("message-a", { text: "from the closed one" });
    a.store.write("message-a", { text: "from this one" });
    b.view.send();
    a.view.send();
    device.views.delete(b.view);
    settled([a]);
    assert.deepEqual(textsOf(a), [["message-a", "from the closed one"], ["message-a", "from this one"]]);
    assert.equal(draftsOf(device.values).length, 2);
  });

  it("tells again of another text written in a box that came back, once it goes", () => {
    const { open } = desk();
    const a = open("a");
    const gone = (is: boolean) => ((a.open["message-a"] = !is), a.store.unsent().gone);
    a.store.write("message-a", { text: "first" });
    assert.deepEqual([gone(true), gone(true)], [true, false], "said once");
    a.open["message-a"] = true;
    a.store.write("message-a", { text: "second" });
    assert.equal(gone(true), true);
  });

  it("changes no other box while the developer acts in one: what another tab wrote comes when it is heard of", () => {
    const { device, open } = desk();
    const [a, b] = [open("a"), open("b")];
    device.quota = 0;
    a.store.write("message-a", { text: "refused" });
    device.quota = Infinity;
    b.store.write("message-a", { text: "another, newer" });
    b.view.send();
    a.view.next();
    a.store.write("sent-1", { text: "refused" });
    assert.equal(a.text("message-a"), "refused", "still what is sent now");
    a.store.drop("message-a");
    settled([a, b]);
    for (const tab of [a, b]) assert.deepEqual(textsOf(tab), [["message-a", "another, newer"], ["sent-1", "refused"]]);
  });

  it("drops what it cannot read alone, naming it, and writes nothing of an older page's at load", () => {
    const entry = (text: unknown) => JSON.stringify({ saw: { x: 1 }, texts: { "x.1": { text, images: [], about: "", at: 1 } } });
    const older = JSON.stringify({ drafts: [["message-b", "kept"], ["message-c", 7]], images: [["message-b", ["a.png"]]], unsent: [{ id: "1", key: "message-b", sid: "b", text: "not sent", images: [], error: "busy" }] });
    const { device, open } = desk([`${NAME}:message-a`, entry("good")], [`${NAME}:bad`, entry(7)], [`${NAME}:cut`, entry("cut").slice(0, -3)], [`${NAME}:nameless`, entry("good").replace("x.1", "x")], [NAME, older]);
    const [a, b] = [open("a"), open("b")];
    assert.deepEqual(a.dropped.sort(), ["bad", "cut", "message-c", "nameless"]);
    assert.deepEqual(textsOf(a), textsOf(b));
    assert.deepEqual(textsOf(a).map(([, text]) => text), ["good", "kept", "not sent"]);
    assert.deepEqual(a.view.going.map(({ key, value }) => [key, value === null]).sort(), [[NAME, false], [`${NAME}:bad`, true], [`${NAME}:cut`, true], [`${NAME}:nameless`, true]], "only those it drops");
    for (const whole of ["{", "7", '{"drafts":{}}']) assert.match(desk([NAME, whole]).open("a").dropped.join(), /^all an older page kept \(/);
    assert.equal(device.writes, 0);
  });
});
