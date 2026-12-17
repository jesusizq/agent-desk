import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { promisify } from "node:util";
import { everyMatchFlags } from "../src/web/input-rules.js";
import { renderOptionsPage } from "../src/cli/review-options.ts";
import { inlinePage, localAssets, pageRoundOf, pageTitle } from "../src/cli/review-page.ts";
import { InputError } from "../src/core/check.ts";
import { readReview, REVIEW_ROUNDS_KEPT, reviewStatus } from "../src/core/model.ts";
import { awaitsDeveloper, inToReview, lateLine, lateUnseen, OPTIONS_KEY, parseProgress, reviewCsp, reviewDocument, REVIEW_STATE_MAX, reviewLine, reviewNeedsYou, roundKey, roundUnopened } from "../src/web/review-rules.js";
import { optionsText, readOptionMarks } from "../src/core/options.ts";
import { readReviewChange, ReviewClosed, RoundConflict, roundStem, StaleReview, Store, Undeliverable } from "../src/store/store.ts";
import { Browser, findChrome } from "./browser.ts";
import { addSession, PNG, serve, shownOf, tempHome, testStore, toShow, withFsMock } from "./helpers.ts";

const run = promisify(execFile);
const WORKER = path.join(import.meta.dirname, "fixtures", "worker.ts");
const SHIM = fs.readFileSync(path.join(import.meta.dirname, "..", "src", "web", "review-shim.js"), "utf8");
const PAGE = "<!doctype html><html><head><title>Cards</title></head><body><p>12 cards</p></body></html>";

/** The store's reviewAlertsSince, read with no problem. */
function alertsSince(store: Store): string {
  const problems: string[] = [];
  const since = store.reviewAlertsSince(problems);
  assert.deepEqual(problems, []);
  return since;
}

let alertsWrites = 0;
/**
 * Writes `text` in the store's review-alerts.json with a time of its own: written within one clock tick (and a
 * file made anew may get the inode just freed), it would keep its stamp and the store would not read it again.
 */
function replaceAlerts(store: Store, text: string): void {
  fs.writeFileSync(store.paths.reviewAlerts, text);
  const at = new Date(Date.UTC(2026, 0, 1) + ++alertsWrites * 1000);
  fs.utimesSync(store.paths.reviewAlerts, at, at);
}

function withReview(title = "Proposals"): { store: Store; id: string } {
  const store = testStore();
  addSession(store);
  return { store, id: store.publishReview({ sessionId: "s1", title, html: PAGE }).id };
}

