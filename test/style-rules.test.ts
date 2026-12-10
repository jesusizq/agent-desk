import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";

const WEB = path.join(import.meta.dirname, "..", "src", "web");
// Every source that carries CSS: the sheets, and scripts that hold CSS in a string (review-shim.js).
const SOURCES = fs.readdirSync(WEB).filter((name) => /\.(?:css|js)$/.test(name));

// A neutral or clear side (the hairline between segments, a quote's grey bar, a spinner's gap) is not a stripe.
const NEUTRAL = /^(?:var\(--border(?:-strong)?\)|transparent)$/;
const LENGTH = /^-?[\d.]+(?:px|r?em)?$/;
const WIDTH_OR_STYLE = /^(?:[\d.]+(?:px|r?em)?|thin|medium|thick|none|hidden|solid|dashed|dotted|double|groove|ridge|inset|outset)$/;

/** The value's whitespace-separated tokens, a parenthesised group (color-mix, var) kept whole. */
function tokens(value: string): string[] {
  return value.trim().match(/(?:[^\s(]+|\([^()]*(?:\([^()]*\)[^()]*)*\))+/g) ?? [];
}

/** A box-shadow's layers: its commas outside parentheses. */
function layers(value: string): string[] {
  const out = [""];
  let depth = 0;
  for (const char of value) {
    depth += char === "(" ? 1 : char === ")" ? -1 : 0;
    if (char === "," && depth === 0) out.push("");
    else out[out.length - 1] += char;
  }
  return out;
}

/** Every declaration that paints one side of a box in a colour: a one-sided inset shadow or a coloured side border. */
function sideStripes(css: string): string[] {
  const found: string[] = [];
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const [declaration, value = ""] of text.matchAll(/box-shadow\s*:([^;}`"']*)/g)) {
    for (const layer of layers(value)) {
      const parts = tokens(layer);
      const [x = "0", y = "0"] = parts.filter((part) => LENGTH.test(part));
      if (parts.includes("inset") && parseFloat(x) !== 0 && parseFloat(y) === 0) found.push(declaration.trim());
    }
  }
  for (const [declaration, value = ""] of text.matchAll(/border-(?:left|right|inline(?:-start|-end)?)\s*:([^;}`"']*)/g)) {
    const parts = tokens(value.replace(/\s*!important\s*$/, ""));
    const color = parts.filter((part) => !WIDTH_OR_STYLE.test(part)).join(" ") || "currentColor";
    const width = parts.find((part) => LENGTH.test(part));
    const hidden = parseFloat(width ?? "1") === 0 || parts.some((part) => part === "none" || part === "hidden");
    if (!hidden && !NEUTRAL.test(color)) found.push(declaration.trim());
  }
  for (const [declaration, value = ""] of text.matchAll(/border-(?:left|right|inline(?:-start|-end)?)-color\s*:([^;}`"']*)/g)) {
    if (!NEUTRAL.test(value.replace(/\s*!important\s*$/, "").trim())) found.push(declaration.trim());
  }
  // A side widened alone over a coloured border is a stripe too, whatever the colour it inherits.
  for (const [declaration, value = ""] of text.matchAll(/border-(?:left|right|inline(?:-start|-end)?)-width\s*:([^;}`"']*)/g)) {
    if (parseFloat(value) > 0) found.push(declaration.trim());
  }
  return found;
}

describe("style rules", () => {
  it("finds the stripes it is meant to forbid, and lets neutral rules and rings through", () => {
    for (const stripe of [
      "box-shadow: inset 3px 0 0 var(--accent)",
      "box-shadow: var(--shadow), inset -4px 0 0 red",
      "box-shadow: 3px 0 0 var(--accent) inset",
      "box-shadow: inset 3px 0 color-mix(in srgb, var(--accent) 40%, var(--border))",
      "box-shadow: inset 0.25rem 0 0 red",
      "border-left: 3px solid var(--doing)",
      "border-left: solid 3px red",
      "border-left: 0.25rem groove red",
      "border-left: 3px solid",
      "border-inline: 3px solid red",
      "border-inline-start-color: var(--accent)",
      "border-left-width: 3px",
    ]) assert.equal(sideStripes(`.a { ${stripe}; }`).length, 1, stripe);
    for (const neutral of [
      "box-shadow: inset 0 0 0 1px color-mix(in srgb, red 50%, transparent)",
      "box-shadow: inset 0 -1px 0 var(--accent)",
      "box-shadow: 3px 0 6px red",
      "border-left: 2px solid var(--border) !important",
      "border-left: 1px solid var(--border-strong)",
      "border-left: 0 solid red",
      "border-left: 0px solid red",
      "border-left: 3px hidden red",
      "border-left: 2px solid var(--border)!important",
      "border-left: none",
      "border-right-color: transparent",
    ]) assert.deepEqual(sideStripes(`.a { ${neutral}; }`), [], neutral);
    assert.deepEqual(sideStripes(".a { color: red; } /* border-left: 3px solid red */"), [], "a comment is not a rule");
    assert.deepEqual(sideStripes("el.style.cssText = 'border-left: 1px solid var(--border)';"), [], "a value ends at its string's quote");
  });

  // CLAUDE.md › Code quality: emphasis goes in the border or background, a project's identity in its dot and name.
  for (const source of SOURCES) {
    it(`${source} paints no coloured side stripe on a card`, () => {
      assert.deepEqual(sideStripes(fs.readFileSync(path.join(WEB, source), "utf8")), [], `use a full border or a tinted background in ${source}`);
    });
  }
});
