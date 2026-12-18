import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { renderOptionsPage } from "../src/cli/review-options.ts";
import { GROUNDS, STATE_COLORS } from "../src/web/color-rules.js";
import { filesUnder } from "./sources.ts";

// CLAUDE.md › Code quality: no coloured side stripes on cards. Rather than parse CSS, every line of the
// page's sources that names one side, an inset shadow, both block sides taken off or a per-side value
// list must be on this exact list. Not seen, left to review: a stripe drawn another way (an outer shadow, a gradient, a
// pseudo-element), a per-side border-color held in a variable or computed in JS, top and bottom
// zeroed on different lines, and a property name built at run time.
const WEB = path.join(import.meta.dirname, "..", "src", "web");
const SOURCES = filesUnder(WEB, /\.(?:css|js|html)$/);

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
  { file: "style.css", line: ".win-conv:not([hidden]) + .win-card { border-left: 1px solid var(--seam); background: var(--shade); }", reason: "the hairline between the window's conversation and its card" },
  { file: "style.css", line: "#projects.seg button + button { border-left: 0; }", reason: "takes the segments' hairline off: the header's projects read as tabs" },
  { file: "style.css", line: '#projects.seg button[aria-pressed="true"] { background: none; box-shadow: inset 0 -2px 0 var(--accent); }', reason: "a chosen project's tab underlined, as a tab bar marks the one shown" },
  { file: "style.css", line: ".msg:is(.from-peer, .from-agent) { padding-left: 12px; border-left: 2px solid var(--border); }", reason: "grey quote bar" },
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
  // A stray brace ends its block early or makes the browser drop the rule after it, with no error anywhere.
  it("closes every brace it opens in each stylesheet", () => {
    for (const file of SOURCES.filter((f) => f.endsWith(".css"))) {
      const css = fs.readFileSync(path.join(WEB, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      let depth = 0;
      for (const [i, line] of css.split("\n").entries()) {
        for (const ch of line) depth += ch === "{" ? 1 : ch === "}" ? -1 : 0;
        assert.ok(depth >= 0, `${file}: a "}" with no block to close, at line ${i + 1} without comments`);
      }
      assert.equal(depth, 0, `${file}: ${depth} block(s) left open`);
    }
  });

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

// The identity's scale (style.css :root): four font sizes, two weights, colours only in the tokens, corners only from
// the radius tokens. Read declaration by declaration, with comments, url(…) images and strings blanked. The looks the
// desk draws outside its page (the review shim, inside a session's page whose rem is that page's, and the options page)
// copy the tokens' values in px; the page test (page-harness OFF_SCALE) checks what is drawn, the browser's bold included.
const STYLE = fs.readFileSync(path.join(WEB, "style.css"), "utf8");
const SHIM = fs.readFileSync(path.join(WEB, "review-shim.js"), "utf8");

/** Every declaration of a stylesheet, with the selector of the rule (or at-rule) it sits in. */
function declarations(css: string): { selector: string; property: string; value: string }[] {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/url\((?:"[^"]*"|'[^']*'|[^)]*)\)/g, "url()");
  const out: { selector: string; property: string; value: string }[] = [];
  for (const rule of bare.matchAll(/([^{};]*)\{([^{}]*)\}/g)) {
    const selector = (rule[1] ?? "").trim();
    for (const decl of (rule[2] ?? "").split(";")) {
      const at = decl.indexOf(":");
      if (at > 0) out.push({ selector, property: decl.slice(0, at).trim().toLowerCase(), value: decl.slice(at + 1).trim().replace(/"[^"]*"|'[^']*'/g, '""') });
    }
  }
  return out;
}

const ROOT = new Map(declarations(STYLE).filter((d) => d.selector === ":root").map((d) => [d.property, d.value]));
const token = (name: string) => {
  const value = ROOT.get(name);
  assert.ok(value, `style.css :root declares ${name}`);
  return value;
};
const RADII = ["card", "btn", "label", "s"];
/** In a look outside the page: the four sizes in px at the desk's default text size (16 px a rem), and the corners' values. */
const COPY = { sizes: new Set(["1", "2", "3", "4"].map((n) => `${parseFloat(token(`--fs-${n}`)) * 16}px`)), corners: new Set(RADII.map((n) => token(`--r-${n}`))) };

const SIZE = /^var\(--fs-[1-4]\)$/;
/** A size that may stand for one of the four: the parent's, or the third with iOS's floor under it (below 16 px, iOS zooms into a field). */
const SIZE_ALSO = new Set(["inherit", "max(var(--fs-3), 16px)"]);
const LENGTH = /^\d*\.?\d+(?:px|r?em|pt|%|vw|vh|ch|ex)$/;
/** Every colour CSS can name: hex, the colour functions, the named colours and the system colours (CSS Color 4). */
const HEX = "#[0-9a-f]{3,8}\\b";
const FUNCTIONS = "rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|light-dark";
const NAMED =
  "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral " +
  "cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange " +
  "darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey " +
  "dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo " +
  "ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink " +
  "lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine " +
  "mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose " +
  "moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru " +
  "pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue " +
  "slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen";
const SYSTEM =
  "accentcolor accentcolortext activetext buttonborder buttonface buttontext canvas canvastext field fieldtext graytext highlight highlighttext linktext " +
  "mark marktext selecteditem selecteditemtext visitedtext";
const COLOUR = new RegExp(`${HEX}|\\b(?:${FUNCTIONS})\\(|(?<![\\w-])(?:${`${NAMED} ${SYSTEM}`.split(" ").join("|")})(?![\\w(-])`, "i");
/**
 * The same in a script, where `color(` takes a colour space (a call of a function named color does not) and a named
 * colour is a word of a string; the system colours, also the names of elements (mark, canvas), are left to the CSS.
 */
const SCRIPT_COLOUR = new RegExp(
  `${HEX}|\\b(?:${FUNCTIONS.replace("|color|", "|")})\\(|\\bcolor\\(\\s*(?:srgb|srgb-linear|display-p3|a98-rgb|prophoto-rgb|rec2020|xyz|xyz-d50|xyz-d65)\\b|(["'\`])(?:[^"'\`]*\\s)?(?:${NAMED.split(" ").join("|")})(?:\\s[^"'\`]*)?\\1`,
  "i",
);
/** Where colours are declared: the desk's tokens, and the copies of them in the looks outside its page. */
const TOKEN_BLOCK = /^(?::root|:host|\[data-theme="dark"\])$/;
const RADIUS_PART = new RegExp(`^(?:0|50%|inherit|/|var\\(--r-(?:${RADII.join("|")})\\)|calc\\(var\\(--r-(?:${RADII.join("|")})\\) - [12]px\\))$`);
/** Corners that cannot come from a token, each with its reason. */
const RADIUS_ALLOWED: Record<string, string> = { "2px / calc(2px / var(--s))": "a dictation bar's round ends, divided by its own vertical scale" };

/** What breaks the scale in a stylesheet: sizes, weights, colours and corners outside the tokens (`copy`: their values in px). */
function offScale(css: string, copy = false): string[] {
  const bad: string[] = [];
  const isSize = (v: string) => (copy ? COPY.sizes.has(v) : SIZE.test(v));
  for (const { selector, property, value } of declarations(css)) {
    const v = value.replace(/\s*!important$/i, "");
    const at = `${selector} { ${property}: ${value} }`;
    if (property === "font-size" && !isSize(v) && !SIZE_ALSO.has(v)) bad.push(`a size off the four: ${at}`);
    if (property === "font" && v !== "inherit") {
      const [before = ""] = v.split("/");
      const parts = before.trim().split(/\s+/);
      if (!parts.some(isSize) || parts.some((p) => LENGTH.test(p) && !isSize(p))) bad.push(`a size off the four: ${at}`);
    }
    for (const w of property === "font-weight" ? [v] : property === "font" ? v.split(/\s+/).filter((p) => /^(?:\d{3}|bold|bolder|lighter)$/i.test(p)) : []) {
      if (w !== "400" && w !== "600") bad.push(`a weight other than 400 and 600: ${at}`);
    }
    if (!TOKEN_BLOCK.test(selector) && COLOUR.test(v)) bad.push(`a colour outside the tokens: ${at}`);
    if (property.includes("radius") && !RADIUS_ALLOWED[v] && !v.split(/\s+(?![^(]*\))/).every((p) => (copy ? COPY.corners.has(p) || /^(?:0|50%|inherit|\/)$/.test(p) : RADIUS_PART.test(p))))
      bad.push(`a corner off the tokens: ${at}`);
  }
  return bad;
}

/** The looks the desk draws outside its page, each read whole. */
const COPIES: { name: string; css: string }[] = [
  ...[...SHIM.matchAll(/const (\w*LOOK) = `([^`]*)`/g)].map((m) => ({ name: `review-shim.js ${m[1] ?? ""}`, css: m[2] ?? "" })),
  { name: "the options page (review-options.ts)", css: /<style>([\s\S]*?)<\/style>/.exec(renderOptionsPage("T", { questions: [] }, import.meta.dirname).html)?.[1] ?? "" },
];

/** Colours written outside a stylesheet, each with its reason: the rest come from the tokens. */
const COLOURS_ALLOWED: readonly Allowed[] = [
  { file: "color-rules.js", line: 'const PALETTE = /** @type {const} */ (["#14b8a6", "#c98a1a", "#ec4899", "#84cc16", "#a855f7"]);', reason: "providers' and projects' colours: data, a mark beside a name, none a state's hue" },
  { file: "color-rules.js", line: 'export const STATE_COLORS = /** @type {const} */ (["#4f46e5", "#8a90fb", "#0e8fcf", "#40b1ec", "#ee6a1a", "#fb8740", "#1f9d4f", "#42c977", "#cc2b2b", "#ff5c55"]);', reason: "the states' tokens, for a project's colour drawn to keep away from; the server reads them too" },
  { file: "color-rules.js", line: 'export const GROUNDS = /** @type {const} */ (["#f3f4f7", "#252a33"]);', reason: "the tokens a project's square stands on, for its colour drawn to be seen on them" },
  { file: "images.js", line: 'context.fillStyle = "#fff";', reason: "a JPEG's background for what was transparent: in the picture, not on the page" },
  { file: "theme.js", line: 'const BAR_COLORS = { light: "#ffffff", dark: "#13161c" };', reason: "the browser's bar, given --surface before style.css loads" },
  { file: "index.html", line: '<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">', reason: "the browser's bar, as theme.js" },
  { file: "index.html", line: '<meta name="theme-color" content="#13161c" media="(prefers-color-scheme: dark)">', reason: "the browser's bar, as theme.js" },
  { file: "unlock.html", line: '<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">', reason: "the browser's bar, as theme.js" },
  { file: "unlock.html", line: '<meta name="theme-color" content="#13161c" media="(prefers-color-scheme: dark)">', reason: "the browser's bar, as theme.js" },
];
/** The lines of the page's scripts and HTML that write a colour, the looks outside the page aside (offScale reads them). */
function colourLines(): { file: string; line: string }[] {
  const looks = COPIES.map((c) => c.css);
  return SOURCES.filter((f) => !f.endsWith(".css")).flatMap((file) => {
    let text = fs.readFileSync(path.join(WEB, file), "utf8");
    for (const look of looks) text = text.replace(look, "");
    return text.split("\n").filter((l) => SCRIPT_COLOUR.test(l)).map((l) => ({ file, line: l.trim() }));
  });
}

/** WCAG's relative luminance of a #rgb or #rrggbb colour. */
function luminance(hex: string): number {
  if (!/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex)) throw new Error(`not a #rgb or #rrggbb colour: "${hex}"; the contrast check reads only hex tokens`);
  const digits = hex.length === 4 ? [...hex.slice(1)].map((c) => c + c) : [hex.slice(1, 3), hex.slice(3, 5), hex.slice(5, 7)];
  const [r = 0, g = 0, b = 0] = digits.map((d) => parseInt(d, 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
};

describe("the identity's scale", () => {
  it("finds sizes, weights, colours and corners off the scale, and leaves the tokens alone", () => {
    for (const off of [
      ".a { font-size: 13px; }",
      ".a { font-size: .9em; }",
      ".a { font: 600 0.8125rem var(--sans); }",
      ".a { font: 600 var(--fs-2)/1.4 var(--sans); font-weight: 700; }",
      ".a { font: 650 var(--fs-2) var(--sans); }",
      ".a { font: bold var(--fs-2) var(--sans); }",
      ".a { font-weight: bolder; }",
      ".a { color: #fff; }",
      ".a { background: rgb(0 0 0 / .4); }",
      ".a { border: 1px solid white; }",
      ".a { color: indigo; }",
      ".a { background: WhiteSmoke; }",
      ".a { outline-color: rebeccapurple; }",
      ".a { background: Canvas; }",
      ".a { color: CanvasText; }",
      ".a { accent-color: AccentColor; }",
      ".a { box-shadow: 0 1px 2px hsl(0 0% 0%); }",
      ".a { border-radius: 7px; }",
      ".a { border-radius: var(--r-card) 3px; }",
      ".a { border-top-left-radius: 7px; }",
      ".a { border-start-end-radius: 3px; }",
      ".a { border-radius: calc(var(--r-s) + 9px); }",
    ]) assert.equal(offScale(off).length, 1, off);
    for (const fine of [
      ":root { --text: #161b26; --scrim: rgb(10 12 18 / .38); }",
      '[data-theme="dark"] { --text: #e6e8ec; }',
      ".a { font: 600 var(--fs-1)/1.3 var(--sans); white-space: nowrap; font-size: max(var(--fs-3), 16px); }",
      ".a { font: inherit; font-size: inherit; font-weight: 400; }",
      ".a { --mark: url(\"data:image/svg+xml,%3Csvg fill='white'%3E\"); color: color-mix(in srgb, var(--accent) 40%, transparent); }",
      '.a { content: "red"; transition: background-color var(--dur-2); animation: mark-turn 1s; rotate: calc(tan(1) * 1rad); }',
      "/* #fff in a comment */ .a { border-radius: 50%; } .b { border-radius: var(--r-card) var(--r-card) 0 0; } .c { border-radius: calc(var(--r-s) - 1px); }",
      ".a { border-top-left-radius: var(--r-s); }",
    ]) assert.deepEqual(offScale(fine), [], fine);
    // A look outside the page: the tokens' values in px.
    for (const off of [".a { font-size: 15px; }", ".a { font: 13px/1.4 system-ui; }", ".a { border-radius: 12px; }", ".a { color: #fff; }", ".a { font-weight: 700; }"]) assert.equal(offScale(off, true).length, 1, off);
    for (const fine of [":host { --text: #161b26; font: 14px/1.4 system-ui; }", ".a { font-size: 12px; border-radius: 8px; } .b { border-radius: 999px; } .c { font: 600 20px/1.2 system-ui; }"]) assert.deepEqual(offScale(fine, true), [], fine);
  });

  it("style.css keeps to the scale", () => {
    assert.deepEqual(offScale(STYLE), [], "use a token from style.css :root, or add one there when the identity gains it");
  });

  for (const { name, css } of COPIES) {
    it(`${name} keeps to the scale in px`, () => {
      assert.ok(css.length > 200, `${name} found`);
      assert.deepEqual(offScale(css, true), [], "use the values of style.css :root's tokens, and colours only as copies of them in its :root or :host");
    });
  }

  it("reads every look review-shim.js gives a page, one per style it writes", () => {
    const looks = COPIES.filter((c) => c.name.startsWith("review-shim.js")).length;
    assert.equal(looks, [...SHIM.matchAll(/\bstyle\.textContent = /g)].length, "name the look a style takes as a const ending in LOOK");
    assert.equal(looks, 2, "the shim's two looks: its controls and its switch");
  });

  it("writes colours outside the stylesheets only where the allowlist says why", () => {
    for (const off of ['x.style.color = "white";', 'b.style.border = "1px solid red";', 'c.fillStyle = "oklch(0.5 0.1 200)";', "c.fillStyle = `hwb(0 0% 0%)`;", 'c.fillStyle = "color(display-p3 1 0 0)";'])
      assert.ok(SCRIPT_COLOUR.test(off), off);
    for (const fine of ["return color(name);", 'h("mark", { class: "cp-mark" })', "a stopped one's mark's colour", 'document.createElement("canvas")']) assert.ok(!SCRIPT_COLOUR.test(fine), fine);
    const lines = colourLines();
    const bad = lines.filter((l) => !COLOURS_ALLOWED.some((a) => a.file === l.file && a.line === l.line));
    assert.deepEqual(bad, [], "take the colour from a token, or add an allowlist entry with a reason");
    const stale = COLOURS_ALLOWED.filter((a) => !lines.some((l) => l.file === a.file && l.line === a.line));
    assert.deepEqual(stale, [], "remove the stale allowlist entry");
  });

  it("draws words in 4.5:1 on every surface and on a search hit, and a hover on what floats differs from it, in both themes", () => {
    const dark = new Map(declarations(STYLE).filter((d) => d.selector === '[data-theme="dark"]').map((d) => [d.property, d.value]));
    const low: string[] = [];
    for (const [theme, tokens] of [["light", ROOT], ["dark", new Map([...ROOT, ...dark])]] as const) {
      const of = (name: string) => tokens.get(name) ?? "";
      // --done as text is 3.5:1 on white: today's state colour, kept by the owner; it stands beside a word or mark.
      for (const fg of ["--text", "--muted", "--accent", "--danger"])
        for (const bg of ["--bg", "--surface", "--surface-2", "--raise"]) {
          const ratio = contrast(of(fg), of(bg));
          if (ratio < 4.5) low.push(`${theme}: ${fg} ${of(fg)} on ${bg} ${of(bg)} is ${ratio.toFixed(2)}`);
        }
      // A search hit (mark, ::highlight(find)): its words in --text on a neutral wash.
      const hit = contrast(of("--text"), of("--border-strong"));
      if (hit < 4.5) low.push(`${theme}: a search hit, --text on --border-strong, is ${hit.toFixed(2)}`);
      if (of("--raise") === of("--surface-2")) low.push(`${theme}: --raise is --surface-2, the hover of a menu's rows`);
    }
    assert.deepEqual(low, []);
  });

  it("keeps a project's drawn colour from the states' tokens as they are, and seen on the hardest surface of each theme", () => {
    const dark = new Map(declarations(STYLE).filter((d) => d.selector === '[data-theme="dark"]').map((d) => [d.property, d.value]));
    assert.deepEqual([...STATE_COLORS], ["--accent", "--todo", "--doing", "--done", "--danger"].flatMap((name) => [ROOT.get(name), dark.get(name)]), "color-rules.js STATE_COLORS");
    const hardest = (tokens: Map<string, string>, on: string) => ["--bg", "--surface", "--surface-2", "--raise"].map((name) => tokens.get(name) ?? "").sort((a, b) => contrast(a, on) - contrast(b, on))[0];
    assert.deepEqual([...GROUNDS], [hardest(ROOT, "#000"), hardest(dark, "#fff")], "color-rules.js GROUNDS");
  });

  it("style.css :root declares the four sizes", () => {
    assert.deepEqual([...STYLE.matchAll(/--fs-(\d):/g)].map((m) => m[1]), ["1", "2", "3", "4"]);
  });
});
