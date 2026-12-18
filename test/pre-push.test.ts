// What lets code leave the machine: the record of what passed, the pre-push hook and scripts/push.sh, the real ones,
// in throwaway repositories whose suite is one test and whose remote is a bare repository behind a stand-in for ssh.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { tree } from "./helpers.ts";
import { filesUnder } from "./sources.ts";
import { tempDir } from "./temp.ts";

const ROOT = path.join(import.meta.dirname, "..");
const SCRIPTS = ["check.sh", "test.sh", "passed-lib.sh", "push.sh", "load-gate.sh", "run-lib.sh", "machine-lib.sh"].map((name) => path.join("scripts", name));
const HOOK = path.join(".githooks", "pre-push");
const DAY_MS = 86_400_000;

// Each run adds a line to $LOG, the suite doing first what $DURING says.
const SUITE = `import { execSync } from "node:child_process";
import * as fs from "node:fs";
import { test } from "node:test";
test("stands in for the suite", () => {
  fs.appendFileSync(process.env.LOG, "test" + (process.env.UPDATE_VISUAL ? " drawing" : "") + (process.env.GIT_DIR ? " in GIT_DIR" : "") + "\\n");
  if (process.env.DURING) execSync(process.env.DURING);
  if (fs.readFileSync("src/code.ts", "utf8").includes("BROKEN")) throw new Error("broken code");
});
`;
const TSC = `#!/bin/sh
[ "$2" != tsconfig.json ] || echo check >> "$LOG"
! grep -q MISTYPED src/code.ts
`;
// One line of $PLAN says what happens to each connection, in order; without one it works.
const SSH = `#!/bin/bash
command="\${@: -1}"
case "$command" in *receive-pack*) echo push >> "$LOG" ;; *) echo ask >> "$LOG" ;; esac
plan="$(head -n 1 "$PLAN")"
sed -i 1d "$PLAN"
cut() { echo "Connection to desk closed by remote host." >&2; exit 255; }
case "$plan" in
  unreachable) echo "ssh: connect to host desk port 22: Connection timed out" >&2; exit 255 ;;
  cut) eval "$command" < /dev/null 2> /dev/null; cut ;;
  cut-after) eval "$command" < /dev/null 2> /dev/null; eval "$command" > /dev/null; cut ;;
  denied) echo "ERROR: Permission to me/desk.git denied to you." >&2; exit 1 ;;
  missing) echo "fatal: '/gone.git' does not appear to be a git repository" >&2; exit 128 ;;
  no-key) printf '%s\\n' "git@desk: Permission denied (publickey)." "Connection closed by 192.0.2.1 port 22" >&2; exit 255 ;;
  *) eval "$command" ;;
esac
`;
// The waits asked for, in $SLEEPS, none of them waited: test.sh's own second is cut short too.
const SLEEP = `#!/bin/sh
[ "$1" = 1 ] || echo "$1" >> "$SLEEPS"
exec /bin/sleep 0.05
`;
const NODE = `#!/bin/sh
[ "$1" = --version ] && [ -n "$OTHER_NODE" ] && { echo "$OTHER_NODE"; exit; }
exec "${process.execPath}" "$@"
`;

type Ran = { status: number | null; out: string; lastLine: string };

