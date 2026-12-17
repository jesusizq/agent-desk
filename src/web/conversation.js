// @ts-check
// A session's conversation: fetched, drawn as a chat, and what is sent to it on its way.
import { boxesOf, h, icon, mdBlocks, shownDecoded } from "./dom.js";
import { LIVE_ROW } from "./answer-parts.js";
import { TEXT } from "./text.js";
import { hm } from "./format.js";
import { SAVED_AT_HEADER } from "./headers.js";
import { SENT } from "./draft-store.js";
import { draftKind, draftsOf, draftWent, dropDraft, keepSend, putInBox } from "./drafts.js";
import { report } from "./pieces.js";
import { imageDeleted, imageUrl, OfflineError, post, routeOf, run } from "./server.js";
import { absent, data, label, onDesk, page, S, shownSession, ui } from "./state.js";
import { zoom } from "./zoom.js";
import { holdsMenu, liftedNow, sentMeta, ticks } from "./sent.js";

/** @typedef {import("../core/protocol.ts").ConversationEntry} ConversationEntry */
/** @typedef {import("./state.js").Outgoing} Outgoing */

/**
 * Shown on the boxes and buttons on the page at once, not at the next drawing: a panel being
 * scrolled puts its redraw off, and the text must not look unsent meanwhile.
 * @param {string} key @param {boolean} sending
 */
export function markSending(key, sending) {
  for (const el of boxesOf(key)) {
    const off = el.getAttribute("aria-disabled") === "true"; // drawn inert: the session cannot take it now
    el.readOnly = sending || off;
    const answer = el.closest(".answer");
    const button = answer?.querySelector(`${LIVE_ROW} .send`);
    if (sending) button?.setAttribute("aria-busy", "true");
    else button?.removeAttribute("aria-busy");
    for (const b of answer?.querySelectorAll(".decide button, .opts.sends button, .replies button.reply") ?? []) if (b instanceof HTMLButtonElement) b.disabled = sending || off;
  }
}

/** Whether a session's window is open, or can be from the desk, with what was sent or written there; `undefined`, the desk does not say. @param {string} sid */
const opens = (sid) => {
  const s = S(sid);
  return s ? onDesk(s) || shownSession() === sid : absent();
};
/** @param {string} sid */
const toSession = (sid) => {
  const s = S(sid);
  return s && TEXT.unsent.message(label(s));
};
draftKind("message", { open: opens, about: toSession });
/** Whether a message kept as not sent is on its way from here. @param {string} id */
const onItsWay = (id) => ui.outbox.get(id)?.state === "sending";
/** A message sent from a conversation: kept on the device as not sent until it is delivered, so nothing that stops the page loses it. */
const sentKey = draftKind(SENT, {
  open: (id, { send }) => onItsWay(id) || opens(send?.sid ?? ""),
  about: (_id, { send }) => toSession(send?.sid ?? ""),
});
/**
 * Sends `out` from the session's conversation, where it shows at once; delivered, `onSent` runs. On
 * failure it stays in the conversation with the error. What it takes from its box, `own` (a saved reply, nothing) and
 * its images, is its own from now on: the box is free for what comes next.
 * @param {Outgoing} out @param {() => void} [onSent] @param {string} [own]
 */
