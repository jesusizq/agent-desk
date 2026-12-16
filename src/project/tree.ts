// How a checkout stands, read with git at once (a hook or a CLI command waits for it): its branch, its tip,
// the lines its work tree changes, and a digest that differs whenever any of that moves; and, apart, the tip
// of each linked worktree named (a session's own agents'). A turn that changed files is one whose checkout's
// digest moved, or one of whose named worktrees got a commit (linkedMoved, a new one's read in its own HEAD reflog); a note is stamped with it, and the
// work since a note is measured against the checkout's digest alone.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { type CheckoutState, LINKED_MAX } from "../core/protocol.ts";
import { gitFailure, type GitError } from "./git.ts";
import { gitDirs } from "./locate.ts";
import { isCode } from "../store/fsx.ts";

export const TREE_TIMEOUT_MS = 5_000;
/** The empty tree's id: what a repository with no commit yet compares its work against. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/** A checkout's state: `tip` absent before the first commit, `branch` on a detached head; `lines` added and removed not committed. */
export type TreeState = CheckoutState;

/** The linked worktrees a state covers besides the checkout (`linked`): those at these folders or on these branches. */
export type Linked = { folders: readonly string[]; branches: readonly string[] };
const NO_LINKED: Linked = { folders: [], branches: [] };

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
 * against it (staged or not) and each untracked file's name, size and change time (not those of a checkout
 * nested in it); `linked`, the tip of each linked worktree `linked` names by folder (a session's own agents', so
 * their commits are its work, and no other session's are), absent when none of them is there. Throws past LINKED_MAX.
 */
export function treeState(top: string, linked: Linked = NO_LINKED, timeoutMs = TREE_TIMEOUT_MS): TreeState {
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
    // "dir/": another checkout nested in this one (a linked worktree): only its tip counts, in `linked`.
    if (name === "" || name.endsWith("/")) continue;
    const stat = fs.lstatSync(path.join(top, name), { throwIfNoEntry: false });
    hash.update(`\0${name}\0${stat?.size ?? -1}\0${stat?.ctimeMs ?? -1}`);
  }
  const tips = linked.folders.length + linked.branches.length === 0 ? undefined : linkedTips(top, run(["worktree", "list", "--porcelain"]), linked);
  return { ...(branch === undefined ? {} : { branch }), ...(tip === undefined ? {} : { tip }), lines, digest: hash.digest("hex"), ...(tips === undefined ? {} : { linked: tips }) };
}

