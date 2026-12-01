import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { browserProgram, commandLine, commandName, localHost, notAServer, sessionListeners, urlPort } from "../src/core/ports.ts";
import { procInfo } from "../src/core/proc.ts";
import { shellListener } from "./helpers.ts";

const self = () => ({ pid: process.pid, start: procInfo(process.pid)?.start ?? "" });
const mine = () => sessionListeners([self()])[0] ?? [];

describe("local servers of a session", () => {
  it("finds a port a process the session started through a shell listens on, and drops it when that process stops", async () => {
    const server = await shellListener();
    try {
      const found = mine().find((l) => l.port === server.port);
      assert.deepEqual([found?.url, found?.pid, found?.name], [`http://127.0.0.1:${server.port}/`, server.pid, "serve"]);
      assert.ok(Math.abs(Date.parse(found?.startedAt ?? "") - Date.now()) < 60_000, "started about now, from its process's start time");
    } finally {
      await server.stop();
    }
    assert.equal(mine().some((l) => l.port === server.port), false);
  });

  it("reaches a server listening on every address through localhost", async () => {
    const server = await shellListener("::");
    try {
      assert.equal(mine().find((l) => l.port === server.port)?.url, `http://localhost:${server.port}/`);
    } finally {
      await server.stop();
    }
  });

  it("leaves out a process the session did not start through a shell, and a process that is no longer the session's", async () => {
    const direct = await shellListener("127.0.0.1", false);
    try {
      assert.equal(mine().some((l) => l.port === direct.port), false, "a tool server run directly by the session's program");
      const other = await shellListener();
      try {
        assert.deepEqual(sessionListeners([{ pid: process.pid, start: "1" }]), [[]], "another process under a reused pid");
        assert.deepEqual(sessionListeners([{ pid: 2 ** 22 + 1 }]), [[]], "a process that is gone");
      } finally {
        await other.stop();
      }
    } finally {
      await direct.stop();
    }
  });

  it("reads addresses as /proc/net/tcp writes them, keeping only those a local URL reaches", () => {
    assert.equal(localHost("0100007F"), "127.0.0.1");
    assert.equal(localHost("00000000"), "localhost");
    assert.equal(localHost("0200007F"), undefined, "127.0.0.2: not a local URL's host");
    assert.equal(localHost("0710A8C0"), undefined, "192.168.16.7");
    assert.equal(localHost("00000000000000000000000000000000"), "localhost");
    assert.equal(localHost("00000000000000000000000001000000"), "localhost");
    assert.equal(localHost("0000000000000000FFFF00000100007F"), "127.0.0.1");
    assert.equal(localHost("0000000000000000FFFF00000710A8C0"), undefined);
    assert.equal(localHost("zz"), undefined);
    assert.equal(urlPort("http://localhost:5173/x"), 5173);
    assert.equal(urlPort("http://localhost/"), 80);
  });

  it("names a server after its command, not its interpreter", () => {
    assert.equal(commandName(["/usr/bin/python3", "-m", "http.server", "8772", "--bind", "127.0.0.1"]), "python3 -m http.server");
    assert.equal(commandName(["node", "/app/node_modules/.bin/vite"]), "vite");
    assert.equal(commandName(["node", "/app/node_modules/vite/bin/vite.js", "--port", "5173"]), "vite");
    assert.equal(commandName(["node", "/app/node_modules/.bin/next", "dev"]), "next dev");
    assert.equal(commandName(["node", "/app/node_modules/@storybook/cli/bin/index.js", "dev", "-p", "6006"]), "@storybook/cli dev");
    assert.equal(commandName(["node", "--watch", "src/server.ts"]), "server");
    assert.equal(commandName(["/usr/local/bin/hugo", "server", "-D"]), "hugo server");
    assert.equal(commandName([]), "");
  });
});

