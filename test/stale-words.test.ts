// "State, not a diary" (AGENTS.md, Principles): a card and its note refuse a commit hash or a date already past in
// what a write changes, keep what they already hold, and say when a deadline they carry has passed.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { addCard, addSubtask, boardLine, changeSubtask, editCard, LineRefused, moveCard, parseBoard, type ParsedBoard, staleRefusal, tickSubtask, TitleRefused } from "../src/board/board.ts";
import { mergeNote, NOTE_CHARS_MAX, noteFileText, parseNoteFile } from "../src/board/note.ts";
import { cardPassed, passedDates, staleWord } from "../src/web/board-rules.js";
import { withoutIds } from "./helpers.ts";

/** 17 December 2026, mid-morning local time: the day the tests read "today" as. */
const TODAY = new Date(2026, 11, 17, 10, 30);
const word = (text: string, today = TODAY) => {
  const found = staleWord(text, today);
  return found === undefined ? undefined : [found.kind, found.word];
};

describe("a hash or a past date in a text", () => {
  it("reads a commit hash: 7 to 40 hex characters with a letter and a digit, not part of a word, path or hyphenated id", () => {
    for (const [text, hash] of [
      ["Reglas 1 y 2 aplicadas (070e3c2, id de 6 hex)", "070e3c2"],
      ["fixed in 1e11cea.", "1e11cea"],
      ["d096c5f940ffb2287863d1e11cea00d0e41a1b2c", "d096c5f940ffb2287863d1e11cea00d0e41a1b2c"],
      ["range 070e3c2..d096c5f", "070e3c2"],
    ] as const) assert.deepEqual(word(text), ["hash", hash], text);
    for (const text of ["card #a3f9c1", "rv-mxhbx3ro-000078bb7eb", "GHSA-2xp9-vwfh-vxw4", "1234567 rows", "deadbeef", "550e8400-e29b-41d4-a716-446655440000", "src/a1b2c3d.ts", "src/a1b2c3d4/x", "localhost:4000/r/abc1234def", "a3f9c1", "x070e3c2", "070e3c2x", `${"a1".repeat(21)}`, "#a3f9c1d"]) {
      assert.equal(word(text), undefined, text);
    }
  });

  it("reads a date as d/m, d/m/yy, d/m/yyyy, yyyy-mm-dd and a day and month in words, English or Spanish, past only before today", () => {
    for (const [text, date] of [
      ["Pruebas (martes 15/12)", "15/12"],
      ["el 16/12/26", "16/12/26"],
      ["el 3/3/2026", "3/3/2026"],
      ["on 2026-12-16", "2026-12-16"],
      ["2026-12-16T09:00", "2026-12-16"],
      ["hecho el 15 de diciembre", "15 de diciembre"],
      ["el 3 de marzo de 2026", "3 de marzo de 2026"],
      ["sent 16 Dec.", "16 Dec."],
      ["sent Dec 16, 2026", "Dec 16, 2026"],
      ["since December 1st", "December 1st"],
      ["desde marzo 3 de 2026", undefined],
    ] as const) assert.deepEqual(word(text), date === undefined ? undefined : ["date", date], text);
    for (const text of ["today 17/12", "2026-12-17", "17 de diciembre", "Dec 18", "deadline 2027-01-05", "31/2", "13/13", "1/2/3", "v1.2/3", "a/15/12", "page 15/12x", "may 2 people", "set 2 flags", "el martes"]) {
      assert.equal(word(text), undefined, text);
    }
  });

  it("reads a d/m date without a year as the nearest one, so a deadline across the new year still stands", () => {
    assert.equal(word("campaña del 11/01"), undefined, "written in December: next January");
    assert.deepEqual(word("campaña del 11/01", new Date(2027, 0, 12)), ["date", "11/01"], "the day after it");
    assert.deepEqual(word("cierre el 20/12", new Date(2027, 0, 5)), ["date", "20/12"], "written in January: last December");
    assert.equal(word("3/3 tests pass"), undefined, "nearer next March than last");
    assert.deepEqual(word("3/3 tests pass", new Date(2026, 5, 1)), ["date", "3/3"]);
    assert.deepEqual(staleWord("12/12 pass", TODAY), { word: "12/12", at: 0, kind: "date", date: new Date(2026, 11, 12), yearless: true });
    assert.equal((staleWord("12/12/2026 pass", TODAY) as { yearless?: boolean }).yearless, false);
  });
});

