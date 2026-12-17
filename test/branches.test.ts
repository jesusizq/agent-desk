// Where each agent's branch stands: git read without writing, joined to the session's agents, and
// worded for the session.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { sessionBranches } from "../src/core/branches.ts";
import type { Agent, ProjectScan, Session } from "../src/core/model.ts";
import { branchLine, fitText, statusLines } from "../src/core/status.ts";
import { deskHelper, runsLoadGate } from "../src/project/busy.ts";
import { branchRef, GitError } from "../src/project/git.ts";
import { refreshScan, sessionStatus } from "../src/project/refresh.ts";
import { scanProject } from "../src/project/scan.ts";
import { isCode } from "../src/store/fsx.ts";
import { Store } from "../src/store/store.ts";
import { procInfo } from "../src/core/proc.ts";
import { gitIn, landedRepo, tempHome, testStore } from "./helpers.ts";

const ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = (dir: string, ...args: string[]) => execFileSync("git", ["-C", dir, ...args], { env: ENV }).toString();
const commit = (dir: string, file: string, message: string) => {
  fs.writeFileSync(path.join(dir, file), `${message}\n`);
  git(dir, "add", file);
  git(dir, "commit", "-qm", message);
};

/** shop (main) with worktrees: ahead 2 and behind 1 (and dirty), merged, detached. */
function repo() {
  const root = fs.realpathSync(tempHome());
  const main = path.join(root, "shop");
  fs.mkdirSync(main);
  git(main, "init", "-q", "-b", "main");
  commit(main, "a.txt", "first");
  const wip = path.join(main, ".claude", "worktrees", "wip");
  const done = path.join(root, "shop-done");
  const loose = path.join(root, "shop-loose");
  git(main, "worktree", "add", "-q", "-b", "agent/wip", wip);
  git(main, "worktree", "add", "-q", "-b", "agent/done", done);
  commit(wip, "b.txt", "wip one");
  commit(wip, "c.txt", "Wip two, the last");
  commit(main, "d.txt", "main moves on");
  git(main, "worktree", "add", "-q", "--detach", loose, "HEAD~1");
  fs.writeFileSync(path.join(wip, "b.txt"), "changed\n");
  fs.writeFileSync(path.join(wip, "new.txt"), "untracked\n");
  return { root, main, wip, done, loose };
}

const NOW = new Date().toISOString();
const sessionIn = (dir: string): Session => ({ id: "s9", provider: "Test", project: { name: "shop", dir, worktree: dir }, state: "working", startedAt: NOW, updatedAt: NOW });
/** The agents a session shows are those its records hold (shownUnder, with no session of its process ended). */
const held = (a: Agent) => a.sessionId;