/** The tip of each worktree `git worktree list --porcelain` lists, but `top`, that `linked` names by folder or branch, by its folder; undefined when none. */
function linkedTips(top: string, porcelain: string, linked: Linked): Record<string, string> | undefined {
  const folders = new Set(linked.folders.map((f) => path.resolve(f)));
  const branches = new Set(linked.branches.map((b) => `refs/heads/${b}`));
  const tips: [string, string][] = [];
  // Each worktree is a block of lines ("worktree <path>", "HEAD <sha>", "branch <ref>"), blocks apart by an empty line.
  for (const block of porcelain.split("\n\n")) {
    const row = (key: string) => block.split("\n").find((l) => l.startsWith(`${key} `))?.slice(key.length + 1);
    const folder = row("worktree");
    const head = row("HEAD");
    // A worktree with no commit checked out has no tip to compare.
    if (folder === undefined || head === undefined || path.resolve(folder) === path.resolve(top)) continue;
    const branch = row("branch");
    if (folders.has(path.resolve(folder)) || (branch !== undefined && branches.has(branch))) tips.push([path.resolve(folder), head]);
  }
  if (tips.length > LINKED_MAX) throw new Error(`${tips.length} linked worktrees of ${top} are named, more than the ${LINKED_MAX} a checkout's state keeps the tips of`);
  return tips.length === 0 ? undefined : Object.fromEntries(tips.sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * Whether a named worktree got a commit between `before` and `now`: one named at both whose tip moved, or one
 * named only `now` whose own HEAD reflog recorded a commit made there since the turn started at `since`
 * (`committed`, committedIn): a worktree made this turn from any branch, or on an existing one, and not committed
 * to yet is not, nor an old one first named this turn for its earlier commits. Without a reflog of its own to tell,
 * a tip that is not the checkout's at `before`. One named only `before` (removed, or its agent no longer named) moved nothing.
 */
export function linkedMoved(before: CheckoutState, now: CheckoutState, since: string, committed: (folder: string, since: string) => boolean | undefined = committedIn): boolean {
  return Object.entries(now.linked ?? {}).some(([folder, tip]) =>
    before.linked !== undefined && Object.hasOwn(before.linked, folder) ? tip !== before.linked[folder] : (committed(folder, since) ?? tip !== before.tip),
  );
}

/**
 * A HEAD reflog entry of a commit made there (git's own subjects: commit, its amend, initial and merge forms,
 * cherry-pick, revert, am, the picks and continue of a rebase or a rebasing pull, named with the command's
 * arguments as typed, a merge commit of a merge or a pull); not a checkout, reset or fast-forward.
 */
const COMMIT_ENTRY = /^(?:commit(?: \([a-z]+\))?|cherry-pick|revert|am|(?:rebase|pull)(?: [^(:]*)? \((?:pick|reword|edit|squash|fixup|continue)\)): |^(?:merge|pull)\b[^:]*: Merge made by /;

/** A reflog line as git writes it: old and new ids, the identity, the time in seconds and its zone, then a tab and the subject when there is one. */
const REFLOG_LINE = /^[0-9a-f]+ [0-9a-f]+ [^\t]* (\d+) [+-]\d{4}(?:\t(.*))?$/;

/**
 * Whether the HEAD of the worktree at `folder` recorded a commit made there (COMMIT_ENTRY) at or after `since`'s
 * second (a reflog keeps seconds); undefined when it keeps no reflog of its own (or is gone, or is no checkout's top):
 * git's `log -g HEAD` would read its branch's then, commits made in another checkout. Read from `<gitdir>/logs/HEAD` (gitDirs).
 */
export function committedIn(folder: string, since: string): boolean | undefined {
  let self: string;
  try {
    self = fs.realpathSync(folder);
  } catch (error) {
    if (isCode(error, "ENOENT")) return undefined; // a removed worktree: no reflog of its own
    throw error;
  }
  const dirs = gitDirs(self);
  if (dirs === undefined) throw new Error(`${folder} is not a git checkout whose files can be read, so whether a commit was made there is not known`);
  // A folder that is no checkout's top (a removed worktree's left behind, inside another checkout): the reflog found would be that checkout's.
  if (dirs.top !== self) return undefined;
  const { own } = dirs;
  const file = path.join(own, "logs", "HEAD");
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (isCode(error, "ENOENT")) return undefined;
    throw error;
  }
  const from = Math.floor(Date.parse(since) / 1000);
  if (!Number.isFinite(from)) throw new Error(`the turn's start ${JSON.stringify(since)} is not a time, so whether a commit was made in ${folder} since is not known`);
  const lines = text.split("\n").filter(Boolean);
  if (lines.length === 0) return undefined;
  return lines.some((line, i) => {
    const [, seconds, subject] = REFLOG_LINE.exec(line) ?? [];
    if (seconds === undefined) throw new Error(`${file}:${i + 1} is not a reflog line git writes, so whether a commit was made in ${folder} is not known`);
    return Number(seconds) >= from && subject !== undefined && COMMIT_ENTRY.test(subject);
  });
}

/** The checkout state of the folder `dir` lies in, with the tips of the linked worktrees `linked` names; undefined when it is in no checkout. */
export function treeOf(dir: string, linked: Linked = NO_LINKED, timeoutMs = TREE_TIMEOUT_MS): TreeState | undefined {
  const top = checkoutTop(dir, timeoutMs);
  return top === undefined ? undefined : treeState(top, linked, timeoutMs);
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