export function deliver(out, onSent, own = "") {
  const route = routeOf(out.key);
  if (!route || ui.sending.has(out.key)) return;
  const { id, key, sid, text, images } = out;
  keepSend(sentKey(id), text, images, { key, sid, error: TEXT.conversation.interrupted });
  draftWent(key, own, images);
  ui.outbox.set(id, out);
  ui.sending.add(key);
  markSending(key, true);
  if (shownSession() === sid) {
    ui.panelToEnd = true; // as a chat app, what is sent shows at the conversation's end
    ui.panelTouchedAt = 0; // now: the developer's own action is not a scroll to wait out
  }
  page.renderPanel();
  const sent = () => {
    out.state = "sent";
    out.sentAt = Date.now();
    dropDraft(sentKey(id));
    onSent?.();
  };
  // Its id goes with it: posted again (Retry) after an answer lost on the way back, the desk does not deliver it twice.
  post(route, { text, ...(images.length ? { images } : {}), sendId: id })
    .then(
      sent,
      (/** @type {Error} */ e) => {
        // Its answer lost on the way back: the conversation fetched meanwhile holds this very message.
        if (out.held && e instanceof OfflineError) return sent();
        ui.outbox.delete(id);
        keepSend(sentKey(id), text, images, { key, sid, error: e.message });
      },
    )
    .catch((/** @type {Error} */ e) => report(e.message, e))
    .finally(() => {
      ui.sending.delete(key);
      markSending(key, false);
      page.render();
    });
}
/** Once delivered: the panel shows the conversation with it, and an answered card says it is answered. @param {string} key @param {string} sid */
export function landed(key, sid) {
  if (shownSession() === sid) {
    ui.panelHeard = null; // the panel fetches the conversation again, with this message
    ui.panelTouchedAt = 0; // and shows it now: the developer's own action is not a scroll to wait out
  }
  if (key.startsWith("answer-")) resolve(key.slice("answer-".length));
}
/** Messages not sent, kept on the device: those of session `sid`, with what stopped each. @param {string} sid @returns {Outgoing[]} */
export const notSent = (sid) =>
  draftsOf(SENT).flatMap(([id, { text, images, send }]) => (send?.sid === sid && !onItsWay(id) ? [{ id, key: send.key, sid, text, images, state: "failed", error: send.error }] : []));
/** The developer takes a message not sent back into its box, or its session's, to change it or send it again. @param {Outgoing} out */
function editUnsent(out) {
  // With neither on the page (its question closed, another in its place), it is its question's unsent text.
  const key = [out.key, `message-${out.sid}`].find((k) => boxesOf(k).length) ?? out.key;
  putInBox(key, out.text, out.images);
  dropDraft(sentKey(out.id));
  page.render();
  const box = boxesOf(key).at(-1);
  if (box && !box.readOnly) box.focus();
}

// An answer sent from the desk shows on its card for a moment before the next question takes its place.
const RESOLVED_MS = 650;
/** @param {string} questionId */
function resolve(questionId) {
  ui.resolved.set(questionId, Date.now() + RESOLVED_MS);
  setTimeout(() => {
    ui.resolved.delete(questionId);
    page.render();
  }, RESOLVED_MS);
}

/** The latest fetch of each session's conversation: one asked earlier that answers later is older. @type {Map<string, number>} */
const latestFetch = new Map();
let fetches = 0;
/**
 * Fetches a session's conversation, then re-renders what shows it. `then` learns whether it is the
 * desk's own (`fresh`): a copy the device saved may predate what was just sent, so the caller asks again.
 * @param {string} sid @param {(fresh: boolean) => void} then
 */
export function loadConversation(sid, then) {
  const asked = Date.now();
  const n = ++fetches;
  latestFetch.set(sid, n);
  run(
    fetch(`/api/sessions/${encodeURIComponent(sid)}/messages`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`${res.status}`);
        return { list: /** @type {ConversationEntry[]} */ (await res.json()), saved: res.headers.has(SAVED_AT_HEADER) };
      })
      .then(({ list, saved }) => {
        if (latestFetch.get(sid) !== n) return; // a later fetch answers instead: this one may lack the newest messages
        if (saved) {
          // Better than nothing before the first answer, never over a newer list nor taking what was sent off the page.
          if (!ui.conversations.has(sid)) ui.conversations.set(sid, list);
          then(false);
          return;
        }
        ui.conversations.set(sid, list);
        // A stand-in whose message the conversation holds (by its id) leaves, also one failed whose answer was
        // lost; one sent leaves too at a fetch asked after it was delivered (the conversation keeps its latest
        // messages only). The desk writes it before answering the send: one still sending only hides, its box
        // and draft kept until then.
        const holds = new Set(list.flatMap((m) => m.sendId ?? []));
        for (const [id, o] of ui.outbox) {
          if (o.sid !== sid) continue;
          if (holds.has(id) && o.state === "sending") o.held = true;
          else if (holds.has(id) || (o.state === "sent" && asked > (o.sentAt ?? Infinity))) ui.outbox.delete(id);
        }
        for (const o of notSent(sid)) if (holds.has(o.id)) dropDraft(sentKey(o.id));
        then(true);
      }),
  );
}

