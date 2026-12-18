// Each project's colour: drawn once within its limits, kept with its board, and never in the way of the board.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import { addCard } from "../src/board/board.ts";
import { COLOR_FILE, colorsStanding, giveColors, loadColor } from "../src/board/color.ts";
import { boardFile, changeBoard } from "../src/board/file.ts";
import { colorGiver, colorsBefore } from "../src/server/project-colors.ts";
import { deskState } from "../src/server/server.ts";
import { LockBusy } from "../src/store/fsx.ts";
import type { Store } from "../src/store/store.ts";
import { contrast, distance, FAR_ENOUGH, GROUNDS, HEX_COLOR, HUE_GAP, MIN_CHROMA, MIN_CONTRAST, nameColor, pickColor, projectColors, STATE_COLORS, withinLimits } from "../src/web/color-rules.js";
import { INFRA_BOARD, keepColors, SHOP_BOARD, writeBoards } from "./board-fixtures.ts";
import { deskProcess, QUIET_MACHINE, rolls, tempHome, testStore, tree, withFsMock } from "./helpers.ts";

/** The five boards of the desk whose filter showed two greens and two oranges, the oldest project first. */
const FIVE = ["miniaturz", "cooktops-ng", "agent-desk", "Projects", "reclamacion-trenes-2026-12"];
/** The other projects it had sessions of. */
const OTHERS = Array.from({ length: 16 }, (_, i) => `other-${i}`);

const nearest = (colors: readonly string[]) => Math.min(...colors.flatMap((a, i) => colors.slice(i + 1).map((b) => distance(a, b))));

const noBoards = process.env.AGENT_DESK_BOARDS;
afterEach(() => {
  process.env.AGENT_DESK_BOARDS = noBoards;
});

/** A boards root with a board of each of `projects`, the desk's from then on. */
function boardsOf(...projects: string[]): string {
  const root = path.join(tempHome(), "boards");
  writeBoards(root, Object.fromEntries(projects.map((p) => [p, SHOP_BOARD.replace("web-shop", p)])));
  process.env.AGENT_DESK_BOARDS = root;
  return root;
}
/** A store with a session of each project, each started a minute after the one before. */
function sessionsOf(...projects: string[]): Store {
  const store = testStore();
  projects.forEach((name, i) => store.upsertSession({ id: `s${i}`, provider: "Test", project: { name, dir: `/work/${name}` }, startedAt: new Date(Date.parse("2026-10-01T08:00:00.000Z") + i * 60_000).toISOString() }));
  return store;
}
const stateOf = (store: Store) => deskState(store, new Date(), QUIET_MACHINE);
const keptIn = (root: string, project: string) => loadColor(boardFile(root, project));
/** The colours the page shows for the state, as state.js asks for them. */
function shownBy(store: Store): Map<string, string> {
  const state = stateOf(store);
  return projectColors(state.projectColors, [...state.sessions.map((s) => s.project.name), ...state.boards.map((b) => b.project)]);
}

describe("a project's colour", () => {
  it("is drawn within its limits: seen on both themes, far from every state's hue, never grey", () => {
    const random = rolls(11);
    const drawn = Array.from({ length: 60 }, () => pickColor([], random, 0));
    for (const hex of drawn) {
      assert.match(hex, HEX_COLOR);
      for (const ground of GROUNDS) assert.ok(contrast(hex, ground) >= MIN_CONTRAST, `${hex} on ${ground}: ${contrast(hex, ground)}`);
      for (const state of STATE_COLORS) assert.ok(distance(hex, state) > 0.04, `${hex} beside ${state}: ${distance(hex, state)}`);
    }
    // One colour breaking each limit alone: too light, too dark, a dark red, a blue between the states', a grey.
    for (const off of ["#14b8a6", "#5b2a6e", "#b01c10", "#3f7fd0", "#857f86"]) assert.equal(withinLimits(off), false, off);
    assert.deepEqual([MIN_CONTRAST, HUE_GAP, MIN_CHROMA], [3, 20, 0.08]);
  });

  it("is the one most different from those kept, so many in a row stay apart", () => {
    // The least of 30 runs of random draws was 0.093, 0.063 and 0.045; about 0.02 is just seen.
    for (const [count, apart] of [[10, 0.085], [20, 0.058], [40, 0.042]] as const) {
      for (const seed of [3, 77]) {
        const random = rolls(seed);
        const kept: string[] = [];
        while (kept.length < count) kept.push(pickColor(kept, random));
        assert.ok(nearest(kept) >= apart, `${count} projects, seed ${seed}: the nearest two are ${nearest(kept).toFixed(4)} apart`);
      }
    }
  });

  it("without one kept comes from the name alone, away from the kept ones, the same on every device", () => {
    const own = nameColor("shop", []);
    assert.equal(nameColor("shop", []), own);
    const moved = nameColor("shop", [own]);
    assert.ok(distance(moved, own) >= FAR_ENOUGH, "its own is kept by another: it moves away");
    const names = [...FIVE, ...OTHERS];
    const shown = projectColors({ kept: own }, names);
    assert.deepEqual(projectColors({ kept: own }, [...names].reverse()), shown, "whatever order the state lists them in");
    assert.ok(nearest([...shown.values()]) >= FAR_ENOUGH, `the nearest two of 22 are ${nearest([...shown.values()]).toFixed(4)} apart`);
  });

  it("fails loudly on a random source that never gives one within the limits, instead of looping", () => {
    assert.throws(() => pickColor([], () => 0), /none of 20000 colours drawn/);
  });
});