describe("what is not a server to open", () => {
  it("leaves out browsers a test drives with all they start, and DevTools, helper, debugger and WebDriver ports alone; keeps dev servers", () => {
    for (const args of [["/opt/google/chrome/chrome", "--headless"], ["/home/u/.cache/ms-playwright/chromium-1/chrome-linux/headless_shell"], ["firefox"]]) {
      assert.equal(browserProgram(args), true, args.join(" "));
    }
    const tools = [["/usr/bin/x", "--remote-debugging-port=0"], ["/opt/app/electron", "--remote-debugging-pipe"], ["node", "--inspect=9229", "server.js"], ["/opt/app/my-app", "--type=renderer", "--lang=en"], ["/opt/app/my-app", "--type=gpu-process"], ["/opt/app/my-app", "--type=zygote"], ["/opt/app/my-app", "--type=ppapi-broker"], ["/usr/bin/chromedriver", "--port=9515"], ["geckodriver"], ["msedgedriver"]];
    for (const args of tools) assert.equal(notAServer(args), true, args.join(" "));
    // A launcher passing the flag through is no browser: the dev server it starts is still looked at.
    for (const args of [...tools, ["npm", "run", "dev", "--", "--remote-debugging-port=9222"], ["node", "node_modules/.bin/electron-forge", "start", "--", "--remote-debugging-port=9222"]]) {
      assert.equal(browserProgram(args), false, args.join(" "));
    }
    for (const args of [["node", "node_modules/.bin/vite"], ["python3", "-m", "http.server", "8771"], ["next", "dev"], ["node", "server.js", "--remote-debugging-portal"], ["mock-server", "--type=rest"], ["/opt/app/my-app", "--type=renderers"]]) {
      assert.equal(browserProgram(args) || notAServer(args), false, args.join(" "));
    }
  });

  it("leaves out a browser that rewrote its command line, and every port under it, and keeps a server that did too", async () => {
    // As /proc shows a headless Chrome a test launched: one string, its arguments joined by spaces.
    const title = "/opt/test/chrome --headless=new --remote-debugging-port=0 --user-data-dir=/tmp/agent-desk-chrome-oebcKG --no-first-run";
    const browser = await shellListener("127.0.0.1", true, { title, child: {} });
    const plain = await shellListener("127.0.0.1", true, { title: "/opt/test/devserver --port 0 --no-open" });
    try {
      assert.deepEqual(commandLine(browser.pid)?.slice(0, 3), ["/opt/test/chrome", "--headless=new", "--remote-debugging-port=0"]);
      const ports = mine().map((l) => l.port);
      assert.equal(ports.includes(browser.port), false, "the browser's DevTools port");
      assert.equal(ports.includes(browser.childPort ?? 0), false, "a port of a process the browser started");
      assert.equal(mine().find((l) => l.port === plain.port)?.name, "devserver", "named after its program, not its whole line");
    } finally {
      await Promise.all([browser.stop(), plain.stop()]);
    }
  });

  it("leaves out a renamed browser's DevTools port and its helper's, and keeps a dev server under a launcher passing the flag through", async () => {
    const renamed = await shellListener("127.0.0.1", true, { title: "/opt/test/my-app --remote-debugging-port=0 --no-first-run", child: { title: "/opt/test/my-app --type=renderer --lang=en" } });
    const launcher = await shellListener("127.0.0.1", true, { title: "/usr/bin/npm run dev -- --remote-debugging-port=9222", child: {} });
    try {
      const ports = mine().map((l) => l.port);
      assert.deepEqual([renamed.port, renamed.childPort, launcher.port].map((p) => ports.includes(p ?? 0)), [false, false, false], "DevTools ports and a helper's");
      assert.equal(ports.includes(launcher.childPort ?? 0), true, "the dev server the launcher started");
    } finally {
      await Promise.all([renamed.stop(), launcher.stop()]);
    }
  });

  it("keeps one real argument with spaces whole, and leaves out a WebDriver", async () => {
    const spaced = await shellListener("127.0.0.1", true, { argv0: "/tmp/Chrome Tools/prog" });
    const driver = await shellListener("127.0.0.1", true, { argv0: "/opt/test/chromedriver" });
    try {
      assert.deepEqual(commandLine(spaced.pid), ["/tmp/Chrome Tools/prog"]);
      const found = mine();
      assert.equal(found.find((l) => l.port === spaced.port)?.name, "prog", "shown, named after its program");
      assert.equal(found.some((l) => l.port === driver.port), false, "a WebDriver's port");
    } finally {
      await Promise.all([spaced.stop(), driver.stop()]);
    }
  });
});