/** Who a message is from, as its line under it says; none for the session's own. @param {ConversationEntry} m */
function author(m) {
  const t = TEXT.conversation;
  if (m.from === "peer") return t.fromPeer(m.sender);
  if (m.from === "agent") return t.fromAgent(m.sender);
  if (m.from === "developer") return m.via === "desk" ? t.youDesk : t.you;
  return null;
}

/**
 * The conversation as it is drawn: what the session wrote between its tool calls folds under one line
 * once something followed it (the latest run, still being written, stays open), and an agent's report,
 * long and meant for the session, folds too. `key` is the fold's, in `ui.stepsOpen`.
 * @param {ConversationEntry[]} list
 * @returns {{ kind: "steps" | "agent" | "message", key: string, run: ConversationEntry[], end: number }[]}
 */
export function groupsOf(list) {
  /** @type {{ kind: "steps" | "agent" | "message", key: string, run: ConversationEntry[], end: number }[]} */
  const out = [];
  for (let i = 0; i < list.length; ) {
    const m = list[i];
    if (!m) break;
    let end = i;
    while (list[end]?.step) end++;
    if (end > i && end < list.length) {
      const run = list.slice(i, end);
      out.push({ kind: "steps", key: run[0]?.id ?? "", run, end });
      i = end;
    } else {
      out.push({ kind: m.from === "agent" ? "agent" : "message", key: m.id, run: [m], end: i + 1 });
      i++;
    }
  }
  return out;
}

/**
 * The developer's messages that `sent` (what the session recorded as written to it while it worked)
 * names: each record, the message of its text nearest it in time, so a "Yes" sent mid-turn marks
 * that one only, not every "Yes" before it.
 * @param {ConversationEntry[]} list @param {{ text: string, at: string }[]} sent @returns {Set<string>}
 */
export function sentWhileWorking(list, sent) {
  const marked = new Set();
  for (const w of sent) {
    const at = Date.parse(w.at);
    let best = /** @type {ConversationEntry | undefined} */ (undefined);
    for (const m of list) {
      if (m.from !== "developer" || m.text !== w.text || marked.has(m.id)) continue;
      if (!best || Math.abs(Date.parse(m.at) - at) < Math.abs(Date.parse(best.at) - at)) best = m;
    }
    if (best) marked.add(best.id);
  }
  return marked;
}

/** @typedef {ReturnType<typeof groupsOf>[number]} Group */
/** @typedef {{ kind: "message", group: Group } | { kind: "activity", key: string, groups: Group[] }} Line */

/**
 * The lines the conversation is drawn in: a message, or one activity line gathering the folds that
 * follow one another (runs of steps, agents' reports), keyed in `ui.stepsOpen` by its first fold so
 * a fold added at its end keeps it open. @param {ConversationEntry[]} list @returns {Line[]}
 */
export function linesOf(list) {
  /** @type {Line[]} */
  const out = [];
  for (const g of groupsOf(list)) {
    const last = out.at(-1);
    if (g.kind === "message") out.push({ kind: "message", group: g });
    else if (last?.kind === "activity") last.groups.push(g);
    else out.push({ kind: "activity", key: `act-${g.key}`, groups: [g] });
  }
  return out;
}

/** Unfolds what hides the message `id`: its activity line and its fold in it. @param {ConversationEntry[]} list @param {string} id */
export function unfoldTo(list, id) {
  for (const line of linesOf(list)) {
    if (line.kind !== "activity") continue;
    const g = line.groups.find((x) => x.run.some((m) => m.id === id));
    if (!g) continue;
    ui.stepsOpen.add(line.key);
    ui.stepsOpen.add(g.key);
  }
}

