import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs";
import fsModule from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { mock } from "node:test";
import type { MachineSources } from "../src/core/machine.ts";
import type { SpeechEngine } from "../src/server/dictation.ts";
import { createDeskServer } from "../src/server/server.ts";
import type { SessionStarter } from "../src/server/start.ts";
import { type Clock, type ShownReview, Store } from "../src/store/store.ts";
import { tempDir } from "./temp.ts";

// The desk's state reads its sessions' project boards: no test reads the developer's own (~/boards). Never created.
process.env.AGENT_DESK_BOARDS = path.join(os.tmpdir(), `agent-desk-test-no-boards-${process.pid}`);

/** Runs `run` with fs's `name` replaced by what `fake` makes of the real one, also for the source's `node:fs` imports. */
export function withFsMock<K extends "linkSync" | "lstatSync" | "openSync" | "readdirSync" | "readFileSync" | "renameSync" | "rmSync" | "statSync" | "fsyncSync">(name: K, fake: (real: (typeof fs)[K]) => (typeof fs)[K], run: () => void): void {
  const mocked = mock.method(fsModule, name, fake(fsModule[name]));
  syncBuiltinESMExports();
  try {
    run();
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
}

/**
 * What a crash of a board write leaves: a write adding the card `title` to the board of "shop" under `root`, run by another
 * process that SIGKILL ends at `point` (test/fixtures/worker.ts), so no catch, finally or put-back of the writer runs. Its
 * temp files are then aged past the minute after which a later write removes a dead writer's.
 */
export function crashedWrite(root: string, point: "before-last" | "before-board" | "after-board", title: string): void {
  const ran = spawnSync(process.execPath, [path.join(import.meta.dirname, "fixtures", "worker.ts"), tempHome(), `board-crash-${point}`, title], { env: { ...process.env, AGENT_DESK_BOARDS: root }, encoding: "utf8" });
  if (ran.signal !== "SIGKILL") throw new Error(`the write was to die at ${point}, but ended with ${ran.signal ?? ran.status}: ${ran.stderr}`);
  const dir = path.join(root, "shop");
  const old = new Date(Date.now() - 120_000);
  for (const name of fs.readdirSync(dir)) if (name.endsWith(".tmp")) fs.utimesSync(path.join(dir, name), old, old);
}

/**
 * What a hook killed at its time limit while it adds to a conversation leaves in `store`: `what` (test/fixtures/worker.ts tells each)
 * added by another process that SIGKILL ends at the point it names.
 */
export function crashedAdd(store: Store, what: `${"steps" | "message" | "hook"}-${"staged" | "partly" | "uncounted" | "counted"}`, arg: string): void {
  const ran = spawnSync(process.execPath, [path.join(import.meta.dirname, "fixtures", "worker.ts"), store.paths.home, `entry-crash-${what}`, arg], { encoding: "utf8" });
  if (ran.signal !== "SIGKILL") throw new Error(`the add was to die at ${what}, but ended with ${ran.signal ?? ran.status}: ${ran.stderr}`);
}

/** What is under `dir`, each entry with its mode, size and mtime: equal before and after means nothing was written. */
export function tree(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return (fs.readdirSync(dir, { recursive: true }) as string[]).sort().map((name) => {
    const stat = fs.lstatSync(path.join(dir, name));
    return `${name} ${stat.mode} ${stat.size} ${stat.mtimeMs}`;
  });
}

export function tempHome(): string {
  return tempDir("agent-desk-test-");
}

/** Numbers as Math.random gives, the same ones for the same seed. */
export function rolls(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 48271) % 2147483647) / 2147483647;
}

/** A store with a clock that advances one second per call, so ordering is deterministic. */
export function testStore(home = tempHome()): Store {
  let t = Date.parse("2026-10-28T08:00:00.000Z");
  return new Store(home, () => new Date((t += 1000)));
}

/** The board's lock rules with `live` running and no conversation continued under another id: each lock names its own session. */
/** What the desk's page showed of a review when it sends it: its saved state's revision and its latest round. */
export const shownOf = (store: Store, reviewId: string) => ({ rev: store.reviewState(reviewId).rev, round: store.getReview(reviewId)?.rounds.at(-1)?.n ?? 0 });
/** A review as a session is shown it now (`agent-desk review <id>`), for Store.recordReviewRead. */
export function toShow(store: Store, reviewId: string): ShownReview {
  const shown = store.reviewToShow(reviewId);
  if (!shown) throw new Error(`no review ${reviewId} in the test's store`);
  return shown;
}
export const running = (...live: string[]) => ({ live: new Set(live), holder: (lock: string) => lock });

