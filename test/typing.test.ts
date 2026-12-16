import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { handleHook, type HookContext, readHookInput } from "../adapters/claude-code/hooks.ts";
import { compactInstructionsLine, readConversationEntry, readSession, type Session, type TypedInput } from "../src/core/model.ts";
import { procInfo } from "../src/core/proc.ts";
import { pasteIntoPane } from "../src/core/tmux.ts";
import { DESK_TYPED_MS, inputLine, type Screen, type TypeIn, type Typed, typedRun, TypedPartly, untypable } from "../src/core/typing.ts";
import { Store } from "../src/store/store.ts";
import { addSession, PNG, serve, tempHome, testStore } from "./helpers.ts";

const INPUT: TypedInput = { marks: [">", "❯"], rule: "─", commands: ["/", "!", "#", "&"], completes: ["@"] };
const WIDTH = 60;
const RULE = "─".repeat(WIDTH);
/** `text` captured from a pane `width` columns wide. */
const at = (text: string, width = WIDTH): Screen => ({ text, width });
/** A captured screen: the conversation, the input line between its rules, the hints under it, blank rows below. */
const screen = (...input: string[]) => at(["● Done: the tests pass.", "", RULE, ...input, RULE, "  ? for shortcuts", "", ""].join("\n"));
const fixture = (name: string) => fs.readFileSync(path.join(import.meta.dirname, "fixtures", name), "utf8");
/** A capture's width: the length of its last rule, drawn across the pane. */
const captured = (text: string): Screen => at(text, Math.max(...text.replace(/\u001b\[[0-9;]*m/g, "").split("\n").filter((l) => /^─{10}/.test(l)).map((l) => [...l].length)));
/** The bottom of a real Claude Code 2.1.348 pane while it works, as `tmux capture-pane -p` gave it: its input line empty. */
const REAL_TEXT = fixture("claude-code-working.txt");
const REAL = captured(REAL_TEXT);
/** That screen with `input` drawn in place of its empty input line (`❯` and a no-break space). */
const realWith = (...input: string[]) => {
  assert.ok(REAL_TEXT.includes("\n❯\u00a0\n"), "the capture's empty input line");
  return at(REAL_TEXT.replace("\n❯\u00a0\n", `\n${input.join("\n")}\n`), REAL.width);
};
/**
 * Real Claude Code 2.1.348 panes once a turn ended, as `tmux capture-pane -p -e` gave them (their words replaced):
 * its input line empty, its mark coloured; holding a suggestion drawn dim; and that with the session's name in the top rule.
 */
const styled = (name: string) => fixture(name).replaceAll("\\u001b", "\u001b"); // ESC kept as its escape: the repository holds no literal control character
const IDLE = captured(styled("claude-code-idle-empty.txt"));
const SUGGESTION = captured(styled("claude-code-idle-suggestion.txt"));
const LABELLED = captured(styled("claude-code-idle-suggestion-labelled.txt"));

describe("the input line read from a captured screen", () => {
  it("is empty only when the one line between the last rules is a mark and blanks", () => {
    assert.equal(inputLine(screen(">"), INPUT), "empty");
    assert.equal(inputLine(screen(">                                    "), INPUT), "empty", "padded to the width");
    assert.equal(inputLine(screen("❯ "), INPUT), "empty");
    assert.equal(inputLine(screen("> half a thought"), INPUT), "text");
    assert.equal(inputLine(screen("> first line", "  second line"), INPUT), "text", "several lines typed");
    assert.equal(inputLine(screen(">", ""), INPUT), "text", "a new line typed after nothing");
    assert.equal(inputLine(screen('> Try "fix the build"'), INPUT), "text", "a hint drawn in the line reads as text: never typed over");
  });

  it("reads a real Claude Code screen at work: its input line, then a status line and its background tasks", () => {
    assert.equal(inputLine(REAL, INPUT), "empty", "nine lines under it, the mark followed by a no-break space");
    assert.equal(inputLine(realWith("❯ fix the header"), INPUT), "text");
    assert.equal(inputLine(realWith("❯ first line", "  second line"), INPUT), "text", "two lines typed");
    assert.equal(inputLine(realWith('❯ Try "write a test for <filepath>"'), INPUT), "text", "a placeholder or suggestion is never typed over");
    assert.equal(inputLine(realWith("! "), INPUT), "unknown", "shell mode");
  });

  it("takes only the screen's last two rules for the input line's frame, never a rule or mark further up", () => {
    /** A capture of an input line shown in the conversation, as a command's output. */
    const shown = (line: string) => `  ⎿  ${RULE}\n     ${line}\n     ${RULE}\n\n`;
    assert.equal(inputLine(at(shown("❯ ") + realWith("❯ go on").text, REAL.width), INPUT), "text", "an empty-looking frame in the conversation, the real line holding text");
    assert.equal(inputLine(at(shown("❯ an old prompt") + REAL_TEXT, REAL.width), INPUT), "empty", "a frame holding text in the conversation, the real line empty");
    const dialog = ["● I'll run the tests.", "", RULE, "❯ ", RULE, "", "─".repeat(92), " Bash command", "   npm test", " Do you want to proceed?", " ❯ 1. Yes", "   2. No", "", " Esc to cancel"];
    assert.equal(inputLine(at(dialog.join("\n"), 92), INPUT), "unknown", "the input line gone under a dialog with only a top rule: a frame in the conversation above is not it");
    assert.equal(inputLine(at(`${REAL_TEXT}${"─".repeat(REAL.width)}\n  a status line under a rule\n`, REAL.width), INPUT), "unknown", "a rule under the input line: never read past it");
  });

  it("takes for rules only lines from column 0 across the pane's width: a frame shown in the conversation is never the input line", () => {
    const frame = `     ${"─".repeat(54)}`;
    const indented = ["● Here is what the pane showed:", "  ⎿  tmux capture", frame, "     ❯ ", frame, "", " Do you want to proceed?", " ❯ 1. Yes", "   2. No", "", " Esc to cancel"];
    assert.equal(inputLine(at(indented.join("\n")), INPUT), "unknown", "an indented, empty-looking frame in the conversation above a dialog");
    const narrow = "─".repeat(40);
    assert.equal(inputLine(at(["● Done.", narrow, "❯ ", narrow, "  hints"].join("\n")), INPUT), "unknown", "rules at column 0 narrower than the pane");
    const label = (name: string) => `${"─".repeat(WIDTH - name.length - 3)} ${name} ─`;
    assert.equal(inputLine(at([label("web-shop"), "❯ ", RULE, "  hints"].join("\n")), INPUT), "empty", "the top rule ending in the session's name");
    assert.equal(inputLine(at([RULE, "❯ ", label("web-shop"), "  hints"].join("\n")), INPUT), "unknown", "the bottom rule is drawn plain");
    assert.equal(inputLine(at([RULE, " ❯ ", RULE].join("\n")), INPUT), "unknown", "the mark not at column 0");
  });

  it("is unknown for any screen not drawn as described: a dialog, another mode, rules missing or drawn unalike", () => {
    assert.equal(inputLine(screen("! "), INPUT), "unknown", "a shell mode's mark is none of the marks");
    assert.equal(inputLine(at(["Do you want to run npm test?", " ❯ 1. Yes", "   2. No", "", "Esc to cancel"].join("\n")), INPUT), "unknown", "a permission dialog");
    assert.equal(inputLine(at([RULE, " ❯ 1. Yes", "   2. No", RULE].join("\n")), INPUT), "unknown", "a pointer at an option is no input line");
    assert.equal(inputLine(at([RULE, RULE, "  ? for shortcuts"].join("\n")), INPUT), "unknown", "nothing between the rules");
    assert.equal(inputLine(at(["> ", RULE, "  hints"].join("\n")), INPUT), "unknown", "no rule above");
    assert.equal(inputLine(at([RULE, "❯ ", `${RULE}──`].join("\n")), INPUT), "unknown", "rules drawn unalike frame no input line");
    assert.equal(inputLine(at([RULE.slice(0, 9), ">", RULE.slice(0, 9)].join("\n"), 9), INPUT), "unknown", "a few dashes in a reply are no frame");
    assert.equal(inputLine(at(["──── ◇ ────────────", ">", RULE].join("\n")), INPUT), "unknown", "a rule with other characters in it");
    assert.equal(inputLine(at(""), INPUT), "unknown");
  });

  it("reads text drawn dim after the mark (the tool's suggestion), captured with its styles, as an empty line", () => {
    assert.equal(inputLine(IDLE, INPUT), "empty", "a turn ended, the mark coloured");
    assert.equal(inputLine(SUGGESTION, INPUT), "empty", "a suggestion drawn dim");
    assert.equal(inputLine(LABELLED, INPUT), "empty", "and with the session's name in the top rule");
    assert.ok(SUGGESTION.text.includes("\u001b[2mThat one looks right"), "the suggestion as captured");
    assert.equal(inputLine({ ...SUGGESTION, text: SUGGESTION.text.replace("\u001b[2m", "") }, INPUT), "text", "the same words not dim: typed");
    assert.equal(inputLine(screen("❯ \u001b[2mRun the tests\u001b[0m again"), INPUT), "text", "typed after a dim part");
    assert.equal(inputLine(screen("❯ \u001b[2;38;5;244mRun the tests\u001b[22m"), INPUT), "empty", "dim set with a colour");
    assert.equal(inputLine(screen("❯ \u001b[38;5;2mgreen\u001b[0m"), INPUT), "text", "a colour's own 2 is no dim");
    assert.equal(inputLine(screen("❯ \u001b[38;2;2;2;2mdark\u001b[0m"), INPUT), "text", "nor a true colour's");
  });
});

describe("what may be typed as the developer's prompt", () => {
  it("types multi-line, unicode and emoji text, and a leading '-' or '@'", () => {
    for (const ok of ["yes", "-n then the rest", "línea uno\nlínea dos: café ✓", "👩‍💻 done 🏴󠁧󠁢󠁳󠁣󠁴󠁿", "@src/app.ts looks wrong", "a / b ! c", "1"]) {
      assert.equal(untypable(ok, INPUT), undefined, JSON.stringify(ok));
    }
  });

  it("refuses control and invisible characters, which would type other than the page showed or end the paste", () => {
    for (const [name, bad] of [["the end of a paste", "ok\u001b[201~\r/compact"], ["tab", "a\tb"], ["carriage return", "a\rb"], ["Ctrl-C", "a\u0003"], ["zero-width space", "a\u200bb"], ["bidi override", "a\u202eb"], ["line separator", "a\u2028b"]]) {
      assert.match(untypable(bad ?? "", INPUT) ?? "", /^it holds U\+/, name);
    }
  });

  it("refuses a text the Enter after it would not send: ending in '\\' (a new line) or in a word starting with a completion mark", () => {
    for (const bad of ["see the log\\", "look at @src/app.ts", "@README.md", "two lines\nthen @src"]) {
      assert.match(untypable(bad, INPUT) ?? "", /Enter after it/, JSON.stringify(bad));
    }
    for (const ok of ["a \\ b", "@src/app.ts looks wrong", "write to me@example.com", "the log\\ ", "look at @src/app.ts "]) assert.equal(untypable(ok, INPUT), undefined, JSON.stringify(ok));
  });

  it("refuses a text starting with a command mark, also after blanks: it would run instead of being read", () => {
    for (const bad of ["/compact", "!rm -rf build", "  /clear", "\n!ls", "# remember this", "& ship it"]) {
      assert.match(untypable(bad, INPUT) ?? "", /starts with ".", which the session's terminal runs as a command/, JSON.stringify(bad));
    }
  });

  it("tells the desk's texts in a prompt handed over: whole, several queued together, or after the developer's own", () => {
    assert.deepEqual(typedRun(["one\ntwo"], "one\r\ntwo\n"), { from: 0, to: 1, before: "" }, "whatever its line breaks and end blanks");
    assert.deepEqual(typedRun(["  yes "], "yes"), { from: 0, to: 1, before: "" });
    assert.equal(typedRun(["yes"], "yes please"), undefined);
    assert.equal(typedRun(["yes"], "say yes"), undefined, "its words ending a line of the developer's are theirs");
    assert.deepEqual(typedRun(["a", "b", "c"], "b\nc"), { from: 1, to: 3, before: "" }, "two queued together, taken both");
    assert.deepEqual(typedRun(["a", "b"], "fix the footer\nb"), { from: 1, to: 2, before: "fix the footer" }, "the developer's queued ahead");
    assert.deepEqual(typedRun(["a", "b"], "mine\na\nb"), { from: 0, to: 2, before: "mine" });
    assert.equal(typedRun(["a", "b"], "a\nmine"), undefined, "the developer's last: theirs, whole");
    assert.equal(typedRun([], "a"), undefined);
  });

  it("reads an adapter's description of its input line, refusing blank or hidden marks", () => {
    const base = { id: "s1", provider: "Test", project: { name: "shop", dir: "/w" }, state: "waiting", startedAt: "2026-10-28T08:00:00.000Z", updatedAt: "2026-10-28T08:00:00.000Z" };
    assert.deepEqual(readSession({ ...base, typedInput: INPUT }).typedInput, INPUT);
    assert.throws(() => readSession({ ...base, typedInput: { ...INPUT, rule: "──" } }), /typedInput\.rule: expected the one character/);
    assert.throws(() => readSession({ ...base, typedInput: { ...INPUT, marks: [] } }), /typedInput\.marks: expected at least one mark/);
    assert.throws(() => readSession({ ...base, typedInput: { ...INPUT, marks: ["> "] } }), /typedInput\.marks\[0\]: expected visible characters/);
    assert.throws(() => readSession({ ...base, typedInput: { ...INPUT, commands: ["\u200b"] } }), /typedInput\.commands\[0\]: expected visible characters/);
    assert.deepEqual(readSession({ ...base, typedInput: { ...INPUT, completes: undefined } }).typedInput?.completes, [], "none named: none");
    assert.throws(() => readSession({ ...base, typedInput: { ...INPUT, completes: ["@ "] } }), /typedInput\.completes\[0\]: expected visible characters/);
    for (const mark of ["lineBusy", "typedUnsent"] as const) {
      const message = { id: "m1", sessionId: "s1", from: "developer", text: "hi", at: base.startedAt, [mark]: true };
      assert.equal(readConversationEntry({ ...message, via: "desk" })[mark], true);
      assert.throws(() => readConversationEntry({ ...message, via: "terminal" }), new RegExp(`${mark}: only the developer's message from the desk`));
    }
  });
});

/** A session that takes messages now (it works, and its adapter hands them over mid-turn). */
function working(store: Store, id = "s1"): void {
  addSession(store, id);
  store.updateSession(id, (s) => ({ ...s, state: "working", takesMessagesWhileWorking: true }));
}

/** A TypeIn that answers `result` once it ran `typing`, recording what it saw then; `before` runs first, as a hook racing it would. */
function fakeTyper(result: Typed | Error, before: () => void = () => {}) {
  const calls: { text: string; marked: Session["deskTyped"] }[] = [];
  const typeIn: TypeIn = (s, text, typing) => {
    typing();
    before();
    calls.push({ text, marked: storeOf.get(typeIn)?.getSession(s.id)?.deskTyped });
    if (result instanceof Error) throw result;
    return result;
  };
  return { typeIn, calls };
}
const storeOf = new Map<TypeIn, Store>();
function typer(store: Store, result: Typed | Error, before?: () => void) {
  const t = fakeTyper(result, before);
  storeOf.set(t.typeIn, store);
  return t;
}

describe("an answer typed into the session's terminal", () => {
  it("is typed or put in the inbox, never both, and marked typed on the session before its first key", () => {
    const store = testStore();
    working(store);
    const { typeIn, calls } = typer(store, "typed");
    const problems: string[] = [];
    store.messageFromDesk("s1", "go on\nwith the tests", [], { typeIn, problems });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]?.marked?.map((t) => t.text), ["go on\nwith the tests"], "marked before the first key");
    assert.deepEqual(store.takeInbox("s1"), [], "nothing for the wait hook or the next step to deliver again");
    const sent = store.listMessages("s1").at(-1);
    assert.deepEqual([sent?.text, sent?.via, sent?.lineBusy], ["go on\nwith the tests", "desk", undefined]);
    assert.deepEqual(problems, []);
    assert.deepEqual(store.takeDeskTyped("s1", "go on\r\nwith the tests\n"), { before: "" }, "the prompt it arrives as is the desk's");
    assert.equal(store.takeDeskTyped("s1", "go on\nwith the tests"), undefined, "once");
    assert.equal(store.getSession("s1")?.deskTyped, undefined);
  });

  it("goes as today when its input line holds text, saying so quietly on the message", () => {
    const store = testStore();
    working(store);
    const { typeIn } = typer(store, "line-busy");
    store.messageFromDesk("s1", "stop there", [], { typeIn, problems: [] });
    assert.deepEqual(store.takeInbox("s1").map((e) => e.answer), ["stop there"]);
    assert.equal(store.listMessages("s1").at(-1)?.lineBusy, true);
    assert.equal(store.getSession("s1")?.deskTyped, undefined, "the mark goes with the paste that did not happen");
  });

  it("goes as today, unmarked and said, when typing fails before any key; never again when a key may have gone", () => {
    const store = testStore();
    working(store);
    const problems: string[] = [];
    store.messageFromDesk("s1", "first", [], { typeIn: typer(store, new Error("can't find pane %9")).typeIn, problems });
    assert.deepEqual(store.takeInbox("s1").map((e) => e.answer), ["first"]);
    assert.equal(store.getSession("s1")?.deskTyped, undefined);
    assert.match(problems.join("\n"), /could not be typed into session s1's terminal, so it goes as the desk's message: .*can't find pane %9/);
    const q = store.ask({ sessionId: "s1", kind: "question", text: "Ship it?" });
    store.answerFromDesk(q.id, "yes", [], { typeIn: typer(store, new TypedPartly("tmux failed sending Enter")).typeIn, problems });
    assert.equal(store.getQuestion(q.id)?.status, "answered", "it may stand in the terminal: not reopened to be sent again");
    assert.deepEqual(store.takeInbox("s1"), [], "and not put in the inbox");
    assert.match(problems.at(-1) ?? "", /tmux failed sending Enter/);
    const sent = store.listMessages("s1").at(-1);
    assert.deepEqual([sent?.text, sent?.typedUnsent, sent?.lineBusy], ["yes", true, undefined], "the page says it may stand there unsent");
  });

  it("is never typed with images, to a permission prompt or a dialog, or while the inbox holds an earlier answer", () => {
    const store = testStore();
    working(store);
    const { typeIn, calls } = typer(store, "typed");
    store.messageFromDesk("s1", "see this", [store.addImage(PNG)], { typeIn, problems: [] });
    assert.equal(calls.length, 0, "images");
    assert.equal(store.takeInbox("s1").length, 1);
    const permission = store.ask({ sessionId: "s1", kind: "permission", text: "Run npm test?" });
    const dialog = store.ask({ sessionId: "s1", kind: "question", text: "Which?", options: ["A", "B"], dialog: true });
    const stop = store.listen("s1", process.pid, { questions: [permission.id, dialog.id] });
    try {
      store.answerFromDesk(permission.id, "allow", [], { typeIn, problems: [] });
      store.answerFromDesk(dialog.id, "A", [], { typeIn, problems: [] });
    } finally {
      stop();
    }
    assert.equal(calls.length, 0, "a hook's question");
    store.takeInbox("s1");
    store.messageFromDesk("s1", "earlier", [], { typeIn: typer(store, "line-busy").typeIn, problems: [] });
    store.messageFromDesk("s1", "later", [], { typeIn, problems: [] });
    assert.equal(calls.length, 0, "an earlier answer waits: this one goes after it, as today");
    assert.deepEqual(store.takeInbox("s1").map((e) => e.answer), ["earlier", "later"]);
  });

  it("is delivered once when a waiting hook polls between the line's capture and the paste, and two answers in a row each once", () => {
    const store = testStore();
    addSession(store);
    store.updateSession("s1", (s) => ({ ...s, state: "waiting" }));
    const stop = store.listen("s1", process.pid, { turn: true });
    const taken: string[] = [];
    const poll = () => taken.push(...store.takeInbox("s1").map((e) => e.answer));
    try {
      const a = store.ask({ sessionId: "s1", kind: "waiting", text: "Done. Next?" });
      store.answerFromDesk(a.id, "the next card", [], { typeIn: typer(store, "typed", poll).typeIn, problems: [] });
      poll();
      // The first answer still stands in the input line as the second arrives: it goes as today, after it.
      store.messageFromDesk("s1", "and then stop", [], { typeIn: typer(store, "line-busy", poll).typeIn, problems: [] });
      poll();
    } finally {
      stop();
    }
    assert.deepEqual(taken, ["and then stop"], "the typed one never reaches a hook");
    assert.deepEqual(store.listMessages("s1").map((m) => m.text), ["the next card", "and then stop"], "each in the conversation once");
  });

  it("is never typed while the session has a permission prompt, a choice dialog or a form over its input line open", () => {
    for (const open of [{ kind: "permission" as const }, { kind: "question" as const, dialog: true }, { kind: "question" as const, overInput: true }]) {
      const store = testStore();
      working(store);
      store.ask({ sessionId: "s1", text: "Waits in the terminal", ...open });
      const { typeIn, calls } = typer(store, "typed");
      store.messageFromDesk("s1", "go on", [], { typeIn, problems: [] });
      assert.equal(calls.length, 0, JSON.stringify(open));
      assert.deepEqual(store.takeInbox("s1").map((e) => e.answer), ["go on"], "it goes as today");
    }
  });

  it("keeps a mark while the session works with no end since, and forgets it a while after the turn's end", () => {
    let t = Date.parse("2026-10-28T08:00:00.000Z");
    const store = new Store(tempHome(), () => new Date(t));
    working(store);
    store.messageFromDesk("s1", "ok", [], { typeIn: typer(store, "typed").typeIn, problems: [] });
    t += 3 * DESK_TYPED_MS;
    assert.ok(!store.takeDeskTyped("s1", "something else"));
    assert.deepEqual(store.getSession("s1")?.deskTyped?.map((m) => m.text), ["ok"], "a long turn: still waiting for its next step");
    store.updateSession("s1", (s) => ({ ...s, state: "waiting", turnEndedAt: new Date(t).toISOString() }));
    t += DESK_TYPED_MS - 1000;
    assert.deepEqual(store.takeDeskTyped("s1", "ok"), { before: "" }, "handed over after the turn's end, within the margin");
    const q = store.ask({ sessionId: "s1", kind: "question", text: "Ship it?" });
    const stop = store.listen("s1", process.pid, { turn: true });
    try {
      store.answerFromDesk(q.id, "later", [], { typeIn: typer(store, "typed").typeIn, problems: [] });
    } finally {
      stop();
    }
    t += DESK_TYPED_MS;
    assert.equal(store.takeDeskTyped("s1", "later"), undefined, "typed while it waited and never seen: the developer's this much later");
    assert.equal(store.getSession("s1")?.deskTyped, undefined);
  });
});

const SESSION_PROCESS = { pid: process.pid, ancestors: [4241, 100] };
const ctx = (store: Store): HookContext => ({ store, env: { TERM_PROGRAM: "vscode", CLAUDE_PROJECT_DIR: "/work/shop", AGENT_DESK_BOARDS: process.env.AGENT_DESK_BOARDS }, sessionProcess: () => SESSION_PROCESS });
const event = (hook_event_name: string, extra: Record<string, unknown> = {}) => readHookInput(JSON.stringify({ session_id: "cc-1", cwd: "/work/shop", hook_event_name, ...extra }));

describe("Claude Code's prompt typed by the desk", () => {
  it("describes its input line, and takes the prompt the desk typed as the desk's answer, not as typed in the terminal", () => {
    const store = testStore();
    handleHook(event("SessionStart", { source: "startup" }), ctx(store));
    assert.deepEqual(store.getSession("cc-1")?.typedInput, { marks: [">", "❯"], rule: "─", commands: ["/", "!", "#", "&"], completes: ["@"] });
    handleHook(event("UserPromptSubmit", { prompt: "make the page" }), ctx(store));
    const asked = store.ask({ sessionId: "cc-1", kind: "waiting", text: "Done. Next?" });
    const other = store.ask({ sessionId: "cc-1", kind: "waiting", text: "Also the footer?" });
    const free = store.ask({ sessionId: "cc-1", kind: "question", text: "Blue or green?" });
    store.updateSession("cc-1", (s) => ({ ...s, state: "waiting", turnEndedAt: asked.askedAt }));
    const stop = store.listen("cc-1", process.pid, { turn: true });
    try {
      store.answerFromDesk(asked.id, "the header first", [], { typeIn: typer(store, "typed").typeIn, problems: [] });
    } finally {
      stop();
    }
    const before = store.listMessages("cc-1").length;
    handleHook(event("UserPromptSubmit", { prompt: "the header first\n" }), ctx(store));
    assert.equal(store.listMessages("cc-1").length, before, "in the conversation once, as sent from the desk");
    assert.equal(store.getSession("cc-1")?.state, "working");
    assert.equal(store.getQuestion(other.id)?.status, "open", "not answered by it as a probable reply: held, as at the desk's answer today");
    assert.ok(store.getQuestion(other.id)?.wentOnAt, "held from Needs you until the turn ends again");
    assert.equal(store.getQuestion(free.id)?.status, "open");
    handleHook(event("UserPromptSubmit", { prompt: "the header first" }), ctx(store));
    assert.deepEqual(store.listMessages("cc-1").slice(before).map((m) => [m.text, m.via]), [["the header first", "terminal"]], "the same words typed again are the developer's");
  });

  it("takes a message the desk typed mid-turn, which Claude Code queues, as the desk's when it is submitted at the next step", () => {
    const store = testStore();
    handleHook(event("SessionStart", { source: "startup" }), ctx(store));
    handleHook(event("UserPromptSubmit", { prompt: "make the page" }), ctx(store));
    assert.equal(store.getSession("cc-1")?.state, "working");
    const { typeIn, calls } = typer(store, "typed");
    store.messageFromDesk("cc-1", "use the blue header", [], { typeIn, problems: [] });
    assert.equal(calls.length, 1, "typed into its input line, which stays drawn while it works");
    assert.deepEqual(store.takeInbox("cc-1"), [], "not in the inbox too");
    const before = store.listMessages("cc-1").length;
    handleHook(event("UserPromptSubmit", { prompt: "use the blue header" }), ctx(store));
    assert.equal(store.listMessages("cc-1").length, before, "in the conversation once, as sent from the desk");
    assert.equal(store.getSession("cc-1")?.state, "working");
    assert.equal(store.getSession("cc-1")?.deskTyped, undefined, "its mark taken");
    assert.deepEqual(store.getSession("cc-1")?.sentWhileWorking?.map((m) => m.text), ["use the blue header"], "kept once for the turn's end to say how it was applied");
  });

  it("takes prompts Claude Code queued together: the desk's texts in a row, and what the developer queued ahead of them as theirs", () => {
    const store = testStore();
    handleHook(event("SessionStart", { source: "startup" }), ctx(store));
    handleHook(event("UserPromptSubmit", { prompt: "make the page" }), ctx(store));
    store.messageFromDesk("cc-1", "use the blue header", [], { typeIn: typer(store, "typed").typeIn, problems: [] });
    store.messageFromDesk("cc-1", "and the footer", [], { typeIn: typer(store, "typed").typeIn, problems: [] });
    const before = store.listMessages("cc-1").length;
    handleHook(event("UserPromptSubmit", { prompt: "use the blue header\nand the footer" }), ctx(store));
    assert.equal(store.listMessages("cc-1").length, before, "both in the conversation once, as sent from the desk");
    assert.equal(store.getSession("cc-1")?.deskTyped, undefined, "both marks taken");
    store.messageFromDesk("cc-1", "then stop", [], { typeIn: typer(store, "typed").typeIn, problems: [] });
    handleHook(event("UserPromptSubmit", { prompt: "check the tests\nthen stop" }), ctx(store));
    assert.deepEqual(store.listMessages("cc-1").slice(before + 1).map((m) => [m.text, m.via]), [["check the tests", "terminal"]], "only what the developer typed is recorded as theirs");
    assert.equal(store.getSession("cc-1")?.deskTyped, undefined);
  });

  it("marks a form an MCP server draws over the input line, so nothing is typed while it is open", () => {
    const store = testStore();
    handleHook(event("SessionStart", { source: "startup" }), ctx(store));
    handleHook(event("Notification", { notification_type: "elicitation_dialog", message: "Fill in the token" }), ctx(store));
    handleHook(event("Notification", { notification_type: "agent_needs_input", message: "An agent needs you" }), ctx(store));
    assert.deepEqual(store.listQuestions().filter((q) => q.sessionId === "cc-1").map((q) => [q.text, q.overInput]).sort(), [["An agent needs you", undefined], ["Fill in the token", true]]);
  });
});

/** Whether `program` runs (asked its version with `args`). */
function installed(program: string, ...args: string[]): boolean {
  try {
    execFileSync(program, args, { stdio: "ignore" });
    return true;
  } catch {
    return false; // not installed: the tests that need it are skipped, saying why
  }
}
const hasTmux = () => installed("tmux", "-V");

/**
 * A stand-in for a tool's terminal program: asks for bracketed pastes and draws its input line between rules
 * across the pane, `mark` then what it holds (`held`, then what it is sent) or, while empty, a suggestion drawn
 * dim (`mode` "sends"; "bare" draws none); Enter sends the line (empties it), but in `mode` "sticky", which
 * draws no suggestion either; in `mode` "stops" it stops itself (as Ctrl+Z does) once it reads something; every
 * byte it receives goes to `out`.
 */
const FAKE_TUI = String.raw`
import fs from "node:fs";
const [out, mark, held = "", mode = "sends"] = process.argv.slice(2);
process.stdin.setRawMode(true);
let line = held;
const draw = () => {
  const rule = "─".repeat(process.stdout.columns);
  const shown = line === "" ? mark + (mode === "sends" ? " \x1b[2mRun the tests again\x1b[0m" : " ") : mark + " " + line.replace(/\n/g, "\r\n");
  process.stdout.write("\x1b[2J\x1b[H\x1b[?2004h● Done.\r\n" + rule + "\r\n" + shown + "\r\n" + rule + "\r\n  ? for shortcuts");
};
draw();
process.stdin.on("data", (d) => {
  fs.appendFileSync(out, d);
  const s = d.toString().replace(/\x1b\[20[01]~/g, "");
  line = mode !== "sticky" && s.includes("\r") ? "" : line + s.replace(/\r/g, "\n");
  draw();
  if (mode === "stops") process.kill(process.pid, "SIGSTOP");
});
fs.writeFileSync(out + ".pid", String(process.pid));
`;

/** A private tmux server on a socket of its own, for one test: `tmux` runs against it, `close` kills it and the desk. */
async function privateTmux(name: string) {
  const dir = tempHome();
  const socket = path.join(dir, "tmux.sock");
  const tmux = (...args: string[]) => execFileSync("tmux", ["-S", socket, ...args], { encoding: "utf8", env: { ...process.env, TMUX: "" } });
  const script = path.join(dir, "fake-tui.mjs");
  fs.writeFileSync(script, FAKE_TUI);
  const store = testStore();
  const { base, close } = await serve(store);
  const secret = store.secret();
  const post = (route: string, body: unknown) => fetch(base + route, { method: "POST", headers: { "Content-Type": "application/json", Origin: base, "X-Agent-Desk-Secret": secret }, body: JSON.stringify(body) });
  /** The fake program's command line, keeping what it receives in `out`. */
  const fake = (out: string, ...args: string[]) => `${process.execPath} ${script} ${out} ${args.map((a) => `'${a}'`).join(" ")}`;
  tmux("new-session", "-d", "-s", name, "-x", "120", "-y", "20", `exec ${fake(path.join(dir, "first"), ">")}`);
  // Private: a server of this test's own socket, holding only the session it started.
  assert.notEqual(socket, process.env.TMUX?.split(",")[0]);
  assert.deepEqual(tmux("list-sessions", "-F", "#{session_name}").trim().split("\n"), [name]);
  const first = tmux("list-panes", "-t", `${name}:0`, "-F", "#{pane_id}").trim();
  /** Registers session `id` as the fake program writing to `out` in pane `at`, once it drew its screen. */
  const session = async (id: string, at: string, out: string, extra: Partial<Session> = {}) => {
    while (!fs.existsSync(`${out}.pid`) || !tmux("capture-pane", "-p", "-t", at).includes("for shortcuts")) await new Promise((r) => setTimeout(r, 50));
    const pid = Number(fs.readFileSync(`${out}.pid`, "utf8"));
    const panePid = Number(tmux("display-message", "-p", "-t", at, "#{pane_pid}").trim());
    store.upsertSession({ id, provider: "Test", project: { name: "shop", dir: "/work/shop" }, state: "working", takesMessagesWhileWorking: true, typedInput: INPUT, process: { pid, start: procInfo(pid)?.start ?? "", ancestors: panePid === pid ? [] : [panePid] }, tmux: { socket, pane: at, clients: [] }, ...extra });
    return pid;
  };
  const received = (out: string) => (fs.existsSync(out) ? fs.readFileSync(out, "utf8") : "");
  return { dir, socket, tmux, fake, store, post, first, session, received, close: async () => {
    tmux("kill-server");
    await close();
  } };
}

describe("typing into a real tmux pane", { skip: !hasTmux() && "tmux is not installed" }, () => {
  it("pastes the text whole as one bracketed paste and Enter, only into an empty input line, on a private tmux server", async () => {
    const t = await privateTmux("typing-test");
    const { dir, tmux, store, post } = t;
    try {
      const busy = tmux("new-window", "-P", "-F", "#{pane_id}", `exec ${t.fake(path.join(dir, "busy"), ">", "half a thought")}`).trim();
      const empty = path.join(dir, "first");
      await t.session("pane-empty", t.first, empty);
      await t.session("pane-busy", busy, path.join(dir, "busy"));
      const received = () => t.received(empty);
      assert.match(tmux("capture-pane", "-p", "-e", "-t", t.first), /\u001b\[2mRun the tests again/, "its empty line holds a suggestion drawn dim");

      const text = "-n first line\nsegunda línea: café ✓ 👩‍💻\n  third, indented";
      const sent = await post("/api/sessions/pane-empty/message", { text });
      assert.equal(sent.status, 200);
      assert.equal(((await sent.json()) as { typedUnsent?: boolean }).typedUnsent, undefined);
      assert.equal(received(), `\x1b[200~${text}\x1b[201~\r`, "one bracketed paste, its line feeds kept, then Enter");
      assert.deepEqual(store.takeInbox("pane-empty"), [], "and not in the inbox");
      assert.deepEqual(store.getSession("pane-empty")?.deskTyped?.map((m) => m.text), [text]);
      assert.equal(store.listMessages("pane-empty").at(-1)?.typedUnsent, undefined, "its line read empty again after Enter: sent");
      assert.deepEqual(tmux("list-buffers", "-F", "#{buffer_name}").trim(), "", "its paste buffer deleted");

      for (const command of ["/compact", "!ls", "look at @src/app.ts", "see the log\\"]) {
        assert.equal((await post("/api/sessions/pane-empty/message", { text: command })).status, 200);
        assert.deepEqual(store.takeInbox("pane-empty").map((e) => e.answer), [command], "a command, or a text Enter would not send, goes as the desk's message");
      }
      assert.equal(received(), `\x1b[200~${text}\x1b[201~\r`, "nothing more typed");

      assert.equal((await post("/api/sessions/pane-busy/message", { text: "stop there" })).status, 200);
      assert.equal(fs.existsSync(path.join(dir, "busy")), false, "nothing typed over the developer's half line");
      assert.deepEqual(store.takeInbox("pane-busy").map((e) => e.answer), ["stop there"]);
      assert.equal(store.listMessages("pane-busy").at(-1)?.lineBusy, true);
      assert.deepEqual(tmux("list-buffers", "-F", "#{buffer_name}").trim(), "", "the unused buffer deleted too");

      // A pane whose process is not the session's, nor an ancestor of it: nothing is pasted.
      assert.throws(() => pasteIntoPane({ socket: t.socket, pane: t.first }, { pid: 1, start: procInfo(1)?.start ?? "", ancestors: [] }, "x", () => "empty", () => {}), /no longer hosts this session; nothing was sent/);
      assert.equal(received(), `\x1b[200~${text}\x1b[201~\r`);
    } finally {
      await t.close();
    }
  });

  it("says a text may stand unsent when its input line still holds it after Enter", async () => {
    const t = await privateTmux("typing-sticky");
    try {
      const sticky = t.tmux("new-window", "-P", "-F", "#{pane_id}", `exec ${t.fake(path.join(t.dir, "sticky"), ">", "", "sticky")}`).trim();
      await t.session("pane-sticky", sticky, path.join(t.dir, "sticky"));
      const sent = await t.post("/api/sessions/pane-sticky/message", { text: "go on" });
      assert.equal(sent.status, 200);
      assert.equal(((await sent.json()) as { typedUnsent?: boolean }).typedUnsent, true, "the desk's answer says it may stand unsent");
      assert.equal(t.received(path.join(t.dir, "sticky")), "\x1b[200~go on\x1b[201~\r", "typed once");
      assert.deepEqual(t.store.takeInbox("pane-sticky"), [], "never delivered again");
      assert.equal(t.store.listMessages("pane-sticky").at(-1)?.typedUnsent, true, "the page says it may stand there unsent");
      assert.match(t.store.errors.last(5).join("\n"), /its input line still holds text: the text may stand there unsent/);

      // The server waits for nothing else meanwhile: the paste, its checks, Enter and the reads after it take under two seconds, tmux's own time included.
      const again = t.tmux("new-window", "-P", "-F", "#{pane_id}", `exec ${t.fake(path.join(t.dir, "again"), ">", "", "sticky")}`).trim();
      const pid = await t.session("pane-again", again, path.join(t.dir, "again"));
      const at = Date.now();
      assert.throws(() => pasteIntoPane({ socket: t.socket, pane: again }, { pid, start: procInfo(pid)?.start ?? "", ancestors: [] }, "go on", (screen) => inputLine(screen, INPUT), () => {}), TypedPartly);
      assert.ok(Date.now() - at < 2000, `it took ${Date.now() - at} ms`);
    } finally {
      await t.close();
    }
  });

  it("types nothing while tmux shows the pane in copy mode, and nothing for a session it does not describe or that ended", async () => {
    const t = await privateTmux("typing-modes");
    const out = path.join(t.dir, "first");
    try {
      await t.session("pane", t.first, out);
      t.tmux("copy-mode", "-t", t.first);
      const r = await t.post("/api/sessions/pane/message", { text: "in copy mode" });
      assert.equal(r.status, 200, await r.text());
      assert.deepEqual(t.store.takeInbox("pane").map((e) => e.answer), ["in copy mode"], "it goes as the desk's message");
      t.tmux("send-keys", "-t", t.first, "-X", "cancel");
      t.store.updateSession("pane", ({ typedInput: _input, ...s }) => s);
      assert.equal((await t.post("/api/sessions/pane/message", { text: "undescribed" })).status, 200);
      assert.deepEqual(t.store.takeInbox("pane").map((e) => e.answer), ["undescribed"], "no typedInput: as its adapter delivers it");
      t.store.updateSession("pane", (s) => ({ ...s, typedInput: INPUT, ...(s.process && { process: { ...s.process, start: "1" } }) }));
      const q = t.store.ask({ sessionId: "pane", kind: "question", text: "Ship it?" });
      // Its process gone, a waiter of its turn still listening (a hook outliving it) takes the answer.
      const stop = t.store.listen("pane", process.pid, { turn: true });
      try {
        assert.equal((await t.post(`/api/questions/${q.id}/answer`, { text: "yes" })).status, 200);
      } finally {
        stop();
      }
      assert.deepEqual(t.store.takeInbox("pane").map((e) => e.answer), ["yes"], "its process gone (another start): never typed");
      assert.equal(t.received(out), "", "nothing reached the pane");
    } finally {
      await t.close();
    }
  });

  it("types nothing, nor any key, while the session is suspended to its shell under its last frame", async () => {
    const t = await privateTmux("typing-suspended");
    const out = path.join(t.dir, "job");
    const ran = path.join(t.dir, "ran");
    let job = 0;
    try {
      const shell = t.tmux("new-window", "-P", "-F", "#{pane_id}", "exec env PS1='$ ' bash --norc --noprofile -i").trim();
      t.tmux("send-keys", "-t", shell, "-l", t.fake(out, ">", "", "bare"));
      t.tmux("send-keys", "-t", shell, "Enter");
      job = await t.session("suspended", shell, out);
      process.kill(job, "SIGSTOP"); // as Ctrl+Z does: the shell takes the terminal back, the frame stays on screen
      while (!t.tmux("capture-pane", "-p", "-t", shell).includes("Stopped")) await new Promise((r) => setTimeout(r, 50));
      const screen = t.tmux("capture-pane", "-p", "-t", shell);
      assert.ok(/^> ?$/m.test(screen) && /^\$$/m.test(screen), `the frame above, its line empty, the shell's prompt below:\n${screen}`);

      assert.equal((await t.post("/api/sessions/suspended/message", { text: `touch ${ran}` })).status, 200);
      assert.deepEqual(t.store.takeInbox("suspended").map((e) => e.answer), [`touch ${ran}`], "it goes as the desk's message");
      assert.equal(t.store.getSession("suspended")?.deskTyped, undefined);
      const keys = await t.post("/api/sessions/suspended/keys", { action: "enter" });
      assert.equal(keys.status, 400);
      assert.match(((await keys.json()) as { error: string }).error, /not in its terminal's foreground/);
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(fs.existsSync(ran), false, "the shell ran nothing");
      assert.equal(t.received(out), "", "and the stopped program got nothing");
    } finally {
      if (job) process.kill(job, "SIGKILL"); // stopped, it would outlive the server's hang-up
      await t.close();
    }
  });

  it("sends no Enter, nor the rest of a typed line, once the session left its terminal's foreground part way", async () => {
    const t = await privateTmux("typing-leaves");
    const pids: number[] = [];
    const opened = async (id: string, extra: Partial<Session> = {}) => {
      const out = path.join(t.dir, id);
      // Under a shell, as the developer starts it: tmux would at once continue a pane's own process that stopped.
      const pane = t.tmux("new-window", "-P", "-F", "#{pane_id}", "exec env PS1='$ ' bash --norc --noprofile -i").trim();
      t.tmux("send-keys", "-t", pane, "-l", t.fake(out, ">", "", "stops"));
      t.tmux("send-keys", "-t", pane, "Enter");
      pids.push(await t.session(id, pane, out, extra));
      return out;
    };
    try {
      const pasted = await opened("pasted");
      assert.equal((await t.post("/api/sessions/pasted/message", { text: "go on" })).status, 200);
      assert.equal(t.received(pasted), "\x1b[200~go on\x1b[201~", "the paste, and no Enter after it");
      assert.deepEqual(t.store.takeInbox("pasted"), [], "never delivered again");
      assert.equal(t.store.listMessages("pasted").at(-1)?.typedUnsent, true, "the page says it may stand there unsent");
      assert.match(t.store.errors.last(5).join("\n"), /no Enter was sent: the session left its terminal's foreground/);

      const long = compactInstructionsLine("keep the plan and the open questions ".repeat(20));
      const typed = await opened("typed", { compactInstructions: { text: long, at: new Date().toISOString() } });
      const keys = await t.post("/api/sessions/typed/keys", { action: "compact", instructions: long });
      assert.equal(keys.status, 500, "a key may have gone: no request error");
      assert.match(((await keys.json()) as { error: string }).error, /the rest not sent: the session left its terminal's foreground; no Enter was sent/);
      const got = t.received(typed);
      assert.ok(got.startsWith("/compact keep") && got.length <= 400 && !got.includes("\r"), `its first piece at most, and no Enter: ${JSON.stringify(got)}`);
    } finally {
      for (const pid of pids) process.kill(pid, "SIGKILL"); // stopped, they would outlive the server's hang-up
      await t.close();
    }
  });

  it("types nothing for a session whose process exited but is not reaped yet, its group still holding the terminal", async () => {
    const t = await privateTmux("typing-zombie");
    const out = path.join(t.dir, "zombie");
    const reaper = path.join(t.dir, "reaper.pid");
    try {
      const pane = t.tmux("new-window", "-P", "-F", "#{pane_id}", "exec env PS1='$ ' bash --norc --noprofile -i").trim();
      // Its parent execs into a sleep that never reaps it: once killed, it stays a zombie in the foreground group.
      t.tmux("send-keys", "-t", pane, "-l", `sh -c "echo \\$\\$ > ${reaper}; ${t.fake(out, ">")} </dev/tty & exec sleep 600"`);
      t.tmux("send-keys", "-t", pane, "Enter");
      const pid = await t.session("zombie", pane, out);
      process.kill(pid, "SIGKILL");
      for (let i = 0; i < 100 && procInfo(pid)?.state !== "Z"; i++) await new Promise((r) => setTimeout(r, 50));
      assert.equal(procInfo(pid)?.state, "Z");
      assert.equal(inputLine({ text: t.tmux("capture-pane", "-p", "-e", "-t", pane), width: 120 }, INPUT), "empty", "its last frame still shows an empty input line");

      assert.equal((await t.post("/api/sessions/zombie/message", { text: "go on" })).status, 200);
      assert.deepEqual(t.store.takeInbox("zombie").map((e) => e.answer), ["go on"], "it goes as the desk's message, nothing typed for the shell to read later");
    } finally {
      if (fs.existsSync(reaper)) process.kill(Number(fs.readFileSync(reaper, "utf8")), "SIGKILL");
      await t.close();
    }
  });

  it("types into the session under the pane's shell, never into a terminal drawn inside the pane's program (vim's :terminal)", { skip: !installed("vim", "--version") && "vim is not installed" }, async () => {
    const t = await privateTmux("typing-nested");
    const ran = path.join(t.dir, "ran");
    const shown = (at: string, what: string) => t.tmux("capture-pane", "-p", "-t", at).includes(what);
    const until = async (ok: () => boolean) => {
      for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 50));
      assert.ok(ok());
    };
    /** Types `line` and Enter into pane `at`, as the developer would. */
    const enter = (at: string, line: string) => {
      t.tmux("send-keys", "-t", at, "-l", line);
      t.tmux("send-keys", "-t", at, "Enter");
    };
    try {
      // The usual case: the pane's process is the shell the session was started from, in its foreground.
      const shell = t.tmux("new-window", "-P", "-F", "#{pane_id}", "exec env PS1='$ ' bash --norc --noprofile -i").trim();
      const underShell = path.join(t.dir, "under-shell");
      enter(shell, t.fake(underShell, ">"));
      await t.session("under-shell", shell, underShell);
      assert.equal((await t.post("/api/sessions/under-shell/message", { text: "go on" })).status, 200);
      assert.equal(t.received(underShell), "\x1b[200~go on\x1b[201~\r", "typed into the session the pane's shell runs");

      // vim draws terminals of its own inside the pane: the session holds the foreground of one, hidden, while another shows a shell.
      const vim = t.tmux("new-window", "-P", "-F", "#{pane_id}", "exec vim -u NONE -N -i NONE -c 'set hidden'").trim();
      await until(() => shown(vim, "~"));
      enter(vim, ":terminal ++curwin bash --norc --noprofile");
      await until(() => shown(vim, "bash-"));
      const nested = path.join(t.dir, "nested");
      enter(vim, `exec ${t.fake(nested, ">")}`);
      const pid = await t.session("nested", vim, nested);
      t.tmux("send-keys", "-t", vim, "C-w", "N");
      enter(vim, ":terminal ++curwin bash --norc --noprofile");
      enter(vim, `PS1='$ '; clear; printf '%s\\n> \\n%s\\n' $(printf '─%.0s' $(seq 120)) $(printf '─%.0s' $(seq 120))`);
      await until(() => !shown(vim, "for shortcuts") && shown(vim, "─".repeat(120)));
      const screen: Screen = { text: t.tmux("capture-pane", "-p", "-e", "-t", vim), width: 120 };
      assert.equal(inputLine(screen, INPUT), "empty", `the shell's frame reads as an empty input line:\n${screen.text}`);
      const [session, host] = [procInfo(pid), procInfo(Number(t.tmux("display-message", "-p", "-t", vim, "#{pane_pid}").trim()))];
      assert.equal(host?.name, "vim");
      assert.ok(session && session.pgrp === session.tpgid, "the session holds its own terminal's foreground, vim's inner one");

      assert.equal((await t.post("/api/sessions/nested/message", { text: `touch ${ran}` })).status, 200);
      assert.deepEqual(t.store.takeInbox("nested").map((e) => e.answer), [`touch ${ran}`], "it goes as the desk's message");
      const keys = await t.post("/api/sessions/nested/keys", { action: "enter" });
      assert.equal(keys.status, 400);
      assert.match(((await keys.json()) as { error: string }).error, /not in its terminal's foreground/);
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(fs.existsSync(ran), false, "the shell vim shows ran nothing");
      assert.equal(t.received(nested), "", "and the hidden session got nothing");
    } finally {
      await t.close();
    }
  });
});
