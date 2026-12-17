// @ts-check
// Session control: the tmux keys the desk may send a session, ending its process, and forgetting it once
// it ended, each after a confirming click.
import { codePointMarks, dialog, h, icon } from "./dom.js";
import { TEXT } from "./text.js";
import { bar, copy, copyClicked } from "./pieces.js";
import { post, run } from "./server.js";
import { asksOf, data, isLive, shownSession, ui } from "./state.js";
import { stamp } from "./format.js";
import { COARSE } from "./layout.js";
import { SHELL_LINE_MAX, shellLineProblem } from "./input-rules.js";
import { coldResume, suggestionOf } from "./suggest.js";
import { cardCarrying } from "./board-status.js";
import { openStart } from "./start.js";

/** @typedef {import("../core/protocol.ts").Session} Session */
/** @typedef {import("../core/protocol.ts").Metrics} Metrics */
/** @typedef {import("../core/protocol.ts").DeskCommand} DeskCommand */

/**
 * What the desk last typed of `command` into the session, while no turn has ended since: until the
 * session has acted on it, its button says it was sent, so it is not sent twice.
 * @param {Session} s @param {DeskCommand} command
 */
export function sentOf(s, command) {
  const sent = s.deskSent?.[command];
  return sent && sent.at > (s.turnEndedAt ?? "") ? sent : null;
}
/** @param {string} at */
const sentMark = (at) => h("span", { class: "sent-mark", title: TEXT.control.sentMarkHint(stamp(at)) }, icon("check"), TEXT.control.sentMark(stamp(at)));

/** The last shell command shown runnable, kept so its block can show it was sent after the server dropped it. */
let shownShell = { key: "", text: "" };
/**
 * The last click on a runnable command: another on it within DOUBLE_MS makes a double click, or a double tap.
 * Clicks are timed by their events' timeStamp, when they happened: a busy page runs one late, and the
 * time it runs would split a quick double click, or let a click made during HOLD_MS press Run.
 */
let lastClick = { key: "", at: 0 };
const DOUBLE_MS = 500;
/** How long Run stays inert once the confirmation opens, so the clicks or taps that opened it cannot press it. */
const HOLD_MS = 1000;
/** Whether Run, its confirmation on screen since `at` (Infinity until drawn), is still inert at `t` (performance.now()'s clock, as events' timeStamp). @param {number} at @param {number} t */
const holding = (at, t) => t - at < HOLD_MS;

/**
 * The reply's code block holding the shell command the session asked for, made runnable: a double
 * click on it (a double tap on a phone), or Run under it, opens a confirmation in its place that shows
 * the command whole, with Run and Cancel; only that Run types it.
 * @param {Session} s @param {string} shell @param {() => void} redraw
 * @param {string} key one per command asked: the one it was fired under, once the server dropped the command
 */
