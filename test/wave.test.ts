// The dictation wave's motion (src/web/wave.js): the loudness it follows at display rate and the bars it leaves.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { advance, ATTACK_MS, follow, LEVELS, quietWave, RELEASE_MS, TICK_MS } from "../src/web/wave.js";

/** The wave after `ms` of frames `frame` ms apart, hearing `peak` at each. */
function run(w: ReturnType<typeof quietWave>, peak: number, ms: number, frame: number) {
  for (let t = 0; t < ms; t += frame) advance(w, peak, Math.min(frame, ms - t));
  return w;
}

describe("dictation wave", () => {
  it("follows the voice alike at any frame rate", () => {
    const at = (frame: number) => run(quietWave(), 0.8, 50, frame);
    for (const frame of [4, 8.33, 16.67, 25, 50]) {
      const w = at(frame);
      assert.ok(Math.abs(w.level - at(16.67).level) < 1e-9, `${frame} ms frames: ${w.level}`);
      assert.ok(Math.abs(w.live - at(16.67).live) < 1e-9);
    }
    assert.ok(Math.abs(follow(0, 1, 10) - follow(follow(0, 1, 5), 1, 5)) < 1e-12, "two half steps are one step");
  });

  it("rises with a syllable within a few frames, never at once, and falls back more slowly", () => {
    const up = [1, 2, 3].map((n) => follow(0, 1, n * 16.67));
    assert.ok(up[0]! > 0.3 && up[0]! < 0.9, `the first frame takes part of the way: ${up[0]}`);
    assert.ok(up[2]! > 0.8, `three frames take most of it: ${up[2]}`);
    const down = follow(1, 0, 16.67);
    assert.ok(1 - down < up[0]!, `it falls slower than it rises: ${down}`);
    assert.ok(ATTACK_MS < RELEASE_MS);
    assert.equal(follow(0.5, 0.5, 16), 0.5, "a steady voice stays where it is");
    assert.ok(Math.abs(follow(0.3, 0.9, 0) - 0.3) < 1e-12, "no time, no change");
  });

  it("leaves one bar per tick, which never changes once left, and holds the loudest of its tick", () => {
    const w = quietWave();
    run(w, 1, 40, 10);
    run(w, 0, 50, 10);
    assert.equal(w.levels.at(-1), 0, "nothing left before the tick ends");
    run(w, 0, 10, 10); // the tick ends
    const left = w.levels.at(-1)!;
    assert.ok(left > 0.7, `the tick's bar is as loud as the voice was shown in it, not as it is at its end: ${left}`);
    assert.ok(w.live < left, "the next bar starts from the voice's level now, falling");
    const before = [...w.levels];
    run(w, 1, TICK_MS * 3 + TICK_MS / 2, 16.67);
    assert.deepEqual(w.levels.slice(0, -3), before.slice(3), "past bars move along unchanged");
    assert.equal(w.levels.length, LEVELS);
  });

  it("keeps what it last heard between blocks, and caps the catch-up of a late frame", () => {
    const w = quietWave();
    advance(w, 0.6, 16.67);
    run(w, -1, 300, 16.67);
    assert.ok(Math.abs(w.level - 0.6) < 0.01, `a frame no block reached keeps the voice as last heard: ${w.level}`);
    advance(w, 2, 16.67);
    assert.ok(w.heard <= 1, "a level past full is shown full");
    const before = w.ticks;
    advance(w, 0, 3_600_000);
    assert.equal(w.ticks - before, LEVELS + 1, "an hour in the background closes at most a row of ticks");
    assert.ok(w.into >= 0 && w.into < TICK_MS, `and leaves no tick under way behind: ${w.into}`);
    assert.equal(w.levels.length, LEVELS);
  });

  it("leaves the ticks a hidden page missed silent, not at the loudest heard in them", () => {
    const w = run(quietWave(), 1, TICK_MS * 3 + 50, 16.67);
    const held = w.live;
    advance(w, 1, TICK_MS * 10, true); // a tab hidden for a second, loud all along
    assert.equal(w.levels.at(-10), held, "the tick under way closes with what it showed before");
    assert.deepEqual(w.levels.slice(-9), new Array(9).fill(0), `the missed ticks: ${w.levels.slice(-9).join(" ")}`);
    assert.equal(w.level, 0);
    advance(w, 1, 16.67);
    assert.ok(w.level > 0.3 && w.level < 1, `the voice comes back as it rises again: ${w.level}`);
  });

  it("follows a voice through the long frames of a page in view, as through short ones", () => {
    // A busy machine or a slow phone: frames a few ticks apart, each with the voice heard since the last.
    for (const frame of [150, 217, 333, 450, 1000]) {
      const w = run(quietWave(), 1, TICK_MS * 30, frame);
      const shown = w.levels.slice(-29).map((l) => l.toFixed(2)); // after the tick it began in, still rising
      assert.deepEqual(shown, new Array(29).fill("1.00"), `${frame} ms frames: every bar of a sustained voice full: ${shown.join(" ")}`);
      assert.equal(w.live.toFixed(2), "1.00", `${frame} ms frames: the bar under way full too`);
    }
  });
});
