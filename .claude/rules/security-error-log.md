---
paths:
  - "src/store/error-log.ts"
  - "src/server/page-errors.ts"
  - "src/web/errors.js"
  - "src/web/error-rules.js"
  - "src/cli/**"
  - "adapters/**"
---

# Security: the error log

Part of `security.md` (always loaded), moved here word for word; it loads when you open a file it governs.

## Data

- The error log (`logs/errors.log`, 0600, rotated once at 1 MiB to `errors.log.1`) keeps what failed
  in the server, in a CLI command and in a provider's hooks, and the text of the page's errors, its
  service worker's among them (`POST /api/errors`: behind the secret, the exact Origin and, from the
  tailnet, the PIN; bounded entries, at most 60 lines and 16 KiB a minute from all pages); the same
  error again within 10 minutes is only counted, spending none of that, in `logs/errors.recent.json`
  (0600: a hash of each error, its times and count, and its text once it repeats, refused on read
  unless it is already escaped), and a CLI command's or a hook's lines are kept to 16 KiB a minute
  each and never wait for the log's lock (with it taken, the failure stays on stderr only); the page
  never sends the secret or a request body, and a backslash and every control, bidi or invisible
  character are escaped before a line is written.
