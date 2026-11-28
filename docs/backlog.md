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

## Page tests that fail under heavy load

page-arrivals "goes back into the needs pill by itself…" and dictation "stops a transcription that
does not answer in time…" fail now and then at a load average above ~20 and pass alone.

## A restored review tab counts as opened

- Any opening of a review marks it opened (`openedAt`), also a browser restoring a `#rv=` tab, so a
  terminal prompt after that answers it. Accepted for now.
