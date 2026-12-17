import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import ts from "typescript";
import { filesUnder } from "./sources.ts";

// CLAUDE.md › Hard constraints: a provider enters only through its adapter in adapters/<provider>/, so the
// core (src/ and bin/ but the adapters' own `agent-desk-<adapter>` entries) names none and imports none.
const ROOT = path.join(import.meta.dirname, "..");
const BINARY = /\.(?:png|jpe?g|gif|webp|ico|woff2?)$/;
const under = (dir: string, name: RegExp) => filesUnder(path.join(ROOT, dir), name).map((file) => path.join(dir, file));
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8");
const ADAPTER_ENTRIES = under("bin", /^agent-desk-/);
const CORE = [...under("src", /./), ...under("bin", /./).filter((file) => !ADAPTER_ENTRIES.includes(file))].filter((file) => !BINARY.test(file));
/** A shell script: bin/ and scripts/ hold them without an extension. */
const SHELL = /^(?:bin|scripts)\/[^./]+$/;
/** Code that ships or runs outside an adapter, the page's inline modules included; test/ is left out, as an adapter's tests import it. */
const NOT_ADAPTER_CODE = [...CORE, ...under("scripts", /./)].filter((file) => /\.(?:[cm]?[jt]s|html)$/.test(file) || SHELL.test(file));

/** The word alone or as one part of an identifier (isAider, AIDER_HOME), never inside another word (raider, decline). */
function asWord(word: string): RegExp {
  const capitalised = `${word.slice(0, 1).toUpperCase()}${word.slice(1)}`;
  return new RegExp(`(?<![A-Za-z])${word}s?(?![a-z])|${capitalised}s?(?![a-z])|(?<![A-Z])${word.toUpperCase()}S?(?:(?![A-Z])|(?=[A-Z][a-z]))`);
}

/** Each provider as a word or inside an identifier, path or package name, in any case. */
const PROVIDERS: readonly { name: string; pattern: RegExp }[] = [
  { name: "Claude", pattern: /claude/i },
  { name: "Anthropic", pattern: /anthropic/i },
  { name: "OpenAI", pattern: /openai/i },
  { name: "Codex", pattern: /codex/i },
  { name: "Gemini", pattern: /gemini/i },
  { name: "Copilot", pattern: /copilot/i },
  { name: "Windsurf", pattern: /windsurf/i },
  { name: "Mistral", pattern: /mistral/i },
  { name: "Ollama", pattern: /ollama/i },
  { name: "Grok", pattern: /grok/i },
  { name: "xAI", pattern: new RegExp(`${asWord("xai").source}|(?<![A-Za-z])xAI(?![a-z])`) },
  { name: "OpenCode", pattern: /opencode/i },
  { name: "Aider", pattern: asWord("aider") },
  { name: "Cline", pattern: asWord("cline") },
  { name: "Kiro", pattern: asWord("kiro") },
  // The product, not the CSS property, a style's `cursor` or the text caret: its name, its folders, its CLI or its variables.
  { name: "Cursor", pattern: /\bCursor(?![a-z])|(?<![\w)\]?!])\.cursor(?:rules|ignore|indexingignore|-server)?(?![\w-])|cursor[-_]agent|\bCURSOR_/ },
  { name: "Google's SDK", pattern: /@google\/(?:genai|generative-ai)/ },
  // Not `opus`: the audio codec the dictation records in.
  { name: "a provider's model", pattern: /\b(?:sonnet|haiku)\b|gpt-\d/i },
];

/** The providers a text names. */
function providersIn(text: string): string[] {
  return PROVIDERS.filter(({ pattern }) => pattern.test(text)).map(({ name }) => name);
}

/** The adapters folder named in code at all, however a path to it is built: guessing the path's shape always left holes. */
const ADAPTERS_FOLDER = /(?<![\w$-])adapters(?![\w-])/;

/** A line's code, without its comment: `#` in a shell script, `//`, `/* *\/` and `<!-- -->` elsewhere. Not
 * quote-aware (a ` #` or ` //` inside a string hides the rest of its line) and code after a comment closing on
 * a line that starts with `*` is missed. */
