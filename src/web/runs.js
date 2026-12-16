// @ts-check
// The longest run of a sequence kept in order: one module for the page's redraw (dom.js), which moves the fewest
// nodes, and the desk's review of a board's text (file-edit.ts), which names the fewest cards put elsewhere.

/** The positions of a longest increasing run of `seq`, ignoring its -1s (patience sorting, O(n log n)). @param {readonly number[]} seq */
export function increasing(seq) {
  /** @type {number[]} */
  const tails = [];
  /** @type {number[]} */
  const prev = [];
  seq.forEach((v, i) => {
    if (v < 0) return;
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((seq[tails[mid] ?? 0] ?? 0) < v) lo = mid + 1;
      else hi = mid;
    }
    prev[i] = lo > 0 ? (tails[lo - 1] ?? -1) : -1;
    tails[lo] = i;
  });
  /** @type {Set<number>} */
  const out = new Set();
  for (let i = tails.at(-1) ?? -1; i >= 0; i = prev[i] ?? -1) out.add(i);
  return out;
}
