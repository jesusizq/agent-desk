// A conversation that went on under another session id (`continuedAs`): followed here only, for whoever
// asks which session a record or a card's lock belongs to today.
import type { Session } from "./protocol.ts";

type Link = Pick<Session, "state" | "continuedAs">;

/** The session a lock names today (`holder`), and the sessions still running (`live`): a lock whose holder is not among them has ended. */
export type LockRules = { readonly live: ReadonlySet<string>; readonly holder: (lock: string) => string };

/**
 * The sessions a conversation went on under, from `id`: each one naming the id it continued as is followed
 * to it, to the last, which `session` may not know (`known` undefined). Each is asked for once; a cycle
 * stops where it closes.
 */
export function* continuedFrom<S extends Link>(id: string, session: (id: string) => S | undefined): Generator<{ id: string; known: S | undefined }> {
  const seen = new Set<string>();
  for (let at: string | undefined = id; at !== undefined && !seen.has(at); ) {
    seen.add(at);
    const known = session(at);
    yield { id: at, known };
    at = known?.continuedAs;
  }
}

/**
 * The session a card's lock names today: the last one known of the conversation that took it. One not
 * ended is the last, whatever id it names: resumed, it runs as itself. A lock naming a session not known
 * names itself.
 */
export function lockHolder(lock: string, session: (id: string) => Link | undefined): string {
  let holder = lock;
  for (const { id, known } of continuedFrom(lock, session)) {
    if (known === undefined) break;
    holder = id;
    if (known.state !== "ended") break;
  }
  return holder;
}

/** `lockHolder` among `sessions`. */
export function lockHolders(sessions: readonly (Link & Pick<Session, "id">)[]): LockRules["holder"] {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  return (lock) => lockHolder(lock, (id) => byId.get(id));
}
