import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { codePointOf, hiddenIn } from "../src/web/input-rules.js";

const ROOT = path.join(import.meta.dirname, "..");
/** Pictures and packages, not text: decided by name, and any other file holding a NUL byte. */
const BINARY = /\.(?:png|avif|webp|jpe?g|gif|ico|vsix|woff2?|ttf|zip|gz|wasm)$/i;

/** Every text file git tracks under src, test, bin, adapters and scripts, and at the root: ignored, generated files stay out. */
function trackedText(): string[] {
  const listed = execFileSync("git", ["ls-files", "-z", "--", "src", "test", "bin", "adapters", "scripts", ":(glob)*"], { cwd: ROOT, encoding: "utf8" });
  return listed
    .split("\0")
    .filter((file) => file !== "" && !BINARY.test(file) && fs.existsSync(path.join(ROOT, file)))
    .filter((file) => !fs.readFileSync(path.join(ROOT, file)).includes(0));
}

describe("source text", () => {
  it("lists the repository's text files, scripts, Markdown and JSON included, and no picture", () => {
    const files = trackedText();
    for (const file of ["bin/agent-desk", "bin/run-ts", "scripts/verify", "adapters/vscode/pack.mts", "adapters/claude-code/instructions.md", "package.json", "tsconfig.web.json", "AGENTS.md", "src/web/input-rules.js", "test/source-text.test.ts"]) assert.ok(files.includes(file), file);
    assert.ok(!files.some((file) => /\.png$/.test(file) || file.includes("/out/")), "no picture, no generated file");
  });

  it("holds no literal hidden character in a text file, only its escape: a reader or a review sees what the code compares", () => {
    const found = trackedText().flatMap((file) => {
      const text = fs.readFileSync(path.join(ROOT, file), "utf8");
      return hiddenIn(text)
        .filter(({ char }) => !"\n\r\t".includes(char))
        .map(({ at, char }) => `${file}:${text.slice(0, at).split("\n").length} ${codePointOf(char)}`);
    });
    assert.deepEqual(found, [], "write each as an escape (\\u{FEFF})");
  });
});
