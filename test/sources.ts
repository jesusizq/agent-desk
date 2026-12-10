import * as fs from "node:fs";
import * as path from "node:path";

/** The files under `dir`, at any depth, whose path relative to it matches `name`, sorted. */
export function filesUnder(dir: string, name: RegExp): string[] {
  return fs
    .readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((file) => name.test(file) && fs.statSync(path.join(dir, file)).isFile())
    .sort();
}
