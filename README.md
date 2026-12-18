# agent-desk

**Stop watching terminals.** agent-desk tells you when an AI coding session needs you, and you answer
without going to look for it.

<p align="center">
  <img src="docs/images/dashboard.png" width="720" alt="The dashboard: the board, each question answered in its card in Waiting on you, the work in progress beside them">
</p>

You run several AI coding sessions across a few projects, each with its own swarm of sub-agents,
and step away. When you come back, one browser tab shows:

- **What needs you, in order.** Every project's board in one kanban (Waiting on you, In progress,
  To do, Done), each session inside the card it holds. A session that needs you brings its card into
  Waiting on you, the oldest wait first, its questions, permission prompts, reviews and failures a
  line each; the oldest question is open in its card, with the session's whole message before its
  options. Answer on the page (one click on an option, or a few words) and the session carries on by
  itself; or
  press "Go to session" and its exact terminal tab comes to the front.
- **What finished,** with pictures to review: before/after with a slider, zoom, and the local URL to
  see it live.
- **Pages to review at your pace:** a page a session made for you to choose from (proposals,
  variants, a checklist) opens whole on the desk, keeps your answers across devices and days, and
  goes back to the session with one click. A new round calls you as a question does until you open it.
- **What is happening now:** each session, its agents (recorded by hooks as they launch, resume and
  stop, never by the model), what each one is doing, which are blocked, which wait at a
  `load-gate.sh` for the machine's load to drop, and which failed, the local
  servers its commands started (found by themselves, with their link), and which sessions wrote
  something you have not read.
- **Where each branch stands:** under a session's agents, each agent's branch and worktree read from
  git (commits ahead and behind, merged or landed by cherry-pick, commits not pushed to its
  upstream, uncommitted files, last commit, what runs in it), with how old the
  reading is; `agent-desk status` prints the same for the session, and before a compaction it is
  kept for the session to get back.
- **What was said,** so a question makes sense without scrolling back through the terminal.
- **Warnings before something breaks:** a disk nearly full, the machine loaded past its cores,
  short of memory or at 95 °C, a plan window running out before its reset, worktrees piling
  up (how much each takes, which are already merged into the main branch or landed there by
  cherry-pick, and the commands to remove them and their branches, copied, never run), each a row
  of the bell menu, whose bell counts them; a session's context nearly full shows in the head
  of its window.
- **From your phone,** through your own Tailscale tailnet, behind a PIN.

It costs almost nothing: a short set of instructions per session; everything else is done
by deterministic hooks that never go through the model. No cloud and no telemetry: nothing leaves
your machine except an opt-in push telling a locked phone how many questions and new review rounds wait. It never writes
into the projects it follows (no files, no rules, no commits).

It knows nothing about any one AI tool: each tool reports through a thin adapter (`adapters/<tool>/`)
over a plain file-and-CLI protocol. Claude Code has one today; Codex, Grok or any other agent CLI
needs its own adapter, and nothing else changes.

It runs on 127.0.0.1, makes no network calls except the opt-in push to a locked phone (below), and keeps its data in `~/.cache/agent-desk/` (override
with `AGENT_DESK_HOME`). Product specification in [AGENTS.md](AGENTS.md); protocol in
[docs/protocol.md](docs/protocol.md).

## Requirements

- Linux: a session's process and terminal are found through `/proc`.
- Node.js 24 or later. It runs the TypeScript sources directly: no build step and no runtime
  dependencies; Node's compile cache, in the store, keeps them stripped between runs. The commands use the `node` on `PATH` when it is recent enough, else the newest one
  installed with nvm, so a project that pins an older Node does not break the hooks.
- An AI tool with an adapter (today: Claude Code), for sessions to report to the desk.
- A browser from 2023 or later: Chrome 112, Firefox 116, Safari 17 (macOS and iOS). The tests run
  the page in Chrome. An older browser also marks the joiners and selectors of an emoji as hidden
  characters (it lacks the regex `v` flag); what the desk accepts is decided by the desk, not by it.
- Optional: VS Code (for "Go to session"), tmux (for the desk to type into a session: keys,
  `/compact`, `! ` commands), Tailscale (for the phone).

## Install on your computer

**1. Get it and put the two commands on your `PATH`:**

