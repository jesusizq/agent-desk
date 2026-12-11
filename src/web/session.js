// @ts-check
// The session panel: its chips and the parts they unfold, and its conversation with the box to answer it.
import { dialog, h, icon, inTextField, patch } from "./dom.js";
import { arrive } from "./motion.js";
import { TEXT } from "./text.js";
import { agentRows, agentsAtWork, agentsLeft, agentsPart } from "./agents.js";
import { askBody, replyBox } from "./answer.js";
import { shownReplies } from "./replies.js";
import { shownMic } from "./dictate.js";
import { controlSection, forgetButton, runnableShell } from "./control.js";
import { conversationView, loadConversation, outgoingView, sentWhileWorking } from "./conversation.js";
import { sentShows } from "./sent.js";
import { ago, duration, firstLine, gb, stamp } from "./format.js";
import { closeFind, find, findBar, openFind, paintFind } from "./find.js";
import { fromEnd as distanceToEnd, followPanel, NEAR_END, toEndButton } from "./follow.js";
import { fitNewBoxes, showNeedsYou } from "./layout.js";
import { badge, bar, dialogHead, dot, goLink, kindOf, planGauge, suggestionChip, where } from "./pieces.js";
import { serviceChip } from "./services.js";
import { mergedOf, openProject, projectOf } from "./projects.js";
import { openResult } from "./result.js";
import { imageUrl, post, renderStatusOver, run, statusLine, statusShows } from "./server.js";
import { coldResume } from "./suggest.js";
import { boardLine, pickOnStatus, quietNote, repliesIn, sessionStatus, statusTab, statusTabShows, turnNow } from "./status.js";
import { asksOf, data, failedUnseen, goToQuestion, isLive, isNew, itemsOf, label, metricsOf, midTurn, onConversation, page, readUpTo, S, sessionName, ui } from "./state.js";

/** @typedef {import("../core/protocol.ts").Session} Session */
/** @typedef {import("../core/protocol.ts").Result} Result */
/** @typedef {import("../core/protocol.ts").Metrics} Metrics */
/** @typedef {import("./state.js").PanelPart} PanelPart */
/** @typedef {import("./state.js").PanelTab} PanelTab */
/** @typedef {import("./dom.js").Child} Child */

const TERMINAL_NAMES = /** @type {Record<string, string>} */ ({ vscode: "VS Code" });

/**
 * The session's state in one line of chips: first what asks for action (the command its context
 * calls for, an ended session, agents failed since its last turn), then context and plan, then its agents, results,
 * servers and the rest, each unfolding under the chips.
 * Every field is optional: a provider that does not report one leaves it out.
 * @param {Session} s @param {Metrics | undefined} m
 */
function panelChips(s, m) {
  const as = data.agents.filter((a) => a.sessionId === s.id);
  const failed = as.filter((a) => a.state === "failed").length;
  const loud = as.some(failedUnseen);
  const results = data.results.filter((r) => r.sessionId === s.id).length;
  const services = data.services.filter((v) => v.sessionId === s.id).length;
  /** @param {PanelPart} part @param {Child} content @param {string} [cls] */
  const unfold = (part, content, cls = "") =>
    h(
      "button",
      { class: `chip ${cls}`, "aria-pressed": String(ui.panelPart === part), onclick: () => ((ui.panelPart = ui.panelPart === part ? null : part), openSession(s.id)) },
      content,
      part === "more" ? null : h("span", { class: "caret", "aria-hidden": "true" }, "▾"),
    );
  const agents = as.length ? unfold("agents", [loud ? dot("failed") : null, TEXT.chips.agents(as.length, failed, agentsCost(as))], loud ? "bad" : "") : null;
  // What asks for action leads: on a phone the row scrolls sideways and its end starts off-screen. The bar
  // holds the background, so the row's fade does not show the conversation scrolling under it.
  return h(
    "div",
    { class: "pchips-bar" },
    h(
      "div",
      { class: "pchips", "data-fade": "x" },
      suggestionChip(s, m, { bare: true }),
      !isLive(s) ? [h("span", { class: "chip quiet" }, s.state === "ended" ? TEXT.ended : TEXT.gone), forgetButton(s, () => redrawPanel(s.id), "chip")] : null,
      loud ? agents : null,
      m?.contextPercent !== undefined ? h("span", { class: "chip" }, bar(m.contextPercent), TEXT.context(m.contextPercent)) : null,
      (m?.planWindows ?? []).map((w) => planGauge(w, "chip")),
      loud ? null : agents,
      results ? unfold("results", TEXT.chips.results(results)) : null,
      services ? unfold("services", TEXT.chips.live(services)) : null,
      unfold("more", TEXT.chips.more),
    ),
  );
}

