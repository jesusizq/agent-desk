// @ts-check
// The desk: the inbox, the sessions and what to review, side by side, or one per tab on a phone.
import { h, icon } from "./dom.js";
import { TEXT } from "./text.js";
import { agentAge, agentDot, agentGist, agentQuiet, failedInARow, failedUnseen, failing, inTrouble, sessionAgents, sessionDot, sessionQuiet, spoken, stuckNote, troubleText } from "./agents.js";
import { answersNow, askBody, decisionOf } from "./answer.js";
import { forgetButton } from "./control.js";
import { ago, firstLine, headline, heat, hm, stamp } from "./format.js";
import { markCuts, ONE_COLUMN, revealNext } from "./layout.js";
import { badge, bar, beacon, dot, emptyState, goLink, kindOf, localLink, planGauge, projectMark, suggestionChip, tagIcon, where } from "./pieces.js";
import { LOCAL_ORIGIN } from "./input-rules.js";
import { latestRoundAt } from "./review-rules.js";
import { markResultsSeen, openResult } from "./result.js";
import { openReview, reviewCardLine, reviewTile } from "./review.js";
import { imageUrl, post, run } from "./server.js";
import { baseBranchOf } from "./projects.js";
import { openSession } from "./session.js";
import { answeredNow, asksOf, compactingNow, data, endedUnseen, inbox, inProject, isLive, isNew, itemKey, itemOf, label, metricsOf, onDesk, openReviews, page, projectColor, reviewSource, S, sessionName, toReview, ui, unread } from "./state.js";

/** @typedef {import("../core/protocol.ts").Session} Session */
/** @typedef {import("../core/protocol.ts").Question} Question */
/** @typedef {import("../core/protocol.ts").Agent} Agent */
/** @typedef {import("../core/protocol.ts").Result} Result */
/** @typedef {import("../core/protocol.ts").Review} Review */
/** @typedef {import("../core/protocol.ts").Metrics} Metrics */
/** @typedef {import("./state.js").Item} Item */
/** @typedef {import("./dom.js").Child} Child */
/** @typedef {import("./state.js").DotState} DotState */

const LEGEND = /** @type {const} */ (["needs", "working", "waiting", "blocked", "idle", "failed", "done"]);

/**
 * A column: its head, its body and its foot. Head and foot glide when the board changes shape (motion.js).
 * @param {keyof typeof TEXT.cols} key @param {number | null} count @param {Child} body
 * @param {{ foot?: Child, quiet?: boolean, aside?: Child, list?: boolean, headless?: boolean }} [more] `list`: the body's own children are cards that move (motion.js)
 */
function column(key, count, body, { foot, quiet, aside, list, headless } = {}) {
  return h(
    "section",
    { class: `col col-${key}`, "data-key": `col-${key}`, "aria-label": TEXT.cols[key] },
    headless ? null : h("div", { class: "col-head", "data-glide": true }, TEXT.cols[key], count !== null ? h("span", { class: `count${quiet ? " quiet" : ""}` }, count) : null, aside ? h("span", { class: "head-aside" }, aside) : null),
    h("div", { class: "col-body", "data-scroll": `col-${key}`, "data-list": list }, body),
    foot ? h("div", { class: "col-foot", "data-glide": true }, foot) : null,
  );
}

// The oldest wait is the next thing to do: shown large, with what it takes to answer it.
/** @param {Item} item */
function nextCard(item) {
  const lead = item.open[0] ?? item.questions[0];
  if (!lead) return null;
  const s = S(lead.sessionId);
  const canAnswer = answersNow(lead) !== null;
  const meta = h("div", { class: "meta" }, h("span", { class: `qkind k-${kindOf(lead)}` }, TEXT.kinds[kindOf(lead)]), where(s), h("span", { class: `age${heat(lead.askedAt)}`, title: TEXT.askedAt(hm(lead.askedAt)) }, ago(lead.askedAt)));
  // An item shares its row's `data-flip`: picked or next in line, the row grows into this card.
  const card = { "aria-label": TEXT.next, "data-key": `next-${item.key}`, "data-flip": `q-${item.key}` };
  if (!item.open.length) return h("article", { ...card, class: "next resolved" }, meta, askBody(item));
  return h(
    "article",
    { ...card, class: `next${heat(lead.askedAt)}` },
    meta,
    askBody(item),
    h(
      "div",
      { class: "actions" },
      goLink(s, "linkish go-link", icon("go"), TEXT.goTo, canAnswer ? null : h("kbd", {}, "⏎")),
      h("span", { class: "spacer" }),
      h("button", { class: "linkish faint", title: TEXT.dismissTitle, onclick: (/** @type {Event} */ e) => run(Promise.all(item.open.map((q) => post(`/api/questions/${q.id}/dismiss`))), undefined, /** @type {Element} */ (e.currentTarget)) }, TEXT.dismiss),
    ),
  );
}

