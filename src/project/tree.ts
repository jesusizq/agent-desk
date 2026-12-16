// How a checkout stands, read with git at once (a hook or a CLI command waits for it): its branch, its tip,
// the lines its work tree changes, and a digest that differs whenever any of that or a linked worktree's tip
// moves. A turn that changed files is one whose checkout differs at its end from its start; a note is
// stamped with it, and the work since a note is measured against that stamp.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import type { CheckoutState } from "../core/protocol.ts";
import { gitFailure, type GitError } from "./git.ts";

export const TREE_TIMEOUT_MS = 5_000;
/** The empty tree's id: what a repository with no commit yet compares its work against. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/** A checkout's state: `tip` absent before the first commit, `branch` on a detached head; `lines` added and removed not committed. */
export type TreeState = CheckoutState;

function gitSync(dir: string, args: readonly string[], timeoutMs: number): string {
  try {
    return execFileSync("git", ["-C", dir, "--no-optional-locks", ...args], { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    const e = error as NodeJS.ErrnoException & { status?: number | null; signal?: string | null; stderr?: string };
    if (e.signal === "SIGTERM") throw gitFailure(dir, args, { timeoutMs, hint: "a large or busy repository" });
    if (typeof e.code === "string" && typeof e.status !== "number") throw gitFailure(dir, args, { startError: e.code });
    throw gitFailure(dir, args, { exit: e.status ?? undefined, ...(e.signal ? { signal: e.signal } : {}), stderr: String(e.stderr ?? "") });
  }
}

/** The top of the checkout holding `dir`; undefined when `dir` is in none (git says so with exit 128). */
export function checkoutTop(dir: string, timeoutMs = TREE_TIMEOUT_MS): string | undefined {
  try {
    return gitSync(dir, ["rev-parse", "--show-toplevel"], timeoutMs).trim() || undefined;
  } catch (error) {
    if ((error as GitError).code === 128) return undefined;
    throw error;
  }
}

/**
 * The state of the checkout at `top` (checkoutTop). Its digest covers the tip, the diff of the work tree
 * against it (staged or not), each untracked file's name, size and change time (not those of a checkout
 * nested in it), and every linked worktree's tip, so a sub-agent's commit in its own worktree changes it too.
 */
export function treeState(top: string, timeoutMs = TREE_TIMEOUT_MS): TreeState {
  const run = (args: readonly string[]) => gitSync(top, args, timeoutMs);
  let tip: string | undefined;
  try {
    tip = run(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).trim() || undefined;
  } catch (error) {
    if ((error as GitError).code !== 1) throw error; // --verify --quiet: no commit yet
  }
  let branch: string | undefined;
  try {
    branch = run(["symbolic-ref", "--short", "--quiet", "HEAD"]).trim() || undefined;
  } catch (error) {
    if ((error as GitError).code !== 1) throw error; // a detached head
  }
  const base = tip ?? EMPTY_TREE;
  const numstat = run(["diff", "--no-ext-diff", "--no-color", "--numstat", base, "--"]);
  let lines = 0;
  for (const row of numstat.split("\n")) {
    const [added, removed] = row.split("\t");
    // A binary file counts "-": no lines.
    if (added !== undefined && /^\d+$/.test(added)) lines += Number(added);
    if (removed !== undefined && /^\d+$/.test(removed)) lines += Number(removed);
  }
  const hash = createHash("sha256");
  hash.update(`${tip ?? ""}\0${branch ?? ""}\0`);
  hash.update(run(["diff", "--no-ext-diff", "--no-color", "--binary", base, "--"]));
  for (const name of run(["ls-files", "--others", "--exclude-standard", "-z"]).split("\0")) {
    // "dir/": another checkout nested in this one (a linked worktree), whose own tip is read below.
    if (name === "" || name.endsWith("/")) continue;
    const stat = fs.lstatSync(path.join(top, name), { throwIfNoEntry: false });
    hash.update(`\0${name}\0${stat?.size ?? -1}\0${stat?.ctimeMs ?? -1}`);
  }
  for (const row of run(["worktree", "list", "--porcelain"]).split("\n")) if (row.startsWith("HEAD ")) hash.update(`\0${row}`);
  return { ...(branch === undefined ? {} : { branch }), ...(tip === undefined ? {} : { tip }), lines, digest: hash.digest("hex") };
}

/** The checkout state of the folder `dir` lies in; undefined when it is in no checkout. */
export function treeOf(dir: string, timeoutMs = TREE_TIMEOUT_MS): TreeState | undefined {
  const top = checkoutTop(dir, timeoutMs);
  return top === undefined ? undefined : treeState(top, timeoutMs);
}

/** Commits on the checkout's head since `from` (0 when `from` is the head); undefined when `from` is not one of its ancestors (rewritten, or another branch). */
export function commitsAfter(dir: string, from: string, timeoutMs = TREE_TIMEOUT_MS): number | undefined {
  try {
    gitSync(dir, ["merge-base", "--is-ancestor", from, "HEAD"], timeoutMs);
  } catch (error) {
    const code = (error as GitError).code;
    if (code === 1 || code === 128) return undefined; // not an ancestor, or no such commit any more
    throw error;
  }
  const out = gitSync(dir, ["rev-list", "--count", `${from}..HEAD`], timeoutMs).trim();
  if (!/^\d+$/.test(out)) throw new Error(`git rev-list --count ${from}..HEAD in ${dir} answered ${JSON.stringify(out)}, not a count`);
  return Number(out);
}
