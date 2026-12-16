// «Edit file» on the desk (owner's decision, step 2): the whole board.md read for the editor, and the review of the
// developer's text as they type. Both only read, behind the guards of a board's read; the save is a kind of
// BOARD_EDITS (board-moves.ts), written through the board writer.
import * as os from "node:os";
import * as path from "node:path";
import { fields } from "../core/check.ts";
import { boardSha, parseBoard } from "../board/board.ts";
import type { FileReview } from "../core/protocol.ts";
import { boardTextIn, fileChoices, parseEdited, reviewFile } from "../board/file-edit.ts";
import { BOARD_MAX_BYTES, BoardMissing, boardFile, boardsRoot, givenIds, idsOf, loadArchive, loadBoard } from "../board/file.ts";

/** The most a request carrying a board's text (or two, a review's) may weigh: each escaped in JSON, 6 bytes a character at most. */
export const BOARD_TEXT_BODY_LIMIT = 2 * 6 * BOARD_MAX_BYTES + 64 * 1024;

/** board.md as the editor opens it: its text, the sha256 a save checks it against, and where it is (`~` for the home folder). */
export type BoardFile = { project: string; text: string; sha: string; path: string };

/** `project`'s board.md for «Edit file»; BoardMissing when it has none, a board that does not read refused naming its line. */
export function boardFileOf(project: string): BoardFile {
  const file = boardFile(boardsRoot(), project);
  const loaded = loadBoard(file, project);
  if (!loaded.exists) throw new BoardMissing(`there is no board of ${project} to edit`);
  return { project, text: loaded.text, sha: boardSha(loaded.text), path: shown(file) };
}

/**
 * What saving the text in the body (`text`) over the one the editor read (`base`) does, and what it asks first, as
 * the save will judge it (reviewFile): `choices`, the developer's answers so far. Nothing is written. A text that
 * does not read as a board is refused naming its line (BoardLineError).
 */
export function reviewOf(project: string, body: unknown): FileReview {
  const f = fields(body, "body");
  const base = parseBoard(boardTextIn(f.base, "base"), "the text you opened");
  const after = parseEdited(boardTextIn(f.text, "text"));
  const file = boardFile(boardsRoot(), project);
  return reviewFile(base, after, { given: givenIds(file), archived: idsOf(loadArchive(file)) }, fileChoices(f.choices, "choices"));
}

/** A path as the page shows it: under the home folder, from `~`. */
function shown(file: string): string {
  const home = os.homedir();
  return file.startsWith(home + path.sep) ? `~${file.slice(home.length)}` : file;
}