/**
 * A row of the inbox: a mark, one line saying what it is, where it comes from, and how long it has
 * waited. @param {{ mark: Child, line: Child, meta: string, when: Child, open: () => void, go?: Child, end?: Child, key: string, flip?: string }} row
 */
function inboxRow({ mark, line, meta, when, open, go, end, key, flip }) {
  return h(
    "div",
    {
      class: "qrow",
      "data-key": `row-${key}`,
      "data-flip": flip,
      role: "button",
      tabindex: "0",
      onclick: open,
      onkeydown: (e) => {
        if (/** @type {KeyboardEvent} */ (e).key === "Enter") {
          e.stopPropagation();
          open();
        }
      },
    },
    mark,
    h("span", { class: "qbody" }, h("span", { class: "qt" }, line), h("span", { class: "qs" }, meta)),
    h("span", { class: "qwhen" }, when),
    go ?? null,
    end ?? null,
  );
}

/** @param {Item} item */
function questionRow(item) {
  const q = item.open[0] ?? item.questions[0];
  if (!q) return null;
  const s = S(q.sessionId);
  const group = item.questions.length > 1;
  return inboxRow({
    key: item.key,
    flip: `q-${item.key}`,
    mark: beacon(q.askedAt),
    line: [q.kind !== "question" ? [badge(kindOf(q)), " "] : null, h("b", {}, group ? item.open.map((x) => headline(x.text)).join(" · ") : headline(q.text))],
    meta: [label(s), group ? TEXT.group.row(item.questions.length, item.questions.length - item.open.length) : q.options.length && !decisionOf(q) ? TEXT.nOptions(q.options.length) : ""].filter(Boolean).join(" · "),
    when: h("span", { class: `age${heat(q.askedAt)}`, title: TEXT.askedAt(hm(q.askedAt)) }, ago(q.askedAt)),
    go: goLink(s, "row-go", icon("go"), TEXT.go),
    open: () => {
      ui.sel = item.key;
      page.renderView();
      revealNext();
    },
  });
}

/** A review round published and not opened yet: opening it moves it to To review alone, at the developer's pace. @param {Review} r */
function reviewRow(r) {
  const at = latestRoundAt(r);
  const open = () => openReview(r.id);
  return inboxRow({
    key: `rv-${r.id}`,
    mark: beacon(at),
    line: [badge("review"), " ", h("b", {}, r.title)],
    meta: [reviewSource(r), r.rounds.length > 1 ? TEXT.review.round(r.rounds.length) : ""].filter(Boolean).join(" · "),
    when: h("span", { class: `age${heat(at)}`, title: stamp(at) }, ago(at)),
    go: h("button", { class: "row-go rv-open", onclick: (/** @type {Event} */ e) => (e.stopPropagation(), open()) }, TEXT.review.open),
    open,
  });
}

/** A failure not looked at yet: opening it, or its ×, moves it to the history. @param {Result} r */
function failureRow(r) {
  return inboxRow({
    key: `r-${r.id}`,
    mark: dot("failed"),
    line: [badge("failed"), " ", r.title],
    meta: [label(S(r.sessionId)), r.summary ? firstLine(r.summary) : ""].filter(Boolean).join(" · "),
    when: h("span", { class: "age quiet", title: stamp(r.at) }, ago(r.at)),
    open: () => openResult(r),
    end: dismissButton(r),
  });
}

/** The item whose last question was just answered from the desk, while its card still says so. */
function resolvedItem() {
  const q = data.questions.find((x) => itemKey(x) === ui.sel && x.status !== "open" && answeredNow(x));
  return q ? itemOf(q) : undefined;
}

/**
 * The inbox: the selected item large, with what it takes to answer it, then the rest in order. On a
 * quiet desk, one line that says so.
 * @param {ReturnType<typeof inbox>} box @param {Item | undefined} resolved @param {boolean} quiet
 */
