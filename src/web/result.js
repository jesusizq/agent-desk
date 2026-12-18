// @ts-check
// A result's window: its summary, its pictures side by side or compared with a slider.
import { dialog, h, icon, md, shownDecoded } from "./dom.js";
import { TEXT } from "./text.js";
import { firstLine, stamp } from "./format.js";
import { badge, dialogHead, dot, goLink, localLink, where } from "./pieces.js";
import { imageUrl, postJson, refresh, run } from "./server.js";
import { isNew, label, S } from "./state.js";
import { zoom } from "./zoom.js";
import { SEEN_IDS_MAX } from "./input-rules.js";

/** @typedef {import("../core/protocol.ts").Result} Result */
/** @typedef {import("./zoom.js").Picture} Picture */

/**
 * Marks these results seen and nothing else, in one request per SEEN_IDS_MAX, then fetches the desk once.
 * A result the desk no longer holds has nothing left to mark; those it could not mark are counted, with
 * the first reason, once the others are marked, and marking again only marks what is left.
 * @param {readonly Result[]} results
 */
export async function markResultsSeen(results) {
  const ids = results.map((r) => r.id);
  let failed = 0;
  let why = "";
  let unknown = false;
  try {
    for (let i = 0; i < ids.length; i += SEEN_IDS_MAX) {
      const reply = markedOf(await postJson("/api/results/seen", { ids: ids.slice(i, i + SEEN_IDS_MAX) }));
      if (reply === null) unknown = true;
      else if (reply.length) {
        failed += reply.length;
        why ||= reply[0]?.error ?? "";
      }
    }
  } finally {
    await refresh();
  }
  if (unknown) throw new Error(TEXT.seenUnknown(ids.length));
  if (failed) throw new Error(TEXT.notSeen(failed, ids.length, why));
}

/** The results the desk's answer says it could not mark, or null when it does not say. @param {unknown} reply */
function markedOf(reply) {
  if (typeof reply !== "object" || reply === null || !("failed" in reply) || !Array.isArray(reply.failed)) return null;
  /** @type {{ id: string, error: string }[]} */
  const failed = [];
  for (const f of reply.failed) {
    if (typeof f !== "object" || f === null || typeof f.id !== "string" || typeof f.error !== "string") return null;
    failed.push({ id: f.id, error: f.error });
  }
  return failed;
}

/** Dismiss, which marks a result seen without opening it, beside what opens it. @param {Result} r */
export function dismissResult(r) {
  return h("button", { class: "linkish faint rdismiss", title: TEXT.dismissResult, onclick: (/** @type {Event} */ e) => (e.stopPropagation(), run(markResultsSeen([r]), undefined, e.currentTarget instanceof Element ? e.currentTarget.parentElement : null)) }, TEXT.dismiss);
}

/** A result as a tile: its first picture (or a plain mark and its summary's first line), its title and when, a failed one saying so. @param {Result} r */
export function resultTile(r) {
  const first = r.images[0];
  const failed = r.status === "failed";
  return h(
    "button",
    { class: "rtile", "data-key": `r-${r.id}`, onclick: () => openResult(r), title: `${r.title}\n${label(S(r.sessionId))} · ${stamp(r.at)}` },
    first ? h("img", { src: imageUrl(first.id), alt: "" }) : h("span", { class: "ph" }, dot(failed ? "failed" : "done"), r.summary ? h("span", {}, firstLine(r.summary)) : null),
    h("span", { class: "rt" }, r.title),
    h("span", { class: "rm" }, failed ? badge("failed") : null, h("span", { class: "num" }, stamp(r.at))),
  );
}

/** @param {Result} r @param {{ markSeen?: boolean }} [opts] */
export function openResult(r, { markSeen = true } = {}) {
  const d = dialog("result");
  const s = S(r.sessionId);
  // Only a click marks a result seen: a link from elsewhere (#r=…) must not write anything.
  if (markSeen && isNew(r)) run(markResultsSeen([r])); // one the store no longer holds is as good as seen
  const imgs = r.images.map((i) => ({ src: imageUrl(i.id), cap: i.caption ?? "" }));
  const before = r.compare && imgs[r.images.findIndex((i) => i.id === r.compare?.before)];
  const after = r.compare && imgs[r.images.findIndex((i) => i.id === r.compare?.after)];
  let mode = before && after ? "slider" : "side";
  const viewer = h("div", { class: "viewer" });
  const drawViewer = () => {
    const tools = h(
      "div",
      { class: "vtools" },
      before && after
        ? h("div", { class: "seg" }, (/** @type {const} */ ([["slider", TEXT.slider], ["side", TEXT.sideBySide]])).map(([k, l]) => h("button", { "aria-pressed": String(mode === k), onclick: () => ((mode = k), drawViewer()) }, l)))
        : null,
      h("span", { class: "faint" }, h("span", { class: "mouse-only" }, TEXT.zoomHint), h("span", { class: "touch-only" }, TEXT.zoomHintTouch)),
    );
    viewer.replaceChildren(
      tools,
      mode === "slider" && before && after
        ? compareView(before, after, gallery)
        : h("div", { class: `vimgs${before && after ? " pair" : ""}` }, imgs.map(({ src, cap }, i) => h("figure", {}, shownDecoded(h("img", { src, alt: cap, onclick: () => zoom(gallery, i) })), cap ? h("figcaption", {}, cap) : null))),
    );
  };
  const gallery = imgs.map(({ src, cap }) => ({ src, caption: cap ? `${r.title} · ${cap}` : r.title }));
  if (imgs.length) drawViewer();
  /** @param {string} title @param {string[]} items */
  const list = (title, items) => (items.length ? h("div", { class: "rsec" }, h("h4", {}, title), h("ul", { class: "plain" }, items.map((a) => h("li", {}, md(a))))) : null);
  d.replaceChildren(
    dialogHead(
      d,
      [badge(r.status === "failed" ? "failed" : "result"), where(s), h("span", { class: "sep" }, "·"), h("span", { class: "num" }, stamp(r.at))],
      r.title,
      r.url ? localLink(r.url, [icon("link"), TEXT.openLive], { cls: "secondary" }) : null,
      goLink(s, "primary", icon("go"), TEXT.goTo),
    ),
    h(
      "div",
      { class: "dbody" },
      imgs.length ? viewer : null,
      r.summary ? h("div", { class: "rsec" }, h("p", { class: "lead" }, md(r.summary))) : null,
      list(TEXT.assumed, r.assumptions),
      list(TEXT.taste, r.decisions),
      r.checks.length
        ? h("div", { class: "rsec" }, h("h4", {}, TEXT.criteria), h("table", { class: "crit" }, h("tbody", {}, r.checks.map((c) => h("tr", {}, h("td", {}, dot("done")), h("td", {}, md(c.criterion)), h("td", { class: "muted" }, md(c.verification)))))))
        : null,
    ),
  );
  if (!d.open) d.showModal();
}