describe("reviews in the store", () => {
  it("publishes a page, and the same title again as its next round, which starts with an empty saved state, the round before keeping its own", () => {
    const { store, id } = withReview();
    assert.match(id, /^rv-/);
    store.changeReviewState(id, { round: 1, ops: [{ op: "set", key: "card-1", value: "yes" }], progress: "1/12", summary: "card 1: yes" }, "local");
    const again = store.publishReview({ sessionId: "s1", title: "  proposals ", html: PAGE.replace("12", "13") });
    assert.equal(again.id, id, "same project and title, case and spaces aside");
    assert.deepEqual(again.rounds.map((r) => r.n), [1, 2]);
    assert.equal(store.reviewPage(id)?.html.includes("13 cards"), true, "the latest round's page");
    assert.deepEqual(store.reviewState(id), { data: {}, rev: 1 }, "round 2 starts empty, its revision past round 1's");
    assert.deepEqual([again.progress, again.hasSummary], [undefined, false], "nor round 1's progress or copied text");
    assert.deepEqual(store.earlierRoundAnswers(id), [{ round: 1, answers: { data: { "card-1": "yes" }, summary: "card 1: yes", rev: 1 } }], "round 1's answers kept with it");
    store.closeReview(id);
    assert.notEqual(store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE }).id, id, "a closed review is not continued");
    store.upsertSession({ id: "s2", provider: "Test", project: { name: "other", dir: "/work/other" } });
    assert.notEqual(store.publishReview({ sessionId: "s2", title: "Proposals", html: PAGE }).id, id, "nor one of another project");
  });

  it("records a session's read as of what it was shown: a round published and sent while the review was being shown stays unread", () => {
    const { store, id } = withReview("Replies, round 1");
    store.markReviewOpened(id);
    store.sendReview(id, "other", shownOf(store, id));
    const shown = toShow(store, id);
    // While the CLI prints round 1, the session publishes round 2 and the developer sends it.
    store.publishReview({ sessionId: "s1", title: "Replies, round 2", html: PAGE, roundOf: id });
    store.markReviewOpened(id);
    store.sendReview(id, "other", shownOf(store, id));
    const read = store.recordReviewRead(shown, "s1", new Map());
    assert.equal(read.collected?.round, 1, "the round it was shown");
    assert.equal(reviewStatus(read), "sent, not read", "round 2's send not read: the next session is told of it");
    assert.equal(reviewStatus(store.recordReviewRead(toShow(store, id), "s1", new Map())), "read");
    assert.equal(store.recordReviewRead(shown, "s1", new Map()).collected?.round, 2, "an older read recorded late does not undo a newer one");
  });

  it("publishes a page under a new title as the next round of the review it names, its answers and sends kept, the round before waiting no more", () => {
    const { store, id } = withReview("Replies, round 1");
    store.changeReviewState(id, { round: 1, ops: [{ op: "set", key: "card-1", value: "yes" }], progress: "1/2" }, "local");
    store.markReviewOpened(id);
    store.sendReview(id, "other", shownOf(store, id), "Shorter, please.");
    store.upsertSession({ id: "s2", provider: "Test", project: { name: "shop", dir: "/work/shop" } });
    const next = store.publishReview({ sessionId: "s2", title: "Replies, round 2", html: PAGE, roundOf: id });
    assert.equal(next.id, id, "the same review");
    assert.equal(next.title, "Replies, round 2", "under its new title");
    assert.deepEqual(next.rounds.map((r) => [r.n, r.sessionId]), [[1, "s1"], [2, "s2"]]);
    assert.equal(next.sessionId, "s2", "on the card of the session that published it");
    assert.deepEqual(store.reviewState(id).data, {}, "round 2 starts with an empty saved state");
    assert.deepEqual(store.earlierRoundAnswers(id).map((x) => [x.round, x.answers.data]), [[1, { "card-1": "yes" }]], "round 1's kept with it");
    assert.equal(next.sends.length, 1, "the send of round 1 kept");
    assert.equal(store.decisions({ project: { name: "shop" }, limit: 10 }).decisions.filter((d) => d.source === "question" && d.question.review?.id === id).length, 2, "round 1's answers and note in its history");
    assert.equal(store.listReviews().filter((r) => !r.closedAt).length, 1, "one review open, its latest round the one that waits");
    assert.equal(reviewNeedsYou(next, alertsSince(store)), true, "the new round calls the developer");
    assert.equal(awaitsDeveloper(next), true);
  });

  it("refuses a title that continues no review while the conversation has open reviews in the project it published the latest round of, naming them, unless it is a separate review", () => {
    const { store, id } = withReview("Pay button");
    store.markReviewOpened(id);
    store.sendReview(id, "other", shownOf(store, id));
    const before = JSON.stringify(store.listReviews());
    const refused = (sessionId: string, title: string, message: RegExp) => assert.throws(() => store.publishReview({ sessionId, title, html: PAGE }), (e: Error) => e instanceof InputError && message.test(e.message), title);
    const named = (...reviews: [string, string][]) =>
      new RegExp(`^this conversation has open reviews in this project \\(${reviews.map(([i, t]) => `${i} "${t}"`).join(", ")}\\) and the page does not say whether it is the next round of one: if it is, add --round-of <its id> \\(or put <meta name="agent-desk-round-of" content="<its id>"> in the page\\), else --new for a separate review; nothing was published$`);
    refused("s1", "Architecture", named([id, "Pay button"]));
    assert.equal(JSON.stringify(store.listReviews()), before, "nothing written, its round sent before included");
    assert.equal(store.publishReview({ sessionId: "s1", title: "pay BUTTON", html: PAGE }).rounds.length, 2, "its own title is its next round, as before");
    const separate = store.publishReview({ sessionId: "s1", title: "Pricing", html: PAGE, separate: true });
    assert.notEqual(separate.id, id);
    refused("s1", "Architecture", named([separate.id, "Pricing"], [id, "pay BUTTON"]));
    assert.throws(() => store.publishReview({ sessionId: "s1", title: "pricing", html: PAGE, separate: true }), (e: Error) => e instanceof InputError && e.message.includes(`review ${separate.id} of this project, open, has that title already: publish without --new`));
    assert.throws(() => store.publishReview({ sessionId: "s1", title: "x", html: PAGE, separate: true, roundOf: id }), /--round-of\) or a separate review \(--new\), not both/);
    // The conversation went on as s4: its reviews are s4's to continue, and refused the same.
    store.upsertSession({ id: "s4", provider: "Test", project: { name: "shop", dir: "/work/shop" } });
    store.updateSession("s1", (s) => ({ ...s, state: "ended", endedAt: "2026-10-28T08:00:00.000Z", continuedAs: "s4" }));
    refused("s4", "Architecture", named([separate.id, "Pricing"], [id, "pay BUTTON"]));
    // Reviews of other conversations, of other projects, or closed do not count.
    store.upsertSession({ id: "s2", provider: "Test", project: { name: "shop", dir: "/work/shop" } });
    assert.equal(store.publishReview({ sessionId: "s2", title: "Checkout", html: PAGE }).rounds.length, 1, "another conversation's open reviews are not this one's");
    store.upsertSession({ id: "s3", provider: "Test", project: { name: "other", dir: "/work/other" } });
    assert.equal(store.publishReview({ sessionId: "s3", title: "Elsewhere", html: PAGE }).rounds.length, 1);
    store.closeReview(separate.id);
    store.closeReview(id);
    assert.equal(store.publishReview({ sessionId: "s4", title: "Architecture", html: PAGE }).rounds.length, 1, "closed, nothing to continue");
  });

  it("reads a round marker at the end of a title, as the real titles write it", () => {
    const stem = (title: string) => roundStem(title);
    for (const n of [4, 5, 9]) assert.deepEqual(stem(`Respuesta a Karen, ronda ${n}`), { stem: "respuesta a karen", marked: true });
    assert.deepEqual(stem("BPA: respuesta a Natasha (envío pagado a socios), ronda 2"), { stem: "bpa: respuesta a natasha (envio pagado a socios)", marked: true });
    assert.deepEqual(stem("BPA: respuesta a Natasha (envío pagado a socios)"), { stem: "bpa: respuesta a natasha (envio pagado a socios)", marked: false });
    assert.equal(stem("Lo que Marta no tiene · 2.ª ronda").stem, stem("Lo que Marta no tiene · 3.ª ronda").stem);
    assert.equal(stem("Lo que Marta no tiene · 3.ª ronda").stem, "lo que marta no tiene");
    assert.deepEqual(stem("Respuesta a Karen Burke (ronda 2)"), { stem: "respuesta a karen burke", marked: true });
    assert.deepEqual(stem("Emails de primera sesión y mitad de prueba (ronda 3)"), { stem: "emails de primera sesion y mitad de prueba", marked: true });
    for (const title of ["Plan, round 12", "Plan [ronda 3]", "Plan, 2nd round", "Plan (iteración 3)", "Plan · iteration 2", "Plan - Round 4"]) assert.deepEqual(stem(title), { stem: "plan", marked: true }, title);
    // A version or a count names what is reviewed, never its round: real titles that would otherwise continue each other.
    for (const title of ["Actualizar a Node v20", "Actualizar a Node v22", "Esquema API v1", "Esquema API v2", "Costes R2", "Release v1", "Top 10 r", "Plan v2", "Plan - r5", "Plan [v3]", "Plan versión 2", "Plan version 2"]) {
      assert.equal(stem(title).marked, false, title);
    }
    // Parts of one set, counts and markers inside a title are no rounds.
    for (const title of ["Correos de ChatGPT 1 de 2 (casos 1-66): marca los aprobados", "Correos de backlink: tu borrador frente a ChatGPT (8)", "Borradores 19/11 (v2): 53 ámbar", "Pruebas (2/3)", "Fase 2", "v2", "Correos de Claude: CFCE y Psychodrama Online, ronda 2 (marca los aprobados)"]) {
      assert.equal(stem(title).marked, false, title);
    }
  });

  it("takes a title ending in a round marker as the next round of the one open review of the same title without it, from the terminal or a page opened in the browser", () => {
    const { store, id } = withReview("Respuesta a Karen, ronda 4");
    store.changeReviewState(id, { round: 1, ops: [{ op: "set", key: "card-1", value: "yes" }] }, "local");
    store.markReviewOpened(id);
    const r5 = store.publishReview({ sessionId: "s1", title: "Respuesta a Karen, ronda 5", html: PAGE });
    assert.equal(r5.id, id, "no flag needed: the same title but for its round");
    assert.equal(r5.title, "Respuesta a Karen, ronda 5");
    const r6 = store.publishOpenedPage({ sessionId: "s1", title: "Respuesta a Karen, ronda 6", html: PAGE, page: "/work/shop/review-r6.html" });
    assert.equal(r6.review.id, id);
    assert.equal(r6.continued, "Respuesta a Karen, ronda 5", "its title before, for the session to be told");
    assert.deepEqual(store.reviewState(id).data, {}, "round 6 starts with an empty saved state");
    assert.deepEqual(store.earlierRoundAnswers(id).map((x) => [x.round, x.answers.data]), [[1, { "card-1": "yes" }]], "round 1's own keys kept with it, rounds that saved nothing left out");
    assert.deepEqual(store.listReviews().filter((r) => !r.closedAt).map((r) => r.id), [id], "the earlier rounds pending no more");
    assert.equal(roundUnopened(r6.review), true, "the new round is New");
    // In another conversation, the same title without its round is the same.
    store.upsertSession({ id: "s2", provider: "Test", project: { name: "shop", dir: "/work/shop" } });
    const bpa = store.publishReview({ sessionId: "s2", title: "BPA: respuesta a Natasha (envío pagado a socios)", html: PAGE });
    assert.equal(store.publishReview({ sessionId: "s2", title: "BPA: respuesta a Natasha (envío pagado a socios), ronda 2", html: PAGE }).id, bpa.id);
    assert.equal(store.publishOpenedPage({ sessionId: "s2", title: "BPA: respuesta a Natasha (envío pagado a socios), ronda 3", html: PAGE }).review.rounds.length, 3);
  });

  it("reads a round marker only within the conversation that published the review: another conversation's page of that title is a review of its own, nothing of the first carried over", () => {
    const store = testStore();
    addSession(store);
    store.upsertSession({ id: "s2", provider: "Test", project: { name: "shop", dir: "/work/shop" } });
    const node = store.publishReview({ sessionId: "s2", title: "Actualizar a Node, ronda 1", html: PAGE });
    store.changeReviewState(node.id, { round: 1, ops: [{ op: "set", key: "notes", value: "pin 20.11" }], summary: "keep 20.11" }, "remote");
    const before = JSON.stringify([store.getReview(node.id), store.reviewState(node.id)]);
    const mine = store.publishReview({ sessionId: "s1", title: "Actualizar a Node, ronda 2", html: PAGE });
    assert.notEqual(mine.id, node.id, "s1 never published a round of it: a review of its own");
    assert.deepEqual(store.reviewState(mine.id), { data: {}, rev: 0 }, "without s2's notes");
    const opened = store.publishOpenedPage({ sessionId: "s1", title: "Actualizar a Node, ronda 3", html: PAGE });
    assert.notEqual(opened.review.id, node.id, "nor from the browser");
    assert.equal(JSON.stringify([store.getReview(node.id), store.reviewState(node.id)]), before, "s2's review untouched, its answers its own");
    // The versions in the real titles are no round markers: v22 is a review of its own even in the same conversation.
    const v20 = store.publishReview({ sessionId: "s2", title: "Actualizar a Node v20", html: PAGE, separate: true });
    assert.throws(() => store.publishReview({ sessionId: "s2", title: "Actualizar a Node v22", html: PAGE }), (e: Error) => e instanceof InputError && e.message.startsWith("this conversation has open reviews"), "no signal: refused, naming them");
    assert.equal(store.publishOpenedPage({ sessionId: "s2", title: "Actualizar a Node v22", html: PAGE }).review.rounds.length, 1, "from the browser, a review of its own");
    assert.equal(store.getReview(v20.id)?.rounds.length, 1);
  });

  it("never takes a page as the next round of a review by guess: two reviews of the same title without its round, or none, make a new review naming the conversation's", () => {
    const { store, id } = withReview("Design, ronda 1");
    const other = store.publishReview({ sessionId: "s1", title: "Design (ronda 1)", html: PAGE, separate: true });
    assert.throws(() => store.publishReview({ sessionId: "s1", title: "Design, ronda 2", html: PAGE }), (e: Error) => e instanceof InputError && e.message.startsWith("this conversation has open reviews"), "two of that title: refused from the terminal");
    const opened = store.publishOpenedPage({ sessionId: "s1", title: "Design, ronda 2", html: PAGE });
    assert.equal(opened.review.rounds.length, 1, "a new review");
    assert.deepEqual(opened.review.mayContinue, [other.id, id], "naming them, the latest first");
    assert.deepEqual(store.getReview(opened.review.id)?.mayContinue, [other.id, id], "kept in the store");
    assert.equal(opened.continued, undefined);
  });

  it("takes an unrelated page opened in the browser as a new review, never as the round of the conversation's one open review, nothing of it carried over", () => {
    const store = testStore();
    addSession(store);
    const options = '<html><head><title>Pay button</title></head><body><div data-agent-desk-option="Green">G</div><div data-agent-desk-option="Blue">B</div></body></html>';
    const pay = store.publishReview({ sessionId: "s1", title: "Pay button", html: options });
    const marks = JSON.stringify({ groups: [{ name: "", options: [{ label: "Green", pick: "choose" }] }] });
    store.changeReviewState(pay.id, { round: 1, ops: [{ op: "set", key: OPTIONS_KEY, value: marks }], progress: "1/1", summary: "Green it is" }, "local");
    const payBefore = JSON.stringify(store.getReview(pay.id));
    const opened = store.publishOpenedPage({ sessionId: "s1", title: "Architecture", html: PAGE, page: "/tmp/arch.html" });
    assert.notEqual(opened.review.id, pay.id, "a review of its own");
    assert.equal(opened.review.title, "Architecture");
    assert.deepEqual(opened.review.mayContinue, [pay.id], "naming the one it may continue");
    assert.equal(opened.continued, undefined);
    assert.deepEqual(store.reviewState(opened.review.id), { data: {}, rev: 0 }, "no saved state of Pay button");
    assert.equal(opened.review.progress, undefined, "nor its progress");
    assert.equal(opened.review.hasSummary, false, "nor its copied text");
    assert.equal(JSON.stringify(store.getReview(pay.id)), payBefore, "Pay button untouched: its title, round and progress");
    assert.equal(optionsText(store.reviewState(pay.id).data), 'Options marked in the page:\nChosen: "Green"', "its answers its own");
    assert.equal(reviewNeedsYou(store.getReview(pay.id)!, alertsSince(store)), true, "still waiting on the developer");
  });

  it("takes a page whose agent-desk-round-of tag names a review of this conversation as its next round, and says why it does not otherwise", () => {
    const { store, id } = withReview("Pay button");
    const marked = store.publishOpenedPage({ sessionId: "s1", title: "Checkout flow", html: PAGE, marked: id });
    assert.equal(marked.review.id, id, "the review the page names");
    assert.equal(marked.continued, "Pay button");
    assert.equal(marked.review.title, "Checkout flow");
    // From the terminal, the tag is taken the same way.
    assert.equal(store.publishReview({ sessionId: "s1", title: "Checkout flow, take 3", html: PAGE, marked: id }).id, id);
    // A conversation that went on under another id is the same conversation.
    store.upsertSession({ id: "s4", provider: "Test", project: { name: "shop", dir: "/work/shop" } });
    store.updateSession("s1", (s) => ({ ...s, state: "ended", endedAt: "2026-10-28T08:00:00.000Z", continuedAs: "s4" }));
    assert.equal(store.publishOpenedPage({ sessionId: "s4", title: "Checkout flow 4", html: PAGE, marked: id }).review.id, id);
    // Another conversation's page naming it is not followed: a new review, the reason said; refused from the terminal.
    store.upsertSession({ id: "s2", provider: "Test", project: { name: "shop", dir: "/work/shop" } });
    const before = JSON.stringify(store.getReview(id));
    const stray = store.publishOpenedPage({ sessionId: "s2", title: "Old page", html: PAGE, marked: id });
    assert.notEqual(stray.review.id, id);
    assert.equal(stray.unfollowed, `review ${id}, named by the page's agent-desk-round-of tag, was not published by this conversation; publish this page as its next round with agent-desk review "<title>" --page <file> --round-of ${id}, or take the page's agent-desk-round-of tag out of the page`);
    assert.throws(() => store.publishReview({ sessionId: "s2", title: "Old page 2", html: PAGE, marked: id }), (e: Error) => e instanceof InputError && e.message.endsWith("out of the page; nothing was published"));
    assert.equal(JSON.stringify(store.getReview(id)), before, "untouched");
    // One closed, or unknown, neither.
    store.closeReview(id);
    const closed = store.publishOpenedPage({ sessionId: "s4", title: "Checkout flow 5", html: PAGE, marked: id });
    assert.notEqual(closed.review.id, id);
    assert.match(closed.unfollowed ?? "", new RegExp(`^review ${id}, named by the page's agent-desk-round-of tag, is closed`));
    assert.match(store.publishOpenedPage({ sessionId: "s4", title: "Checkout flow 6", html: PAGE, marked: "rv-none" }).unfollowed ?? "", /^no review rv-none in the store, named by/);
  });

  it("publishes nothing when the signals name different reviews: the page's tag and its title, the tag and --round-of, the tag and --new", () => {
    const { store, id } = withReview("Pay button");
    store.changeReviewState(id, { round: 1, ops: [{ op: "set", key: "notes", value: "mine" }] }, "local");
    store.upsertSession({ id: "s2", provider: "Test", project: { name: "shop", dir: "/work/shop" } });
    const checkout = store.publishReview({ sessionId: "s2", title: "Checkout", html: PAGE });
    store.changeReviewState(checkout.id, { round: 1, ops: [{ op: "set", key: "notes", value: "s2's" }] }, "remote");
    const third = store.publishReview({ sessionId: "s1", title: "Pricing", html: PAGE, separate: true });
    const before = JSON.stringify([store.listReviews(), store.reviewState(id), store.reviewState(checkout.id)]);
    const conflict = (message: RegExp) => (e: Error) => e instanceof RoundConflict && message.test(e.message) && e.message.endsWith("; nothing was published");
    // Tagged as s1's Pay button, titled as s2's Checkout: neither is guessed.
    const tagTitle = new RegExp(`^the page's agent-desk-round-of tag names review ${id}, and its title "Checkout" continues review ${checkout.id} "Checkout"`);
    assert.throws(() => store.publishOpenedPage({ sessionId: "s1", title: "Checkout", html: PAGE, marked: id }), conflict(tagTitle), "from the browser");
    assert.throws(() => store.publishReview({ sessionId: "s1", title: "Checkout", html: PAGE, marked: id }), conflict(tagTitle), "from the terminal");
    assert.throws(() => store.publishReview({ sessionId: "s1", title: "Pay button, ronda 2", html: PAGE, marked: third.id }), conflict(new RegExp(`tag names review ${third.id}, and its title "Pay button, ronda 2" continues review ${id}`)), "a title continuing by its round marker too");
    assert.throws(() => store.publishReview({ sessionId: "s1", title: "Next", html: PAGE, roundOf: id, marked: third.id }), conflict(new RegExp(`^--round-of names review ${id} and the page's agent-desk-round-of tag names review ${third.id}`)));
    assert.throws(() => store.publishReview({ sessionId: "s1", title: "Next", html: PAGE, separate: true, marked: id }), conflict(new RegExp(`^the page's agent-desk-round-of tag names review ${id}, and --new asks for a separate review`)));
    assert.equal(JSON.stringify([store.listReviews(), store.reviewState(id), store.reviewState(checkout.id)]), before, "nothing written, each review's answers its own");
    // Signals that agree are taken.
    assert.equal(store.publishReview({ sessionId: "s1", title: "Pay button", html: PAGE, marked: id }).id, id);
    assert.equal(store.publishReview({ sessionId: "s1", title: "Pay button, ronda 3", html: PAGE, roundOf: id, marked: id }).id, id);
    // Tag and title agree on a review of another conversation: the title alone continues it, the tag not called unfollowed.
    assert.equal(store.publishReview({ sessionId: "s2", title: "Pay button, ronda 3", html: PAGE, marked: id }).id, id);
    const agreed = store.publishOpenedPage({ sessionId: "s2", title: "Pay button, ronda 3", html: PAGE, marked: id });
    assert.deepEqual([agreed.review.id, agreed.review.rounds.length, agreed.unfollowed], [id, 5, undefined]);
  });

  it("keeps a round's whole saved state with that round: its next round starts empty, even where its options repeat the same labels, and a send records only its own answers", () => {
    const store = testStore();
    addSession(store);
    const page = (...labels: string[]) => `<html><body><section data-agent-desk-group="Colour">${labels.map((l) => `<div data-agent-desk-option="${l}">${l}</div>`).join("")}</section></body></html>`;
    const id = store.publishReview({ sessionId: "s1", title: "Pay button", html: page("A", "B") }).id;
    const marks = JSON.stringify({ groups: [{ name: "Colour", options: [{ label: "A", pick: "choose" }, { label: "B", pick: "discard", note: "too pale" }] }] });
    // The page's own keys, as real pages name them.
    const own = { "xd-choices:Pay button": '["A"]', "coprm-propuesta": "A", "miniaturz-gpt-ab-3": "left" };
    store.changeReviewState(id, { round: 1, ops: [{ op: "set", key: OPTIONS_KEY, value: marks }, ...Object.entries(own).map(([key, value]) => ({ op: "set" as const, key, value }))], summary: "A it is", progress: "1/2" }, "local");
    const { rev } = store.reviewState(id);
    const next = store.publishReview({ sessionId: "s1", title: "Pay button, take 2", html: page("A", "B"), roundOf: id });
    assert.deepEqual(store.reviewState(id), { data: {}, rev }, "round 2 starts empty: no marks of the same labels, none of the page's own keys, no copied text");
    assert.deepEqual([next.hasSummary, next.progress], [false, undefined]);
    const [earlier, ...more] = store.earlierRoundAnswers(id);
    assert.deepEqual(more, []);
    assert.deepEqual(earlier, { round: 1, answers: { data: { [OPTIONS_KEY]: marks, ...own }, summary: "A it is", rev } }, "round 1's whole saved state, with that round");
    // Round 2's own answers, and only they, are recorded when it is sent.
    const mine = JSON.stringify({ groups: [{ name: "Colour", options: [{ label: "B", pick: "choose" }] }] });
    store.changeReviewState(id, { round: 2, ops: [{ op: "set", key: OPTIONS_KEY, value: mine }] }, "local");
    store.markReviewOpened(id);
    store.sendReview(id, "other", shownOf(store, id));
    const decision = store.decisions({ project: { name: "shop" }, limit: 10 }).decisions.find((d) => d.source === "question" && d.question.review?.id === id);
    assert.ok(decision?.source === "question");
    assert.equal(decision.question.text, "Review «Pay button, take 2», round 2");
    assert.equal(decision.question.answer?.text, 'Options marked in the page:\n[Colour] Chosen: "B"', "round 2's marks alone: nothing of round 1's");
    // Round 3 starts empty too; every round that saved something keeps it.
    store.publishReview({ sessionId: "s1", title: "Pay button, take 3", html: "<html><body><script>draw()</script></body></html>", roundOf: id });
    assert.deepEqual(store.reviewState(id).data, {});
    assert.deepEqual(store.earlierRoundAnswers(id).map((x) => [x.round, Object.keys(x.answers.data)]), [[1, [OPTIONS_KEY, ...Object.keys(own)]], [2, [OPTIONS_KEY]]]);
  });

  it("refuses a change made in a round a newer one replaced, saving nothing: a phone back online, or a frame still open, never writes into the new round", () => {
    const { store, id } = withReview();
    store.changeReviewState(id, { round: 1, ops: [{ op: "set", key: "card-1", value: "yes" }] }, "remote");
    store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE });
    const before = JSON.stringify([store.getReview(id), store.reviewState(id), store.earlierRoundAnswers(id)]);
    // What the phone marked offline in round 1, flushed once round 2 is out.
    assert.throws(
      () => store.changeReviewState(id, { round: 1, ops: [{ op: "set", key: OPTIONS_KEY, value: JSON.stringify({ groups: [{ name: "", options: [{ label: "A", pick: "choose" }] }] }) }], summary: "A", progress: "2/2" }, "remote"),
      (e: Error) => e instanceof StaleReview && e.round === 2 && e.message === "the review has a new round, 2, since round 1 was shown; what was changed in round 1 was not saved into it",
    );
    assert.equal(JSON.stringify([store.getReview(id), store.reviewState(id), store.earlierRoundAnswers(id)]), before, "nothing written: round 2 empty, round 1's answers as they were");
    assert.throws(() => store.changeReviewState(id, { round: 3, ops: [] }, "local"), StaleReview, "nor a round not published");
    assert.equal(store.changeReviewState(id, { round: 2, ops: [{ op: "set", key: "card-2", value: "no" }] }, "local").rev, 2);
    assert.deepEqual(store.reviewState(id).data, { "card-2": "no" });
  });

  it("keeps a change made in a round a newer one replaced as that round's late answers, apart from what it held, never the new round's, the round left closed", () => {
    const { store, id } = withReview();
    store.changeReviewState(id, { round: 1, ops: [{ op: "set", key: "card-1", value: "yes" }], summary: "card 1: yes" }, "remote");
    store.markReviewOpened(id);
    store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE });
    store.markReviewOpened(id);
    const before = store.getReview(id);
    const held = store.earlierRoundAnswers(id)[0]?.answers;
    assert.deepEqual(held, { data: { "card-1": "yes" }, summary: "card 1: yes", rev: 1 });
    // What the phone changed offline in round 1, handed over once round 2 is out; its counter is no answer.
    const mark = store.keepLateAnswers(id, { round: 1, ops: [{ op: "set", key: "card-2", value: "no" }, { op: "remove", key: "card-1" }], summary: "card 2: no", progress: "2/12" });
    assert.deepEqual([mark.round, mark.rev, mark.seenRev], [1, 1, undefined]);
    const after = store.getReview(id);
    assert.ok(before && after);
    const { late, ...rest } = after;
    assert.deepEqual(rest, before, "its rounds, opening, sends and progress as they were: round 1 stays closed, nothing calls");
    assert.deepEqual(late, [mark]);
    assert.deepEqual(lateUnseen(after), [mark], "the session has not seen them");
    assert.deepEqual([reviewNeedsYou(after, ""), awaitsDeveloper(after)], [reviewNeedsYou(before, ""), awaitsDeveloper(before)]);
    assert.deepEqual(store.reviewState(id), { data: {}, rev: 1 }, "round 2 holds nothing of them");
    assert.deepEqual(
      store.earlierRoundAnswers(id),
      [{ round: 1, answers: held, late: { round: 1, changes: { "card-2": "no", "card-1": null }, cleared: false, summary: "card 2: no", rev: 1 } }],
      "kept apart from what round 1 held when round 2 was published, which stays as it was",
    );
    assert.equal(fs.statSync(store.paths.reviewRoundLate(id, 1)).mode & 0o777, 0o600);
    // Round 2's send records round 2's answers alone, and leaves round 1's late ones unseen.
    store.changeReviewState(id, { round: 2, ops: [{ op: "set", key: "card-3", value: "yes" }], summary: "card 3: yes" }, "local");
    store.sendReview(id, "other", shownOf(store, id));
    assert.deepEqual(store.listQuestions().map((q) => [q.text, q.answer?.text]), [["Review «Proposals», round 2", "card 3: yes"]]);
    assert.deepEqual(store.getReview(id)?.late, [mark]);
  });

  it("merges late answers to one round from two devices by arrival: per key the later wins, and a clear drops what arrived before it", () => {
    const { store, id } = withReview();
    store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE });
    const lateOf = () => store.earlierRoundAnswers(id)[0]?.late;
    store.keepLateAnswers(id, { round: 1, ops: [{ op: "set", key: "a", value: "phone" }, { op: "set", key: "b", value: "phone" }] });
    store.keepLateAnswers(id, { round: 1, ops: [{ op: "set", key: "b", value: "computer" }, { op: "remove", key: "c" }], summary: "from the computer" });
    assert.deepEqual(lateOf(), { round: 1, changes: { a: "phone", b: "computer", c: null }, cleared: false, summary: "from the computer", rev: 2 });
    store.keepLateAnswers(id, { round: 1, ops: [{ op: "clear" }, { op: "set", key: "d", value: "phone" }] });
    assert.deepEqual(lateOf(), { round: 1, changes: { d: "phone" }, cleared: true, summary: "from the computer", rev: 3 }, "the phone's clear arrived last: what came before it goes");
    assert.deepEqual(store.getReview(id)?.late?.map((m) => [m.round, m.rev]), [[1, 3]]);
    assert.deepEqual(store.reviewState(id).data, {}, "round 2 untouched");
    // Round 3 out: a device still holding round 2's changes, and another round 1's, each keeps them under its own round.
    store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE });
    store.keepLateAnswers(id, { round: 2, ops: [{ op: "set", key: "e", value: "tablet" }] });
    store.keepLateAnswers(id, { round: 1, ops: [{ op: "set", key: "f", value: "old phone" }] });
    assert.deepEqual(store.getReview(id)?.late?.map((m) => [m.round, m.rev]), [[1, 4], [2, 1]]);
    assert.deepEqual(store.earlierRoundAnswers(id).map((x) => [x.round, x.late?.changes]), [[1, { d: "phone", f: "old phone" }], [2, { e: "tablet" }]]);
    assert.deepEqual(store.reviewState(id).data, {}, "round 3 untouched");
  });

  it("refuses late answers to a closed review, to its latest round or one never published, or that do not read, keeping nothing", () => {
    const { store, id } = withReview();
    const change = (round: number) => ({ round, ops: [{ op: "set" as const, key: "a", value: "1" }] });
    assert.throws(() => store.keepLateAnswers(id, change(1)), /round 1 is the latest of review .*: its changes go to its saved state/);
    store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE });
    assert.throws(() => store.keepLateAnswers(id, change(3)), /has no round 3/);
    assert.throws(() => store.keepLateAnswers(id, { round: 1, ops: [], progress: "1/2" }), /a counter's text alone is none/);
    assert.throws(() => store.keepLateAnswers(id, { round: 1, ops: [{ op: "set", key: OPTIONS_KEY, value: "not marks" }] }), /option marks/);
    assert.throws(() => store.keepLateAnswers(id, { round: 1, ops: [{ op: "set", key: "big", value: "v".repeat(REVIEW_STATE_MAX) }] }), /larger than/);
    assert.throws(() => store.keepLateAnswers("../rv-x", change(1)), /review id/);
    assert.throws(() => store.keepLateAnswers("rv-none", change(1)), /no review rv-none/);
    store.closeReview(id);
    assert.throws(() => store.keepLateAnswers(id, change(1)), (e: Error) => e instanceof ReviewClosed && /was closed, so round 1's late answers were not kept/.test(e.message));
    assert.equal(fs.existsSync(store.paths.reviewRoundLate(id, 1)), false, "nothing kept");
    assert.equal(store.getReview(id)?.late, undefined);
  });

  it("bounds a round's late answers whole, removed keys included, when kept and when read", () => {
    const { store, id } = withReview();
    store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE });
    const removes = (from: number) => ({ round: 1, ops: Array.from({ length: 6000 }, (_, i) => ({ op: "remove" as const, key: `${from + i}`.padEnd(200, "x") })) });
    const first = store.keepLateAnswers(id, removes(0));
    const before = fs.readFileSync(store.paths.reviewRoundLate(id, 1), "utf8");
    assert.throws(() => store.keepLateAnswers(id, removes(6000)), (e: Error) => e instanceof InputError && /round 1's late answers, removed keys included, would be larger than 2097152 bytes; nothing was saved/.test(e.message));
    assert.equal(fs.readFileSync(store.paths.reviewRoundLate(id, 1), "utf8"), before, "nothing kept");
    assert.deepEqual(store.getReview(id)?.late, [first]);
    // A file past the bound (an older desk's) is refused when read, not handed on.
    const big = { round: 1, changes: Object.fromEntries(Array.from({ length: 12_000 }, (_, i) => [`${i}`.padEnd(200, "x"), null])), cleared: false, rev: 1 };
    fs.writeFileSync(store.paths.reviewRoundLate(id, 1), JSON.stringify(big));
    assert.throws(() => store.earlierRoundAnswers(id), /changes: larger than 2097152 bytes, removed keys included/);
  });

  it("records late answers that only took answers back as such, not as answers never copied", () => {
    const { store, id } = withReview();
    store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE });
    const mark = store.keepLateAnswers(id, { round: 1, ops: [{ op: "remove", key: "card-1" }], summary: "" });
    store.sendLateAnswers(id, 1, "other", mark.rev);
    assert.deepEqual(store.listQuestions().map((q) => q.answer?.text), [`The page's late answers only cleared or removed answers; agent-desk review ${id} shows its saved state.`]);
  });

  it("leaves round n's late answers as they were when review.json cannot be written", () => {
    const { store, id } = withReview();
    store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE });
    const reviewFile = store.paths.review(id);
    const failing = (real: typeof fs.renameSync) => (from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) === reviewFile) throw Object.assign(new Error("EIO: review.json"), { code: "EIO" });
      return real(from, to);
    };
    const change = (value: string) => ({ round: 1, ops: [{ op: "set" as const, key: "a", value }] });
    withFsMock("renameSync", failing, () => assert.throws(() => store.keepLateAnswers(id, change("first")), /EIO: review.json/));
    assert.equal(fs.existsSync(store.paths.reviewRoundLate(id, 1)), false, "a first late answer leaves no file");
    store.keepLateAnswers(id, change("kept"));
    const before = fs.readFileSync(store.paths.reviewRoundLate(id, 1), "utf8");
    withFsMock("renameSync", failing, () => assert.throws(() => store.keepLateAnswers(id, change("lost")), /EIO: review.json/));
    assert.equal(fs.readFileSync(store.paths.reviewRoundLate(id, 1), "utf8"), before, "a later one puts the file back");
    assert.deepEqual(store.getReview(id)?.late?.map((m) => m.rev), [1]);
  });

  it("sends a round's late answers under their own line and decision, never as the latest round's nor one of its sends, and then counts them seen", () => {
    const { store, id } = withReview();
    store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE });
    const marks = JSON.stringify({ groups: [{ name: "", options: [{ label: "A", pick: "choose" }] }] });
    const mark = store.keepLateAnswers(id, { round: 1, ops: [{ op: "set", key: OPTIONS_KEY, value: marks }], summary: "A it is" });
    assert.throws(() => store.sendLateAnswers(id, 1, "session", mark.rev), Undeliverable, "the session takes no message now");
    assert.throws(() => store.sendLateAnswers(id, 1, "other", 0), (e: Error) => e instanceof StaleReview && /more late answers to round 1 arrived since they were shown/.test(e.message));
    assert.throws(() => store.sendLateAnswers(id, 2, "other", 1), /no late answers to round 2/);
    assert.deepEqual([store.listQuestions(), store.getReview(id)?.late], [[], [mark]], "nothing recorded");
    const stop = store.listen("s1");
    const { line, review } = store.sendLateAnswers(id, 1, "session", mark.rev);
    stop();
    assert.equal(line, `Review «Proposals»: late answers to round 1, changed in its page after round 2 was published (round 1's, not round 2's), sent from agent-desk. Read them with: agent-desk review ${id}`);
    assert.equal(line, lateLine(review, 1, "session"));
    assert.deepEqual(store.takeInbox("s1").map((e) => e.answer), [line]);
    const [decision, ...more] = store.listQuestions();
    assert.deepEqual(more, []);
    assert.deepEqual([decision?.text, decision?.answer?.text, decision?.answer?.via, decision?.review], ["Review «Proposals», round 1, late answers", 'Options marked in the page:\nChosen: "A"\n\nA it is', "review", { id, round: 1, late: true }]);
    assert.deepEqual(review.sends, [], "not one of the review's sends: round 2 still waits");
    assert.equal(awaitsDeveloper(review), true);
    assert.deepEqual(lateUnseen(review), [], "seen once sent");
    assert.deepEqual([review.late?.[0]?.seenRev, review.late?.[0]?.seenBy], [1, "sent"]);
    // More arrive: unseen again, until a session reads them with agent-desk review.
    store.keepLateAnswers(id, { round: 1, ops: [{ op: "set", key: "b", value: "2" }] });
    assert.deepEqual(lateUnseen(store.getReview(id) ?? review).map((m) => m.rev), [2]);
    store.recordReviewRead(toShow(store, id), undefined, new Map([[1, 2]]));
    assert.equal(lateUnseen(store.getReview(id) ?? review).length, 1, "read outside a session: not recorded");
    // A third arrives after the session was shown the second: only what it was shown counts as seen.
    store.keepLateAnswers(id, { round: 1, ops: [{ op: "set", key: "c", value: "3" }] });
    const read = store.recordReviewRead(toShow(store, id), "s1", new Map([[1, 2]]));
    assert.deepEqual([lateUnseen(read).map((m) => [m.rev, m.seenRev]), read.late?.[0]?.seenBy], [[[3, 2]], "read"]);
    assert.deepEqual(lateUnseen(store.recordReviewRead(toShow(store, id), "s1", new Map([[1, 3]]))), []);
    assert.equal(store.sendLateAnswers(id, 1, "other", 3).line, `Pick up the late answers to round 1, changed in its page after round 2 was published (round 1's, not round 2's) of the review «Proposals» from agent-desk: agent-desk review ${id}`);
    // A second device still showing the notice: the same revision is not delivered twice.
    const asked = store.listQuestions().length;
    assert.throws(() => store.sendLateAnswers(id, 1, "other", 3), (e: Error) => e instanceof StaleReview && /round 1's late answers were already sent; nothing was sent again/.test(e.message));
    assert.equal(store.listQuestions().length, asked, "nothing recorded");
  });

  it("merges two devices handing over late answers at once per key, losing no write", async () => {
    const { store, id } = withReview();
    store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE });
    const devices = await Promise.all(Array.from({ length: 2 }, () => run(process.execPath, [WORKER, store.paths.home, "review-late", "25"])));
    const arrivals = new Map(devices.flatMap(({ stdout }) => stdout.trim().split("\n")).map((l) => [Number(l.split(" ")[0]), l.split(" ")[1]] as const));
    assert.deepEqual([...arrivals.keys()].sort((a, b) => a - b), Array.from({ length: 50 }, (_, i) => i + 1), "each hand-over its own revision");
    const late = store.earlierRoundAnswers(id)[0]?.late;
    assert.ok(late);
    assert.equal(Object.keys(late.changes).filter((k) => k !== "shared").length, 50);
    assert.equal(late.rev, 50);
    assert.equal(late.changes.shared, arrivals.get(50), "the key both wrote holds the last arrival's value");
    assert.deepEqual(store.getReview(id)?.late?.map((m) => m.rev), [50]);
    assert.deepEqual(store.reviewState(id).data, {});
  });

  it("loses no change of round 1 made while round 2 is published: each is in what round 1 held then or in its late answers, none in round 2", async () => {
    const { store, id } = withReview();
    const count = 1500;
    const device = run(process.execPath, [WORKER, store.paths.home, "review-state-or-late", String(count)]);
    for (const end = Date.now() + 30_000; store.reviewState(id).rev < 20 && Date.now() < end; ) await new Promise((done) => setTimeout(done, 10));
    store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE });
    await device;
    const [round1] = store.earlierRoundAnswers(id);
    assert.ok(round1?.late, "some reached the desk after round 2 was out");
    const held = Object.keys(round1.answers.data);
    const late = Object.keys(round1.late.changes);
    assert.ok(held.length >= 20);
    assert.deepEqual(held.filter((k) => late.includes(k)), [], "never both");
    assert.equal(new Set([...held, ...late]).size, count, "every change kept");
    assert.deepEqual(store.reviewState(id).data, {}, "round 2 holds none of them");
  });

  it("reads an older store's saved state, which names no round, as its latest round's, and keeps it with that round when the next is published", () => {
    const { store, id } = withReview();
    fs.writeFileSync(store.paths.reviewState(id), JSON.stringify({ data: { "card-1": "yes" }, summary: "yes", rev: 4 }));
    assert.deepEqual(store.reviewState(id), { data: { "card-1": "yes" }, summary: "yes", rev: 4 });
    store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE });
    assert.deepEqual(store.reviewState(id), { data: {}, rev: 4 }, "round 2 starts empty");
    assert.deepEqual(store.earlierRoundAnswers(id), [{ round: 1, answers: { data: { "card-1": "yes" }, summary: "yes", rev: 4 } }]);
    assert.equal(JSON.parse(fs.readFileSync(store.paths.reviewState(id), "utf8")).round, 1, "the file now says its round");
  });

  it("leaves every file as it was when publishing a next round fails, and never removes a round review.json lists", () => {
    const { store, id } = withReview();
    store.changeReviewState(id, { round: 1, ops: [{ op: "set", key: "card-1", value: "yes" }] }, "local");
    const files = () => fs.readdirSync(store.paths.reviewDir(id)).sort();
    const listed = files();
    const before = JSON.stringify([store.getReview(id), store.reviewState(id)]);
    // review.json cannot be replaced: nothing of round 2 stays.
    const reviewFile = store.paths.review(id);
    const failing = (after: boolean) => (real: typeof fs.renameSync) => (from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) !== reviewFile) return real(from, to);
      if (after) real(from, to);
      throw Object.assign(new Error(`EIO: ${after ? "after " : ""}review.json`), { code: "EIO" });
    };
    withFsMock("renameSync", failing(false), () => assert.throws(() => store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE }), /EIO: review.json/));
    assert.deepEqual(files(), listed, "round-2.html and round-1-answers.json gone");
    assert.equal(JSON.stringify([store.getReview(id), store.reviewState(id)]), before, "round 1 and its answers as they were");
    // Written, then the error: review.json lists round 2, so its page and round 1's answers stay.
    withFsMock("renameSync", failing(true), () => assert.throws(() => store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE }), /failed after its review.json listed it: the round is published/));
    assert.deepEqual(store.getReview(id)?.rounds.map((r) => r.n), [1, 2]);
    assert.equal(store.reviewPage(id)?.html, PAGE, "its page kept");
    assert.deepEqual(store.earlierRoundAnswers(id).map((x) => x.answers.data), [{ "card-1": "yes" }]);
  });

  it("refuses to publish as the round of a review that is unknown, closed, of another project, or under the title of another open review", () => {
    const { store, id } = withReview("Replies");
    const other = store.publishReview({ sessionId: "s1", title: "Pricing", html: PAGE, separate: true });
    store.upsertSession({ id: "s2", provider: "Test", project: { name: "other", dir: "/work/other" } });
    const before = JSON.stringify(store.listReviews());
    assert.throws(() => store.publishReview({ sessionId: "s1", title: "x", html: PAGE, roundOf: "rv-nothing" }), (e: Error) => e instanceof InputError && /no review rv-nothing/.test(e.message));
    assert.throws(() => store.publishReview({ sessionId: "s2", title: "x", html: PAGE, roundOf: id }), (e: Error) => e instanceof InputError && /of the project \/work\/shop, not of this session's \/work\/other/.test(e.message));
    assert.throws(() => store.publishReview({ sessionId: "s1", title: "pricing", html: PAGE, roundOf: id }), (e: Error) => e instanceof InputError && e.message.includes(`review ${other.id} of this project, open, has that title`));
    assert.equal(JSON.stringify(store.listReviews()), before, "nothing published");
    assert.equal(store.publishReview({ sessionId: "s1", title: "Replies", html: PAGE, roundOf: id }).rounds.length, 2, "its own title is no clash");
    store.closeReview(id);
    const closed = JSON.stringify(store.listReviews());
    assert.throws(() => store.publishReview({ sessionId: "s1", title: "Replies 2", html: PAGE, roundOf: id }), (e: Error) => e instanceof InputError && /is closed; publish without --round-of/.test(e.message));
    assert.equal(JSON.stringify(store.listReviews()), closed, "nothing published");
  });

  it("publishes nothing into a review the developer closed while its next round was being published", () => {
    for (const roundOf of [undefined, "named"] as const) {
      const { store, id } = withReview();
      const list = store.listReviews.bind(store);
      // The desk closes it between the publish's look at the reviews and its write.
      store.listReviews = (problems?: string[]) => {
        const reviews = list(problems);
        store.closeReview(id);
        return reviews;
      };
      const publish = () => store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE, ...(roundOf ? { roundOf: id } : {}) });
      assert.throws(publish, (e: Error) => e instanceof InputError && e.message.includes(`review ${id} was closed while this page was published; nothing was published`), String(roundOf));
      store.listReviews = list;
      assert.deepEqual(store.listReviews().map((r) => [r.id, r.rounds.length, r.closedAt !== undefined]), [[id, 1, true]], String(roundOf));
      assert.equal(fs.existsSync(store.paths.reviewRound(id, 2)), false, `${String(roundOf)}: no page of a round 2`);
    }
  });

  it("needs the developer until its latest round is opened, and again at each new round, never once closed", () => {
    const { store, id } = withReview();
    const review = () => store.getReview(id) ?? assert.fail();
    const needsYou = () => reviewNeedsYou(review(), alertsSince(store));
    assert.equal(needsYou(), true, "published and never opened");
    const first = roundKey(review());
    const opened = store.markReviewOpened(id).openedAt;
    assert.equal(needsYou(), false, "opened: it waits at the developer's pace");
    assert.equal(store.markReviewOpened(id).openedAt, opened, "opening it again keeps the first opening");
    store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE });
    assert.equal(needsYou(), true, "its next round needs the developer again");
    assert.notEqual(roundKey(review()), first, "and is told apart from the round before");
    assert.ok((store.markReviewOpened(id).openedAt ?? "") > (opened ?? ""), "opening the new round marks it");
    assert.equal(needsYou(), false);
    store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE });
    store.closeReview(id);
    assert.equal(needsYou(), false, "closed unopened, it no longer needs anyone");
  });

  it("awaits the developer while open and its latest round is not sent, opened or not; again at its next round", () => {
    const { store, id } = withReview();
    const review = () => store.getReview(id) ?? assert.fail();
    assert.equal(awaitsDeveloper(review()), true, "published");
    store.markReviewOpened(id);
    assert.equal(awaitsDeveloper(review()), true, "opened, still the developer's to answer");
    store.sendReview(id, "other", shownOf(store, id));
    assert.equal(awaitsDeveloper(review()), false, "sent");
    store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE });
    assert.equal(awaitsDeveloper(review()), true, "its next round, not sent yet");
    store.closeReview(id);
    assert.equal(awaitsDeveloper(review()), false, "closed");
  });

  it("calls only for the rounds published from when the desk first counted them, the earlier ones left New on their session's card", () => {
    const { store, id } = withReview("Before");
    // A store from before reviews called the developer: no cut-off, and a desk now starting on it.
    fs.rmSync(store.paths.reviewAlerts);
    let t = Date.parse("2026-11-20T08:00:00.000Z");
    const later = new Store(store.paths.home, () => new Date((t += 1000)));
    const since = alertsSince(later);
    assert.equal(since, "2026-11-20T08:00:01.000Z");
    assert.equal(fs.statSync(store.paths.reviewAlerts).mode & 0o777, 0o600);
    assert.equal(alertsSince(new Store(store.paths.home)), since, "written once, every later desk reads it");
    const old = later.getReview(id) ?? assert.fail();
    assert.equal(reviewNeedsYou(old, since), false, "left unopened before: it stays quiet");
    assert.equal(inToReview(old), true, "and waits on its session's card");
    assert.equal(old.openedAt, undefined, "still New: no opening is made up for it");
    assert.equal(reviewNeedsYou(later.publishReview({ sessionId: "s1", title: "Before", html: PAGE }), since), true, "its next round calls");
    assert.equal(reviewNeedsYou(later.publishReview({ sessionId: "s1", title: "After", html: PAGE, separate: true }), since), true, "as a new review does");
    // A store without it gets it at its first publish, before that round's time.
    const fresh = testStore();
    addSession(fresh);
    const first = fresh.publishReview({ sessionId: "s1", title: "First", html: PAGE });
    assert.equal(reviewNeedsYou(first, alertsSince(fresh)), true);
  });

  it("names a review-alerts.json it cannot read, counts from when it found it so, and still publishes", () => {
    const { store, id } = withReview("Unreadable");
    fs.writeFileSync(store.paths.reviewAlerts, '{ "since": "yesterday" }');
    let t = Date.parse("2026-11-20T08:00:00.000Z");
    const desk = new Store(store.paths.home, () => new Date((t += 1000)));
    const problems: string[] = [];
    const since = desk.reviewAlertsSince(problems);
    assert.equal(since, "2026-11-20T08:00:01.000Z", "the desk's start: what was published before stays quiet");
    assert.equal(problems.length, 1);
    assert.match(problems[0] ?? "", /review-alerts\.json: since \(delete the file .*\): expected a UTC ISO time/, "it names the file and the fix");
    assert.equal(reviewNeedsYou(desk.getReview(id) ?? assert.fail(), since), false);
    const next = desk.publishReview({ sessionId: "s1", title: "Unreadable", html: PAGE });
    assert.equal(fs.readFileSync(store.paths.reviewAlerts, "utf8"), '{ "since": "yesterday" }', "publishing never reads it, nor writes over it");
    const again: string[] = [];
    assert.equal(desk.reviewAlertsSince(again), since, "the same cut-off, kept in memory only");
    assert.equal(again.length, 1, "and named again while the file stays as it is");
    assert.equal(reviewNeedsYou(next, since), true, "a round published since calls");
    // Deleted, as the reason says: written afresh at the next look.
    fs.rmSync(store.paths.reviewAlerts);
    const fixed = alertsSince(desk);
    assert.ok(fixed > since, `written now (${fixed})`);
    assert.equal(JSON.parse(fs.readFileSync(store.paths.reviewAlerts, "utf8")).since, fixed);
  });

  it("reads review-alerts.json again once it changes, its time as the page compares it", () => {
    const { store } = withReview();
    alertsSince(store);
    replaceAlerts(store, '{ "since": "2026-11-20T08:00:00Z" }');
    assert.equal(alertsSince(store), "2026-11-20T08:00:00.000Z", "a new file is read again, and its time written as every round's is");
  });

  it("keeps the cut-off it read while review-alerts.json breaks, and the one read last after it is mended and breaks again", () => {
    const { store } = withReview();
    let t = Date.parse("2026-11-25T08:00:00.000Z");
    const desk = new Store(store.paths.home, () => new Date((t += 1000)));
    const write = (text: string) => replaceAlerts(store, text);
    write('{ "since": "2026-11-20T08:00:00Z" }');
    assert.equal(alertsSince(desk), "2026-11-20T08:00:00.000Z");
    const broken: string[] = [];
    write("{ broken");
    assert.equal(desk.reviewAlertsSince(broken), "2026-11-20T08:00:00.000Z", "read before it broke: the rounds since keep calling, none before start to");
    assert.equal(broken.length, 1, "and it is named");
    write('{ "since": "2026-11-21T08:00:00Z" }');
    assert.equal(alertsSince(desk), "2026-11-21T08:00:00.000Z", "mended: read again");
    write("{ broken again");
    assert.equal(desk.reviewAlertsSince([]), "2026-11-21T08:00:00.000Z", "broken again: the cut-off read last, not the one kept from the first break");
  });

  it("takes no lock to read a review-alerts.json it cannot read, only to write a missing one", () => {
    const { store } = withReview();
    fs.writeFileSync(store.paths.reviewAlerts, "{ broken");
    // Held by a live process (this one): taking it would wait for it and then fail.
    fs.writeFileSync(path.join(path.dirname(store.paths.reviewAlerts), `.${path.basename(store.paths.reviewAlerts)}.lock`), `${process.pid}.held`);
    const problems: string[] = [];
    const started = Date.now();
    new Store(store.paths.home).reviewAlertsSince(problems);
    assert.equal(problems.length, 1);
    assert.match(problems[0] ?? "", /review-alerts\.json/);
    assert.doesNotMatch(problems[0] ?? "", /lock/, "only the file's own fault is named");
    assert.ok(Date.now() - started < 1000, "and nothing waited for the lock");
  });

  it("takes what is typed to the waiting session as its latest round's answer once it was opened, until a next round or a send", () => {
    const { store, id } = withReview();
    store.upsertSession({ id: "s2", provider: "Test", project: { name: "shop", dir: "/work/shop" } });
    assert.deepEqual(store.answerReviewsInTerminal("s1"), [], "a round never opened on the desk was never seen: nothing typed answers it");
    assert.equal(inToReview(store.getReview(id) ?? assert.fail()), true);
    store.markReviewOpened(id);
    assert.deepEqual(store.answerReviewsInTerminal("s2"), [], "another session's prompt answers nothing of it");
    const [answered] = store.answerReviewsInTerminal("s1");
    assert.equal(answered?.answered?.round, 1);
    assert.equal(inToReview(answered ?? assert.fail()), false);
    assert.equal(reviewStatus(answered), "answered in the terminal");
    assert.equal(answered.closedAt, undefined, "not closed");
    assert.deepEqual(store.answerReviewsInTerminal("s1"), [], "a round is answered once");
    store.changeReviewState(id, { round: 1, ops: [{ op: "set", key: "card-1", value: "yes" }] }, "local");
    const next = store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE });
    assert.equal(next.id, id, "its next round continues it");
    assert.equal(inToReview(next), true, "and is on its session's card again");
    assert.deepEqual(store.answerReviewsInTerminal("s1"), [], "until its new round is opened too");
    assert.deepEqual(store.reviewState(id).data, {}, "its new round starts empty");
    store.markReviewOpened(id);
    store.sendReview(id, "other", shownOf(store, id));
    assert.deepEqual(store.answerReviewsInTerminal("s1"), [], "a round sent from the desk is answered there");
    store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE });
    store.markReviewOpened(id);
    assert.equal(store.answerReviewsInTerminal("s1").length, 1);
    store.sendReview(id, "other", shownOf(store, id));
    assert.equal(inToReview(store.getReview(id) ?? assert.fail()), true, "sent from the desk after its terminal answer, it is back");
    store.closeReview(id);
    store.markReviewOpened(store.publishReview({ sessionId: "s1", title: "Other", html: PAGE }).id);
    assert.deepEqual(store.answerReviewsInTerminal("s1").map((r) => r.title), ["Other"], "a closed review is left as it is");
  });

  it("keeps on its session's card a page that counts its marks, whatever is typed, until it is sent or closed", () => {
    const { store, id } = withReview();
    store.markReviewOpened(id);
    for (const progress of ["0/48", "1/48", "48/48"]) {
      store.changeReviewState(id, { round: 1, ops: [], progress }, "local");
      assert.deepEqual(store.answerReviewsInTerminal("s1"), [], `${progress}: marks not sent are the answer, not the prompt`);
      assert.equal(inToReview(store.getReview(id) ?? assert.fail()), true, progress);
    }
    const file = store.paths.review(id);
    const at = new Date(Date.now() + 1000).toISOString();
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), answered: { at, round: 1 } }));
    assert.equal(store.getReview(id)?.answered, undefined, "a mark an older desk wrote is read as none");
    assert.equal(inToReview(store.getReview(id) ?? assert.fail()), true);
    store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE });
    assert.equal(store.getReview(id)?.answered?.round, undefined, "gone at the next write");
    store.closeReview(id);
    assert.equal(inToReview(store.getReview(id) ?? assert.fail()), false);
  });

  it("keeps on its session's card a round an older store marked answered in the terminal without its being opened", () => {
    const { store, id } = withReview();
    // What the desk wrote before a round had to be opened to be answered.
    const mark = (review: object) => {
      const file = store.paths.review(id);
      fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), ...review }));
      return store.getReview(id) ?? assert.fail();
    };
    const round = store.getReview(id)?.rounds.at(-1) ?? assert.fail();
    const later = (ms: number) => new Date(Date.parse(round.at) + ms).toISOString();
    for (const [how, review] of [
      ["never opened", { answered: { at: later(1000), round: 1 } }],
      ["opened only after the prompt", { answered: { at: later(1000), round: 1 }, openedAt: later(2000) }],
      ["opened before this round was published", { answered: { at: later(1000), round: 1 }, openedAt: later(-1000) }],
    ] as const) {
      const marked = mark(review);
      assert.equal(marked.answered, undefined, `${how}: read as no mark`);
      assert.equal(inToReview(marked), true, how);
      assert.equal(reviewStatus(marked), "open", how);
    }
    assert.equal(inToReview(mark({ openedAt: later(500) })), false, "opened before the prompt, it was answered");
  });

  it("drops an older store's untrusted mark where reviews are read, and from the file at the review's next write", () => {
    const { store, id } = withReview();
    const file = store.paths.review(id);
    const round = store.getReview(id)?.rounds.at(-1) ?? assert.fail();
    const mark = { at: new Date(Date.parse(round.at) + 1000).toISOString(), round: 1 };
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), answered: mark }));
    assert.equal(store.getReview(id)?.answered, undefined, "get");
    assert.equal(store.listReviews().find((r) => r.id === id)?.answered, undefined, "list");
    assert.deepEqual(readReview(JSON.parse(fs.readFileSync(file, "utf8")), file).answered, undefined, "read from the file");
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).answered, mark, "reading writes nothing");
    store.markReviewOpened(id);
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).answered, undefined, "gone at the next write");
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), answered: { ...mark, at: new Date(Date.now() + 1000).toISOString() } }));
    assert.equal(store.getReview(id)?.answered?.round, 1, "a mark taken after the opening is kept");
  });

  it("takes a prompt as the answer of a round an older store marked without its being opened, once it is opened", () => {
    const { store, id } = withReview();
    const file = store.paths.review(id);
    const round = store.getReview(id)?.rounds.at(-1) ?? assert.fail();
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), answered: { at: new Date(Date.parse(round.at) + 500).toISOString(), round: 1 } }));
    store.markReviewOpened(id);
    assert.equal(inToReview(store.getReview(id) ?? assert.fail()), true, "the old mark answers nothing");
    const [answered] = store.answerReviewsInTerminal("s1");
    assert.equal(answered?.answered?.round, 1);
    assert.equal(inToReview(answered ?? assert.fail()), false, "the prompt after opening it answers it");
    assert.equal(reviewStatus(answered), "answered in the terminal");
    assert.deepEqual(store.answerReviewsInTerminal("s1"), [], "once");
  });

  it("closes a review once, keeping why and by whom, and refuses a reason that is not one line", () => {
    const { store, id } = withReview();
    assert.throws(() => store.closeReview(id, { reason: "two\nlines" }), InputError);
    assert.throws(() => store.closeReview(id, { reason: "x".repeat(301) }), InputError);
    assert.throws(() => store.closeReview(id, { by: "../s1" }), InputError);
    assert.equal(store.getReview(id)?.closedAt, undefined, "a refused close changes nothing");
    const first = store.closeReview(id, { reason: "superseded", by: "s1" });
    assert.equal(first.already, false);
    assert.deepEqual([first.review.closedReason, first.review.closedBy], ["superseded", "s1"]);
    assert.ok(first.review.closedAt);
    const again = store.closeReview(id, { reason: "other" });
    assert.equal(again.already, true);
    assert.deepEqual(again.review, first.review, "the first close stands");
    assert.deepEqual(store.getReview(id), first.review);
    assert.throws(() => store.closeReview("rv-none"), /no review rv-none/);
  });

  it("keeps the page of the last rounds only, and every round's metadata", () => {
    const { store, id } = withReview();
    for (let i = 0; i < 6; i++) store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE });
    const review = store.getReview(id);
    assert.equal(review?.rounds.length, 7);
    const pages = fs.readdirSync(store.paths.reviewDir(id)).filter((n) => n.endsWith(".html")).sort();
    assert.deepEqual(pages, ["round-3.html", "round-4.html", "round-5.html", "round-6.html", "round-7.html"]);
    assert.equal(pages.length, REVIEW_ROUNDS_KEPT);
    assert.equal(fs.statSync(store.paths.reviewRound(id, 7)).mode & 0o777, 0o600);
    assert.equal(fs.statSync(store.paths.reviewDir(id)).mode & 0o777, 0o700);
  });

  it("refuses a bad title, an oversize page and an unknown session", () => {
    const store = testStore();
    addSession(store);
    for (const title of ["", "two\nlines", "tab\there", "x".repeat(121)]) {
      assert.throws(() => store.publishReview({ sessionId: "s1", title, html: PAGE }), InputError, JSON.stringify(title));
    }
    assert.throws(() => store.publishReview({ sessionId: "s1", title: "Big", html: "x".repeat(25 * 1024 * 1024 + 1) }), /more than/);
    assert.throws(() => store.publishReview({ sessionId: "nobody", title: "T", html: PAGE }), /no session/);
    assert.deepEqual(store.listReviews(), [], "nothing was left behind");
  });

  it("applies the page's operations in order and counts one rev per change", () => {
    const { store, id } = withReview();
    const first = store.changeReviewState(id, { round: 1, ops: [{ op: "set", key: "a", value: "1" }, { op: "set", key: "b", value: "2" }, { op: "remove", key: "a" }], progress: "12 of 97" }, "remote");
    assert.equal(first.rev, 1);
    assert.deepEqual(store.reviewState(id), { data: { b: "2" }, rev: 1 });
    const review = store.getReview(id);
    assert.deepEqual(review?.progress, { done: 12, total: 97 });
    assert.equal(review?.updatedFrom, "remote");
    assert.equal(store.changeReviewState(id, { round: 1, ops: [], progress: "all done" }, "local").rev, 2, "an accepted change counts even with no operation");
    assert.deepEqual(store.getReview(id)?.progress, { done: 12, total: 97 }, "a counter without numbers leaves the progress");
    assert.equal(store.getReview(id)?.updatedFrom, "remote", "nor is it a change of the saved state");
    store.changeReviewState(id, { round: 1, ops: [{ op: "clear" }], summary: "✓ 1\n✗ 2" }, "local");
    assert.deepEqual(store.reviewState(id), { data: {}, summary: "✓ 1\n✗ 2", rev: 3 });
    assert.equal(store.getReview(id)?.hasSummary, true);
    store.changeReviewState(id, { round: 1, ops: [], summary: "" }, "local");
    assert.equal(store.getReview(id)?.hasSummary, false, "an empty summary clears it");
  });

  it("keeps a key such as __proto__ as a key", () => {
    const { store, id } = withReview();
    store.changeReviewState(id, readReviewChange(JSON.parse('{"round":1,"ops":[{"op":"set","key":"__proto__","value":"x"},{"op":"set","key":"constructor","value":"y"}]}')), "local");
    const state = store.reviewState(id);
    assert.equal(Object.getPrototypeOf(state.data), Object.prototype);
    assert.deepEqual(Object.keys(state.data).sort(), ["__proto__", "constructor"]);
    assert.equal(state.data["__proto__"], "x");
  });

  it("refuses state past its limits, saving nothing", () => {
    const { store, id } = withReview();
    assert.throws(() => readReviewChange({ round: 1, ops: [{ op: "set", key: "k".repeat(201), value: "v" }] }), /longer than 200/);
    assert.throws(() => readReviewChange({ round: 1, ops: [{ op: "rename", key: "a" }] }), /expected one of/);
    assert.throws(() => readReviewChange({ round: 1, ops: [{ op: "set", key: "a", value: 3 }] }), /expected text/);
    assert.throws(() => readReviewChange({ round: 1, ops: [], summary: "s".repeat(200 * 1024 + 1) }), /longer than/);
    assert.throws(() => readReviewChange({ round: 1, ops: [], progress: "p".repeat(201) }), /longer than 200/);
    assert.throws(() => readReviewChange({ ops: [] }), /^InputError: round: missing, as this page is older than the desk/);
    assert.throws(() => readReviewChange({ round: 0, ops: [] }), /round: expected an integer between 1/);
    const half = "v".repeat(REVIEW_STATE_MAX / 2);
    store.changeReviewState(id, { round: 1, ops: [{ op: "set", key: "a", value: half }] }, "local");
    assert.throws(() => store.changeReviewState(id, { round: 1, ops: [{ op: "set", key: "b", value: half }] }, "local"), /larger than/);
    assert.deepEqual(Object.keys(store.reviewState(id).data), ["a"]);
    assert.equal(store.reviewState(id).rev, 1);
  });

  it("merges two devices writing at once per key, losing no write", async () => {
    const { store, id } = withReview();
    await Promise.all(Array.from({ length: 2 }, () => run(process.execPath, [WORKER, store.paths.home, "review-state", "25"])));
    const state = store.reviewState(id);
    assert.equal(Object.keys(state.data).filter((k) => k !== "shared").length, 50);
    assert.equal(state.rev, 50);
    assert.ok(state.data.shared !== undefined, "the key both wrote holds the later write");
  });

  it("are part of what the page receives, and of what the feed watches", async () => {
    const { store, id } = withReview();
    const { deskState } = await import("../src/server/server.ts");
    assert.deepEqual(deskState(store).reviews.map((r) => r.id), [id]);
    assert.ok(store.stateDirs().includes(store.paths.reviewDir(id)), "a change from another device reaches an open page");
    fs.writeFileSync(path.join(store.paths.reviewsDir, "rv-broken"), "");
    fs.mkdirSync(path.join(store.paths.reviewsDir, "rv-bad"));
    fs.writeFileSync(path.join(store.paths.reviewsDir, "rv-bad", "review.json"), "{");
    assert.equal(deskState(store).reviews.length, 1);
    assert.match(deskState(store).problems.join("\n"), /rv-bad.*not valid JSON/, "an unreadable review is reported, not skipped");
  });

  it("leaves nothing behind when a send cannot be delivered", () => {
    const { store, id } = withReview();
    store.updateSession("s1", (s) => ({ ...s, state: "working", takesMessagesWhileWorking: true }));
    fs.mkdirSync(store.paths.inboxDir, { recursive: true });
    fs.writeFileSync(store.paths.sessionInbox("s1"), "not a folder");
    store.isListening = () => true; // the listener check cannot read a broken inbox; this test is about the write
    assert.throws(() => store.sendReview(id, "session", { rev: 0, round: 1 }, "with a note"), /nothing was recorded/);
    assert.deepEqual(store.getReview(id)?.sends, []);
    assert.deepEqual(store.listQuestions(), []);
    assert.deepEqual(store.listMessages("s1"), []);
    assert.equal(store.getSession("s1")?.sentWhileWorking, undefined, "not noted as sent while it worked");
  });

  it("validates ids before they become paths", () => {
    const store = testStore();
    for (const bad of ["../x", "a/b", ".hidden", "", "a.json"]) assert.throws(() => store.paths.reviewDir(bad), /expected an id/, bad);
    assert.throws(() => store.paths.reviewRound("rv-1", 0), /from 1/);
  });

  it("parses the page's counter and builds the line from the review's fields", () => {
    assert.deepEqual(parseProgress("12/97"), { done: 12, total: 97 });
    assert.deepEqual(parseProgress("Reviewed 12 of 97"), { done: 12, total: 97 });
    assert.deepEqual(parseProgress("12 de 97"), { done: 12, total: 97 });
    assert.equal(parseProgress("98/97"), undefined);
    assert.equal(parseProgress("done"), undefined);
    const review = { id: "rv-1", title: "Proposals" };
    assert.equal(reviewLine(review, 2, { done: 37, total: 97 }, "session"), "Review «Proposals» sent from agent-desk (round 2, 37 of 97 reviewed). Read the answers with: agent-desk review rv-1");
    assert.equal(reviewLine(review, 1, undefined, "other"), "Pick up the review «Proposals» from agent-desk (round 1): agent-desk review rv-1");
  });
});