function inboxColumn({ items, reviews, failures, count }, resolved, quiet) {
  if (quiet) {
    ui.sel = null;
    return column("needs", null, allClearLine(), { list: true, headless: true });
  }
  const selected = items.find((it) => it.key === ui.sel) ?? resolved ?? items[0];
  ui.sel = selected?.key ?? null;
  const rows = [...items.filter((it) => it !== selected).map(questionRow), ...reviews.map(reviewRow), ...failures.map(failureRow)];
  const reviewEmpty = !data.results.some((r) => inProject(r.sessionId) && isNew(r));
  // Earlier results are offered once, by To review.
  const clear = emptyState("allclear", TEXT.allClear(reviewEmpty, openReviews().length), { mark: dot("done") });
  return column("needs", count || null, count || resolved ? [selected ? nextCard(selected) : null, rows] : clear, {
    aside: items.length > 1 ? h("span", { class: "keys-only faint" }, TEXT.keysHint) : null,
    list: true,
  });
}

/** Nothing needs the developer: one line that says so. */
function allClearLine() {
  return h(
    "div",
    { class: "all-clear", role: "status", "data-key": "clear-line" },
    dot("done"),
    h("b", {}, TEXT.quiet.clear),
    h("span", { class: "clear-rest" }, TEXT.quiet.rest(!toReview().length, openReviews().length)),
  );
}

function showEarlierResults() {
  ui.view = "history";
  ui.hfilter = "result";
  page.render();
}

/** A result not seen yet as a tile: its first picture and its title; × marks it seen without opening it. @param {Result} r */
function resultTile(r) {
  const first = r.images[0];
  const s = S(r.sessionId);
  return h(
    "div",
    { class: "rtile-wrap", "data-key": `r-${r.id}` },
    h(
      "button",
      { class: "rtile", onclick: () => openResult(r), title: `${r.title}\n${label(s)} · ${stamp(r.at)}` },
      first ? h("img", { src: imageUrl(first.id), alt: "" }) : h("span", { class: "ph" }, dot("done"), r.summary ? h("span", {}, firstLine(r.summary)) : null),
      h("span", { class: "rt" }, r.title),
      // Where it comes from, as on every other card, unless one project is already picked.
      h("span", { class: "rm" }, ui.project === null && s ? projectMark(s.project.name) : null, h("span", { class: "num" }, stamp(r.at))),
    ),
    dismissButton(r),
  );
}

/** The × that marks a result seen without opening it, beside what opens it (style.css shows it on hover, always on touch). @param {Result} r */
function dismissButton(r) {
  const label = TEXT.dismissResult;
  return h("button", { class: "rdismiss icon-btn", "aria-label": label, title: label, onclick: (/** @type {Event} */ e) => (e.stopPropagation(), run(markResultsSeen([r]), undefined, e.currentTarget instanceof Element ? e.currentTarget.closest(".rtile-wrap") : null)) }, icon("x"));
}

/**
 * The reviews sessions published, at the developer's pace, then finished work not looked at yet;
 * failures wait in the inbox instead, and what was seen is in History.
 */
function reviewColumn() {
  const list = toReview();
  const reviews = openReviews();
  const earlier = h("button", { class: "linkish", onclick: showEarlierResults }, TEXT.seeHistory);
  if (!list.length && !reviews.length) return column("review", null, emptyState("no-results", TEXT.emptyResults, { action: earlier }), { quiet: true });
  const results = list.length ? h("div", { class: "rtiles", "data-list": true, "data-key": "results" }, list.map(resultTile)) : null;
  // On a phone the strip leaves what is new to this tab, which marks seen what it lists: not failures, not other projects.
  const aside = list.length && ONE_COLUMN.matches ? h("button", { class: "linkish", onclick: (/** @type {Event} */ e) => run(markResultsSeen(list), undefined, e.currentTarget instanceof Element ? e.currentTarget.closest(".col-head") : null) }, TEXT.markSeen) : null;
  if (!reviews.length) return column("review", list.length, results, { quiet: true, aside });
  return column(
    "review",
    list.length + reviews.length,
    h(
      "div",
      { class: "rv-list", "data-key": "reviews" },
      h("div", { class: "rv-group" }, TEXT.review.group),
      h("div", { class: "rv-tiles", "data-list": true }, reviews.map(reviewTile)),
      results ? [h("div", { class: "rv-group" }, TEXT.review.results), results] : h("div", { class: "rv-earlier" }, earlier),
    ),
    { aside },
  );
}

