import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { filesUnder } from "./sources.ts";
import { tempDir } from "./temp.ts";

/** Runs `body` in a process of its own whose temp dir is `temp`, with tempDir at hand. */
const run = (temp: string, body: string) =>
  spawnSync(process.execPath, ["--input-type=module", "-e", `import * as fs from "node:fs";\nimport { tempDir } from ${JSON.stringify(path.join(import.meta.dirname, "temp.ts"))};\n${body}`], { env: { ...process.env, TMPDIR: temp }, encoding: "utf8" });

describe("a test's temporary directories", () => {
  it("go when the process that made them ends, also by a failure, and nothing beside them or behind their links does", () => {
    const temp = tempDir("agent-desk-test-");
    const others = path.join(temp, "agent-desk-test-Other1");
    const given = path.join(temp, "given");
    for (const dir of [others, given]) (fs.mkdirSync(dir), fs.writeFileSync(path.join(dir, "keep.txt"), "kept"));
    const ran = run(
      temp,
      `const full = tempDir("agent-desk-test-");
      fs.mkdirSync(full + "/a/b", { recursive: true });
      fs.writeFileSync(full + "/a/b/c.txt", "gone");
      fs.symlinkSync(${JSON.stringify(given)}, full + "/a/link");
      const replaced = tempDir("agent-desk-test-");
      fs.rmdirSync(replaced);
      fs.symlinkSync(${JSON.stringify(given)}, replaced);
      fs.rmdirSync(tempDir("agent-desk-test-"));
      console.log(fs.readdirSync(${JSON.stringify(temp)}).length);
      throw new Error("a test failed");`,
    );
    assert.equal(ran.stdout.trim(), "4", "two of its own there while it ran");
    assert.equal(ran.status, 1);
    assert.match(ran.stderr, /a test failed/);
    assert.doesNotMatch(ran.stderr, /left in the temp dir/);
    assert.deepEqual(fs.readdirSync(temp).sort(), ["agent-desk-test-Other1", "given"]);
    for (const dir of [others, given]) assert.deepEqual(fs.readdirSync(dir), ["keep.txt"]);
  });

  it("go once a process a test started stops writing there", () => {
    const temp = tempDir("agent-desk-test-");
    const ran = run(
      temp,
      `import { spawn } from "node:child_process";
      const dir = tempDir("agent-desk-test-");
      const writer = spawn(process.execPath, ["-e", \`const fs = require("node:fs");
        process.on("uncaughtException", () => process.exit()); // its folder is gone
        console.log("writing");
        for (const end = Date.now() + 400; Date.now() < end; ) for (let i = 0; i < 100; i++) fs.writeFileSync(process.argv[1] + "/" + i, "");\`, dir], { stdio: ["ignore", "pipe", "inherit"] });
      writer.stdout.once("data", () => process.exit());`,
    );
    assert.equal(ran.status, 0, ran.stderr);
    assert.deepEqual(fs.readdirSync(temp), []);
  });

  it("are named on stderr when they cannot be removed, the process ending as it would", () => {
    const temp = tempDir("agent-desk-test-");
    const ran = run(temp, `const dir = tempDir("agent-desk-test-"); fs.mkdirSync(dir + "/shut"); fs.writeFileSync(dir + "/shut/file", ""); fs.chmodSync(dir + "/shut", 0o500); tempDir("agent-desk-test-");`);
    const [left, ...more] = fs.readdirSync(temp);
    fs.chmodSync(path.join(temp, left ?? "", "shut"), 0o700);
    assert.deepEqual(more, [], "the others go");
    assert.equal(ran.status, 0, ran.stderr);
    assert.match(ran.stderr, new RegExp(`^left in the temp dir, to remove by hand: ${path.join(temp, left ?? "")}: EACCES`));
  });

  it("are all made by tempDir", () => {
    const makers = filesUnder(import.meta.dirname, /\.[cm]?[jt]s$/).filter((file) => /mkdtemp\w*\(/.test(fs.readFileSync(path.join(import.meta.dirname, file), "utf8")));
    assert.deepEqual(makers, ["temp.ts"], "a directory made with mkdtemp elsewhere stays in the temp dir: use tempDir");
  });
});
