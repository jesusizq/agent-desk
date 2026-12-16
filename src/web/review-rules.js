// @ts-check
// The rules of a review that the store, the server, the page and its service worker all apply: one
// module for them, which the desk also serves.

import { CONTROL, everyMatchFlags } from "./input-rules.js";

/** @typedef {import("../core/protocol.ts").Review} Review */
/** @typedef {import("../core/protocol.ts").ReviewLate} ReviewLate */
/** @typedef {import("../core/protocol.ts").ReviewProgress} ReviewProgress */
/** @typedef {import("../core/protocol.ts").ReviewState} ReviewState */

/**
 * A review's page, written by a session: a sandbox without the desk's origin, scripts and styles of
 * its own only, images and fonts only inlined, no network, and framed only by the desk at `origin`
 * (the request's own desk origin, named rather than 'self', which a sandbox may read otherwise).
 * @param {string} origin @returns {string}
 */
export function reviewCsp(origin) {
  return `sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors ${origin}`;
}

/** Every header a review's page is served with, by the desk and offline by the service worker alike. @param {string} origin @returns {Record<string, string>} */
export function reviewHeaders(origin) {
  return {
    "Content-Security-Policy": reviewCsp(origin),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
  };
}

/** The header a review's page comes with naming its round, which a device's offline copy of it keeps (sw.js). */
export const REVIEW_ROUND_HEADER = "X-Agent-Desk-Round";

/** The saved-state key the shim keeps the page's option marks under (src/core/options.ts reads them). */
export const OPTIONS_KEY = "agent-desk:options";
/** An option's label or a group's question, and a note on a mark, at most. */
export const OPTION_LABEL_MAX = 200;
export const OPTION_NOTE_MAX = 2000;
/** @param {unknown} value as a script's JSON literal, no `<` in it to end the script */
const scriptJson = (value) => JSON.stringify(value).replace(/</g, "\\u003c");

/**
 * A review's page as the desk frames it, online (src/server) and offline (sw.js): `shim` puts the
 * desk's saved state, the round `html` is (each change the page makes says it; unknown offline when
 * this device's copy cannot tell) and its rules in front of the page, right after its <head> tag, or
 * at its very start without one.
 * @param {string} html @param {ReviewState} state @param {string} shim @param {number} [round] @returns {string}
 */
export function reviewDocument(html, state, shim, round) {
  const injected = `<script>window.__agentDeskReview=${scriptJson(state)};window.__agentDeskRound=${scriptJson(round ?? null)};window.__agentDeskRules=${scriptJson(SHIM_RULES)};</script><script>${shim}</script>`;
  const head = /<head(?=[\s>/])[^<>]*>/i.exec(html);
  if (!head) return injected + html;
  const at = head.index + head[0].length;
  return html.slice(0, at) + injected + html.slice(at);
}

/** Limits of a review: its page after images are inlined, its saved state, a key in it, the text it copies, its counter's text. */
export const REVIEW_PAGE_MAX = 25 * 1024 * 1024;
export const REVIEW_STATE_MAX = 2 * 1024 * 1024;
export const REVIEW_KEY_MAX = 200;
export const REVIEW_SUMMARY_MAX = 200 * 1024;
export const REVIEW_PROGRESS_MAX = 200;
export const REVIEW_TITLE_MAX = 120;
/** How many of the questions not decided yet the page names to the desk at once; it counts them all. */
export const REVIEW_MISSING_MAX = 20;
/** Why a review was closed, when it was said: one line. */
export const REVIEW_REASON_MAX = 300;
/** The developer's note sent with a review, after its line. */
export const REVIEW_NOTE_MAX = 4096;

/** What the shim, inlined in a sandboxed page that can import nothing, is handed of these rules. */
const SHIM_RULES = {
  optionsKey: OPTIONS_KEY,
  labelMax: OPTION_LABEL_MAX,
  noteMax: OPTION_NOTE_MAX,
  progressMax: REVIEW_PROGRESS_MAX,
  missingMax: REVIEW_MISSING_MAX,
  control: CONTROL.source,
  /** With `g`: the shim replaces every run of control characters. */
  controlFlags: everyMatchFlags(CONTROL),
};
/** @typedef {typeof SHIM_RULES} ShimRules */

/**
 * The page counter's text as done and total: "12/97", "12 of 97", "12 de 97"; undefined when it says neither.
 * @param {string} counter @returns {ReviewProgress | undefined}
 */
export function parseProgress(counter) {
  const m = /(\d{1,7})\s*(?:\/|of|de)\s*(\d{1,7})/i.exec(counter);
  if (!m) return undefined;
  const done = Number(m[1]);
  const total = Number(m[2]);
  return total >= 1 && total <= 1_000_000 && done <= total ? { done, total } : undefined;
}

/**
 * The line a review's send hands over: built from the review's validated fields only, never from
 * what its page wrote. `to`: delivered to the session that published it, or copied for another one.
 * @param {Pick<Review, "id" | "title">} review @param {number} round @param {ReviewProgress | undefined} progress
 * @param {"session" | "other"} to @param {string} [note] @returns {string}
 */
export function reviewLine(review, round, progress, to, note) {
  const reviewed = progress ? `, ${progress.done} of ${progress.total} reviewed` : "";
  const line =
    to === "session"
      ? `Review «${review.title}» sent from agent-desk (round ${round}${reviewed}). Read the answers with: agent-desk review ${review.id}`
      : `Pick up the review «${review.title}» from agent-desk (round ${round}${reviewed}): agent-desk review ${review.id}`;
  // The developer's own words follow, verbatim, in the same message.
  return note === undefined ? line : `${line}\n\n${note}`;
}