/**
 * What a session's agents cost together; undefined while none is priced, or while one used tokens
 * at a price its adapter does not know, so the sum is never short. @param {import("../core/protocol.ts").Agent[]} as
 */
function agentsCost(as) {
  if (as.some((a) => a.tokens !== undefined && a.costUsd === undefined)) return undefined;
  const priced = as.filter((a) => a.costUsd !== undefined);
  return priced.length ? priced.reduce((sum, a) => sum + (a.costUsd ?? 0), 0) : undefined;
}

/** What a chip unfolds. @param {Session} s @param {Metrics | undefined} m @param {HTMLDialogElement} d */
export function panelPart(s, m, d) {
  if (ui.panelPart === "agents") return agentsPart(s);
  if (ui.panelPart === "results") {
    return h("div", { class: "stack" }, data.results.filter((r) => r.sessionId === s.id).map((r) => resultRow(r, () => d.close())));
  }
  if (ui.panelPart === "services") {
    // The panel unfolds them at the developer's asking: all of them, none folded again.
    return h("div", { class: "links s-svcs" }, data.services.filter((v) => v.sessionId === s.id).map((v) => serviceChip(v)));
  }
  if (ui.panelPart === "more") return morePart(s, m);
  return null;
}

/** @param {Session} s @param {Metrics | undefined} m */
function sessionDetails(s, m) {
  const cacheMs = m?.cacheExpiresAt ? Date.parse(m.cacheExpiresAt) - Date.now() : undefined;
  const cold = m && coldResume(m) ? TEXT.cacheCold(m) : TEXT.cacheExpired;
  const cache = cacheMs === undefined ? null : TEXT.cache(cacheMs <= 0 ? cold : TEXT.cacheLeft(cacheMs < 60_000 ? TEXT.underMinute : duration(Math.floor(cacheMs / 60_000))));
  const parts = [
    m?.model && [m.model, m.effort].filter(Boolean).join(" · "),
    m?.branch,
    cache,
    m?.permissionMode && TEXT.mode(m.permissionMode),
    m?.backgroundShells !== undefined && TEXT.shells(m.backgroundShells),
    m?.costUsd !== undefined && TEXT.cost(m.costUsd),
  ];
  return h("div", { class: "faint" }, parts.filter(Boolean).join(" · "));
}

/** @param {Result} r @param {() => void} [opened] after the result's window opens */
function resultRow(r, opened) {
  const first = r.images[0];
  const thumb = first ? h("img", { src: imageUrl(first.id), alt: "" }) : h("span", { class: "ph" }, dot(r.status === "failed" ? "failed" : "done"));
  return h(
    "button",
    {
      class: `rrow${isNew(r) ? " is-new" : ""}${r.status === "failed" ? " failed" : ""}`,
      "data-key": r.id,
      onclick: () => {
        openResult(r);
        opened?.();
      },
    },
    thumb,
    h("span", { class: "rbody" }, h("span", { class: "rt" }, r.title), h("span", { class: "rm" }, isNew(r) ? h("span", { class: "new", title: TEXT.newResult }) : null, `${label(S(r.sessionId))} · ${stamp(r.at)}`)),
  );
}

/** Opens the find bar, which finds in the conversation: its tab shows. @param {string} sid */
function findIn(sid) {
  if (ui.panelTab !== "conversation") {
    ui.panelTab = "conversation";
    redrawPanel(sid);
  }
  openFind(() => redrawPanel(sid));
}

/** Shows one of the panel's tabs, closing a part unfolded in its place. @param {string} sid @param {PanelTab} tab */
function showTab(sid, tab) {
  ui.panelTab = tab;
  ui.panelPart = null;
  if (tab === "status") closeFind();
  openSession(sid);
}