/** @param {Session} s */
const sessionWeight = (s) =>
  asksOf(s.id).length * 10 +
  (endedUnseen(s) ? 10 : 0) +
  sessionAgents(s.id).filter(inTrouble).length +
  (sessionQuiet(s) || failing(s) || s.checkReopened ? 1 : 0);

/**
 * One row per session: its state, name, context and age, then only what matters about it — what it
 * asks, which of its agents fail or have gone quiet — or else what it does now; its agents counted.
 * Rich, when the sessions have the room (a quiet desk, a phone's Sessions tab): what it does now,
 * then each agent on its row with its state, and its context, plan, live previews, model and branch.
 * The account's plan windows stand once in the column's head, over the rich cards. @param {Session} s @param {boolean} rich
 */
function sessionCard(s, rich) {
  const as = sessionAgents(s.id);
  const asks = asksOf(s.id).sort((a, b) => a.askedAt.localeCompare(b.askedAt));
  const asking = asks[0];
  const m = metricsOf(s.id);
  const ctx = m?.contextPercent;
  const working = as.filter((a) => a.state === "working").length;
  const done = as.filter((a) => a.state === "done").length;
  const compacting = compactingNow(s);
  const since = compacting ? compacting.since : s.state === "working" ? (s.activityAt ?? s.updatedAt) : (s.lastMessage?.at ?? s.updatedAt);
  /** @type {HTMLElement[]} */
  const matters = [];
  if (asking) {
    matters.push(
      h(
        "div",
        { class: "s-ask" },
        h("span", { class: "s-ask-t" }, h("span", { class: "s-label" }, asking.kind === "permission" ? TEXT.sessionLine.permission : TEXT.sessionLine.asks), " ", asking.kind === "permission" ? h("code", {}, asking.text) : headline(asking.text)),
        asks.length > 1 ? h("span", { class: "s-ask-more" }, TEXT.sessionLine.moreAsks(asks.length - 1)) : null,
      ),
    );
  }
  /** One line of trouble: red only for a failed agent, amber for one that may be stuck. @param {DotState} st @param {string} what @param {string} [tip] */
  const troubleLine = (st, what, tip) => h("div", { class: `s-bad${st === "failed" ? "" : " s-warn"}`, title: tip }, dot(st), h("span", {}, what));
  if (s.state !== "ended" && !isLive(s)) matters.push(troubleLine("idle", TEXT.goneAsking));
  /** Calls failing in a row warn; the call itself stays in the session's panel, never on a card. @param {Agent | Session} x @param {string} who */
  const failLine = (x, who) => troubleLine("idle", [who, TEXT.failingCalls(failedInARow(x))].filter(Boolean).join(" · "));
  // A rich card says each agent's trouble on the agent's own row, once.
  const listed = rich ? [] : as;
  for (const a of listed.filter((a) => failedUnseen(a) || a.state === "blocked")) matters.push(troubleLine(a.state, `${a.goal ?? a.name} · ${troubleText(a, true)}`));
  if (failing(s)) matters.push(failLine(s, ""));
  // A check sent the turn back to work: not a turn like any other, nor one that has ended.
  if (s.checkReopened && isLive(s)) matters.push(troubleLine("idle", [TEXT.checkReopened(s.checkReopened.times), firstLine(s.checkReopened.reason)].filter(Boolean).join(" · "), s.checkReopened.reason));
  for (const a of listed.filter(failing)) matters.push(failLine(a, a.goal ?? a.name));
  const quiet = sessionQuiet(s);
  if (quiet) matters.push(troubleLine("idle", TEXT.quietFor(quiet)));
  else for (const a of listed.filter(agentQuiet)) matters.push(troubleLine("idle", `${a.goal ?? a.name} · ${TEXT.quietFor(agentQuiet(a))}`));
  const shown = matters.slice(0, 3);
  const open = () => openSession(s.id);
  return h(
    "div",
    {
      class: `scard${rich ? " rich" : ""}${asking ? " needs" : ""}`,
      role: "button",
      tabindex: "0",
      onclick: open,
      onkeydown: (e) => {
        if (/** @type {KeyboardEvent} */ (e).key === "Enter") open();
      },
      "data-key": `s-${s.id}`,
    },
    h(
      "div",
      { class: "s-l1" },
      asking ? dot("needs") : compacting || s.state === "working" || working ? sessionDot(s) : dot("done"),
      // The project names the session only while every project is shown; its colour stays.
      h("span", { class: "sname", title: label(s) }, ui.project === null ? [projectMark(s.project.name, "pname sproj"), h("span", { class: "sep" }, "›")] : tagIcon(projectColor(s.project.name)), h("b", {}, sessionName(s))),
      h("span", { class: "s-meta num" }, [ctx !== undefined ? `${Math.round(ctx)}%` : "", ago(since)].filter(Boolean).join(" · ")),
    ),
    shown,
    shown.length && !rich ? null : quietLine(s),
    openReviews().filter((r) => r.sessionId === s.id).map(reviewCardLine),
    matters.length > shown.length ? h("div", { class: "s-more" }, TEXT.sessionLine.more(matters.length - shown.length)) : null,
    rich ? agentLines(as) : working || done ? h("div", { class: "s-l3" }, TEXT.sessionLine.agents(working, done)) : null,
    rich ? workLine(s, m) : suggestionChip(s, m),
    // Its own click: not the card's, which opens the session.
    isLive(s) ? null : h("div", { class: "s-actions", onclick: stopClick }, forgetButton(s, () => page.renderView(), "secondary")),
  );
}

