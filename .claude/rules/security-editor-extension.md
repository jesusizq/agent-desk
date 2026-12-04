---
paths:
  - "adapters/vscode/**"
---

# Security: editor extension

Part of `security.md` (always loaded), moved here word for word; it loads when you open a file it governs.

## Editor extension

- The VS Code extension accepts only a session id matching the strict pattern, looks it up in the
  store, and focuses an existing terminal of that registered session. It never types into a
  terminal, runs commands, opens files or makes network calls.