export function addSession(store: Store, id = "s1"): void {
  store.upsertSession({ id, provider: "Test", project: { name: "shop", dir: "/work/shop" } });
}

const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
export const gitIn = (dir: string, ...args: string[]): string => execFileSync("git", ["-C", dir, ...args], { env: GIT_ENV }).toString();
const commitIn = (dir: string, file: string, message: string) => {
  fs.writeFileSync(path.join(dir, file), `${message}\n`);
  gitIn(dir, "add", file);
  gitIn(dir, "commit", "-qm", message);
};

/**
 * `shop` (main, no upstream) with an agent worktree per way a branch lands: `merged` by a merge,
 * `picked` (2 commits) and `dirty` (then an untracked file) and `moved` by cherry-pick, `partly`
 * with 1 of its 2 commits picked; main also moves on by a commit of its own.
 */
export function landedRepo() {
  const root = fs.realpathSync(tempHome());
  const main = path.join(root, "shop");
  fs.mkdirSync(main);
  gitIn(main, "init", "-q", "-b", "main");
  commitIn(main, "a.txt", "first");
  const names = ["merged", "picked", "partly", "dirty", "moved"] as const;
  const wt = Object.fromEntries(names.map((n) => [n, path.join(main, ".claude", "worktrees", n)])) as Record<(typeof names)[number], string>;
  for (const n of names) {
    gitIn(main, "worktree", "add", "-q", "-b", `agent/${n}`, wt[n]);
    commitIn(wt[n], `${n}-1.txt`, `${n} one`);
  }
  commitIn(wt.picked, "picked-2.txt", "picked two");
  commitIn(wt.partly, "partly-2.txt", "partly two");
  commitIn(main, "m.txt", "main moves on");
  gitIn(main, "merge", "-q", "--no-ff", "-m", "Merge agent/merged", "agent/merged");
  gitIn(main, "cherry-pick", "agent/picked~1", "agent/picked", "agent/partly~1", "agent/dirty", "agent/moved");
  fs.writeFileSync(path.join(wt.dirty, "notes.txt"), "not committed\n");
  return { root, main, wt };
}

// Smallest valid PNG header; the store only checks the signature.
export const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

/** A shell script, in a folder of its own, that says it is waiting and waits until its input closes. */
export function waitingScript(name: string): string {
  const file = path.join(tempHome(), name);
  fs.writeFileSync(file, "#!/bin/sh\necho waiting\nread line\n", { mode: 0o755 });
  return file;
}

/**
 * A shell this process starts, as a session runs a command, running `script` in `cwd`, once it waits:
 * through its shebang (/proc shows `/bin/sh <script>`), or given to the shell command `through`
 * (`["sh", "-o", "errexit"]`: /proc shows that command line with the script last).
 */
export async function runScript(script: string, cwd: string, through: readonly string[] = []): Promise<{ end: () => Promise<void> }> {
  const child = spawn("sh", ["-c", `${through.map((a) => `${a} `).join("")}"${script}"; true`], { cwd, stdio: ["pipe", "pipe", "inherit"] });
  await new Promise<void>((resolve, reject) => {
    child.stdout.once("data", () => resolve());
    child.once("error", reject);
    child.once("exit", (code) => reject(new Error(`${script} exited (${code}) before it waited`)));
  });
  let ended: Promise<void> | undefined;
  return {
    // Its input closed, the script ends, then its shell, which has reaped it by then.
    end: () =>
      (ended ??= (async () => {
        const exited = once(child, "exit");
        child.stdin.end();
        await exited;
      })()),
  };
}

/** A machine without any of the files its health is read from: the desk warns of nothing, however loaded the one running the tests is. */
export const QUIET_MACHINE: MachineSources = { proc: tempHome(), sys: tempHome(), cores: 1 };

