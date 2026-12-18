// @ts-check
// Projects' and providers' colours. A project's is drawn at random once and kept with its board (src/board/color.ts);
// one whose board keeps none shows a colour worked out from its name. Distances are OKLab's: about 0.02 is just seen.

/** Providers' marks, and the first tries of a project with no colour kept: none near a state's, so a square never reads as one. */
const PALETTE = /** @type {const} */ (["#14b8a6", "#c98a1a", "#ec4899", "#84cc16", "#a855f7"]);
/** style.css's --accent, --todo, --doing, --done and --danger, in the light theme and the dark (style-rules.test.ts checks them); --blocked is grey (MIN_CHROMA). */
export const STATE_COLORS = /** @type {const} */ (["#4f46e5", "#8a90fb", "#0e8fcf", "#40b1ec", "#ee6a1a", "#fb8740", "#1f9d4f", "#42c977", "#cc2b2b", "#ff5c55"]);
/** What a square stands on where it is hardest to see: the light theme's --bg and the dark one's --raise (style-rules.test.ts checks them). */
export const GROUNDS = /** @type {const} */ (["#f3f4f7", "#252a33"]);
/** The contrast a colour drawn has with both GROUNDS at least: WCAG's for a mark that is not text. */
export const MIN_CONTRAST = 3;
/** How many degrees a colour drawn is from the hue of every state at least, however light or dark: the nearest the palette comes to one. */
export const HUE_GAP = 20;
/** How much colour one drawn has at least (OKLCH's chroma; --blocked's is 0.03): less reads as grey. */
export const MIN_CHROMA = 0.08;
/** How far from every other project's a colour worked out from a name is, while there is one that far. */
export const FAR_ENOUGH = 0.06;
/** The colours within the limits a draw chooses among, and how many it looks at to find them: about one in thirteen is within. */
const CANDIDATES = 256;
const DRAWS_MAX = 20_000;

/** A colour as a project's is written, read and put in a style. */
export const HEX_COLOR = /^#[0-9a-f]{6}$/;

/** A number of 32 bits for a text, the same on every device. @param {string} text */
const hashOf = (text) => [...text].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);
/** The palette from where a text falls in it on. @param {string} text */
export function paletteFrom(text) {
  const slot = hashOf(text) % PALETTE.length;
  return [...PALETTE.slice(slot), ...PALETTE.slice(0, slot)];
}
/** A provider's colour. @param {string} text */
export const color = (text) => paletteFrom(text)[0] ?? PALETTE[0];

/** A #rrggbb colour's linear red, green and blue, 0 to 1. @param {string} hex @returns {[number, number, number]} */
function linear(hex) {
  const channel = (/** @type {number} */ at) => {
    const c = parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return [channel(1), channel(3), channel(5)];
}
/** @param {string} hex WCAG's relative luminance */
function luminance(hex) {
  const [r, g, b] = linear(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** WCAG's contrast of two luminances. @param {number} a @param {number} b */
const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
/** WCAG's contrast of two #rrggbb colours. @param {string} a @param {string} b */
export const contrast = (a, b) => ratio(luminance(a), luminance(b));
/** @typedef {readonly [number, number, number]} Lab */
/** A #rrggbb colour in OKLab (Björn Ottosson's matrices). @param {string} hex @returns {Lab} */
function labOf(hex) {
  const [r, g, b] = linear(hex);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
/** How far a colour is from the nearest of `others`; Infinity with none. @param {string} hex @param {readonly Lab[]} others */
function gapOf(hex, others) {
  const [l, a, b] = labOf(hex);
  return Math.min(...others.map(([x, y, z]) => Math.hypot(l - x, a - y, b - z)));
}
/** How far apart two #rrggbb colours look. @param {string} a @param {string} b */
export const distance = (a, b) => gapOf(a, [labOf(b)]);

/** A colour's hue, in degrees. @param {Lab} lab */
const hueOf = ([, a, b]) => (Math.atan2(b, a) * 180) / Math.PI;
const GROUND_LIGHTS = GROUNDS.map(luminance);
const STATE_HUES = STATE_COLORS.map((hex) => hueOf(labOf(hex)));
/** Whether a colour may be drawn for a project: seen on both themes, and no state's. @param {string} hex */
export function withinLimits(hex) {
  const light = luminance(hex);
  if (GROUND_LIGHTS.some((ground) => ratio(light, ground) < MIN_CONTRAST)) return false;
  const lab = labOf(hex);
  const hue = hueOf(lab);
  return Math.hypot(lab[1], lab[2]) >= MIN_CHROMA && STATE_HUES.every((state) => Math.abs(((hue - state + 540) % 360) - 180) >= HUE_GAP);
}

/**
 * A colour drawn at random within the limits: of CANDIDATES, the one farthest from every one `taken`, or the first
 * `enough` away from them.
 * @param {readonly string[]} taken @param {() => number} random 0 to 1, as Math.random @param {number} [enough]
 */
export function pickColor(taken, random, enough = Infinity) {
  const others = taken.map(labOf);
  let best = "";
  let farthest = -1;
  for (let draws = 0, found = 0; draws < DRAWS_MAX && found < CANDIDATES && farthest < enough; draws++) {
    const hex = `#${Math.floor(random() * 0x1000000).toString(16).padStart(6, "0")}`;
    if (!withinLimits(hex)) continue;
    found++;
    const gap = gapOf(hex, others);
    if (gap > farthest) [best, farthest] = [hex, gap];
  }
  if (best === "") throw new Error(`none of ${DRAWS_MAX} colours drawn in a row is within the limits of a project's: a bug of agent-desk, not bad luck`);
  return best;
}

/** Numbers as Math.random gives, the same ones for the same text on every device (mulberry32). @param {string} text */
function seeded(text) {
  let state = hashOf(text);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
/** The colour of a project that keeps none, from its name: the palette's from its slot on, else one drawn, far enough from those `taken`. @param {string} name @param {readonly string[]} taken */
export function nameColor(name, taken) {
  const others = taken.map(labOf);
  return paletteFrom(name).find((hex) => gapOf(hex, others) >= FAR_ENOUGH) ?? pickColor(taken, seeded(name), FAR_ENOUGH);
}
/**
 * Every project's colour: the one `kept` with its board, or one from its name (nameColor), away from the kept ones and
 * from those of the names before it, in an order no session's age or end changes.
 * @param {Readonly<Record<string, string>>} kept by project @param {Iterable<string>} names @returns {Map<string, string>}
 */
export function projectColors(kept, names) {
  const colors = new Map(Object.entries(kept));
  for (const name of [...new Set(names)].sort()) if (!colors.has(name)) colors.set(name, nameColor(name, [...colors.values()]));
  return colors;
}