function runnableCommand(s, shell, redraw, key) {
  shownShell = { key, text: shell };
  const t = TEXT.control;
  const fired = ui.fired?.key === key ? ui.fired.state : null;
  const opened = !fired && ui.confirmShell?.key === key ? ui.confirmShell : null;
  const confirm = () => {
    // Held until drawn: a click made before the confirmation was on screen finds Run inert, however long the
    // page took to run the opening click or to draw it. The clock starts in the frame after the one that drew it.
    const shown = { key, at: Infinity };
    ui.confirmShell = shown;
    const release = () => {
      if (ui.confirmShell !== shown) return;
      // A timer can fire up to 1 ms early, and no other redraw would free Run.
      if (holding(shown.at, performance.now())) setTimeout(release, Math.max(1, Math.ceil(HOLD_MS - (performance.now() - shown.at))));
      else redraw();
    };
    // A hidden tab gets no frames: it closes the confirmation instead (window.js).
    requestAnimationFrame(() => requestAnimationFrame(() => ui.confirmShell === shown && ((shown.at = performance.now()), setTimeout(release, HOLD_MS))));
    redraw();
    // The first click's "Copied" goes: the block now asks to run the command, shown whole.
    for (const mark of document.querySelectorAll(".shell-run.confirming .said")) mark.remove();
    /** @type {HTMLElement | null} */ (document.querySelector(".shell-run.confirming [data-key=shell-cancel]"))?.focus({ preventScroll: true });
  };
  if (opened) {
    const held = holding(opened.at, performance.now());
    const cancel = () => ((ui.confirmShell = null), redraw());
    /** @param {Event} e */
    const go = (e) => {
      if (holding(opened.at, e.timeStamp)) return; // read now: its clock starts after this was drawn
      ui.confirmShell = null;
      // Its block stays on the page as the confirmation closes: a failure is said under it.
      const block = e.currentTarget instanceof Element ? e.currentTarget.closest(".shell-run") : null;
      fire(key, () => post(`/api/sessions/${s.id}/keys`, { action: "shell", command: shell }), redraw, block);
    };
    const marked = markedCommand(shell);
    return h(
      "div",
      { class: "shell-run confirming", "data-key": "shell-run", "data-no-said": "", role: "group", "aria-label": t.shellConfirm },
      h("p", { class: "shell-ask" }, h("b", {}, t.shellConfirm), " ", t.shellCheck, marked.some((p) => typeof p !== "string") ? [" ", t.shellNotAscii] : null),
      h("pre", { class: "shell-cmd" }, marked),
      // Run at the far end, never where the clicks that opened it were: one more by habit finds Cancel or nothing.
      h("div", { class: "shell-foot" }, h("button", { class: "secondary", "data-key": "shell-cancel", onclick: cancel }, t.shellCancel), h("button", { class: "primary shell-go", "data-key": "shell-go", disabled: held, onclick: go }, t.shellGo)),
    );
  }
  /** @param {Event} e */
  const clicked = (e) => {
    const at = e.timeStamp;
    if (lastClick.key === key && at - lastClick.at < DOUBLE_MS) {
      lastClick = { key: "", at: 0 };
      return confirm();
    }
    lastClick = { key, at };
    if (e.currentTarget instanceof Element) copyClicked(e.currentTarget); // as every code block
  };
  const twice = COARSE.matches ? t.shellTapTwice : t.shellClickTwice;
  return h(
    "div",
    { class: "shell-run", "data-key": "shell-run" },
    h("pre", { class: "shell-cmd", onclick: fired ? null : clicked }, shell),
    h(
      "div",
      { class: "shell-foot" },
      fired
        ? h("span", { class: `shell-fired ${fired}`, role: "status" }, fired === "sent" ? icon("check") : null, t.fired[fired])
        : [h("button", { class: "secondary", "data-key": "shell", title: t.shellHint, onclick: confirm }, t.shellRun), h("span", { class: "faint" }, twice)],
    ),
  );
}

/**
 * The command as typed, each character outside ASCII in a mark that shows its code point after it:
 * some look like others (а, U+0430, is not a).
 * @param {string} shell
 */
const markedCommand = (shell) => codePointMarks(shell, [...shell.matchAll(/[^\x00-\x7f]/gu)].map((m) => ({ at: m.index, char: m[0] })));

/**
 * Why the desk cannot type into the session's terminal, and what would let it; null when it can.
 * @param {Session} s @returns {{ why: string, how?: string } | null}
 */
export function cannotType(s) {
  const t = TEXT.control.blocked;
  // A session that is over first: tmux would not help it.
  if (s.state === "ended") return { why: t.ended };
  if (!isLive(s)) return { why: t.gone };
  return s.tmux ? null : { why: t.tmux, how: t.tmuxHow };
}

/**
 * Why the desk cannot type `line`, a one-line `! ` block of the session's last reply, into its terminal; null
 * when nothing on the page tells why (the session no longer asks for it, or its tool never says it asks).
 * @param {Session} s @param {string} line @returns {{ why: string, how?: string } | null}
 */
function shellBlocked(s, line) {
  const t = TEXT.control.blocked;
  const blocked = cannotType(s);
  if (blocked) return blocked;
  const problem = shellLineProblem(line);
  if (problem) return { why: problem === "long" ? t.long(SHELL_LINE_MAX) : t[problem] };
  if (s.state !== "waiting") return { why: t.waiting };
  if (data.checking.includes(s.id)) return { why: t.checking };
  return null;
}