describe("options marked in a page", () => {
  const marks = (groups: unknown) => JSON.stringify({ groups });

  it("read as one line per mark, each with its group, in the page's order", () => {
    const text = optionsText({
      [OPTIONS_KEY]: marks([
        { name: "Headline", options: [{ label: "A", pick: "choose" }, { label: "B «2»", pick: "iterate", note: "shorter\nand calmer" }, { label: "C", pick: "discard" }, { label: "D", pick: "discard", note: "too loud" }] },
        { name: "", none: "none fits", options: [] },
        { name: "Button", none: "", options: [{ label: "X", pick: "iterate" }] },
      ]),
    });
    assert.equal(
      text,
      [
        "Options marked in the page:",
        '[Headline] Chosen: "A"',
        '[Headline] Iterate "B «2»": shorter',
        "    and calmer",
        '[Headline] Discarded "C"',
        '[Headline] Discarded "D": too loud',
        "None of these: none fits",
        '[Button] Iterate "X"',
        "[Button] None of these",
      ].join("\n"),
    );
    assert.equal(optionsText({}), undefined, "nothing marked: nothing to read");
    assert.equal(optionsText({ [OPTIONS_KEY]: marks([]) }), undefined);
  });

  it("refuse marks that do not read, past their limits, or twice the same", () => {
    const bad = [
      "{not json",
      "[]",
      marks("x"),
      marks([{ name: "G", options: [{ label: "A", pick: "maybe" }] }]),
      marks([{ name: "G", options: [{ label: "", pick: "choose" }] }]),
      marks([{ name: "G", options: [{ label: "two\nlines", pick: "choose" }] }]),
      marks([{ name: "G", options: [{ label: "x".repeat(201), pick: "choose" }] }]),
      marks([{ name: "G", options: [{ label: "A", pick: "choose", note: "n".repeat(2001) }] }]),
      marks([{ name: "G", options: [{ label: "A", pick: "choose" }, { label: "A", pick: "discard" }] }]),
      marks([{ name: "G", options: [] }, { name: "G", options: [] }]),
      marks(Array.from({ length: 101 }, (_, i) => ({ name: `G${i}`, options: [] }))),
      marks(Array.from({ length: 40 }, (_, i) => ({ name: `G${i}`, options: Array.from({ length: 2 }, (_, j) => ({ label: `O${j}`, pick: "iterate", note: "n".repeat(1000) })) }))),
    ];
    for (const raw of bad) assert.throws(() => readOptionMarks(raw), InputError, raw.slice(0, 80));
  });

  it("are checked when the page saves them, and recorded with a send as the page's words, only as shown", () => {
    const { store, id } = withReview();
    assert.throws(() => store.changeReviewState(id, { round: 1, ops: [{ op: "set", key: OPTIONS_KEY, value: "{broken" }] }, "local"), /option marks.*nothing was saved/);
    assert.equal(store.reviewState(id).rev, 0, "nothing saved");
    const value = marks([{ name: "Headline", options: [{ label: "A", pick: "choose" }] }]);
    const { rev } = store.changeReviewState(id, { round: 1, ops: [{ op: "set", key: OPTIONS_KEY, value }], summary: "copied by the page" }, "local");
    const shown = 'Options marked in the page:\n[Headline] Chosen: "A"';
    assert.throws(() => store.sendReview(id, "other", { rev, round: 1 }, undefined, "Options marked in the page:\nsomething else"), StaleReview, "what the sheet showed is not what would be recorded");
    assert.equal(store.getReview(id)?.sends.length, 0);
    store.sendReview(id, "other", { rev, round: 1 }, "my own words", shown);
    const recorded = store.listQuestions().filter((q) => q.review?.id === id);
    assert.deepEqual(recorded.map((q) => [q.answer?.via, q.answer?.text]).sort(), [
      ["desk", "my own words"],
      ["review", `${shown}\n\ncopied by the page`],
    ]);
  });
});