function desk() {
  const root = fs.realpathSync(tempDir("agent-desk-push-"));
  const at = (...names: string[]) => path.join(root, ...names);
  const [work, remote, temp, log, plan, sleeps] = [at("work"), at("remote.git"), at("tmp"), at("log"), at("plan"), at("sleeps")];
  const write = (file: string, text: string, mode = 0o644) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, { mode });
  };
  fs.mkdirSync(temp);
  for (const file of [log, plan, sleeps]) write(file, "");
  write(at("ssh"), SSH, 0o755);
  write(at("bin", "sleep"), SLEEP, 0o755);
  write(at("bin", "node"), NODE, 0o755);

  // Nothing of the run these tests are in: npm's and node's own variables, CI's, git's.
  const clean = Object.entries(process.env).filter(([name]) => !/^(npm_|NODE_|GIT_|GATE_|TEST_|AGENT_DESK_|CI$|UPDATE_VISUAL$)/.test(name));
  const env: NodeJS.ProcessEnv = {
    ...Object.fromEntries(clean),
    ...{ PATH: `${at("bin")}:${process.env.PATH}`, TMPDIR: temp, LOG: log, PLAN: plan, SLEEPS: sleeps, GATE_OFF: "1", npm_config_cache: at("npm") },
    ...{ GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_SSH_COMMAND: at("ssh"), GIT_SSH_VARIANT: "simple" },
    ...{ GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  };
  const git = (...args: string[]) => execFileSync("git", ["-C", work, ...args], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const commit = (file: string, text: string) => {
    write(path.join(work, file), text);
    git("add", "-A");
    git("commit", "-qm", file);
    return git("rev-parse", "HEAD");
  };
  const lines = (file: string) => fs.readFileSync(file, "utf8").split("\n").filter(Boolean);

  execFileSync("git", ["init", "-q", "--bare", remote], { env });
  for (const file of [...SCRIPTS, HOOK]) (fs.mkdirSync(path.dirname(path.join(work, file)), { recursive: true }), fs.copyFileSync(path.join(ROOT, file), path.join(work, file)));
  const { scripts } = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as { scripts: { check: string; test: string } };
  write(path.join(work, "package.json"), JSON.stringify({ type: "module", scripts: { check: scripts.check, test: scripts.test } }));
  write(path.join(work, ".gitignore"), "node_modules/\n");
  write(path.join(work, "node_modules", ".bin", "tsc"), TSC, 0o755);
  write(path.join(work, "node_modules", ".package-lock.json"), "{}");
  write(path.join(work, "test", "a.test.ts"), SUITE);
  execFileSync("git", ["init", "-q", "-b", "main", work], { env });
  commit("src/code.ts", "one");
  git("remote", "add", "origin", `desk:${remote}`);
  git("push", "-q", remote, "main");
  git("config", "core.hooksPath", path.join(work, ".githooks"));

  const records = path.join(work, ".git", "agent-desk-passed");
  return {
    ...{ at, work, remote, temp, records, env, write, git, commit },
    start: (command: string, args: string[], extra: NodeJS.ProcessEnv = {}, cwd = work) => spawn(command, args, { cwd, env: { ...env, ...extra }, stdio: ["ignore", "pipe", "pipe"] }),
    async run(command: string, args: string[], extra: NodeJS.ProcessEnv = {}, cwd = work): Promise<Ran> {
      // Both outputs through one pipe, as in a terminal: from two, the last line written need not be the last read.
      const child = this.start("sh", ["-c", 'exec "$0" "$@" 2>&1', command, ...args], extra, cwd);
      let out = "";
      child.stdout.on("data", (text: Buffer) => (out += text.toString()));
      const [status] = (await once(child, "close")) as [number | null];
      return { status, out, lastLine: out.trimEnd().split("\n").at(-1) ?? "" };
    },
    /** Runs both checks whole, as a session does before it pushes, and forgets that they ran. */
    async pass() {
      for (const step of ["check", "test"]) assert.equal((await this.run("npm", ["run", step])).status, 0);
      fs.writeFileSync(log, "");
    },
    recorded: () => (fs.existsSync(records) ? fs.readdirSync(records).sort() : []),
    treeOf: (rev = "HEAD") => git("rev-parse", `${rev}^{tree}`),
    remoteAt: (ref = "refs/heads/main") => execFileSync("git", ["-C", remote, "for-each-ref", "--format=%(objectname)", ref], { env, encoding: "utf8" }).trim(),
    log: () => lines(log),
    waits: () => lines(sleeps).map(Number),
    plan: (...connections: string[]) => fs.writeFileSync(plan, connections.map((c) => `${c}\n`).join("")),
  };
}

describe("the record of what passed", { concurrency: 4 }, () => {
  it("is one file per step for the tree, shared by every worktree, the old ones pruned", async () => {
    const d = desk();
    d.write(path.join(d.records, "old.test"), "");
    d.write(path.join(d.records, "recent.test"), "");
    const old = new Date(Date.now() - DAY_MS - 60_000);
    fs.utimesSync(path.join(d.records, "old.test"), old, old);
    const other = d.at("other");
    d.git("worktree", "add", "-q", "-b", "other", other);
    fs.cpSync(path.join(d.work, "node_modules"), path.join(other, "node_modules"), { recursive: true });
    const before = tree(other);
    assert.equal((await d.run("npm", ["run", "check"], {}, other)).status, 0);
    assert.equal((await d.run("npm", ["test"], {}, other)).status, 0);
    assert.deepEqual(d.recorded(), [`${d.treeOf()}.check`, `${d.treeOf()}.test`, "recent.test"]);
    assert.deepEqual(tree(other), before, "nothing is written in the checkout");
    assert.deepEqual(fs.readdirSync(d.temp).filter((name) => name.startsWith("tmp.")), [], "nor left in the temp dir");
  });

  const CODE = "src/code.ts";
  const nothing: [string, { args?: string[]; env?: NodeJS.ProcessEnv; first?: (d: ReturnType<typeof desk>) => void; status?: number }][] = [
    ["a run of the files given", { args: ["--", "test/a.test.ts"] }],
    ["a run that failed", { first: (d) => d.commit(CODE, "BROKEN"), status: 1 }],
    ["a run on a tracked change, undone meanwhile", { first: (d) => d.write(path.join(d.work, CODE), "two"), env: { DURING: `git checkout -q ${CODE}` } }],
    ["a run with a file not tracked, gone meanwhile", { first: (d) => d.write(path.join(d.work, "new.ts"), ""), env: { DURING: "rm new.ts" } }],
    ["a run on a change the index hides", { first: (d) => (d.git("update-index", "--assume-unchanged", CODE), d.write(path.join(d.work, CODE), "two")) }],
    ["a run during which a file changed", { env: { DURING: `echo two > ${CODE}` } }],
    ["a run during which a file appeared", { env: { DURING: "touch new.ts" } }],
    ["a run during which another commit was checked out", { env: { DURING: `echo two > ${CODE}; git commit -qam two` } }],
    ["a run during which the packages changed", { env: { DURING: "echo '{ }' > node_modules/.package-lock.json" } }],
    ["a run that draws the baselines", { env: { UPDATE_VISUAL: "1" } }],
    ["a run as CI, which compares no baseline", { env: { CI: "true" } }],
    ["a run whose node options leave tests out", { env: { NODE_OPTIONS: "--test-name-pattern=none" } }],
    ["a run inside another, which node skips whole", { env: { NODE_TEST_CONTEXT: "child-v8" } }],
  ];
  for (const [what, { args = [], env = {}, first, status = 0 }] of nothing)
    it(`is not written by ${what}`, async () => {
      const d = desk();
      first?.(d);
      const ran = await d.run("npm", ["test", ...args], env);
      assert.equal(ran.status, status, ran.out);
      assert.deepEqual(d.recorded(), [], ran.out);
    });

  it("is not written by a run that was stopped, which ends its tests too", async () => {
    const d = desk();
    const child = d.start("bash", ["scripts/test.sh"], { DURING: `echo $PPID > ${d.at("suite")}; exec /bin/sleep 30` });
    while (!fs.existsSync(d.at("suite")) || !fs.readFileSync(d.at("suite"), "utf8").endsWith("\n")) await new Promise((done) => setTimeout(done, 50));
    const suite = Number(fs.readFileSync(d.at("suite"), "utf8"));
    const ended = once(child, "exit");
    child.kill("SIGTERM");
    const [status] = (await ended) as [number | null];
    assert.equal(status, 143);
    assert.deepEqual(d.recorded(), []);
    for (let tries = 0; fs.existsSync(`/proc/${suite}`) && tries < 100; tries++) await new Promise((done) => setTimeout(done, 50));
    assert.equal(fs.existsSync(`/proc/${suite}`), false, "the test file's process is gone");
  });

  it("is not written by a run past its time, which ends with all its tests started", async () => {
    for (const args of [[], ["test/a.test.ts"]]) {
      const d = desk();
      const { status, out } = await d.run("bash", ["scripts/test.sh", ...args], { TEST_TIME_LIMIT: "2", DURING: `/bin/sleep 60 & echo $! > ${d.at("left")}; wait` });
      assert.equal(status, 124, out);
      assert.match(out, /^test: stopped after 2 s without ending/m);
      assert.deepEqual(d.recorded(), []);
      assert.throws(() => process.kill(Number(fs.readFileSync(d.at("left"), "utf8")), 0), /ESRCH/, "what a test started is gone");
    }
  });
});

describe("the temporary folder of a run", { concurrency: 4 }, () => {
  const left = (d: ReturnType<typeof desk>) => fs.readdirSync(d.temp).filter((name) => name.startsWith("ad."));
  const LEAVE = 'echo kept > "$TMPDIR/kept"; basename "$TMPDIR" > "$LOG.temp"';

  it("goes with the run, passed, failed or past its time", async () => {
    for (const [during, status] of [[LEAVE, 0], [`${LEAVE}; exit 1`, 1], [`${LEAVE}; /bin/sleep 60`, 124]] as const) {
      const d = desk();
      const ran = await d.run("bash", ["scripts/test.sh"], { DURING: during, TEST_TIME_LIMIT: "3" });
      assert.equal(ran.status, status, ran.out);
      assert.match(fs.readFileSync(`${d.env.LOG}.temp`, "utf8"), /^ad\.\d+\.\w{3}\n$/, "the tests ran in it");
      assert.deepEqual(left(d), []);
    }
  });

  it("is removed by the next run when its own was killed, and only then", async () => {
    const d = desk();
    const gone = spawnSync("true").pid;
    for (const name of [`ad.${gone}.abc`, `ad.${process.pid}.abc`, "ad.mine.abc"]) d.write(path.join(d.temp, name, "kept"), "");
    const elsewhere = d.at("elsewhere");
    d.write(path.join(elsewhere, "kept"), "");
    fs.symlinkSync(elsewhere, path.join(d.temp, `ad.${gone}.lnk`));
    assert.equal((await d.run("bash", ["scripts/test.sh"])).status, 0);
    assert.deepEqual(left(d).sort(), [`ad.${gone}.lnk`, `ad.${process.pid}.abc`, "ad.mine.abc"].sort());
    assert.ok(fs.existsSync(path.join(elsewhere, "kept")));
  });
});

describe("the pre-push hook", { concurrency: 4 }, () => {
  it("runs both checks once when the commit checked out has no record, and neither when it has", async () => {
    const d = desk();
    const two = d.commit("src/code.ts", "two");
    // What the caller set does not weaken the run.
    const first = await d.run("git", ["push", "origin", "main"], { UPDATE_VISUAL: "1" });
    assert.equal(first.status, 0, first.out);
    assert.deepEqual(d.log(), ["push", "check", "test"]);
    assert.equal(d.remoteAt(), two);
    const again = await d.run("git", ["push", "origin", "main:again"]);
    assert.equal(again.status, 0, again.out);
    assert.match(again.out, new RegExp(`^pre-push: check and tests already passed on the tree of ${two.slice(0, 12)} — skipping them\\.$`, "m"));
    assert.deepEqual(d.log(), ["push", "check", "test", "push"]);
    assert.equal(d.remoteAt("refs/heads/again"), two);
  });

  it("lets nothing through when a check fails", async () => {
    for (const [text, ran] of [["MISTYPED", ["push", "check"]], ["BROKEN", ["push", "check", "test"]]] as const) {
      const d = desk();
      const one = d.remoteAt();
      d.commit("src/code.ts", text);
      const pushed = await d.run("git", ["push", "origin", "main"]);
      assert.equal(pushed.status, 1);
      assert.match(pushed.out, /pre-push: 'npm run \w+' failed\. Fix it and push again\. Push aborted\./);
      assert.deepEqual(d.log(), ran);
      assert.equal(d.remoteAt(), one);
    }
  });

  it("lets nothing through when the files changed while they were tested", async () => {
    const d = desk();
    const one = d.remoteAt();
    d.commit("src/code.ts", "two");
    const pushed = await d.run("git", ["push", "origin", "main"], { DURING: "echo three > src/code.ts" });
    assert.match(pushed.out, /'npm run test' passed, but not provably on commit/);
    assert.equal(d.remoteAt(), one);
  });

  it("refuses a commit with no record when the files here are not exactly it, testing nothing", async () => {
    const d = desk();
    const one = d.remoteAt();
    d.commit("src/code.ts", "two");
    const refused = async (what: string) => {
      const pushed = await d.run("git", ["push", "origin", "main"]);
      assert.equal(pushed.status, 1, what);
      assert.match(pushed.out, /pre-push: commit \w{12} has no recorded pass of 'npm run check', and the files here are not exactly that commit.*Check it out with nothing uncommitted or untracked, then push again/, what);
      assert.equal(d.remoteAt(), one, what);
    };
    d.write(path.join(d.work, "new.ts"), "");
    await refused("a file not tracked");
    fs.rmSync(path.join(d.work, "new.ts"));
    d.write(path.join(d.work, "src", "code.ts"), "three");
    await refused("an uncommitted change");
    d.git("checkout", "-q", "src/code.ts");
    d.git("checkout", "-q", "-b", "elsewhere", "HEAD~1");
    await refused("another branch checked out");
    assert.deepEqual(d.log(), ["push", "push", "push"]);
  });

  it("asks for a new run when what decides the result changed, or a day went by", async () => {
    const changes: [string, NodeJS.ProcessEnv, (d: ReturnType<typeof desk>) => void][] = [
      ["another Node", { OTHER_NODE: "v99.0.0" }, () => {}],
      ["another Chrome", { AGENT_DESK_CHROME: "/opt/other" }, () => {}],
      ["other packages", {}, (d) => d.write(path.join(d.work, "node_modules", ".package-lock.json"), "{ }")],
      ["a day", {}, (d) => d.recorded().forEach((name) => fs.utimesSync(path.join(d.records, name), new Date(Date.now() - DAY_MS - 60_000), new Date(Date.now() - DAY_MS - 60_000)))],
    ];
    await Promise.all(
      changes.map(async ([what, env, change]) => {
        const d = desk();
        d.commit("src/code.ts", "two");
        await d.pass();
        change(d);
        const pushed = await d.run("git", ["push", "origin", "main"], env);
        assert.equal(pushed.status, 0, pushed.out);
        assert.deepEqual(d.log(), ["push", "check", "test"], what);
      }),
    );
  });

  it("judges each ref of a push: a recorded new branch, documents and a deletion pass, one commit without a record stops them all", async () => {
    const d = desk();
    d.git("push", "-q", d.remote, "main:gone", "main:docs");
    d.git("checkout", "-q", "-b", "fresh");
    const fresh = d.commit("src/code.ts", "two");
    await d.pass();
    d.git("checkout", "-q", "-b", "docs", "main");
    const docs = d.commit("docs/a.txt", "a document");
    d.git("checkout", "-q", "-b", "unproved", "main");
    d.commit("src/code.ts", "three");
    d.git("checkout", "-q", "main");

    for (const refs of [["fresh", "docs", ":gone", "unproved"], ["unproved", "fresh", "docs", ":gone"]]) {
      const refused = await d.run("git", ["push", "origin", ...refs]);
      assert.equal(refused.status, 1, refused.out);
      assert.deepEqual([d.remoteAt("refs/heads/fresh"), d.remoteAt("refs/heads/unproved")], ["", ""]);
    }
    const pushed = await d.run("git", ["push", "origin", "fresh", "docs", ":gone"]);
    assert.equal(pushed.status, 0, pushed.out);
    assert.deepEqual([d.remoteAt("refs/heads/fresh"), d.remoteAt("refs/heads/docs"), d.remoteAt("refs/heads/gone")], [fresh, docs, ""]);
    assert.deepEqual(d.log(), ["push", "push", "push"], "nothing was run");
  });

  it("takes code renamed into docs/ for code", async () => {
    const d = desk();
    const one = d.remoteAt();
    fs.mkdirSync(path.join(d.work, "docs"));
    d.git("mv", "src/code.ts", "docs/code.ts");
    d.git("commit", "-qm", "moved");
    const pushed = await d.run("git", ["push", "origin", "main"]);
    assert.equal(pushed.status, 1, pushed.out);
    assert.equal(d.remoteAt(), one);
  });

  it("records the run of a branch whose own scripts write no record", async () => {
    const d = desk();
    const older = d.at("older");
    d.git("worktree", "add", "-q", "-b", "older", older);
    fs.cpSync(path.join(d.work, "node_modules"), path.join(older, "node_modules"), { recursive: true });
    for (const file of SCRIPTS) fs.rmSync(path.join(older, file));
    d.write(path.join(older, "package.json"), JSON.stringify({ type: "module", scripts: { check: "tsc -p tsconfig.json", test: "node --test test/a.test.ts" } }));
    execFileSync("git", ["-C", older, "commit", "-qam", "older"], { env: d.env });
    const pushed = await d.run("git", ["push", "origin", "older"], {}, older);
    assert.equal(pushed.status, 0, pushed.out);
    assert.deepEqual(d.recorded(), [`${d.treeOf("older")}.check`, `${d.treeOf("older")}.test`]);
    assert.deepEqual(d.log(), ["push", "check", "test"], "the GIT_DIR git gives a hook in a linked worktree does not reach the tests");
  });
});

describe("scripts/push.sh", { concurrency: 4 }, () => {
  const push = (d: ReturnType<typeof desk>, ...args: string[]) => d.run("scripts/push.sh", args);

  it("checks before it opens the push, and pushes only the branch named", async () => {
    const d = desk();
    d.git("config", "push.followTags", "true");
    // As when core.hooksPath names a checkout whose hooks are older.
    d.write(d.at("hooks", "pre-push"), "#!/bin/sh\nexit 1\n", 0o755);
    d.git("config", "core.hooksPath", d.at("hooks"));
    d.git("branch", "mine");
    const two = d.commit("src/code.ts", "two");
    d.git("tag", "-am", "a tag", "v1");
    const ran = await push(d, "main");
    assert.equal(ran.status, 0, ran.out);
    assert.equal(ran.lastLine, `push: pushed: main is at ${two} on origin.`);
    assert.deepEqual(d.log(), ["ask", "check", "test", "push", "ask"]);
    assert.deepEqual([d.remoteAt(), d.remoteAt("refs/heads/mine"), d.remoteAt("refs/tags/v1")], [two, "", ""]);
    const again = await push(d, "main");
    assert.equal(again.lastLine, ran.lastLine, "a branch already there is pushed");
    assert.deepEqual(d.log().slice(5), ["ask"]);
  });

  it("pushes again when the connection is cut or not made, waiting longer each time, and tests once", async () => {
    const d = desk();
    const two = d.commit("src/code.ts", "two");
    d.plan("unreachable", "", "cut", "unreachable", "", "unreachable");
    const ran = await push(d, "main");
    assert.equal(ran.status, 0, ran.out);
    assert.equal(ran.lastLine, `push: pushed: main is at ${two} on origin.`);
    assert.match(ran.out, /cut or not made \(exit 1(41|28)\); trying again in 30s/);
    assert.deepEqual(d.log(), ["ask", "ask", "check", "test", "push", "ask", "ask", "push", "ask", "push", "ask"]);
    assert.deepEqual(d.waits(), [10, 30, 90, 270]);
    assert.equal(d.remoteAt(), two);
  });

  it("asks before it repeats: a push cut after it arrived is not sent again", async () => {
    const d = desk();
    const two = d.commit("src/code.ts", "two");
    await d.pass();
    d.plan("", "cut-after");
    const ran = await push(d, "main");
    assert.equal(ran.lastLine, `push: pushed: main is at ${two} on origin.`, ran.out);
    assert.deepEqual(d.log(), ["ask", "push", "ask"]);
  });

  it("gives up after its last wait, saying it did not push", async () => {
    const d = desk();
    const two = d.commit("src/code.ts", "two");
    d.plan(...Array<string>(20).fill("unreachable"));
    const ran = await push(d, "main");
    assert.equal(ran.status, 1);
    assert.equal(ran.lastLine, `push: NOT pushed: main (${two}): the connection failed every time. Run this again when the network is back.`);
    assert.deepEqual(d.waits(), [10, 30, 90, 270, 600]);
  });

  const refusals: [string, (d: ReturnType<typeof desk>) => void, string[]][] = [
    ["the remote has commits the branch has not", (d) => d.git("push", "-q", d.remote, `${d.git("commit-tree", "-m", "theirs", "-p", "HEAD~1", "HEAD~1^{tree}")}:refs/heads/main`), ["ask", "push"]],
    ["a hook of the remote declines it", (d) => d.write(path.join(d.remote, "hooks", "pre-receive"), "#!/bin/sh\necho 'Connection timed out'\nexit 1\n", 0o755), ["ask", "push"]],
    ["the account may not push", (d) => d.plan("", "denied"), ["ask", "push"]],
    ["the repository is not there", (d) => d.plan("", "missing"), ["ask", "push"]],
    ["the key is refused, the connection closed with it", (d) => d.plan("", "no-key"), ["ask", "push"]],
  ];
  for (const [what, prepare, log] of refusals)
    it(`does not try again when ${what}`, async () => {
      const d = desk();
      const two = d.commit("src/code.ts", "two");
      await d.pass();
      prepare(d);
      const there = d.remoteAt();
      const ran = await push(d, "main");
      assert.equal(ran.status, 1, ran.out);
      assert.match(ran.lastLine, new RegExp(`^push: NOT pushed: main \\(${two}\\): git ended with \\d+, and not for a cut connection`));
      assert.deepEqual([d.log(), d.waits(), d.remoteAt()], [log, [], there]);
    });

  it("opens no push when a check fails", async () => {
    const d = desk();
    const two = d.commit("src/code.ts", "BROKEN");
    const ran = await push(d, "main");
    assert.equal(ran.status, 1);
    assert.equal(ran.lastLine, `push: NOT pushed: main (${two}): the checks did not pass (see above).`);
    assert.deepEqual([d.log(), d.waits()], [["ask", "check", "test"], []]);
  });

  it("pushes nothing without one local branch named", async () => {
    const d = desk();
    d.commit("src/code.ts", "two");
    for (const args of [[], ["main", "other"], ["nowhere"], ["+main"], ["--force"]]) assert.equal((await push(d, ...args)).status, 2, args.join(" "));
    assert.deepEqual(d.log(), []);
  });

  it("is, as every script and hook here, without a way round the checks or over the remote's commits", () => {
    const files = ["scripts", ".githooks"].flatMap((dir) => filesUnder(path.join(ROOT, dir), /(^|\/)[\w-]+(\.sh)?$/).map((file) => path.join(dir, file)));
    assert.ok(files.includes("scripts/push.sh") && files.includes(HOOK));
    const around = files.filter((file) => /--no-verify|--force|--mirror|\bpush\b.*\s(-f\b|["']?\+)/.test(fs.readFileSync(path.join(ROOT, file), "utf8")));
    assert.deepEqual(around, []);
  });
});