/** A desk server for the store on a free local port. */
export async function serve(store: Store, remote?: Parameters<typeof createDeskServer>[2], feed?: Parameters<typeof createDeskServer>[3], machine = QUIET_MACHINE, speech?: SpeechEngine, start?: SessionStarter, clock?: Clock): Promise<{ base: string; port: number; close: () => Promise<void> }> {
  // Bind first to learn a free port, then build the server for that port (it checks Host against it).
  const probe = createDeskServer(store, 0, remote, feed, machine);
  await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((r) => probe.close(() => r()));
  const real = createDeskServer(store, port, remote, feed, machine, speech, start, clock);
  await new Promise<void>((r) => real.listen(port, "127.0.0.1", r));
  return { base: `http://127.0.0.1:${port}`, port, close: () => new Promise((r) => (real.close(() => r()), real.closeAllConnections())) };
}

/** A desk in a process of its own (`agent-desk serve`) on store `home`, listening once this returns: all it does on starting, and one a test can kill. */
export async function deskProcess(home: string, env: NodeJS.ProcessEnv) {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(import.meta.dirname, "../src/cli/main.ts"), "serve", "--port", String(port)], {
    env: { ...process.env, AGENT_DESK_HOME: home, ...env },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = once(child, "exit") as Promise<[number | null, string | null]>;
  // A desk that ends before it listens (its port taken meanwhile) fails the test at once, not at its timeout.
  await Promise.race([
    new Promise<void>((resolve) => child.stdout.on("data", (d: Buffer) => d.toString().includes("http://127.0.0.1") && resolve())),
    exited.then(([code, signal]) => Promise.reject(new Error(`the desk on port ${port} ended before it listened (${signal ?? code})`))),
  ]);
  return { base: `http://127.0.0.1:${port}`, pid: child.pid ?? 0, exited, kill: (signal: NodeJS.Signals) => child.kill(signal) };
}

async function freePort(): Promise<number> {
  const net = await import("node:net");
  const s = net.createServer().listen(0, "127.0.0.1");
  await once(s, "listening");
  const address = s.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise((r) => s.close(r));
  return port;
}

/**
 * A throwaway local server run as a session runs one: a shell this process starts runs `node serve.mjs`,
 * which listens on `host` (a free port) until it is stopped. `title` rewrites its command line, as Chrome
 * does; `argv0` runs it with that one argument instead (its script read from its input); with `child` it
 * starts one more listener under it, under the child's own title if it has one, whose port is `childPort`.
 */
export async function shellListener(
  host = "127.0.0.1",
  throughShell = true,
  { title = "", argv0, child: under }: { title?: string; argv0?: string; child?: { title?: string } } = {},
): Promise<{ port: number; pid: number; childPort?: number; stop: () => Promise<void> }> {
  const dir = tempHome();
  const script = path.join(dir, "serve.mjs");
  fs.writeFileSync(
    script,
    `import { createServer } from "node:http";
import { spawn } from "node:child_process";
if (process.env.LISTENER_TITLE) process.title = process.env.LISTENER_TITLE;
const s = createServer((_q, r) => r.end("ok")).listen(0, ${JSON.stringify(host)}, () => {
  const line = \`\${process.pid} \${s.address().port}\`;
  if (!process.env.LISTENER_CHILD) return console.log(line);
  const c = spawn(process.execPath, process.argv.slice(1), { env: { ...process.env, LISTENER_TITLE: process.env.LISTENER_CHILD_TITLE, LISTENER_CHILD: "" }, stdio: ["ignore", "pipe", "inherit"] });
  c.stdout.once("data", (d) => console.log(\`\${line} \${String(d).trim().split(" ")[1]}\`));
  process.once("SIGTERM", () => (c.kill(), process.exit(0)));
});
`,
  );
  // A title takes the place of the arguments: these leave it room, the child's title too.
  const room = Math.max(title.length, under?.title?.length ?? 0);
  const pad = room ? ["x".repeat(room)] : [];
  const env = { ...process.env, LISTENER_TITLE: title, LISTENER_CHILD: under ? "1" : "", LISTENER_CHILD_TITLE: under?.title ?? "" };
  const run = argv0 === undefined ? `"${process.execPath}" "${script}" ${pad.join(" ")}` : `bash -c 'exec -a "$0" "$1" < "$2"' "${argv0}" "${process.execPath}" "${script}"`;
  // "& wait" keeps the shell as the server's parent, as a shell that runs a server in the background does.
  const child = throughShell
    ? spawn("sh", ["-c", `${run} & wait`], { env, stdio: ["ignore", "pipe", "inherit"] })
    : spawn(process.execPath, [script, ...pad], { env, stdio: ["ignore", "pipe", "inherit"] });
  const line = await new Promise<string>((resolve, reject) => {
    let out = "";
    child.stdout.on("data", (d: Buffer) => {
      out += d;
      if (out.includes("\n")) resolve(out.trim());
    });
    child.on("error", reject);
    child.on("exit", (code) => reject(new Error(`the listener exited (${code}) before it listened`)));
  });
  const [pid, port, childPort] = line.split(" ").map(Number);
  if (!pid || !port || (under && !childPort)) throw new Error(`unexpected listener output ${JSON.stringify(line)}`);
  const exited = new Promise<void>((r) => child.once("exit", () => r()));
  let stopping: Promise<void> | undefined;
  // Idempotent, so a test can stop it midway and again in its `finally`.
  const stop = () => (stopping ??= (process.kill(pid, "SIGTERM"), exited));
  return { port, pid, ...(childPort ? { childPort } : {}), stop };
}

