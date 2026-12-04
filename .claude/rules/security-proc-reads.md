---
paths:
  - "src/core/ports.ts"
  - "src/core/machine.ts"
  - "src/core/proc.ts"
  - "src/core/branches.ts"
  - "src/project/**"
---

# Security: reads of /proc and /sys

Part of `security.md` (always loaded), moved here word for word; it loads when you open a file it governs.

## Server

- To show a session's local servers and what works in each checkout, the desk reads only fixed /proc
  files of the session's own process tree (`children`, `fd`, `cmdline`, `cwd`, `stat`) and
  `/proc/net/tcp{,6}`; it never signals or runs anything there. For the machine's own warnings it
  reads only `/proc/loadavg`, `/proc/meminfo` and the `temp` files under `/sys/class/thermal/`.
