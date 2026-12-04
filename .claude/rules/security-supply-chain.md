---
paths:
  - "package.json"
  - "package-lock.json"
  - "adapters/vscode/package.json"
  - "scripts/setup-whisper"
---

# Security: supply chain

Part of `security.md` (always loaded), moved here word for word; it loads when you open a file it governs.

## Supply chain

- Few dependencies, pinned with a lockfile; no install scripts; no remote assets at runtime.
- One optional dependency outside npm: dictation's speech engine, whisper.cpp at tag v1.9.6 (commit
  `96ec4d9823e9d0211944172da35f9f29134af990`, checked after the clone) and its model checked against
  its SHA-256, installed only when the developer runs `scripts/setup-whisper`, outside every
  repository; without it the desk works and shows no mic.