describe("git state of a project's checkouts", () => {
  it("reads branch, commits ahead and behind, uncommitted files, last commit, detached heads and merged ones", async () => {
    const { main, wip, done, loose } = repo();
    const scan = await scanProject(main, undefined, new Date(), { sizes: false });
    const by = new Map(scan.worktrees.map((w) => [w.path, w]));
    assert.equal(scan.baseBranch, "main");
    assert.deepEqual(pick(by.get(main)), { branch: "main", main: true, dirty: 0, noUpstream: true, subject: "main moves on" });
    assert.deepEqual(pick(by.get(wip)), { branch: "agent/wip", main: false, merged: false, ahead: 2, behind: 1, dirty: 2, noUpstream: true, subject: "Wip two, the last" });
    assert.deepEqual(pick(by.get(done)), { branch: "agent/done", main: false, merged: true, ahead: 0, behind: 1, dirty: 0, noUpstream: true, subject: "first" });
    assert.deepEqual(pick(by.get(loose)), { main: false, merged: true, ahead: 0, behind: 1, dirty: 0, subject: "first" });
    assert.ok(scan.worktrees.every((w) => w.bytes === undefined), "without sizes, nothing is walked");
    assert.ok(Math.abs(Date.parse(by.get(wip)?.committedAt ?? "") - Date.now()) < 120_000, "the commit time is the commit's");
  });

  it("writes nothing in the repository: no index refresh, no lock", async () => {
    const { main, wip } = repo();
    // A file touched but not changed leaves the index stale: a plain `git status` would rewrite it.
    const later = new Date(Date.now() + 5_000);
    fs.utimesSync(path.join(main, "a.txt"), later, later);
    const index = path.join(main, ".git", "index");
    const before = fs.statSync(index).mtimeMs;
    const listing = (dir: string) => fs.readdirSync(dir, { recursive: true }).map(String).sort();
    const gitFiles = listing(path.join(main, ".git"));
    await scanProject(main, undefined, new Date(), { sizes: false, branches: ["agent/gone"] });
    assert.equal(fs.statSync(index).mtimeMs, before, "the index was not refreshed");
    assert.deepEqual(listing(path.join(main, ".git")), gitFiles, "no file was added or removed under .git");
    assert.equal(git(wip, "status", "--porcelain").includes("new.txt"), true, "the checkout itself is as it was");
  });

  it("looks up the branches agents named that no checkout has: existing, missing, and names git must not take", async () => {
    const { main } = repo();
    git(main, "branch", "agent/parked", "HEAD~1");
    const scan = await scanProject(main, undefined, new Date(), { sizes: false, branches: ["agent/parked", "agent/never", "agent/wip", "--output=/tmp/x", "a..b"] });
    const by = new Map((scan.branches ?? []).map((b) => [b.name, b]));
    assert.deepEqual([by.get("agent/parked")?.exists, by.get("agent/parked")?.merged, by.get("agent/parked")?.behind], [true, true, 1]);
    assert.deepEqual(by.get("agent/never"), { name: "agent/never", exists: false });
    assert.equal(by.has("agent/wip"), false, "a branch checked out is read with its checkout");
    for (const bad of ["--output=/tmp/x", "a..b"]) {
      assert.equal(by.get(bad)?.exists, false);
      assert.match(by.get(bad)?.error ?? "", /not a branch name git takes/);
    }
    assert.equal(branchRef("feature/x"), "refs/heads/feature/x");
    assert.equal(branchRef("-x"), undefined);
  });

  it("counts a branch landed by cherry-pick as merged, and only the commits not picked as ahead", async () => {
    const { main, wt } = landedRepo();
    const scan = await scanProject(main, undefined, new Date(), { sizes: false, branches: ["agent/parked"] });
    const by = new Map(scan.worktrees.map((w) => [w.branch, w]));
    const state = (b: string) => {
      const w = by.get(b);
      return [w?.merged, w?.cherryPicked, w?.ahead, w?.behind];
    };
    assert.deepEqual(state("agent/merged"), [true, undefined, 0, 7], "merged by a merge: an ancestor");
    assert.deepEqual(state("agent/picked"), [true, true, 0, 8], "both commits landed as copies");
    assert.deepEqual(state("agent/partly"), [false, undefined, 1, 8], "the commit not picked is still ahead");
    assert.deepEqual(state("agent/dirty"), [true, true, 0, 8]);
    // A branch no checkout has is read the same way.
    gitIn(main, "branch", "agent/parked", "agent/picked");
    const again = await scanProject(main, undefined, new Date(), { sizes: false, branches: ["agent/parked"] });
    const parked = again.branches?.find((b) => b.name === "agent/parked");
    assert.deepEqual([parked?.exists, parked?.merged, parked?.cherryPicked, parked?.ahead], [true, true, true, 0]);
    const row = (w: string) => sessionBranches(sessionIn(main), [{ sessionId: "s9", name: "a", worktree: w, state: "done", after: [], startedAt: NOW, updatedAt: NOW }], again, held)?.rows[1];
    const line = (w: string) => {
      const r = row(w);
      assert.ok(r);
      return branchLine(r, main, new Date());
    };
    assert.match(line(wt.picked), / · 0 ahead, 8 behind, landed by cherry-pick · clean · /);
    assert.match(line(wt.merged), / · 0 ahead, 7 behind, merged · clean · /);
    assert.match(line(wt.partly), / · 1 ahead, 8 behind · clean · /);
  });

  it("compares each checkout against one head of the main branch, even when it moves during the scan", async () => {
    const { main } = landedRepo();
    const picked = gitIn(main, "rev-parse", "agent/picked").trim();
    // main merges agent/picked between the commands that count where it stands (after the first).
    const merge = gitIn(main, "commit-tree", "main^{tree}", "-p", "main", "-p", "agent/picked", "-m", "Merge agent/picked").trim();
    const bin = path.join(tempHome(), "bin");
    fs.mkdirSync(bin);
    const moved = path.join(bin, "moved");
    const real = execFileSync("sh", ["-c", "command -v git"]).toString().trim();
    fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh\ncase " $* " in *" --cherry-pick "*"${picked}"*) [ -e "${moved}" ] || { "${real}" -C "${main}" update-ref refs/heads/main ${merge} && : > "${moved}"; };; esac\nexec "${real}" "$@"\n`, { mode: 0o755 });
    const saved = process.env.PATH;
    process.env.PATH = `${bin}:${saved}`;
    let scan;
    try {
      scan = await scanProject(main, undefined, new Date(), { sizes: false });
    } finally {
      process.env.PATH = saved;
    }
    assert.ok(fs.existsSync(moved), "main moved during the scan");
    const w = scan.worktrees.find((x) => x.branch === "agent/picked");
    assert.deepEqual([w?.merged, w?.cherryPicked, w?.ahead, w?.behind], [true, true, 0, 8], "as main stood when listed: its two commits landed as copies");
  });

  it("takes neither an empty commit, which matches any other empty one, nor a merge as landed by cherry-pick", async () => {
    const { main } = landedRepo();
    gitIn(main, "commit", "-q", "--allow-empty", "-m", "an empty one on main");
    gitIn(main, "branch", "agent/empty", "main~1");
    gitIn(main, "branch", "agent/mixed", "agent/picked");
    gitIn(main, "branch", "agent/merges", "main~2");
    gitIn(main, "branch", "agent/pickmerge", "agent/picked");
    // Another agent's branch, itself picked into main, merged in: every commit but the merge landed.
    const made: [string, string[]][] = [["agent/empty", []], ["agent/mixed", []], ["agent/merges", ["merge", "-q", "--no-ff", "-m", "Merge main~1", "main~1"]], ["agent/pickmerge", ["merge", "-q", "--no-ff", "-m", "Merge agent/dirty", "agent/dirty"]]];
    for (const [branch, args] of made) {
      const at = path.join(main, ".claude", "worktrees", branch.replace("/", "-"));
      gitIn(main, "worktree", "add", "-q", at, branch);
      if (args.length) gitIn(at, ...args);
      else gitIn(at, "commit", "-q", "--allow-empty", "-m", `an empty one on ${branch}`);
    }
    const scan = await scanProject(main, undefined, new Date(), { sizes: false });
    const state = (b: string) => {
      const w = scan.worktrees.find((x) => x.branch === b);
      return [w?.merged, w?.cherryPicked, w?.ahead];
    };
    assert.deepEqual(state("agent/empty"), [false, undefined, 1], "its empty commit could be anything's");
    assert.deepEqual(state("agent/mixed"), [false, undefined, 1], "picked commits and an empty one: the empty one is still ahead");
    assert.deepEqual(state("agent/merges"), [false, undefined, 1], "only a merge of its own: nothing was cherry-picked");
    assert.deepEqual(state("agent/pickmerge"), [false, undefined, 1], "picked commits and a merge of its own: the merge may hold a resolution the base lacks");
    assert.deepEqual(state("agent/picked"), [true, true, 0], "picked commits alone still landed");
  });

  it("tells how many commits each checkout has not pushed to its upstream, and when it has none or it is gone", async () => {
    const { root, main, wt } = landedRepo();
    const remote = path.join(root, "remote.git");
    gitIn(root, "init", "-q", "--bare", remote);
    gitIn(main, "remote", "add", "origin", remote);
    let scan = await scanProject(main, undefined, new Date(), { sizes: false });
    const of = (b: string) => {
      const w = scan.worktrees.find((x) => x.branch === b);
      return [w?.upstream, w?.unpushed, w?.noUpstream];
    };
    assert.deepEqual(of("main"), [undefined, undefined, true], "the main branch has no upstream yet");
    const first = sessionBranches(sessionIn(main), [], scan, held)?.rows[0];
    assert.ok(first);
    assert.match(branchLine(first, main, new Date()), / · no upstream · /);
    gitIn(main, "push", "-q", "-u", "origin", "main", "agent/partly");
    gitIn(main, "branch", "-q", "--set-upstream-to=origin/agent/partly", "agent/partly");
    fs.writeFileSync(path.join(main, "n.txt"), "n\n");
    gitIn(main, "add", "n.txt");
    gitIn(main, "commit", "-qm", "local one");
    gitIn(main, "commit", "-q", "--allow-empty", "-m", "local two");
    gitIn(main, "push", "-q", "origin", "--delete", "agent/partly");
    scan = await scanProject(main, undefined, new Date(), { sizes: false });
    assert.deepEqual(of("main"), ["origin/main", 2, undefined]);
    assert.deepEqual(of("agent/partly"), ["origin/agent/partly", undefined, undefined], "its upstream is gone");
    assert.deepEqual(of("agent/picked"), [undefined, undefined, true]);
    const rows = sessionBranches(sessionIn(main), [], scan, held)?.rows ?? [];
    const line = (dir: string) => {
      const r = rows.find((x) => x.path === dir);
      assert.ok(r, dir);
      return branchLine(r, main, new Date());
    };
    assert.match(line(main), / · 2 not pushed to origin\/main · /);
    assert.match(line(wt.partly), / · upstream origin\/agent\/partly gone · /);
    assert.doesNotMatch(line(wt.dirty), /upstream|pushed/, "an agent's branch without an upstream says nothing about it");
    gitIn(main, "push", "-q", "origin", "main");
    scan = await scanProject(main, undefined, new Date(), { sizes: false });
    assert.deepEqual(of("main"), ["origin/main", 0, undefined]);
    const pushed = sessionBranches(sessionIn(main), [], scan, held)?.rows[0];
    assert.ok(pushed);
    assert.doesNotMatch(branchLine(pushed, main, new Date()), /pushed|upstream/, "all pushed: nothing to say");
  });

  it("names only the commands a live session started through a shell in each checkout, the deepest one holding their folder", async () => {
    const { main, wip, done, loose } = repo();
    // Left behind by its shell, a process no longer belongs to the session's tree. Ended by its pid: a
    // pattern would also end another run's copy of this test, whose own end would then find none.
    const left = Number(execFileSync("sh", ["-c", "sleep 34 >/dev/null 2>&1 & echo $!"], { cwd: loose, encoding: "utf8" }));
    assert.ok(Number.isInteger(left) && left > 0, `the left-behind sleep's pid, not ${left}`);
    // This test's process stands for the session: what it starts through a shell is its work.
    const started = [
      spawn("sh", ["-c", "sleep 30 & wait"], { cwd: wip, stdio: "ignore" }),
      spawn("sh", ["-c", "sleep 31 & wait"], { cwd: main, stdio: "ignore" }),
      // A tool server the provider runs for itself is its direct child, not started through a shell.
      spawn("sleep", ["32"], { cwd: loose, stdio: "ignore" }),
      // A hook's shell runs the desk's own adapter: neither it nor what it starts is work.
      spawn("sh", ["-c", "sleep 33 & wait; false && agent-desk-claude hook"], { cwd: done, stdio: "ignore" }),
    ];
    try {
      await new Promise((r) => setTimeout(r, 300));
      const scan = await scanProject(main, undefined, new Date(), { sizes: false, sessions: [{ pid: process.pid }] });
      const busy = Object.fromEntries(scan.worktrees.map((w) => [path.basename(w.path), w.busy ?? []]));
      assert.deepEqual(busy, { shop: ["sleep"], wip: ["sleep"], "shop-done": [], "shop-loose": [] });
      const none = await scanProject(main, undefined, new Date(), { sizes: false });
      assert.ok(none.worktrees.every((w) => w.busy === undefined), "without a live session nothing is in use");
      const gone = await scanProject(main, undefined, new Date(), { sizes: false, sessions: [{ pid: process.pid, start: "1" }] });
      assert.ok(gone.worktrees.every((w) => w.busy === undefined), "nor for a session whose pid now runs another process");
    } finally {
      for (const child of started) child.kill();
      try {
        process.kill(left);
      } catch (error) {
        if (!isCode(error, "ESRCH")) throw error; // its sleep ends by itself: a run slower than 34 s finds it gone
      }
    }
  });

  it("tells the desk's own helpers from work", () => {
    const desk = path.resolve(import.meta.dirname, "..");
    const helpers = [
      ["sh", "-c", `h="\${AGENT_DESK_HOME:-$HOME/.cache/agent-desk}"; i=$(cat); if [ -n "$j" ]; then printf '%s\\n' "$i" | agent-desk-claude hook; fi; true`],
      ["sh", "-c", `h="x"; if [ -e "$h/.inbox-pending" ]; then exec agent-desk-claude deliver; fi`],
      ["/bin/sh", "-c", "agent-desk-claude wait"],
      ["/usr/bin/node", "--experimental-strip-types", path.join(desk, "bin", "..", "src", "cli", "main.ts"), "scan", "/p"],
      ["/home/u/.local/bin/agent-desk", "status"],
      ["node", path.join(desk, "adapters", "claude-code", "main.ts"), "wait"],
      ["/usr/local/bin/agent-desk-other", "hook"],
      ["sh", "-c", "exec agent-desk-other-tool deliver"],
    ];
    const work = [
      ["bash", "-c", "cd agent-desk && npm test"],
      ["bash", "-c", "npm test -- --grep agent-desk-claude"],
      ["node", "/home/u/other/src/cli/main.ts"],
      ["node", path.join(desk, "test", "page.test.ts")],
      ["vexp-core", "mcp"],
      ["agent-desktop"],
      ["sh", "-c", "agent-desk-"],
      [],
    ];
    for (const args of helpers) assert.equal(deskHelper(args), true, args.join(" "));
    for (const args of work) assert.equal(deskHelper(args), false, args.join(" "));
  });

  it("reads a command line for the desk's helpers as a shell reads it: through option clusters, assignments and wrappers, never into quoted text", () => {
    const helpers = [
      ["bash", "-lc", "agent-desk-claude hook"],
      ["bash", "-eo", "pipefail", "-c", "agent-desk-claude hook"],
      ["sh", "-c", "AGENT_DESK_HOME=/tmp/d agent-desk-claude hook"],
      ["sh", "-c", "cd /tmp && nohup agent-desk-claude wait"],
      ["timeout", "600", "agent-desk-claude", "wait"],
    ];
    const work = [
      ["bash", "-c", "echo 'done; agent-desk-claude hook'"],
      ["bash", "-c", `git commit -m "Fix the hook (agent-desk-claude)"`],
      ["sh", "-c", "cat <<'EOF'\nx; agent-desk-claude hook\nEOF"],
    ];
    for (const args of helpers) assert.equal(deskHelper(args), true, args.join(" "));
    for (const args of work) assert.equal(deskHelper(args), false, args.join(" "));
    assert.equal(deskHelper(["agent-desk", "result", "x".repeat(1_000_001)]), true, "a desk command whose line is too long to read");
  });

  it("tells every command the package installs as the desk's own, run alone or from a hook's shell", () => {
    const pkg: unknown = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "package.json"), "utf8"));
    assert.ok(typeof pkg === "object" && pkg !== null && "bin" in pkg && typeof pkg.bin === "object" && pkg.bin !== null, "package.json has a bin map");
    const commands = Object.keys(pkg.bin);
    assert.ok(commands.length > 1, `the CLI and an adapter, not ${commands.join(", ")}`);
    for (const command of commands) {
      assert.equal(deskHelper([`/usr/bin/${command}`, "x"]), true, command);
      assert.equal(deskHelper(["sh", "-c", `${command} x; true`]), true, `sh -c ${command}`);
    }
  });

  it("tells a process running the load gate, by the script's name, from one that only names it", () => {
    const gate = [
      ["/bin/bash", "/home/u/.claude/skills/orchestration/scripts/load-gate.sh", "--max", "8"],
      ["/home/u/bin/load-gate.sh"],
      ["sh", "load-gate.sh"],
      ["bash", "-x", "./scripts/load-gate.sh"],
      ["bash", "-o", "pipefail", "./scripts/load-gate.sh"],
      ["bash", "-eo", "pipefail", "-x", "--", "scripts/load-gate.sh", "--max", "8"],
      ["zsh", "-o", "errexit", "-C", "load-gate.sh"],
    ];
    // Options outside the forms every shell reads alike (zsh's +O is a flag, dash has no --rcfile, ksh documents a lone - only
    // as the first word), and shells not read: not known to wait, so their work is shown.
    const unread = [
      ["bash", "-eo", "pipefail", "+O", "extglob", "load-gate.sh"],
      ["bash", "--rcfile", "/home/u/.bashrc", "--norc", "load-gate.sh"],
      ["bash", "--init-file", "x", "--", "scripts/load-gate.sh", "--max", "8"],
      ["bash", "-", "load-gate.sh"],
      ["sh", "-e", "-", "./load-gate.sh", "--max", "8"],
      ["bash", "--rcfile=/home/u/.bashrc", "load-gate.sh"],
      ["fish", "load-gate.sh"],
    ];
    const other = [
      ["bash", "-c", "load-gate.sh && npm test"],
      ["bash", "-c", "cat ./scripts/load-gate.sh"],
      ["bash", "-c", "git diff -- scripts/load-gate.sh"],
      ["bash", "-c", "load-gate.sh"],
      ["bash", "-ec", "scripts/load-gate.sh"],
      ["bash", "-o", "pipefail", "-c", "./scripts/load-gate.sh"],
      ["sh", "-xc", "load-gate.sh", "load-gate.sh"],
      ["bash", "-s", "load-gate.sh"],
      ["fish", "--command", "load-gate.sh"],
      ["bash", "-o", "load-gate.sh"],
      ["bash", "--rcfile", "load-gate.sh"],
      ["bash", "-", "run.sh", "load-gate.sh"],
      ["bash", "--", "run.sh", "load-gate.sh"],
      ["env", "load-gate.sh"],
      ["cat", "load-gate.sh"],
      ["vim", "/home/u/bin/load-gate.sh"],
      ["sh", "load-gate.sh.bak"],
      ["node", "load-gate.sh"],
      ["npm", "test"],
      [],
    ];
    for (const args of gate) assert.equal(runsLoadGate(args), true, args.join(" "));
    for (const args of other) assert.equal(runsLoadGate(args), false, args.join(" "));
    for (const args of unread) assert.equal(runsLoadGate(args), false, args.join(" "));
  });

  it("stops a git command that does not answer, saying which and where, and goes on with the other checkouts", async () => {
    const { main } = repo();
    // A git that hangs on `status`, as one stuck on a lock or a slow hook would.
    const bin = path.join(tempHome(), "bin");
    fs.mkdirSync(bin);
    const real = execFileSync("sh", ["-c", "command -v git"]).toString().trim();
    fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh\ncase " $* " in *" status "*) exec sleep 30;; esac\nexec "${real}" "$@"\n`, { mode: 0o755 });
    const saved = process.env.PATH;
    process.env.PATH = `${bin}:${saved}`;
    try {
      const started = Date.now();
      const scan = await scanProject(main, undefined, new Date(), { sizes: false, timeoutMs: 300 });
      assert.ok(Date.now() - started < 10_000, "each command is stopped at its timeout");
      for (const w of scan.worktrees) {
        assert.match(w.error ?? "", /git status --porcelain=v1 -z --untracked-files=normal.* in .* did not finish within 0\.3 s/);
        assert.equal(w.subject !== undefined, true, "what was read before the timeout is kept");
      }
      assert.equal(scan.problems.length, scan.worktrees.length, "every failure is reported");
    } finally {
      process.env.PATH = saved;
    }
  });

  it("says once that the upstreams could not be read, and keeps where each checkout stands", async () => {
    const { main, wip, done } = repo();
    const bin = path.join(tempHome(), "bin");
    fs.mkdirSync(bin);
    const real = execFileSync("sh", ["-c", "command -v git"]).toString().trim();
    fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh\ncase " $* " in *" for-each-ref "*) echo "fatal: broken refs" >&2; exit 128;; esac\nexec "${real}" "$@"\n`, { mode: 0o755 });
    const saved = process.env.PATH;
    process.env.PATH = `${bin}:${saved}`;
    try {
      const scan = await scanProject(main, undefined, new Date(), { sizes: false });
      const by = new Map(scan.worktrees.map((w) => [w.path, w]));
      assert.deepEqual(pick(by.get(wip)), { branch: "agent/wip", main: false, merged: false, ahead: 2, behind: 1, dirty: 2, subject: "Wip two, the last" }, "its head state kept, nothing said of its upstream");
      assert.deepEqual(pick(by.get(done)), { branch: "agent/done", main: false, merged: true, ahead: 0, behind: 1, dirty: 0, subject: "first" });
      assert.ok(scan.worktrees.every((w) => w.error === undefined));
      assert.equal(scan.problems.length, 1, scan.problems.join("\n"));
      assert.match(scan.problems[0] ?? "", /upstreams were not read.*for-each-ref.*fatal: broken refs/);
    } finally {
      process.env.PATH = saved;
    }
  });

  it("fails loudly on a folder that is not a repository", async () => {
    const dir = tempHome();
    await assert.rejects(scanProject(dir, undefined, new Date(), { sizes: false }), (error: unknown) => error instanceof GitError && /git worktree list --porcelain in .* failed \(exit 128\)/.test(error.message));
  });

  it("keeps known sizes when it does not walk, and stores the scan once, the agents' branches looked up", async () => {
    const { main } = repo();
    const store = new Store(tempHome());
    store.upsertSession({ id: "s1", provider: "Test", project: { name: "shop", dir: main } });
    store.upsertAgent("s1", "parked", { branch: "agent/never", state: "working" });
    const problems: string[] = [];
    const full = await refreshScan(store, main, { sizes: true, whenBusy: "skip" }, problems);
    assert.ok(full?.stored);
    const sized = full.scan.worktrees.find((w) => w.main);
    assert.ok(sized?.bytes !== undefined && sized.sizedAt !== undefined);
    const quick = await refreshScan(store, main, { sizes: false, whenBusy: "skip" }, problems);
    assert.equal(quick?.scan.worktrees.find((w) => w.main)?.bytes, sized.bytes, "the size measured before is kept");
    assert.deepEqual(quick?.scan.branches, [{ name: "agent/never", exists: false }]);
    assert.deepEqual(problems, []);
    // While another scan runs: `skip` reads nothing, `read` reads without storing.
    const release = store.claimScan(full.scan.id);
    try {
      assert.equal(await refreshScan(store, main, { sizes: false, whenBusy: "skip" }, problems), undefined);
      const read = await refreshScan(store, main, { sizes: false, whenBusy: "read" }, problems);
      assert.equal(read?.stored, false);
    } finally {
      release?.();
    }
  });
});