/** The panel's tabs in their order, and the element that shows the one chosen (or the part unfolded in its place). */
const TABS = /** @type {const} */ (["status", "conversation"]);
const TAB_PANEL = "session-tabpanel";
/** @param {PanelTab} tab */
const tabId = (tab) => `ptab-${tab}`;

/**
 * The panel's tabs, under its head: Status first, then the conversation with how many replies it holds;
 * beside them, where Status reads the work from. Left and Right move between them, the one shown the
 * only one Tab stops at. @param {Session} s @param {Child} source
 */
function panelTabs(s, source) {
  const replies = repliesIn(ui.conversations.get(s.id));
  /** @param {PanelTab} tab @param {Child} content */
  const tab = (tab, content) =>
    h(
      "button",
      { class: "ptab", role: "tab", id: tabId(tab), "aria-selected": String(ui.panelTab === tab && !ui.panelPart), "aria-controls": ui.panelPart ? null : TAB_PANEL, tabindex: ui.panelTab === tab ? "0" : "-1", "data-tab": tab, onclick: () => showTab(s.id, tab) },
      content,
    );
  /** @param {Event} e */
  const arrows = (e) => {
    const step = e instanceof KeyboardEvent && !e.altKey && !e.ctrlKey && !e.metaKey ? ({ ArrowLeft: -1, ArrowRight: 1 })[e.key] : undefined;
    if (step === undefined || !(e.target instanceof Element) || !e.target.matches(".ptab")) return;
    e.preventDefault();
    // The index is always in range; `??` only narrows the indexed type.
    const next = TABS[(TABS.indexOf(ui.panelTab) + step + TABS.length) % TABS.length] ?? ui.panelTab;
    showTab(s.id, next);
    document.getElementById(tabId(next))?.focus();
  };
  return h(
    "nav",
    { class: "ptabs" },
    h("div", { class: "ptablist", role: "tablist", "aria-label": TEXT.work.tabs, onkeydown: arrows }, tab("status", TEXT.work.tab), tab("conversation", [TEXT.work.conversation, replies === null ? null : h("em", { class: "num" }, replies)])),
    source,
  );
}

/** Opens a session's panel on its conversation: what it did, an ended session's too. @param {string} sid */
export function openConversation(sid) {
  openSession(sid);
  showTab(sid, "conversation");
}

/** Redraws the session panel now, if it still shows this session. @param {string} sid */
function redrawPanel(sid) {
  if (ui.panelSession === sid && dialog("session").open) openSession(sid);
}
dialog("session").addEventListener("close", closeFind);
/** The session the open panel shows when the keys are its own: a tab shown, no part unfolded and no window over it (a zoomed picture keeps the browser's keys). */
const panelKeys = () => (dialog("session").open && !ui.panelPart && !document.querySelector("dialog[open]:not(#session)") ? ui.panelSession : null);
// Ctrl+F (⌘F) in the panel finds in its conversation, not in the page behind it.
document.addEventListener("keydown", (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== "f") return;
  const sid = panelKeys();
  if (!sid) return;
  e.preventDefault();
  findIn(sid);
});
// 1-9 on the Status tab pick an option of its first question, as they do typed in its box in the conversation.
document.addEventListener("keydown", (e) => {
  if (!/^[1-9]$/.test(e.key) || e.ctrlKey || e.metaKey || e.altKey || ui.panelTab !== "status" || inTextField(document.activeElement)) return;
  const s = S(panelKeys() ?? "");
  if (s && pickOnStatus(s, Number(e.key))) e.preventDefault();
});
// A hidden tab hides the confirmation too: shown again, its Run would already be live.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden || !ui.confirmShell) return;
  ui.confirmShell = null;
  if (ui.panelSession) redrawPanel(ui.panelSession);
});

/**
 * The session panel: its head and its tabs, its chips (and the part one of them unfolds), then the tab
 * shown, Status or the conversation, with the box to write to it on the bottom edge.
 * @param {string} sid
 */
