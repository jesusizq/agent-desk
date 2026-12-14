// @ts-check
// What is new since the last fetch: questions, review rounds, failures and messages, told by sound, badges and notification.
import { TEXT } from "./text.js";
import { alertOn, chime, notify } from "./alerts.js";
import { panelShowsAsks, showQuestion } from "./layout.js";
import { openResult } from "./result.js";
import { openReview } from "./review.js";
import { roundKey } from "./review-rules.js";
import { data, failedUnseen, itemKey, itemOf, label, needsYou, projectOpen, reviewSource, S, ui } from "./state.js";
import { openSession } from "./window.js";

/** @typedef {import("../core/protocol.ts").Question} Question */

/** What a notification of a question opens: its item, open on the board in Waiting on you. @param {Question} q */
const showOnDesk = (q) => () => showQuestion(q.sessionId, itemKey(q));
/** Whether a session's project is on the desk: what comes in a closed one is known and told of by nothing, as the phone's push takes it. @param {string} sid */
const inOpenProject = (sid) => projectOpen(S(sid)?.project.name);

export function noticeArrivals() {
  const open = data.questions.filter((q) => q.status === "open");
  const rounds = data.reviews.filter(needsYou);
  if (ui.known === null) {
    ui.known = new Set([...open.map((q) => q.id), ...rounds.map(roundKey)]);
    // What already waits long when the page opens is in sight: no reminder for it.
    for (const q of open) if (Date.now() - Date.parse(q.askedAt) >= REMIND_MS) ui.reminded.add(q.id);
    ui.failuresSeen = new Set(failures());
    return;
  }
  noticeFailures();
  let chimed = false;
  // What arrived together chimes once.
  const call = () => {
    if (!chimed) chime();
    chimed = true;
  };
  /** @type {Set<string>} */
  const told = new Set();
  for (const q of open) {
    if (ui.known.has(q.id)) continue;
    ui.known.add(q.id);
    // Questions asked together arrive together: one call for them.
    if (told.has(itemKey(q)) || !inOpenProject(q.sessionId)) continue;
    told.add(itemKey(q));
    const where = label(S(q.sessionId));
    call();
    // In its open panel it comes in there; elsewhere the bubble, drawn after the page, keeps it only out of sight (renderArrival).
    if (panelShowsAsks(q.sessionId)) ui.panelArrival = itemKey(q);
    else ui.arrivals = [...ui.arrivals.filter((k) => k !== itemKey(q)), itemKey(q)];
    notify(TEXT.newQuestion(where), q.text, q.id, showOnDesk(q));
  }
  // A review's new round calls as a question does; its line in its session's card, not a bubble, holds it.
  for (const r of rounds) {
    const key = roundKey(r);
    if (ui.known.has(key)) continue;
    ui.known.add(key);
    if (!projectOpen(r.project.name)) continue;
    call();
    notify(TEXT.newReview(reviewSource(r), r.rounds.length), r.title, key, () => openReview(r.id));
  }
}

// A question unanswered this long is brought up once more, in case the first call was missed; none of a closed project.
const REMIND_MS = 15 * 60_000;
export function remindWaiting() {
  if (ui.known === null) return;
  for (const q of data.questions) {
    if (q.status !== "open" || ui.reminded.has(q.id) || Date.now() - Date.parse(q.askedAt) < REMIND_MS || !inOpenProject(q.sessionId)) continue;
    for (const x of itemOf(q).questions) ui.reminded.add(x.id);
    const where = label(S(q.sessionId));
    chime();
    notify(TEXT.reminder(where), q.text, `again-${q.id}`, showOnDesk(q));
  }
}

/** Keys of what has failed: results, and agents (by session and name) whose session has not told of it yet. */
export const failures = () => [...data.results.filter((r) => r.status === "failed").map((r) => `r ${r.id}`), ...data.agents.filter(failedUnseen).map((a) => `a ${a.sessionId} ${a.name}`)];

/** A new failure, when the developer asked to hear of failures too (off by default: they need no answer). */
function noticeFailures() {
  const seen = (ui.failuresSeen ??= new Set(failures()));
  for (const key of failures()) {
    if (seen.has(key)) continue;
    seen.add(key);
    if (!alertOn("failures")) continue;
    const [kind, a, b] = key.split(" ");
    const result = kind === "r" ? data.results.find((r) => r.id === a) : undefined;
    const agent = kind === "a" ? data.agents.find((x) => x.sessionId === a && x.name === b) : undefined;
    const sid = result?.sessionId ?? agent?.sessionId ?? "";
    if (!inOpenProject(sid)) continue;
    const what = result?.title ?? agent?.goal ?? agent?.name ?? "";
    chime();
    notify(TEXT.failedAlert(what, label(S(sid))), result?.summary ?? agent?.activity ?? "", key, () => (result ? openResult(result) : openSession(sid)));
  }
}