describe("the colours kept with the boards", () => {
  it("tells apart the five projects that shared two colours, the oldest of each keeping the one it showed", () => {
    // An age order that gives the filter as the developer saw it: other-10 and other-4 take the two colours none of the five shows.
    const store = sessionsOf("other-10", "miniaturz", "other-4", "cooktops-ng", "agent-desk", ...OTHERS, "Projects", "reclamacion-trenes-2026-12");
    const before = colorsBefore(store.listSessions([]), FIVE);
    const was = FIVE.map((p) => before.get(p));
    assert.deepEqual(was, ["#c98a1a", "#84cc16", "#a855f7", "#84cc16", "#c98a1a"], "two greens and two oranges");
    const root = boardsOf(...FIVE);
    colorGiver(store, rolls(5))();
    const now = FIVE.map((p) => keptIn(root, p) ?? "");
    assert.equal(new Set(now).size, 5, now.join(" "));
    assert.ok(nearest(now) >= 0.085, `the nearest two are ${nearest(now).toFixed(4)} apart`);
    was.forEach((color, i) => assert.equal(now[i] === color, was.indexOf(color) === i, `${FIVE[i]}: ${color} before, ${now[i]} now`));
    const shown = shownBy(store);
    FIVE.forEach((p, i) => assert.equal(shown.get(p), now[i], "the page shows the one kept"));
    for (const other of OTHERS) assert.ok(FIVE.every((p) => distance(shown.get(p) ?? "", shown.get(other) ?? "") >= FAR_ENOUGH), `${other} is away from the five`);
  });

  it("gives them as the desk's server starts, before it answers, and keeps them at the next start", async () => {
    const store = sessionsOf(...FIVE);
    const root = boardsOf(...FIVE);
    const started = async () => {
      const desk = await deskProcess(store.paths.home, { AGENT_DESK_BOARDS: root, AGENT_DESK_WHISPER_HOME: tempHome() });
      try {
        const { projectColors: sent } = (await (await fetch(`${desk.base}/api/state`, { headers: { "X-Agent-Desk-Secret": store.secret() } })).json()) as { projectColors: Record<string, string> };
        return sent;
      } finally {
        desk.kill("SIGTERM");
        await desk.exited;
      }
    };
    const first = await started();
    assert.deepEqual(Object.keys(first).sort(), [...FIVE].sort());
    assert.equal(new Set(Object.values(first)).size, 5);
    assert.deepEqual(await started(), first);
  });

  it("gives a project that comes later one drawn, not the palette's", () => {
    const store = sessionsOf("shop", "later");
    const root = boardsOf();
    const give = colorGiver(store, rolls(5));
    give();
    writeBoards(root, { late: SHOP_BOARD });
    give();
    const late = keptIn(root, "late") ?? "";
    writeBoards(root, { later: SHOP_BOARD });
    colorGiver(store, rolls(6))();
    const later = keptIn(root, "later") ?? "";
    assert.notEqual(later, colorsBefore(store.listSessions([]), []).get("later"), "once boards keep colours, one shown before is no more than a name's");
    assert.ok(withinLimits(late) && withinLimits(later) && distance(late, later) > 0.2, `${late} ${later}`);
  });

  it("never changes once kept: not with projects arriving, closed, archived, reopened, nor at a restart", () => {
    const store = sessionsOf(...FIVE);
    const root = boardsOf(...FIVE);
    const give = colorGiver(store, rolls(5));
    give();
    const kept = Object.fromEntries(FIVE.map((p) => [p, keptIn(root, p)]));
    const still = (when: string) => assert.deepEqual(Object.fromEntries(FIVE.map((p) => [p, stateOf(store).projectColors[p]])), kept, when);
    still("as given");
    writeBoards(root, { arrived: SHOP_BOARD });
    give();
    still("a project arrived");
    store.changeClosedProjects(() => [{ name: FIVE[0] ?? "", closedAt: new Date().toISOString() }]);
    give();
    for (const s of store.listSessions([])) store.updateSession(s.id, (was) => ({ ...was, state: "ended", endedAt: new Date(0).toISOString() }));
    const closed = stateOf(store);
    assert.deepEqual([closed.closedProjects.length, closed.boards.some((b) => b.project === FIVE[0])], [1, false], "closed, its board out of the state");
    still("one closed");
    store.changeClosedProjects(() => []);
    still("reopened");
    colorGiver(sessionsOf("late", ...[...FIVE].reverse()), rolls(99))();
    still("a restart, the oldest sessions gone");
    changeBoard(root, FIVE[0] ?? "", (p) => addCard(p, { title: "One more", column: "Todo" }));
    still("its board written");
  });

  it("leaves one colour when two desks give it at once, the one written first", () => {
    const root = boardsOf("shop");
    let other = false;
    // The other desk writes between this one's read of the boards and its write.
    const random = rolls(5);
    giveColors(root, ["shop"], new Map(), () => {
      if (!other) keepColors(root, { shop: "#123456" });
      other = true;
      return random();
    });
    assert.equal(other, true);
    assert.equal(keptIn(root, "shop"), "#123456");
  });

  it("lets one desk draw at a time, so each draw knows what the other kept", () => {
    const root = boardsOf("shop", "infra");
    let drawing = false;
    const random = rolls(5);
    giveColors(root, ["shop", "infra"], new Map(), () => {
      if (!drawing) assert.throws(() => giveColors(root, ["shop", "infra"], new Map(), rolls(6)), LockBusy);
      drawing = true;
      return random();
    });
    assert.equal(drawing, true);
    assert.ok(distance(keptIn(root, "shop") ?? "", keptIn(root, "infra") ?? "") > 0.2);
  });

  it("gives the same colours to several processes giving them at once, all apart", async () => {
    const root = boardsOf(...FIVE);
    const script = `const { giveColors, loadColor } = await import(${JSON.stringify(path.join(import.meta.dirname, "../src/board/color.ts"))});
      const { boardFile } = await import(${JSON.stringify(path.join(import.meta.dirname, "../src/board/file.ts"))});
      const [root, ...projects] = process.argv.slice(1);
      process.stdin.once("data", () => {
        // As the server's next pass does, when another draws for longer than it waits.
        for (let given = false; !given; ) {
          try {
            giveColors(root, projects, new Map());
            given = true;
          } catch (error) {
            if (error.name !== "LockBusy") throw error;
          }
        }
        process.stdout.write(JSON.stringify(projects.map((p) => loadColor(boardFile(root, p)))));
        process.exit();
      });
      process.stdout.write("ready ");`;
    const desks = Array.from({ length: 4 }, () => spawn(process.execPath, ["--input-type=module", "-e", script, root, ...FIVE], { stdio: ["pipe", "pipe", "inherit"] }));
    const said = desks.map((d) => {
      let out = "";
      d.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
      return () => out;
    });
    const exits = desks.map((d) => once(d, "exit"));
    await Promise.all(desks.map((d) => once(d.stdout, "data")));
    for (const d of desks) d.stdin.write("go");
    await Promise.all(exits);
    const colors = FIVE.map((p) => keptIn(root, p) ?? "");
    for (const out of said) assert.deepEqual(JSON.parse(out().replace("ready ", "")), colors);
    assert.ok(nearest(colors) >= 0.085, `each drawn knowing the others': ${colors.join(" ")}`);
  });
});