/**
 * A `! ` block the desk cannot run, in the look of one it can: the command, Copy, and why it does not run.
 * @param {string} line @param {{ why: string, how?: string }} blocked
 */
function blockedCommand(line, { why, how }) {
  return h(
    "div",
    { class: "shell-run blocked", "data-key": "shell-run" },
    h("pre", { class: "shell-cmd", "data-copy": "" }, line),
    h(
      "div",
      { class: "shell-foot" },
      h("button", { class: "secondary", type: "button", "data-key": "shell-copy", onclick: (/** @type {Event} */ e) => e.currentTarget instanceof Element && copy(line, e.currentTarget) }, icon("copy"), TEXT.copy),
      h("span", { class: "shell-why" }, why),
    ),
    how ? h("p", { class: "shell-how faint" }, how) : null,
  );
}

/**
 * Makes the code block holding the shell command the session asks for runnable (runnableCommand),
 * in the reply that ended its turn and while it waits live in tmux, its turn-end checks done; once sent,
 * until its outcome has shown. The `! ` block of that reply it asks to run, when the desk cannot run it, says why (shellBlocked).
 * @param {Session} s @param {Node[]} view @param {() => void} redraw
 */
export function runnableShell(s, view, redraw) {
  // Waiting while the checks at its turn's end still run is not waiting yet: they may send it back to work.
  const asked = s.tmux && s.state === "waiting" && isLive(s) && !data.checking.includes(s.id) ? (s.shellSuggestion?.text ?? "") : "";
  const firing = ui.fired?.key === shownShell.key && shownShell.key.startsWith(`${s.id} shell `) ? shownShell.text : "";
  const sent = sentOf(s, "shell");
  const shell = asked || firing || (sent?.text ?? "");
  // The session's own last reply, which asked for it: a block the developer or an agent wrote never runs.
  const reply = view.filter((n) => n instanceof Element && n.matches(".msg.from-session:not(.step)")).at(-1);
  const blocks = reply instanceof Element ? [...reply.querySelectorAll("pre[data-copy]")].reverse() : [];
  const block = shell ? blocks.find((b) => b.textContent === shell) : undefined;
  if (!block) {
    // The block its tool took as the request, else the reply's only one-line `! ` block (its tool skips one it
    // could not type): one of several, such as git's "! [rejected]" lines, was not asked to be run.
    const lines = blocks.filter((b) => /^! [^\n]*$/.test((b.textContent ?? "").trim()));
    const suggested = s.shellSuggestion?.text;
    const asks = suggested ? lines.find((b) => (b.textContent ?? "").trim() === suggested) : lines.length === 1 ? lines[0] : undefined;
    const line = (asks?.textContent ?? "").trim();
    const blocked = asks ? shellBlocked(s, line) : null;
    if (asks && blocked) asks.replaceWith(blockedCommand(line, blocked));
    return view;
  }
  // Sent: the server dropped the command, so the block keeps the key it was fired under.
  if (asked || firing) block.replaceWith(runnableCommand(s, shell, redraw, asked ? `${s.id} shell ${s.shellSuggestion?.at ?? ""}` : shownShell.key));
  else if (sent) {
    const done = h("div", { class: "shell-sent" });
    block.replaceWith(done);
    done.append(block, sentMark(sent.at));
  }
  return view;
}

/**
 * A button that acts only on a second click within a few seconds (`askMs`), so a stray click does nothing. Armed in
 * `ui`, not in the button: what shows it redraws as the session changes.
 * @param {{ key: string, id: string, text: string, ask: string, act: () => Promise<unknown>, redraw: () => void, askName?: string, cls?: string, title?: string, idle?: import("./dom.js").Child, sentAt?: string, done?: string, askMs?: number }} b
 * `key`: one per record and action; `ask`: the armed button's question; `askName`: it said in full to a screen reader, when drawn short; `redraw`: draws what shows it;
 * `idle`: what it shows unarmed, when not `text` (which stays its accessible name); `sentAt`: when
 * what it sends was sent already, marked on it; `done`: what it says once it went, when not "Sent"; `askMs`: how
 * long it waits for the confirming click
 */
