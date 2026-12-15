# general-look: data manifest

Exploration: `general-look.html` (2026-12-15). The whole desk's look, after the developer's note of
15/12 («la interfaz sigue viéndose ilegible y, sobre todo, fea; no basta con las caras de las
tarjetas»). Tab 1: three directions (A grey lanes and white cards, the pick; B rows without boxes;
C monochrome with one colour), each drawn as the board and a session's window, at 1280 px and at
390 px. Tab 2: three shapes for the session's buttons (A a small row, B Compact beside the context,
the pick; C one «Session» menu), drawn in A's look.

Already decided and kept in every direction: identity A (dark text on white, indigo only on what
waits for the developer, today's state colours, 4 sizes and 2 weights), the four columns and their
order, Waiting in two parts, To do as one-line rows, Done as each project's latest three and
"N more", the card faces «A» chosen on 15/12. Rejected earlier and not proposed again: monospace
console (identity B), serif on paper with red ink (identity C, harmony s3 B), soft colour blocks
(identity D), dense terminal rows (harmony s3 C).

## How the pictures were made

- `captures/general-look/today-desktop.png`, `today-phone.png`: the live desk at
  http://127.0.0.1:7420, loaded read-only in headless Chrome on 2026-12-15 (1440 × 1000; 390 px at
  2×, whole page). No click, no key: opening a card marks its results seen, so no window was opened.
- `today-window-desktop.png`, `today-window-phone.png`: copies of `test/visual/linux/window-busy-light.png`
  and `phone-window.png` at d119c67, the current code's own rendering with the demo store (English
  demo content), because no session window of the live desk could be opened without a write.
- Every direction: drawn as HTML in the page from one fixture, captured from the page itself into
  `~/Projects/personal/wt/general-look-shots/` (`va-*`, `vb-*`, `vc-*`, `row-*`); the generator and
  capture scripts are in `~/Projects/personal/wt/general-look/`.
- Typeface: Ubuntu first, then the page's system stack: what `system-ui` gives on the developer's
  desktop; a phone gives its own system face.

## Data-bound elements

| Element (where drawn) | Source | Class | Count |
|---|---|---|---|
| Column names and counts "Waiting on you 7", "Waiting 6", "In progress 11", "To do 12", "Done 28" | live board, 15/12 | ✅ Real | 4 columns |
| Waiting cards: title, subtasks, waits line | `Card.title`, `countOf`, `Card.waits`; live board | ✅ Real | 6 of 6 Waiting cards |
| Two waits lines cut in the live page ("…el número del puerto…", "…y suban los…") | drawn as seen, their end unknown | ⚠️ Cut at source | 2 |
| "Outreach: revisar y programar…" with "Working" and its waits line | live board; waits line from the face-A drawing of 14/12 | ✅ Real | 1 |
| "2 review rounds to open" card for the session «Revisión primeros correos a asociaciones», no card | face-A drawing of 14/12 (`LooseRow`, review rounds) | ⚠️ 14/12 data | on 15/12 the live board shows this session's review in Done and three reviews on the Outreach card |
| In progress: the cards one session holds, joined; "1 agent", "6 agents" and their descriptions | `Card.lock`, `Agent.goal`; live board | ✅ Real | 5 of 11 cards drawn (2 sessions) |
| "15 min" on the single agent | `agentAge` | ✅ Real | 1 |
| "New" | `newMessage` (`unread`) | ✅ Real | 2 |
| To do rows | live board; titles cut by the page, drawn to their known start and "…" | ⚠️ Cut at source | 12 of 12 |
| Done rows and "21 more" | live board, latest card of each project, plus the second and third seen in the desktop capture | ✅ Real | 7 drawn + 21 = 28 |
| Project names and colours | `PALETTE` (`src/web/format.js`), read off the capture | ✅ Real | 5 projects |
| "2 warnings" | live header | ✅ Real | 1 |
| Phone: a project folded with its first title whole on two lines, "+2 more", "3 cards · 6 agents · New" | today a folded project is one line cut mid-word (`pv-fold`); counts derivable | ✅ Real (derivable), new drawing | — |
| Phone header in one row: logo, "All projects ▾", bell with count, Display | today three rows (brand and buttons, then the project bar scrolling sideways) | ❌ New control | the filter's behaviour (several projects at once) is unchanged |
| C only: "All projects ▾" on the desktop too, no project colours, no state marks | header, `PALETTE`, state marks exist today | ❌ Removes decided colours | — |

## The session's window

| Element (where drawn) | Source | Class | Count |
|---|---|---|---|
| Title, "0/4", project, "In progress", "Working" | the card "Legibilidad de las tarjetas…" and its session on the live board | ✅ Real | 1 |
| Session name «Skills de handoff y trabajos de agent-desk» | live board (lock chip) | ✅ Real | 1 |
| The developer's message | his note of 15/12, verbatim | ✅ Real | 1 |
| The session's reply | first sentence from the live "New" line (its end "reinicio el…" completed as "el desk"); second sentence written for the mock | ⚠️ Partly written | 2 paragraphs |
| "Context 64%" | `Metrics.contextPercent`; the value is illustrative | ⚠️ Example value | — |
| The four subtasks | not read (the card's subtasks were not opened) | ❌ Written for the mock | 4 |
| Six agents and their times | live board (descriptions); times 12, 4, 4, 4, 4, 3 min from the live capture | ✅ Real | 6 |
| Compact's instructions "keep the decisions on faces A and the open review" | `Session.compactInstructions`; the text is written for the mock | ⚠️ Example text | — |

## The session's buttons (tab 2)

| Element | Source | Class |
|---|---|---|
| Compact, its confirmation "Send /compact?" and the instructions shown with it | `typedCommands`, `TEXT.control.confirm` (`src/web/control.js`, `text.js`) | ✅ Real |
| Interrupt (sends Esc) | `keyButton(… "interrupt")` | ✅ Real |
| No handoff key | today `m.coldResume.command` ("/ahorro:handoff") | ✅ Real, removed by decision |
| Delete card, End session in the ⋯ menu | the window's Delete (`1ff909d`), `endButton` | ✅ Real, moved |
| Go to session | `TEXT.goTo` | ✅ Real |
| Dialog keys (1–5, Enter) | `dialogKeys`; only while a dialog is open | not drawn |
| Buttons drawn 24–32 px high; on a phone each keeps a 44 px touch area | today 30 px, 44 px on a phone (`style.css` 83, 1330) | new drawing |

## Not drawn or not checked

- The dark theme (the desk has one; none of the three was drawn dark).
- A card risen to Waiting on you with its question open (the large question card), a review page,
  the History of a session, the Display and warnings menus, drag and drop.
- The live desk's session window (opening it would mark results seen).
- B and C inside a real browser on a real phone; the 390 px drawings are headless Chrome at 2×.
