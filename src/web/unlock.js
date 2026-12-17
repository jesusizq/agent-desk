// @ts-check
// The PIN page a device sees when it reaches the desk through the tailnet and has not unlocked it.
import { forgetDevice, markDevice, ofTheDesk } from "./device.js";
import { byId, fill, h } from "./dom.js";
import { TEXT } from "./text.js";

// Written since by a tab that had not seen the wipe yet (FORGOTTEN_KEY), or by one the device is unlocked in: loaded again,
// this page wipes it, or is the desk.
addEventListener("storage", (e) => e instanceof StorageEvent && e.key !== null && e.newValue !== null && ofTheDesk(e.key) && location.reload());
/** Why the other tabs could not be told of the wipe. */
let untold = "";
// Shown only to a device whose unlock is over: what it kept of the desk went with it.
try {
  forgetDevice();
} catch (error) {
  untold = TEXT.lockUntold(/** @type {Error} */ (error).message); // said in the form: locked, the desk takes no error of this page
}

const form = /** @type {HTMLFormElement} */ (byId("unlock"));
const input = h("input", { type: "password", inputmode: "numeric", autocomplete: "current-password", "aria-label": TEXT.unlock.label, placeholder: TEXT.unlock.placeholder, required: true });
const message = h("p", { class: "unlock-msg", role: "alert" }, untold);
/** What the desk refused, in the page's words; its own text when it is not a refused PIN. @param {string} text */
const say = (text) => {
  message.textContent = text;
  input.setAttribute("aria-invalid", "true");
};
input.addEventListener("input", () => input.removeAttribute("aria-invalid"));
// The message sits between the PIN and the button: its kept line reads as their spacing, not as a gap under the card.
fill(form, h("h1", {}, TEXT.unlock.title), input, message, h("button", { class: "primary", type: "submit" }, TEXT.unlock.submit));
document.title = `${TEXT.appName} · ${TEXT.unlock.title}`;
input.focus();

form.addEventListener("submit", (e) => {
  e.preventDefault();
  message.textContent = "";
  input.removeAttribute("aria-invalid");
  fetch("/api/unlock", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pin: input.value }) })
    .then(async (res) => {
      if (res.ok) {
        // Under the mark of the wipe above, a locked answer another tab reads late would wipe what this unlock keeps (endUnlock).
        try {
          markDevice();
        } catch {
          // It takes the room of the one above, so it fails only if that one did: said in the form since (untold).
        }
        return location.reload();
      }
      const detail = /** @type {{ error?: string }} */ (await res.json().catch(() => ({})));
      say(res.status === 401 ? TEXT.unlock.wrong : res.status === 429 ? TEXT.unlock.tooMany : (detail.error ?? `${res.status} ${res.statusText}`));
      input.select();
      input.focus();
    })
    .catch(() => say(TEXT.unlock.noConnection)); // fetch's own text ("Load failed") says nothing
});