export function armedButton({ key, id, text, ask, askName = ask, act, redraw, cls = "secondary", title, idle, sentAt, done = TEXT.control.fired.sent, askMs = ARM_MS }) {
  /** @param {Event} e */
  const click = (e) => {
    if (!isArmed(key)) {
      const until = Date.now() + askMs;
      ui.armed = { key, until, inMenu: e.currentTarget instanceof Element && e.currentTarget.closest(".menu[data-drawn]") !== null };
      setTimeout(() => {
        if (ui.armed?.until !== until) return;
        ui.armed = null;
        redraw();
      }, askMs);
      return redraw();
    }
    ui.armed = null;
    // Under a session window's head (its facts line or its row of actions) or a project's header, when it is one of their
    // actions: a note inside would scroll away with them, or go with the header's menu.
    fire(key, act, redraw, e.currentTarget instanceof Element ? (e.currentTarget.closest("dialog.sess .dhead > *, .pv-ph") ?? e.currentTarget) : null);
  };
  const on = isArmed(key);
  const fired = ui.fired?.key === key ? ui.fired.state : null;
  const said = fired === "sent" ? done : fired ? TEXT.control.fired[fired] : "";
  // Every label shares one cell, so a tap changes the words, not the button's width under the pointer.
  return h(
    "button",
    {
      class: `${cls} arm${on ? " armed" : ""}${fired ? ` fired ${fired}` : ""}`,
      "data-key": id,
      style: `--ask-for: ${askMs}ms`,
      "aria-label": fired ? said : on ? askName : sentAt ? `${text} · ${TEXT.control.sentMarkHint(stamp(sentAt))}` : text,
      "aria-busy": fired === "sending" ? "true" : null,
      title,
      onclick: fired === "sending" ? null : click,
    },
    h(
      "span",
      { class: "arm-lbl", "aria-hidden": "true" },
      h("span", { class: "arm-idle" }, idle ?? text, sentAt ? sentMark(sentAt) : null),
      h("span", { class: "arm-ask" }, ask),
      fired ? h("span", { class: "arm-done" }, fired === "sent" ? icon("check") : null, said) : null,
    ),
  );
}
/** Whether the control `key` names waits for its confirming click. @param {string} key */
const isArmed = (key) => ui.armed?.key === key && ui.armed.until > Date.now();
/** How long a confirmed control shows how it went. */
const FIRED_MS = 2500;

/**
 * Sends what a control was confirmed for. It shows on the control itself (`ui.fired`): sending, then
 * sent or not for FIRED_MS, and why not in a note under `at`, the element it was confirmed from.
 * @param {string} key the control's @param {() => Promise<unknown>} act @param {() => void} redraw @param {Element | null} at
 */
function fire(key, act, redraw, at) {
  const fired = { key, state: /** @type {"sending" | "sent" | "failed"} */ ("sending") };
  ui.fired = fired;
  redraw();
  /** @param {"sent" | "failed"} state */
  const settle = (state) => {
    fired.state = state;
    redraw();
    setTimeout(() => ui.fired === fired && ((ui.fired = null), redraw()), FIRED_MS);
  };
  run(
    act().then(
      () => settle("sent"),
      (/** @type {Error} */ e) => {
        settle("failed");
        throw e; // run() says why under `at`
      },
    ),
    undefined,
    at,
  );
}

/**
 * Forgetting a session that ended or whose process is gone: it leaves the desk at once, what it
 * asked dismissed, its results and decisions kept in the store. Never offered for a live session.
 * @param {Session} s @param {() => void} redraw
 */
export function forgetButton(s, redraw) {
  if (isLive(s)) return null;
  const t = TEXT.control;
  // Forgotten, it leaves the desk: its card goes, and its window closes.
  const act = () =>
    post(`/api/sessions/${encodeURIComponent(s.id)}/forget`, {}).then(() => {
      if (shownSession() === s.id) dialog("session").close();
    });
  return armedButton({ key: `${s.id} forget`, id: "forget", text: t.forget, ask: t.forgetConfirm, act, redraw, title: t.forgetHint });
}

/**
 * A tmux key of the fixed list as a button, sent after its confirming click.
 * @param {Session} s @param {() => void} redraw @param {string} action @param {string} text
 * @param {{ ask?: string, title?: string, cls?: string, idle?: import("./dom.js").Child }} [how]
 */
