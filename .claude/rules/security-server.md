---
paths:
  - "src/server/**"
  - "bin/**"
---

# Security: server

Part of `security.md` (always loaded); it loads when you open a file it governs.

## Server

- Bind 127.0.0.1 only (never 0.0.0.0).
- The developer's other devices reach the desk only through Tailscale Serve on their own tailnet
  (never Funnel): Serve proxies to 127.0.0.1 and adds the caller's `Tailscale-User-Login`.
- Reject requests whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>` (DNS rebinding),
  except the configured tailnet host (`AGENT_DESK_REMOTE_HOST`) carrying the configured Tailscale
  login (`AGENT_DESK_REMOTE_USER`).
- Writes from that tailnet host need its `https://` origin and the secret.
- A request is local only with all three:
  - from a loopback socket;
  - with a local `Host`;
  - with none of the headers a proxy adds (`Tailscale-*`, `X-Forwarded-*`, `Forwarded`, `Via`,
    `X-Real-IP`).
- Any proxied request is let in only as the configured tailnet host and login, behind the PIN.
- Remote access is never set up through a port forward, portproxy, socat, a reverse proxy or a
  0.0.0.0 bind.
- Against CSRF from other local pages:
  - every state-changing request needs a per-install secret (random, stored with 0600
    permissions) and an exact `Origin` match;
  - no CORS for any other origin.
