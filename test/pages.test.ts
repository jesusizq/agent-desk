// Pages a session opens in the developer's browser are published as reviews by its adapter.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { handleHook, type HookContext, readHookInput } from "../adapters/claude-code/hooks.ts";
import { notPublished, openedPages } from "../adapters/claude-code/pages.ts";
import type { Store } from "../src/store/store.ts";
import { OPTIONS_KEY, reviewNeedsYou } from "../src/web/review-rules.js";
import { PNG, tempHome, testStore } from "./helpers.ts";

const PAGE = '<!doctype html><html><head><title>Propuestas &amp; variantes\n  del checkout</title></head><body><img src="shot.png"><p>3 options</p></body></html>';

/** A project folder holding a page and the image it shows, its real path. */
function project() {
  const dir = path.join(fs.realpathSync(tempHome()), "shop");
  fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
  const page = path.join(dir, "docs", "proposals.html");
  fs.writeFileSync(page, PAGE);
  fs.writeFileSync(path.join(dir, "docs", "shot.png"), PNG);
  return { dir, page };
}
function ctx(store: Store, dir: string): HookContext {
  return { store, env: { TERM_PROGRAM: "vscode", CLAUDE_PROJECT_DIR: dir, HOME: "/home/dev" }, sessionProcess: () => ({ pid: process.pid, ancestors: [] }) };
}
const event = (cwd: string, hook_event_name: string, extra: Record<string, unknown> = {}) => readHookInput(JSON.stringify({ session_id: "cc-1", cwd, hook_event_name, ...extra }));
const bash = (cwd: string, command: string) => event(cwd, "PostToolUse", { tool_name: "Bash", tool_input: { command }, tool_response: { stdout: "" } });

