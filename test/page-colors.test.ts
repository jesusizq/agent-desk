// The projects' colours as the page draws them: each its own, the one kept with its board, the same on every device.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { COLOR_FILE } from "../src/board/color.ts";
import { colorGiver } from "../src/server/project-colors.ts";
import type { Store } from "../src/store/store.ts";
import type { Page } from "./browser.ts";
import { DOCS_BOARD, writeBoards } from "./board-fixtures.ts";
import { rolls, tempHome } from "./helpers.ts";
import { fetchNow, FILTER_LIST, openFilter, ownDesk, setupPage, SKIP } from "./page-harness.ts";

/** The desk whose filter showed two greens and two oranges: these five with a board, and sixteen more with sessions. */
const FIVE = ["Projects", "agent-desk", "cooktops-ng", "miniaturz", "reclamacion-trenes-2026-12"];

describe("the projects' colours on the page", SKIP, () => {
  setupPage();

  it("tells the filter's projects apart, the kept colour on a computer and on a phone, through a close and a reopening", async () => {
    const root = path.join(tempHome(), "boards");
    writeBoards(root, Object.fromEntries(FIVE.map((p) => [p, DOCS_BOARD.replace("docs-site", p)])));
    const before = process.env.AGENT_DESK_BOARDS;
    process.env.AGENT_DESK_BOARDS = root;
    const prepare = (own: Store) => {
      for (let i = 0; i < 16; i++) own.upsertSession({ id: `other-${i}`, provider: "Claude Code", project: { name: `other-${i}`, dir: `/work/other-${i}` }, startedAt: new Date(Date.parse("2026-01-01T00:00:00.000Z") + i * 60_000).toISOString(), state: "ended" });
      colorGiver(own, rolls(5))();
    };
    const colors = (page: Page, of: string) => page.eval<Record<string, string>>(`Object.fromEntries([...document.querySelectorAll('#projects ${of}')].filter((b) => b.dataset.key).map((b) => [b.dataset.key, b.querySelector('.tag').style.getPropertyValue('--g')]))`);
    const kept = () => Object.fromEntries(FIVE.map((p) => [p, (JSON.parse(fs.readFileSync(path.join(root, p, COLOR_FILE), "utf8")) as { color: string }).color]));
    const five = (all: Record<string, string>) => Object.fromEntries(FIVE.map((p) => [p, all[p]]));
    try {
      await ownDesk(async (page, own) => {
        const drawn = await colors(page, "> button");
        assert.deepEqual(five(drawn), kept());
        assert.equal(new Set(Object.values(drawn)).size, Object.keys(drawn).length, `no two alike: ${JSON.stringify(drawn)}`);
        own.changeClosedProjects(() => [{ name: "miniaturz", closedAt: new Date().toISOString() }]);
        await fetchNow(page);
        await page.waitFor("!document.querySelector('#projects [data-key=\"miniaturz\"]')");
        const { miniaturz, ...rest } = drawn;
        assert.deepEqual(await colors(page, "> button"), rest, "the others as they were");
        await page.click("#closed-button");
        await page.waitFor("document.querySelector('.closed-p .tag')");
        assert.equal(await page.eval<string>("document.querySelector('.closed-p .tag').style.getPropertyValue('--g')"), miniaturz, "in the Closed list, its own");
        own.changeClosedProjects(() => []);
      }, prepare);
      await ownDesk(async (page) => {
        await openFilter(page);
        assert.ok(await page.eval<boolean>(`!!${FILTER_LIST}`));
        assert.deepEqual(five(await colors(page, ".pick")), kept());
      }, prepare, { phone: true });
    } finally {
      process.env.AGENT_DESK_BOARDS = before;
    }
  });
});