/**
 * Two pictures in one, `a` left of the divider and `b` right of it, each side named over its picture (by its caption,
 * cut to its side: whole in the zoom and side by side). @param {{ src: string, cap: string }} a @param {{ src: string, cap: string }} b @param {Picture[]} gallery
 */
function compareView(a, b, gallery) {
  const [left, right] = [a.cap || TEXT.before, b.cap || TEXT.after];
  const bottom = h("img", { src: a.src, alt: left, draggable: "false" });
  const top = h("img", { src: b.src, alt: right, class: "top", draggable: "false" });
  const handle = h("div", { class: "handle", role: "slider", tabindex: 0, "aria-label": `${left} / ${right}`, "aria-valuemin": 0, "aria-valuemax": 100 }, icon("chev", "i back"), icon("chev"));
  const line = h("div", { class: "line" }, handle);
  // The pictures' alternative texts already say them to a screen reader.
  const side = (/** @type {string} */ cls, /** @type {string} */ name) => h("div", { class: `cmp-side ${cls}`, "aria-hidden": "true" }, h("span", { class: "chip" }, name));
  const box = h("div", { class: "compare" }, bottom, top, side("before", left), side("after", right), line);
  shownDecoded(box, bottom, top);
  let at = 50;
  /** @param {number} v */
  const set = (v) => {
    at = Math.min(100, Math.max(0, v));
    box.style.setProperty("--at", `${at}%`);
    handle.setAttribute("aria-valuenow", String(Math.round(at)));
  };
  /** @param {number} clientX */
  const percent = (clientX) => {
    const r = box.getBoundingClientRect();
    return ((clientX - r.left) / r.width) * 100;
  };
  // The divider follows a press on its line, or a sideways drag anywhere on the picture (a vertical
  // one scrolls the page); a press that does not move zooms the picture on its side of the line.
  /** @type {{ id: number, x: number, y: number, moving: boolean } | null} */
  let press = null;
  let dragged = false;
  /** @param {PointerEvent} e */
  const grab = (e) => {
    if (!press) return;
    press.moving = true;
    box.setPointerCapture(e.pointerId);
    box.classList.add("dragging");
    set(percent(e.clientX));
  };
  box.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    press = { id: e.pointerId, x: e.clientX, y: e.clientY, moving: false };
    dragged = false;
    if (e.target instanceof Node && line.contains(e.target)) grab(e);
  });
  box.addEventListener("pointermove", (e) => {
    if (!press || e.pointerId !== press.id) return;
    const dx = Math.abs(e.clientX - press.x);
    if (!press.moving && dx > 6 && dx > Math.abs(e.clientY - press.y)) grab(e);
    if (press.moving) set(percent(e.clientX));
  });
  /** @param {PointerEvent} e */
  const release = (e) => {
    if (!press || e.pointerId !== press.id) return;
    dragged = press.moving;
    press = null;
    box.classList.remove("dragging");
  };
  box.addEventListener("pointerup", release);
  box.addEventListener("pointercancel", release);
  box.addEventListener("click", (e) => {
    if (dragged || (e.target instanceof Node && line.contains(e.target))) return;
    const picture = percent(e.clientX) < at ? a : b;
    zoom(gallery, Math.max(0, gallery.findIndex((g) => g.src === picture.src)));
  });
  handle.addEventListener("keydown", (e) => {
    const step = /** @type {Record<string, number>} */ ({ ArrowLeft: -2, ArrowDown: -2, ArrowRight: 2, ArrowUp: 2, PageDown: -10, PageUp: 10, Home: -100, End: 100 })[e.key];
    if (step === undefined) return;
    e.preventDefault();
    set(at + (e.shiftKey ? step * 5 : step));
  });
  set(50);
  return h("div", { class: "cmp" }, box);
}