function codeOf(file: string, line: string): string {
  const text = line.trim().replace(/^(?:\/\*.*?\*\/\s*|<!--.*?-->\s*|\*\/\s*)+/, "");
  if (SHELL.test(file)) return text.startsWith("#") ? "" : text.replace(/\s#.*$/, "");
  return /^(?:\/\/|\/\*|\*|<!--)/.test(text) ? "" : text.replace(/\s\/\/.*$/, "");
}

/** The lines of `source`, a file under ROOT, whose code names the adapters folder: to import, run or read from it. */
function adapterRefs(file: string, source: string): string[] {
  return source
    .split("\n")
    .map((line) => codeOf(file, line))
    .filter((code) => ADAPTERS_FOLDER.test(code));
}

/**
 * Each use of a browser's storage in a page's module that could write it, or hand it to what would: its code, a write's
 * up to its key. Read as code, not by the line: a string may hold what looks like a comment.
 */
function storageWrites(source: string): string[] {
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    // Also by its owner's name: window.localStorage, window["localStorage"].
    const inBrackets = ts.isStringLiteralLike(node) && ts.isElementAccessExpression(node.parent);
    if (!(ts.isIdentifier(node) || inBrackets) || !/^(?:local|session)Storage$/.test(node.text)) return;
    const storage = inBrackets || (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) ? node.parent : node;
    const use = storage.parent;
    const call = use.parent;
    if (ts.isPropertyAccessExpression(use) && ts.isCallExpression(call) && call.expression === use) {
      if (use.name.text !== "getItem" && use.name.text !== "removeItem") out.push(`${use.getText()}(${call.arguments[0]?.getText() ?? ""}`);
    } else if (!ts.isCallExpression(use) || use.expression.getText() !== "Object.keys") out.push(use.getText());
  };
  visit(ts.createSourceFile("page.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS));
  return out;
}

/** Whether a launcher in bin/ runs a file under adapters/, as an adapter's own entry must. */
function runsAnAdapter(file: string, source: string): boolean {
  return adapterRefs(file, source).some((code) => /^exec\s/.test(code) && /(?<![\w-])adapters\/[\w-]+\//.test(code));
}

/** The only code outside adapters/ that names the folder, each line exactly. */
const NAMES_ADAPTERS: readonly { file: string; line: string; reason: string }[] = [
  {
    file: "src/project/busy.ts",
    line: 'const DESK_PARTS = ["src", "adapters", "bin"].map((p) => `${path.join(DESK_ROOT, p)}${path.sep}`);',
    reason: "lists the desk's own folders to recognise its helper processes; it runs nothing from them",
  },
];

describe("architecture", () => {
  it("finds each provider as a word, identifier, path or package, and leaves CSS cursors and plain words alone", () => {
    for (const named of [
      'import Anthropic from "@anthropic-ai/sdk";',
      'import OpenAI from "openai";',
      'import { GoogleGenAI } from "@google/genai";',
      'provider: "Claude Code",',
      "const isClaude = env.CLAUDE_PROJECT_DIR !== undefined;",
      "~/.codex/sessions",
      "class GeminiCli {}",
      "github-copilot-chat",
      "Windsurf",
      "mistralai",
      "ollama run",
      'import { XAI } from "xai-sdk";',
      "@ai-sdk/xai",
      "env.XAI_API_KEY",
      "~/.config/opencode",
      "OpenCode",
      "Aider",
      "~/.aider.conf.yml",
      "const isAider = true;",
      "AIDER_MODEL",
      "Cline",
      "roo-cline",
      "class ClineProvider {}",
      "~/.kiro/steering",
      "Kiro",
      "KIRO_HOME",
      "Cursor",
      "~/.cursor/rules",
      'path.join(home, ".cursor", "rules")',
      "~/.cursorrules",
      "env.CURSOR_TRACE_ID",
      "cursor-agent",
      "cursor_agent",
      "~/.cursor-server",
      ".cursorignore",
      ".cursorindexingignore",
      "const USE_XAI = true;",
      "isXAI",
      "xaiClient",
      "createXai(",
      "xAI",
      "class XAIClient {}",
      "XAIProvider",
      "Aiders",
      "Clines",
      "CursorAgent",
      'model: "sonnet"',
      "haiku",
      "gpt-4o",
    ]) assert.equal(providersIn(named).length, 1, named);
    for (const fine of [
      ".a { cursor: pointer; }",
      'el.style.cursor = "grab";',
      "x[0].cursor; f().cursor; this.cursor; e.cursor-pointer",
      "state?.cursor; .cursor-grab { }; row!.cursor",
      "MAXAIDS TAXAIRate RAIDERSOn DECLINEReason KIROV",
      "taxai_rate",
      "// keeps the cursor at the end of the text",
      "const req = store.openCursor(); // an IDBCursor",
      "raider braider RAIDERS BRAIDER",
      "decline incline inclined Decline DECLINE INCLINE",
      "kirov Kirov hikiro",
      "maximal taxation, an opening code",
      'mimeType: "audio/webm;codecs=opus"',
      "the session's provider, as its adapter names it",
      "agent-desk-<adapter> hook",
    ]) assert.deepEqual(providersIn(fine), [], fine);
  });

  it("finds the adapters folder in every way code reaches it, and leaves comments, prose and the core's own paths alone", () => {
    for (const [file, named] of [
      ["src/core/a.ts", 'import { hook } from "../../adapters/claude-code/hooks.ts";'],
      ["src/core/a.ts", 'export * from "../../adapters/x/main.ts";'],
      ["src/core/a.ts", 'const m = await import("../../adapters/x/main.ts");'],
      ["src/core/a.ts", 'const m = require("../../adapters/x/main.ts");'],
      ["src/core/a.ts", 'import "../../adapters/x/side-effect.ts";'],
      ["src/core/a.ts", 'import {\n  a,\n} from\n  "../../adapters/x/a.ts";'],
      ["src/core/a.ts", 'const u = new URL("../../adapters/x/main.ts", import.meta.url);'],
      ["src/core/a.ts", "const m = await import(`${root}/adapters/x/main.ts`);"],
      ["src/core/a.ts", 'const m = await import(path.join(root, "adapters/x/main.ts"));'],
      ["src/core/a.ts", 'import.meta.resolve("../../adapters/x/main.ts");'],
      ["src/core/a.ts", 'spawn(process.execPath, [path.join(ROOT, "adapters", "claude-code", "main.ts")]);'],
      ["src/core/a.ts", 'const dir = path.join(root, "..", "adapters");'],
      ["src/web/index.html", '<script type="module">import { x } from "/adapters/x/page.js";</script>'],
      ["bin/agent-desk", 'exec "$here/run-ts" "$here/../adapters/x/main.ts" "$@"'],
      ["bin/agent-desk", 'root="$here/.."\nexec "$here/run-ts" "$root/adapters/x/main.ts" "$@"'],
      ["bin/agent-desk", 'exec node "$(dirname "$0")/../adapters/x/main.ts" "$@"'],
      ["bin/agent-desk", 'cd "$here/.." && exec ./bin/run-ts adapters/x/main.ts'],
      ["bin/agent-desk", 'cd $here/../adapters && exec ./x/main.ts'],
      ["bin/agent-desk", 'cd "$here"/../adapters; exec ./x/main.ts'],
      ["src/core/a.ts", '/* x */ const m = await import("../../adapters/x/main.ts");'],
      ["src/core/a.ts", '/* a */ /* b */ import("../adapters/x");'],
      ["src/core/a.ts", '*/ import("../adapters/x");'],
      ["src/web/index.html", '<!-- x --> <script type="module">import "../adapters/x";</script>'],
      ["src/core/a.ts", 'throw new Error("no adapters installed");'],
      ["bin/agent-desk", 'cd "$here/.." && cd adapters && exec ./x/main.ts'],
      ["bin/agent-desk", 'cd adapters; exec ./x/main.ts'],
      ["bin/agent-desk", 'pushd adapters >/dev/null'],
    ] as const) assert.equal(adapterRefs(file, named).length, 1, named);
    for (const [file, fine] of [
      ["src/core/a.ts", 'import { Store } from "../store/store.ts";'],
      ["src/core/a.ts", 'import * as fs from "node:fs";'],
      ["src/core/a.ts", "// see adapters/claude-code/hooks.ts for the hook"],
      ["src/core/a.ts", " * an adapter in adapters/<provider>/ calls the CLI"],
      ["src/core/a.ts", 'const n = 1; // as adapters/x/main.ts does'],
      ["src/core/a.ts", 'const adapterName = session.provider; const $adapters = 1;'],
      ["src/core/a.ts", "const ADAPTERS = 2; myadapters/x; agent-desk-adapters/x"],
      ["src/web/index.html", "<!-- adapters/x/page.js draws the same -->"],
      ["bin/agent-desk", "# an adapter in adapters/<provider>/ calls this"],
      ["bin/agent-desk", 'exec "$here/run-ts" "$here/../src/cli/main.ts" "$@" # not adapters/x'],
    ] as const) assert.deepEqual(adapterRefs(file, fine), [], fine);
  });

  it("scans the core and all code outside adapters/: the server, the store, the CLI, the page and the scripts", () => {
    for (const file of ["src/core/protocol.ts", "src/store/store.ts", "src/server/server.ts", "src/web/style.css", "src/web/index.html", "bin/agent-desk"]) {
      assert.ok(CORE.includes(file), file);
    }
    for (const file of ["src/cli/main.ts", "src/web/index.html", "src/web/app.js", "bin/agent-desk", "bin/run-ts", "bin/compile-cache.mjs", "scripts/demo.ts", "scripts/verify"]) {
      assert.ok(NOT_ADAPTER_CODE.includes(file), file);
    }
    assert.ok(ADAPTER_ENTRIES.length > 0 && !CORE.some((file) => ADAPTER_ENTRIES.includes(file)), "an adapter's entry is the adapter's");
  });

  it("leaves out of the core only the bin/ entries that run an adapter", () => {
    assert.ok(runsAnAdapter("bin/agent-desk-claude", 'here="$(dirname "$(readlink -f "$0")")"\nexec "$here/run-ts" "$here/../adapters/claude-code/main.ts" "$@"'));
    for (const core of [
      'exec "$here/run-ts" "$here/../src/server/main.ts" "$@"',
      '# runs adapters/x/main.ts\nexec "$here/run-ts" "$here/../src/server/main.ts" "$@"',
      'dir="$here/../adapters/x/"\nexec "$here/run-ts" "$here/../src/server/main.ts" "$@"',
    ]) assert.ok(!runsAnAdapter("bin/agent-desk-serve", core), core);
    const core = ADAPTER_ENTRIES.filter((file) => !runsAnAdapter(file, read(file)));
    assert.deepEqual(core, [], "a launcher named agent-desk-<x> that runs no adapter is the core's: rename it, so the checks scan it");
  });

  it("names no provider in the core's files, their paths or their imports", () => {
    const found = CORE.flatMap((file) => [
      ...providersIn(file).map((name) => `${file}: path names ${name}`),
      ...read(file)
        .split("\n")
        .flatMap((line, i) => providersIn(line).map((name) => `${file}:${i + 1}: ${name}: ${line.trim()}`)),
    ]);
    assert.deepEqual(found, [], "move provider specifics to adapters/<provider>/, or say it provider-neutral");
  });

  it("reaches nothing in adapters/ from outside adapters/: the core reaches an adapter only through the protocol", () => {
    const found = NOT_ADAPTER_CODE.flatMap((file) => adapterRefs(file, read(file)).map((line) => ({ file, line })));
    assert.deepEqual(
      found,
      NAMES_ADAPTERS.map(({ file, line }) => ({ file, line })),
      "an adapter talks to the core through the protocol (files, the CLI, the HTTP API), never the other way",
    );
  });

  it("writes what the device keeps only through its guarded storage, but for what holds no text of the developer's or a session's", () => {
    const unguarded = under("src/web", /\.js$/)
      .filter((file) => file !== "src/web/device.js" && file !== "src/web/review-shim.js") // its own copy, in a review's frame, of no storage
      .flatMap((file) => storageWrites(read(file)).map((use) => `${path.basename(file)} ${use}`));
    assert.deepEqual(unguarded.sort(), [
      "alerts.js localStorage.setItem(ALERTS[k]", // which alerts are on
      "dictate.js localStorage.setItem(MIC_GRANTED_KEY", // the microphone was allowed
      "header.js localStorage.setItem(key", // the theme and the text size
      "saved.js localStorage.setItem(FAILED_KEY", // why the browser refused the service worker
    ]);
  });

  it("sees each use of the browser's storage that could write it, wherever it stands on its line", () => {
    assert.deepEqual(storageWrites('const at = "a // b"; localStorage.setItem(AT, at);'), ["localStorage.setItem(AT"]);
    assert.deepEqual(storageWrites("sessionStorage.setItem(KEY, text); window.localStorage.setItem(KEY, text);"), ["sessionStorage.setItem(KEY", "window.localStorage.setItem(KEY"]);
    assert.deepEqual(storageWrites('window["localStorage"].setItem(KEY, text); window["localStorage"].getItem(KEY);'), ['window["localStorage"].setItem(KEY']);
    assert.deepEqual(storageWrites("const s = localStorage; keep(sessionStorage); localStorage[KEY] = text;"), ["s = localStorage", "keep(sessionStorage)", "localStorage[KEY]"]);
    assert.deepEqual(storageWrites("/* localStorage.setItem(KEY, text) */ localStorage.getItem(KEY); localStorage.removeItem(KEY); Object.keys(localStorage); // localStorage.clear()"), []);
  });
});