describe("inlining a page's images", () => {
  const page = (html: string, files: Record<string, Buffer> = {}) => {
    const dir = tempHome();
    for (const [name, data] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), data);
    fs.writeFileSync(path.join(dir, "page.html"), html);
    return path.join(dir, "page.html");
  };

  it("takes linear time on markup that never closes", () => {
    const n = 200_000;
    for (const [name, html] of [
      ["unclosed quotes in tags", '<a href="x'.repeat(1) + '<img src="'.repeat(n)],
      ["tags with an unclosed quote", '<b title=\'x '.repeat(n)],
      ["unclosed script", `<script>${"<script>".repeat(n)}`],
      ["unclosed style", `<style>${"url(\"".repeat(n)}`],
      ["unclosed comments", "<!--".repeat(n)],
      ["url( without a closing parenthesis", `<style>${"url(a".repeat(n)}</style>`],
      ["style attributes", `<p style="${"url( ".repeat(n)}">`],
      ["a long srcset", `<img srcset="${"a.png 1x, ,,".repeat(n)}">`],
      ["many tags", "<i a=b c='d'>".repeat(n)],
    ] as const) {
      // The thread's CPU time, not the wall clock: on a loaded machine the wall clock counts the turns other processes take.
      const started = process.threadCpuUsage();
      const out = inlinePage(page(html));
      const { user, system } = process.threadCpuUsage(started);
      const ms = (user + system) / 1000;
      assert.ok(ms < 3000, `${name}: ${Math.round(ms)} ms of CPU`);
      assert.equal(out.inlined, 0, name);
    }
  });

  it("stops with an error past the page limit, however often one image is named", () => {
    const big = Buffer.concat([PNG, Buffer.alloc(1024 * 1024)]);
    const html = `<html><head></head><body>${'<img src="a.png">'.repeat(30)}</body></html>`;
    assert.throws(() => inlinePage(page(html, { "a.png": big })), (error: unknown) => error instanceof InputError && /larger than 26214400 bytes \(at "a\.png"\)/.test(error.message));
    assert.equal(inlinePage(page(html.replace(/<img src="a.png">/g, '<img src="b.png">').replace('<img src="b.png">', '<img src="a.png">'), { "a.png": big })).inlined, 1, "once is within the limit");
  });
});

