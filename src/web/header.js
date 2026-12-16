// @ts-check
// The header: the project filter, the alerts menu's warnings and the display menu; and the status line under it.
import { byId, h, icon, patch } from "./dom.js";
import { TEXT } from "./text.js";
import { renderClosed } from "./closed.js";
import { clockAt, gb } from "./format.js";
import { markCut } from "./layout.js";
import { projectMark } from "./pieces.js";
import { mergedOf, openProject, projectsInView, sum, worthWarning } from "./projects.js";
import { statusLine } from "./server.js";
import { chooseProjects, data, page, projectNames, pushedCount, ui, waitingOnYou } from "./state.js";

export function renderHeader() {
  const n = waitingOnYou().count;
  const names = projectNames();
  // A project no longer offered leaves the choice, as does every one once the filter hides; before the first data, nothing is known.
  if (ui.loaded) {
    const kept = names.length < 2 ? [] : [...ui.projects].filter((n) => names.includes(n));
    if (kept.length !== ui.projects.size) chooseProjects(kept);
  }
  const projects = byId("projects");
  projects.setAttribute("aria-label", TEXT.projectsLabel);
  projects.hidden = names.length < 2;
  /** Each project toggles on its own; All clears the choice. @param {string | null} name */
  const choose = (name) => {
    const chosen = new Set(ui.projects);
    if (name === null) chosen.clear();
    else if (!chosen.delete(name)) chosen.add(name);
    chooseProjects(chosen);
    page.render({ instant: true });
  };
  patch(
    projects,
    ...[null, ...names].map((name) =>
      h("button", { "data-key": name ?? "", "aria-pressed": String(name === null ? ui.projects.size === 0 : ui.projects.has(name)), title: name, onclick: () => choose(name) }, name ? projectMark(name) : TEXT.allProjects),
    ),
  );
  renderClosed();
  document.title = n ? `(${n}) ${TEXT.appName}` : TEXT.appName;
  appBadge(pushedCount());
  renderWarnings();
  fitProjects();
  markCut(projects);
}

// Same query as style.css: a portrait phone, whose header takes two rows.
const PORTRAIT = matchMedia("(max-width: 700px) and (min-height: 501px)");
let projectsTried = "";
/** How the product's mark gives way on a narrow first row (style.css): whole, without its logo, else without its name. */
const MARK = /** @type {const} */ (["", "no-logo", "no-name"]);
/**
 * On a portrait phone, the product's mark and its menus (New session, Sessions, the bell, Display) share the first row,
 * the mark drawn the first of its ways in which they fit: the name stays while it can, the logo while the name cannot.
 * The projects (and Closed, their last entry) go up beside them when they fit there whole, without the logo if that is
 * what makes them fit (never without the name for them); else they keep a row of their own.
 */
function fitProjects() {
  const header = /** @type {HTMLElement} */ (document.querySelector("header.top"));
  const projects = byId("projects");
  const closed = byId("closed");
  const sessions = byId("sessions");
  const tried = [PORTRAIT.matches, projects.hidden, innerWidth, document.documentElement.style.fontSize, projects.textContent, [...ui.projects].join(","), closed.hidden ? "" : closed.textContent, sessions.hidden ? "" : sessions.textContent, byId("alerts").dataset.warnings ?? ""].join("|");
  if (tried === projectsTried) return;
  projectsTried = tried;
  /** @param {number} at */
  const drawMark = (at) => MARK.forEach((way, i) => way && header.classList.toggle(way, i === at));
  header.classList.remove("projects-up");
  drawMark(0);
  if (!PORTRAIT.matches) return;
  const firstRowEnd = () => header.querySelector(".brand")?.getBoundingClientRect().bottom ?? 0;
  /** The first of the mark's ways from `from` to `to` with `els` on its row, drawn; -1 when none, `to` drawn. @param {HTMLElement[]} els @param {number} from @param {number} to */
  const firstFit = (els, from, to) => {
    for (let at = from; at <= to; at++) {
      drawMark(at);
      if (els.every((el) => el.hidden || el.getBoundingClientRect().top < firstRowEnd())) return at;
    }
    return -1;
  };
  const menus = [byId("new-session"), sessions, byId("alerts"), byId("theme")];
  const menusFit = firstFit(menus, 0, MARK.length - 1);
  if (projects.hidden && closed.hidden) return;
  const mark = menusFit < 0 ? MARK.length - 1 : menusFit;
  header.classList.add("projects-up");
  if (firstFit([projects, closed, ...menus], mark, Math.max(mark, MARK.indexOf("no-logo"))) >= 0) return;
  header.classList.remove("projects-up");
  drawMark(mark);
}
addEventListener("resize", fitProjects);

let badgeShown = -1;
/** The count on the icon of the desk installed as an app: what a push sets it to, so it never jumps between the two. @param {number} n */
function appBadge(n) {
  if (n === badgeShown || !("setAppBadge" in navigator)) return;
  badgeShown = n;
  (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {}); // refused outside an installed app or without notification permission; the title still counts
}

/**
 * A warning about the machine, the account's plan or a project, a row of the alerts menu. One with `open`
 * opens what it names.
 * @typedef {{ text: string, warn: boolean, title?: string, detail?: string, open?: () => void }} Warning
 */
/** @param {string} text @param {boolean} warn @param {Omit<Partial<Warning>, "text" | "warn">} [more] @returns {Warning} */
const warning = (text, warn, more = {}) => ({ text, warn, ...more });

