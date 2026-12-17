// @ts-check
// DOM building blocks. Session text only ever enters the page as text nodes or attribute values.
import { codePointOf, hiddenIn, LOCAL_URL } from "./input-rules.js";
import { boldSpans, CODE } from "./mark-rules.js";
import { increasing } from "./runs.js";

/** @typedef {Node | string | number | null | undefined | false} Leaf */
/** @typedef {Leaf | Leaf[] | (Leaf | Leaf[] | (Leaf | Leaf[])[])[]} Child */
/** @typedef {Record<string, string | number | boolean | null | undefined | EventListener>} Attrs */

/** The mark of a picture not yet decoded (style.css hides what has it). */
const DECODING = "data-decoding";

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag @param {Attrs} [attrs] @param {Child[]} kids
 * @returns {HTMLElementTagNameMap[K]}
 */
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  setAttrs(el, attrs ?? {});
  append(el, kids);
  return el;
}

/**
 * Chrome paints the paper under a picture until a decode finds it opaque, and does not repaint then: `box` is shown only
 * once its pictures (itself when none is given) are decoded, so its rounded edges never keep the paper's fringe. A picture
 * that fails to decode shows broken, as without the wait. A redraw (patch) leaves the mark as the kept element has it.
 * @template {HTMLElement} E @param {E} box @param {HTMLImageElement[]} imgs @returns {E}
 */
export function shownDecoded(box, ...imgs) {
  box.setAttribute(DECODING, "");
  const pictures = /** @type {HTMLImageElement[]} */ (imgs.length ? imgs : [box]);
  void Promise.allSettled(pictures.map((img) => img.decode())).then(() => box.removeAttribute(DECODING));
  return box;
}

/**
 * Sets attributes as h() reads them: a function is its listener (`onclick`), true the bare attribute, and null,
 * undefined or false none, taken off an element already drawn. @param {HTMLElement} el @param {Attrs} attrs
 */
export function setAttrs(el, attrs) {
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) el.removeAttribute(k);
    else if (typeof v === "function") on(el, k.slice(2), v);
    else if (k === "class") el.className = String(v);
    else if (k === "style") el.style.cssText = String(v); // CSSOM, allowed under the page's CSP
    else if (k === "href") el.setAttribute(k, safeHref(String(v)));
    else el.setAttribute(k, v === true ? "" : String(v));
  }
}

/**
 * Up and Down move between a menu's enabled buttons, round its ends, as a native menu's keys do; Home and End go to the
 * first and the last. Its keydown handler, on the element holding them. @param {Event} e
 */