describe("a page's title", () => {
  it("reads as one line: each run of spacing, control characters and line separators is one space", () => {
    assert.equal(pageTitle("<title>\n Pricing\u0007\u0085\u2028 &amp;\t\u001f copy \u009f</title>", "p.html"), "Pricing & copy");
    assert.equal(pageTitle("<title> \u0000\u2029 </title>", "dir/p.html"), "p.html", "nothing left: the file's name");
  });

  it("reads the first <title> as written, an element in it aside, and none that never closes", () => {
    assert.equal(pageTitle("<head><title lang=en>Plan <b>B</b></title><title>Other</title></head>", "p.html"), "Plan B");
    assert.equal(pageTitle("<title>Never closed <p>body", "dir/p.html"), "p.html");
  });

  it("builds the patterns that replace every run with `g` once, whatever flags the rule they come from has", () => {
    assert.equal(new RegExp("a+", everyMatchFlags(/a/u)).flags, "gu");
    assert.equal(new RegExp("a+", everyMatchFlags(/a/gu)).flags, "gu", "a rule with `g` does not get it twice, which throws");
  });
});

/** The custom properties set in the CSS block that follows `opening` in `css`. */
function tokensAfter(css: string, opening: string): Map<string, string> {
  const at = css.indexOf(opening);
  assert.ok(at >= 0, `no ${opening} in the CSS`);
  const block = css.slice(at + opening.length, css.indexOf("}", at));
  return new Map([...block.matchAll(/(--[\w-]+):\s*([^;}]+)/g)].map((m) => [m[1] ?? "", (m[2] ?? "").trim()]));
}
const DESK_CSS = fs.readFileSync(path.join(import.meta.dirname, "..", "src", "web", "style.css"), "utf8");
/** The desk's own colours, light and dark, that every look drawn for a review must use. */
const DESK_TOKENS = { light: tokensAfter(DESK_CSS, ":root {"), dark: tokensAfter(DESK_CSS, '[data-theme="dark"] {') };

