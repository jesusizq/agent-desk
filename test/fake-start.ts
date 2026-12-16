// A fake for starting sessions: an adapter program `agent-desk-test` in a bin folder of its own, the tool it
// starts (a script that records its arguments and folder, then ends, or stays when its message says
// "[stay]"), a projects folder, and a private tmux server on a socket in the same temporary folder. Nothing
// here reaches the developer's tmux, a real tool or ~/Projects.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { adaptersIn, type StartSetup } from "../src/server/start.ts";

export type Run = { argv: string[]; cwd: string };
export type FakeStart = { dir: string; tool: string; socket: string; projects: string; setup: StartSetup; runs: () => Run[]; tmux: (...args: string[]) => string; close: () => void };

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
    runs: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Run) : []),
    tmux,
    close: () => {
      try {
        tmux("kill-server");
      } catch {
        // no server left on this private socket: nothing to stop
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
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

