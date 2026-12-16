# start-session — data manifest

The «Hoy» captures come from a separate desk instance: the demo store (`scripts/demo.ts`, time
2026-12-16T10:30:00Z) and two boards made with `agent-desk board add` (web-shop, invoices-api), in a
fresh `/tmp` folder on its own port. Every drawing uses the same demo content. "Real" means the field or
action exists today; "New" means the mock proposes it. Folder names under `~/Projects` in the drawings
are examples (`personal/miniaturz` is the owner's own example), not a listing.

| Element | Field or source | Class | Note |
| --- | --- | --- | --- |
| Top bar: logo, project filter, bell, Display | page header | ✅ Real | |
| Project header: name, branch, path, its sessions, «+ Add», «⋯» | project scan + sessions + board | ✅ Real | |
| «⋯» menu: «Close project» (with «2 sessions are running»), «Archived · N» | `projectMenu` (`src/web/closed.js`) | ✅ Real | Archived shows only while the archive holds a card |
| «Start a session here» in the «⋯» menu | — | 🆕 New | all forms of tab 1 |
| «New session» button / «+» on the phone (A), «Start» + «Start elsewhere…» (B), always-open box (C) | — | 🆕 New | tab 1, one to choose |
| «New session» window: Where, First message, «Start», the line saying what will happen | — | 🆕 New | tab 2 |
| Open projects in the list, with running sessions and branch | sessions' `project`, metrics `branch` | ✅ Real data, 🆕 new list | a project only known by its board has no folder today |
| Other folders in `~/Projects` (two levels), search | listing of `~/Projects` | 🆕 New | needs the new read exception (rule 3) |
| «Nothing in particular» / scratch folder | — | 🆕 New | Decision 1 |
| Microphone in the first-message box | dictation (`src/web/dictate.js`) | ✅ Real | the box is new |
| Armed button «Start in web-shop?» | `armedButton` pattern (Close project) | ✅ Real pattern, 🆕 new use | Decision 7 |
| «Started in web-shop · Go to session» bar, «Starting…» in the project header | bottom bar exists; «Go to session» exists | 🆕 New text | |
| Card window: title, count, project, column, Delete, subtasks, «Session» | card window (`src/web/window.js`) | ✅ Real | today it says «No session holds this card» |
| Card id `#a3f9c1` | card id, editable-board step 2 | ⏳ Decided, not built | 6 hex form chosen by the owner |
| «ended 2 h ago · its last step: …» on the card | session `endedAt`, last message | ⚠️ Derived | the "left" card of task-life.plan.md, step 1 |
| «Continue» on a left card (A starts a session, B resumes, C copies a line) | — | 🆕 New | A and B change task-life.plan.md («a line to copy; the desk starts no process») |
| Card's note read first by the session that continues | card note, task-life step 3 | ⏳ Planned | |
| Past sessions of a project: title, ended, branch, card | session `title`, `endedAt`, `project.worktree`, `id` | ✅ Real data, 🆕 new list | no page lists past sessions today |
| «Resume» (`claude --resume <id>`) | Claude Code 2.1.348 `--resume` | 🆕 New | in the adapter, never in the core |
| «Sessions of this card» (B), «Past sessions» page (C) | — | 🆕 New | |
| Rule texts (tab «Reglas») | `.claude/rules/security*.md`, `AGENTS.md` | ✅ Real «Antes» | quoted word for word from the files at commit time |

Not drawn: the tmux side on the computer (a new window, as when the developer opens one), the
history search, choosing a model at start (Decision 6), what the session does after its first
message.