const LONG_ASK_CONTEXT = [
  "## Lo que he mirado",
  "La pregunta ya está abierta en el tablero y la ficha la repite entera, con otra caja de respuesta.",
  "## Lo que cambiaría",
  "- **Sin duplicado:** la pregunta se contesta en un solo sitio.\n- `/compact`, handoff e interrumpir quedan a un clic.",
  "Los he probado en el ordenador y en el móvil.",
].join("\n\n");
/** A long message that ends asking, with an option list that says what each one means, and the question the desk keeps of it. */
export const LONG_ASK = {
  message: `${LONG_ASK_CONTEXT}

¿Hago estos dos cambios en la ficha? Tú eliges:

- Sí, los dos (recomendado): te enseño capturas **antes** de pasarlo a tu desk
- Solo quitar el duplicado: los botones se quedan en \`More\`
- Otra idea: dime cómo lo quieres`,
  question: {
    context: LONG_ASK_CONTEXT,
    text: "¿Hago estos dos cambios en la ficha?",
    after: "Tú eliges:",
    options: ["Sí, los dos (recomendado)", "Solo quitar el duplicado", "Otra idea"],
    optionDescriptions: ["te enseño capturas **antes** de pasarlo a tu desk", "los botones se quedan en `More`", "dime cómo lo quieres"],
  },
};

/** Paragraphs mixing real bold with stars that bold nothing, the same on every run; `bold`: where each real span starts. */
export function markedParagraphs(count: number): { text: string; bold: number[] }[] {
  let state = 20261212;
  const random = (n: number) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state >>> 8) % n;
  };
  const words = ["Borro", "los", "tests", "push", "¿sigo", "the", "v1.2", "branch"];
  const starred = ["src/**/*.snap", "**/*.ts", "dist/**", "**kwargs", "f(**opts)", "2**3", "x ** 2", "`a**b`", "`**kw`", "*.tmp", "un*a*"];
  const pick = (from: string[]) => from[random(from.length)] ?? "";
  return Array.from({ length: count }, () => {
    let text = "";
    const bold: number[] = [];
    let open = false;
    for (let left = 4 + random(14); left > 0 || open; left--) {
      // A span starts and ends at a word, as a session writes it.
      const edge = random(4) === 0 || left <= 0;
      if (edge && !open) bold.push(text.length);
      const word = edge || random(3) > 0 ? pick(words) : pick(starred);
      text += `${edge && !open ? "**" : ""}${word}${["", "", "", ".", "?", ","][random(6)] ?? ""}${edge && open ? "**" : ""}${[" ", " ", "  ", "\n"][random(4)] ?? ""}`;
      if (edge) open = !open;
    }
    return { text: text.trimEnd(), bold };
  });
}

/**
 * A board's text with each card's id taken off its title line (" #a3f9c1" at its end or before " [lock] <session>"):
 * for a test of what a write does besides giving ids, which test/board-ids.test.ts tests.
 */
export const withoutIds = (text: string): string => text.replace(/^([-*+][ \t]+.*?) #(?=[0-9a-f]*[a-f])(?=[0-9a-f]*[0-9])[0-9a-f]{6}(?=(?: \[lock\] \S+)?(?:\r?\n|$))/gm, "$1");

/** A board history line's `what` without what it says of the ids it gave ("; #a3f9c1 given to …", "; gave an id to each card written without one: …"). */
export const whatWithoutIds = (what: string): string => what.replace(/; #[0-9a-f]{6} given to "(?:[^"\\]|\\.)*"/g, "").replace(/; gave an id to each card written without one: .*$/, "");