describe("what the desk reads in a page's markup", () => {
  it("reads the agent-desk-round-of tag only where it is markup: never in a comment, a script's or a style's text", () => {
    const tag = '<meta name="agent-desk-round-of" content="rv-abc">';
    assert.deepEqual(pageRoundOf(`<html><head>${tag}</head></html>`), { id: "rv-abc" });
    assert.deepEqual(pageRoundOf(`<head><META NAME="Agent-Desk-Round-Of" CONTENT=" rv-abc "></head>`), { id: "rv-abc" });
    assert.deepEqual(pageRoundOf('<meta name="agent-desk-round-of" content="rv x">'), { bad: 'it names no review id (such as rv-…): "rv x"' });
    for (const html of [`<!-- ${tag} -->`, `<script>const t = '${tag}';</script>`, `<style>/* ${tag} */</style>`, `<textarea>${tag}</textarea>`, `<!-- never closed ${tag}`, `<script>never closed ${tag}`]) {
      assert.equal(pageRoundOf(`<html><head>${html}</head></html>`), undefined, html);
    }
    assert.deepEqual(pageRoundOf(`<script>x</script><!-- a --><meta name="agent-desk-round-of" content="rv-after">`), { id: "rv-after" }, "after a script and a comment that close");
  });

  it("takes linear time on markup that never closes", () => {
    for (const [what, read] of [
      ["the round-of tag", () => pageRoundOf("<meta ".repeat(80_000))],
      ["the round-of tag in comments and scripts", () => pageRoundOf("<script <!-- <meta ".repeat(40_000))],
      ["the scripts it loads", () => localAssets("<script ".repeat(80_000) + "<link ".repeat(80_000))],
      ["its title", () => pageTitle("<title ".repeat(80_000), "p.html")],
      ["its title's elements", () => pageTitle(`<title>${"<b ".repeat(80_000)}</title>`, "p.html")],
    ] as const) {
      const started = performance.now();
      read();
      const took = performance.now() - started;
      assert.ok(took < 1000, `${what}: ${Math.round(took)} ms`);
    }
  });
});

describe("the review document", () => {
  it("draws the option controls in the desk's own colours, light and dark", () => {
    const shimTokens = { light: tokensAfter(SHIM, ":host {"), dark: tokensAfter(SHIM, "@media (prefers-color-scheme: dark) {\n  :host {") };
    for (const theme of ["light", "dark"] as const) {
      assert.ok(shimTokens[theme].size >= 8, theme);
      for (const [name, value] of shimTokens[theme]) assert.equal(value, DESK_TOKENS[theme].get(name), `${theme} ${name}`);
    }
    const { html } = renderOptionsPage("T", { questions: [{ title: "Q", options: [{ label: "A", title: "a", images: [], recommended: false }] }] }, import.meta.dirname);
    const pageTokens = { light: tokensAfter(html, ":root {"), dark: tokensAfter(html, "@media (prefers-color-scheme: dark) {\n  :root {") };
    for (const theme of ["light", "dark"] as const) {
      assert.ok(pageTokens[theme].size >= 8, `page ${theme}`);
      for (const [name, value] of pageTokens[theme]) assert.equal(value, DESK_TOKENS[theme].get(name), `page ${theme} ${name}`);
    }
  });

  it("puts the state, the rules and the shim right after <head>, with < escaped", () => {
    // The shim can import nothing: it is handed the store's own option rules.
    const rules = String.raw`window.__agentDeskRules={"optionsKey":"agent-desk:options","labelMax":200,"noteMax":2000,"progressMax":200,"missingMax":20,"control":"[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]","controlFlags":"g"};`;
    const doc = reviewDocument('<!doctype html><html><HEAD lang="x"><title>t</title></HEAD><header>h</header></html>', { data: { k: "</script><b>" }, rev: 3 }, "SHIM", 4);
    assert.equal(doc, `<!doctype html><html><HEAD lang="x"><script>window.__agentDeskReview={"data":{"k":"\\u003c/script>\\u003cb>"},"rev":3};window.__agentDeskRound=4;${rules}</script><script>SHIM</script><title>t</title></HEAD><header>h</header></html>`);
    assert.equal(reviewDocument("<header>no head</header>", { data: {}, rev: 0 }, "S"), `<script>window.__agentDeskReview={"data":{},"rev":0};window.__agentDeskRound=null;${rules}</script><script>S</script><header>no head</header>`, "a copy that cannot tell its round says none");
    assert.equal(reviewDocument("<head/><p>", { data: {}, rev: 0 }, "S", 1), `<head/><script>window.__agentDeskReview={"data":{},"rev":0};window.__agentDeskRound=1;${rules}</script><script>S</script><p>`);
  });

  it("finds the page's <head> in linear time on markup that never closes", () => {
    const started = performance.now();
    const doc = reviewDocument("<head ".repeat(80_000), { data: {}, rev: 0 }, "S", 1);
    assert.ok(performance.now() - started < 1000, `took ${Math.round(performance.now() - started)} ms`);
    assert.ok(doc.startsWith("<script>"), "no <head> tag: the shim goes first");
  });

  it("has a shim that cannot end its own script element", () => {
    assert.doesNotMatch(SHIM, /<\/script/i);
    assert.doesNotMatch(SHIM, /<!--/);
  });
});

describe("review routes", () => {
  it("serve the page only with the sandbox CSP, never with the desk's", async () => {
    const { store, id } = withReview();
    store.changeReviewState(id, { round: 1, ops: [{ op: "set", key: "a", value: "<x>" }] }, "local");
    const server = await serve(store);
    try {
      for (const route of [`/review/${id}`, `/review/${id}/raw`]) {
        const res = await fetch(server.base + route);
        assert.equal(res.status, 200, route);
        assert.equal(res.headers.get("content-security-policy"), reviewCsp(server.base), route);
        assert.equal(res.headers.get("x-content-type-options"), "nosniff");
        assert.equal(res.headers.get("referrer-policy"), "no-referrer");
        assert.equal(res.headers.get("content-type"), "text/html; charset=utf-8");
        assert.equal(res.headers.get("x-frame-options"), null, "the desk frames it");
        assert.equal(res.headers.get("x-agent-desk-round"), "1", `${route}: the round it is, which a device's offline copy keeps`);
        const body = await res.text();
        assert.equal(body.includes("window.__agentDeskReview"), !route.endsWith("/raw"), route);
        if (!route.endsWith("/raw")) assert.ok(body.includes(SHIM) && body.includes('"a":"\\u003cx>"') && body.includes("window.__agentDeskRound=1;"));
      }
      assert.equal(reviewCsp(server.base), `sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors ${server.base}`);
      const viaLocalhost = await new Promise<string>((resolve, reject) => {
        http.get({ host: "127.0.0.1", port: server.port, path: `/review/${id}`, headers: { Host: `localhost:${server.port}` } }, (res) => {
          res.resume();
          resolve(String(res.headers["content-security-policy"]));
        }).on("error", reject);
      });
      assert.equal(viaLocalhost, reviewCsp(`http://localhost:${server.port}`), "framed only by the desk at the origin it was reached at");
      const state = await fetch(`${server.base}/api/reviews/${id}/state`);
      assert.deepEqual(await state.json(), { data: { a: "<x>" }, rev: 1 });
      assert.equal((await fetch(`${server.base}/review-shim.js`)).status, 200, "the service worker builds the page offline with it");
      const desk = await fetch(server.base + "/");
      assert.doesNotMatch(desk.headers.get("content-security-policy") ?? "", /frame-src|child-src/, "default-src 'self' lets the desk frame its own /review/");
    } finally {
      await server.close();
    }
  });

  it("refuse bad ids, traversal and unknown reviews", async () => {
    const { store } = withReview();
    const server = await serve(store);
    const raw = (route: string) =>
      new Promise<number>((resolve, reject) => {
        http.get({ host: "127.0.0.1", port: server.port, path: route, headers: { Host: `127.0.0.1:${server.port}` } }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        }).on("error", reject);
      });
    try {
      for (const route of ["/review/..%2Fsecret", "/review/.hidden", "/api/reviews/..%2F..%2Fsecret/state", "/review/a.b/raw"]) assert.equal(await raw(route), 400, route);
      for (const route of ["/review/../secret", "/review/rv-x/raw/more", "/review/rv-x/state"]) assert.equal(await raw(route), 404, route);
      assert.equal(await raw("/review/rv-unknown"), 404);
      assert.equal(await raw("/api/reviews/rv-unknown/state"), 404);
    } finally {
      await server.close();
    }
  });

  it("stay locked for a tailnet device without the PIN", async () => {
    const { store, id } = withReview();
    const remote = { host: "laptop.tail1234.ts.net:8443", user: "dev@example.com" };
    const server = await serve(store, remote);
    const call = (route: string, headers: Record<string, string> = {}) =>
      new Promise<{ status: number; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
        http.get({ host: "127.0.0.1", port: server.port, path: route, headers: { Host: remote.host, "Tailscale-User-Login": remote.user, ...headers } }, (res) => {
          res.resume();
          resolve({ status: res.statusCode ?? 0, headers: res.headers });
        }).on("error", reject);
      });
    try {
      for (const route of [`/review/${id}`, `/review/${id}/raw`, `/api/reviews/${id}/state`, "/review-shim.js"]) assert.equal((await call(route)).status, 401, route);
      const { RemoteUnlock, setPin } = await import("../src/server/remote-unlock.ts");
      setPin(store.paths.pin, "424242");
      const cookie = new RemoteUnlock(store.paths.pin, store.secret()).unlock("424242").split(";")[0] ?? "";
      const open = await call(`/review/${id}`, { Cookie: cookie });
      assert.equal(open.status, 200);
      assert.equal(open.headers["content-security-policy"], reviewCsp(`https://${remote.host}`));
      assert.ok(open.headers["x-agent-desk-unlock-ends"], "the device deletes its copy when the unlock ends");
    } finally {
      await server.close();
    }
  });
});