/** @param {Event} e */
const stopClick = (e) => e.stopPropagation();

// A rich card's agent rows: the agents at work or in trouble; past them, one line counts the rest.
const AGENT_LINES = 4;
/** @param {Agent} a */
const atWork = (a) => a.state === "working" || a.state === "waiting";

/**
 * The agents that are live or need a look, trouble first, each on one row: its state, its goal, what
 * it was said to do or why it stopped (never a tool call), and for how long. Finished ones, and
 * failures their session has told of since, are only counted. @param {Agent[]} as
 */
function agentLines(as) {
  if (!as.length) return null;
  // sessionAgents puts failed, blocked and idle first; an agent that may be stuck comes right after them.
  const rank = (/** @type {Agent} */ a) => (failedUnseen(a) || a.state === "blocked" || a.state === "idle" ? 0 : stuckNote(a) ? 1 : 2);
  const told = as.filter((a) => a.state === "failed" && !failedUnseen(a)).length;
  const open = as.filter((a) => a.state !== "done" && (a.state !== "failed" || failedUnseen(a))).sort((a, b) => rank(a) - rank(b));
  const rows = open.slice(0, AGENT_LINES);
  const hidden = open.slice(AGENT_LINES);
  const done = as.length - open.length - told;
  const t = TEXT.sessionLine;
  const rest = [hidden.length ? (hidden.every(atWork) ? t.moreAtWork(hidden.length) : t.moreAgents(hidden.length)) : "", done ? t.agentsDone(done) : "", told ? t.agentsFailed(told) : ""].filter(Boolean).join(" · ");
  return h(
    "div",
    { class: "s-agents" },
    rows.map((a) => {
      const gist = agentGist(a);
      const stuck = stuckNote(a)?.text;
      return h(
        "div",
        { class: `s-agent${a.state === "failed" ? " failed" : ""}`, title: [a.goal ?? a.name, stuck, gist].filter(Boolean).join("\n") },
        agentDot(a, true),
        h("span", { class: "s-agent-t" }, h("b", {}, a.goal ?? a.name), stuck ? h("small", { class: "astuck" }, stuck) : null, gist ? h("small", {}, gist) : null),
        h("span", { class: "s-agent-at num" }, agentAge(a)),
      );
    }),
    rest ? h("div", { class: "s-more" }, rest) : null,
  );
}

/**
 * What a session runs on, in one wrapping line: its context (with the command it calls for), its live
 * previews, and its branch when it is not the project's own. Each part only when its provider reports
 * it; the plan windows are in the column's head, the model in the session panel.
 * @param {Session} s @param {Metrics | undefined} m
 */