describe("a colour in the way of nothing", () => {
  it("that cannot be read leaves the board whole and written, shows the name's and says the problem, and is never replaced", () => {
    const store = sessionsOf("shop");
    for (const [bad, why] of [["{", /not valid JSON/], ['{"color":"red"}', /expected a colour as "#rrggbb", got "red"/], ['{"color":"#14b8a6;background:url(x)"}', /expected a colour/], [`"${"x".repeat(300_000)}"`, /more than the/]] as const) {
      const root = boardsOf("shop");
      const file = path.join(root, "shop", COLOR_FILE);
      fs.writeFileSync(file, bad);
      colorGiver(store, rolls(5))();
      const state = stateOf(store);
      assert.equal(state.problems.length, 1);
      assert.match(state.problems[0] ?? "", why);
      assert.match(state.problems[0] ?? "", /^colour of shop's board: /);
      const board = state.boards.find((b) => b.project === "shop");
      assert.ok(board !== undefined && "columns" in board && board.exists, "its cards shown");
      assert.deepEqual(state.projectColors, {});
      assert.equal(shownBy(store).get("shop"), nameColor("shop", []));
      changeBoard(root, "shop", (p) => addCard(p, { title: "One more", column: "Todo" }));
      assert.match(fs.readFileSync(path.join(root, "shop", "board.md"), "utf8"), /One more/);
      assert.equal(fs.readFileSync(file, "utf8"), bad, "not replaced");
    }
  });

  it("is never read or written through a link", () => {
    const store = sessionsOf("shop");
    const root = boardsOf("shop");
    const elsewhere = path.join(tempHome(), "elsewhere.json");
    fs.writeFileSync(elsewhere, '{"color":"#14b8a6"}');
    fs.symlinkSync(elsewhere, path.join(root, "shop", COLOR_FILE));
    colorGiver(store, rolls(5))();
    assert.deepEqual(stateOf(store).projectColors, {});
    assert.equal(fs.readFileSync(elsewhere, "utf8"), '{"color":"#14b8a6"}');
  });

  it("that cannot be written fails by name, the others given, and is given at the next pass as it was shown", () => {
    const store = sessionsOf("shop", "infra");
    const root = boardsOf("shop", "infra");
    const give = colorGiver(store, rolls(5));
    const board = tree(path.join(root, "shop"));
    withFsMock("renameSync", (real) => ((from, to) => {
      if (String(to).endsWith(path.join("shop", COLOR_FILE))) throw new Error("no space left");
      real(from, to);
    }) as typeof fs.renameSync, () => assert.throws(give, /no space left/));
    assert.deepEqual(tree(path.join(root, "shop")), board, "nothing of the board touched, no temp file left");
    assert.match(keptIn(root, "infra") ?? "", HEX_COLOR);
    assert.equal(stateOf(store).projectColors.shop, undefined);
    give();
    assert.equal(keptIn(root, "shop"), colorsBefore(store.listSessions([]), []).get("shop"));
  });

  it("waits for a board that does not read, whose own problem is said, not its colour's", () => {
    const store = sessionsOf("shop");
    const root = boardsOf("shop", "infra");
    fs.writeFileSync(path.join(root, "infra", "board.md"), INFRA_BOARD);
    colorGiver(store, rolls(5))();
    assert.deepEqual(colorsStanding(root, ["shop", "infra"]).lacking, []);
    assert.equal(stateOf(store).problems.filter((p) => p.includes("infra")).length, 1);
    assert.equal(fs.existsSync(path.join(root, "infra", COLOR_FILE)), false);
    fs.writeFileSync(path.join(root, "infra", "board.md"), SHOP_BOARD);
    colorGiver(store, rolls(5))();
    assert.match(keptIn(root, "infra") ?? "", HEX_COLOR);
    // A folder the desk refuses whole, its board and its colour alike.
    fs.symlinkSync(path.join(root, "infra"), path.join(root, "linked"));
    assert.equal(stateOf(store).problems.filter((p) => p.includes("linked")).length, 1);
  });

  it("goes in a file of its own, 0600: a desk of older code refuses a board.json with any other field, and reads the rest as it was", () => {
    const store = sessionsOf("shop");
    const root = boardsOf("shop");
    const dir = path.join(root, "shop");
    changeBoard(root, "shop", (p) => addCard(p, { title: "First", column: "Todo" }));
    const was = tree(dir);
    colorGiver(store, rolls(5))();
    const now = tree(dir);
    assert.deepEqual(now.filter((entry) => !entry.startsWith(COLOR_FILE)), was, "every other file untouched");
    assert.equal(now.length, was.length + 1);
    assert.equal(fs.statSync(path.join(dir, COLOR_FILE)).mode & 0o777, 0o600);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(dir, "board.json"), "utf8")) as object), ["id", "given"]);
    const color = keptIn(root, "shop");
    changeBoard(root, "shop", (p) => addCard(p, { title: "Second", column: "Todo" }));
    assert.equal(keptIn(root, "shop"), color, "a board's write keeps it");
  });

  it("makes no board, folder or root, and a read of the state writes nothing", () => {
    const store = sessionsOf("shop", "bare");
    const root = path.join(tempHome(), "none");
    process.env.AGENT_DESK_BOARDS = root;
    colorGiver(store, rolls(5))();
    assert.equal(fs.existsSync(root), false, "no root made");
    const made = boardsOf("shop");
    fs.mkdirSync(path.join(made, "empty"), { mode: 0o700 });
    const was = tree(made);
    assert.deepEqual(stateOf(store).projectColors, {});
    assert.deepEqual(tree(made), was, "the state only reads");
    colorGiver(store, rolls(5))();
    assert.deepEqual(fs.readdirSync(made).sort(), [".agent-desk-boards", "empty", "shop"], "no folder for a project without a board, no lock left");
    assert.deepEqual(fs.readdirSync(path.join(made, "empty")), []);
    const given = tree(made);
    colorGiver(store, rolls(5))();
    assert.deepEqual(tree(made), given, "nothing to give, nothing written");
  });
});