export function openSession(sid) {
  const d = dialog("session");
  const s = S(sid);
  if (!s) return;
  if (ui.panelSession !== sid) {
    ui.panelSession = sid;
    ui.panelPart = null;
    ui.panelTab = "status";
    ui.panelAsk = null;
    ui.confirmShell = null;
    closeFind();
  }
  // Every opening of the panel starts on Status, as opening another session does.
  if (!d.open) ui.panelTab = "status";
  // A confirmation out of sight goes: shown again, its Run would already be live.
  if (!d.open || !onConversation()) ui.confirmShell = null;
  const m = metricsOf(sid);
  const part = ui.panelPart ?? ui.panelTab;
  const conversation = onConversation();
  const status = sessionStatus(s);
  const before = d.querySelector(".session-body");
  const fetched = ui.conversations.has(sid) ? "yes" : "no";
  // Opening a session, or its conversation arriving, starts at the latest message.
  const fresh = !d.open || !(before instanceof HTMLElement) || before.dataset.session !== sid || before.dataset.fetched !== fetched;
  const samePart = !fresh && before instanceof HTMLElement && before.dataset.part === part;
  // Followed by follow.js from where the scroll rests, so a jump to a match is not pulled back to the end.
  const fromEnd = before ? Math.max(0, distanceToEnd(before)) : 0;
  const atBottom = !before || (ui.panelStick && fromEnd < NEAR_END);
  const scrolled = before?.scrollTop ?? 0;
  const chipsLeft = before?.querySelector(".pchips")?.scrollLeft ?? 0;
  const arrivalKey = ui.panelArrival === null ? null : `ask-${ui.panelArrival}`;
  const arrivedBefore = d.open && arrivalKey !== null && !!d.querySelector(`[data-key="${CSS.escape(arrivalKey)}"]`);
  const body = h(
    "div",
    { class: "dbody session-body", id: TAB_PANEL, role: ui.panelPart ? null : "tabpanel", "aria-labelledby": ui.panelPart ? null : tabId(ui.panelTab), "data-key": `body-${sid}`, "data-part": part, "data-session": sid, "data-fetched": fetched },
    panelChips(s, m),
    // An open part takes the tab's place; its chip, a tab, or the way back, closes it.
    ui.panelPart
      ? h("div", { class: "ppart" }, h("button", { class: "linkish back", onclick: () => ((ui.panelPart = null), openSession(sid)) }, TEXT.backTo(ui.panelTab)), panelPart(s, m, d))
      : conversation
        ? chat(s)
        : [statusTab(s, status, ui.conversations.get(sid), { toConversation: () => showTab(sid, "conversation"), openSession, openConversation }), footer(s, false)],
  );
  patch(
    d,
    dialogHead(
      d,
      where(s, s.provider),
      sessionName(s),
      s.lastMessage && (isLive(s) || s.endedAsking) ? h("button", { class: "secondary", title: TEXT.markUnreadHint, "aria-label": TEXT.markUnread, onclick: () => markUnread(s) }, icon("unread"), h("span", { class: "lbl" }, TEXT.markUnread)) : null,
      ui.panelPart ? null : h("button", { class: "secondary find-open", title: TEXT.find.open, "aria-label": TEXT.find.open, "aria-pressed": String(find.open), onclick: () => (find.open ? (closeFind(), redrawPanel(sid)) : findIn(sid)) }, icon("search")),
      goLink(s, "primary", icon("go"), h("span", { class: "lbl" }, TEXT.goTo)),
    ),
    panelTabs(s, boardLine(status)),
    find.open && conversation ? findBar(sid, () => redrawPanel(sid)) : null,
    body,
    toEndButton(),
  );
  // The conversation reads bottom up: it opens at the latest message and follows new ones, unless
  // the developer scrolled up to read. A part that just unfolded is shown from its top.
  // `body` is not on the page when `patch` kept the one already shown.
  fitNewBoxes(d);
  // A question that arrives while the panel is open comes in softly, at the conversation's foot or in Needs you; the focus stays where it is.
  if (arrivalKey !== null) {
    const ask = d.querySelector(`[data-key="${CSS.escape(arrivalKey)}"]`);
    if (d.open && ask instanceof HTMLElement && !arrivedBefore) arrive(ask);
    ui.panelArrival = null;
  }
  const shownBody = d.querySelector(".session-body");
  if (samePart && shownBody) shownBody.scrollTop = scrolled;
  else if (!conversation && shownBody) shownBody.scrollTop = 0; // the kept body would keep the conversation's offset
  // The chip row scrolls sideways on a phone: a tap on a chip keeps it where it was.
  const chips = shownBody?.querySelector(".pchips");
  if (chips && !fresh) chips.scrollLeft = chipsLeft;
  if (conversation && (!samePart || atBottom || ui.panelToEnd)) {
    ui.panelToEnd = false;
    ui.panelStick = true;
    // After layout, on whichever body is shown then: opening draws the panel twice in one go.
    requestAnimationFrame(() => {
      const shown = d.querySelector(".session-body");
      // An open confirmation keeps its distance from the end: its foot, Run included, must not move under the pointer.
      if (shown) shown.scrollTop = shown.scrollHeight - shown.clientHeight - (ui.confirmShell ? fromEnd : 0);
    });
  }
  if (!d.open) {
    ui.panelHeard = null;
    d.showModal();
    renderPanel();
  }
  followPanel();
  paintFind();
  // A part drawn in the conversation's place has no status line of its own, and the way back draws it again: a
  // change within the window, which onWindowChange does not see.
  renderStatusOver();
}

