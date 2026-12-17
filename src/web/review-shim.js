// @ts-check
// Runs first in a review's page, which the desk shows in a sandbox without its origin: the page's
// localStorage is the review's saved state on the desk (window.__agentDeskReview, injected before
// this script), and what it copies goes to the desk. Every message is data for the desk page,
// which checks it; nothing here can make the desk do anything else.
(() => {
  /** @typedef {{ data: Record<string, string>, summary?: string, rev: number }} Saved */
  /** @typedef {import("./review-rules.js").ShimRules} ShimRules */
  const w = /** @type {Window & { __agentDeskReview?: Saved, __agentDeskRound?: number | null, __agentDeskRules?: ShimRules }} */ (window);
  const saved = w.__agentDeskReview ?? { data: {}, rev: 0 };
  // The round this page is: every change says it, so one made here never lands in a round published since.
  const round = w.__agentDeskRound ?? undefined;
  const rules = w.__agentDeskRules;
  delete w.__agentDeskReview;
  delete w.__agentDeskRound;
  delete w.__agentDeskRules;
  if (!rules) throw new Error("agent-desk: the review's page came without the desk's rules (reviewDocument injects them)");

  /** @param {Record<string, unknown>} message */
  const send = (message) => parent.postMessage({ agentDesk: 1, ...(round === undefined ? {} : { round }), ...message }, "*");
  // Said at once, so the desk knows the round shown before the page changes anything.
  send({ type: "shown" });

  /** @param {Map<string, string>} data @param {boolean} kept */
  const storage = (data, kept) => {
    /** @type {Storage} */
    const store = {
      getItem: (k) => data.get(String(k)) ?? null,
      setItem: (k, v) => {
        const [key, value] = [String(k), String(v)];
        const before = data.get(key);
        data.set(key, value);
        if (kept) send({ type: "set", key, value, ...fieldsOf(key, before, value) });
      },
      removeItem: (k) => {
        const key = String(k);
        const before = data.get(key);
        data.delete(key);
        if (kept) send({ type: "remove", key, ...fieldsOf(key, before, null) });
      },
      clear: () => {
        data.clear();
        if (kept) send({ type: "clear" });
      },
      key: (i) => [...data.keys()][i] ?? null,
      get length() {
        return data.size;
      },
    };
    return store;
  };
  /** @typedef {"choose" | "iterate" | "discard"} Pick */
  /** @typedef {{ label: string, pick: Pick, note?: string }} Mark */
  /** @typedef {{ name: string, none?: string, options: Mark[] }} Group */
  /** The marks a value holds, as the shim writes them; undefined when it holds something else (the page wrote over the key). @param {string | null | undefined} raw @returns {Group[] | undefined} */
  const groupsOf = (raw) => {
    if (raw === null || raw === undefined) return [];
    try {
      const v = JSON.parse(raw);
      return v && Array.isArray(v.groups) ? v.groups : undefined;
    } catch {
      return undefined; // not the shim's JSON: the page wrote over the key; it travels whole
    }
  };
  /**
   * What a write of `key` changed, said field by field so the desk keeps what another device changed in the same key
   * (src/web/review-ops.js), from what this frame held, each field set whole, never as a difference: a JSON object
   * one top-level property at a time; the option marks one mark and one None of these at a time, with the page's
   * order of the groups and of each group changed. None said: the key whole.
   * @param {string} key @param {string | undefined} before @param {string | null} after
   */
  const fieldsOf = (key, before, after) => {
    if (key !== rules.optionsKey) return propsOf(key, before, after);
    const [was, now] = [groupsOf(before), groupsOf(after)];
    if (!was || !now) return {};
    /** @type {Record<string, unknown>[]} */
    const ops = [];
    /** @type {Set<string>} groups changed, whose order the desk is told */
    const changed = new Set();
    for (const name of new Set([...was, ...now].map((g) => g.name))) {
      const [b, a] = [was.find((g) => g.name === name), now.find((g) => g.name === name)];
      for (const label of new Set([...(b?.options ?? []), ...(a?.options ?? [])].map((m) => m.label))) {
        const [x, y] = [b?.options.find((m) => m.label === label), a?.options.find((m) => m.label === label)];
        if (x?.pick === y?.pick && (x?.note ?? "") === (y?.note ?? "")) continue;
        changed.add(name);
        ops.push(y ? { op: "mark", group: name, label, mark: y.note ? { pick: y.pick, note: y.note } : { pick: y.pick } } : { op: "mark", group: name, label });
      }
      if (b?.none !== a?.none) ops.push(a?.none === undefined ? { op: "none", group: name } : { op: "none", group: name, none: a.none });
    }
    if (!ops.length) return { ops };
    const page = shown();
    for (const name of changed) ops.push({ op: "order", group: name, names: page.find((g) => g.name === name)?.options.map((o) => o.label) ?? [] });
    ops.push({ op: "order", names: page.map((g) => g.name) });
    return { ops };
  };
  /** The JSON object a value holds; undefined when it holds something else. @param {string} raw @returns {Record<string, unknown> | undefined} */
  const objectIn = (raw) => {
    try {
      const v = JSON.parse(raw);
      return typeof v === "object" && v !== null && !Array.isArray(v) ? v : undefined;
    } catch {
      return undefined; // not JSON: the page's own text, which travels whole
    }
  };
  /** A page's write of a JSON object, by property; a key removed, or a value no object, whole. @param {string} key @param {string | undefined} before @param {string | null} after */
  const propsOf = (key, before, after) => {
    const [was, now] = [before === undefined ? {} : objectIn(before), after === null ? undefined : objectIn(after)];
    if (!was || !now) return {};
    /** @type {Record<string, unknown>[]} */
    const ops = [];
    for (const prop of new Set([...Object.keys(was), ...Object.keys(now)])) {
      const value = Object.hasOwn(now, prop) ? JSON.stringify(now[prop]) : undefined;
      if (value === (Object.hasOwn(was, prop) ? JSON.stringify(was[prop]) : undefined)) continue;
      ops.push(value === undefined ? { op: "prop", key, prop } : { op: "prop", key, prop, value });
    }
    return { ops };
  };
  Object.defineProperty(window, "localStorage", { value: storage(new Map(Object.entries(saved.data)), true), configurable: true });
  Object.defineProperty(window, "sessionStorage", { value: storage(new Map(), false), configurable: true });

  // A page usually says "Copied" after copying: that alert is the desk's to show, not the page's.
  let copiedAt = 0;
  /** @param {unknown} text */
  const copy = (text) => {
    copiedAt = Date.now();
    send({ type: "copy", text: String(text ?? "") });
  };
  const clipboard = {
    /** @param {string} text */
    writeText: async (text) => copy(text),
    /** @param {ClipboardItem[]} items */
    write: async (items) => {
      for (const item of items) if (item.types.includes("text/plain")) return copy(await (await item.getType("text/plain")).text());
      copy("");
    },
    readText: async () => "",
  };
  Object.defineProperty(navigator, "clipboard", { value: clipboard, configurable: true });
  const exec = document.execCommand.bind(document);
  document.execCommand = (command, ...rest) => {
    if (String(command).toLowerCase() !== "copy") return exec(command, ...rest);
    // A page copying through a hidden textarea has selected its text there, not in the document.
    const field = document.activeElement;
    const selected = field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement ? field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? field.value.length) : String(getSelection() ?? "");
    copy(selected);
    return true;
  };
  window.alert = (message) => {
    if (Date.now() - copiedAt > 1500) send({ type: "notice", text: String(message ?? "") });
  };
  window.prompt = (_message, text) => {
    if (text !== undefined && text !== null) copy(text);
    return null;
  };
  window.confirm = (message) => {
    send({ type: "notice", text: String(message ?? "") });
    return false;
  };
  // The sandbox opens no window and the frame must not leave the page: a link out is the desk's to
  // open, in a tab of its own, and only for a local preview (it checks).
  /** Where a link takes the developer away from the page, or null when it stays in it (or is no web address). @param {string} href */
  const away = (href) => {
    const url = URL.parse(href, location.href);
    if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return null;
    const here = new URL(location.href);
    if (url.hash && url.origin === here.origin && url.pathname === here.pathname && url.search === here.search) return null;
    return url.href;
  };
  /** @param {MouseEvent} e */
  const follow = (e) => {
    if (!e.isTrusted || (e.type === "auxclick" && e.button !== 1)) return;
    const link = e.composedPath().find((n) => n instanceof HTMLAnchorElement || n instanceof HTMLAreaElement);
    const url = link?.hasAttribute("href") ? away(link.href) : null;
    if (!url) return;
    e.preventDefault();
    send({ type: "open", url });
  };
  addEventListener("click", follow, true);
  addEventListener("auxclick", follow, true);
  window.open = (url) => {
    // Only within the developer's click, as a browser opens a window only then.
    const to = url !== undefined && navigator.userActivation?.isActive ? away(String(url)) : null;
    if (to) send({ type: "open", url: to });
    return null;
  };

  addEventListener("message", (e) => {
    if (e.source !== parent || typeof e.data !== "object" || e.data === null) return;
    if (e.data.type === "next") return reveal();
    if (e.data.type !== "collect") return;
    const button = document.querySelector("[data-agent-desk-answers]");
    if (button instanceof HTMLElement) button.click();
    else copy("");
  });

  // ---------- Options: the desk's own controls on what the page marks ----------
  // Each element marked data-agent-desk-option gets Choose / Iterate / Discard, and each group
  // (data-agent-desk-group, or every option outside one) None of these. What is picked is kept in the
  // routed localStorage under one reserved key, so it syncs and carries over rounds as the page's own
  // answers do; the desk validates it (src/core/options.ts) and reads it as the page's data.
  const { optionsKey: OPTIONS_KEY, labelMax: LABEL_MAX, noteMax: NOTE_MAX } = rules;
  const CONTROL_RUNS = new RegExp(`${rules.control}+`, rules.controlFlags);
  const routed = window.localStorage;
  /** @typedef {{ name: string, at: Element | null, options: { label: string, el: Element }[] }} Shown */

  /** The marks kept, or none: a value the page itself wrote there that does not read is replaced at the next pick (the desk refuses it on save). @returns {Group[]} */
  const marks = () => groupsOf(routed.getItem(OPTIONS_KEY)) ?? [];
  /** @param {string | null} v */
  const oneLine = (v) => (v ?? "").replace(CONTROL_RUNS, " ").replace(/\s+/g, " ").trim().slice(0, LABEL_MAX);

  /** The groups and options the page marks now, in its order; labels made unique within a group. @returns {Shown[]} */
  const shown = () => {
    /** @type {Map<string, Shown>} */
    const groups = new Map();
    for (const el of document.querySelectorAll("[data-agent-desk-option]")) {
      const at = el.parentElement?.closest("[data-agent-desk-group]") ?? null;
      const name = at ? oneLine(at.getAttribute("data-agent-desk-group")) : "";
      const g = groups.get(name) ?? { name, at, options: [] };
      groups.set(name, g);
      const base = oneLine(el.getAttribute("data-agent-desk-option")) || `Option ${g.options.length + 1}`;
      let label = base;
      for (let n = 2; g.options.some((o) => o.label === label); n++) label = `${base} (${n})`.slice(0, LABEL_MAX);
      g.options.push({ label, el });
    }
    return [...groups.values()];
  };

  /** Changes one group's marks and keeps the whole, in the page's order (marks of options no longer on the page go). @param {string} name @param {(g: Group) => Group} change */
  const remark = (name, change) => {
    const kept = new Map(marks().map((g) => [g.name, g]));
    const page = shown();
    const groups = page
      .map((s) => {
        const before = kept.get(s.name) ?? { name: s.name, options: [] };
        const g = s.name === name ? change(before) : before;
        const options = s.options.map((o) => g.options.find((m) => m.label === o.label)).filter((m) => m !== undefined);
        return g.none === undefined ? { name: s.name, options } : { name: s.name, none: g.none, options };
      })
      .filter((g) => g.options.length > 0 || g.none !== undefined);
    if (groups.length) routed.setItem(OPTIONS_KEY, JSON.stringify({ groups }));
    else routed.removeItem(OPTIONS_KEY);
    paint();
    progress();
  };
  /** @param {string} name @param {string} label @param {Pick | null} pick @param {string} [note] */
  const mark = (name, label, pick, note) =>
    remark(name, (g) => {
      const others = g.options.filter((m) => m.label !== label);
      if (pick === null) return { ...g, options: others };
      const m = /** @type {Mark} */ (note ? { label, pick, note: note.slice(0, NOTE_MAX) } : { label, pick });
      // Choosing one is an answer to the group: "None of these" no longer holds.
      const { none, ...rest } = g;
      return { ...(pick === "choose" ? rest : g), options: [...others, m] };
    });

  const LOOK = `
:host { all: initial; display: block; margin: 12px 0 0; font: 14px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, Ubuntu, "Helvetica Neue", Arial, sans-serif;
  --surface: #fff; --surface-2: #f3f4f7; --border: #e2e5eb; --border-strong: #c9ced8; --text: #161b26; --muted: #586274;
  --accent: #4f46e5; --accent-text: #fff; --done: #1f9d4f; --danger: #cc2b2b;
  --shadow: 0 1px 2px rgb(16 24 40 / .05), 0 1px 3px rgb(16 24 40 / .07); color: var(--text); text-align: left; }
@media (prefers-color-scheme: dark) {
  :host { --surface: #13161c; --surface-2: #1f232c; --border: #2a2f3a; --border-strong: #3c4352; --text: #e6e8ec; --muted: #9fa7b5;
    --accent: #8a90fb; --accent-text: #0e1016; --done: #42c977; --danger: #ff5c55; --shadow: 0 1px 2px rgb(0 0 0 / .45); }
}
.row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.lead { color: var(--muted); font-weight: 600; margin-right: 2px; }
button { font-family: inherit; font-size: 14px; font-weight: 600; line-height: 1; min-height: 32px; padding: 0 12px; border-radius: 8px; cursor: pointer;
  border: 1px solid var(--border-strong); background: var(--surface); color: var(--text); }
button:hover { border-color: var(--muted); }
button:focus-visible, textarea:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
button[aria-pressed="true"] { color: var(--accent-text); }
button.choose[aria-pressed="true"] { background: var(--done); border-color: var(--done); }
button.iterate[aria-pressed="true"] { background: var(--accent); border-color: var(--accent); }
button.discard[aria-pressed="true"], button.none[aria-pressed="true"] { background: var(--danger); border-color: var(--danger); }
label { display: block; margin-top: 8px; }
label span { display: block; color: var(--muted); font-weight: 600; margin-bottom: 4px; }
textarea { box-sizing: border-box; display: block; width: 100%; min-height: 3.2em; resize: vertical; font-family: inherit; font-size: 14px; line-height: 1.4;
  color: var(--text); background: var(--surface-2); border: 1px solid var(--border-strong); border-radius: 8px; padding: 6px 8px; }
[hidden] { display: none; }
@media (pointer: coarse) { button { min-height: 44px; padding: 0 14px; } textarea { font-size: 16px; } }
.group { padding: 10px 12px; border: 1px dashed var(--border-strong); border-radius: 10px; background: var(--surface); }`;

  /** @type {WeakMap<Element, { host: HTMLElement, paint: () => void }>} */
  const controls = new WeakMap();
  /** @type {Map<string, { host: HTMLElement, paint: () => void }>} */
  const groupControls = new Map();
  // Elements that cannot hold the controls get them right after.
  const VOID = "img, input, video, audio, canvas, iframe, textarea, select, br, hr, picture, svg";

  /**
   * A row of the desk's controls in a shadow root of its own: the page's styles do not reach it and its
   * own do not leak; its clicks and keys stay in it, so the page's handlers never see them.
   * @param {string} cls @param {(box: HTMLElement) => () => void} build returns how to paint it again
   */
  const control = (cls, build) => {
    const host = document.createElement("agent-desk-control");
    host.setAttribute("data-agent-desk-control", "");
    const root = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = LOOK;
    const box = document.createElement("div");
    box.className = cls;
    root.append(style, box);
    for (const type of ["click", "pointerdown", "pointerup", "mousedown", "mouseup", "touchstart", "touchend", "keydown", "keyup", "keypress", "input", "change", "focusin", "focusout"]) {
      root.addEventListener(type, (e) => e.stopPropagation());
    }
    const paint = build(box);
    return { host, paint };
  };
  /** @param {ParentNode} parent @param {string} tag @param {Record<string, string>} attrs @param {string} [text] */
  const el = (parent, tag, attrs, text) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (text !== undefined) e.textContent = text;
    parent.append(e);
    return e;
  };
  /** A box for a note, shown while its button is pressed; what is typed is kept as it is typed. @param {ParentNode} parent @param {string} title @param {(v: string) => void} save */
  const noteBox = (parent, title, save) => {
    const label = /** @type {HTMLLabelElement} */ (el(parent, "label", { hidden: "" }));
    el(label, "span", {}, title);
    const area = /** @type {HTMLTextAreaElement} */ (el(label, "textarea", { maxlength: String(NOTE_MAX), rows: "2" }));
    area.addEventListener("input", () => save(area.value));
    /** @param {boolean} open @param {string} value */
    return (open, value) => {
      label.hidden = !open;
      if (area.value !== value && area.getRootNode() instanceof ShadowRoot && /** @type {ShadowRoot} */ (area.getRootNode()).activeElement !== area) area.value = value;
    };
  };

  /** @param {string} group @param {string} label */
  const optionControl = (group, label) =>
    control("option", (box) => {
      const row = el(box, "div", { class: "row", role: "group", "aria-label": `Your choice on ${label}` });
      /** @type {[Pick, string][]} */
      const picks = [["choose", "Choose"], ["iterate", "Iterate"], ["discard", "Discard"]];
      const buttons = picks.map(([pick, text]) => {
        const b = el(row, "button", { type: "button", class: pick, "data-pick": pick, "aria-pressed": "false" }, text);
        b.addEventListener("click", () => {
          const now = marks().find((g) => g.name === group)?.options.find((m) => m.label === label);
          mark(group, label, now?.pick === pick ? null : pick);
        });
        return /** @type {[Pick, Element]} */ ([pick, b]);
      });
      const iterate = noteBox(box, "What to change", (v) => mark(group, label, "iterate", v));
      const discard = noteBox(box, "Why (optional)", (v) => mark(group, label, "discard", v));
      return () => {
        const m = marks().find((g) => g.name === group)?.options.find((x) => x.label === label);
        for (const [pick, b] of buttons) b.setAttribute("aria-pressed", String(m?.pick === pick));
        iterate(m?.pick === "iterate", m?.pick === "iterate" ? (m.note ?? "") : "");
        discard(m?.pick === "discard", m?.pick === "discard" ? (m.note ?? "") : "");
      };
    });

  /** @param {string} group */
  const groupControl = (group) =>
    control("group", (box) => {
      const row = el(box, "div", { class: "row" });
      if (group) el(row, "span", { class: "lead" }, group);
      const b = el(row, "button", { type: "button", class: "none", "aria-pressed": "false" }, "None of these");
      const why = noteBox(box, "Why (optional)", (v) => remark(group, (g) => ({ ...g, none: v.slice(0, NOTE_MAX) })));
      b.addEventListener("click", () =>
        remark(group, (g) => {
          const { none, ...rest } = g;
          // None of these takes back what was chosen in the group; iterations and discards stand.
          return none === undefined ? { ...rest, none: "", options: g.options.filter((m) => m.pick !== "choose") } : rest;
        }),
      );
      return () => {
        const g = marks().find((x) => x.name === group);
        b.setAttribute("aria-pressed", String(g?.none !== undefined));
        why(g?.none !== undefined, g?.none ?? "");
      };
    });

  /** Puts the controls where the page marks options, again after the page redraws them. */
  const place = () => {
    const page = shown();
    for (const g of page) {
      for (const o of g.options) {
        let c = controls.get(o.el);
        if (!c || !c.host.isConnected) {
          c = optionControl(g.name, o.label);
          controls.set(o.el, c);
          if (o.el.matches(VOID)) o.el.after(c.host);
          else o.el.append(c.host);
        }
        c.paint();
      }
      let c = groupControls.get(g.name);
      if (!c || !c.host.isConnected) {
        c = groupControl(g.name);
        groupControls.set(g.name, c);
        (g.at ?? document.body).append(c.host);
      }
      c.paint();
    }
    fold();
  };
  const paint = () => {
    for (const g of shown()) {
      for (const o of g.options) controls.get(o.el)?.paint();
      groupControls.get(g.name)?.paint();
    }
    for (const s of switches.values()) s.paint();
  };

  // ---------- Narrow screens: options side by side, one at a time ----------
  // Options laid out side by side are each too narrow to read on a phone: there they show one at a
  // time, full width, under a switch that stays at the top while its options scroll by.
  const NARROW = matchMedia("(max-width: 720px)");
  const SWITCH_LOOK = `
:host { position: sticky; top: 4px; z-index: 2147483647; margin: 0 0 8px; }
.switch { display: flex; gap: 4px; padding: 3px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); box-shadow: var(--shadow); }
.switch button { flex: 1 1 0; min-width: 0; border: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.switch button[aria-pressed="true"] { background: var(--accent); color: var(--accent-text); }
.mark { margin-left: 6px; }
.mark.choose { color: var(--done); } .mark.iterate { color: var(--accent); } .mark.discard { color: var(--danger); }
button[aria-pressed="true"] .mark { color: inherit; }`;
  const PICK_MARK = /** @type {const} */ ({ choose: "✓", iterate: "✎", discard: "✕" });
  // What the switch sets on the options, and what the page had there before, to put back on a wide screen.
  const SWITCHED = ["display", "grid-column", "flex", "max-width", "min-width"];
  /** The option shown takes the whole row, whether the page lays it out as a grid or a flex row. @type {[string, string][]} */
  const WHOLE = [["grid-column", "1 / -1"], ["flex", "1 1 100%"], ["max-width", "100%"], ["min-width", "0"]];
  /** @typedef {{ host: HTMLElement, paint: () => void, options: { label: string, el: HTMLElement, before: string[] }[], readonly shown: number }} Switch */
  /** @type {Map<Element, Switch>} */
  const switches = new Map();
  /** Whether these options share a row: tested before the switch hides any of them. @param {Element[]} els */
  const sideBySide = (els) => {
    const boxes = els.map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0);
    return boxes.some((a, i) => boxes.some((b, j) => j > i && a.top < b.bottom && b.top < a.bottom && Math.abs(a.left - b.left) > 1));
  };
  /** @param {Switch} s */
  const showOne = (s) =>
    s.options.forEach((o, i) => {
      if (i !== s.shown) return o.el.style.setProperty("display", "none", "important");
      o.el.style.removeProperty("display");
      for (const [prop, value] of WHOLE) o.el.style.setProperty(prop, value, "important");
    });
  /** @param {Switch} s */
  const unswitch = (s) => {
    s.host.remove();
    for (const o of s.options)
      SWITCHED.forEach((prop, i) => {
        const before = o.before[i];
        if (before) o.el.style.setProperty(prop, before);
        else o.el.style.removeProperty(prop);
      });
  };
  /** @param {string} group @param {{ label: string, el: HTMLElement }[]} options @returns {Switch} */
  const switchFor = (group, options) => {
    const state = { shown: 0 };
    const kept = options.map((o) => ({ ...o, before: SWITCHED.map((p) => o.el.style.getPropertyValue(p)) }));
    const { host, paint } = control("switch", (box) => {
      box.setAttribute("role", "group");
      box.setAttribute("aria-label", group || "Options");
      const style = document.createElement("style");
      style.textContent = SWITCH_LOOK;
      box.before(style);
      const buttons = kept.map((o, i) => {
        const b = el(box, "button", { type: "button", title: o.label, "aria-pressed": "false" }, o.label);
        const mark = el(b, "span", { class: "mark", "aria-hidden": "true" });
        b.addEventListener("click", () => {
          state.shown = i;
          showOne(s);
          s.paint();
          // Read from the top of the option now shown, not from where the other one had scrolled to.
          const top = (o.el.parentElement ?? o.el).getBoundingClientRect().top;
          if (top < 0) scrollBy(0, top - s.host.offsetHeight - 8);
        });
        return { b, mark, label: o.label };
      });
      return () => {
        const g = marks().find((x) => x.name === group);
        buttons.forEach(({ b, mark, label }, i) => {
          b.setAttribute("aria-pressed", String(i === state.shown));
          const pick = g?.options.find((m) => m.label === label)?.pick;
          mark.textContent = pick ? PICK_MARK[pick] : "";
          mark.className = `mark ${pick ?? ""}`;
        });
      };
    });
    const s = {
      host,
      paint,
      options: kept,
      get shown() {
        return state.shown;
      },
    };
    return s;
  };
  /** Puts a switch over each row of options side by side while the screen is narrow, and takes them away when it is not. */
  const fold = () => {
    for (const [parent, s] of switches) {
      if (NARROW.matches && parent.isConnected && s.options.every((o) => o.el.isConnected && o.el.parentElement === parent)) continue;
      unswitch(s);
      switches.delete(parent);
    }
    if (!NARROW.matches) return;
    for (const g of shown()) {
      /** @type {Map<Element, { label: string, el: Element }[]>} */
      const rows = new Map();
      for (const o of g.options) if (o.el.parentElement) rows.set(o.el.parentElement, [...(rows.get(o.el.parentElement) ?? []), o]);
      for (const [parent, options] of rows) {
        const s = switches.get(parent);
        if (s) {
          if (!s.host.isConnected) parent.before(s.host);
          continue;
        }
        const els = options.flatMap((o) => (o.el instanceof HTMLElement ? [{ label: o.label, el: o.el }] : []));
        if (els.length < 2 || !sideBySide(els.map((o) => o.el))) continue;
        const made = switchFor(g.name, els);
        switches.set(parent, made);
        parent.before(made.host);
        showOne(made);
        made.paint();
      }
    }
  };
  NARROW.addEventListener("change", fold);
  // A word longer than a phone is wide (an address, a link) would widen its column past the screen.
  const wrap = document.createElement("style");
  wrap.textContent = "@media (max-width: 720px) { body { overflow-wrap: anywhere; } }";

  /** The groups of options not decided yet, in the page's order. @param {Shown[]} page */
  const undecided = (page) => {
    const kept = marks();
    return page.filter((s) => {
      const g = kept.find((x) => x.name === s.name);
      if (!g) return true;
      const picked = (/** @type {Pick} */ p) => g.options.filter((m) => m.pick === p && s.options.some((o) => o.label === m.label)).length;
      return !(g.none !== undefined || picked("choose") + picked("iterate") > 0 || picked("discard") === s.options.length);
    });
  };
  // The group the desk's last "next" brought into view: the one after it, in the page's order, is the next.
  /** @type {string | null} */
  let walked = null;
  /** @param {Shown[]} page @param {Shown[]} open @returns {Shown | undefined} */
  const nextOf = (page, open) => {
    const from = page.findIndex((s) => s.name === walked);
    return open.find((s) => page.indexOf(s) > from) ?? open[0];
  };
  let told = JSON.stringify({ names: [], next: "", count: 0 });
  /** Tells the desk which groups are not decided yet, which its bar names, and the one its next "next" goes to. @param {Shown[]} page @param {Shown[]} open */
  const tellMissing = (page, open) => {
    const missing = { names: open.slice(0, rules.missingMax).map((s) => s.name), next: nextOf(page, open)?.name ?? "", count: open.length };
    const said = JSON.stringify(missing);
    if (said === told) return;
    told = said;
    send({ type: "missing", ...missing });
  };
  /** Whether an element is drawn: not inside what the page hides (display: none, a closed <details>, visibility: hidden). @param {Element} e */
  // Without checkVisibility: a closed <details> may still lay its content out (content-visibility), so it is asked apart.
  const drawn = (e) =>
    typeof e.checkVisibility === "function"
      ? e.checkVisibility({ visibilityProperty: true })
      : e.getClientRects().length > 0 && getComputedStyle(e).visibility === "visible" && !e.closest("details:not([open]) > :not(summary)");
  /** Brings the next group not decided into view, or says it sits in a part of the page not shown; the next "next" goes on from it. */
  const reveal = () => {
    const page = shown();
    const next = nextOf(page, undecided(page));
    if (!next) return;
    walked = next.name;
    // On a phone the desk's switch shows one option of a row: the group is drawn when any of them is.
    const anyDrawn = () => next.options.some((o) => drawn(o.el));
    // A closed <details> is the one part a page hides that the browser lets its reader open: opened as a tap on its summary would.
    /** @type {HTMLDetailsElement[]} */
    const opened = [];
    if (!anyDrawn())
      for (const o of next.options)
        for (let d = o.el.closest("details:not([open])"); d; d = d.closest("details:not([open])")) {
          const fold = /** @type {HTMLDetailsElement} */ (d);
          fold.open = true;
          opened.push(fold);
        }
    const seen = anyDrawn();
    // Still not drawn (a closed section inside a part the page hides): the page is left as it was.
    if (!seen) for (const d of opened) d.open = false;
    else {
      const at = next.at ?? /** @type {Element} */ (next.options.find((o) => drawn(o.el))?.el);
      at.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    }
    send({ type: "revealed", name: next.name, shown: seen });
    progress();
  };

  let counted = "";
  /** The page's own counter; without one, the groups of options decided of all of them. And the groups not decided, named. */
  const progress = () => {
    const page = shown();
    const open = undecided(page);
    tellMissing(page, open);
    const counter = document.querySelector("[data-agent-desk-progress]");
    const text = counter ? (counter.textContent?.trim() ?? "") : page.length ? `${page.length - open.length}/${page.length}` : "";
    if (text === "" || text === counted) return;
    counted = text;
    send({ type: "progress", text: text.slice(0, rules.progressMax) });
  };
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let scrolled;
  const fraction = () => {
    const max = document.documentElement.scrollHeight - innerHeight;
    return max > 0 ? Math.min(1, Math.max(0, scrollY / max)) : 0;
  };
  addEventListener(
    "scroll",
    () => {
      clearTimeout(scrolled);
      scrolled = setTimeout(() => send({ type: "scroll", at: fraction() }), 250);
    },
    { passive: true },
  );
  addEventListener("DOMContentLoaded", () => {
    document.head.prepend(wrap);
    // The counter may be drawn by the page's own script, at any time.
    // So may its options: the controls follow them, and are put back when a redraw drops them.
    new MutationObserver(() => (place(), progress())).observe(document.documentElement, { childList: true, characterData: true, subtree: true });
    // Options measure 0 × 0 until the frame is laid out (opened unseen, or not yet shown): whether they
    // sit side by side is looked at again whenever the page's size changes.
    new ResizeObserver(fold).observe(document.documentElement);
    place();
    progress();
  });
  addEventListener("load", () => {
    const at = Number(/^#at=([0-9.]+)$/.exec(location.hash)?.[1]);
    if (at > 0 && at <= 1) requestAnimationFrame(() => scrollTo(0, at * (document.documentElement.scrollHeight - innerHeight)));
  });
})();
