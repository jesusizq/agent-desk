// @ts-check
// A session's local servers as its card and its panel show them: each by its name and where it
// listens (`vite :5173`); on the card, past three, the first two and the rest one click away.
import { h } from "./dom.js";
import { ago } from "./format.js";
import { LOCAL_ORIGIN } from "./input-rules.js";
import { localLink } from "./pieces.js";
import { data, page } from "./state.js";
import { TEXT } from "./text.js";

/** @typedef {import("../core/protocol.ts").Service} Service */

const FOLDED = 2;
/**
 * Each card that folds its servers: whether it shows them all, which it showed at its last draw, and
 * which of those rise in (revealed by an unfold or arrived while unfolded); kept only while it folds.
 * @type {Map<string, { open: boolean, shown: Set<string>, rising: Set<string> }>}
 */
const folding = new Map();

/** Forgets the fold of every card whose session the desk no longer has: one ended and forgotten folds afresh if it comes back. */
export function forgetGoneFolds() {
  const ids = new Set(data.sessions.map((s) => s.id));
  for (const id of folding.keys()) if (!ids.has(id)) folding.delete(id);
}

/** One server: its name and port, the whole name, address and age as its title. @param {Service} v @param {boolean} [late] just shown by an unfold */
export function serviceChip(v, late = false) {
  const at = v.url.replace(LOCAL_ORIGIN, "").replace(/\/$/, "");
  return h(
    "span",
    { class: `s-live${late ? " late" : ""}`, "data-key": `svc-${v.id}`, title: `${v.name} · ${v.url}\n${TEXT.svcSince(ago(v.startedAt))}` },
    h("span", { class: "up" }),
    localLink(v.url, [h("span", { class: "svc-name" }, v.name), ` ${at}`], { names: true }),
  );
}

/**
 * A session's servers on its card, in one piece of its work line whose clicks and Enter stay off the
 * card's own (which open the session): all of them while three or fewer, else the first two and a
 * button for the rest.
 * @param {string} sessionId @param {Service[]} services
 */
export function cardServices(sessionId, services) {
  const id = `svcs-${sessionId}`;
  if (services.length <= FOLDED + 1) {
    folding.delete(sessionId);
    return services.length ? servicesLine(id, services.map((v) => serviceChip(v))) : null;
  }
  const card = folding.get(sessionId) ?? { open: false, shown: new Set(), rising: new Set() };
  folding.set(sessionId, card);
  const showing = card.open ? services : services.slice(0, FOLDED);
  // A chip already shown that moves past the first two keeps still: only one just revealed rises in.
  card.rising = new Set(showing.filter((v, i) => i >= FOLDED && (card.rising.has(v.id) || !card.shown.has(v.id))).map((v) => v.id));
  card.shown = new Set(showing.map((v) => v.id));
  const toggle = () => {
    card.open = !card.open;
    page.render();
  };
  return servicesLine(
    id,
    showing.map((v) => serviceChip(v, card.rising.has(v.id))),
    h("button", { class: "linkish faint svc-more", "aria-expanded": String(card.open), "aria-controls": id, onclick: toggle }, card.open ? TEXT.svcFewer : TEXT.svcMore(services.length - FOLDED)),
  );
}

/** @param {string} id @param {Node[]} chips @param {Node} [more] */
function servicesLine(id, chips, more) {
  return h(
    "span",
    {
      id,
      class: "s-svcs",
      onclick: (/** @type {Event} */ e) => e.stopPropagation(),
      onkeydown: (/** @type {Event} */ e) => {
        if (/** @type {KeyboardEvent} */ (e).key === "Enter") e.stopPropagation();
      },
    },
    chips,
    more,
  );
}