describe("pages opened in the browser", () => {
  it("finds the local HTML files a command opens in a browser, through quotes, cd, wrappers and file: URLs", () => {
    const cases: [string, string[][]][] = [
      ["xdg-open /tmp/out/review.html", [["/tmp/out/review.html"]]],
      ["cd docs && xdg-open proposals.html", [["/work/shop/docs/proposals.html", "/work/shop/proposals.html"]]],
      ['open "Mis propuestas.html"', [["/work/shop/Mis propuestas.html"]]],
      ["python3 -m webbrowser -t file:///tmp/a%20b.html", [["/tmp/a b.html"]]],
      ["firefox --new-tab ~/notes/plan.htm", [["/home/dev/notes/plan.htm"]]],
      ["nohup google-chrome /tmp/r.html >/dev/null 2>&1 &", [["/tmp/r.html"]]],
      ["(cd /tmp/out && gio open index.html)", [["/tmp/out/index.html", "/work/shop/index.html"]]],
      ["ls *.html && env BROWSER=x sensible-browser 'docs/a.html' docs/b.HTML # both", [["/work/shop/docs/a.html"], ["/work/shop/docs/b.HTML"]]],
      ["xdg-open /tmp/r.html; xdg-open /tmp/r.html", [["/tmp/r.html"]]],
    ];
    for (const [command, expected] of cases) assert.deepEqual(openedPages(command, "/work/shop", "/home/dev"), expected, command);
    const none = [
      "chromium --headless --screenshot=s.png /tmp/r.html", // a browser run for a program
      "google-chrome --print-to-pdf=r.pdf file:///tmp/r.html",
      "xdg-open http://localhost:5173/", // a served page shows as a service
      "xdg-open $OUT/page.html", // known only to the shell
      'xdg-open "$(ls -t *.html | head -1)"',
      "echo xdg-open /tmp/a.html",
      "cat /tmp/a.html | grep title",
      "xdg-open /tmp/report.pdf",
      "npx playwright test --reporter=html",
    ];
    for (const command of none) assert.deepEqual(openedPages(command, "/work/shop", "/home/dev"), [], command);
  });

  it("takes a page opened as the next round only when its title ends in a round marker or its tag names the review; an unrelated page is a new review, nothing of the open one carried over", () => {
    const { dir } = project();
    const write = (name: string, title: string, head = "") => {
      const file = path.join(dir, "docs", name);
      fs.writeFileSync(file, `<!doctype html><html><head><title>${title}</title>${head}</head><body><p data-agent-desk-option="Green">${name}</p></body></html>`);
      return file;
    };
    const store = testStore();
    const c = ctx(store, dir);
    const nextTurn = () => {
      handleHook(event(dir, "Stop", { last_assistant_message: "Done." }), c);
      handleHook(event(dir, "UserPromptSubmit", { prompt: "go on" }), c);
    };
    const told = (file: string) => JSON.parse(handleHook(bash(dir, `xdg-open ${file}`), c).stdout ?? "{}").hookSpecificOutput?.additionalContext as string | undefined;
    handleHook(event(dir, "SessionStart", { source: "startup" }), c);
    assert.equal(told(write("review-r4.html", "Respuesta a Karen, ronda 4")), undefined, "a first review: nothing to tell");
    const [first] = store.listReviews();
    assert.ok(first);
    store.markReviewOpened(first.id);
    nextTurn();
    const r5 = write("review-r5.html", "Respuesta a Karen, ronda 5");
    assert.equal(told(r5), `agent-desk: the page ${r5} you opened in the browser is on the desk as round 2 of your open review ${first.id}, before titled "Respuesta a Karen, ronda 4", now "Respuesta a Karen, ronda 5": its earlier round waits on the developer no more. For a separate review instead, publish with agent-desk review "<title>" --page <file> --new.`);
    assert.deepEqual(store.listReviews().map((r) => [r.id, r.title, r.rounds.length]), [[first.id, "Respuesta a Karen, ronda 5", 2]], "its next round: the earlier one waits no more");
    nextTurn();
    assert.equal(told(r5), undefined, "unchanged in a later turn: not published again");
    assert.equal(store.listReviews()[0]?.rounds.length, 2);
    // The developer marks the open review; the session then opens a page of its own on something else.
    store.changeReviewState(first.id, { round: 2, ops: [{ op: "set", key: OPTIONS_KEY, value: JSON.stringify({ groups: [{ name: "", options: [{ label: "Green", pick: "choose" }] }] }) }], progress: "1/1", summary: "Green" }, "local");
    const before = JSON.stringify(store.getReview(first.id));
    nextTurn();
    const arch = write("arch.html", "Architecture");
    const unrelated = told(arch);
    const added = store.listReviews().find((r) => r.title === "Architecture") ?? assert.fail("published as a new review");
    assert.notEqual(added.id, first.id);
    assert.deepEqual(added.mayContinue, [first.id], "naming the open one on the desk");
    assert.deepEqual([store.reviewState(added.id), added.progress, added.hasSummary], [{ data: {}, rev: 0 }, undefined, false], "nothing of the open review carried over");
    assert.equal(JSON.stringify(store.getReview(first.id)), before, "the open review untouched, still waiting");
    assert.equal(reviewNeedsYou(store.getReview(first.id) ?? assert.fail(), store.reviewAlertsSince([])), true, "its round 2, not opened, still calls the developer");
    assert.equal(unrelated, `agent-desk: the page ${arch} you opened in the browser is on the desk as a new review ${added.id} "Architecture". Your open reviews of this project ${first.id} "Respuesta a Karen, ronda 5" still wait on the developer (the desk names them on its line): if this page is the next round of one, close that one (agent-desk review <its id> --close --reason "next round: ${added.id}"). For a page you open to continue a review, put <meta name="agent-desk-round-of" content="<the review's id>"> in its <head>.`);
    // Its tag names the review: its next round, whatever its title.
    nextTurn();
    const tagged = write("karen-final.html", "Karen: final", `<meta name="agent-desk-round-of" content="${first.id}">`);
    assert.match(told(tagged) ?? "", new RegExp(`^agent-desk: the page ${tagged} you opened in the browser is on the desk as round 3 of your open review ${first.id}, before titled "Respuesta a Karen, ronda 5", now "Karen: final"`));
    assert.equal(store.getReview(first.id)?.rounds.length, 3);
    // A tag naming no review of this conversation is not followed, and the session told why.
    nextTurn();
    const stray = write("stray.html", "Stray", '<meta name="agent-desk-round-of" content="rv-gone">');
    assert.match(told(stray) ?? "", /is on the desk as a new review rv-[^ ]+ "Stray"\. The page's agent-desk-round-of tag was not followed: no review rv-gone in the store, named by the page's agent-desk-round-of tag; agent-desk reviews lists this project's\. Your open reviews of this project /);
    // Its tag names one review and its title is another's: nothing published, the session told why.
    nextTurn();
    const reviews = JSON.stringify(store.listReviews());
    const crossed = write("crossed.html", "Architecture", `<meta name="agent-desk-round-of" content="${first.id}">`);
    assert.equal(
      told(crossed),
      `agent-desk: the page ${crossed} you opened in the browser was not published as a review: the page's agent-desk-round-of tag names review ${first.id}, and its title "Architecture" continues review ${added.id} "Architecture"; write in the tag the review it continues, or give the page another title; nothing was published.`,
    );
    assert.equal(JSON.stringify(store.listReviews()), reviews, "neither review took it");
    // A tag that is no markup (in a comment, or in a script's text) names nothing.
    nextTurn();
    const quoted = write("quoted.html", "Notes", `<!-- <meta name="agent-desk-round-of" content="${first.id}"> --><script>const tag = '<meta name="agent-desk-round-of" content="${first.id}">';</script>`);
    told(quoted);
    assert.equal(store.getReview(first.id)?.rounds.length, 3, "not a round of the review the quoted tag names");
    assert.ok(store.listReviews().some((r) => r.title === "Notes" && r.rounds.length === 1), "a review of its own");
  });

  it("publishes a page the session opens as a review titled after the page, its images inlined, once a turn", () => {
    const { dir, page } = project();
    const store = testStore();
    const c = ctx(store, dir);
    handleHook(event(dir, "SessionStart", { source: "startup" }), c);
    handleHook(bash(dir, "cd docs && xdg-open proposals.html"), c);
    const [review, ...more] = store.listReviews();
    assert.deepEqual(more, []);
    assert.equal(review?.title, "Propuestas & variantes del checkout", "the page's <title>, as it reads");
    assert.deepEqual(review?.rounds.map((r) => [r.n, r.page, r.sessionId]), [[1, page, "cc-1"]]);
    assert.match(store.reviewPage(review?.id ?? "")?.html ?? "", /<img src="data:image\/png;base64,/, "inlined as agent-desk review --page inlines it");
    const needsYou = () => reviewNeedsYou(store.listReviews()[0] ?? assert.fail(), store.reviewAlertsSince([]));
    assert.equal(needsYou(), true, "it calls the developer in Needs you, on the page's alerts and the phone's push, as any review does");
    store.markReviewOpened(review?.id ?? "");
    assert.equal(needsYou(), false);
    // Opened again this turn, changed or not, it is not published again.
    fs.writeFileSync(page, PAGE.replace("3 options", "4 options"));
    handleHook(bash(dir, `xdg-open ${page}`), c);
    assert.equal(store.listReviews()[0]?.rounds.length, 1);
    // In a later turn, unchanged it stays as it is; changed, it is the review's next round.
    handleHook(event(dir, "Stop", { last_assistant_message: "Done." }), c);
    handleHook(event(dir, "UserPromptSubmit", { prompt: "go on" }), c);
    handleHook(bash(dir, `xdg-open file://${page}`), c);
    assert.deepEqual(store.listReviews()[0]?.rounds.map((r) => r.n), [1, 2], "the page changed since round 1");
    assert.equal(needsYou(), true, "its next round calls again");
    handleHook(event(dir, "Stop", { last_assistant_message: "Done." }), c);
    handleHook(bash(dir, `xdg-open ${page}`), c);
    assert.deepEqual(store.listReviews()[0]?.rounds.map((r) => r.n), [1, 2], "unchanged since its latest round: no round that looks new");
  });

  it("leaves a page the session already published with agent-desk review this turn, and one without a title is named after its file", () => {
    const { dir, page } = project();
    const store = testStore();
    const c = ctx(store, dir);
    handleHook(event(dir, "SessionStart", { source: "startup" }), c);
    store.publishReview({ sessionId: "cc-1", title: "Checkout copy", html: PAGE, page });
    handleHook(bash(dir, `open ${page}`), c);
    assert.deepEqual(store.listReviews().map((r) => r.title), ["Checkout copy"]);
    const bare = path.join(dir, "docs", "variants.html");
    fs.writeFileSync(bare, "<p>no title</p>");
    handleHook(bash(dir, `xdg-open ${bare}`), c);
    assert.ok(store.listReviews().some((r) => r.title === "variants.html"));
  });

  it("publishes no page of a tool, of an app's build, from outside the session's places, or made of several files, saying why when it is the page's", () => {
    const { dir } = project();
    const store = testStore();
    const c = ctx(store, dir);
    handleHook(event(dir, "SessionStart", { source: "startup" }), c);
    const write = (relative: string, html = PAGE) => {
      const file = path.join(dir, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, html);
      return file;
    };
    for (const relative of ["node_modules/pkg/docs/index.html", "coverage/lcov-report/index.html", "playwright-report/index.html", "dist/index.html", "web/build/index.html"]) {
      const out = handleHook(bash(dir, `xdg-open ${write(relative)}`), c);
      assert.equal(out.stderr, undefined, relative);
    }
    assert.deepEqual(store.listReviews(), []);
    const app = write("mock/app.html", '<html><head><link rel="stylesheet" href="app.css"><link rel="icon" href="i.png"><script src="https://cdn.example/x.js"></script><script src="./app.js"></script></head></html>');
    const out = handleHook(bash(dir, `xdg-open ${app}`), c);
    assert.match(out.stderr ?? "", /mock\/app\.html opened in the browser was not published as a review: it loads app\.css, \.\/app\.js from beside it/);
    assert.deepEqual(store.listReviews(), []);
    const big = write("big.html", `<title>Big</title>${"x".repeat(26 * 1024 * 1024)}`);
    assert.match(handleHook(bash(dir, `xdg-open ${big}`), c).stderr ?? "", /big\.html opened in the browser was not published as a review: --page: .* larger than/);
    assert.deepEqual(store.listReviews(), []);
    handleHook(bash(dir, "xdg-open /tmp/agent-desk-no-such-page.html"), c);
    assert.deepEqual(store.listReviews(), [], "a page that does not exist");
  });

  it("takes pages in the project, its linked worktrees and the temporary folder only", () => {
    const root = fs.realpathSync(tempHome());
    const repo = path.join(root, "shop");
    fs.mkdirSync(repo);
    const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args]);
    git("init", "-q", "-b", "main");
    git("commit", "-q", "--allow-empty", "-m", "first");
    const elsewhere = path.join(root, "shop-feature");
    git("worktree", "add", "-q", "-b", "feature", elsewhere);
    const session = { project: { name: "shop", dir: repo } };
    assert.equal(notPublished(path.join(repo, "docs", "a.html"), session, []), undefined);
    assert.equal(notPublished(path.join(elsewhere, "docs", "a.html"), session, []), undefined, "a linked worktree outside the main checkout");
    assert.match(notPublished(path.join(elsewhere, "dist", "a.html"), session, []) ?? "", /under dist\//);
    assert.match(notPublished(path.join(root, "other", "a.html"), session, []) ?? "", /outside the session's project/);
    assert.equal(notPublished(path.join(root, "other", "a.html"), session, [root]), undefined, "the temporary folder");
    assert.match(notPublished(path.join(root, "other", "node_modules", "a.html"), session, [root]) ?? "", /under node_modules\//);
  });
});
