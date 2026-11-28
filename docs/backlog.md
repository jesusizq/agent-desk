# Backlog

Work noticed and parked, with what is known so far. An item leaves this file when it is done or dropped.

## Autocorrect sometimes off in a session's reply box (iPhone)

- Seen by the owner in a session's view: "sometimes it does not correct". In a review of four static
  boxes (rv-mwyxhq0u-000546fc124) all four corrected well.
- The owner types with Microsoft SwiftKey (EN ES), which sometimes fails to load and Apple's keyboard
  shows instead; Apple's corrects only in the language it has on. Waiting for the owner to note which
  keyboard (and language) shows the next time it fails.
- If only Apple's: not the desk (add Apple's Spanish keyboard in Ajustes › General › Teclado).
- If SwiftKey too: suspect a redraw resetting the keyboard's context. Candidates: `move()` in
  src/web/dom.js falling back to insertBefore + focus + setSelectionRange without `moveBefore` (iOS
  Safari), the `live.value` write in onKept (src/web/answer.js), fitBox, attribute writes during a
  patch. Plan: a one-file review page with one box per operation on a timer plus a control, the owner
  marks which breaks, then fix that one with a page test.

## `(error as Error).message` casts left

- `reasonOf` (src/store/error-log.ts) describes any thrown value; 47 casts remain outside the sites
  5c51a06's commit covered (src/store, src/core, src/project, src/cli, src/server push/feed and
  server.ts:153/175, adapters/claude-code/usage.ts, adapters/vscode). A thrown non-Error shows as
  «undefined» there. fsx.ts:48 cannot import error-log.ts (cycle): it needs the describer moved lower.

## Fractional window sizes fall between the layouts

- The desktop blocks use `(min-width: 701px) and (min-height: 501px)` and the phone blocks
  `(max-width: 700px), (max-height: 500px)` (style.css, `ONE_COLUMN` in layout.js, `PORTRAIT` in
  header.js); a window 700–701 px wide or 500–501 px tall (zoom makes these easy) matches neither.
  Range syntax, `(width > 700px)` against `(width <= 700px)`, makes them exact complements.

## A lock's release can remove the next holder's lock (src/store/fsx.ts)

- `release` reads the lock's token and then removes the path, two steps. A holder whose fn runs past
  LOCK_STALE_MS (15 s) can have its lock taken over between the two, and its rmSync then removes the
  new holder's lock, letting a third process in.
- Parked: exclusion is already broken once a fn passes 15 s (its lock is taken over while it runs);
  Linux has no conditional unlink; renaming the lock away on every release would leave a stray
  `.lock.stale` file whenever a process is killed between the rename and the removal, and status
  lines are killed routinely.
- The real remedy: keep every fn well under 15 s.
