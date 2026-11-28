// @ts-check
// The page's errors sent to the desk's error log (POST /api/errors): one module for the server, which
// checks them, and the page, which sends them, which the desk also serves.

/** The most characters of one error's text, of the page path it happened on. */
export const PAGE_ERROR_MAX = 2000;
export const PAGE_ERROR_PATH_MAX = 200;
/** The most errors one request carries, and one page sends in a minute; the same error again only counts. */
export const PAGE_ERRORS_BATCH_MAX = 20;
export const PAGE_ERRORS_PER_MINUTE = 20;
/** How many times the same error came, at most, as one entry. */
export const PAGE_ERROR_COUNT_MAX = 1_000_000;
/** What device the page ran on: this computer, a phone (another device in one column), or another device. */
export const PAGE_DEVICES = /** @type {const} */ (["computer", "phone", "other device"]);
/** @typedef {(typeof PAGE_DEVICES)[number]} PageDevice */
/** @typedef {{ message: string, path: string, device: PageDevice, count: number }} PageError */

/**
 * What an error says: its name and message, then its stack, or for anything thrown that is not an Error
 * its text; the one describer of the server, the page and its worker. V8's stack starts with the name and
 * message, Safari's and Firefox's hold only the frames, so those are put before it. Never throws: whoever
 * reports an error must not fail for it. @param {unknown} error @returns {string}
 */
export function describeError(error) {
  try {
    if (!(error instanceof Error)) return typeof error === "string" ? error : String(error);
    const [head, stack] = [String(error), error.stack];
    if (typeof stack !== "string" || stack === "") return head;
    return stack === head || stack.startsWith(`${head}\n`) ? stack : `${head}\n${stack}`;
  } catch {
    // Suppressed on purpose: a value with no text (Object.create(null), a revoked Proxy) is still reported.
    return `a thrown ${typeof error} that cannot be turned into text`;
  }
}