```sh
git clone https://github.com/jesusizq/agent-desk.git
cd agent-desk
ln -s "$PWD"/bin/agent-desk "$PWD"/bin/agent-desk-claude ~/.local/bin/
```

**2. Start the desk** and open http://127.0.0.1:7420:

```sh
agent-desk serve              # --port N or AGENT_DESK_PORT to change the port
```

To have it start at login and restart if it stops, use a systemd user unit,
`~/.config/systemd/user/agent-desk.service`. Paths must be absolute because systemd does not read
your shell's `PATH`; `command -v node` prints Node's.

```ini
[Unit]
Description=agent-desk

[Service]
ExecStart=/usr/bin/node /path/to/agent-desk/src/cli/main.ts serve
Restart=on-failure

[Install]
WantedBy=default.target
```

```sh
systemctl --user enable --now agent-desk
```

With Node from nvm, use
`ExecStart=/bin/bash -c 'source "$HOME/.nvm/nvm.sh" && exec node /path/to/agent-desk/src/cli/main.ts serve'`.

**3. Connect Claude Code** by installing the adapter as a plugin, from the repository folder:

```sh
claude plugin marketplace add ./adapters/claude-code
claude plugin install agent-desk@agent-desk
```

Sessions started from then on appear on the desk. To also see each session's context, plan usage and
model, wrap your status-line command (see [the adapter's README](adapters/claude-code/README.md#status-line)).

**4. Optional: "Go to session" in VS Code.** This extension brings the session's terminal to the
front:

```sh
npm run package:vscode
code --install-extension dist/agent-desk-vscode-0.1.0.vsix
```

On your own computer there is no PIN and nothing else to set up. Everything installs into your own
configuration (Claude Code plugins, VS Code extensions), never into a project.

To try the page with made-up sessions, without touching your data:

```sh
dir=$(mktemp -d) && node scripts/demo.ts "$dir" && AGENT_DESK_HOME="$dir" agent-desk serve --port 7431
```

## Decisions a session can look up

Every answer you gave is kept with its date and how the session understood it. A session, or you,
reads what its project already decided, newest first, instead of asking again:

```sh
agent-desk decisions --search "vat rounding"   # every word, any case or accent; 20 shown, --limit N
agent-desk decisions --project invoices-api    # another project, by name or by folder
```

```text
Decisions in invoices-api (/home/demo/Projects/invoices-api), newest first: 2 of 2.

2026-11-10 09:05Z · session "VAT rounding" (demo-iva)
  Asked: Round the VAT per line?
  Answer (next message in the terminal): Per line, like the PDF

2026-11-10 08:32Z · session "VAT rounding" (demo-iva)
  Asked: Number invoices with one series per year?
  Answer: Yes, one series per year
  Understood as: Format 2026-0001; the counter restarts at 1 every 1 January.
```

An answer given on the desk to that very question, or in the session's own dialog, is certain. One
taken from the next message you typed in the terminal is marked as such: you may have written about
something else. When you did, the session runs `agent-desk unanswered`: the question opens again in
its session's card, in Waiting on you, and your message stays in the conversation, not as a decision. An
interpretation (`agent-desk interpret`) goes only on an answer given in the session's current turn.

It also lists the decisions sessions reported with their results, and the ones archived after 60
days, until the archive deletes them 30 days later. `--json` gives the whole records; details in [docs/protocol.md](docs/protocol.md#cli).

What you send again and again ("go on", "commit and push") is saved once as a **saved reply**: a
chip above every box that writes to a session, the same on the phone and the computer. A tap sends
it as written; a long press or right-click puts it in the box to change first. The pencil beside the
box's attach button (**Save replies…**, then **Edit replies**) changes them, one per line, 20 at most.

**Dictation**, optional: `scripts/setup-whisper` installs whisper.cpp with CUDA and its
large-v3-turbo model outside every repository (`~/.local/share/agent-desk-whisper`, or
`AGENT_DESK_WHISPER_HOME`, read when the desk starts); from then on every reply box has a mic, on
the computer and on the phone (the page asks again when it comes to the front). Tap the mic, speak (Spanish with English terms, or English), then tap ✓: the text goes into the box
at the caret, to read and send yourself. The engine runs only while you dictate and stops 5 minutes
after; nothing of the audio is kept. Details in [docs/protocol.md](docs/protocol.md#dictation).

## Reviews

A session that makes an HTML page for you to review or choose from publishes it instead of opening
it from a local server:

```sh
agent-desk review "Pay button variant" --options choice.json        # the desk draws the page from questions and options
agent-desk review "Checkout copy proposals" --page proposals.html   # the same title again: its next round
agent-desk review "Checkout copy proposals, round 2" --page r2.html # from the same conversation, the same title but for a round marker: its next round
agent-desk review "Copy, final" --page final.html --round-of rv-…   # its next round under a new title
agent-desk review "Pricing table" --page pricing.html --new          # a separate review while another is open
agent-desk review rv-…                                              # what you answered, read by any later session
agent-desk reviews                                                  # this project's reviews and where each stands
agent-desk review rv-… --close --reason "replaced by round 3"       # discard it: off the desk, kept in the store
```

A page is a review's next round only when it says so: the same title; from the conversation that
published the review, the same title ending in a round marker («…, ronda 5», «… (round 3)»; a
version such as «v2» is no round) when one of its open reviews has it; `--round-of` its id; or
`<meta name="agent-desk-round-of" content="rv-…">` in the page. Signals that name different reviews
publish nothing. Anything else from a session (or the conversation it continues) with an open review
in the project is refused, naming those reviews, until the session says which it is or passes
`--new`. So an iterated round replaces the round before, which no longer waits on you, and an
unrelated page never takes over a review.

A page the session simply opens in your browser (`xdg-open proposals.html`) is published the same
way by its hooks, titled after the page, unless it is a tool's (a dependency's docs, a coverage or
test report, an app's build) or lies outside the project, its worktrees and the temporary folder.
What the terminal would refuse for want of a signal becomes a new review whose line on the desk
names the session's open reviews, for you to close the one it replaces; the session is told how to
tag its next pages.

With `--options`, the session gives only data (questions, options with a label, title, text,
screenshots and which it recommends; `agent-desk review --help` has the format) and the desk draws
the page in its own look, phone first, images zoomed with a tap. A page the session writes itself
that marks each option with `data-agent-desk-option="<label>"` (and each question with
`data-agent-desk-group="<question>"`) gets the desk's own Choose, Iterate and Discard on every option
and None of these on every question, with no code of its own. It shows as a line in its session's card, in Waiting on you, while it is open, and calls you (a chime, a notification and a push) until you open its latest round on any device. The page opens whole on the desk inside a sandbox with no
origin and no network: its own scripts and styles run, the images beside it are inlined when it is
published (only those inside its folder), and nothing else loads. What it keeps in `localStorage`
is kept on the desk instead, so you can go on from the phone or days later. Each round starts
empty: what you marked, wrote and copied in a round stays with that round (`agent-desk review <id>`
shows it by round), and a change a device makes to a round a newer one replaced is kept on that
device, never saved into the new round, and the review says a new round is out. Send hands the session a line telling it how to read them, or gives you
that line to paste into another conversation, followed word for word by your note when you write one
(drop some options, iterate one: a note alone is enough to send); your answers are also kept as a decision, so
`agent-desk decisions --search` finds them. A new session in the project is told about reviews sent
and not read yet. A review you no longer want is closed without sending it: Close review in its window's
bar, asking for a second click; the store keeps it, with the reason when a
session closed it with `--close`. A link you click in a review page opens in a new tab when it is a
local preview (`localhost`), so a session can offer live prototypes that screenshots cannot show (an
option's `url` in `--options` becomes "Open live ↗"); on the phone it says it runs on the computer,
and a link to anywhere else is not opened. Details in [docs/protocol.md](docs/protocol.md#reviews).

## Type into a session (tmux)

The desk types into a session's terminal (keys, `/compact`, a `! ` command) only when the session
runs inside tmux. Any terminal that runs tmux works: VS Code's, another terminal app, or an ssh or
mosh connection to the machine. To start every session in tmux, add to `~/.bashrc` a function that
opens a new tmux session for `claude` when it is launched outside one, and runs it as usual inside one:

```bash
claude() { if [ -z "$TMUX" ] && command -v tmux >/dev/null; then tmux new-session -c "$PWD" "$HOME/.local/bin/claude" "$@"; else command claude "$@"; fi; }
```

It names Claude Code's binary where its installer puts it (`~/.local/bin/claude`); another tool or
another path (`type -P claude` prints it, even with the function defined) goes in its place.

To make every VS Code terminal a tmux session that ends when its tab closes, add to VS Code's user
settings instead:

```json
"terminal.integrated.profiles.linux": {
  "tmux": { "path": "tmux", "args": ["new-session", ";", "set-option", "destroy-unattached", "on", ";", "set-option", "mouse", "on"] }
},
"terminal.integrated.defaultProfile.linux": "tmux"
```

Sessions started either way from then on take what the desk types; one already running outside tmux
does not.

A session in tmux can be typed to from its window. In its head, **Compact**, beside how full the context
is, sends `/compact` to the session's terminal, and **Interrupt** sends Escape; while it has a dialog
open, the buttons under **Session** send 1–5 and Enter, which answer the dialogs that only the terminal
can answer. Each button asks for a second click before it sends anything, then says on itself whether it
went, and why not under it. When the
session suggested instructions for its compaction (a code block of its reply that starts with
`/compact `), **Compact** shows all of them under the window's head while it asks, for as long as they
take to read, a minute at most, and types them after `/compact`, as one line
without control characters, in pieces of at most 400 characters (a prompt takes a longer burst as a
paste, which Enter would send to the model instead of running `/compact`) and with a space last (it
closes a file menu a last `@word` opens); with none, it types `/compact` alone.
Over a cold prompt cache on a large context, the chip beside the context offers «Continue in a new
session» instead of resuming: the start window, in the session's project, with the card it holds
written as the message (`go on with #<card id>`). The card's lock passes to the new session at its
start, with its brief in the new session's context; the old session stays open without it, its board
writes to the card refused as for any card taken from it, and nothing is ended.
When the reply that ended the session's turn asks the developer to run a shell command (a code block
of one line starting with `! `, the terminal's shell prefix; the last one when the reply holds
several), that code block of its reply in the conversation can be run: a double click on it (two taps on a phone), or "Run in its terminal…" under
it, opens a confirmation in its place with the whole line, each character outside ASCII followed by its
code (`а U+0430`: some look like others), Cancel where "Run in its terminal…" was and Run at the far
end; Run types it and Enter. Run does nothing for its first second and never sits where the clicks
that opened the confirmation were, so neither they nor one more by habit can press it; one click on
the block still copies it. A block the developer, another session or an agent wrote, or the session
between its tool calls, never runs. Claude Code runs a `! ` line in the shell without its permission
checks, so Run is the only check: read the line first. The server
types it only while the session waits (typed mid-turn it would wait in the terminal's queue) and the
checks at its turn's end have ended (one may still send it back to work), only when it equals the
session's stored line exactly (no control or invisible characters, no blank but single spaces, no
trailing `;` or `\`, at most 400 characters) and what the page showed, and once: starting to type it
(even if tmux then fails part way), the developer writing to the session, the next turn's end or the
session starting again (resumed, compacted) removes it. Verified on 2026-11-20 with Claude Code in tmux:
`! echo … > file`, typed this way, ran and wrote the file.

A `! ` line the desk cannot run keeps the same look, with Copy and the reason in one line: the
session ended or its process is gone, it is not in tmux, the line has two spaces in a row, is
longer than 400 characters, has a character the desk cannot type or ends in `;` or `\`, the session
is not waiting, or its checks are still running. That look goes to the line the session's adapter
took as its request, or, when it took none, to the reply's only one-line `! ` block: one of several
(git's `! [rejected]` lines) stays plain. The server and the page decide what a line can type with
one rule (`shellLineProblem` in `src/web/input-rules.js`).

## Start a session

«New session» in the top bar (a «+» on the phone), «Start a session here» in a project's «⋯» menu and
«Continue» on a card in progress or waiting that no live session holds open one window: where (an open
project, another folder at most two levels inside `~/Projects`, or «Nothing in particular»,
`~/Projects/scratch`, which you make once with `mkdir ~/Projects/scratch`), the first message (typed or
dictated), and the model and effort, first as your tool is configured («Opus (as configured)»): left so,
the tool runs with its own settings; changed, the desk passes your choice. Choosing an open project lists its
last conversations that ended: picking one turns Start into Resume, in the folder it worked in. Start asks
for a second click.

The desk opens a new tmux window, without switching to it, in the tmux session where that project already
works, or else in one named `agent-desk` (`tmux attach -t agent-desk`), made detached when needed; the
window closes when the session ends. It runs the command the tool's adapter builds (for Claude Code:
`claude --session-id <id> [--model <model>] [--effort <level>] -- <message>`), never a command from the page,
and only in a folder it offers. The first message travels as one argument, at most 12,000 bytes.

## From your phone (Tailscale)

The desk stays on 127.0.0.1. Tailscale Serve publishes it on your tailnet only, never on the
internet, and the desk lets in only your Tailscale login, after a PIN.

Tailscale Serve is the only way in from another device. Never use Tailscale Funnel, a port forward
(SSH, router), a WSL portproxy, socat, a reverse proxy, or bind the desk to 0.0.0.0: each makes a
request from elsewhere look like one from this computer, which needs no PIN and gets the secret that
sends keys to sessions and ends them. The desk refuses a request that carries a proxy's headers
(`Tailscale-*`, `X-Forwarded-*`, `Forwarded`, `Via`, `X-Real-IP`) or comes from an address other
than loopback, unless it is the configured Tailscale host and login; a plain TCP forward running on
this computer adds neither, so the desk cannot tell it apart.

1. Install Tailscale on the computer and the phone, signed in to the same account. In the admin
   console, under DNS, enable **HTTPS Certificates**.
2. Publish the desk on the tailnet. It needs root, or `sudo tailscale set --operator=$USER` once.

   ```sh
   sudo tailscale serve --bg --https=8443 http://127.0.0.1:7420
   ```

3. Tell the desk which host and login to accept: add both lines to the unit's `[Service]` section,
   then `systemctl --user daemon-reload && systemctl --user restart agent-desk`.

   ```ini
   Environment=AGENT_DESK_REMOTE_HOST=<machine>.<tailnet>.ts.net:8443
   Environment=AGENT_DESK_REMOTE_USER=<your Tailscale login, e.g. alice@github>
   ```

4. Set the PIN, at least 6 digits, on the computer:

   ```sh
   agent-desk pin
   ```

5. On the phone, open `https://<machine>.<tailnet>.ts.net:8443` and enter the PIN. The unlock lasts
   24 hours on that device. After five wrong PINs, the desk refuses every attempt for 15 minutes.

While the unlock lasts, the phone keeps the last desk it saw and shows it, read only, when the
computer does not answer, under an Offline line that says since when; its **Reconnect** asks the
desk again at once. When the unlock ends the phone deletes that copy, even if it is offline
then: a lost phone holds the desk for 24 hours at most. What you wrote there and did not send goes at
that moment too, if the desk is open on it; closed, the phone's browser keeps that text until the desk
is next opened from it, which deletes it before asking for the PIN. The computer itself keeps its copy.

From the phone you can answer questions, allow or deny permission prompts, and send keys to tmux
sessions. "Go to session" is hidden, and local previews (`localhost` URLs) are named, not linked,
because they run on the computer.

### Notifications on a locked phone

A locked phone runs no page, so only Web Push reaches it, and that always goes through the push
service of the phone's browser, outside the tailnet.

- **iPhone:** in Safari, Share → Add to Home Screen, then open the desk from that icon.
- **Android:** open the desk in Chrome or Firefox. Not yet tried on a real Android phone.

Then turn on "Notifications" in the bell menu. When a question or permission prompt opens, or a review round is published, the desk
sends the push service a notification saying only how many wait ("2 need you"), encrypted for the
phone (RFC 8291) and signed with this install's key (`push.json` in the store). It is the desk's only
outbound call, and only to `*.push.apple.com`, `fcm.googleapis.com` or
`updates.push.services.mozilla.com`.
Each notification replaces the previous one, so the lock screen holds one with the latest count.

A device gets notifications only while its PIN is in. When its 24 hours end it is told once, they
stop, and they start again when the PIN is entered. Tapping a notification opens the board on the oldest question, open in its card, and the app's icon shows how
many needed you at the last notification, corrected when the app is open.

### The terminal itself, from the phone (Termius)

For anything the desk cannot do, open the session's terminal from an SSH app such as Termius.

1. On the computer, turn on Tailscale SSH with `sudo tailscale set --ssh`. The default tailnet
   policy allows it from your own devices and asks you to sign in to Tailscale again from time to
   time.
2. In Termius, add a host: the address is `<machine>.<tailnet>.ts.net` and the username is your user
   on the computer. Leave the password and key empty: Tailscale authenticates the connection.
3. On the phone, the session's window shows the command that opens its terminal, on its
   **Card** tab, under **Session** (for example `tmux attach -t %7`). Run it in Termius; detach with `Ctrl-b d`. The
   terminal takes the size of the screen used last, so it shrinks to the phone's width while you
   use it there.

## Develop

```sh
npm ci          # type-checking tools only
npm run check   # strict type checks: Node code, the page (JSDoc), the VS Code extension
npm test        # node --test: store, server, CLI, Claude Code adapter, the page in headless Chrome, its looks
```

The page tests drive Chrome through its DevTools protocol, with no test dependency. They use
`google-chrome` or `chromium` from `PATH`, or the browser in `AGENT_DESK_CHROME`; without one they
are skipped, except in CI, where they fail.

`test/visual.test.ts` compares the key screens, desktop light and dark and phone, with the PNGs in
`test/visual/<platform>/`. Its desktop is a computer with a mouse (`Browser.launch`'s `mouse`): headless
Chrome finds no pointer, so every other page test draws its pages as a device nothing hovers on
(`hover: none`), where the page writes out what a tooltip would say. A screen fails when more than 16 pixels
differ by more than 8 of 255 in a channel: a box moved by 1 px or a colour nudged by 4% fails. The
failure prints the capture and a copy with the changed pixels in magenta, both under
`$TMPDIR/agent-desk-visual/`. When a change is intended, look at those, then accept it:

```sh
npm run visual:update   # draws the baselines again; commit the PNGs that changed
```

Text is drawn with the machine's fonts, so the baselines hold only on a machine with the fonts in
`test/visual/<platform>/renderer.json`: elsewhere, and in CI, the test is skipped and says why. A
Chrome update can shift anti-aliasing; the failure then names both versions.

`git config core.hooksPath .githooks` turns on the repository's hooks, once per clone: `pre-commit`
runs `npm run check`, `pre-push` runs `npm run check` and `npm test`. Commits and pushes that touch
only Markdown or `docs/` skip them.

`npm run check` and a whole `npm test` that pass in a checkout with nothing uncommitted or untracked
are recorded for its tree, in `agent-desk-passed/` of the git directory all worktrees share, and for a
day `pre-push` skips what is recorded for the commit pushed. The record holds only for the same Node,
installed packages, Chrome, tmux and vim. A commit that is neither recorded nor exactly what is checked
out is refused: the tests would run on other files.

```sh
scripts/push.sh <branch>   # checks first, then pushes to origin, again while the connection is cut
```

GitHub drops a connection held for about 6 minutes, and git holds it while `pre-push` tests, so on a busy
machine push with `scripts/push.sh`. Its last line says whether the branch is on origin, and at which commit.

The server moves what is older than 60 days (closed questions, results with their images, sessions
that ended or whose process is gone, counted from when the desk found it gone, and once the last of
the sessions their conversation went on as did) to `archive/` in the store, at start and every 6 hours. At the same
runs it deletes for good the images the developer attached to answers and messages, once the session
they were sent to ended more than 24 hours before, and what was archived over 30 days before; then,
once it has archived, while `archive/` holds more than 500 MB, it deletes what was archived first until
it holds less. A session goes with everything archived with it, a result with its images. What is over
30 days is deleted before the archive, so a session resumed after it was archived and archived again
keeps none of what was there over 30 days; the 500 MB, after it, so what it archived counts too.

## Acknowledgements

agent-desk started from ideas in [Kanvas](https://github.com/XMihura/Kanvas), a task board shared
between a developer and their agents.

## License

MIT, see [LICENSE](LICENSE).