/**
 * What a session has said and whether it works, and what the desk sent it that waits in its inbox (changed
 * on another device, its text is new): when it changes, its conversation is fetched again. @param {Session} s
 */
const heard = (s) => JSON.stringify([s.state, s.lastMessage?.at ?? "", s.messageCount ?? 0, data.undelivered.filter((u) => u.sessionId === s.id).map((u) => [u.messageId, u.editedAt])]);

/**
 * Marks a session read where a tab shown draws it (its panel, a card's detail), once up to readUpTo and only past
 * the last mark: views drawn together post once, and a failed mark is not posted again at every draw.
 * @param {Session} s
 */
export function markRead(s) {
  const at = readUpTo(s);
  const last = ui.readFor.get(s.id);
  if (at === null || document.hidden || at === last) return;
  ui.readFor.set(s.id, at);
  run(post(`/api/sessions/${encodeURIComponent(s.id)}/read`));
}

/** Redraws the open session panel with the latest data, keeping the box being typed in. */
export function renderPanel() {
  const d = dialog("session");
  const s = d.open && ui.panelSession ? S(ui.panelSession) : undefined;
  if (!s) return;
  markRead(s);
  if (ui.panelHeard !== heard(s)) {
    ui.panelHeard = heard(s);
    const sid = s.id;
    loadConversation(sid, (fresh) => {
      // The device's saved copy answered for a computer too slow: asked again in a moment, not at the session's next change.
      if (!fresh) setTimeout(() => ui.panelSession === sid && ((ui.panelHeard = null), renderPanel()), CONVERSATION_RETRY_MS);
    });
  }
  const shows = panelShows(s);
  if (shows === ui.panelDrawn) return;
  // Redrawing under a finger stops its scroll and jumps the content; wait until it rests.
  const resting = Date.now() - ui.panelTouchedAt;
  if (resting < PANEL_REST_MS) {
    clearTimeout(ui.panelLater);
    ui.panelLater = setTimeout(renderPanel, PANEL_REST_MS - resting);
    return;
  }
  ui.panelDrawn = shows;
  openSession(s.id);
}
const PANEL_REST_MS = 1200;
const CONVERSATION_RETRY_MS = 3000;

/** Everything the session panel shows, to redraw it only when some of it changed. @param {Session} s */
function panelShows(s) {
  const mine = (/** @type {{ sessionId: string }} */ x) => x.sessionId === s.id;
  return JSON.stringify([
    s,
    metricsOf(s.id),
    data.agents.filter(mine),
    asksOf(s.id),
    data.listening.includes(s.id),
    data.checking.includes(s.id),
    data.gone.includes(s.id),
    data.services.filter(mine),
    data.results.filter(mine).map((r) => r.id),
    projectOf(s),
    ui.conversations.get(s.id)?.length,
    [...ui.askFolded],
    ui.conversations.get(s.id)?.at(-1)?.id, // at the store's cap a new message drops the oldest: the length stays
    statusTabShows(s), // the Status tab: the board, the sessions its cards name, the session's reviews
    [...ui.draftImages, ...ui.uploading, ...ui.sending], // the box below: images attached, a message on its way
    ui.deletedImages.size, // attached images the desk answered it does not have, drawn as placeholders
    [...ui.outbox.values()].filter((o) => o.sid === s.id).map((o) => [o.id, o.state, o.error, o.held]),
    statusShows(), // the status line: the desk out of reach, Reconnect, a failure said there
    [...ui.stepsOpen],
    [...ui.contextOpen],
    shownReplies(), // the chips above the box
    shownMic(), // the mic in it
    sentShows(s.id), // the ticks of what the desk sent, a copy said in place, a correction above the box
    Math.floor(Date.now() / 60_000), // times shown as "for 5 min"
  ]);
}