function workLine(s, m) {
  const ctx = m?.contextPercent;
  const services = data.services.filter((v) => v.sessionId === s.id);
  const branch = m?.branch !== undefined && m.branch !== baseBranchOf(s) ? m.branch : undefined;
  const chip = suggestionChip(s, m);
  const parts = [
    ctx !== undefined || chip ? h("span", { class: "s-gauge" }, ctx !== undefined ? bar(ctx) : null, chip ?? TEXT.context(ctx ?? 0)) : null,
    // A preview opens in its own tab, not the session.
    ...services.map((v) => h("span", { class: "s-live", title: TEXT.svcSince(ago(v.startedAt)), onclick: stopClick }, h("span", { class: "up" }), localLink(v.url, `${v.name} ${v.url.replace(LOCAL_ORIGIN, "")}`))),
    branch ? h("span", { class: "s-where", title: branch }, branch) : null,
  ].filter(Boolean);
  return parts.length ? h("div", { class: "s-work" }, parts) : null;
}

/**
 * What a session is up to, in one quiet line: what it said that is new, that it waits for instructions,
 * or what it does now, in the session's words: a tool call stays in the session panel.
 * @param {Session} s
 */
function quietLine(s) {
  const compacting = compactingNow(s);
  if (compacting) return h("div", { class: "quiet-line num" }, TEXT.compactingFor(ago(compacting.since)));
  if (endedUnseen(s)) return h("div", { class: "quiet-line unread", title: s.lastMessage ? firstLine(s.lastMessage.text) : "" }, h("span", { class: "badge k-new" }, TEXT.endedAsking), s.lastMessage ? firstLine(s.lastMessage.text) : "");
  if (s.state === "waiting" && s.lastMessage && unread(s)) return h("div", { class: "quiet-line unread", title: firstLine(s.lastMessage.text) }, readBadge(s), firstLine(s.lastMessage.text));
  if (s.state === "waiting") return h("div", { class: "quiet-line" }, TEXT.waitingForYou(s.lastMessage ? ago(s.lastMessage.at) : ""));
  const now = spoken(s);
  if (now) return h("div", { class: "quiet-line", title: now }, TEXT.sessionLine.now, " ", now);
  return null;
}
/** "New message" until the developer opens the session, "Seen" after. @param {Session} s */
function readBadge(s) {
  if (!s.lastMessage) return null;
  return unread(s) ? h("span", { class: "badge k-new" }, TEXT.newBadge) : h("span", { class: "badge k-seen", title: s.readAt ? TEXT.seenAt(hm(s.readAt)) : "" }, TEXT.seenBadge);
}
/** @param {boolean} rich the cards have the room to show each session's work @param {boolean} quiet */
function sessionsColumn(rich, quiet) {
  const list = data.sessions.filter((s) => onDesk(s) && inProject(s.id)).sort((a, b) => sessionWeight(b) - sessionWeight(a));
  const legend = h("div", { class: "legend" }, LEGEND.map((st) => h("span", {}, dot(st), TEXT.state[st])));
  const working = list.filter((s) => s.state === "working").length;
  const agents = data.agents.filter((a) => a.state === "working" && list.some((s) => s.id === a.sessionId)).length;
  // Every session reports the same account's plan windows: the rich cards show them once, from the latest report.
  const plan = rich ? list.map((s) => metricsOf(s.id)).filter((m) => m?.planWindows?.length).sort((a, b) => (b?.at ?? "").localeCompare(a?.at ?? ""))[0]?.planWindows : undefined;
  const aside = [quiet && (working || agents) ? h("span", { class: "faint" }, TEXT.quiet.sessionsAside(working, agents)) : null, ...(plan ?? []).map((w) => planGauge(w, "s-gauge"))].filter(Boolean);
  return column("sessions", list.length, list.length ? h("div", { class: `slist${rich ? " rich" : ""}`, "data-list": true }, list.map((s) => sessionCard(s, rich))) : emptyState("no-sessions", TEXT.emptyRunning), {
    foot: legend,
    quiet: true,
    aside: aside.length ? aside : null,
  });
}

/**
 * The inbox on the left; the sessions and what to review on the right. While nothing needs the
 * developer, Needs you is one line and the sessions take the centre under it, To review the right
 * column whole; a question that arrives takes the top back, and that move is the signal. On a phone
 * one part at a time, chosen in the tab bar, its Sessions tab always with the room for rich cards.
 */