describe("a session's branches", () => {
  const at = (min: number) => new Date(Date.parse("2026-11-10T10:00:00.000Z") + min * 60_000).toISOString();
  const session: Session = { id: "s1", provider: "Test", project: { name: "shop", dir: "/p/shop" }, state: "working", startedAt: at(0), updatedAt: at(0) };
  const agent = (name: string, more: Partial<Agent>): Agent => ({ sessionId: "s1", name, state: "working", after: [], startedAt: at(1), updatedAt: at(1), ...more });
  const scan: ProjectScan = {
    id: "shop-1",
    name: "shop",
    dir: "/p/shop",
    baseBranch: "main",
    worktrees: [
      { path: "/p/shop", branch: "main", head: "aaa", main: true, dirty: 0, subject: "Base", committedAt: at(-60) },
      { path: "/p/shop/.claude/worktrees/one", branch: "agent/one", head: "bbb", main: false, merged: false, ahead: 2, behind: 1, dirty: 3, subject: "One", committedAt: at(5), busy: ["vitest"] },
      { path: "/p/shop/.claude/worktrees/two", branch: "agent/two", head: "ccc", main: false, merged: true, ahead: 0, behind: 4, dirty: 0, subject: "Two", committedAt: at(-30) },
      { path: "/p/shop-old", branch: "old", head: "ddd", main: false, merged: true, ahead: 0, behind: 9, dirty: 0, subject: "Old", committedAt: at(-900) },
      { path: "/p/shop-open", branch: "open", head: "eee", main: false, merged: false, ahead: 1, behind: 0, dirty: 0, subject: "Open", committedAt: at(-90) },
    ],
    branches: [{ name: "agent/parked", exists: false }],
    totalBytes: 0,
    dayStart: { day: "2026-11-10", bytes: 0 },
    measuredAt: at(10),
    problems: [],
  };

  it("lists the main checkout, each agent's checkout (by its folder, else its branch) or branch, then the other checkouts, counting the merged idle ones", () => {
    const agents = [
      agent("one", { worktree: "/p/shop/.claude/worktrees/one/src", startedAt: at(2) }),
      agent("two", { branch: "agent/two", state: "done", startedAt: at(1) }),
      agent("parked", { branch: "agent/parked", startedAt: at(3) }),
      agent("fresh", { branch: "agent/fresh", startedAt: at(4), updatedAt: at(11) }),
      // Integrated and deleted: history, not a problem.
      agent("merged-away", { branch: "agent/merged-away", state: "done", startedAt: at(1) }),
      agent("removed", { worktree: "/p/shop/.claude/worktrees/removed", state: "failed", startedAt: at(1) }),
      agent("plain", { startedAt: at(5) }),
      { ...agent("other", { branch: "agent/one" }), sessionId: "s2" },
    ];
    const b = sessionBranches(session, agents, scan, held);
    assert.ok(b);
    assert.deepEqual(
      b.rows.map((r) => [r.agent?.name ?? "-", r.branch, r.status]),
      [["-", "main", "found"], ["two", "agent/two", "found"], ["one", "agent/one", "found"], ["parked", "agent/parked", "missing"], ["fresh", "agent/fresh", "unread"], ["-", "open", "found"]],
    );
    assert.equal(b.rows[0]?.session, true, "the session works in the main checkout");
    assert.equal(b.hidden, 1, "the old merged, clean, idle checkout is counted, not shown");
    assert.equal(b.gone, 2, "finished agents whose branch or checkout is gone are counted, not shown; an open one's missing branch is");
    assert.equal(b.checkedAt, scan.measuredAt);
    assert.equal(sessionBranches(session, agents, undefined, held), undefined);
  });

  it("words them for the session, cut to a bound at a line's end", () => {
    const now = new Date(at(15));
    const b = sessionBranches(session, [agent("one", { worktree: "/p/shop/.claude/worktrees/one", goal: "First" }), agent("old", { branch: "agent/old-one", state: "done" })], scan, held);
    const lines = statusLines({ session, branches: b, agents: [agent("one", { goal: "First", state: "blocked" })], questions: [], services: [], reviews: [], now });
    assert.equal(lines[0], "Branches (git read 5 min ago; compared with main):");
    assert.equal(lines[2], "- agent one (working) · agent/one · .claude/worktrees/one · 2 ahead, 1 behind · 3 changed files · last «One» 10 min ago · in use: vitest");
    assert.ok(lines.includes("Agents not finished:"));
    assert.ok(lines.includes("  (1 finished agent's branch is gone, integrated or deleted; not listed)"));
    assert.ok(!lines.some((l) => l.includes("agent/old-one")));
    const many = Array.from({ length: 100 }, (_, i) => `line ${i} ${"x".repeat(50)}`);
    const cut = fitText(many, 1000, "… (cut)");
    assert.ok(cut.length <= 1000);
    assert.ok(cut.endsWith("\n… (cut)"));
    assert.equal(fitText(["short"], 1000, "… (cut)"), "short");
  });

  it("tells a live session the agents an ended session of its process left running, with their branches, and not the ones over before it", async () => {
    // /clear: a new conversation in the same process, the old one's background agents running on.
    const store = testStore();
    const dir = path.join(fs.realpathSync(tempHome()), "shop");
    fs.mkdirSync(dir);
    gitIn(dir, "init", "-q", "-b", "main");
    gitIn(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "first");
    gitIn(dir, "branch", "agent/busy");
    const proc = { pid: process.pid, start: procInfo(process.pid)?.start ?? "", ancestors: [] };
    const project = { name: "shop", dir };
    store.upsertSession({ id: "old", provider: "Test", project, process: proc });
    store.upsertAgent("old", "early", { state: "done", goal: "Over before" });
    store.upsertAgent("old", "busy", { state: "working", goal: "Still running", branch: "agent/busy" });
    store.updateSession("old", (s) => ({ ...s, state: "ended", endedAt: new Date().toISOString() }));
    // Another that went on in another process (resumed elsewhere) and ended there: its agent runs on in this one.
    store.upsertSession({ id: "moved", provider: "Test", project, process: proc });
    store.addAgent("moved", "far", { state: "working", goal: "Runs here", process: { pid: proc.pid, start: proc.start } });
    store.upsertSession({ id: "moved", provider: "Test", project, process: { pid: 1, start: "elsewhere", ancestors: [] } });
    store.updateSession("moved", (s) => ({ ...s, state: "ended", endedAt: new Date().toISOString() }));
    store.upsertSession({ id: "new", provider: "Test", project, process: proc });
    const status = async (id: string) => {
      const problems: string[] = [];
      const input = await sessionStatus(store, store.getSession(id) as Session, undefined, problems);
      assert.deepEqual(problems, []);
      return { agents: input.agents.map((a) => a.name), rows: input.branches?.rows.flatMap((r) => (r.agent ? [r.agent.name] : [])), lines: statusLines(input) };
    };
    const live = await status("new");
    assert.deepEqual([live.agents.toSorted(), live.rows], [["busy", "far"], ["busy"]]);
    assert.ok(live.lines.some((l) => l.startsWith("- busy (working") && l.includes("Still running")), live.lines.join("\n"));
    assert.deepEqual((await status("old")).agents, ["early"], "the ended session keeps what was over before");
    assert.deepEqual((await status("moved")).agents, [], "the agent it left running in its first process shows under that process's live session");
  });
});

/** The fields a test compares, without times and heads. */
function pick(w: ProjectScan["worktrees"][number] | undefined) {
  if (!w) return undefined;
  const { path: _p, head: _h, committedAt: _c, bytes: _b, sizedAt: _s, busy: _busy, ...rest } = w;
  return rest;
}
