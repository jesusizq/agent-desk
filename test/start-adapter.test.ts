import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { EFFORTS, MODELS, startCommand, startOffer, toolPath } from "../adapters/claude-code/start.ts";
import { readStartOffer, startArgv } from "../src/core/start.ts";
import { tempHome } from "./helpers.ts";

const ENTRY = path.join(import.meta.dirname, "..", "bin", "agent-desk-claude");

function settings(value: unknown): string {
  const file = path.join(tempHome(), "settings.json");
  fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  return file;
}

/** A fake `claude` (never Claude Code itself) in a folder of its own. */
function fakeClaude(): string {
  const dir = tempHome();
  fs.writeFileSync(path.join(dir, "claude"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  return dir;
}

describe("Claude Code adapter: starting a session", () => {
  it("offers its fixed models and efforts, as configured those Claude Code's settings name and no other", () => {
    const offer = (value: unknown) => {
      const problems: string[] = [];
      const o = startOffer(settings(value), problems);
      assert.deepEqual(readStartOffer(o, "offer"), o, "an offer the desk takes");
      return [o.defaults, problems.length] as const;
    };
    assert.deepEqual(offer({ model: "opus", effortLevel: "xhigh" }), [{ model: "opus", effort: "xhigh" }, 0]);
    assert.deepEqual(offer({ model: "Sonnet" }), [{ model: "sonnet" }, 0], "no effort set: none named, the tool's own runs");
    assert.deepEqual(offer({ model: "claude-opus-5-5[1m]", effortLevel: "low" }), [{ model: "opus[1m]", effort: "low" }, 0]);
    assert.deepEqual(offer({ model: "some-other-model", effortLevel: "auto" }), [{}, 0], "what it does not offer is not named, and runs as configured");
    assert.deepEqual(offer({ model: "opusplan" }), [{}, 0], "a name holding an alias is not taken for it");
    assert.deepEqual(offer({ model: "claude-sonnet-4-5" }), [{ model: "sonnet" }, 0]);
    assert.deepEqual(offer("{not json"), [{}, 1], "settings it cannot read are said");
    const problems: string[] = [];
    assert.deepEqual(startOffer(path.join(tempHome(), "none.json"), problems).defaults, {});
    assert.deepEqual(problems, [], "no settings file is no problem");
    assert.deepEqual(MODELS.map((m) => m.id), ["opus", "opus[1m]", "sonnet", "sonnet[1m]", "fable"]);
    assert.deepEqual(EFFORTS.map((e) => e.id), ["low", "medium", "high", "xhigh", "max"]);
  });

  it("starts with the session's id, a model and effort only when chosen, and the message last after '--'; resumes by id", () => {
    const asked = { sessionId: "0b1e7a3c-1111-4000-8000-000000000000", model: "sonnet", effort: "max", message: "-x; fix the build" };
    const argv = startCommand(asked, "/opt/claude");
    assert.deepEqual(argv, ["/opt/claude", "--session-id", asked.sessionId, "--model", "sonnet", "--effort", "max", "--", "-x; fix the build"]);
    assert.deepEqual(startArgv(argv, asked, "argv"), argv);
    assert.deepEqual(startCommand({ ...asked, resume: "old-id", message: "" }, "/opt/claude"), ["/opt/claude", "--resume", "old-id", "--model", "sonnet", "--effort", "max"]);
    const untouched = { sessionId: asked.sessionId, message: "fix it" };
    assert.deepEqual(startCommand(untouched, "/opt/claude"), ["/opt/claude", "--session-id", asked.sessionId, "--", "fix it"], "untouched: Claude Code runs as configured");
    assert.deepEqual(startCommand({ ...untouched, effort: "low" }, "/opt/claude"), ["/opt/claude", "--session-id", asked.sessionId, "--effort", "low", "--", "fix it"]);
  });

  it("refuses a model or effort it does not offer, and a message that is only one of Claude Code's command names", () => {
    const asked = { sessionId: "s", model: "opus", effort: "high", message: "go" };
    assert.throws(() => startCommand({ ...asked, model: "gpt-x" }, "/c"), /model: "gpt-x" is not one of/);
    assert.throws(() => startCommand({ ...asked, effort: "auto" }, "/c"), /effort: "auto" is not one of/);
    for (const name of ["update", "doctor", "mcp", "stop"]) assert.throws(() => startCommand({ ...asked, message: name }, "/c"), /own commands/);
    assert.equal(startCommand({ ...asked, message: "update the readme" }, "/c").at(-1), "update the readme");
  });

  it("finds claude on PATH, else in ~/.local/bin, by its absolute path", () => {
    const onPath = fakeClaude();
    assert.equal(toolPath({ PATH: `relative:${onPath}` }, tempHome()), path.join(onPath, "claude"));
    const home = tempHome();
    fs.mkdirSync(path.join(home, ".local", "bin"), { recursive: true });
    fs.writeFileSync(path.join(home, ".local", "bin", "claude"), "#!/bin/sh\n", { mode: 0o700 });
    assert.equal(toolPath({ PATH: "/nonexistent" }, home), path.join(home, ".local", "bin", "claude"));
    assert.throws(() => toolPath({ PATH: "/nonexistent" }, tempHome()), /not found/);
  });

  it("answers the desk through its program: the offer, the command, and a refusal in its own words", () => {
    const claudeDir = fakeClaude();
    const config = tempHome();
    fs.writeFileSync(path.join(config, "settings.json"), JSON.stringify({ model: "fable", effortLevel: "medium" }));
    const env = { PATH: `${claudeDir}:${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: tempHome(), AGENT_DESK_HOME: tempHome(), CLAUDE_CONFIG_DIR: config };
    const run = (command: string, input = "") => JSON.parse(execFileSync(ENTRY, [command], { env, input, encoding: "utf8" })) as Record<string, unknown>;
    assert.deepEqual(readStartOffer(run("start-offer"), "offer").defaults, { model: "fable", effort: "medium" });
    const asked = { sessionId: "0b1e7a3c-2222-4000-8000-000000000000", model: "fable", effort: "medium", message: "hola;" };
    assert.deepEqual(startArgv(run("start-command", JSON.stringify(asked)).argv, asked, "argv"), [path.join(claudeDir, "claude"), "--session-id", asked.sessionId, "--model", "fable", "--effort", "medium", "--", "hola;"]);
    const untouched = { sessionId: asked.sessionId, message: "hola;" };
    assert.deepEqual(startArgv(run("start-command", JSON.stringify(untouched)).argv, untouched, "argv"), [path.join(claudeDir, "claude"), "--session-id", asked.sessionId, "--", "hola;"]);
    assert.match(String(run("start-command", JSON.stringify({ ...asked, message: "doctor" })).refused), /own commands/);
  });
});
