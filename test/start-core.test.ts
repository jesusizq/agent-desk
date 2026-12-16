import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { InputError } from "../src/core/check.ts";
import { isAlive, procInfo } from "../src/core/proc.ts";
import { readStartOffer, startArgv, startMessage } from "../src/core/start.ts";
import { DESK_TMUX_SESSION, formatLiteral, openTmuxWindow, TMUX_COMMAND_MAX, tmuxArgument, tmuxSessionOf, TmuxTooLong } from "../src/core/tmux.ts";
import { placesIn, startFolder } from "../src/project/places.ts";
import { START_MESSAGE_MAX_BYTES } from "../src/web/input-rules.js";
import { FAKE_OFFER, type FakeStart, fakeStart, proveFake, until } from "./fake-start.ts";

/** Messages that a shell, tmux's parser or tmux's formats would change: each must reach the tool byte for byte. */
const TRICKY = [
  "-rf $(echo hi); `x` \"q\" | & > /tmp/x",
  "ends with a semicolon;",
  "two;;",
  "x\\;",
  ";",
  "\\",
  "#{session_name} #(touch /tmp/never)",
  "~/x $HOME",
  "line one\nline two\ttab",
  "--",
  "-",
  "--help",
  " lead and trail ",
  "ñ 🙂 漢字",
];

describe("tmux: passing arguments on unchanged", () => {
  it("escapes only a last ';', and doubles '#' for a format", () => {
    assert.equal(tmuxArgument("a;"), "a\\;");
    assert.equal(tmuxArgument("a;b"), "a;b");
    assert.equal(tmuxArgument("x\\;"), "x\\\\;");
    assert.equal(tmuxArgument(";"), "\\;");
    assert.equal(formatLiteral("/p/#(x) #{y}"), "/p/##(x) ##{y}");
  });
});

