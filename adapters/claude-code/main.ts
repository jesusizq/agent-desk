// Entry point for Claude Code: `agent-desk-claude hook|wait|statusline`. See adapters/claude-code/README.md.
import { spawn } from "node:child_process";
import * as os from "node:os";
import * as path from "node:path";
import { sessionProcess } from "../../src/core/proc.ts";
import { tmuxLocation } from "../../src/core/tmux.ts";
import { type ErrorLog, keepCrashes, reasonOf, sayOnStderr } from "../../src/store/error-log.ts";
import { storeHome } from "../../src/store/paths.ts";
import { Store } from "../../src/store/store.ts";
import { deliverWhileWorking, guardBoardWrite, handleHook, type HookOutput, readHookInput, recordHandoff, transcriptOf, waitForAnswer, waitForDialog, waitForPermission } from "./hooks.ts";
import { freshCommand, metricsFromStatusLine, sessionNameFromStatusLine, settingsFile } from "./statusline.ts";
import { InputError } from "../../src/core/check.ts";
import { readStartCommandRequest } from "../../src/core/start.ts";
import { startCommand, startOffer, toolPath } from "./start.ts";

const WAIT_POLL_MS = 500;
const WAIT_ARM_MS = 10_000;
// Below the hook's configured timeout (hooks/hooks.json), so the waiter ends on its own terms.
const WAIT_MAX_MS = 23 * 3600_000;
const PERMISSION_POLL_MS = 300;
// Below the PermissionRequest hook's timeout in hooks/hooks.json (600 s).
const PERMISSION_WAIT_MS = 590_000;

const CLI = path.join(import.meta.dirname, "..", "..", "src", "cli", "main.ts");
// Branches move with every commit: read again at most every minute; sizes are walked hourly (scan.ts).
const SCAN_EVERY_S = 60;