export function menuKeys(e) {
  if (!(e instanceof KeyboardEvent) || e.altKey || e.ctrlKey || e.metaKey || !["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key) || !(e.currentTarget instanceof Element)) return;
  const items = [...e.currentTarget.querySelectorAll("button:not(:disabled)")].filter((b) => b instanceof HTMLElement);
  if (!items.length) return;
  e.preventDefault();
  const at = items.findIndex((b) => b === document.activeElement);
  const last = items.length - 1;
  const next = e.key === "Home" ? 0 : e.key === "End" ? last : e.key === "ArrowDown" ? (at < 0 || at === last ? 0 : at + 1) : at <= 0 ? last : at - 1;
  /** @type {HTMLElement} */ (items[next]).focus();
}

/**
 * `text` with each of `chars` (by default what hiddenIn finds: a line break, bidi or invisible character) in a
 * mark that shows its code point after it (a ::after, so the text stays the text alone).
 * @param {string} text @param {{ at: number, char: string }[]} [chars] in text order @returns {(string | HTMLElement)[]}
 */
export function codePointMarks(text, chars = hiddenIn(text)) {
  /** @type {(string | HTMLElement)[]} */
  const parts = [];
  let from = 0;
  for (const { at, char } of chars) {
    if (at > from) parts.push(text.slice(from, at));
    parts.push(h("mark", { class: "cp-mark", "data-cp": codePointOf(char) }, char));
    from = at + char.length;
  }
  if (from < text.length) parts.push(text.slice(from));
  return parts;
}

/** Each element's handler per event type. @type {WeakMap<EventTarget, Record<string, EventListener | undefined>>} */
const handlers = new WeakMap();
/** @param {Event} e */
function dispatch(e) {
  const target = e.currentTarget;
  if (target) handlers.get(target)?.[e.type]?.(e);
}
/**
 * Sets an element's handler for an event. One listener per type calls whichever handler is current,
 * so an element `patch` keeps runs the handler of the latest drawing, never a stale one.
 * @param {EventTarget} el @param {string} type @param {EventListener | undefined} fn
 */
export function on(el, type, fn) {
  let map = handlers.get(el);
  if (!map) handlers.set(el, (map = {}));
  if (!(type in map)) el.addEventListener(type, dispatch);
  map[type] = fn;
}

/** Replaces an element's content; skips null, undefined and false like h(). @param {Element} el @param {Child[]} kids */
export function fill(el, ...kids) {
  el.replaceChildren();
  append(el, kids);
}

/** @type {WeakMap<Element, (live: Element) => void>} */
const whenKept = new WeakMap();
/**
 * Called when `patch` keeps the element already on the page in place of this new one, with that
 * element: what the new one's builder holds on to must then point at the kept one.
 * @template {Element} E @param {E} fresh @param {(live: E) => void} fn
 */
export function onKept(fresh, fn) {
  const before = whenKept.get(fresh);
  whenKept.set(fresh, (live) => {
    before?.(live);
    fn(/** @type {E} */ (live));
  });
}

/**
 * Makes an element's content what `kids` describe, changing only what differs: the nodes that stay
 * keep their focus, hover, text selection, scroll, running transitions and loaded images. Children
 * are matched by `data-key` when they have one (a card, a row: they may move), otherwise in order,
 * by tag and first class. Out of the page even for a moment, the box being typed in would lose what
 * iOS's keyboard holds for it (the autocorrect's context and the paste menu): a kept node never leaves.
 * Children marked `data-leaving` (an exit still animating, motion.js) are left alone, and so are those
 * marked `data-visitor`: another part of the page put them there (the status line over a window, server.js),
 * but for one following its host (followHost), which moves and leaves with it.
 * An element marked `data-own` keeps its children: its own code writes them between redraws (a dictation's wave).
 * @param {Element} root @param {Child[]} kids
 */
export function patch(root, ...kids) {
  const fresh = new DocumentFragment();
  append(fresh, kids);
  morphChildren(root, fresh);
}

/** @param {Node} n */
const keyOf = (n) => (n instanceof Element ? n.getAttribute("data-key") : null);
/** @param {Node} n */
const leftAlone = (n) => n instanceof Element && (n.hasAttribute("data-leaving") || n.hasAttribute("data-visitor"));
/** @param {Node} n */
const kind = (n) => (n instanceof Element ? (n.getAttribute("class") ?? "").split(" ")[0] : "");

/** Visitors put right after an element of their parent, and that element: a redraw moves them with it, or takes them away with it. @type {WeakMap<Node, Element>} */
const hosts = new WeakMap();
/** Keeps `visitor`, a `data-visitor` node just after `host`, after it through redraws, and gone when they remove it. @param {Element} visitor @param {Element} host */
export const followHost = (visitor, host) => void hosts.set(visitor, host);

/** @param {Element} live @param {ParentNode} fresh */
function morphChildren(live, fresh) {
  const all = [...live.childNodes];
  const olds = all.filter((n) => !leftAlone(n));
  /** @type {Map<string, ChildNode>} */
  const keyed = new Map();
  for (const n of olds) {
    const k = keyOf(n);
    if (k !== null && !keyed.has(k)) keyed.set(k, n);
  }
  /** @type {Set<ChildNode>} */
  const used = new Set();
  /** @type {[ChildNode, ChildNode | null][]} each new child, and the one on the page that becomes it */
  const pairs = [];
  let scan = 0; // unkeyed children match in order, so they never move
  for (const f of [...fresh.childNodes]) {
    const k = keyOf(f);
    /** @type {ChildNode | null} */
    let m = null;
    if (k !== null) {
      const c = keyed.get(k);
      if (c && !used.has(c) && c.nodeName === f.nodeName) m = c;
    } else {
      for (let i = scan; i < olds.length; i++) {
        const c = olds[i];
        if (c && !used.has(c) && keyOf(c) === null && c.nodeName === f.nodeName && kind(c) === kind(f)) {
          m = c;
          scan = i + 1;
          break;
        }
      }
    }
    if (m) used.add(m);
    pairs.push([f, m]);
  }
  for (const n of olds) if (!used.has(n)) n.remove();
  // The kept children already in order stay put; only the others move: the fewest moves.
  const at = new Map(olds.map((n, i) => [n, i]));
  const stay = increasing(pairs.map(([, m]) => (m ? (at.get(m) ?? -1) : -1)));
  /** @type {ChildNode | null} */
  let anchor = null;
  for (let i = pairs.length - 1; i >= 0; i--) {
    const [f, m] = /** @type {[ChildNode, ChildNode | null]} */ (pairs[i]);
    if (!m) live.insertBefore(f, anchor);
    else if (!stay.has(i)) move(live, m, anchor);
    anchor = m ?? f;
  }
  for (const n of all) {
    const host = hosts.get(n);
    if (!host) continue;
    if (host.parentNode !== live) n.remove();
    else if (host.nextSibling !== n) move(live, n, host.nextSibling);
  }
  for (const [f, m] of pairs) if (m) morph(m, f);
}

/**
 * Moves a child within its parent. moveBefore keeps its focus, hover and animations; where the
 * browser has none, the focus is given back. @param {Element} parent @param {ChildNode} node @param {ChildNode | null} anchor
 */
function move(parent, node, anchor) {
  const atomic = /** @type {Element & { moveBefore?: (node: Node, child: Node | null) => void }} */ (parent);
  if (atomic.moveBefore && parent.isConnected) return atomic.moveBefore(node, anchor);
  const active = document.activeElement;
  const field = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? { from: active.selectionStart, to: active.selectionEnd } : null;
  parent.insertBefore(node, anchor);
  if (!(active instanceof HTMLElement) || !node.contains(active) || document.activeElement === active) return;
  active.focus({ preventScroll: true });
  if (field && (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)) active.setSelectionRange(field.from, field.to);
}

// A scroll area's cut edges are measured by layout.js (markCut), not drawn: a redraw keeps them.
const PAGE_OWN = new Set(["data-cut", DECODING]);
// A text field's value is the developer's, and its height follows what is typed (layout.js fits it).
const FIELD_OWN = new Set(["value", "style", ...PAGE_OWN]);

/** @param {ChildNode} live @param {ChildNode} fresh */
function morph(live, fresh) {
  if (!(live instanceof Element) || !(fresh instanceof Element)) {
    if (live.nodeValue !== fresh.nodeValue) live.nodeValue = fresh.nodeValue;
    return;
  }
  copyAttributes(fresh, live, live instanceof HTMLInputElement || live instanceof HTMLTextAreaElement ? FIELD_OWN : PAGE_OWN);
  const theirs = handlers.get(fresh);
  const mine = handlers.get(live);
  for (const type of new Set([...Object.keys(theirs ?? {}), ...Object.keys(mine ?? {})])) on(live, type, theirs?.[type]);
  // A text area's children are its default text, not what it holds; those of one marked data-own, written by its own code.
  if (!(live instanceof HTMLTextAreaElement) && !live.hasAttribute("data-own")) morphChildren(live, fresh);
  whenKept.get(fresh)?.(live);
}

/** @param {Element} from @param {Element} to @param {Set<string>} own attributes left as they are */
function copyAttributes(from, to, own) {
  for (const name of to.getAttributeNames()) if (!own.has(name) && !from.hasAttribute(name)) to.removeAttribute(name);
  for (const name of from.getAttributeNames()) {
    if (own.has(name)) continue;
    const value = from.getAttribute(name) ?? "";
    if (to.getAttribute(name) === value) continue;
    // A style attribute written as such is inline CSS, which the page's CSP refuses; CSSOM is allowed.
    if (name === "style" && (to instanceof HTMLElement || to instanceof SVGElement) && (from instanceof HTMLElement || from instanceof SVGElement)) to.style.cssText = from.style.cssText;
    else to.setAttribute(name, value);
  }
}

/** @param {ParentNode} el @param {readonly unknown[]} kids */
function append(el, kids) {
  for (const c of kids) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

/** Long text goes in a block with a minimum width, which a table's column respects where a cell's own may not. @param {string} text */
const tableCell = (text) => (text.length > 24 ? h("div", { class: "md-long" }, md(text)) : md(text));

// Links leave the desk only to local previews and session links built by the desk.
const SAFE_HREF = new RegExp(`${LOCAL_URL.source}|^(vscode:\\/\\/agent-desk\\.agent-desk\\/|#|\\/(?!\\/))`);
/** @param {string} href */
function safeHref(href) {
  if (!SAFE_HREF.test(href)) throw new Error(`refusing link ${href}`);
  return href;
}

const ICONS = {
  go: '<path d="M7 17 17 7M9 7h8v8"/>',
  unread: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m2 7 10 7 10-7"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
  sliders: '<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
  auto: '<circle cx="12" cy="12" r="9"/><path d="M12 3v18a9 9 0 0 0 0-18z" fill="currentColor"/>',
  board: '<rect x="3" y="4" width="5" height="16" rx="1.5"/><rect x="10" y="4" width="5" height="11" rx="1.5"/><rect x="17" y="4" width="4" height="7" rx="1.5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  chev: '<path d="m9 6 6 6-6 6"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/>',
  bellOff: '<path d="M8.7 3A6 6 0 0 1 18 8a21 21 0 0 0 .6 5M17 17H3s3-2 3-9a4.7 4.7 0 0 1 .3-1.7"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0M2 2l20 20"/>',
  send: '<path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/>',
  inbox: '<path d="M3 13h5l1.5 3h5l1.5-3h5"/><path d="M5.5 5h13L21 13v6H3v-6z"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3M13 15h4"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 17-5-5-9 8"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  doc: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="m9 15 2 2 4-4"/>',
  back: '<path d="m15 18-6-6 6-6"/>',
  down: '<path d="M12 5v14"/><path d="m5 12 7 7 7-7"/>',
  chevUp: '<path d="m6 15 6-6 6 6"/>',
  chevDown: '<path d="m6 9 6 6 6-6"/>',
  arrow: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  branch: '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="7" r="2"/><path d="M6 7v10"/><path d="M18 9c0 4-4 5-8 6l-2 1"/>',
  archive: '<rect x="2" y="3" width="20" height="5" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
  pencil: '<path d="M12 20h9"/><path d="M16.4 3.6a2 2 0 0 1 2.9 2.9L7 18.8 3 20l1.2-4z"/>',
  mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M19 10v1a7 7 0 0 1-14 0v-1"/><path d="M12 18v4"/>',
  trash: '<path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12"/><path d="M9 7V4h6v3"/>',
  reply: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  agent: '<rect x="5" y="8" width="14" height="11" rx="3"/><path d="M12 4v4M9 13h.01M15 13h.01"/>',
  chat: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4L21 8"/><path d="M21 3v5h-5"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none"/>',
};
/** @typedef {keyof typeof ICONS} IconName */

const SVG_NS = "http://www.w3.org/2000/svg";

/** @param {IconName} name @param {string} [cls] */
export function icon(name, cls = "i") {
  const s = svgEl("svg", { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", class: cls, "aria-hidden": "true" });
  s.innerHTML = ICONS[name]; // constants of this file, never session text
  return s;
}

/** @param {string} tag @param {Record<string, string | number>} attrs */
export function svgEl(tag, attrs) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

/**
 * Session text as blocks: paragraphs, "- " / "* " / "1. " lists nested by indentation, "#" headings,
 * "| a | b |" tables and ``` fences. Everything stays text; inline marks go through md(). With
 * `breaks`, a paragraph keeps its line breaks: what the developer typed or pasted (terminal output).
 * @param {string} text @param {{ breaks?: boolean }} [options] @returns {HTMLElement[]}
 */
export function mdBlocks(text, { breaks = false } = {}) {
  /** @type {HTMLElement[]} */
  const out = [];
  /** @type {{ indent: number, list: HTMLElement }[]} */
  let lists = [];
  /** @type {string[]} */
  let para = [];
  const flush = () => {
    if (para.length) out.push(breaks ? h("p", { class: "md-br" }, md(para.join("\n"))) : h("p", {}, md(para.join(" "))));
    para = [];
  };
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (/^\s*```/.test(line)) {
      flush();
      lists = [];
      const code = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i] ?? "")) code.push(lines[i]);
      out.push(h("pre", { "data-copy": true }, code.join("\n")));
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      flush();
      lists = [];
      /** @type {string[][]} */
      const rows = [];
      for (; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i] ?? ""); i++) {
        const cells = (lines[i] ?? "").trim().slice(1, -1).split("|").map((c) => c.trim());
        if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) rows.push(cells); // the |---| line under the header
      }
      i--;
      const [head, ...body] = rows;
      out.push(
        h("div", { class: "md-table", "data-fade": "x" }, h("table", {}, head ? h("thead", {}, h("tr", {}, head.map((c) => h("th", {}, tableCell(c))))) : null, h("tbody", {}, body.map((r) => h("tr", {}, r.map((c) => h("td", {}, tableCell(c)))))))),
      );
      continue;
    }
    const item = /^(\s*)(?:[-*•]|(\d+)[.)])\s+(.*)$/.exec(line);
    if (item) {
      flush();
      const indent = (item[1] ?? "").replace(/\t/g, "  ").length;
      while (lists.length && (lists.at(-1)?.indent ?? 0) > indent) lists.pop();
      let top = lists.at(-1);
      if (!top || top.indent < indent) {
        // A numbered list keeps its first number: a list shown from its third item starts at 3.
        const list = item[2] ? h("ol", Number(item[2]) > 1 ? { start: Number(item[2]) } : {}) : h("ul", {});
        const parentItem = top?.list.lastElementChild;
        if (parentItem) parentItem.append(list);
        else out.push(list);
        top = { indent, list };
        lists.push(top);
      }
      top.list.append(h("li", {}, md(item[3] ?? "")));
      continue;
    }
    if (line.trim() === "") {
      flush();
      lists = [];
      continue;
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      lists = [];
      out.push(h("p", { class: "md-h" }, h("b", {}, md(heading[1] ?? ""))));
      continue;
    }
    const continued = lists.at(-1)?.list.lastElementChild;
    if (continued && /^\s+\S/.test(line)) continued.append(" ", ...md(line.trim())); // wrapped list item
    else {
      lists = [];
      para.push(line.trim());
    }
  }
  flush();
  return out;
}

const CODES = new RegExp(`(${CODE})`, "g");
/** Inline marks of session text: **bold** and `code`. Code, like a ``` block, is marked as copyable, but inside a button (`copies` false), whose click is its own. @param {string} text @param {{ copies?: boolean }} [how] */
export function md(text, { copies = true } = {}) {
  /** @param {string} piece The split leaves the code it matched at the odd places: a lone "```" is text. */
  const coded = (piece) => piece.split(CODES).map((part, i) => (i % 2 === 0 ? part : h("code", { "data-copy": copies || null }, part.slice(1, -1))));
  /** @type {(string | HTMLElement)[]} */
  const out = [];
  let from = 0;
  for (const [start, end] of boldSpans(text)) {
    out.push(...coded(text.slice(from, start)), h("b", {}, text.slice(start + 2, end - 2)));
    from = end;
  }
  return [...out, ...coded(text.slice(from))];
}

/** @param {string} id @returns {HTMLElement} */
export function byId(id) {
  const el = document.getElementById(id);
  if (!el) throw new Error(`the page has no #${id}`);
  return el;
}

/** Whether `el` is in something that takes typing (a field, a list, an editable part): the page's own keys and gestures leave it alone. @param {Element | null} el */
export const inTextField = (el) => !!el?.closest("input, textarea, select, [contenteditable]");
/** Every box of a draft on the page (bindDraft, drafts.js): the window and the board's card can each show a question. @param {string} key */
export const boxesOf = (key) => /** @type {(HTMLInputElement | HTMLTextAreaElement)[]} */ ([...document.querySelectorAll(`[data-draft="${CSS.escape(key)}"]`)]);
/** What begins the name of each draft kept on this device (draft-store.js); a device behind the PIN drops them when its unlock ends. */
export const DRAFTS_KEY = "agent-desk:drafts";
/**
 * What begins the keys where the page keeps, per review, the changes not saved to the desk yet (a key a desk page,
 * `<REVIEWS_KEY>:<sender>`; the key alone holds what an older desk page kept) and where it was scrolled
 * (`<REVIEWS_KEY>:device`); dropped with the drafts.
 */
export const REVIEWS_KEY = "agent-desk:reviews";
/** Where the page keeps the projects chosen in its filter on this device; dropped with the drafts. */
export const PROJECTS_KEY = "agent-desk:projects";
/** Drops what a device behind the PIN keeps of the desk in its storage, once its unlock ended (endUnlock, the PIN page). */
export function forgetDevice() {
  for (const key of Object.keys(localStorage)) if ([DRAFTS_KEY, REVIEWS_KEY, PROJECTS_KEY].some((kept) => key === kept || key.startsWith(`${kept}:`))) localStorage.removeItem(key);
}

/** The page's windows (index.html): a backdrop click and going back to the board treat them alike. */
export const WINDOWS = /** @type {const} */ (["result", "session", "zoom", "review", "review-send", "replies-edit", "msg-focus", "board-move", "board-waits", "board-archive", "project-note", "start-session", "switcher", "board-file"]);

/** Closes every window, but for `except`: what opens next has none over it. @param {HTMLDialogElement} [except] */
export function closeWindows(except) {
  for (const id of WINDOWS) if (id !== except?.id) dialog(id).close();
}

/**
 * The last part of an open window's head (its tabs, when it has them), under which the status line over it goes. A sheet gives none:
 * its head is not at the screen's top, and what goes under it would cover the rows it holds.
 * @param {Element} d
 */
export const windowHead = (d) => (d.matches(".sheet") ? null : ([...d.querySelectorAll(":scope > :is(.dhead, .rv-head, .ptabs)")].at(-1) ?? null));

/** What onWindowChange calls, once the open windows' order is up to date. @type {(() => void)[]} */
const windowWatchers = [];
/** The open windows, the last opened last: the order they lie on top of each other, which the page's is not (#result comes before #session). */
const opened = /** @type {HTMLDialogElement[]} */ ([]);
let watchingWindows = false;

/** Moves a window that opened to the end of `opened`, drops one that closed. @param {HTMLDialogElement} d */
function windowMoved(d) {
  const at = opened.indexOf(d);
  if (at !== -1) opened.splice(at, 1);
  if (d.open) opened.push(d);
}

/** Watches the windows, once, for their order and for onWindowChange. */
function watchWindows() {
  if (watchingWindows) return;
  watchingWindows = true;
  const watch = new MutationObserver((records) => {
    for (const r of records) if (r.attributeName === "open" && r.target instanceof HTMLDialogElement) windowMoved(r.target);
    for (const fn of windowWatchers) fn();
  });
  for (const id of WINDOWS) watch.observe(dialog(id), { attributes: true, attributeFilter: ["open"], childList: true });
}

/** Calls `fn` when a window opens, closes or has its content rebuilt. @param {() => void} fn */
export function onWindowChange(fn) {
  watchWindows();
  windowWatchers.push(fn);
}

/** The window on top, if one is open over the desk: the last one opened that is still open. */
export function topDialog() {
  watchWindows();
  // The watcher hears of a change only at the next microtask: in the code that made it, one closed since is dropped, one opened since is the newest.
  for (const d of [...opened]) if (!d.open) windowMoved(d);
  for (const d of document.querySelectorAll("dialog[open]")) if (d instanceof HTMLDialogElement && !opened.includes(d)) opened.push(d);
  return opened.at(-1);
}

/**
 * Whether the developer can see `el` where it is: on the page, laid out (not in a closed window or a hidden
 * part), not hidden and not inert (a question folded in its window). One drawn as its children alone (`display:
 * contents`, a composer) has no box of its own: it is in sight while one of them is. @param {Element} el @returns {boolean}
 */
export function inSight(el) {
  if (!el.isConnected || el.closest("[inert]")) return false;
  const style = getComputedStyle(el);
  if (style.display === "contents") return [...el.children].some(inSight);
  return el.getClientRects().length > 0 && style.visibility !== "hidden";
}

/** @param {string} id @returns {HTMLDialogElement} */
export function dialog(id) {
  const el = byId(id);
  if (!(el instanceof HTMLDialogElement)) throw new Error(`#${id} is not a dialog`);
  return el;
}

// A finger held still on an element, or a right-click on it: what a chip or a message does instead of its tap.

/** A finger that moves farther than this is scrolling, not pressing. */
const SLOP_PX = 10;
/** The event an element gets when it is held or right-clicked: `onhold` in h()'s attributes. */
const HOLD = "hold";

/** The finger on an element until it lifts, moves or has held long enough. @type {{ x: number, y: number, timer: number, el: Element, feel: boolean } | null} */
let press = null;
/** The element a long press or right-click just fired on: the click that follows is not a tap. @type {EventTarget | null} */
let held = null;
/** The element a finger's long press just fired on: the browser's own long-press menu event that may follow is not a second hold. @type {EventTarget | null} */
let fingerHeld = null;

function pressEnd() {
  if (!press) return;
  clearTimeout(press.timer);
  if (press.feel) press.el.classList.remove("pressing");
  press = null;
}

/**
 * The handlers that fire `hold` on an element a finger holds still for `ms`, or a right-click hits;
 * the browser's own menu opens on it only over text selected in it. With `feel`, it gives under the finger and buzzes once held.
 * @param {number} ms @param {{ feel?: boolean }} [how]
 */
export function holdable(ms, { feel = false } = {}) {
  return {
    /** @param {Event} e */
    onpointerdown: (e) => {
      held = null;
      fingerHeld = null;
      pressEnd();
      const el = e.currentTarget;
      if (!(e instanceof PointerEvent) || e.pointerType === "mouse" || !e.isPrimary || !(el instanceof Element)) return;
      const timer = setTimeout(() => {
        pressEnd();
        held = el;
        fingerHeld = el;
        if (feel) navigator.vibrate?.(12);
        // To the element's handler of the latest drawing: the page may have redrawn under the finger.
        el.dispatchEvent(new Event(HOLD));
      }, ms);
      press = { x: e.clientX, y: e.clientY, timer, el, feel };
      if (feel) el.classList.add("pressing");
    },
    /** @param {Event} e */
    onpointermove: (e) => {
      if (press && e instanceof PointerEvent && Math.hypot(e.clientX - press.x, e.clientY - press.y) > SLOP_PX) pressEnd();
    },
    onpointerup: pressEnd,
    onpointercancel: pressEnd,
    /** @param {Event} e */
    oncontextmenu: (e) => {
      const el = e.currentTarget;
      if (!(el instanceof Element)) return;
      if (fingerHeld === el) {
        e.preventDefault();
        fingerHeld = null; // the long press fired already
        return;
      }
      // Text selected in it: the browser's own menu, to copy that selection.
      const selection = getSelection();
      if (selection && !selection.isCollapsed && selection.containsNode(el, true)) return;
      e.preventDefault();
      pressEnd();
      held = el;
      el.dispatchEvent(new Event(HOLD));
    },
  };
}

/**
 * Whether a click on the element ends a long press or right-click on it, which did its work: forgets
 * it. A click from the keys (detail 0) is the developer's own, never the end of a press.
 * @param {Event} e
 */
export function afterHold(e) {
  const after = held === e.currentTarget;
  held = null;
  return after && e instanceof MouseEvent && e.detail !== 0;
}