describe("English words that are also months", () => {
  const JULY = new Date(2026, 6, 1);
  it("are no date: may, and dec, sep and mar written lowercase without a year", () => {
    for (const text of ["step 3 may fail", "these 2 may conflict", "may 2 people", "the 2 dec places", "Fix sep 3 parser", "4 mar tests"]) {
      assert.equal(word(text, JULY), undefined, text);
      assert.equal(word(text), undefined, text);
    }
  });

  it("still read in Spanish, capitalised, or with a year", () => {
    for (const [text, date] of [["el 3 de mayo de 2026", "3 de mayo de 2026"], ["mayo 3, 2026", "mayo 3, 2026"], ["sent 16 Dec", "16 Dec"], ["Sep 3", "Sep 3"], ["4 mar 2026", "4 mar 2026"], ["sep 3, 2026", "sep 3, 2026"]] as const) {
      assert.deepEqual(word(text, new Date(2026, 11, 31)), ["date", date], text);
    }
    assert.deepEqual(word("4 Mar", JULY), ["date", "4 Mar"], "capitalised");
  });

  it("gives the first of several, in the text's order, and every past date of a deadline-carrying text", () => {
    assert.deepEqual(word("2026-12-01 then 070e3c2"), ["date", "2026-12-01"]);
    assert.deepEqual(passedDates("from 1/12 to 20/12, not 070e3c2, and 2026-11-30", TODAY), ["1/12", "2026-11-30"]);
    const card = { title: "Campaña del 15/12", waits: "the bank, since 2026-12-01", subtasks: [{ text: "send by 16/12", done: false }, { text: "draft by 10/12", done: true }, { text: "deadline 15/12", done: false }] };
    assert.deepEqual(cardPassed(card, TODAY), ["15/12", "2026-12-01", "16/12"], "each once; a done subtask's says nothing");
  });
});

describe("a board line", () => {
  it("is refused with a hash or a past date, saying which word, why and what to write instead", () => {
    const refusal = (text: string, Refused?: typeof TitleRefused) => assert.throws(() => boardLine(text, "subtask", { today: TODAY, ...(Refused === undefined ? {} : { Refused }) }), (e: Error) => (Refused === undefined || e instanceof Refused) && e.message === staleRefusal(text, "subtask", TODAY));
    assert.equal(staleRefusal("Reglas 1 y 2 aplicadas (070e3c2, id de 6 hex)", "subtask", TODAY), 'subtask: "070e3c2" reads as a commit hash. A card says how it stands now and git keeps the hashes: write what that commit did. Nothing was written.');
    assert.equal(staleRefusal("Pruebas del modo demo (martes 15/12)", "title", TODAY), 'title: "15/12" is a date already past. A card says how it stands now, not when things happened: leave the date out (a deadline still to come is kept). If it is a deadline still to come, write its year ("15/12/2027"). If it is not a date, write it otherwise ("3 of 3", "24x7"). Nothing was written.');
    assert.equal(staleRefusal("12/12 pasan", "title", TODAY), 'title: "12/12" is a date already past. A card says how it stands now, not when things happened: leave the date out (a deadline still to come is kept). If it is a deadline still to come, write its year ("12/12/2027"). If it is not a date, write it otherwise ("3 of 3", "24x7"). Nothing was written.');
    assert.equal(staleRefusal("24/7 support", "title", TODAY), 'title: "24/7" is a date already past. A card says how it stands now, not when things happened: leave the date out (a deadline still to come is kept). If it is a deadline still to come, write its year ("24/7/2027"). If it is not a date, write it otherwise ("3 of 3", "24x7"). Nothing was written.');
    assert.match(staleRefusal("ratio 16/9", "title", TODAY) ?? "", /If it is not a date, write it otherwise/);
    assert.equal(staleRefusal("deadline 30/6", "title", TODAY), 'title: "30/6" is a date already past. A card says how it stands now, not when things happened: leave the date out (a deadline still to come is kept). If it is a deadline still to come, write its year ("30/6/2027"). If it is not a date, write it otherwise ("3 of 3", "24x7"). Nothing was written.');
    assert.match(staleRefusal("sent 16 Dec", "title", TODAY) ?? "", /write its year \("16 Dec 2027"\)\.  ?Nothing|write its year \("16 Dec 2027"\)\. Nothing/);
    assert.equal(staleRefusal("on 2026-12-16", "title", TODAY), 'title: "2026-12-16" is a date already past. A card says how it stands now, not when things happened: leave the date out (a deadline still to come is kept). Nothing was written.');
    assert.match(staleRefusal("fixed in 1e11cea", "note", TODAY, "project") ?? "", /A note says how things stand now and git keeps/);
    assert.equal(staleRefusal("campaña del 11/01", "title", TODAY), undefined);
    refusal("Reglas 1 y 2 aplicadas (070e3c2)");
    refusal("Pruebas (15/12)", TitleRefused);
    assert.equal(boardLine(" campaña del 11/01 ", "title", { today: TODAY }), "campaña del 11/01");
    assert.equal(boardLine("Pruebas (15/12)", "title", { today: TODAY, was: "Pruebas (15/12)" }), "Pruebas (15/12)", "the text the line holds now: not judged again");
    refusal("Pruebas (15/12)");
  });
});

