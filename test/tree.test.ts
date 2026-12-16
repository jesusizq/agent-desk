import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { checkoutTop, commitsAfter, treeOf, treeState } from "../src/project/tree.ts";
import { gitIn, landedRepo, tempHome } from "./helpers.ts";

describe("how a checkout stands", () => {
  it("changes its digest with an edit, a new untracked file, a commit and a linked worktree's commit, and with nothing else", () => {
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
    gitIn(wt.moved, "add", "agent.txt");
    gitIn(wt.moved, "commit", "-qm", "agent");
    assert.notEqual(at().digest, committed.digest, "its commit is");
    const now = at();
    fs.writeFileSync(path.join(tempHome(), "elsewhere.txt"), "z\n");
    assert.deepEqual(treeOf(path.join(main, ".claude")), now, "read from a subfolder, the same checkout; a write outside it changes nothing");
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
