---
paths:
  - "src/web/**"
  - "src/server/server.ts"
  - "src/cli/review-page.ts"
---

# Security: UI

Part of `security.md` (always loaded); it loads when you open a file it governs.

## UI

- Render session text as plain text or sanitised Markdown: no raw HTML, no scripts, no
  `javascript:` links; a strict Content-Security-Policy (`default-src 'self'`).
- A review page a session published (one HTML file, its images inlined when published) is the one
  exception:
  - it is served only under the `sandbox allow-scripts` Content-Security-Policy, so it has no
    origin of its own and reaches none of the desk's data, requests or secret;
  - it makes no requests (`default-src 'none'`: no fetch, subresources, forms or popups;
    allowed, among others: inline scripts and styles, `data:` images and fonts);
  - it shows only inside a frame of the desk, which closes the frame at once if the page navigates
    it elsewhere (no policy can stop a page from leaving its own frame);
  - it talks to the desk only through messages the desk checks: saving its progress, handing over
    the text it copies, and asking the desk to open a link the developer clicked in it;
  - the desk opens that link in a tab of its own (no opener, no referrer) only when it is a local
    preview URL and only on this computer, never as a window of the page's;
  - what it hands over reaches a session only as the line the developer sees and sends.
- An answer is delivered exactly as shown to the user, never rewritten, and only to the session
  that asked.
- A permission prompt is allowed or denied from the desk only while the provider's permission hook
  of that session waits for that very prompt:
  - the desk sends the developer's choice, never a command;
  - the provider's own deny rules still apply.
- Links out of the desk are:
  - local preview URLs (also those a review page asks the desk to open);
  - session links, built by the desk from a validated session id, never from text a session wrote;
  - the fixed credits written in `index.html`.