// A board written by hand whose lines hold a past date and a hash, as boards did before the check: always past, whatever day the tests run.
const OLD = "# shop\n\n## Doing\n\n## Waiting\n- Pay (2020-01-05)\n  waits: the bank since 2020-01-05\n  - [ ] retry 070e3c2\n\n## Todo\n- Search\n\n## Done\n";

describe("a write to a board that already holds a hash or a past date", () => {
  const board = (): ParsedBoard => parseBoard(OLD);
  const text = (change: ReturnType<typeof addCard>) => (change.changed ? withoutIds(change.text) : assert.fail(change.why));

  it("goes through when it does not change those lines: tick, move, a subtask added, the waits line or title written again as they are", () => {
    assert.match(text(tickSubtask(board(), "Pay", "retry 070e3c2", true)), /- \[x\] retry 070e3c2/);
    assert.match(text(moveCard(board(), "Pay", "Todo")), /## Todo\n- Search\n- Pay \(2020-01-05\)\n {2}- \[ \] retry 070e3c2\n/);
    assert.match(text(moveCard(board(), "Pay", "Doing", { waits: "the bank since 2020-01-05" })), /## Doing\n- Pay \(2020-01-05\)\n {2}waits: the bank since 2020-01-05\n/);
    assert.match(text(addSubtask(board(), "Pay", "ask the bank")), /- \[ \] retry 070e3c2\n {2}- \[ \] ask the bank\n/);
    assert.match(text(editCard(board(), "Pay", { title: "Pay (2020-01-05)", waits: "the owner" })), /- Pay \(2020-01-05\)\n {2}waits: the owner\n/);
    assert.match(text(editCard(board(), "Search", { title: "Search box" })), /- Search box\n/);
    assert.equal(changeSubtask(board(), "Pay", "retry 070e3c2", "retry 070e3c2").changed, false, "the same text: nothing changed, nothing refused");
  });

  it("is refused for a line it changes or adds that still holds one, with the refusal of its kind, writing nothing", () => {
    const today = new Date();
    for (const [what, write, Refused, said] of [
      ["rename", () => editCard(board(), "Pay", { title: "Pay by card (2020-01-05)" }), TitleRefused, 'title: "2020-01-05" is a date already past'],
      ["waits", () => editCard(board(), "Pay", { waits: "the bank, asked 2020-01-06" }), LineRefused, 'waits: "2020-01-06" is a date already past'],
      ["move --waits", () => moveCard(board(), "Search", "Waiting", { waits: "070e3c2 to land" }), Error, 'waits: "070e3c2" reads as a commit hash'],
      ["subtask changed", () => changeSubtask(board(), "Pay", "retry 070e3c2", "retry d096c5f"), LineRefused, 'subtask: "d096c5f" reads as a commit hash'],
      ["subtask added", () => addSubtask(board(), "Search", "since 2020-02-01"), LineRefused, 'subtask: "2020-02-01" is a date already past'],
      ["card added", () => addCard(board(), { title: "Gift cards 070e3c2", column: "Todo" }), TitleRefused, 'title: "070e3c2" reads as a commit hash'],
      ["card added with a subtask", () => addCard(board(), { title: "Gift cards", column: "Todo", subtasks: ["since 2020-02-01"] }), Error, 'subtask: "2020-02-01" is a date already past'],
      ["card added with a waits line", () => addCard(board(), { title: "Gift cards", column: "Waiting", waits: "since 2020-02-01" }), Error, 'waits: "2020-02-01" is a date already past'],
    ] as const) assert.throws(write, (e: Error) => e instanceof Refused && e.message.startsWith(said) && e.message.endsWith("Nothing was written."), `${what} on ${today.toISOString()}`);
    assert.match(text(addCard(board(), { title: "Gift cards until 2099-01-01", column: "Todo" })), /- Gift cards until 2099-01-01\n/, "a deadline still to come");
  });
});

describe("a note", () => {
  const by = (at: string, session?: string) => ({ at, ...(session === undefined ? {} : { session }) });
  const T1 = "2026-12-14T10:00:00.000Z";
  const T2 = "2026-12-21T10:00:00.000Z";
  const note = (file: string, at = T1, was?: Parameters<typeof mergeNote>[0]) => mergeNote(was, parseNoteFile(file, "card", "f"), by(at, "s1"), "card").note;

  it("refuses a text or item with a hash or a date past on the write's own day, naming its section; what it holds already stays", () => {
    const first = note("## Next step\nShip before 20/12\n## Decisions\n- ids of 6 hex\n", T1);
    assert.equal(first.texts.next?.text, "Ship before 20/12", "a deadline still to come on the 14th");
    assert.throws(() => note("## Next step\nShip it, then 20/12 review\n", T2, first), { message: 'note, section "Next step": "20/12" is a date already past. A card says how it stands now, not when things happened: leave the date out (a deadline still to come is kept). If it is a deadline still to come, write its year ("20/12/2027"). If it is not a date, write it otherwise ("3 of 3", "24x7"). Nothing was written.' });
    assert.throws(() => note("## Decisions\n- ids of 6 hex\n- landed in 070e3c2\n", T2, first), { message: /^note, section "Decisions": "070e3c2" reads as a commit hash\./ });
    const kept = note("## Next step\nShip before 20/12\n## Decisions\n- ids of 6 hex\n- one id per card\n", T2, first);
    assert.deepEqual([kept.texts.next, kept.lists.decisions?.map((i) => i.text)], [first.texts.next, ["ids of 6 hex", "one id per card"]], "the old next step, written again as it is, passes");
    assert.throws(() => mergeNote(undefined, parseNoteFile("## Pitfalls\n- broke on 2020-01-05\n", "project", "f"), by(T2), "project"), { message: /^note, section "Pitfalls": "2020-01-05" is a date already past/ }, "the project's note too");
    assert.throws(() => mergeNote(undefined, parseNoteFile("## Pitfalls\n- landed in 070e3c2\n", "project", "f"), by(T2), "project"), { message: 'note, section "Pitfalls": "070e3c2" reads as a commit hash. A note says how things stand now and git keeps the hashes: write what that commit did. Nothing was written.' });
  });

  it("counts a note's characters as code points, as it says: 3,000 emoji fit, though they are 6,000 UTF-16 units", () => {
    const emoji = note(`## State\n${"😀".repeat(1000)}\n## Next step\n${"😀".repeat(1000)}\n## Decisions\n${Array.from({ length: 4 }, (_, i) => `- ${i}${"😀".repeat(240)}\n`).join("")}`);
    assert.ok(noteFileText(emoji, "card").length > NOTE_CHARS_MAX && [...noteFileText(emoji, "card")].length <= NOTE_CHARS_MAX);
  });

  it(`refuses a card's note that would grow over ${NOTE_CHARS_MAX} characters, as its file reads; one already over may still shrink`, () => {
    const decisions = (n: number, size: number) => `## Decisions\n${Array.from({ length: n }, (_, i) => `- ${i} ${"y".repeat(size)}`).join("\n")}\n`;
    const full = note(`## Next step\nGo on\n${decisions(9, 400)}`);
    assert.ok(noteFileText(full, "card").length <= NOTE_CHARS_MAX);
    assert.throws(() => note(`## State\n${"x".repeat(1000)}\n`, T1, full), { message: /^note: 4,\d{3} characters, over the 4,000 a note holds\. A note is how the card stands now, each section written replacing the one before: keep what the next session needs \(next step, state, decisions in force\); git, the desk and the archive keep how it got there\. Nothing was written\.$/ });
    // A note written before the cap, over it: a write that does not grow it goes through.
    const over = { ...full, texts: { ...full.texts, state: { text: "x".repeat(1500), at: T1 } } };
    assert.ok(noteFileText(over, "card").length > NOTE_CHARS_MAX);
    assert.equal(note("## State\nShorter\n", T1, over).texts.state?.text, "Shorter");
    assert.equal(note("## Next step\nGo\n", T1, over).texts.next?.text, "Go", "a write elsewhere that does not grow it");
    assert.throws(() => note("## Next step\nGo on again\n", T1, over), { message: /^note: 5,\d{3} characters, over the 4,000/ }, "one that grows it, though by a few characters");
    assert.equal(mergeNote(undefined, parseNoteFile(decisions(12, 400).replace("Decisions", "Pitfalls"), "project", "f"), by(T1), "project").note.lists.pitfalls?.length, 12, "the project's note keeps its own caps");
  });
});
