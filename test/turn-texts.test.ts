// What Claude writes in a session reaches its conversation once, in order, whatever moment its hooks are killed at.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { Store } from "../src/store/store.ts";
import { entriesFrom } from "../adapters/claude-code/transcript.ts";
import { longTurnLines } from "./fixtures/transcript.ts";
import { tempHome } from "./helpers.ts";

/** Seeds of the sessions run; more by hand: `FUZZ_SEEDS=100-160 npm test -- test/turn-texts.test.ts`. */
const [FIRST = 1, LAST = FIRST] = (process.env.FUZZ_SEEDS ?? "1-4").split("-").map(Number);
const EVENTS = 22;
const WORKER = path.join(import.meta.dirname, "fixtures", "worker.ts");

/** Numbers from 0 to below `n`, the same for the same seed (mulberry32). */
function randomOf(seed: number): (n: number) => number {
  let a = seed;
  return (n) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * n);
  };
}

/** One thing said in a session: a text of Claude's, a prompt (which its hook, killed, may not have kept) or a message from the desk. `end`: the byte of the transcript its entry ends at. */
type Said = { from: "claude" | "developer"; text: string; mayMiss?: boolean; end?: number };

/** `said` as compared: Claude's texts between two others joined, as an end's message is one entry, its texts several when another hook adds them as steps. */
function joined(said: readonly Said[]): string[] {
  const out: string[] = [];
  let open = false;
  for (const { from, text } of said) {
    const one = text.replaceAll("\n", "");
    if (from === "claude" && open) out.push((out.pop() ?? "") + one);
    else out.push(one);
    open = from === "claude";
  }
  return out;
}

