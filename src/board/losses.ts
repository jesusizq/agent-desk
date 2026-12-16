// The cards hand edits took off a board (BoardLoss), kept by the store until the developer answers on the desk (put
// it back, or it is deleted): the one owner of how they are read back, joined and settled.
import { fields, InputError, isoTime, list, oneOf, optional, sha256, text } from "../core/check.ts";
import { BOARD_COLUMNS, type BoardLoss } from "../core/protocol.ts";
import { BOARD_MAX_CHARS, cardIdOf as cardId } from "./board.ts";
import { type BoardBack, boardProject, OUTSIDE_NAME } from "./file.ts";

/** A loss the developer answered: the same card lost from the same text (`from`) is never shown again. */
export type SettledLoss = { project: string; id: string; from: string };
/** What the store keeps: the losses waiting for an answer, and the latest answered (SETTLED_KEPT). */
export type BoardLosses = { losses: BoardLoss[]; settled: SettledLoss[] };

/** How many answered losses are remembered: one only matters while board.last is still the text it was lost from. */
export const SETTLED_KEPT = 200;

const column = oneOf(BOARD_COLUMNS);

/** The losses as the store keeps them, every field checked: a record that does not read is refused, naming it. */
export function readBoardLosses(value: unknown, where: string): BoardLosses {
  const f = fields(value, where);
  const losses = list(f.losses, `${where}: losses`, (v, w): BoardLoss => {
    const l = fields(v, w);
    const kept = optional(l.kept, `${w}.kept`, (k, kw) => {
      const name = text(k, kw, 64);
      if (!OUTSIDE_NAME.test(name)) throw new InputError(`${kw}: expected the name of a file of the board's outside/, got ${JSON.stringify(name)}`);
      return name;
    });
    return {
      project: boardProject(text(l.project, `${w}.project`, 128), `${w}.project`),
      id: cardId(l.id, `${w}.id`),
      title: text(l.title, `${w}.title`, BOARD_MAX_CHARS),
      column: column(l.column, `${w}.column`),
      at: isoTime(l.at, `${w}.at`),
      lines: text(l.lines, `${w}.lines`, BOARD_MAX_CHARS),
      from: sha256(l.from, `${w}.from`),
      ...(kept === undefined ? {} : { kept }),
    };
  });
  const settled = list(f.settled, `${where}: settled`, (v, w): SettledLoss => {
    const s = fields(v, w);
    return { project: boardProject(text(s.project, `${w}.project`, 128), `${w}.project`), id: cardId(s.id, `${w}.id`), from: sha256(s.from, `${w}.from`) };
  });
  const twice = losses.find((l, i) => losses.findIndex((o) => o.project === l.project && o.id === l.id) !== i);
  if (twice) throw new InputError(`${where}: losses: #${twice.id} of ${twice.project} is listed twice; keep one of its entries`);
  return { losses, settled };
}

/** Whether `loss`'s card is on its board again (`back`). */
export const isBack = (loss: BoardLoss, back: BoardBack | undefined): boolean => back !== undefined && loss.project === back.project && back.ids.has(loss.id);

const isSettled = (kept: BoardLosses, loss: BoardLoss): boolean => kept.settled.some((s) => s.project === loss.project && s.id === loss.id && s.from === loss.from);

/**
 * The losses kept with those `found` joined and those whose card is `back` over: each found not answered already (the
 * same card lost from the same text), replacing a kept one of the same card, whose text it was lost from is older; each
 * kept of `back`'s project whose card is on its board again left out: that loss is over, so a later delete of the card
 * is never shown as it. One found without the outside/ file keeping its text (a write started again finds it so) takes the file a
 * kept loss from that same text names.
 */
export function withLosses(kept: BoardLosses, found: readonly BoardLoss[], back?: BoardBack): BoardLosses {
  const keptIn = (loss: BoardLoss) => kept.losses.find((l) => l.project === loss.project && l.from === loss.from && l.kept !== undefined)?.kept;
  const fresh = found.filter((loss) => !isSettled(kept, loss)).map((loss) => {
    const file = loss.kept ?? keptIn(loss);
    return file === undefined ? loss : { ...loss, kept: file };
  });
  const replaced = (l: BoardLoss) => fresh.some((f) => f.project === l.project && f.id === l.id) || isBack(l, back);
  return { losses: [...kept.losses.filter((l) => !replaced(l)), ...fresh], settled: kept.settled };
}

/**
 * The losses kept with the one of `project`'s card `id` answered: it leaves the list and is remembered (SETTLED_KEPT).
 * `shown`: the loss as the desk showed it, for one no write has kept yet (found since the board's last write). Undefined
 * when none waits.
 */
export function settleLoss(kept: BoardLosses, project: string, id: string, shown?: BoardLoss): { kept: BoardLosses; loss: BoardLoss } | undefined {
  const loss = kept.losses.find((l) => l.project === project && l.id === id) ?? (shown?.project === project && shown.id === id ? shown : undefined);
  if (loss === undefined) return undefined;
  const settled = [...kept.settled, { project, id, from: loss.from }].slice(-SETTLED_KEPT);
  return { kept: { losses: kept.losses.filter((l) => l !== loss), settled }, loss };
}

/**
 * The losses of `project` the desk shows: those kept and those `found` now (`loadIds`), not answered, each card
 * once (the kept one first), and none whose id is back on the board or in its archive (`present`).
 */
export function shownLosses(kept: BoardLosses, project: string, found: readonly BoardLoss[], present: ReadonlySet<string>): BoardLoss[] {
  const all = withLosses(kept, found.filter((f) => !kept.losses.some((l) => l.project === project && l.id === f.id))).losses;
  return all.filter((l) => l.project === project && !present.has(l.id));
}