export function board() {
  const box = inbox();
  const resolved = resolvedItem();
  const quiet = !box.count && !resolved && !ONE_COLUMN.matches;
  const reviewEmpty = !toReview().length && !openReviews().length;
  return h(
    "main",
    { class: `board${quiet ? " quiet" : ""}${reviewEmpty ? " review-empty" : ""}`, "data-tab": ui.tab },
    inboxColumn(box, resolved, quiet),
    splitter(),
    sessionsColumn(quiet || ONE_COLUMN.matches, quiet),
    reviewColumn(),
  );
}
// The board's shape and its cards follow the window: crossing into one column, or out of it, redraws them,
// and every reply box (a panel's, the arrival bubble's): where its saved replies sit follows it too.
ONE_COLUMN.addEventListener("change", () => page.render({ instant: true }));

// The right column's width, set by dragging the line before it; kept in this browser.
const SIDE_KEY = "agent-desk:side-width";
const SIDE_MIN = 280;
/** The right column's width until one is dragged: style.css's clamp(360px, 30vw, 560px). */
const sideDefault = () => Math.round(Math.min(560, Math.max(360, document.documentElement.clientWidth * 0.3)));
const SIDE_STEP = 16;
/** @param {number | null} px */
function setSide(px) {
  if (px === null) {
    localStorage.removeItem(SIDE_KEY);
    document.documentElement.style.removeProperty("--side-w");
  } else {
    localStorage.setItem(SIDE_KEY, String(Math.round(px)));
    document.documentElement.style.setProperty("--side-w", `${Math.round(px)}px`);
  }
  markCuts();
}
const savedSide = Number(localStorage.getItem(SIDE_KEY));
if (savedSide) document.documentElement.style.setProperty("--side-w", `${Math.round(savedSide)}px`);

/** The line between the inbox and the right column: dragged, or moved with ← →, it resizes them. */
function splitter() {
  return h("div", {
    class: "split",
    title: TEXT.splitTitle,
    role: "separator",
    tabindex: "0",
    "aria-orientation": "vertical",
    "aria-label": TEXT.splitLabel,
    "aria-valuemin": SIDE_MIN,
    "aria-valuenow": Number(localStorage.getItem(SIDE_KEY)) || sideDefault(),
    onpointerdown: (e) => {
      const handle = e.currentTarget;
      const board = handle instanceof HTMLElement ? handle.parentElement : null;
      if (!(handle instanceof HTMLElement) || !board || !(e instanceof PointerEvent)) return;
      e.preventDefault();
      const right = board.getBoundingClientRect().right - parseFloat(getComputedStyle(board).paddingRight);
      const half = handle.offsetWidth / 2; // read once: a redraw during the drag must not shift the line
      const move = (/** @type {PointerEvent} */ m) => {
        setSide(Math.max(SIDE_MIN, right - m.clientX - half));
        handle.setAttribute("aria-valuenow", localStorage.getItem(SIDE_KEY) ?? "");
      };
      const up = () => {
        removeEventListener("pointermove", move);
        removeEventListener("pointerup", up);
        document.body.classList.remove("resizing");
      };
      addEventListener("pointermove", move);
      addEventListener("pointerup", up);
      document.body.classList.add("resizing");
    },
    onkeydown: (e) => {
      const step = e instanceof KeyboardEvent ? { ArrowLeft: SIDE_STEP, ArrowRight: -SIDE_STEP }[e.key] : undefined;
      const side = document.querySelector(".board > .col-sessions");
      if (!step || !side || !(e.currentTarget instanceof HTMLElement)) return;
      e.preventDefault();
      setSide(Math.max(SIDE_MIN, side.getBoundingClientRect().width + step));
      e.currentTarget.setAttribute("aria-valuenow", localStorage.getItem(SIDE_KEY) ?? "");
    },
    ondblclick: () => setSide(null),
  });
}

/** The desk's shape while the first data arrives. */
export function skeleton() {
  /** @param {string} key @param {number[]} heights */
  const col = (key, heights) =>
    h("section", { class: `col col-${key}` }, h("div", { class: "col-head" }, h("span", { class: "skel", style: "width:90px;height:14px" })), h("div", { class: "col-body" }, heights.map((px) => h("div", { class: "skel", style: `height:${px}px` }))));
  return h("main", { class: "board", "aria-busy": "true", "data-tab": ui.tab }, col("needs", [230, 54, 54]), col("sessions", [104, 132, 104]), col("review", [150]));
}
