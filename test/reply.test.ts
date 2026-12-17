import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { asksSomething, endsInCode, Fences, nextStepIn, NEXT_STEP_MAX, shellSuggestionIn } from "../src/core/reply.ts";

describe("a reply's code fences, read once for every reader", () => {
  it("closes a block only on a fence of its mark at least as long, with nothing after it", () => {
    const fences = new Fences();
    const parts = ["text", "````md", "```", "~~~", "````", "after"].map((l) => fences.read(l));
    assert.deepEqual(parts, ["text", "open", "inside", "inside", "close", "text"]);
  });

  it("reads a backtick fence whose info string holds a backtick as inline code, not a block", () => {
    assert.equal(endsInCode("```a```\nIs this asked?"), false);
    assert.equal(asksSomething("```a```\nIs this asked?"), true);
  });

  it("asks nothing with a question mark inside a block, even one its longer fence keeps open past a shorter one", () => {
    assert.equal(asksSomething("````\nwhy?\n```\nstill code?\n````"), false);
  });

  it("finds a shell line inside a block opened by tildes", () => {
    assert.equal(shellSuggestionIn("Run it:\n~~~\n! npm test\n~~~"), "! npm test");
  });
});

describe("the next step a reply ends with", () => {
  it("reads the last line that says anything, and gives the reply without it to the question's readers", () => {
    const { step, rest } = nextStepIn("Done the parser.\n\nShall I go on?\n\nNext step: write the writer; right when its tests pass.\n");
    assert.deepEqual(step, { text: "write the writer; right when its tests pass." });
    assert.equal(rest, "Done the parser.\n\nShall I go on?");
    assert.equal(asksSomething(rest.split("\n\n").at(-1) ?? ""), true);
  });

  it("takes the card it names and a bold mark, and drops an id that is not a card's", () => {
    assert.deepEqual(nextStepIn("**Next step (#a3f9c1):** test the page").step, { text: "test the page", card: "a3f9c1" });
    assert.deepEqual(nextStepIn("Next step (#aaaaaa): x").step, { text: "x" }, "no card id has only letters: it names no card");
  });

  it("finds none when the line is not last, is inside code, or says nothing", () => {
    assert.equal(nextStepIn("Next step: a\n\nThen more text.").step, undefined);
    assert.equal(nextStepIn("```\nNext step: a\n```").step, undefined);
    assert.equal(nextStepIn("Next step:   ").step, undefined);
    assert.equal(nextStepIn("Notes on the next step: none").step, undefined);
  });

  it("refuses a line with a hidden character, as a note file's line is, saying which", () => {
    const read = nextStepIn("Next step: run \u202etset\u202c it");
    assert.equal(read.step, undefined);
    assert.equal(read.refused, "it has a hidden or control character (U+202E) at character 5 of its text; write it without one");
    assert.equal(nextStepIn("Next step: keep \u2764\u200D\u{1F525} going").refused, "it has a hidden or control character (U+200D) at character 7 of its text; it joins an emoji typed without its selector (U+FE0F): retype the emoji from the keyboard or pick it from the emoji picker, as without the character it splits in two");
    assert.equal(nextStepIn("Next step: a").refused, undefined);
  });

  it("cuts a long step to its limit", () => {
    const text = nextStepIn(`Next step: ${"x".repeat(NEXT_STEP_MAX + 50)}`).step?.text ?? "";
    assert.equal(text.length, NEXT_STEP_MAX);
    assert.ok(text.endsWith("…"));
  });
});
