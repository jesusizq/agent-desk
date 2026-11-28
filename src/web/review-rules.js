// @ts-check
// The rules of a review that the store and the page both apply: one module for both, which the desk also serves.

/** @typedef {import("../core/protocol.ts").Review} Review */
/** @typedef {import("../core/protocol.ts").ReviewProgress} ReviewProgress */

/** Limits of a review: its page after images are inlined, its saved state, a key in it, the text it copies, its counter's text. */
export const REVIEW_PAGE_MAX = 25 * 1024 * 1024;
export const REVIEW_STATE_MAX = 2 * 1024 * 1024;
export const REVIEW_KEY_MAX = 200;
export const REVIEW_SUMMARY_MAX = 200 * 1024;
export const REVIEW_PROGRESS_MAX = 200;
export const REVIEW_TITLE_MAX = 120;
/** Why a review was closed, when it was said: one line. */
export const REVIEW_REASON_MAX = 300;
/** The developer's note sent with a review, after its line. */
export const REVIEW_NOTE_MAX = 4096;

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
 * Its latest round, opened on the desk, was answered in the session's terminal (`Review.answered`) and not sent from the desk since.
 * @param {Pick<Review, "answered" | "rounds" | "sends">} review @returns {boolean}
 */
export function answeredInTerminal(review) {
  const answered = review.answered;
  return answered !== undefined && answered.round === review.rounds.at(-1)?.n && !review.sends.some((x) => x.at > answered.at);
}

/**
 * Shown in To review: not closed, and its latest round not answered in the terminal.
 * @param {Pick<Review, "closedAt" | "answered" | "rounds" | "sends">} review @returns {boolean}
 */
export const inToReview = (review) => !review.closedAt && !answeredInTerminal(review);
