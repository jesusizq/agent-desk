import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import { describe, it } from "node:test";
import { checkoutTop, commitsAfter, committedIn, linkedMoved, treeOf, treeState } from "../src/project/tree.ts";
import { gitIn, landedRepo, tempHome } from "./helpers.ts";
import { readCheckoutState } from "../src/core/model.ts";
import { LINKED_MAX } from "../src/core/protocol.ts";

describe("how a checkout stands", () => {
  it("changes its digest with an edit, a new untracked file and a commit, and a named worktree's tip with its commit, with nothing else", () => {
    const { main, wt } = landedRepo();
    const at = () => treeState(main);
    const first = at();
    assert.equal(at().digest, first.digest, "read twice, unchanged");
    assert.equal(first.branch, "main");
    assert.match(first.tip ?? "", /^[0-9a-f]{40}$/);
    fs.writeFileSync(path.join(main, "a.txt"), "first\nmore\n");
    const edited = at();
    assert.notEqual(edited.digest, first.digest);
    assert.equal(edited.lines, 1);
    fs.writeFileSync(path.join(main, "new.txt"), "x\n");
    const added = at();
    assert.notEqual(added.digest, edited.digest);
    gitIn(main, "add", "a.txt", "new.txt");
    gitIn(main, "commit", "-qm", "both");
    const committed = at();
    assert.equal(committed.lines, 0);
    assert.notEqual(committed.tip, first.tip);
    assert.equal(commitsAfter(main, first.tip ?? ""), 1);
    fs.writeFileSync(path.join(wt.moved, "agent.txt"), "y\n");
    assert.equal(at().digest, committed.digest, "an agent's edit not committed in its own worktree is not this checkout's");
    const byFolder = treeState(main, { folders: [wt.moved], branches: [] });
    const byBranch = treeState(main, { folders: [], branches: ["agent/moved"] });
    assert.equal(byFolder.digest, committed.digest, "the checkout's digest leaves linked worktrees out");
    assert.deepEqual(byFolder.linked, byBranch.linked, "a worktree named by its folder or its branch");
    assert.deepEqual(byFolder.linked, { [wt.moved]: gitIn(wt.moved, "rev-parse", "HEAD").trim() }, "its tip by its folder");
    assert.equal(committed.linked, undefined, "none named, none read");
    gitIn(wt.moved, "add", "agent.txt");
    gitIn(wt.moved, "commit", "-qm", "agent");
    assert.equal(at().digest, committed.digest, "another session's agent's commit in its worktree is not this checkout's");
    assert.notDeepEqual(treeState(main, { folders: [wt.moved], branches: [] }).linked, byFolder.linked, "the commit of an agent it names is");
    const now = at();
    fs.writeFileSync(path.join(tempHome(), "elsewhere.txt"), "z\n");
    assert.deepEqual(treeOf(path.join(main, ".claude")), now, "read from a subfolder, the same checkout; a write outside it changes nothing");
  });

  it("reads a named worktree's commit as the turn's, and not one made from the checkout, removed, or renamed", () => {
    const { main, wt } = landedRepo();
    const mine = { folders: [wt.picked], branches: ["agent/partly"] };
    const since = new Date().toISOString();
    const start = treeState(main, mine);
    const tipOf = (dir: string) => gitIn(dir, "rev-parse", "HEAD").trim();
    assert.deepEqual(start.linked, { [wt.partly]: tipOf(wt.partly), [wt.picked]: tipOf(wt.picked) });
    // An agent launched with a worktree of its own, made from the checkout and not committed to yet.
    const fresh = path.join(main, ".claude", "worktrees", "fresh");
    gitIn(main, "worktree", "add", "-q", "-b", "agent/fresh", fresh);
    const launched = treeState(main, { ...mine, folders: [...mine.folders, fresh] });
    assert.equal(launched.digest, start.digest);
    assert.equal(linkedMoved(start, launched, since), false, "a worktree made from the checkout's tip");
    // A merged agent's worktree removed, and a branch renamed so that it is named no more.
    gitIn(main, "worktree", "remove", wt.picked);
    gitIn(wt.partly, "branch", "-m", "agent/partly", "agent/partly-renamed");
    const tidied = treeState(main, { ...mine, folders: [...mine.folders, fresh] });
    assert.deepEqual(tidied.linked, { [fresh]: tipOf(fresh) });
    assert.equal(linkedMoved(start, tidied, since), false, "worktrees no longer named moved nothing");
    // A commit in a worktree named at both ends, and in one made during the turn.
    gitIn(wt.partly, "commit", "-q", "--allow-empty", "-m", "agent's work");
    assert.equal(linkedMoved(start, treeState(main, { folders: [], branches: ["agent/partly-renamed"] }), since), true, "a named worktree's tip moved");
    gitIn(fresh, "commit", "-q", "--allow-empty", "-m", "fresh work");
    assert.equal(linkedMoved(start, treeState(main, { folders: [fresh], branches: [] }), since), true, "a new worktree past the checkout's tip");
  });

  it("reads a worktree made during the turn from another branch as changed only once a commit is made in it", () => {
    const { main } = landedRepo();
    const since = new Date().toISOString();
    const start = treeState(main);
    // An agent's `git worktree add ../wt <branch>` from a session on main: its tip is not the checkout's, yet nothing was committed.
    const other = path.join(main, ".claude", "worktrees", "other");
    gitIn(main, "worktree", "add", "-q", "-b", "agent/other", other, "agent/partly");
    const existing = path.join(main, ".claude", "worktrees", "existing");
    gitIn(main, "branch", "card/existing", "agent/moved");
    gitIn(main, "branch", "card/next", "agent/partly");
    gitIn(main, "worktree", "add", "-q", existing, "card/existing");
    const made = treeState(main, { folders: [other, existing], branches: [] });
    assert.notEqual(made.linked?.[other], start.tip, "made from another branch");
    assert.equal(linkedMoved(start, made, since), false, "a worktree made from another branch, or on an existing one, with no commit");
    gitIn(existing, "checkout", "-q", "card/next");
    assert.equal(linkedMoved(start, treeState(main, { folders: [existing], branches: [] }), since), false, "nor once it checks out another branch");
    gitIn(other, "commit", "-q", "--allow-empty", "-m", "the agent's work");
    assert.equal(linkedMoved(start, treeState(main, { folders: [other, existing], branches: [] }), since), true, "a commit made in it");
  });

  it("reads a worktree first named this turn by its own HEAD reflog since the turn started, and by its tip without one", () => {
    const { main, wt } = landedRepo();
    const start = treeState(main);
    const named = (folder: string) => treeState(main, { folders: [folder], branches: [] });
    const at = (ms: number) => new Date(ms).toISOString();
    const commitAt = (dir: string, ms: number) =>
      execFileSync("git", ["-C", dir, "commit", "-q", "--allow-empty", "-m", "work"], { env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_COMMITTER_DATE: `@${Math.floor(ms / 1000)} +0000` } });
    // An old worktree its agent names first this turn: its commits of earlier turns are not this turn's.
    const turn = Date.now() + 60_000;
    assert.equal(linkedMoved(start, named(wt.moved), at(turn)), false, "commits made in it before the turn started");
    commitAt(wt.moved, turn + 1_000);
    assert.equal(linkedMoved(start, named(wt.moved), at(turn)), true, "a commit made in it this turn");
    // A worktree on a branch whose commits were made in the main checkout, at its tip, keeping no HEAD reflog of its own.
    gitIn(main, "checkout", "-q", "-b", "card/landed");
    gitIn(main, "commit", "-q", "--allow-empty", "-m", "made in the main checkout");
    gitIn(main, "checkout", "-q", "main");
    gitIn(main, "merge", "-q", "--ff-only", "card/landed");
    const landed = treeState(main);
    const bare = path.join(main, ".claude", "worktrees", "bare");
    gitIn(main, "worktree", "add", "-q", bare, "card/landed");
    fs.rmSync(path.join(main, ".git", "worktrees", "bare", "logs", "HEAD"));
    assert.equal(linkedMoved(landed, named(bare), at(Date.now() - 60_000)), false, "no reflog of its own: its tip, the checkout's, tells; not its branch's commits");
    // Each way git records a commit made in a worktree, and what is none.
    const reflog = path.join(main, ".git", "worktrees", "bare", "logs", "HEAD");
    const id = "a".repeat(40);
    const made = (subject: string) => {
      fs.writeFileSync(reflog, `${id} ${id} t <t@t> ${Math.floor(Date.now() / 1000)} +0100\t${subject}\n`);
      return committedIn(bare, at(Date.now() - 60_000));
    };
    // As git 2.4x writes them: a pull's subject carries its arguments as typed (pull.rebase=true picks with none).
    for (const subject of ["commit: x", "commit (amend): x", "am: x", "rebase (continue): x", "rebase -i (pick): x", "pull --rebase (pick): x", "pull -q --rebase (pick): x", "pull -q (pick): c", "pull (pick): c", "cherry-pick: x", "merge card/x: Merge made by the 'ort' strategy.", "pull -q --no-edit: Merge made by the 'ort' strategy.", "pull: Merge made by the 'ort' strategy.", "commit: bump the timeout to 2 +0000"])
      assert.equal(made(subject), true, subject);
    for (const subject of ["checkout: moving from main to card/x", "reset: moving to HEAD~1", "merge card/x: Fast-forward", "pull: Fast-forward", "pull -q --rebase (start): checkout abc", "pull -q (finish): returning to refs/heads/main", "rebase -i (finish): returning to refs/heads/main"]) assert.equal(made(subject), false, subject);
    fs.writeFileSync(reflog, "not a reflog line\n");
    assert.throws(() => committedIn(bare, at(Date.now())), /logs\/HEAD:1 is not a reflog line git writes/);
    // A worktree removed by hand inside the main checkout, which committed this turn: its folder's reflog is none, not the main one's.
    gitIn(main, "commit", "-q", "--allow-empty", "-m", "made in the main checkout this turn");
    fs.rmSync(path.join(bare, ".git"));
    assert.equal(committedIn(bare, at(Date.now() - 60_000)), undefined, "its folder left, with no .git");
    fs.rmSync(bare, { recursive: true });
    assert.equal(committedIn(bare, at(Date.now() - 60_000)), undefined, "its folder gone");
  });

  it("reads back a state's worktree tips as stored, and refuses a relative folder, a tip that is no commit id, or too many", () => {
    const { main, wt } = landedRepo();
    const state = treeState(main, { folders: [wt.picked, wt.moved], branches: [] });
    assert.deepEqual(readCheckoutState(JSON.parse(JSON.stringify(state)), "tree"), state);
    const tip = state.tip ?? assert.fail("a tip");
    const read = (linked: object) => () => readCheckoutState({ ...state, linked }, "tree");
    assert.throws(read({ "shop/wt": tip }), /tree\.linked: expected absolute folders/);
    assert.throws(read({ [wt.picked]: "main" }), /expected a commit id/);
    assert.throws(read(Object.fromEntries(Array.from({ length: LINKED_MAX + 1 }, (_, i) => [`/wt/${i}`, tip]))), new RegExp(`more than ${LINKED_MAX}`));
  });

  it("says no checkout outside one, and no ancestor for a commit the head does not reach", () => {
    assert.equal(checkoutTop(tempHome()), undefined);
    assert.equal(treeOf(tempHome()), undefined);
    const { main } = landedRepo();
    const other = gitIn(main, "rev-parse", "agent/partly").trim();
    assert.equal(commitsAfter(main, other), undefined);
    assert.equal(commitsAfter(main, "0".repeat(40)), undefined);
  });

  it("reads a repository with no commit yet", () => {
    const dir = fs.realpathSync(tempHome());
    gitIn(dir, "init", "-q", "-b", "main");
    fs.writeFileSync(path.join(dir, "a.txt"), "a\n");
    const state = treeState(dir);
    assert.equal(state.tip, undefined);
    assert.equal(state.branch, "main");
  });
});
