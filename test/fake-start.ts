// A fake for starting sessions: an adapter program `agent-desk-test` in a bin folder of its own, the tool it
// starts (a script that records its arguments and folder, then ends, or stays when its message says
// "[stay]"), a projects folder, and a private tmux server on a socket in the same temporary folder. Nothing
// here reaches the developer's tmux, a real tool or ~/Projects.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { isAlive, procInfo } from "../src/core/proc.ts";
import { adaptersIn, type StartSetup } from "../src/server/start.ts";
import { isCode } from "../src/store/fsx.ts";

export type Run = { argv: string[]; cwd: string };
export type FakeStart = { dir: string; tool: string; socket: string; projects: string; setup: StartSetup; runs: () => Run[]; tmux: (...args: string[]) => string; close: () => Promise<void> };

export const FAKE_OFFER = {
  tool: "Test",
  models: [
    { id: "big", label: "Big" },
    { id: "small", label: "Small" },
  ],
  efforts: [
    { id: "low", label: "low" },
    { id: "high", label: "high" },
  ],
  defaults: { model: "big", effort: "high" },
};

/** `tool`: the name the fake adapter gives its tool (the provider the sessions it may resume were recorded from). */
export function fakeStart(tool_ = FAKE_OFFER.tool): FakeStart {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-desk-start-"));
  const bin = path.join(dir, "bin");
  const projects = path.join(dir, "Projects");
  fs.mkdirSync(bin);
  fs.mkdirSync(projects);
  const tool = path.join(dir, "fake-tool");
  const log = path.join(dir, "runs.jsonl");
  const socket = path.join(dir, "tmux.sock");
  fs.writeFileSync(
    tool,
    `#!${process.execPath}
require("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }) + "\\n");
if (String(process.argv.at(-1)).includes("[stay]")) setTimeout(() => {}, 60000);
`,
    { mode: 0o700 },
  );
  fs.writeFileSync(
    path.join(bin, "agent-desk-test"),
    `#!${process.execPath}
const [command] = process.argv.slice(2);
if (command === "start-offer") process.stdout.write(${JSON.stringify(JSON.stringify({ ...FAKE_OFFER, tool: tool_ }))});
else if (command === "start-command") {
  let input = "";
  process.stdin.on("data", (b) => (input += b));
  process.stdin.on("end", () => {
    const a = JSON.parse(input);
    if (a.message === "refuse me") return process.stdout.write(JSON.stringify({ refused: "the fake adapter refuses this message" }));
    const argv = [${JSON.stringify(tool)}, ...(a.resume ? ["--resume", a.resume] : ["--session-id", a.sessionId]), ...(a.model ? ["--model", a.model] : []), ...(a.effort ? ["--effort", a.effort] : []), ...(a.message ? ["--", a.message] : [])];
    process.stdout.write(JSON.stringify({ argv }));
  });
} else process.exit(2);
`,
    { mode: 0o700 },
  );
  // Not an adapter (no agent-desk- prefix), so never asked.
  fs.writeFileSync(path.join(bin, "agent-desk"), "#!/bin/sh\nexit 3\n", { mode: 0o700 });
  const tmux = (...args: string[]) => execFileSync("tmux", ["-S", socket, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return {
    dir,
    tool,
    socket,
    projects,
    setup: { starters: adaptersIn(bin), projects, tmux: { socket } },
    // A read can see part of a run's line while its tool still writes it: only a line its newline ended is a run.
    runs: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").slice(0, -1).map((l) => JSON.parse(l) as Run) : []),
    tmux,
    close: async () => {
      // kill-server returns before the server and its windows' tools have ended, and a tool still starting writes
      // runs.jsonl into the folder being removed: each is ended here, and waited for.
      const running = (args: string[]) => tmuxPids(tmux, args).flatMap((pid) => procInfo(pid) ?? []);
      const tools = running(["list-panes", "-a", "-F", "#{pane_pid}"]);
      const server = running(["display-message", "-p", "#{pid}"]);
      for (const { pid, start } of tools) {
        try {
          if (isAlive(pid, start)) process.kill(pid, "SIGKILL");
        } catch (error) {
          if (!isCode(error, "ESRCH")) throw error; // ended by itself since the look: nothing to stop
        }
      }
      try {
        tmux("kill-server");
      } catch {
        // no server left on this private socket: nothing to stop
      }
      await until(() => [...tools, ...server].every(({ pid, start }) => !isAlive(pid, start)));
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** The pids a tmux command prints, one a line; none when no server runs on the socket. */
function tmuxPids(tmux: (...args: string[]) => string, args: string[]): number[] {
  try {
    return tmux(...args).trim().split("\n").filter(Boolean).map(Number);
  } catch {
    return []; // no server on this private socket: no process of its own left
  }
}

/** Waits until `check` holds, polling every 50 ms, for at most `ms`. */
export async function until(check: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** The private tmux server and fake tool of fakeStart: refused unless both live in its own temporary folder. */
export function proveFake(f: FakeStart): void {
  assert.ok(f.socket.startsWith(f.dir) && f.tool.startsWith(f.dir) && f.dir.includes("agent-desk-start-"), "the socket and the tool are the test's own");
  assert.ok(f.setup.tmux.socket === f.socket);
}

