import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";

// CLAUDE.md › Code quality: no coloured side stripes on cards. Rather than parse CSS, every line of the
// page's sources that names one side, an inset shadow, both block sides taken off or a per-side value
// list must be on this exact list. Not seen, left to review: a stripe drawn another way (an outer shadow, a gradient, a
// pseudo-element), a per-side border-color held in a variable or computed in JS, top and bottom
// zeroed on different lines, and a property name built at run time.
const WEB = path.join(import.meta.dirname, "..", "src", "web");
const SOURCES = fs
  .readdirSync(WEB, { recursive: true, encoding: "utf8" })
  .filter((name) => /\.(?:css|js|html)$/.test(name))
  .sort();

/** What can paint one side alone, in any case and in CSS, camelCase or quoted form (radii aside). */
const SIDE = /border-?(?:left|right|inline|start|end|image)(?![\w-]*radius)/i;
const INSET = /(?<![\w-])inset(?![\w(-]|\s*:)/i;
/** Both block sides taken off a border, which leaves its two inline sides. */
const BLOCK_SIDE_OFF = (side: string) =>
  `(?=.*border-?${side}(?:-?width|-?style|-?color)?["'\`]?\\]?\\s*[:=,]\\s*["'\`]?(?:0(?![\\d.])|none|hidden|transparent))`;
const BLOCK_OFF = new RegExp(`border-?block|${BLOCK_SIDE_OFF("top")}${BLOCK_SIDE_OFF("bottom")}`, "i");
/** A per-side value list (`border-width: 0 0 0 3px`), or a width or style held in a variable. */
const PER_SIDE = /border-?(width|style|color)["'`]?\]?\s*[:=,]\s*["'`]?([^;{}"'`]*)/gi;

interface Allowed {
  file: string;
  line: string;
  reason: string;
}

const ALLOWED: readonly Allowed[] = [
  { file: "style.css", line: ".seg button + button { border-left: 1px solid var(--border); }", reason: "hairline between segments" },
  { file: "style.css", line: ".hitem.open { width: 100%; border-width: 0 0 1px; text-align: left; font: inherit; }", reason: "a bottom rule, not a side" },
  {
    file: "style.css",
    line: ".spin { width: 16px; height: 16px; border-radius: 50%; border: 2px solid currentColor; border-right-color: transparent; }",
    reason: "the spinner's gap",
  },
  {
    file: "style.css",
    line: '.answer .opts button[aria-pressed="true"] .tick::after { content: ""; width: 7px; height: 4px; border: solid var(--accent-text); border-width: 0 0 2px 2px; transform: translateY(-1px) rotate(-45deg); }',
    reason: "the tick drawn by two borders",
  },
  { file: "style.css", line: ".msg:is(.from-peer, .from-agent) { padding-left: 12px; border-left: 2px solid var(--border); font-size: 0.8125rem; }", reason: "grey quote bar" },
  { file: "style.css", line: ".msg.out.failed { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--danger) 55%, transparent); }", reason: "a full ring, not a side" },
  {
    file: "motion.js",
    line: 'const FLAT = { height: "0px", paddingTop: "0px", paddingBottom: "0px", borderTopWidth: "0px", borderBottomWidth: "0px" };',
    reason: "a folding card collapsing to no height",
  },
  { file: "style.css", line: ".act-tl ol { list-style: none; margin: 2px 0 4px 6px; padding: 0 0 0 14px; border-left: 1.5px solid var(--border); }", reason: "the timeline's spine" },
];

/** How many values a CSS value holds at its top level (`color-mix(…)` counts as one). */
function topLevelValues(value: string): number {
  let depth = 0;
  let count = 0;
  let inValue = false;
  for (const char of value.trim()) {
    depth += char === "(" ? 1 : char === ")" ? -1 : 0;
    const space = depth === 0 && /\s/.test(char);
    if (!space && !inValue) count += 1;
    inValue = !space;
  }
  return count;
}

/** Whether a captured border-width/style/color value can differ per side. */
function perSide(side: string, value: string): boolean {
  const bare = value.replace(/\s*!\s*important\s*$/i, "");
  return topLevelValues(bare) > 1 || (side.toLowerCase() !== "color" && /var\(/i.test(bare));
}

/** The trimmed lines that could paint a side stripe; CSS comments blanked first, line for line. */
function suspects(source: string, { css }: { css: boolean }): string[] {
  const blanked = css ? source.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " ")) : source;
  const lines = blanked.split("\n");
  // For value lists only, a one-line `${…}` stands for one value, kept the same length so offsets name the line.
  const text = blanked.replace(/\$\{[^{}\n]*\}/g, (slot) => `0${" ".repeat(slot.length - 1)}`);
  const hit = new Set(lines.flatMap((line, i) => (SIDE.test(line) || INSET.test(line) || BLOCK_OFF.test(line) ? [i] : [])));
  // Over the whole text, so a value wrapped onto the next line is read whole.
  for (const match of text.matchAll(PER_SIDE)) {
    if (perSide(match[1] ?? "", match[2] ?? "")) hit.add(text.slice(0, match.index).split("\n").length - 1);
  }
  const original = source.split("\n");
  return [...hit].sort((a, b) => a - b).map((i) => (original[i] ?? "").trim());
}

describe("style rules", () => {
  it("finds every way to paint one side, and leaves full borders alone", () => {
    for (const stripe of [
      ".a { border-left: 3px solid red; }",
      ".a { BORDER-LEFT: 3px solid red; }",
      ".a { border-inline-start-color: var(--x); }",
      ".a { --ring: 3px 0 0 red INSET; }",
      ".a { border: 0 solid; border-width: 0 0 0 3px; border-color: red; }",
      ".a { border-color: var(--border) var(--border) var(--border) var(--accent); }",
      'el.style.borderLeft = "3px solid red";',
      'el.style.setProperty("border-left", "3px solid red");',
      'Object.assign(el.style, { borderWidth: "0 0 0 3px" });',
      "el.style.cssText = `border-left: ${w}px solid red`;",
      "el.style.borderColor = `${a} ${a} ${a} ${accent}`;",
      'el.style["borderWidth"] = "0 0 0 3px";',
      ".a { border: 3px solid red; border-top: 0; border-bottom: 0; }",
      ".a { border-block: 0; }",
      ".a { --w: 0 0 0 3px; border-width: var(--w); }",
      ".a { border-width: var(--w, color-mix(in srgb, red, blue)); }",
      ".a { -webkit-border-start: 3px solid red; }",
      ".a { border-image-width: 0 0 0 3px; }",
      "const k = 'image/*';\nel.style.borderLeft = '3px solid red';\n/* note */",
      'el.innerHTML = `<div style="${on ? "border-left:3px solid red" : ""}">`;',
      'el.innerHTML = `<div style="${on ? "box-shadow: inset 3px 0 0 red" : ""}">`;',
      "const s = '${';\nel.style.borderLeft = 'x';\nconst o = {};",
      ".a { border: 3px solid red; border-top: 0px; border-bottom: 0px; }",
      ".a { border: 3px solid red; border-top-color: transparent; border-bottom-color: transparent; }",
    ]) assert.equal(suspects(stripe, { css: false }).length, 1, stripe);
    assert.deepEqual(suspects(".a {\n  border-width:\n    0 0 0 3px;\n}", { css: true }), ["border-width:"], "a value wrapped onto the next line");
    assert.deepEqual(suspects("const a = `${\n x\n}`;\nel.style.borderLeft = '3px solid red';", { css: false }), ["el.style.borderLeft = '3px solid red';"], "a slot over lines keeps the line");
    for (const fine of [
      ".a { border: 1px solid var(--border); border-color: color-mix(in srgb, var(--accent) 40%, var(--border)); }",
      ".a { border-width: 1px !important; border-style: dashed; }",
      ".a { padding: env(safe-area-inset-top); clip-path: inset(50%); inset: auto 0 0 auto; }",
      ".a:last-child { border-bottom: 0; } .b { border-start-start-radius: 4px; }",
      ".a { border-top: 0; border-bottom: 1px solid var(--border); }",
      "el.style.borderWidth = `${f({})}`;",
      "/* border-left: 3px solid red */ .a { color: red; }",
    ]) assert.deepEqual(suspects(fine, { css: true }), [], fine);
  });

  // Scanned once, so each test stands alone whatever order the runner picks.
  const scanned = SOURCES.map((file) => ({ file, lines: suspects(fs.readFileSync(path.join(WEB, file), "utf8"), { css: file.endsWith(".css") }) }));

  for (const { file, lines } of scanned) {
    it(`${file} paints no side stripe outside the allowlist`, () => {
      const bad = lines.filter((line) => !ALLOWED.some((a) => a.file === file && a.line === line));
      assert.deepEqual(bad, [], `use a full border or a tinted background in ${file}; add an allowlist entry, with a reason, only for a neutral line`);
    });
  }

  it("keeps the allowlist exact: every entry still matches a line", () => {
    const stale = ALLOWED.filter((a) => !scanned.some(({ file, lines }) => file === a.file && lines.includes(a.line)));
    assert.deepEqual(
      stale.map((a) => `${a.file}: ${a.line}`),
      [],
      "remove the stale allowlist entry",
    );
  });
});