/**
 * Messages as a chat: the session on the left, the developer on the right, what another session or
 * an agent sent it quoted on the left; what it wrote between tool calls and its agents' reports on
 * one activity line that opens as a timeline. `whileWorking` holds the ids of the developer's
 * messages sent while the session was working, which get a mark.
 * @param {ConversationEntry[]} list @param {Set<string>} [whileWorking]
 */
export function conversationView(list, whileWorking = new Set()) {
  /** @param {ConversationEntry} m */
  const message = (m) => {
    // Not a message: a thin line across the conversation where its context was compacted.
    if (m.compaction) return h("div", { class: "cmark", role: "note", "data-key": m.id }, h("span", {}, TEXT.conversation.compacted(hm(m.at), m.compaction.trigger)));
    const who = author(m);
    // Quiet notes: sent while it worked; not typed into its terminal as the developer's (its input line held text).
    const mark = `${m.from === "developer" && whileWorking.has(m.id) ? ` · ${TEXT.conversation.whileWorking}` : ""}${m.lineBusy ? ` · ${TEXT.conversation.lineBusy}` : ""}`;
    // Sent from the desk: its ticks, and a long press or right-click opens what can be done with it.
    const desk = m.from === "developer" && m.via === "desk";
    return h(
      "div",
      { class: `msg from-${m.from}${m.step ? " step" : ""}${desk ? ` sent${liftedNow(m.id) ? " mf-src" : ""}` : ""}`, "data-key": m.id, ...(desk ? holdsMenu(m) : {}) },
      m.text.trim() ? h("div", { class: "md" }, mdBlocks(m.text, { breaks: m.from === "developer" })) : null,
      m.images?.length ? attachedImages(m.images) : null,
      desk ? sentMeta(m, who, mark) : h("div", { class: "msg-meta" }, who ? [who, " · "] : null, hm(m.at), mark),
      // Typed but maybe not sent: said as a send that failed is, without Retry, which would type it twice.
      m.typedUnsent ? h("div", { class: "unsent", role: "alert" }, h("span", { class: "unsent-why" }, TEXT.conversation.typedUnsent())) : null,
    );
  };
  /** @param {string} key */
  const toggle = (key) => () => {
    if (!ui.stepsOpen.delete(key)) ui.stepsOpen.add(key);
    ui.panelTouchedAt = 0; // the developer's own tap: not a scroll to wait out
    page.render();
  };
  /** One fold of an activity line's timeline: its line, and what it holds once opened. @param {Group} g */
  const entry = (g) => {
    const first = g.run[0];
    const open = ui.stepsOpen.has(g.key);
    const t = TEXT.conversation;
    let label = t.fromAgent(first?.sender);
    let shown = first?.sender || label;
    if (g.kind === "steps") {
      const until = list[g.end]?.at ?? "";
      const agents = data.agents.filter((a) => a.sessionId === first?.sessionId && a.startedAt >= (first?.at ?? "") && a.startedAt <= until).length;
      label = shown = t.steps(g.run.length, agents);
    }
    return h(
      "li",
      { class: `act-entry${g.kind === "agent" ? " agent" : ""}`, "data-key": `fold-${g.key}` },
      h("button", { class: "act-item", "aria-expanded": String(open), "aria-label": `${label} · ${hm(first?.at ?? "")}`, onclick: toggle(g.key) }, h("span", { class: "act-what" }, shown), h("span", { class: "act-t" }, hm(first?.at ?? ""))),
      open ? h("div", { class: "act-body" }, g.run.map(message)) : null,
    );
  };
  /** @param {Extract<Line, { kind: "activity" }>} line */
  const activity = (line) => {
    const open = ui.stepsOpen.has(line.key);
    const reports = line.groups.filter((g) => g.kind === "agent").length;
    const messages = line.groups.reduce((n, g) => n + (g.kind === "steps" ? g.run.length : 0), 0);
    const from = hm(line.groups[0]?.run[0]?.at ?? "");
    const to = hm(line.groups.at(-1)?.run.at(-1)?.at ?? "");
    return h(
      "div",
      { class: `act${open ? " open" : ""}`, "data-key": line.key },
      h(
        "button",
        { class: "act-line", "aria-expanded": String(open), onclick: toggle(line.key) },
        icon("chev", "i act-chev"),
        h("span", { class: "act-icons", "aria-hidden": "true" }, reports ? h("span", {}, icon("agent")) : null, messages ? h("span", {}, icon("chat")) : null),
        h("span", { class: "act-sum" }, TEXT.conversation.activity(reports, messages)),
        h("span", { class: "act-when" }, from === to ? from : `${from}–${to}`),
      ),
      // Drawn closed too, so its height can grow from none (style.css); out of reach of keys and readers meanwhile.
      h("div", { class: "act-tl", inert: !open, "aria-hidden": open ? null : "true" }, h("div", {}, h("ol", {}, line.groups.map(entry)))),
    );
  };
  return linesOf(list).flatMap((line) => (line.kind === "activity" ? [activity(line)] : line.group.run.map(message)));
}

