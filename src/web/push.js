// @ts-check
// Push: notifications on a phone that is locked, from the computer.
import { TEXT } from "./text.js";
import { logError } from "./errors.js";
import { switchRow } from "./pieces.js";
import { registerFailure } from "./saved.js";
import { post, run } from "./server.js";
import { ON_THIS_MACHINE } from "./state.js";

/** Whether this device is subscribed; null until known. @type {boolean | null} */
export let pushOn = null;
/** @type {PushSubscription | null} */
let pushSubscription = null;
let pushRenewed = false;
const canPush = "serviceWorker" in navigator && "PushManager" in window;
/** How long the phone's service worker may take to start before the row says why it cannot be set. */
const READY_MS = 15_000;
/** Why push cannot be set on this phone: its service worker did not start in time; undefined until then. @type {string | undefined} */
let noWorker;
/**
 * Learns whether this phone is subscribed, then `known` redraws what shows it. Push needs the service worker
 * running: one that never starts leaves the switch disabled, so the row and the error log say why.
 * @param {() => void} known
 */
export function watchPush(known) {
  if (!canPush || ON_THIS_MACHINE) return;
  const late = setTimeout(() => {
    run(
      workerState().then((why) => {
        if (pushOn !== null) return;
        noWorker = why;
        logError(TEXT.alerts.pushNoWorker(why));
        known();
      }),
    );
  }, READY_MS);
  run(
    navigator.serviceWorker.ready
      .then((reg) => reg.pushManager.getSubscription())
      .then((sub) => (clearTimeout(late), (noWorker = undefined), (pushOn = sub !== null), (pushSubscription = sub), known())),
  );
}
/** Where this phone's service worker stands, for a row that cannot be set without it. */
async function workerState() {
  const reg = await navigator.serviceWorker.getRegistration();
  if (!reg) return `no service worker is registered${registerFailure() ? `: ${registerFailure()}` : ""}`;
  const worker = reg.installing ?? reg.waiting ?? reg.active;
  return worker ? `its service worker is ${worker.state}, not running for this page` : "its service worker never installed";
}
/** Once per load, when the desk answers: tells it this device has the PIN in, and until when (a new unlock reloads the page). */
export function renewPush() {
  if (pushRenewed || !pushSubscription) return;
  pushRenewed = true;
  run(post("/api/push/subscribe", pushSubscription.toJSON()));
}
/**
 * The row that subscribes this phone; on iOS push exists only in the app added to the Home Screen.
 * @param {() => void} changed redraws the menu that holds it
 */
export function pushRow(changed) {
  return switchRow(
    "push",
    TEXT.alerts.push,
    (box) => run((box.checked ? subscribePush() : unsubscribePush()).then(() => ((pushOn = box.checked), changed())), changed, box.closest("label")),
    { checked: pushOn === true, disabled: !canPush || pushOn === null, hint: !canPush ? TEXT.alerts.pushInstall : noWorker ? TEXT.alerts.pushNoWorker(noWorker) : TEXT.alerts.pushHint, off: !canPush || noWorker !== undefined },
  );
}
async function subscribePush() {
  // Asked first, inside the tap: iOS grants the permission only from a gesture.
  if ((await Notification.requestPermission()) !== "granted") throw new Error(TEXT.alerts.pushDenied);
  const res = await fetch("/api/push/key");
  if (!res.ok) throw new Error(`push key: ${res.status} ${res.statusText}`);
  const { key } = /** @type {{ key: string }} */ (await res.json());
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)) });
  await post("/api/push/subscribe", sub.toJSON());
  pushSubscription = sub;
  pushRenewed = true;
}
async function unsubscribePush() {
  const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
  if (!sub) return;
  await post("/api/push/unsubscribe", { endpoint: sub.endpoint });
  await sub.unsubscribe();
  pushSubscription = null;
}
