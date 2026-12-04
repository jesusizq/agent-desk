---
paths:
  - "src/server/push.ts"
  - "src/web/push.js"
  - "src/web/sw.js"
---

# Security: Web Push

Part of `security.md` (always loaded), moved here word for word; it loads when you open a file it governs.

## Server

- No outbound network calls, with one opt-in exception: Web Push to the phones the developer
  subscribed from the page (`src/server/push.ts`). Only `https://*.push.apple.com`,
  `https://fcm.googleapis.com` and `https://updates.push.services.mozilla.com` endpoints are
  accepted, checked when subscribing and again before each send; a device gets pushes only while
  its PIN is in; the payload is a count of open questions and of review rounds not opened yet, or a fixed notice that the PIN ended, never
  a session's text, encrypted for the phone (RFC 8291) and signed with this install's
  VAPID key, kept in the store with 0600 permissions.