describe("review writes", () => {
  it("need the secret and the exact Origin, and validate every body", async () => {
    const { store, id } = withReview();
    const server = await serve(store);
    const secret = store.secret();
    const post = (route: string, body: unknown, headers: Record<string, string> = {}) =>
      fetch(server.base + route, { method: "POST", headers: { "Content-Type": "application/json", Origin: server.base, "X-Agent-Desk-Secret": secret, ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
    try {
      const ops = { round: 1, ops: [{ op: "set", key: "a", value: "1" }] };
      for (const headers of [{ Origin: "http://evil.example" }, { Origin: "null" }, { "X-Agent-Desk-Secret": "0".repeat(64) }]) {
        for (const action of ["state", "send", "opened", "close"]) assert.equal((await post(`/api/reviews/${id}/${action}`, action === "send" ? { to: "other", rev: 0 } : ops, headers)).status, 403, `${action} ${JSON.stringify(headers)}`);
      }
      assert.equal(store.reviewState(id).rev, 0, "nothing was written");
      assert.deepEqual(await (await post(`/api/reviews/${id}/state`, { ...ops, progress: "1 of 4" })).json(), { rev: 1 });
      assert.deepEqual(store.getReview(id)?.progress, { done: 1, total: 4 });
      const older = await post(`/api/reviews/${id}/state`, { ops: [{ op: "set", key: "a", value: "2" }] });
      assert.deepEqual([older.status, await older.json()], [400, { error: "round: missing, as this page is older than the desk: reload it, then change the review again" }], "a page that does not say its round");
      for (const bad of [{ round: 1, ops: [{ op: "set", key: "a" }] }, { round: 1, ops: "set" }, { round: 1, ops: [], summary: 7 }, { round: 1, ops: [{ op: "set", key: "k".repeat(201), value: "" }] }, { round: "1", ops: [] }]) {
        assert.equal((await post(`/api/reviews/${id}/state`, bad)).status, 400, JSON.stringify(bad));
      }
      assert.equal((await post(`/api/reviews/${id}/state`, "{not json")).status, 400);
      const big = await post(`/api/reviews/${id}/state`, { round: 1, ops: [{ op: "set", key: "big", value: "v".repeat(REVIEW_STATE_MAX + 1) }] });
      assert.equal(big.status, 400);
      assert.match(((await big.json()) as { error: string }).error, /longer than|larger than/);
      assert.equal((await post(`/api/reviews/${id}/state`, { ops: [{ op: "set", key: "x", value: "v".repeat(6 * 1024 * 1024) }] })).status, 400, "past the body limit");
      assert.equal((await post(`/api/reviews/../state`, ops)).status, 404);
      assert.equal((await post(`/api/reviews/a.b/state`, ops)).status, 400);
      assert.equal((await post(`/api/reviews/rv-none/opened`, {})).status, 400);
      assert.equal((await post(`/api/reviews/${id}/send`, { to: "everyone", rev: 1 })).status, 400);
      assert.ok((await (await post(`/api/reviews/${id}/opened`, {})).json() as { openedAt?: string }).openedAt);
      assert.ok((await (await post(`/api/reviews/${id}/close`, {})).json() as { closedAt?: string }).closedAt);
      assert.equal(store.reviewState(id).rev, 1);
    } finally {
      await server.close();
    }
  });

  it("keep an earlier round's late answers and send them, behind the secret and the Origin: a closed review 409, a bad body 400", async () => {
    const { store, id } = withReview();
    store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE });
    const server = await serve(store);
    const post = (action: string, body: unknown, headers: Record<string, string> = {}) =>
      fetch(`${server.base}/api/reviews/${id}/${action}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: server.base, "X-Agent-Desk-Secret": store.secret(), ...headers }, body: JSON.stringify(body) });
    try {
      const ops = { round: 1, ops: [{ op: "set", key: "a", value: "1" }] };
      for (const headers of [{ Origin: "http://evil.example" }, { Origin: "null" }, { "X-Agent-Desk-Secret": "0".repeat(64) }]) {
        assert.equal((await post("late", ops, headers)).status, 403, JSON.stringify(headers));
        assert.equal((await post("send-late", { round: 1, to: "other", rev: 1 }, headers)).status, 403, JSON.stringify(headers));
      }
      for (const bad of [{ round: "1", ops: [] }, { round: 1, ops: [{ op: "set", key: "a" }] }, { ops: ops.ops }, { round: 2, ops: ops.ops }, { round: 1, ops: [] }]) {
        assert.equal((await post("late", bad)).status, 400, JSON.stringify(bad));
      }
      assert.equal(store.getReview(id)?.late, undefined, "nothing kept");
      const kept = (await (await post("late", ops)).json()) as { round: number; rev: number };
      assert.deepEqual([kept.round, kept.rev], [1, 1]);
      assert.deepEqual(store.earlierRoundAnswers(id)[0]?.late?.changes, { a: "1" });
      assert.equal((await post("send-late", { round: 1, to: "other", rev: "1" })).status, 400);
      assert.equal((await post("send-late", { round: 1, to: "everyone", rev: 1 })).status, 400);
      const stale = await post("send-late", { round: 1, to: "other", rev: 2 });
      assert.deepEqual([stale.status, ((await stale.json()) as { stale?: boolean }).stale], [409, true]);
      const refused = await post("send-late", { round: 1, to: "session", rev: 1 });
      assert.equal(refused.status, 409);
      assert.match(((await refused.json()) as { error: string }).error, /not taking messages/);
      assert.deepEqual(await (await post("send-late", { round: 1, to: "other", rev: 1 })).json(), { line: lateLine({ id, title: "Proposals" }, 1, "other") });
      store.closeReview(id);
      const closed = await post("late", ops);
      assert.deepEqual([closed.status, await closed.json()], [409, { error: "review «Proposals» was closed, so round 1's late answers were not kept", closed: true }]);
    } finally {
      await server.close();
    }
  });

  it("send the line the server builds: to the session while it takes messages, else 409 with the reason", async () => {
    const { store, id } = withReview("Proposals «2»");
    const server = await serve(store);
    const post = (to: string, rev: unknown = 1, round: unknown = 1) => fetch(`${server.base}/api/reviews/${id}/send`, { method: "POST", headers: { "Content-Type": "application/json", Origin: server.base, "X-Agent-Desk-Secret": store.secret() }, body: JSON.stringify({ to, rev, ...(round === "none" ? {} : { round }) }) });
    try {
      store.changeReviewState(id, { round: 1, ops: [], progress: "Done: 3/9 <b>", summary: "<b>my answers</b>" }, "local");
      const stale = await post("other", 0);
      assert.equal(stale.status, 409);
      const body = (await stale.json()) as { error: string; stale?: boolean; rev?: number };
      assert.deepEqual([body.stale, body.rev], [true, 1], "sent from an older view: only what the developer saw is recorded");
      assert.match(body.error, /changed since it was shown/);
      assert.equal((await post("other", "1")).status, 400, "rev is a number");
      assert.equal((await post("other", null)).status, 400, "and required");
      const old = await post("other", 1, "none");
      assert.equal(old.status, 400, "the round shown is required");
      assert.deepEqual(await old.json(), { error: "this page is older than the desk: reload it, then send the review again" }, "a tab from before rounds were sent says nothing of which it shows");
      assert.equal((await post("other", 1, 0)).status, 400, "a round is 1 or more");
      const refused = await post("session");
      assert.equal(refused.status, 409);
      assert.match(((await refused.json()) as { error: string }).error, /not taking messages.*another conversation/);
      assert.equal(store.getReview(id)?.sends.length, 0, "nothing recorded");
      assert.equal(store.listQuestions().length, 0);
      const stop = store.listen("s1");
      const sent = await post("session");
      assert.equal(sent.status, 200);
      const line = `Review «Proposals «2»» sent from agent-desk (round 1, 3 of 9 reviewed). Read the answers with: agent-desk review ${id}`;
      assert.deepEqual(await sent.json(), { line });
      assert.deepEqual(store.takeInbox("s1").map((e) => e.answer), [line], "delivered verbatim, as the desk showed it");
      assert.equal(store.listMessages("s1").at(-1)?.text, line);
      stop();
      const other = await post("other");
      assert.deepEqual(await other.json(), { line: `Pick up the review «Proposals «2»» from agent-desk (round 1, 3 of 9 reviewed): agent-desk review ${id}` });
      assert.deepEqual(store.getReview(id)?.sends.map((s) => [s.to, s.round, s.progress]), [["s1", 1, { done: 3, total: 9 }], [null, 1, { done: 3, total: 9 }]]);
      const decisions = store.listQuestions();
      assert.equal(decisions.length, 2);
      assert.ok(decisions.every((q) => q.status === "answered" && q.answer?.text === "<b>my answers</b>" && q.answer.via === "review" && q.review?.id === id && q.text === "Review «Proposals «2»», round 1"));
      assert.deepEqual(store.openQuestions(), [], "never an open question");
      const found = store.decisions({ project: { dir: "/work/shop" }, search: "my answers", limit: 10 });
      assert.equal(found.total, 2);
      store.upsertSession({ id: "s1", provider: "Test", project: { name: "shop", dir: "/work/shop" }, state: "ended" });
      assert.match(((await (await post("session")).json()) as { error: string }).error, /has ended/);
    } finally {
      await server.close();
    }
  });

  it("refuses a send from the page of a round a newer one replaced, recording nothing, and names the new round", async () => {
    const { store, id } = withReview("Replies, round 1");
    const server = await serve(store);
    const post = (round: number) => fetch(`${server.base}/api/reviews/${id}/send`, { method: "POST", headers: { "Content-Type": "application/json", Origin: server.base, "X-Agent-Desk-Secret": store.secret() }, body: JSON.stringify({ to: "other", rev: 1, round }) });
    try {
      store.changeReviewState(id, { round: 1, ops: [{ op: "set", key: "card-1", value: "yes" }] }, "local");
      // The developer has round 1 open; the session publishes round 2 before they press Send.
      store.publishReview({ sessionId: "s1", title: "Replies, round 2", html: PAGE, roundOf: id });
      const stale = await post(1);
      assert.equal(stale.status, 409);
      const body = (await stale.json()) as { error: string; stale?: boolean; rev?: number; round?: number };
      assert.deepEqual([body.stale, body.rev, body.round], [true, 1, 2]);
      assert.match(body.error, /^the review has a new round, 2, since round 1 was shown; look at it, then send it$/);
      assert.deepEqual(store.getReview(id)?.sends, [], "nothing recorded for a round the developer never saw");
      assert.deepEqual(store.listQuestions(), [], "no answers recorded");
      assert.throws(() => store.sendReview(id, "other", { rev: 1, round: 1 }), (e: Error) => e instanceof StaleReview && e.round === 2);
      // Nor is a change round 1's page still makes saved into round 2.
      const change = await fetch(`${server.base}/api/reviews/${id}/state`, { method: "POST", headers: { "Content-Type": "application/json", Origin: server.base, "X-Agent-Desk-Secret": store.secret() }, body: JSON.stringify({ round: 1, ops: [{ op: "set", key: "card-2", value: "yes" }], summary: "round 1's" }) });
      assert.equal(change.status, 409);
      assert.deepEqual(await change.json(), { error: "the review has a new round, 2, since round 1 was shown; what was changed in round 1 was not saved into it", stale: true, rev: 1, round: 2 });
      assert.deepEqual(store.reviewState(id), { data: {}, rev: 1 }, "round 2 untouched");
      const sent = await post(2);
      assert.deepEqual(await sent.json(), { line: `Pick up the review «Replies, round 2» from agent-desk (round 2): agent-desk review ${id}` }, "the round shown, sent");
      assert.deepEqual(store.getReview(id)?.sends.map((s) => s.round), [2]);
    } finally {
      await server.close();
    }
  });

  it("send the developer's note after the line, verbatim, and keep it as their answer beside the page's", async () => {
    const { store, id } = withReview("Hero");
    const server = await serve(store);
    const post = (body: Record<string, unknown>) => fetch(`${server.base}/api/reviews/${id}/send`, { method: "POST", headers: { "Content-Type": "application/json", Origin: server.base, "X-Agent-Desk-Secret": store.secret() }, body: JSON.stringify({ rev: 0, round: 1, ...body }) });
    try {
      for (const note of [7, ["a"], "x".repeat(4097)]) assert.equal((await post({ to: "other", note })).status, 400, JSON.stringify(note).slice(0, 40));
      assert.equal(store.getReview(id)?.sends.length, 0, "a bad note sends nothing");
      const blank = await post({ to: "other", note: "  \n " });
      assert.deepEqual(await blank.json(), { line: `Pick up the review «Hero» from agent-desk (round 1): agent-desk review ${id}` }, "a blank note is none");
      const note = "Drop 2.\n\tIterate 1 — <b>shorter</b>";
      const stop = store.listen("s1");
      const sent = await post({ to: "session", note });
      const line = `Review «Hero» sent from agent-desk (round 1). Read the answers with: agent-desk review ${id}\n\n${note}`;
      assert.deepEqual(await sent.json(), { line });
      assert.deepEqual(store.takeInbox("s1").map((e) => e.answer), [line], "one message: the line, then the note as written");
      stop();
      const copied = await post({ to: "other", note: "x".repeat(4096) });
      assert.equal(((await copied.json()) as { line: string }).line.endsWith(`\n\n${"x".repeat(4096)}`), true, "in the copied line too");
      assert.deepEqual(store.getReview(id)?.sends.map((s) => s.note), [undefined, note, "x".repeat(4096)]);
      const notes = store.listQuestions().filter((q) => q.review?.note);
      assert.deepEqual(notes.map((q) => [q.text, q.answer?.text.slice(0, 10), q.answer?.via, q.status]).sort(), [
        ["Note on the review «Hero», round 1", "Drop 2.\n\tI", "desk", "answered"],
        ["Note on the review «Hero», round 1", "xxxxxxxxxx", "desk", "answered"],
      ]);
      assert.equal(store.listQuestions().filter((q) => q.review && !q.review.note).length, 3, "each send keeps the page's answers as before");
      assert.equal(store.decisions({ project: { dir: "/work/shop" }, search: "Iterate 1", limit: 10 }).total, 1, "the note is a decision the project can find");
      assert.deepEqual(store.openQuestions(), [], "never an open question");
    } finally {
      await server.close();
    }
  });

  it("from a tailnet device, only behind the PIN and from its https origin", async () => {
    const { store, id } = withReview();
    const remote = { host: "laptop.tail1234.ts.net:8443", user: "dev@example.com" };
    const server = await serve(store, remote);
    const call = (headers: Record<string, string>) =>
      new Promise<number>((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port: server.port, method: "POST", path: `/api/reviews/${id}/state`, headers: { Host: remote.host, "Tailscale-User-Login": remote.user, "Content-Type": "application/json", "X-Agent-Desk-Secret": store.secret(), ...headers } }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        req.on("error", reject);
        req.end(JSON.stringify({ round: 1, ops: [{ op: "set", key: "phone", value: "yes" }] }));
      });
    try {
      assert.equal(await call({ Origin: `https://${remote.host}` }), 401, "locked without the PIN");
      const { RemoteUnlock, setPin } = await import("../src/server/remote-unlock.ts");
      setPin(store.paths.pin, "424242");
      const cookie = new RemoteUnlock(store.paths.pin, store.secret()).unlock("424242").split(";")[0] ?? "";
      assert.equal(await call({ Origin: `http://127.0.0.1:${server.port}`, Cookie: cookie }), 403);
      assert.equal(await call({ Origin: `https://${remote.host}`, Cookie: cookie }), 200);
      assert.equal(store.getReview(id)?.updatedFrom, "remote");
    } finally {
      await server.close();
    }
  });
});

describe("Undeliverable", () => {
  it("is an input error", () => assert.ok(new Undeliverable("x") instanceof InputError));
});

const chrome = findChrome();
if (!chrome && process.env.CI) throw new Error("no Chrome found: install one or set AGENT_DESK_CHROME");

describe("the shim in a browser", { skip: chrome ? false : "no Chrome found (set AGENT_DESK_CHROME)" }, () => {
  let browser: Browser;
  let store: Store;
  let server: Awaited<ReturnType<typeof serve>>;
  let reviewId: string;
  before(async () => {
    const home = path.join(tempHome(), "store");
    execFileSync(process.execPath, [path.join(import.meta.dirname, "../scripts/demo.ts"), home]);
    store = new Store(home);
    const review = store.listReviews().find((r) => r.title === "Checkout copy proposals");
    assert.ok(review, "the demo has a review partly done");
    reviewId = review.id;
    server = await serve(store);
    browser = await Browser.launch(chrome ?? "");
  });
  after(async () => {
    try {
      await browser?.close();
    } finally {
      await server?.close();
    }
  });

  it("routes the page's storage and copied text to the desk, from its saved state", async () => {
    const page = await browser.newPage(1000, 700);
    try {
      // Opened on its own, the page's parent is itself: what the shim posts arrives here.
      await page.goto(`${server.base}/review/${reviewId}`);
      await page.eval(`(window.seen = [], addEventListener("message", (e) => e.data?.agentDesk && seen.push(e.data)), true)`);
      assert.equal(await page.eval("document.getElementById('count').textContent"), "3/6", "the saved state is the page's localStorage");
      assert.equal(await page.eval("document.querySelectorAll('agent-desk-control').length"), 0, "a page that marks no options gets no controls");
      assert.equal(await page.eval("origin"), "null", "the page has no origin: it can reach nothing of the desk");
      await page.click("article[data-i='2'] [data-v='yes']");
      await page.waitFor("seen.some((m) => m.type === 'progress' && m.text === '4/6')");
      const set = await page.eval<{ type: string; key: string; value: string }>("seen.find((m) => m.type === 'set')");
      assert.deepEqual({ ...set, value: JSON.parse(set.value) }, {
        agentDesk: 1,
        round: 2,
        type: "set",
        key: "checkout-copy",
        value: { 0: "yes", 1: "no", 2: "yes", 3: "yes" },
        ops: [{ op: "prop", key: "checkout-copy", prop: "2", value: '"yes"' }],
      }, "saying the round the desk served it as, and only the question it changed in its object");
      await page.eval(`postMessage({ type: "collect" }, "*")`);
      await page.waitFor("seen.some((m) => m.type === 'copy')");
      const copied = await page.eval<string>("seen.find((m) => m.type === 'copy').text");
      assert.match(copied, /^✓ Pay button: Pay €42.90 now\n✗ Summary title/);
      assert.equal(await page.eval("seen.some((m) => m.type === 'notice')"), false, "the 'copied' alert after a copy is the desk's to show");
      assert.equal(await page.eval("window.open('https://example.com') === null && confirm('Sure?') === false"), true);
      await page.waitFor("seen.some((m) => m.type === 'notice' && m.text === 'Sure?')");
      assert.equal(await page.eval("sessionStorage.setItem('x', '1'), sessionStorage.getItem('x')"), "1");
      assert.equal(await page.eval("seen.filter((m) => m.type === 'set').length"), 1, "sessionStorage stays in memory");
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
  });

  it("puts the desk's controls on the options a page marks, keeps the picks in its routed storage, and counts groups decided", async () => {
    const html = `<!doctype html><html><head><title>options</title><style>* { color: red !important; display: inline !important; } button { font-size: 40px; }</style></head><body>
<section data-agent-desk-group="Headline"><article data-agent-desk-option="A"><h2>A</h2></article><article data-agent-desk-option="B"><h2>B</h2></article><article data-agent-desk-option="  C  "><h2>C</h2></article></section>
<section data-agent-desk-group="Button"><img data-agent-desk-option="X" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><div data-agent-desk-option="Y">Y</div></section>
<script>window.clicks = 0; window.keys = 0; document.addEventListener("click", () => clicks++); document.addEventListener("keydown", () => keys++);</script>
</body></html>`;
    const review = store.publishReview({ sessionId: "demo-checkout", title: "Marked options", html, separate: true });
    const page = await browser.newPage(1000, 700);
    /** The shadow root of the controls of the option labelled `option` (its attribute trimmed): inside it, or right after it. */
    const control = (option: string) =>
      `(() => { const o = [...document.querySelectorAll('[data-agent-desk-option]')].find((e) => e.getAttribute('data-agent-desk-option').trim() === ${JSON.stringify(option)}); return (o.querySelector(':scope > agent-desk-control') ?? o.nextElementSibling).shadowRoot; })()`;
    try {
      await page.goto(`${server.base}/review/${review.id}`);
      await page.eval(`(window.seen = [], addEventListener("message", (e) => e.data?.agentDesk && seen.push(e.data)), true)`);
      await page.waitFor("document.querySelectorAll('agent-desk-control').length === 7");
      assert.equal(await page.eval("document.querySelector('[data-agent-desk-option=\"X\"]').nextElementSibling.tagName"), "AGENT-DESK-CONTROL", "an image gets them right after it");
      assert.deepEqual(await page.eval(`[...${control("A")}.querySelectorAll('button')].map((b) => b.textContent)`), ["Choose", "Iterate", "Discard"]);
      assert.equal(await page.eval(`getComputedStyle(${control("A")}.querySelector('button')).fontSize`), "14px", "the page's styles do not reach them");
      await page.eval(`${control("A")}.querySelector('button.choose').click()`);
      await page.waitFor("seen.some((m) => m.type === 'progress' && m.text === '1/2')");
      assert.equal(await page.eval("clicks"), 0, "the page never sees a click on them");
      await page.eval(`${control("C")}.querySelector('button.iterate').click()`);
      await page.eval(`(() => { const t = ${control("C")}.querySelector('textarea'); t.value = 'warmer'; t.dispatchEvent(new Event('input', { bubbles: true, composed: true })); t.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, composed: true, key: 'a' })); })()`);
      assert.equal(await page.eval("keys"), 0, "nor a key typed in them");
      const button = "[...document.querySelectorAll('section')[1].querySelectorAll(':scope > agent-desk-control')].at(-1).shadowRoot";
      await page.eval(`${button}.querySelector('button.none').click()`);
      await page.waitFor("seen.some((m) => m.type === 'progress' && m.text === '2/2')");
      const last = await page.eval<string>(`seen.filter((m) => m.type === 'set' && m.key === ${JSON.stringify(OPTIONS_KEY)}).at(-1).value`);
      assert.equal(optionsText({ [OPTIONS_KEY]: last }), ['Options marked in the page:', '[Headline] Chosen: "A"', '[Headline] Iterate "C": warmer', "[Button] None of these"].join("\n"));
      // Each write says only the mark it changed, whole, and the page's order: another device's marks in the same key stay on the desk.
      const headline = { op: "order", group: "Headline", names: ["A", "B", "C"] };
      const groups = { op: "order", names: ["Headline", "Button"] };
      assert.deepEqual(await page.eval<unknown>(`seen.filter((m) => m.type === 'set' && m.key === ${JSON.stringify(OPTIONS_KEY)}).map((m) => m.ops)`), [
        [{ op: "mark", group: "Headline", label: "A", mark: { pick: "choose" } }, headline, groups],
        [{ op: "mark", group: "Headline", label: "C", mark: { pick: "iterate" } }, headline, groups],
        [{ op: "mark", group: "Headline", label: "C", mark: { pick: "iterate", note: "warmer" } }, headline, groups],
        [{ op: "none", group: "Button", none: "" }, groups],
      ]);
      // Saved on the desk, the page opens with them, on any device.
      store.changeReviewState(review.id, { round: 1, ops: [{ op: "set", key: OPTIONS_KEY, value: last }] }, "remote");
      await page.goto(`${server.base}/review/${review.id}`);
      await page.waitFor("document.querySelectorAll('agent-desk-control').length === 7");
      const pressed = (option: string) => page.eval<string>(`[...${control(option)}.querySelectorAll('button')].map((b) => b.getAttribute('aria-pressed')).join()`);
      assert.deepEqual([await pressed("A"), await pressed("B"), await pressed("C")], ["true,false,false", "false,false,false", "false,true,false"]);
      assert.equal(await page.eval(`${control("C")}.querySelector('textarea').value`), "warmer");
      assert.equal(await page.eval(`${control("C")}.querySelector('label:not([hidden]) textarea') !== null`), true, "its box open");
      // The page redraws an option: its controls come back, as picked.
      await page.eval(`document.querySelector('[data-agent-desk-option="A"]').innerHTML = '<h2>A again</h2>'`);
      await page.waitFor(`${control("A")}?.querySelector('button.choose').getAttribute('aria-pressed') === 'true'`);
      // Every mark taken back: the key goes from the frame, and the desk is told mark by mark, never the key whole.
      await page.eval(`(window.seen = [], addEventListener("message", (e) => e.data?.agentDesk && seen.push(e.data)), true)`);
      await page.eval(`(${control("A")}.querySelector('button.choose').click(), ${control("C")}.querySelector('button.iterate').click(), ${button}.querySelector('button.none').click(), true)`);
      await page.waitFor("seen.some((m) => m.type === 'remove')");
      assert.deepEqual(await page.eval<unknown>("seen.filter((m) => m.type === 'set' || m.type === 'remove').map((m) => [m.type, m.ops])"), [
        ["set", [{ op: "mark", group: "Headline", label: "A" }, headline, groups]],
        ["set", [{ op: "mark", group: "Headline", label: "C" }, headline, groups]],
        ["remove", [{ op: "none", group: "Button" }, groups]],
      ]);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
  });

  it("marks a question in a tab the page hides at first, its text rich in markup and its labels those of the next question, and counts it", async () => {
    // As a session's page wrote one: tabs it switches with its own script, a question whose text is a
    // before/after with <del> and <ins>, and two questions offering the same two labels.
    const text = (name: string) => `<div class="dq" data-agent-desk-group="${name}"><span>State 6 · text · <code>plan.md</code>, point 4</span><h2>${name}</h2><p>Point 4 as approved.</p>
<div class="rule"><div><b>Before</b><p>4. The note<del>, From you</del>. <del>Lists keep their items.</del></p></div><div><b>After</b><p>4. The note. <ins>How the card stands now.</ins></p></div></div>
<div class="dq-opts"><div class="dq-opt is-rec" data-agent-desk-option="Approve"><h3>Approve<span class="rec">(recommended)</span></h3><p>The plan says it.</p></div><div class="dq-opt" data-agent-desk-option="Not yet"><h3>Not yet</h3><p>Lists stay.</p></div></div></div>`;
    const html = `<!doctype html><html><head><title>tabs</title><style>.panel { display: none; } .panel.on { display: block; } .rule { display: grid; } .dq-opts { display: grid; grid-template-columns: 1fr 1fr; }</style></head><body>
<button class="tab" data-tab="e1">Decisions</button><button class="tab" data-tab="e3">State, not a diary</button>
<div class="panel on" id="e1"><div class="dq" data-agent-desk-group="Which folder?"><div class="dq-opts"><div class="dq-opt" data-agent-desk-option="Fixed"><h3>Fixed</h3></div></div></div></div>
<div class="panel" id="e3">${text("Text: the note, in the plan")}${text("Text: the other lines of the plan")}</div>
<script>document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("on", p.id === t.dataset.tab))));</script>
</body></html>`;
    const review = store.publishReview({ sessionId: "demo-checkout", title: "Tabs and text questions", html, separate: true });
    const page = await browser.newPage(1000, 700);
    const group = (name: string) => `document.querySelector('[data-agent-desk-group=${JSON.stringify(name)}]')`;
    /** The question's own controls: on each option, and None of these last in it. */
    const controlsOf = (name: string) =>
      `(() => { const g = ${group(name)}; return { options: [...g.querySelectorAll('[data-agent-desk-option]')].map((o) => o.querySelectorAll(':scope > agent-desk-control').length), none: g.lastElementChild.tagName }; })()`;
    try {
      await page.goto(`${server.base}/review/${review.id}`);
      await page.eval(`(window.seen = [], addEventListener("message", (e) => e.data?.agentDesk && seen.push(e.data)), true)`);
      await page.waitFor("document.querySelectorAll('agent-desk-control').length === 8");
      await page.eval("document.querySelector('.tab[data-tab=e3]').click()");
      const note = "Text: the note, in the plan";
      assert.equal(await page.eval(`${group(note)}.getBoundingClientRect().height > 0 && ${group("Which folder?")}.getBoundingClientRect().height === 0`), true, "the second tab shown");
      for (const name of [note, "Text: the other lines of the plan"]) assert.deepEqual(await page.eval(controlsOf(name)), { options: [1, 1], none: "AGENT-DESK-CONTROL" }, name);
      await page.eval(`${group(note)}.querySelector('[data-agent-desk-option="Approve"] > agent-desk-control').shadowRoot.querySelector('button.choose').click()`);
      await page.waitFor("seen.some((m) => m.type === 'progress' && m.text === '1/3')");
      const last = await page.eval<string>(`seen.filter((m) => m.type === 'set' && m.key === ${JSON.stringify(OPTIONS_KEY)}).at(-1).value`);
      assert.equal(optionsText({ [OPTIONS_KEY]: last }), ["Options marked in the page:", `[${note}] Chosen: "Approve"`].join("\n"), "the pick is the question's own, not the next one's with the same label");
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
  });

  // A browser without checkVisibility tells what the page hides by its boxes and its computed visibility.
  for (const native of [true, false])
  it(`names the questions not decided to the desk, and at each 'next' brings the next one into view in the page's order, saying when it is in a part the page hides${native ? "" : " (without checkVisibility)"}`, async () => {
    // Tabs are the page's own code: the shim never guesses at them. A closed <details> is the browser's, which a reader opens.
    const question = (name: string) => `<div data-agent-desk-group="${name}"><h2>${name}</h2><div data-agent-desk-option="Yes">Yes</div><div data-agent-desk-option="No">No</div></div>`;
    const html = `<!doctype html><html><head><title>missing</title><style>.panel { display: none; } .tall { height: 1500px; }</style></head><body>
${question("First")}<p class="tall">Text to read.</p>${question("Far below")}
<div class="panel"><details class="in-tab"><summary>Details</summary>${question("In a hidden tab")}</details></div>
<div style="visibility: hidden">${question("Invisible")}</div>
<details><summary>More</summary><p class="tall">More text.</p>${question("Folded")}</details><p class="tall">The end.</p>
</body></html>`;
    const review = store.publishReview({ sessionId: "demo-checkout", title: "Questions left", html, separate: true });
    const page = await browser.newPage(1000, 700);
    const group = (name: string) => `document.querySelector('[data-agent-desk-group=${JSON.stringify(name)}]')`;
    const missing = () => page.eval<{ names: string[]; next: string; count: number }>("(({ names, next, count }) => ({ names, next, count }))(seen.filter((m) => m.type === 'missing').at(-1))");
    /** Asks for the next one, as the desk's bar does, and waits for the page's answer. */
    const next = async () => {
      const n = await page.eval<number>("seen.filter((m) => m.type === 'revealed').length");
      await page.eval(`postMessage({ type: "next" }, "*")`);
      await page.waitFor(`seen.filter((m) => m.type === 'revealed').length === ${n + 1}`);
      return page.eval<{ name: string; shown: boolean }>("(({ name, shown }) => ({ name, shown }))(seen.filter((m) => m.type === 'revealed').at(-1))");
    };
    const atTop = async (name: string) => assert.equal(await page.eval<boolean>(`Math.abs(${group(name)}.getBoundingClientRect().top) < 1`), true, `${name} at the top`);
    try {
      // Reduced motion scrolls at once: where the page stands is read without waiting out a smooth scroll.
      await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
      if (!native) await page.send("Page.addScriptToEvaluateOnNewDocument", { source: "delete Element.prototype.checkVisibility;" });
      await page.goto(`${server.base}/review/${review.id}`);
      assert.equal(await page.eval<boolean>("typeof Element.prototype.checkVisibility === 'function'"), native);
      await page.eval(`(window.seen = [], addEventListener("message", (e) => e.data?.agentDesk && seen.push(e.data)), true)`);
      await page.waitFor("document.querySelectorAll('agent-desk-control').length === 15");
      // The shim spoke before this listener was there: a pick has it say again.
      await page.eval(`${group("First")}.querySelector('[data-agent-desk-option="Yes"] > agent-desk-control').shadowRoot.querySelector('button.choose').click()`);
      await page.waitFor("seen.some((m) => m.type === 'progress' && m.text === '1/5')");
      assert.deepEqual(await missing(), { names: ["Far below", "In a hidden tab", "Invisible", "Folded"], next: "Far below", count: 4 }, "in the page's order, the decided one gone");
      assert.deepEqual(await next(), { name: "Far below", shown: true });
      await atTop("Far below");
      await page.waitFor("seen.filter((m) => m.type === 'missing').at(-1).next === 'In a hidden tab'");
      const at = await page.eval<number>("scrollY");
      assert.deepEqual(await next(), { name: "In a hidden tab", shown: false }, "a tab the page hides with its own script is said, not opened");
      assert.equal(await page.eval<number>("scrollY"), at, "and the page does not move");
      assert.equal(await page.eval<string>("document.querySelector('.panel').style.display"), "", "nor is the page's tab touched");
      assert.equal(await page.eval<boolean>("document.querySelector('.in-tab').open"), false, "nor left open a closed section inside it, opened in vain");
      await page.waitFor("seen.filter((m) => m.type === 'missing').at(-1).next === 'Invisible'");
      assert.deepEqual(await next(), { name: "Invisible", shown: false }, "laid out but not seen is not shown");
      assert.equal(await page.eval<number>("scrollY"), at);
      await page.waitFor("seen.filter((m) => m.type === 'missing').at(-1).next === 'Folded'");
      assert.deepEqual(await next(), { name: "Folded", shown: true });
      assert.equal(await page.eval<boolean>("document.querySelector('details:not(.in-tab)').open"), true, "a closed <details> is opened, as its reader would");
      await atTop("Folded");
      assert.deepEqual(await next(), { name: "Far below", shown: true }, "after the last, the first again");
      await atTop("Far below");
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
      store.closeReview(review.id);
    }
  });

  it("hands the desk the links the developer clicks instead of following them, and window.open only within a click", async () => {
    const html = `<!doctype html><html><head><title>links</title></head><body>
<a id="live" href="http://localhost:8790/r3/desk4.html" target="_blank">Open live →</a>
<a id="same" href="http://127.0.0.1:8791/proto">In this frame</a>
<a id="far" href="https://example.com/x">Elsewhere</a>
<a id="part" href="#below">Below</a>
<button id="win">Open in a window</button>
<p id="below">below</p>
<script>document.getElementById("win").addEventListener("click", () => { window.opened = window.open("http://localhost:8792/w"); });</script>
</body></html>`;
    const review = store.publishReview({ sessionId: "demo-checkout", title: "Links out", html, separate: true });
    const page = await browser.newPage(1000, 700);
    try {
      await page.goto(`${server.base}/review/${review.id}`);
      await page.eval(`(window.seen = [], addEventListener("message", (e) => e.data?.agentDesk && seen.push(e.data)), true)`);
      const here = await page.eval<string>("location.href");
      const opened = () => page.eval<string[]>("seen.filter((m) => m.type === 'open').map((m) => m.url)");
      // A click the page makes itself is no developer's: the shim leaves it (the desk closes a frame that navigates away).
      const made = `(() => { const e = new MouseEvent("click", { bubbles: true, cancelable: true }); document.addEventListener("click", (c) => c.preventDefault(), { once: true }); document.getElementById("same").dispatchEvent(e); return true; })()`;
      assert.equal(await page.eval(`window.open('http://localhost:8793/') === null && ${made}`), true);
      await page.eval("new Promise((r) => setTimeout(r, 200))");
      assert.equal((await opened()).length, 0, "nothing the page does by itself, without a click, reaches the desk");
      await page.click("#live");
      await page.click("#same");
      await page.click("#far");
      await page.waitFor("seen.filter((m) => m.type === 'open').length === 3");
      assert.deepEqual(await opened(), ["http://localhost:8790/r3/desk4.html", "http://127.0.0.1:8791/proto", "https://example.com/x"], "every web address goes to the desk, which decides");
      await page.click("#part");
      await page.click("#win");
      await page.waitFor("seen.filter((m) => m.type === 'open').length === 4");
      assert.equal((await opened()).at(-1), "http://localhost:8792/w", "window.open within the developer's click");
      assert.equal(await page.eval("window.opened"), null);
      assert.equal(await page.eval("location.href"), `${here}#below`, "a link to a part of the page stays the page's");
      const { targetInfos } = await browser.send<{ targetInfos: { type: string; url: string }[] }>("Target.getTargets");
      assert.deepEqual(targetInfos.filter((t) => t.type === "page" && /:879\d|example\.com/.test(t.url)), [], "and no window opened from the page");
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
  });

  it("can be framed by the desk, and restores the scroll fraction it is opened at", async () => {
    const page = await browser.newPage(1000, 700);
    try {
      await page.goto(`${server.base}/`);
      await page.eval(`(() => {
        window.framed = [];
        const frame = document.createElement("iframe");
        frame.style.cssText = "position:fixed;inset:0;width:300px;height:200px";
        addEventListener("message", (e) => e.source === frame.contentWindow && e.data?.agentDesk && framed.push(e.data));
        frame.src = "/review/${reviewId}#at=1";
        document.body.append(frame);
        return true;
      })()`);
      await page.waitFor("framed.some((m) => m.type === 'progress' && m.text === '3/6')");
      await page.waitFor("framed.some((m) => m.type === 'scroll' && m.at > 0.9)");
    } finally {
      await page.close();
    }
  });

  it("on a phone, puts the switch over options side by side once a frame that loaded unseen is shown", async () => {
    // A frame not shown yet lays nothing out: every option measures 0 × 0 there, side by side or not.
    const sessionId = store.listSessions()[0]?.id ?? assert.fail("the demo has sessions");
    const option = (label: string) => `<div data-agent-desk-option="${label}"><h3>${label}</h3><p>${"A line of the letter. ".repeat(40)}</p></div>`;
    const html = `<!doctype html><html><head><style>.two{display:grid;grid-template-columns:1fr 1fr;gap:14px}</style></head><body><section data-agent-desk-group="Letter"><div class="two">${option("yours")}${option("theirs")}</div></section></body></html>`;
    const review = store.publishReview({ sessionId, title: "Letters shown late", html, separate: true });
    const page = await browser.newPage(390, 844);
    try {
      await page.goto(`${server.base}/`);
      await page.eval(`(() => {
        const frame = document.createElement("iframe");
        frame.id = "late";
        frame.hidden = true;
        frame.style.cssText = "position:fixed;inset:0;width:390px;height:844px;border:0";
        frame.src = "/review/${review.id}";
        document.body.append(frame);
        return true;
      })()`);
      const count = "document.querySelectorAll('agent-desk-control').length";
      assert.equal(await page.inFrame<number>("/review/", count), 3, "unseen, no switch: the options' controls and the group's");
      await page.eval("(document.getElementById('late').hidden = false), true");
      const switched = await page.inFrame<boolean>("/review/", `new Promise((r) => { const end = Date.now() + 3000; const check = () => (${count} === 4 ? r(true) : Date.now() > end ? r(false) : setTimeout(check, 50)); check(); })`);
      assert.equal(switched, true, "shown on a phone, its options get the switch");
      assert.equal(await page.inFrame<string>("/review/", "document.querySelector('.two').previousElementSibling.tagName"), "AGENT-DESK-CONTROL");
    } finally {
      await page.close();
      store.closeReview(review.id);
    }
  });
});