const keyButton = (s, redraw, action, text, { ask = TEXT.control.confirm(text), title, cls, idle } = {}) =>
  armedButton({ key: `${s.id} ${action}`, id: action, text, ask, askName: TEXT.control.confirm(text), title, redraw, cls, idle, act: () => post(`/api/sessions/${s.id}/keys`, { action }) });

/**
 * /compact, typed into a live session's terminal after a confirming click: a small button beside the context it frees
 * (contextGauge). With the instructions the session suggested it types them too, read whole in compactWith's row while
 * it asks, for as long as they take to read, up to ASK_MAX_MS; the server types them only while they are still these. None when the desk
 * cannot type there (cannotType).
 * @param {Session} s @param {() => void} redraw redraws what shows it
 */
export function compactButton(s, redraw) {
  if (cannotType(s)) return null;
  const t = TEXT.control;
  const instructions = s.compactInstructions?.text ?? "";
  const compacted = sentOf(s, "compact");
  // A bare /compact is marked after any: the instructions are dropped once the context is compacted.
  const sentAt = compacted && (!instructions || compacted.text === instructions) ? compacted.at : undefined;
  const ask = t.confirm("/compact");
  const key = compactKey(s);
  const how = { key, id: "compact", ask, idle: t.compact, redraw, cls: "secondary compact arm-swap", sentAt };
  // The tooltip says the instructions, to a screen reader too, until their row does: never both.
  const button = instructions
    ? armedButton({ ...how, text: t.compactWith, title: isArmed(key) ? undefined : `/compact ${instructions}`, askMs: Math.min(ASK_MAX_MS, ARM_MS + instructions.length * READ_MS_PER_CHAR), act: () => post(`/api/sessions/${s.id}/keys`, { action: "compact", instructions }) })
    : armedButton({ ...how, text: t.compact, title: "/compact", act: () => post(`/api/sessions/${s.id}/keys`, { action: "compact" }) });
  // The room its widest label takes is held from the start: asking, it neither wraps its line nor leaves the pointer.
  return h("span", { class: "compact-room" }, button, h("span", { class: "arm-lbl", "aria-hidden": "true" }, h("span", {}, t.compact, sentAt ? sentMark(sentAt) : null), h("span", {}, ask)));
}
/** New instructions need their own two clicks. @param {Session} s */
const compactKey = (s) => `${s.id} compact ${s.compactInstructions?.at ?? ""}`;

/** The instructions Compact types with it, whole, in a row of their own under the window's head while its button asks; null otherwise. @param {Session} s */
export const compactWith = (s) =>
  s.compactInstructions && !cannotType(s) && isArmed(compactKey(s)) ? h("span", { class: "compact-with", "data-key": "compact-with", "data-fade": "y" }, TEXT.control.compactHint(s.compactInstructions.text)) : null;

/** Interrupt: Esc typed into a live session's terminal after a confirming click, a quiet word whose question is no wider, so the row it is in never wraps under the pointer; none when the desk cannot type there. @param {Session} s @param {() => void} redraw */
export const interruptButton = (s, redraw) =>
  cannotType(s) ? null : keyButton(s, redraw, "interrupt", TEXT.control.interrupt, { ask: TEXT.control.confirmShort(TEXT.control.interrupt), title: TEXT.control.interruptHint, cls: "secondary quiet", idle: [icon("stop"), TEXT.control.interrupt] });

/**
 * How full the session's context is, and what its state calls for now (suggest.js) with why, `compact` beside it; the
 * command to copy only where no button beside it types it (compactButton). Null when none of them is there.
 * @param {Session} s @param {Metrics | undefined} m @param {import("./dom.js").Child} [compact] compactButton's
 */
export function contextGauge(s, m, compact = null) {
  const live = isLive(s);
  const cold = live && coldResume(m) !== undefined;
  const suggestion = suggestionOf(m, live);
  const percent = m?.contextPercent;
  if (!m || (percent === undefined && !suggestion && !cold)) return compact ? h("span", { class: "ctx" }, compact) : null;
  return h("span", { class: "ctx" }, percent === undefined ? null : bar(percent), cold ? continueNew(s, m) : suggestion ? suggested(s, m, suggestion) : TEXT.context(percent ?? 0), compact);
}