/** Runs a random session of hook processes, some killed at a random file operation, then one whole prompt; what each step did, and how many were killed. */
async function runSession(seed: number): Promise<{ log: string[]; killed: number }> {
  const random = randomOf(seed);
  const store = new Store(tempHome());
  const transcript = path.join(tempHome(), "cc-1.jsonl");
  const lines = longTurnLines();
  const log: string[] = [];
  /** All said, in the order it happened; `said`, how many are Claude's. */
  const expected: Said[] = [];
  let [killed, said, prompts] = [0, 0, 0];
  /** Whether a hook run whole read all said so far: the conversation holds it. */
  let read = true;
  /** What of the transcript Claude Code has still to write. */
  let behind = Buffer.alloc(0);
  let written = 0;
  /** A refused turn's message whose Stop hook was killed, while no line closes it. */
  let cut: string | undefined;
  /** Writes lines, the first of them the entry of the texts just said, if any; not `all`, up to a random byte. */
  const write = (text: string, all = true) => {
    const end = written + behind.length + Buffer.byteLength(text.slice(0, text.indexOf("\n")));
    if (text !== "") for (const e of expected) if (e.from === "claude") e.end ??= end;
    const bytes = Buffer.concat([behind, Buffer.from(text)]);
    const now = all ? bytes.length : random(bytes.length + 1);
    fs.appendFileSync(transcript, bytes.subarray(0, now));
    behind = bytes.subarray(now);
    written += now;
  };
  const unwritten = () => expected.findIndex((e) => e.end !== undefined && e.end > written);
  /** Lines of Claude Code's own that may follow any text. */
  const noise = () => (random(3) === 0 ? lines.attached() : "") + (random(3) === 0 ? lines.summed() : "");
  const step = (...said: string[]) => lines.said(...said) + noise() + lines.call();
  /** Runs a hook; whether it ran whole. */
  const hook = async (name: string, extra: object, mayDie = true): Promise<boolean> => {
    const at = mayDie && random(3) > 0 ? 1 + random(name === "Stop" ? 160 : 60) : 0;
    const input = JSON.stringify({ session_id: "cc-1", cwd: "/work/shop", transcript_path: transcript, hook_event_name: name, ...extra });
    const child = spawn(process.execPath, [WORKER, store.paths.home, `hook-killed-${at}`, input], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => (stderr += d));
    const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>((resolve, reject) => child.on("error", reject).on("close", (c, s) => resolve([c, s])));
    assert.ok(code === 0 || signal === "SIGKILL", `seed ${seed}, ${name}: ${stderr}`);
    if (signal) killed++;
    log.push(signal ? `${name} killed at ${at}` : name);
    return signal === null;
  };
  const conversation = (): Said[] => store.listMessages("cc-1").map((m) => ({ from: m.from === "session" ? "claude" : "developer", text: m.text }));
  const check = () => {
    const held = conversation();
    const all = expected.filter((e) => !e.mayMiss || held.some((h) => h.from === e.from && h.text === e.text));
    const at = `seed ${seed}: ${log.join(", ")}`;
    assert.deepEqual(joined(held), joined(all), at);
    assert.equal(store.getSession("cc-1")?.messageCount, held.length, at);
  };
  /** One to three texts of one entry, few enough of them different that many are said again. */
  const texts = () => {
    const now = Array.from({ length: 1 + random(3) }, (_, n) => ["[Done.]", "[Running the tests again.]", "[Año: ñandú 😀]", `[Step ${said + n}.]`][random(4)] ?? "");
    said += now.length;
    expected.push(...now.map((text) => ({ from: "claude" as const, text })));
    read = false;
    return now;
  };
  const called = () => hook("PostToolUse", { tool_name: "Bash", tool_input: { command: "npm test" } });
  /** Types a prompt, after what is written by then; the line it has in the transcript once the session takes it. */
  const type = async (mayDie = true): Promise<string> => {
    if (random(2) > 0 || !mayDie) write("");
    const left = unwritten(); // its entry still behind, a text comes after the prompt
    const text = `prompt ${prompts++}`;
    const whole = await hook("UserPromptSubmit", { prompt: text }, mayDie);
    expected.splice(left < 0 ? expected.length : left, 0, { from: "developer", text, mayMiss: !whole });
    read ||= whole && left < 0;
    return lines.prompt(text);
  };
  const prompt = async (mayDie = true) => write(await type(mayDie));
  /** A message from the desk, sent once all said is in the conversation, or else where what a killed hook or a line behind left out stops. */
  const fromDesk = (text: string) => {
    let held = conversation().filter((h) => h.from === "claude").map((h) => h.text.replaceAll("\n", "")).join("").length;
    store.addMessage({ sessionId: "cc-1", from: "developer", text, via: "desk" });
    const left = expected.findIndex((e) => e.from === "claude" && (held -= e.text.length) < 0);
    assert.ok(left < 0 || !read, `seed ${seed}: a hook run whole left a text out: ${log.join(", ")}`);
    expected.splice(left < 0 ? expected.length : left, 0, { from: "developer", text });
    log.push(text);
  };
  const resume = async () => {
    await hook("SessionStart", { source: "resume" });
    await prompt();
  };

  await hook("SessionStart", { source: "startup" }, false);
  await prompt();
  for (let i = 0; i < EVENTS; i++) {
    const what = random(18);
    const open = cut; // only until a line closes it
    if (what !== 6) cut = undefined;
    if (what < 6) {
      write(step(...texts()), random(2) > 0);
      const whole = await Promise.all(Array.from({ length: 1 + Number(random(4) === 0) }, called));
      read ||= behind.length === 0 && whole.includes(true);
    } else if (what < 7) fromDesk(`desk ${i}`);
    else if (what < 12) {
      write(""); // what came before was written while Claude thought
      const now = texts();
      write(lines.said(...now) + noise(), random(2) > 0);
      // Typed while its Stop hooks start: the session takes it once they let the turn end.
      const typed = random(2) > 0 ? await type() : undefined;
      const refused = random(4) === 0; // by another Stop hook, before the desk's has run
      if (refused) write(lines.refused() + noise());
      const late = random(4) === 0 ? called() : undefined;
      const message = now.join("\n");
      const whole = await hook("Stop", { last_assistant_message: message });
      await late;
      // Its entry behind, the same as one whose Stop hook was killed is taken for that one: it is added once its entry comes.
      read ||= whole && (unwritten() < 0 || message !== open);
      if (refused || random(2) > 0) {
        write((refused ? "" : lines.refused()) + (typed ?? ""));
        if (!whole && typed === undefined) cut = message;
      } else {
        write(random(2) > 0 ? lines.over() : "");
        if (typed === undefined) await prompt();
        else write(typed);
      }
    } else if (what < 13) {
      log.push("died");
      write(lines.said(...texts()) + noise());
      await resume();
    } else if (what < 15) {
      log.push("interrupted");
      write(lines.said(...texts()) + noise() + (random(2) > 0 ? lines.interrupted() : ""));
      if (await hook("SessionEnd", { reason: "clear" })) check();
      await resume();
    } else if (what < 17) {
      log.push("mid-turn");
      write(step(...texts()), random(2) > 0);
      const [typed] = await Promise.all([type(), called()]);
      write(typed);
    } else {
      log.push("notice");
      write(lines.notice("[Done.]") + noise() + (random(2) > 0 ? lines.over() : ""));
      await prompt();
    }
  }
  write(lines.over());
  await prompt(false);
  check();
  return { log, killed };
}

describe("a session's texts under killed hooks", () => {
  it("finds an entry by its id wherever it lies in the steps its transcript is scanned back in", () => {
    const transcript = path.join(tempHome(), "cc-1.jsonl");
    const marked = `${JSON.stringify({ uuid: "marked" })}\n`;
    for (let after = 64 * 1024 - 30; after <= 64 * 1024; after++) {
      const pad = JSON.stringify({ pad: "" }).length + 1;
      fs.writeFileSync(transcript, `${JSON.stringify({ uuid: "before" })}\n${marked}${JSON.stringify({ pad: "x".repeat(after - pad) })}\n`);
      assert.deepEqual(entriesFrom(transcript, "marked")?.map((e) => e.uuid), ["marked", undefined], `${after} bytes after it`);
    }
    assert.equal(entriesFrom(transcript, "none"), undefined);
  });

  it("adds each once, in its place among the prompts and the desk's messages, a text said again again, with the hooks killed at any file operation", async (t) => {
    const runs = await Promise.all(Array.from({ length: LAST - FIRST + 1 }, (_, i) => runSession(FIRST + i)));
    const killed = runs.reduce((n, r) => n + r.killed, 0);
    t.diagnostic(`${runs.reduce((n, r) => n + r.log.length, 0)} steps, ${killed} hooks killed`);
    assert.ok(killed > runs.length * 3, `only ${killed} hooks were killed`);
  });
});