/** The warnings, in their order. */
function warnings() {
  const t = TEXT.limitForecast;
  return [
    ...(data.problems.length ? [warning(TEXT.problems(data.problems.length), true, { title: data.problems.join("\n"), detail: data.problems.join("\n") })] : []),
    ...data.disk.map((d) => warning(TEXT.disk(gb(d.freeBytes), d.projects.join(", ")), true, { title: d.dir })),
    ...data.machine.map((m) => warning(m.reading === "memory" ? TEXT.machine.memory(gb(m.value), gb(m.limit)) : TEXT.machine[m.reading](m.value, m.limit), true)),
    // A window that runs out before its reset warns; how full one gets by its reset only informs.
    ...data.planForecasts.map((f) => (f.fullAt !== undefined ? warning(t.out(f.label, t.pace[f.pace], clockAt(f.fullAt), clockAt(f.resetsAt)), true) : warning(t.high(f.label, t.pace[f.pace], f.atReset, clockAt(f.resetsAt)), false))),
    ...projectsInView()
      .filter((p) => worthWarning(p))
      .map((p) => {
        const m = mergedOf(p);
        return warning(TEXT.worktreeChip(p.name, gb(p.totalBytes), m.length, gb(sum(m))), true, { open: () => openProject(p.id) });
      }),
  ];
}

/**
 * The warnings, under the switches of the alerts menu, a row each; the bell counts those that warn. A row that
 * opens something closes the menu first.
 */
function renderWarnings() {
  const all = warnings();
  const loud = all.filter((w) => w.warn).length;
  const bell = byId("alerts");
  if (loud) {
    bell.dataset.warnings = TEXT.warnings.count(loud);
    bell.dataset.count = String(loud);
  } else {
    delete bell.dataset.warnings;
    delete bell.dataset.count;
  }
  const t = TEXT.warnings;
  /** @param {Warning} w */
  const row = (w) => {
    const what = h("span", { class: "alert-what" }, h("span", {}, w.text), w.detail ? h("span", { class: "alert-detail" }, w.detail) : null);
    const cls = `alert-row${w.warn ? " warn" : ""}`;
    const open = w.open;
    return open ? h("button", { class: cls, title: w.title, "data-closes-menu": "", onclick: open }, what, icon("chev")) : h("div", { class: cls, title: w.title }, what);
  };
  patch(byId("warnings"), all.length ? [h("h3", { class: "menu-h" }, loud ? t.count(loud) : t.title), h("div", { class: "alert-list" }, all.map(row))] : null);
  byId("warnings-said").textContent = loud ? t.count(loud) : "";
}

/** The status line under the header: the desk out of reach, or a failure or notice nothing else on the page stands for. */
export function renderStatus() {
  patch(byId("status"), statusLine("bar-status"));
}

const THEMES = /** @type {const} */ (["auto", "light", "dark"]);
/** The display menu: theme and text size, each kept in this browser. */
export function renderDisplay() {
  const root = document.documentElement;
  const shown = root.dataset.theme;
  applyDisplay();
  if (root.dataset.theme !== shown) {
    // The colours change in one frame: transitions held for it, so no control fades on its own.
    root.classList.add("theme-switching");
    requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove("theme-switching")));
  }
  const theme = THEMES.find((x) => x === localStorage.getItem(THEME_KEY)) ?? "auto";
  const sizes = Object.keys(TEXT_SIZES);
  const size = sizes.find((x) => x === localStorage.getItem(TEXT_KEY)) ?? "normal";
  const button = byId("theme");
  button.title = TEXT.display.title;
  button.setAttribute("aria-label", TEXT.display.title);
  // Settings, not a light/dark switch: the menu holds the theme and the text size.
  button.replaceChildren(icon("sliders"), h("span", { class: "lbl" }, TEXT.display.title));
  const menu = byId("display-menu");
  // Made once; a choice only moves the pressed state, so the focus stays on the button chosen.
  if (!menu.childElementCount) {
    /** @param {string} key @param {string} value @param {Node | string} text @param {string} [name] */
    const choice = (key, value, text, name) =>
      h("button", { "data-pref": key, "data-value": value, "aria-label": name, title: name, onclick: () => (localStorage.setItem(key, value), renderDisplay()) }, text);
    menu.replaceChildren(
      h("div", { class: "menu-row" }, h("span", {}, TEXT.display.theme), h("div", { class: "seg" }, THEMES.map((t) => choice(THEME_KEY, t, h("span", { class: "row-i" }, icon(t === "auto" ? "auto" : t === "light" ? "sun" : "moon"), TEXT.theme[t]))))),
      h("div", { class: "menu-row" }, h("span", {}, TEXT.display.text), h("div", { class: "seg sizes" }, sizes.map((k, i) => choice(TEXT_KEY, k, h("span", { class: `a${i}` }, "A"), TEXT.display.sizes(k))))),
    );
  }
  /** @type {Record<string, string>} */
  const chosen = { [THEME_KEY]: theme, [TEXT_KEY]: size };
  for (const b of menu.querySelectorAll("button[data-pref]")) if (b instanceof HTMLElement) b.setAttribute("aria-pressed", String(chosen[b.dataset.pref ?? ""] === b.dataset.value));
  fitProjects(); // a text size changes the projects' width
}
