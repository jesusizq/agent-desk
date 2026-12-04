// @ts-check
// The dictation wave's motion: how loud the voice is, followed at display rate, and the bars it leaves
// behind, one per tick, gliding left as the take goes on. No page access: dictate.js draws it.

/** The moments kept for the wave, one per tick (4.8 s): a row shows the newest it has room for. */
export const LEVELS = 48;
export const TICK_MS = 100;
/** How fast the shown loudness follows the voice: it rises at once with a syllable and falls back gently after it. */
export const ATTACK_MS = 30;
export const RELEASE_MS = 140;

/**
 * A take's wave: the bars of past ticks (`levels`, the newest last), the bar of the tick under way (`live`: the
 * loudest the voice was shown in it so far), the loudness shown now (`level`), the loudness last heard (`heard`),
 * how far the tick under way has gone (`into`, ms) and how many ticks have passed (`ticks`).
 * @typedef {{ levels: number[], live: number, level: number, heard: number, into: number, ticks: number }} Wave
 */

/** @returns {Wave} */
export const quietWave = () => ({ levels: new Array(LEVELS).fill(0), live: 0, level: 0, heard: 0, into: 0, ticks: 0 });

/**
 * The loudness shown after `ms` more of following `heard` from `shown`: the same after one long frame as after
 * many short ones, so the wave flows alike at any frame rate.
 * @param {number} shown @param {number} heard @param {number} ms
 */
export const follow = (shown, heard, ms) => heard + (shown - heard) * Math.exp(-Math.max(0, ms) / (heard > shown ? ATTACK_MS : RELEASE_MS));

/**
 * The wave `ms` later, `peak` the loudest the microphone heard meanwhile (-1 when nothing reached the page:
 * the voice is taken to sound as last heard). A tick's bar keeps the loudest it showed, so a past bar never
 * changes. A long frame of a page in view (a busy machine, a slow phone) follows the voice as many short ones
 * do. A span the page was `hidden` for (a tab in the background, no frames) cannot tell when in it the voice
 * was heard: it leaves the ticks it missed silent and the voice unheard until the next block, rather than every
 * one of them at the span's loudest. Either closes at most a row of ticks.
 * @param {Wave} w @param {number} peak @param {number} ms @param {boolean} [hidden]
 */
export function advance(w, peak, ms, hidden = false) {
  if (hidden) w.heard = w.level = 0;
  else {
    if (peak >= 0) w.heard = Math.min(1, peak);
    w.level = follow(w.level, w.heard, ms);
  }
  w.live = Math.max(w.live, w.level);
  w.into = Math.min(w.into + Math.max(0, ms), TICK_MS * (LEVELS + 1));
  while (w.into >= TICK_MS) {
    w.levels.push(w.live);
    w.levels.shift();
    w.live = w.level;
    w.into -= TICK_MS;
    w.ticks++;
  }
}
