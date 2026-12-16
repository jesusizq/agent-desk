// The folders a session may be started in: those of the projects and sessions the desk knows, and those
// at most two levels inside the developer's projects folder (~/Projects). Reads folder names only, never
// what is in them, and follows no link out of that folder.
import * as fs from "node:fs";
import * as path from "node:path";
import { InputError } from "../core/check.ts";
import { reasonOf } from "../store/error-log.ts";
import { isCode } from "../store/fsx.ts";

/** A folder inside the projects folder, by its path and its name under it (`personal/miniaturz`). */
export type Place = { path: string; name: string };

/** The folder for «Nothing in particular»: one the developer makes once; the desk makes no folder. */
export const SCRATCH = "scratch";
/** The most folders listed: enough for any projects folder, a bound on what a page is sent. */
const PLACES_MAX = 2000;

/** `root`'s real path: the folders inside it are compared with it, so a link to it still works. */
export function projectsRoot(root: string): string {
  try {
    return fs.realpathSync(root);
  } catch (error) {
    throw new InputError(`the projects folder ${root} cannot be read (${reasonOf(error)}); make it, or start in a project the desk knows`);
  }
}

/** The folders (not links, not hidden) right inside `dir`, by name; with `withGit`, whether a `.git` is among its entries. */
function folderNames(dir: string): { folders: string[]; git: boolean } {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  return {
    folders: entries.filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name).sort(),
    git: entries.some((e) => e.name === ".git"),
  };
}

/**
 * The folders at most two levels inside `root` (its real path), by their names alone: each folder of the
 * first level, and the folders inside it unless it is a git checkout (its own folders are its project's).
 * A second-level folder that cannot be read is left out, with the reason in `problems`.
 */
export function placesIn(root: string, problems: string[]): Place[] {
  const places: Place[] = [];
  for (const first of folderNames(root).folders) {
    const at = path.join(root, first);
    places.push({ path: at, name: first });
    let inside: { folders: string[]; git: boolean };
    try {
      inside = folderNames(at);
    } catch (error) {
      problems.push(`${at}: its folders cannot be listed (${reasonOf(error)})`);
      continue;
    }
    if (!inside.git) for (const second of inside.folders) places.push({ path: path.join(at, second), name: `${first}/${second}` });
    if (places.length >= PLACES_MAX) break;
  }
  return places.slice(0, PLACES_MAX);
}

/**
 * `value` as a folder a session may start in, or an InputError saying why not: an absolute folder whose
 * real path is itself (no link anywhere in it), that is one of `known` (the folders of the projects and
 * sessions the desk recorded) or lies one or two levels inside `root` (the projects folder's real path),
 * under no hidden folder. A path is only ever one the page was offered; this refuses any other.
 */
export function startFolder(value: unknown, known: readonly string[], root: string): string {
  if (typeof value !== "string" || !path.isAbsolute(value) || path.normalize(value) !== value || value.length > 4096) {
    throw new InputError(`folder: expected an absolute folder path, got ${JSON.stringify(typeof value === "string" ? value.slice(0, 200) : value)}`);
  }
  let real: string;
  try {
    real = fs.realpathSync(value);
  } catch (error) {
    throw new InputError(isCode(error, "ENOENT") ? `folder: ${value} does not exist (any more); nothing was started` : `folder: ${value} cannot be read (${reasonOf(error)}); nothing was started`);
  }
  if (real !== value) throw new InputError(`folder: ${value} goes through a link (it is ${real}); nothing was started`);
  if (!fs.statSync(real).isDirectory()) throw new InputError(`folder: ${value} is not a folder; nothing was started`);
  if (known.includes(real)) return real;
  const parts = path.relative(root, real).split(path.sep);
  if (parts.length > 2 || parts.some((p) => p === "" || p === ".." || p.startsWith("."))) {
    throw new InputError(`folder: ${value} is neither a project the desk knows nor a folder at most two levels inside ${root}; nothing was started`);
  }
  return real;
}