/**
 * The line a send of round `round`'s late answers hands over, as reviewLine builds its own: from the
 * review's validated fields only, saying they are that round's, never the round after it.
 * @param {Pick<Review, "id" | "title">} review @param {number} round @param {"session" | "other"} to @returns {string}
 */
export function lateLine(review, round, to) {
  const what = `late answers to round ${round}, changed in its page after round ${round + 1} was published (round ${round}'s, not round ${round + 1}'s)`;
  return to === "session"
    ? `Review «${review.title}»: ${what}, sent from agent-desk. Read them with: agent-desk review ${review.id}`
    : `Pick up the ${what} of the review «${review.title}» from agent-desk: agent-desk review ${review.id}`;
}

/**
 * The rounds whose late answers the session has not got (neither sent from the desk nor read with agent-desk
 * review since the last arrived), oldest first. @param {Pick<Review, "late">} review @returns {ReviewLate[]}
 */
export const lateUnseen = (review) => (review.late ?? []).filter((x) => x.rev > (x.seenRev ?? 0));

/**
 * Its latest round, opened on the desk, was answered in the session's terminal (`Review.answered`) and not sent from the desk since.
 * @param {Pick<Review, "answered" | "rounds" | "sends">} review @returns {boolean}
 */
export function answeredInTerminal(review) {
  const answered = review.answered;
  return answered !== undefined && answered.round === review.rounds.at(-1)?.n && !review.sends.some((x) => x.at > answered.at);
}

/**
 * Open, on its session's card: not closed, and its latest round not answered in the terminal.
 * @param {Pick<Review, "closedAt" | "answered" | "rounds" | "sends">} review @returns {boolean}
 */
export const inToReview = (review) => !review.closedAt && !answeredInTerminal(review);

/** When its latest round was published. @param {Pick<Review, "rounds">} review @returns {string} */
export const latestRoundAt = (review) => review.rounds.at(-1)?.at ?? "";

/** Sent from the desk since its latest round was published. @param {Pick<Review, "rounds" | "sends">} review @returns {boolean} */
export const roundSent = (review) => review.sends.some((x) => x.at >= latestRoundAt(review));

/**
 * Its answer is the developer's to give: open (inToReview) and its latest round not sent yet, opened or
 * not; it stays so when its session ends, as any later session may take it (AGENTS.md, Reviews).
 * @param {Pick<Review, "closedAt" | "answered" | "rounds" | "sends">} review @returns {boolean}
 */
export const awaitsDeveloper = (review) => inToReview(review) && !roundSent(review);

/**
 * Not opened on the desk since its latest round was published: "New" on its line until then.
 * @param {Pick<Review, "openedAt" | "rounds">} review @returns {boolean}
 */
export const roundUnopened = (review) => !review.openedAt || review.openedAt < latestRoundAt(review);

/**
 * Waits for the developer as a question does, in Waiting on you, on the page's alerts and the phone's push:
 * open with its latest round not opened yet, published at or after `since` (the store's
 * reviewAlertsSince, so the rounds left unopened before reviews called stay quiet). Once opened it
 * waits at their pace.
 * @param {Pick<Review, "closedAt" | "answered" | "rounds" | "sends" | "openedAt">} review @param {string} since @returns {boolean}
 */
export const reviewNeedsYou = (review, since) => inToReview(review) && roundUnopened(review) && latestRoundAt(review) >= since;

/** Its latest round, as the alerts tell it apart: each new round is told of again. @param {Pick<Review, "id" | "rounds">} review */
export const roundKey = (review) => `review ${review.id} ${review.rounds.at(-1)?.n ?? 0}`;

/**
 * The names of the projects that `sessions`, `boards` (read or not; none for a board that is not there) and
 * `reviews` carry: the one list of what the desk has, of which each caller counts the records it shows.
 * @param {readonly Pick<import("../core/protocol.ts").Session, "project">[]} sessions @param {readonly import("../core/protocol.ts").DeskBoard[]} boards
 * @param {readonly Pick<Review, "project">[]} reviews @returns {Set<string>}
 */
export const projectsOf = (sessions, boards, reviews) =>
  new Set([...sessions.map((s) => s.project.name), ...boards.filter((b) => "unreadable" in b || b.exists).map((b) => b.project), ...reviews.map((r) => r.project.name)]);

/**
 * What a phone's push counts as waiting on the developer (src/server/server.ts), the app's badge as well: each
 * open question (none still being written) of a session the store has (one without has no card to show it in, as
 * Waiting on you counts it), and each review by its latest round while that calls them; none of a project the
 * developer closed, which is on no part of the desk. Keys, which tell a new one from those already told of.
 * @param {Pick<import("../core/protocol.ts").Question, "id" | "sessionId">[]} questions open
 * @param {Pick<import("../core/protocol.ts").Session, "id" | "project">[]} sessions @param {Review[]} reviews
 * @param {string} since the desk's cut-off (reviewNeedsYou) @param {string[]} closed the projects closed now, by name @returns {string[]}
 */
export const pushedKeys = (questions, sessions, reviews, since, closed) => {
  const known = new Set(sessions.filter((s) => !closed.includes(s.project.name)).map((s) => s.id));
  return [...questions.filter((q) => known.has(q.sessionId)).map((q) => q.id), ...reviews.filter((r) => !closed.includes(r.project.name) && reviewNeedsYou(r, since)).map(roundKey)];
};