/** A detached `agent-desk scan`, so measuring folders never delays the end of a turn. */
function startScan(errors: ErrorLog, projectDir: string): void {
  const child = spawn(process.execPath, [CLI, "scan", projectDir, "--if-older-than", String(SCAN_EVERY_S)], { detached: true, stdio: "ignore" });
  child.on("error", (error) => errors.report("adapter", "could not start the worktree scan", error));
  child.unref();
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

/** Hands Claude Code the output, then keeps what failed producing it, never waiting for the log's lock (a short-lived source): Claude Code uses a hook's result only once it exits. */
function finish(out: HookOutput, errors: ErrorLog): never {
  if (out.stdout) process.stdout.write(out.stdout);
  if (out.stderr) process.stderr.write(`${out.stderr}\n`);
  // On exit code 2 stderr is the session's input: the log's own trouble stays out of it.
  if (out.failure) errors.keep("adapter", out.failure, { quiet: out.code === 2 });
  process.exit(out.code);
}

/** What this run does, for the error log: the command, then the hook's event and session once read. */
type Doing = { what: string };

async function main(argv: string[], store: Store, doing: Doing): Promise<void> {
  const [command, ...rest] = argv;
  const input = await readStdin();
  const read = () => {
    const hook = readHookInput(input);
    doing.what = `${command} ${hook.event} (session ${hook.sessionId})`;
    return hook;
  };

  if (command === "hook") {
    const hook = read();
    const ctx = { store, env: process.env, sessionProcess: () => sessionProcess(), startScan: (dir: string) => startScan(store.errors, dir), tmuxLocation: () => tmuxLocation(process.env) };
    if (hook.event === "PreCompact") finish(await recordHandoff(hook, ctx), store.errors);
    const out = handleHook(hook, ctx);
    if (hook.event === "PermissionRequest" && (out.questionId || out.dialog)) {
      const stop = new AbortController();
      for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, () => stop.abort());
      const wait = { pollMs: PERMISSION_POLL_MS, armWithinMs: 0, deadline: Date.now() + PERMISSION_WAIT_MS, signal: stop.signal };
      const decided = out.dialog ? await waitForDialog(hook.sessionId, out.dialog, store, wait) : await waitForPermission(hook.sessionId, out.questionId ?? "", store, wait);
      finish({ ...decided, ...(out.stderr ? { stderr: out.stderr } : {}) }, store.errors);
    }
    finish(out, store.errors);
  }

  if (command === "deliver") {
    finish(deliverWhileWorking(read(), store), store.errors);
  }

  if (command === "guard") {
    finish(guardBoardWrite(read()), store.errors);
  }

  if (command === "wait") {
    const hook = read();
    const stop = new AbortController();
    for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, () => stop.abort());
    // Started by a turn's end, at the same moment as the other Stop hooks: it also reads how they ended it.
    const transcript = hook.event === "Stop" ? transcriptOf(hook) : "";
    const end = transcript ? { transcript, since: new Date(performance.timeOrigin).toISOString() } : undefined;
    finish(await waitForAnswer(hook.sessionId, store, { pollMs: WAIT_POLL_MS, armWithinMs: WAIT_ARM_MS, deadline: Date.now() + WAIT_MAX_MS, signal: stop.signal }, end), store.errors);
  }

  // Asked by the desk when the developer starts a session from the page: what it may start, then the command line.
  if (command === "start-offer") {
    const problems: string[] = [];
    const offer = startOffer(settingsFile(process.env, os.homedir()), problems);
    for (const p of problems) store.errors.report("adapter", p);
    process.stdout.write(JSON.stringify(offer));
    return;
  }

  if (command === "start-command") {
    try {
      const asked = readStartCommandRequest(JSON.parse(input) as unknown, "start request");
      process.stdout.write(JSON.stringify({ argv: startCommand(asked, toolPath(process.env, os.homedir())) }));
    } catch (error) {
      // What this request cannot start goes back to the page in its own words; anything else is a failure.
      if (!(error instanceof InputError)) throw error;
      process.stdout.write(JSON.stringify({ refused: error.message }));
    }
    return;
  }

  if (command === "statusline") {
    // `statusline -- <program> [args…]`: records the metrics, then hands the same input to the
    // program that draws the status line, so the terminal shows exactly what it showed before.
    // The program runs without a shell; a pipeline goes in as `sh -c '…'`.
    const separator = rest.indexOf("--");
    const original = separator < 0 ? [] : rest.slice(separator + 1);
    try {
      const status = JSON.parse(input) as unknown;
      const problems: string[] = [];
      const fresh = freshCommand(settingsFile(process.env, os.homedir()), problems);
      for (const p of problems) sayOnStderr(p); // an unreadable settings file: said where it is read, not a failure of this run
      const metrics = store.mergeMetrics(metricsFromStatusLine(status, fresh));
      const name = sessionNameFromStatusLine(status);
      const session = name ? store.getSession(metrics.sessionId) : undefined;
      if (name && session && session.title !== name) store.updateSession(session.id, (s) => ({ ...s, title: name }));
    } catch (error) {
      store.errors.report("adapter", "status line not recorded", error);
    }
    const [program, ...args] = original;
    if (program === undefined) return;
    const child = spawn(program, args, { stdio: ["pipe", "inherit", "inherit"] });
    child.on("error", (error) => {
      store.errors.report("adapter", `could not run the status-line command ${JSON.stringify(program)}`, error);
      process.exit(1);
    });
    child.stdin.end(input);
    child.on("exit", (code) => process.exit(code ?? 1));
    return;
  }

  process.stderr.write("usage: agent-desk-claude hook | wait | deliver | guard | start-offer | start-command | statusline [-- <status-line command>]  (input on stdin)\n");
  process.exit(2);
}

const argv = process.argv.slice(2);
const doing: Doing = { what: argv[0] ?? "(no command)" };
let errors: ErrorLog | undefined;
try {
  const store = new Store(storeHome());
  errors = store.errors;
  keepCrashes(errors, "adapter");
  await main(argv, store, doing);
} catch (error) {
  // A hook must never break the session: report and exit with a non-blocking code.
  if (errors) errors.report("adapter", doing.what, error);
  else sayOnStderr(reasonOf(error));
  process.exit(1);
}
