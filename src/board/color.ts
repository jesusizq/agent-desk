// A project's colour, in `color.json` beside its board: drawn at random once, then never changed by the desk. A file of
// its own, not a field of board.json, which a desk of older code refuses with any field it does not know.
import * as path from "node:path";
import { fields, InputError, text } from "../core/check.ts";
import { eachStep } from "../store/error-log.ts";
import { withLock, writeJson } from "../store/fsx.ts";
import { HEX_COLOR, pickColor } from "../web/color-rules.js";
import { readJsonFile } from "./card-folder.ts";
import { boardFile, deskFolder, loadBoard, withBoardLock } from "./file.ts";

export const COLOR_FILE = "color.json";
/** The lock of the draws, in the root: each is made knowing every colour kept. */
const COLORS_LOCK = "colors";
/** The desk's server gives the colours, and answers nothing while it waits: a lock busy longer is tried again at its next pass. */
const LOCK_WAIT_MS = 1_000;

const colorFile = (file: string): string => path.join(path.dirname(file), COLOR_FILE);

function readColor(value: unknown, where: string): string {
  const color = text(fields(value, where).color, `${where}.color`, 64).toLowerCase();
  if (!HEX_COLOR.test(color)) throw new InputError(`${where}.color: expected a colour as "#rrggbb", got ${JSON.stringify(color)}; put it right, or remove the file and the desk draws another`);
  return color;
}

/** The colour kept beside the board `file`, read behind the guards of a board's read; undefined when none is yet. */
export function loadColor(file: string): string | undefined {
  deskFolder(file);
  return readJsonFile(colorFile(file), readColor);
}

/** The colours the boards of `projects` keep, and the projects whose board keeps none yet. */
export function colorsStanding(root: string, projects: readonly string[]): { kept: string[]; lacking: string[] } {
  const kept: string[] = [];
  const lacking: string[] = [];
  for (const project of projects) {
    const file = boardFile(root, project);
    try {
      const color = loadColor(file);
      if (color !== undefined) kept.push(color);
      else if (loadBoard(file, project).exists) lacking.push(project);
    } catch {
      // Intended: the desk's state says at every read why a board or its colour does not read; the board gets one, if it has none, once it does.
    }
  }
  return { kept, lacking };
}

/**
 * Gives each board of `projects` that keeps no colour its own, kept from then on: the one `before` says it showed, when
 * no other board has it (in `before`'s order), else one drawn (pickColor) away from every one kept. Written only where
 * there is still none, under the board's lock: of two desks giving it at once, one colour stays and both show it.
 */
export function giveColors(root: string, projects: readonly string[], before: ReadonlyMap<string, string>, random: () => number = Math.random): void {
  if (colorsStanding(root, projects).lacking.length === 0) return;
  withLock(path.join(root, COLORS_LOCK), () => {
    const { kept, lacking } = colorsStanding(root, projects);
    const given = new Map<string, string>();
    const taken = () => [...kept, ...given.values()];
    // Those that stay as they were first, so that every colour drawn is away from them too.
    for (const [project, color] of before) if (lacking.includes(project) && !taken().includes(color)) given.set(project, color);
    for (const project of lacking) if (!given.has(project)) given.set(project, pickColor(taken(), random));
    eachStep([...given].map(([project, color]) => () => keepColor(root, project, color)));
  }, { waitMs: LOCK_WAIT_MS });
}

function keepColor(root: string, project: string, color: string): void {
  const file = boardFile(root, project);
  withBoardLock(root, project, () => {
    if (loadColor(file) === undefined) writeJson(colorFile(file), { color });
  }, { waitMs: LOCK_WAIT_MS });
}