/**
 * The session's conversation as a chat, newest at the bottom, with the answer box under it: the
 * open question with its options, or a reply to a waiting session. What the developer wrote while
 * it worked is marked.
 * @param {Session} s
 */
export function chat(s) {
  const fetched = ui.conversations.get(s.id);
  const list = fetched && fetched.length ? fetched : s.lastMessage ? [{ id: "last", sessionId: s.id, from: /** @type {const} */ ("session"), text: s.lastMessage.text, at: s.lastMessage.at }] : [];
  const whileWorking = sentWhileWorking(list, s.sentWhileWorking ?? []);
  // Everything the session asks, one item at a time, oldest first.
  const items = itemsOf(asksOf(s.id));
  const at = Math.max(0, items.findIndex((it) => it.key === ui.panelAsk));
  const asking = items[at];
  const folded = !!asking && ui.askFolded.has(asking.key);
  const lead = asking?.open[0];
  // Until the conversation arrives, the shape of what comes before the latest message, which is known.
  const loading = !fetched ? [h("div", { class: "skel skel-msg mine", "aria-hidden": "true" }), h("div", { class: "skel skel-msg", "aria-hidden": "true" })] : null;
  return [
    h(
      "div",
      { class: "conversation chat", "aria-busy": !fetched },
      loading,
      list.length ? runnableShell(s, conversationView(list, whileWorking), () => redrawPanel(s.id)) : fetched && !outgoingView(s.id).length ? h("div", { class: "faint" }, TEXT.conversation.none) : null,
      outgoingView(s.id),
      workingNow(s, list),
    ),
    footer(
      s,
      !!asking,
      asking && lead
        ? h(
            "div",
            {
              class: `panel-question${folded ? " folded" : ""}`,
              "data-key": `ask-${asking.key}`,
              // Folded, the whole line unfolds it, as its chevron does.
              onclick: folded ? () => foldAsk(asking.key, false) : undefined,
            },
            h(
              "div",
              { class: "meta" },
              badge(kindOf(lead)),
              folded
                ? h("span", { class: "pq-peek" }, firstLine(lead.text))
                : [
                    items.length > 1
                      ? [
                          h("span", { class: "faint num" }, TEXT.conversation.askOf(at + 1, items.length)),
                          h("button", { class: "linkish", onclick: () => ((ui.panelAsk = items[(at + 1) % items.length]?.key ?? null), openSession(s.id)) }, TEXT.next),
                        ]
                      : null,
                    h("span", { class: "spacer" }),
                    h("button", { class: "linkish", onclick: () => answerOnDesk(s.id, asking.key) }, TEXT.conversation.openQuestion),
                  ],
              h(
                "button",
                {
                  class: "pq-fold",
                  type: "button",
                  "aria-expanded": String(!folded),
                  "aria-label": folded ? TEXT.conversation.unfoldAsk : TEXT.conversation.foldAsk,
                  title: folded ? TEXT.conversation.unfoldAsk : TEXT.conversation.foldAsk,
                  onclick: (/** @type {Event} */ e) => (e.stopPropagation(), foldAsk(asking.key, !folded)),
                },
                icon("chev"),
              ),
            ),
            // Kept while folded, so its height can ease to nothing; inert, its buttons take no focus.
            h("div", { class: "pq-body", inert: folded }, h("div", {}, askBody(asking, { panel: true, shown: list.map((m) => m.text) }))),
          )
        : null,
    ),
  ];
}

