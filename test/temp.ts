import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const RETRIES = 10;
const RETRY_MS = 100;
/** The directories this process made and has not removed: what mkdtemp returned, never a name found by looking. */
let made: string[] = [];

/**
 * A new directory in the temp dir, its name starting with `prefix`, removed when this process ends, failed tests or not:
 * the machine empties /tmp at boot, for minutes when every run leaves its own. The one way a test makes one (temp.test.ts).
 */
export function tempDir(prefix: string): string {
  if (made.length === 0) process.once("exit", removeMade);
  const dir = fs.mkdtempSync(path.resolve(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
}

function removeMade(): void {
  const why = new Map<string, string>();
  for (let tries = 0; ; tries++) {
    made = made.filter((dir) => {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
        return false;
      } catch (error) {
        why.set(dir, (error as Error).message);
        return true;
      }
    });
    if (made.length === 0 || tries === RETRIES) break;
    // A process a test started may still be writing there (ENOTEMPTY). Not rmSync's own retryDelay: under 1 s it waits nothing.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_MS);
  }
  // Said, and the run's result left as its tests gave it: what stays in the temp dir breaks none of them.
  for (const dir of made) console.error(`left in the temp dir, to remove by hand: ${dir}: ${why.get(dir)}`);
}