describe("tmux: opening a session's window", () => {
  let f: FakeStart;
  let folder: string;
  beforeEach(() => {
    f = fakeStart();
    proveFake(f);
    // A folder name a format would run: tmux must take it as text.
    folder = path.join(f.projects, "odd #(true) #{session_name}");
    fs.mkdirSync(folder);
  });
  afterEach(() => f.close());

  it("starts the tmux server and the desk's tmux session when none runs, and passes every argument byte for byte", async () => {
    const opened = openTmuxWindow(f.setup.tmux, undefined, folder, [f.tool, "--", TRICKY[0] ?? ""]);
    assert.match(opened.pane, /^%\d+$/);
    assert.match(opened.window, new RegExp(`^${DESK_TMUX_SESSION}:\\d+$`));
    for (const message of TRICKY.slice(1)) openTmuxWindow(f.setup.tmux, undefined, folder, [f.tool, "--", message]);
    await until(() => f.runs().length === TRICKY.length);
    const got = f.runs().map((r) => r.argv.at(-1));
    assert.deepEqual(new Set(got), new Set(TRICKY), "each message arrived as sent");
    for (const r of f.runs()) {
      assert.equal(r.cwd, folder, "in the folder, its '#' taken as text (expanded, it names no folder)");
      assert.equal(r.argv.at(-2), "--");
    }
    assert.ok(!fs.existsSync("/tmp/never"));
  });

  it("opens beside a running window in the desk's tmux session, and the window closes when the tool ends", async () => {
    const first = openTmuxWindow(f.setup.tmux, undefined, folder, [f.tool, "--", "[stay]"]);
    const second = openTmuxWindow(f.setup.tmux, undefined, folder, [f.tool, "--", "ends at once"]);
    assert.equal(first.window.split(":")[0], second.window.split(":")[0]);
    assert.notEqual(first.window, second.window);
    await until(() => f.runs().length === 2);
    await until(() => !f.tmux("list-panes", "-a", "-F", "#{pane_id}").includes(second.pane));
    assert.ok(f.tmux("list-panes", "-a", "-F", "#{pane_id}").includes(first.pane), "the one still running keeps its window");
  });

  /** The session of every window on the test's tmux server, sorted. */
  const windowsBySession = () => f.tmux("list-windows", "-a", "-F", "#{session_name}").trim().split("\n").sort();

  it("opens one window in the desk's tmux session on a server that runs sessions of its own but not that one", async () => {
    f.tmux("new-session", "-d", "-s", "mine", "--", f.tool, "--", "[stay]");
    assert.throws(() => f.tmux("has-session", "-t", `=${DESK_TMUX_SESSION}`), /can't find session/, "the first start on the developer's own server");
    const opened = openTmuxWindow(f.setup.tmux, undefined, folder, [f.tool, "--", "[stay] mine is not the desk's"]);
    assert.match(opened.window, new RegExp(`^${DESK_TMUX_SESSION}:\\d+$`));
    assert.deepEqual(windowsBySession(), [DESK_TMUX_SESSION, "mine"]);
    await until(() => f.runs().length === 2);
  });

  it("opens one window in the desk's tmux session on a socket whose server died without removing it", async () => {
    f.tmux("new-session", "-d", "-s", "doomed", "--", "cat", "-");
    const [server, pane] = [f.tmux("display-message", "-p", "#{pid}"), f.tmux("display-message", "-p", "#{pane_pid}")].map((pid) => procInfo(Number(pid)));
    assert.ok(server && pane);
    process.kill(server.pid, "SIGKILL");
    await until(() => !isAlive(server.pid, server.start) && !isAlive(pane.pid, pane.start));
    assert.ok(fs.statSync(f.socket).isSocket());
    assert.throws(() => f.tmux("list-sessions"), /no server running on/, "a socket bound but listened to by no one");
    const opened = openTmuxWindow(f.setup.tmux, undefined, folder, [f.tool, "--", "[stay] after a crash"]);
    assert.match(opened.window, new RegExp(`^${DESK_TMUX_SESSION}:\\d+$`));
    assert.deepEqual(windowsBySession(), [DESK_TMUX_SESSION]);
    await until(() => f.runs().length === 1);
  });

  /** Runs `open` with a fake tmux first on PATH, answering its calls in turn with `answers` (ok, else that on stderr); the tmux commands it was given. */
  function withFakeTmux(answers: readonly string[], open: () => void): string[] {
    const bin = fs.mkdtempSync(path.join(f.dir, "fake-tmux-"));
    fs.writeFileSync(path.join(bin, "answers"), `${answers.join("\n")}\n`);
    fs.writeFileSync(
      path.join(bin, "tmux"),
      `#!/bin/sh
dir=$(dirname "$0")
echo "$3" >> "$dir/calls"
answer=$(sed -n "$(wc -l < "$dir/calls")p" "$dir/answers")
[ "$answer" = ok ] && { printf '%%7\\tagent-desk:1\\n'; exit 0; }
printf '%s\\n' "$answer" >&2
exit 1
`,
      { mode: 0o700 },
    );
    const pathBefore = process.env.PATH;
    process.env.PATH = `${bin}:${pathBefore}`;
    try {
      open();
    } finally {
      process.env.PATH = pathBefore;
    }
    return fs.readFileSync(path.join(bin, "calls"), "utf8").trim().split("\n");
  }

  it("makes the desk's tmux session again when it went once more after another start made it, at most three rounds", () => {
    const desk = () => openTmuxWindow(f.setup.tmux, undefined, folder, [f.tool, "--", "x"]);
    const goneTwice = ["can't find session agent-desk", "duplicate session: agent-desk", `no server running on ${f.socket}`, "ok"];
    assert.deepEqual(withFakeTmux(goneTwice, () => assert.deepEqual(desk(), { pane: "%7", window: "agent-desk:1" })), ["new-window", "new-session", "new-window", "new-session"], "an older tmux's answer, with no colon, read as gone too");
    const forever = Array.from({ length: 4 }, () => ["can't find session: agent-desk", "duplicate session: agent-desk"]).flat();
    assert.equal(withFakeTmux(forever, () => assert.throws(desk, /came and went 3 times.*nothing was started/)).length, 6);
    assert.deepEqual(withFakeTmux(["server exited unexpectedly"], () => assert.throws(desk, /server exited unexpectedly/)), ["new-window"], "any other answer fails at once, saying it");
    assert.equal(f.runs().length, 0);
  });

  it("opens in a given tmux session, found from one of its panes", async () => {
    f.tmux("new-session", "-d", "-s", "web-shop", "--", f.tool, "--", "[stay]");
    const pane = f.tmux("list-panes", "-t", "=web-shop", "-F", "#{pane_id}").trim();
    const session = tmuxSessionOf(f.socket, pane);
    assert.match(session ?? "", /^\$\d+$/);
    const opened = openTmuxWindow(f.setup.tmux, { server: { socket: f.socket }, session: session ?? "" }, folder, [f.tool, "--", "beside it"]);
    assert.match(opened.window, /^web-shop:\d+$/);
    assert.equal(tmuxSessionOf(f.socket, "%999"), undefined, "a pane that is gone names no session");
  });

  it("opens in the desk's tmux session when the given one, or its whole server, ended before the window opened", async () => {
    f.tmux("new-session", "-d", "-s", "mine", "--", f.tool, "--", "[stay]");
    f.tmux("new-session", "-d", "-s", "web-shop", "--", f.tool, "--", "[stay]");
    const session = tmuxSessionOf(f.socket, f.tmux("list-panes", "-t", "=web-shop", "-F", "#{pane_id}").trim()) ?? "";
    await until(() => f.runs().length === 2);
    f.tmux("kill-session", "-t", "=web-shop");
    const ended = openTmuxWindow(f.setup.tmux, { server: { socket: f.socket }, session }, folder, [f.tool, "--", "[stay] its session ended"]);
    assert.match(ended.window, new RegExp(`^${DESK_TMUX_SESSION}:\\d+$`));
    const serverGone = openTmuxWindow(f.setup.tmux, { server: { socket: path.join(f.dir, "ended.sock") }, session }, folder, [f.tool, "--", "[stay] its server ended"]);
    assert.match(serverGone.window, new RegExp(`^${DESK_TMUX_SESSION}:\\d+$`));
    assert.deepEqual(windowsBySession(), [DESK_TMUX_SESSION, DESK_TMUX_SESSION, "mine"], "one window for each start, on the desk's server");
    await until(() => f.runs().length === 4);
  });

  it("refuses a lone argument (tmux would run it through a shell) and a command past tmux's size, starting nothing", () => {
    assert.throws(() => openTmuxWindow(f.setup.tmux, undefined, folder, [f.tool]), /through a shell/);
    assert.throws(() => openTmuxWindow(f.setup.tmux, undefined, folder, [f.tool, "--", "a".repeat(TMUX_COMMAND_MAX)]), TmuxTooLong);
    assert.equal(f.runs().length, 0);
  });

  it("passes the largest first message the desk takes", async () => {
    const message = `-${"ñ".repeat(START_MESSAGE_MAX_BYTES / 2 - 1)}`;
    assert.equal(Buffer.byteLength(message), START_MESSAGE_MAX_BYTES - 1);
    openTmuxWindow(f.setup.tmux, undefined, folder, [f.tool, "--session-id", "0b1e7a3c-0000-4000-8000-000000000000", "--model", "big", "--effort", "high", "--", message]);
    await until(() => f.runs().length === 1);
    assert.equal(f.runs()[0]?.argv.at(-1), message);
  });
});

describe("start: what an adapter offers and answers", () => {
  const asked = { sessionId: "s-new", model: "big", effort: "high", message: "do it" };
  it("takes an offer whose defaults, when named, are in its lists, and nothing else", () => {
    assert.deepEqual(readStartOffer(FAKE_OFFER, "offer"), FAKE_OFFER);
    assert.deepEqual(readStartOffer({ ...FAKE_OFFER, defaults: { effort: "low" } }, "offer").defaults, { effort: "low" }, "settings that name no model: none shown as configured");
    assert.throws(() => readStartOffer({ ...FAKE_OFFER, defaults: { model: "huge", effort: "high" } }, "offer"), /not one of big, small/);
    assert.throws(() => readStartOffer({ ...FAKE_OFFER, models: [] }, "offer"), /no model/);
    assert.throws(() => readStartOffer({ ...FAKE_OFFER, models: [{ id: "a b", label: "x" }] }, "offer"), /models\[0\]\.id/);
  });
  it("keeps a message exactly, refusing only a NUL, half a character, or more bytes than a start takes", () => {
    for (const m of TRICKY) assert.equal(startMessage(m, "message"), m);
    assert.throws(() => startMessage("a\u0000b", "message"), /NUL/);
    assert.throws(() => startMessage("half \ud83d a smile", "message"), /lone surrogate/);
    assert.throws(() => startMessage("ñ".repeat(START_MESSAGE_MAX_BYTES / 2 + 1), "message"), /bytes, more than/);
  });
  it("takes a command line only with the tool's absolute path, the session's id and the message last after '--'", () => {
    assert.deepEqual(startArgv(["/bin/tool", "--session-id", "s-new", "--", "do it"], asked, "argv"), ["/bin/tool", "--session-id", "s-new", "--", "do it"]);
    for (const bad of [["tool", "s-new", "--", "do it"], ["/bin/tool"], ["/bin/tool", "--", "do it"], ["/bin/tool", "s-new", "--", "do it!"], ["/bin/tool", "s-new", "do it"], ["/bin/tool", "s-new", "--", "do it", "x"], ["/bin/tool", "s-\u0000new", "s-new", "--", "do it"]]) {
      assert.throws(() => startArgv(bad, asked, "argv"), InputError, JSON.stringify(bad));
    }
    assert.throws(() => startArgv(["/bin/tool", "--resume", "old", "--"], { ...asked, resume: "old", message: "" }, "argv"), /"--" with no message/);
  });
});

describe("start: the folders a session may start in", () => {
  let root: string;
  before(() => {
    root = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? "/tmp"), "agent-desk-places-"));
    for (const d of ["web-shop/.git", "web-shop/src", "personal/miniaturz", "personal/recipes/deep", ".hidden/x", "personal/.secret", "scratch"]) fs.mkdirSync(path.join(root, d), { recursive: true });
    fs.symlinkSync("/etc", path.join(root, "linked"));
    fs.symlinkSync("/etc", path.join(root, "personal", "linked"));
  });
  after(() => fs.rmSync(root, { recursive: true, force: true }));

  it("lists folders two levels deep by name: not a checkout's own folders, no link, nothing hidden", () => {
    const problems: string[] = [];
    assert.deepEqual(
      placesIn(root, problems).map((p) => p.name),
      ["personal", "personal/miniaturz", "personal/recipes", "scratch", "web-shop"],
    );
    assert.deepEqual(problems, []);
  });

  it("takes a folder at most two levels inside, or one the desk knows, and refuses every other path", () => {
    assert.equal(startFolder(path.join(root, "personal/miniaturz"), [], root), path.join(root, "personal/miniaturz"));
    assert.equal(startFolder(path.join(root, "web-shop/src"), [], root), path.join(root, "web-shop/src"), "two levels, even inside a checkout");
    const known = path.join(root, "personal/recipes/deep");
    assert.equal(startFolder(known, [known], root), known, "a recorded session's folder");
    for (const [bad, why] of [
      ["personal/miniaturz", /absolute/],
      [path.join(root, "personal/recipes/deep"), /neither a project/],
      [path.join(root, "linked"), /through a link/],
      [path.join(root, "personal/linked"), /through a link/],
      [path.join(root, ".hidden/x"), /neither a project/],
      [`${root}/personal/../web-shop`, /absolute/],
      [root, /neither a project/],
      ["/etc", /neither a project/],
      [path.join(root, "nope"), /does not exist/],
      [42, /absolute/],
    ] as const) assert.throws(() => startFolder(bad, [], root), why, String(bad));
  });
});