/**
 * Over a cold cache on a large context: «Continue in a new session», the start window in the session's project with
 * the card it holds written as its message ("go on with #<id>"); the desk passes the card's lock from this session
 * to the new one at its start (`takeFrom`), so the new session holds it and this one, still open, no longer does.
 * @param {Session} s @param {Metrics} m
 */
function continueNew(s, m) {
  const project = s.project.name;
  const held = cardCarrying(data.boards.find((b) => b.project === project), s.id)?.card;
  const card = held === undefined ? undefined : { project, title: held.title, ...(held.id === undefined ? {} : { id: held.id }) };
  return h("button", { class: "chip warn", "data-key": "continue-new", title: TEXT.continueNewHint(m), "aria-haspopup": "dialog", onclick: () => openStart(card === undefined ? { project } : { project, card, ...(card.id === undefined ? {} : { takeFrom: s.id }) }) }, TEXT.continueNew(m));
}

/** @param {Session} s @param {Metrics} m @param {import("../core/protocol.ts").Suggestion} suggestion */
function suggested(s, m, suggestion) {
  const { reason, command } = suggestion;
  const says = TEXT.context(m.contextPercent ?? 0);
  const why = TEXT.suggest[reason](m);
  if (!cannotType(s) && command === "/compact") return h("span", { class: "chip warn", title: `${why} ${command}` }, says);
  return h("button", { class: "chip warn", title: why, onclick: (/** @type {Event} */ e) => e.currentTarget instanceof Element && copy(command, e.currentTarget) }, icon("copy"), `${says} · ${command}`);
}

/**
 * The keys that answer the dialog open in the session's terminal (a permission prompt, a question with options),
 * offered only while it has one open and the desk can type there. @param {Session} s @param {() => void} redraw
 */
export function dialogKeys(s, redraw) {
  if (cannotType(s) || !asksOf(s.id).some((q) => q.kind === "permission" || q.kind === "question")) return null;
  const keys = [.../** @type {const} */ ([1, 2, 3, 4, 5]).map((n) => ({ action: `option-${n}`, text: String(n) })), { action: "enter", text: "Enter" }];
  return h("div", { class: "row wt-actions" }, h("span", { class: "faint" }, TEXT.control.dialog), keys.map(({ action, text }) => keyButton(s, redraw, action, text, { ask: TEXT.control.confirmShort(text) })));
}

/** Ending a live session's process, after a confirming click, a row of its window's menu; none while its process is not known. @param {Session} s @param {() => void} redraw */
export function endButton(s, redraw) {
  if (!s.process?.start || !isLive(s)) return null;
  const t = TEXT.control;
  return armedButton({ key: `${s.id} end`, id: "end", text: t.end, ask: t.endConfirm, act: () => post(`/api/sessions/${s.id}/end`, {}), redraw, cls: "menu-item danger", done: t.ending });
}
const ARM_MS = 3000;
/** What reading a confirmation takes, about 240 words a minute. */
const READ_MS_PER_CHAR = 50;
/** The longest a control stays one click away from acting, however long what it sends is. */
const ASK_MAX_MS = 60_000;

/**
 * The command that opens the session's terminal from another one (an SSH client on a phone). The
 * socket is a path the session reported: shown only when it cannot carry shell syntax. @param {Session} s
 */
export function attachLine(s) {
  if (!s.tmux || !isLive(s)) return null;
  const { socket, pane } = s.tmux;
  const plain = /\/tmux-\d+\/default$/.test(socket);
  if (!plain && !/^[\w./-]+$/.test(socket)) return null;
  const command = `tmux ${plain ? "" : `-S ${socket} `}attach -t ${pane}`;
  return h("div", { class: "attach" }, h("span", {}, TEXT.control.attach), h("code", {}, command), h("button", { class: "secondary", onclick: (/** @type {Event} */ e) => e.currentTarget instanceof Element && copy(command, e.currentTarget) }, icon("copy"), TEXT.copy));
}
