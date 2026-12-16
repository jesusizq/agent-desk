// A private tmux server for one test, on a socket of its own, running a stand-in for a tool's terminal program
// (FAKE_TUI) and a desk of its own: nothing here reaches the developer's tmux server or store.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import type { Session, TypedInput } from "../src/core/model.ts";
import { procInfo } from "../src/core/proc.ts";
import { serve, tempHome, testStore } from "./helpers.ts";

/** How Claude Code describes its input line, which FAKE_TUI draws. */
export const INPUT: TypedInput = { marks: [">", "❯"], rule: "─", commands: ["/", "!", "#", "&"], completes: ["@"] };

/** Whether `program` runs (asked its version with `args`). */
export function installed(program: string, ...args: string[]): boolean {
  try {
    execFileSync(program, args, { stdio: "ignore" });
    return true;
  } catch {
    return false; // not installed: the tests that need it are skipped, saying why
  }
}
export const hasTmux = () => installed("tmux", "-V");

/**
 * A stand-in for a tool's terminal program: asks for bracketed pastes and draws its input line between rules
 * across the pane, `mark` then what it holds (`held`, then what it is sent) or, while empty, a suggestion drawn
 * dim (`mode` "sends"; "bare" draws none); Enter sends the line (empties it), but in `mode` "sticky", which
 * draws no suggestion either; in `mode` "stops" it stops itself (as Ctrl+Z does) once it reads something; every
 * byte it receives goes to `out`.
 */
const FAKE_TUI = String.raw`
import fs from "node:fs";
const [out, mark, held = "", mode = "sends"] = process.argv.slice(2);
process.stdin.setRawMode(true);
let line = held;
const draw = () => {
  const rule = "─".repeat(process.stdout.columns);
  const shown = line === "" ? mark + (mode === "sends" ? " \x1b[2mRun the tests again\x1b[0m" : " ") : mark + " " + line.replace(/\n/g, "\r\n");
  process.stdout.write("\x1b[2J\x1b[H\x1b[?2004h● Done.\r\n" + rule + "\r\n" + shown + "\r\n" + rule + "\r\n  ? for shortcuts");
};
draw();
process.stdin.on("data", (d) => {
  fs.appendFileSync(out, d);
  const s = d.toString().replace(/\x1b\[20[01]~/g, "");
  line = mode !== "sticky" && s.includes("\r") ? "" : line + s.replace(/\r/g, "\n");
  draw();
  if (mode === "stops") process.kill(process.pid, "SIGSTOP");
});
fs.writeFileSync(out + ".pid", String(process.pid));
`;

/** A private tmux server on a socket of its own, for one test: `tmux` runs against it, `close` kills it and the desk. */
export async function privateTmux(name: string) {
  const dir = tempHome();
  const socket = path.join(dir, "tmux.sock");
  const tmux = (...args: string[]) => execFileSync("tmux", ["-S", socket, ...args], { encoding: "utf8", env: { ...process.env, TMUX: "" } });
  const script = path.join(dir, "fake-tui.mjs");
  fs.writeFileSync(script, FAKE_TUI);
  const store = testStore();
  const { base, close } = await serve(store);
  const secret = store.secret();
  const post = (route: string, body: unknown) => fetch(base + route, { method: "POST", headers: { "Content-Type": "application/json", Origin: base, "X-Agent-Desk-Secret": secret }, body: JSON.stringify(body) });
  /** The fake program's command line, keeping what it receives in `out`. */
  const fake = (out: string, ...args: string[]) => `${process.execPath} ${script} ${out} ${args.map((a) => `'${a}'`).join(" ")}`;
  tmux("new-session", "-d", "-s", name, "-x", "120", "-y", "20", `exec ${fake(path.join(dir, "first"), ">")}`);
  // Private: a server of this test's own socket, holding only the session it started.
  assert.notEqual(socket, process.env.TMUX?.split(",")[0]);
  assert.deepEqual(tmux("list-sessions", "-F", "#{session_name}").trim().split("\n"), [name]);
  const first = tmux("list-panes", "-t", `${name}:0`, "-F", "#{pane_id}").trim();
  /** Registers session `id` as the fake program writing to `out` in pane `at`, once it drew its screen. */
  const session = async (id: string, at: string, out: string, extra: Partial<Session> = {}) => {
    while (!fs.existsSync(`${out}.pid`) || !tmux("capture-pane", "-p", "-t", at).includes("for shortcuts")) await new Promise((r) => setTimeout(r, 50));
    const pid = Number(fs.readFileSync(`${out}.pid`, "utf8"));
    const panePid = Number(tmux("display-message", "-p", "-t", at, "#{pane_pid}").trim());
    store.upsertSession({ id, provider: "Test", project: { name: "shop", dir: "/work/shop" }, state: "working", takesMessagesWhileWorking: true, typedInput: INPUT, process: { pid, start: procInfo(pid)?.start ?? "", ancestors: panePid === pid ? [] : [panePid] }, tmux: { socket, pane: at, clients: [] }, ...extra });
    return pid;
  };
  const received = (out: string) => (fs.existsSync(out) ? fs.readFileSync(out, "utf8") : "");
  return { dir, socket, tmux, fake, store, post, first, session, received, close: async () => {
    tmux("kill-server");
    await close();
  } };
}