/**
 * The panel's foot: the status line, then the box to write to the session. While it asks, the
 * conversation's foot holds the question instead (`asked`); Status keeps the box, the questions being
 * under Needs you with boxes of their own.
 * @param {Session} s @param {boolean} asking @param {Child} [asked]
 */
function footer(s, asking, asked = null) {
  // At work, a session whose adapter delivers mid-turn gets the message at its next step.
  const working = midTurn(s);
  const canReply = !asking && ((s.state === "waiting" && data.listening.includes(s.id)) || working);
  return h(
    "div",
    { class: "chat-footer", "data-status-line": "" },
    // The window covers the strip that says it elsewhere.
    statusLine("panel-status"),
    asking
      ? asked
      : // One box whatever the session does, inert while it cannot take a message: the panel's foot never jumps.
        replyBox(`message-${s.id}`, [], s.id, {
          placeholder: canReply ? (working ? TEXT.workingPlaceholder : undefined) : s.state === "working" ? TEXT.workingNoMessages : TEXT.notListeningShort,
          hint: working ? TEXT.sendHintWorking : undefined,
          off: canReply ? null : s.state === "working" ? TEXT.conversation.working : TEXT.notListening,
        }),
  );
}

/** Folds the panel's question to one line, or unfolds it; it stays open on the desk and in the terminal. @param {string} key @param {boolean} fold */
function foldAsk(key, fold) {
  if (fold) ui.askFolded.add(key);
  else ui.askFolded.delete(key);
  renderPanel();
}

/**
 * The work in progress, last in the conversation: how long the turn has run since the developer's
 * last message, what it does now and its agents that have not finished, so a session at work (or
 * whose agents still run after its turn) never looks finished.
 * @param {Session} s @param {{ from: string, at: string }[]} list
 */
function workingNow(s, list) {
  const agents = agentsLeft(s.id);
  const turn = turnNow(s, list);
  if (!turn && !agentsAtWork(s.id)) return null;
  return h(
    "div",
    { class: "msg from-session working-now" },
    turn ?? h("div", { class: "msg-meta" }, h("span", { class: "live" }, dot("working")), " ", TEXT.conversation.agentsAtWork(agents.length), quietNote(s)),
    agents.length
      ? h(
          "details",
          { class: "agents-fold", open: ui.agentsOpen.has(s.id) },
          // Kept on the click itself: a redraw between the click and its toggle event would fold it again.
          h(
            "summary",
            { onclick: () => (ui.agentsOpen.has(s.id) ? ui.agentsOpen.delete(s.id) : ui.agentsOpen.add(s.id)) },
            TEXT.conversation.agentsLeft(agents.length, agents.filter((a) => a.state === "failed").length),
          ),
          agentRows(agents),
        )
      : null,
  );
}

/** Back to the list with the session new again: left open, the panel or a card's detail showing it would mark it read at once. @param {Session} s */
function markUnread(s) {
  dialog("session").close();
  page.closeCardOf(s.id);
  ui.readFor.delete(s.id);
  run(post(`/api/sessions/${encodeURIComponent(s.id)}/unread`));
}

/** Closes the session panel and shows the item large on the desk. @param {string} sid @param {string} key */
function answerOnDesk(sid, key) {
  goToQuestion(sid, key);
  showNeedsYou();
}

/** Everything else, rarely needed: terminal keys, worktrees, details. @param {Session} s @param {Metrics | undefined} m */
function morePart(s, m) {
  const p = projectOf(s);
  return [
    controlSection(s, m, () => redrawPanel(s.id)),
    p ? h("div", { class: "rsec" }, h("h4", {}, TEXT.worktrees.title), h("button", { class: "linkish", onclick: () => openProject(p.id) }, TEXT.worktreeLine(p.worktrees.length, gb(p.totalBytes), mergedOf(p).length))) : null,
    h(
      "div",
      { class: "rsec" },
      h("h4", {}, TEXT.details),
      sessionDetails(s, m),
      h("div", { class: "faint mono" }, [s.project.worktree ?? s.project.dir, s.terminal && (TERMINAL_NAMES[s.terminal] ?? s.terminal), TEXT.running(ago(s.startedAt))].filter(Boolean).join(" · ")),
    ),
  ];
}