/**
 * What was sent from this conversation and is not in it yet, as the developer's last messages:
 * sending, delivered, or not sent, with the error, Retry and Edit. @param {string} sid
 */
export function outgoingView(sid) {
  return [...notSent(sid), ...[...ui.outbox.values()].filter((o) => o.sid === sid && !o.held)]
    .map((o) =>
      h(
        "div",
        { class: `msg from-developer out ${o.state}`, "data-key": o.id },
        o.text.trim() ? h("div", { class: "md" }, mdBlocks(o.text, { breaks: true })) : null,
        o.images.length ? attachedImages(o.images) : null,
        h(
          "div",
          { class: "msg-meta", role: "status" },
          TEXT.conversation.youDesk,
          o.state === "sending" ? [" · ", TEXT.sending] : o.state === "sent" && o.sentAt ? [" · ", hm(new Date(o.sentAt).toISOString()), ticks(false)] : null,
        ),
        o.state === "failed"
          ? h(
              "div",
              { class: "unsent", role: "alert" },
              h("span", { class: "unsent-why" }, TEXT.conversation.notSent(o.error ?? "")),
              h("span", { class: "unsent-do" }, h("button", { class: "linkish", onclick: () => deliver({ ...o, state: "sending" }, () => landed(o.key, o.sid)) }, TEXT.conversation.retry), h("button", { class: "linkish", onclick: () => editUnsent(o) }, TEXT.conversation.edit)),
            )
          : null,
      ),
    );
}

/**
 * Images the developer attached on the desk, as thumbnails that open the zoom; one the desk deleted
 * (a day after the session it was sent to ended) as a placeholder of the thumbnail's height.
 * @param {string[]} ids
 */
export function attachedImages(ids) {
  const kept = ids.filter((id) => !ui.deletedImages.has(id));
  const gallery = kept.map((id) => ({ src: imageUrl(id), caption: "" }));
  return h(
    "div",
    { class: "msg-imgs" },
    ids.map((id) =>
      ui.deletedImages.has(id)
        ? h("span", { class: "img-gone" }, TEXT.imageDeleted)
        : shownDecoded(h("img", { src: imageUrl(id), alt: TEXT.attachedImage, onclick: () => zoom(gallery, kept.indexOf(id)), onerror: () => checkDeleted(id) })),
    ),
  );
}

/** Images whose failed load is being asked about. @type {Set<string>} */
const asking = new Set();
/** An attached image failed to load: drawn as deleted when the desk answers it does not have it. @param {string} id */
function checkDeleted(id) {
  if (asking.has(id)) return;
  asking.add(id);
  imageDeleted(id)
    .then((deleted) => {
      if (!deleted) return;
      ui.deletedImages.add(id);
      page.render();
    })
    // Out of reach: the desk's offline notice says so, and the image is asked about again at its next failed load.
    .catch((/** @type {Error} */ error) => console.warn(`agent-desk: could not ask the desk about image ${id}:`, error.message))
    .finally(() => asking.delete(id));
}
