// @ts-check
// What a question asks and the box that answers it: options, text and images, delivered verbatim.
import { boxesOf, h, icon, md, mdBlocks, onKept } from "./dom.js";
import { TEXT } from "./text.js";
import { conversationView, deliver, landed, leftTheBox, loadConversation, markSending } from "./conversation.js";
import { correctionOf, dropCorrection } from "./sent.js";
import { headline } from "./format.js";
import { COARSE, fitBox, ONE_COLUMN } from "./layout.js";
import { composerOf, dot, sayUnderBox } from "./pieces.js";
import { imageUrl, post, routeOf, run, saveDrafts, uploadImage } from "./server.js";
import { editRepliesButton, repliesRow, shownReplies } from "./replies.js";
import { canDictate, micButton, recordingRow, recordingSizes } from "./dictate.js";
import { data, midTurn, page, S, ui } from "./state.js";
import { ATTACHED_IMAGES_MAX } from "./image-rules.js";
import { KEPT_TYPES, mayBeImage, storable } from "./images.js";

/** @typedef {import("../core/protocol.ts").Question} Question */
/** @typedef {import("../core/protocol.ts").ConversationEntry} ConversationEntry */
/** @typedef {import("../core/protocol.ts").PastDecision} PastDecision */
/** @typedef {import("./state.js").Item} Item */
/** @typedef {import("./dom.js").Child} Child */

/** Each box's way to pick its options by digit, as its own keys do. @type {WeakMap<Element, (n: number) => boolean>} */
const pickers = new WeakMap();
/**
 * Picks option `n` in an answer box, focused, as the digit typed in it would: never sends (Enter does).
 * False when the box has no such option or holds something written. @param {Element} box @param {number} n
 */
export const pickOption = (box, n) => pickers.get(box)?.(n) ?? false;

/**
 * How the desk can answer `q` now: while a hook of its session listens, at once; while the session
 * works and its adapter delivers mid-turn, at its next step, as what is typed in its terminal then
 * (a question asked before a wake-up that answered nothing). A permission prompt or a choice dialog
 * only the hook waiting for that very question settles. Null: only in its terminal.
 * @param {Question} q @returns {"now" | "next step" | null}
 */
export function answersNow(q) {
  if (q.kind === "permission" || q.dialog === true) return (data.awaited ?? []).includes(q.id) ? "now" : null;
  if (data.listening.includes(q.sessionId)) return "now";
  const s = S(q.sessionId);
  return s !== undefined && midTurn(s) ? "next step" : null;
}

/**
 * `middle` (what the session said around the question), then the options, then the box. While the
 * session takes no answer, the same box, inert, says to answer in its terminal: nothing jumps when it starts or stops.
 * @param {Question} q @param {Child} [middle]
 */
function answerForm(q, middle = null) {
  const how = answersNow(q);
  const listening = how === "now";
  const working = how === "next step";
  // A permission prompt or a choice dialog is settled by its hook, which takes text only.
  const textOnly = q.kind === "permission" || q.dialog === true;
  const decide = decisionOf(q);
  return replyBox(`answer-${q.id}`, decide ? [] : q.options, q.sessionId, {
    placeholder: working ? TEXT.workingPlaceholder : !listening ? TEXT.notListeningShort : decide ? TEXT.permission.reason : undefined,
    hint: decide ? TEXT.permission.hint : working ? TEXT.sendHintWorking : undefined,
    decide,
    images: !textOnly,
    middle,
    several: q.several === true,
    past: q.past ?? [],
    off: listening || working ? null : TEXT.notListening,
  });
}

/**
 * A permission prompt's two options are what allows it and what denies it, in that order. Any other
 * text denies it with that text as the reason, so a reason is never sent as the allowing answer.
 * @param {Question} q @returns {Decide | null}
 */
export function decisionOf(q) {
  const [allow, deny] = q.options;
  return q.kind === "permission" && q.options.length === 2 && allow !== undefined && deny !== undefined ? { allow, deny } : null;
}
/** @typedef {{ allow: string, deny: string }} Decide */
/** The denial sent for a reason written in the box: the reason itself, unless it reads as the allowing answer. @param {Decide} decide @param {string} reason */
const denial = (decide, reason) => (!reason.trim() || reason.trim() === decide.allow ? decide.deny : reason);

/**
 * Text box (and option buttons) whose content is sent verbatim to a listening session, with the
 * images pasted into it or picked when `images` is set. Drafts survive re-renders. With `off` (why
 * the session cannot take it now) the same box is drawn inert, so it never jumps between states.
 * With `several`, each option toggles: the box holds the ones picked, in their order, separated by ", ".
 * With `decide` (a permission prompt), Allow and Deny send at once, and the box holds Deny's reason.
 * Sent from a session's conversation, it shows there with how its delivery goes; elsewhere the card
 * it answers says it is answered.
 * @param {string} key `answer-<question id>` or `message-<session id>` @param {string[]} options @param {string} sid
 * With `past` (answers the developer gave before to questions that read like this one), each is sent
 * with one click, verbatim, as an option is.
 * @param {{ placeholder?: string, hint?: string, images?: boolean, middle?: Child, several?: boolean, decide?: Decide | null, past?: PastDecision[], off?: string | null }} [how] `middle` is shown between the options and the box
 */
export function replyBox(key, options, sid, { placeholder: asked = options.length ? TEXT.answerPlaceholder : TEXT.replyPlaceholder, hint = TEXT.sendHint, images = true, middle = null, several = false, decide = null, past = [], off: why = null } = {}) {
  // Offline, nothing can be sent: every box turns inert, and what is written in it stays.
  const off = ui.offline ? TEXT.offline.answer : why;
  const placeholder = ui.offline ? TEXT.offline.placeholder : asked;
  const route = routeOf(key);
  if (!route) throw new Error(`a reply box for ${key}, which names no question or session`);
  const boxes = () => boxesOf(key);
  const empty = () => {
    for (const el of boxes()) {
      el.value = "";
      fitBox(el);
    }
  };
  const attached = images && !leftTheBox(key) ? (ui.draftImages.get(key) ?? []) : [];
  const uploading = (ui.uploading.get(key) ?? 0) > 0;
  /**
   * @param {File[]} files @param {EventTarget | null} from where they were pasted, dropped or picked: what was
   * left out, and a failed upload, are said under the box there
   */
  const attach = (files, from) => {
    const at = from instanceof Element ? composerOf(from) : null;
    // Those still on their way count too: before they land, more must not pass the cap the server holds at Send.
    const room = ATTACHED_IMAGES_MAX - attached.length - (ui.uploading.get(key) ?? 0);
    for (const file of files.slice(0, Math.max(0, room))) {
      ui.uploading.set(key, (ui.uploading.get(key) ?? 0) + 1);
      // storable's errors name the file already; the server's refusal or a network error does not.
      const upload = (/** @type {Blob} */ blob) => uploadImage(blob).catch((error) => { throw new Error(`${file.name}: ${error instanceof Error ? error.message : String(error)}`, { cause: error }); });
      run(storable(file).then(upload).then((id) => (ui.draftImages.set(key, [...(ui.draftImages.get(key) ?? []), id]), saveDrafts())), () => ui.uploading.set(key, (ui.uploading.get(key) ?? 1) - 1), at);
    }
    if (files.length > room) sayUnderBox(from, TEXT.tooManyImages(ATTACHED_IMAGES_MAX));
    // run() redraws only once an upload settles: "Attaching…" must show while it is on its way.
    page.render();
  };
  /** What the box sends: what it holds, after the correction it carries whenever the quote shows one (images alone too); nothing for an empty box. */
  const typed = () => {
    const c = correctionOf(key);
    return c && (box.value.trim() || attached.length) ? TEXT.sent.correction(c.original, box.value) : box.value;
  };
  /**
   * @param {Event} e @param {string} [text] what to send: the box's text unless a decision says otherwise
   * @param {boolean} [focusNext] answered, the next question's box takes the focus (by keys or a mouse, never under a finger: it would raise the keyboard)
   * @param {boolean} [alone] a saved reply: its text only, without the images attached, and a message's box keeps what it holds
   */
  const send = (e, text = decide ? denial(decide, box.value) : typed(), focusNext = e instanceof KeyboardEvent, alone = false) => {
    const images = alone ? [] : attached;
    // Read now, not as last drawn: a second click before the redraw must not send twice.
    if (off || (!text.trim() && images.length === 0) || ui.sending.has(key) || (ui.uploading.get(key) ?? 0) > 0) return;
    // An answered card leaves, and the keyboard with it; a message's box stays, as in a chat app.
    const answer = key.startsWith("answer-");
    const keepsBox = alone && !answer;
    const from = (e.currentTarget instanceof Element ? e.currentTarget : box).closest("#arrival, #session")?.id ?? "desk";
    const delivered = () => {
      if (!keepsBox) {
        dropCorrection(key);
        ui.drafts.delete(key);
        ui.draftImages.delete(key);
        saveDrafts();
        empty();
      }
      landed(key, sid);
      if (!answer || !focusNext) return;
      if (from === "arrival") ui.arrivalFocus = true;
      else if (!document.querySelector("dialog[open]")) ui.focusAfter = key.slice("answer-".length);
    };
    if (answer) box.blur();
    if (from === "session") {
      // In the conversation, as a chat app: the text leaves the box for a bubble that says how its delivery goes.
      const fromBox = !keepsBox && text === typed();
      if (fromBox) {
        // The draft becomes the message as sent, its correction's words included: a failure hands it back whole.
        if (dropCorrection(key)) ui.drafts.set(key, text);
        empty();
      }
      deliver({ id: `out-${++outgoingSeq}`, key, sid, text, images, state: "sending", before: 0, fromBox }, delivered);
      return;
    }
    ui.sending.add(key);
    markSending(key, true);
    run(
      post(route, images.length ? { text, images } : { text }).then(delivered),
      () => {
        ui.sending.delete(key);
        markSending(key, false);
      },
      composerOf(box),
    );
  };
  /** The options the box holds: one, or with `several` a list of them; null when it holds anything else. @param {string} value */
  const picked = (value) => {
    if (value === "") return [];
    if (!several) return options.includes(value) ? [value] : null;
    const parts = value.split(",").map((p) => p.trim());
    return parts.every((p) => options.includes(p)) ? parts : null;
  };
  /** The option buttons on the page, which are this drawing's or the kept ones. */
  const syncPressed = () => box.closest(".answer")?.querySelectorAll(":scope > .opts > button").forEach((b, i) => b.setAttribute("aria-pressed", String(picked(box.value)?.includes(options[i] ?? "") === true)));
  /** One option picked, or with `several` added or taken out; anything else written is replaced. @param {string} o @param {boolean} focus */
  const pick = (o, focus) => {
    const had = picked(box.value) ?? [];
    box.value = several ? options.filter((x) => (x === o) !== had.includes(x)).join(", ") : o;
    ui.drafts.set(key, box.value);
    saveDrafts();
    syncPressed();
    fitBox(box);
    if (focus) box.focus();
  };
  /** A tap, unlike a click or a key, leaves the box alone: focusing it would raise the keyboard over the options. @param {Event} e */
  const byFinger = (e) => (e instanceof PointerEvent && e.pointerType ? e.pointerType !== "mouse" : COARSE.matches);
  /** A digit picks (or toggles) its option, the box focused, while the box is empty or holds only options as picked. @param {number} n */
  const pickDigit = (n) => {
    const option = off ? undefined : options[n - 1];
    if (option === undefined || picked(box.value) === null) return false;
    pick(option, true);
    return true;
  };
  /** A saved reply put in the box to change before sending: after what it holds, on a line of its own. @param {string} reply */
  const insert = (reply) => {
    if (off || box.readOnly) return;
    box.value = box.value === "" || box.value.endsWith("\n") ? box.value + reply : `${box.value}\n${reply}`;
    ui.drafts.set(key, box.value);
    saveDrafts();
    syncPressed();
    fitBox(box);
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  };
  // What is on its way stays as sent: an edit made meanwhile would be lost with the draft.
  /** The box on the page: this new one, or the one being typed in that `patch` kept. @type {HTMLTextAreaElement} */
  let box = h("textarea", {
    "data-key": key,
    rows: 1,
    placeholder,
    "aria-label": placeholder,
    "aria-disabled": off ? "true" : null,
    title: off,
    readonly: ui.sending.has(key) || off !== null,
    oninput: () => {
      ui.drafts.set(key, box.value);
      saveDrafts();
      syncPressed();
      fitBox(box);
    },
    onkeydown: (e) => {
      if (!(e instanceof KeyboardEvent)) return;
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        // A permission's box holds a reason to deny: empty, the keys do nothing rather than deny.
        if (!decide || box.value.trim()) send(e);
        return;
      }
      const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
      // Options picked with the keys (or ticked) are sent with Enter; anything written takes a new line as usual.
      if (e.key === "Enter" && plain && !e.shiftKey && !e.isComposing && (picked(box.value)?.length ?? 0) > 0) {
        e.preventDefault();
        send(e);
        return;
      }
      if (/^[1-9]$/.test(e.key) && plain && pickDigit(Number(e.key))) e.preventDefault();
    },
    onpaste: images
      ? (e) => {
          const clipboard = e instanceof ClipboardEvent ? e.clipboardData : null;
          // A file copied in a file manager comes with its name as text: one with no type is an image only without that text.
          const named = clipboard?.types.includes("text/plain") ?? false;
          const files = [...(clipboard?.files ?? [])].filter((f) => f.type.startsWith("image/") || (f.type === "" && !named));
          if (files.length === 0) return; // text is pasted as usual
          e.preventDefault();
          attach(files, e.currentTarget);
        }
      : null,
  });
  box.value = leftTheBox(key) ? "" : (ui.drafts.get(key) ?? "");
  // The desk's own digit keys pick in the large card's box as the box's keys do (app.js).
  pickers.set(box, pickDigit);
  onKept(box, (live) => {
    box = live;
    pickers.set(live, pickDigit);
    // Written only when it differs (a message sent empties it): setting a value resets the keyboard too.
    const draft = leftTheBox(key) ? "" : (ui.drafts.get(key) ?? "");
    if (live.value !== draft) {
      live.value = draft;
      fitBox(live);
    }
  });
  const chosen = picked(box.value) ?? [];
  const busy = ui.sending.has(key);
  // A permission's box holds a reason to deny it: a saved reply is not one.
  // Calm: a question's card shows them only when there are some and it can take one now; the panel's own box always, so its foot never jumps.
  const savesReplies = !decide && (key.startsWith("message-") || (off === null && shownReplies().length > 0));
  const replies = savesReplies ? repliesRow({ disabled: off !== null || busy || uploading, send: (e, reply) => send(e, reply, !byFinger(e), true), insert }) : null;
  // Beside a wide box the saved replies are drawn between its images and its text, above a phone's rounded box:
  // the page holds them in the order drawn, which the Tab key follows. The text box keeps its parent in both.
  const wide = !ONE_COLUMN.matches;
  // One choice is sent as soon as it is clicked, verbatim, as Send sends it; several are ticked, then sent.
  const opts = options.map((o, i) =>
    h(
      "button",
      {
        "aria-pressed": String(chosen.includes(o)),
        "aria-label": several ? null : TEXT.answerWith(o),
        disabled: off !== null || (!several && (busy || uploading)),
        onclick: several ? (e) => pick(o, !byFinger(e)) : (e) => (pick(o, false), send(e, o, !byFinger(e))),
      },
      several ? h("span", { class: "tick", "aria-hidden": "true" }) : null,
      i < 9 ? h("kbd", {}, String(i + 1)) : null,
      h("span", { class: "opt-text" }, o),
      several ? null : h("span", { class: "opt-go", "aria-hidden": "true" }, icon("send")),
    ),
  );
  /** @param {Event} e */
  const pickFiles = (e) => {
    const picker = e.currentTarget instanceof Element ? e.currentTarget.parentElement?.querySelector("input") : null;
    picker?.click();
  };
  // A drag that carries files is the box's to settle, or the browser would open a file it does not take in place of the desk;
  // text dragged in goes into the box as usual. While dragging, browsers may hide a file's type, and Safari the files themselves,
  // until the drop: hidden, they may be images, and the drop takes only those that may be, naming the others.
  /** @param {Event} e @returns {e is DragEvent & { currentTarget: Element }} */
  const carriesFiles = (e) => e instanceof DragEvent && e.currentTarget instanceof Element && e.dataTransfer?.types.includes("Files") === true;
  const dropping = images
    ? {
        ondragover: (/** @type {Event} */ e) => {
          if (!carriesFiles(e)) return;
          e.preventDefault();
          const files = [...(e.dataTransfer?.items ?? [])].filter((i) => i.kind === "file");
          const takes = off === null && (files.length === 0 || files.some((i) => mayBeImage(i.type)));
          if (e.dataTransfer) e.dataTransfer.dropEffect = takes ? "copy" : "none";
          e.currentTarget.classList.toggle("drop-over", takes);
        },
        ondragleave: (/** @type {Event} */ e) => {
          if (e instanceof DragEvent && e.currentTarget instanceof Element && !(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) e.currentTarget.classList.remove("drop-over");
        },
        ondrop: (/** @type {Event} */ e) => {
          if (!carriesFiles(e)) return;
          e.preventDefault();
          e.currentTarget.classList.remove("drop-over");
          if (off !== null) return;
          const files = [...(e.dataTransfer?.files ?? [])];
          const left = files.filter((f) => !mayBeImage(f.type));
          if (left.length > 0) sayUnderBox(e.currentTarget, TEXT.notImages(left.map((f) => f.name).join(", ")));
          const dropped = files.filter((f) => mayBeImage(f.type));
          if (dropped.length > 0) attach(dropped, e.currentTarget);
        },
      }
    : {};
  const decision = decide
    ? h(
        "div",
        { class: "decide" },
        h("button", { class: "primary allow", disabled: off !== null || busy, onmousedown: (e) => e.preventDefault(), onclick: (e) => send(e, decide.allow) }, icon("check"), TEXT.permission.allow),
        h("button", { class: "secondary danger deny", disabled: off !== null || busy, onmousedown: (e) => e.preventDefault(), onclick: (e) => send(e) }, icon("x"), TEXT.permission.deny),
      )
    : null;
  /** The box's buttons while it does not record; `live` false: built only to hold their width, showing no state. @param {boolean} live */
  const idleRow = (live) => [
    images
      ? [
          h("input", { type: "file", accept: KEPT_TYPES.join(","), multiple: true, hidden: true, onchange: (e) => e.currentTarget instanceof HTMLInputElement && attach([...(e.currentTarget.files ?? [])], e.currentTarget) }),
          // A picture beside a desktop's box, a plus at the left of a phone's.
          h("button", { class: "icon-btn add-image", title: TEXT.attachImage, "aria-label": TEXT.attachImage, disabled: off !== null, onclick: pickFiles }, icon("image", "i i-image"), icon("plus", "i i-plus")),
        ]
      : null,
    savesReplies ? editRepliesButton() : null,
    h("span", { class: "spacer" }),
    micButton(key, sid, off !== null || busy, live),
    h(
      "button",
      {
        class: "primary send",
        title: off ?? TEXT.send,
        "aria-label": TEXT.send,
        "aria-busy": live && busy ? "true" : null,
        disabled: off !== null || uploading,
        // The focus stays in the box, so a phone's keyboard stays up for the next message.
        onmousedown: (e) => e.preventDefault(),
        onclick: send,
      },
      h("span", { class: "send-i" }, icon("send"), h("span", { class: "spin", "aria-hidden": "true" })),
      h("span", { class: "send-lbl", "aria-hidden": "true" }, h("span", {}, TEXT.sendShort), h("span", {}, TEXT.sending)),
    ),
  ];
  /** The buttons beside the box: while it records, the recording's (cancel, how it goes, finish). */
  const sendCell = () => {
    const recording = recordingRow(key);
    return h(
      "div",
      { class: "send-cell" },
      h("div", { class: "send-col" }, recording ?? idleRow(true)),
      // With dictation, every row the box can show, stacked out of sight and reach: its column takes the widest (style.css).
      recording || canDictate()
        ? h("div", { class: "send-sizer", inert: true, "aria-hidden": "true" }, [idleRow(false), ...recordingSizes(key)].map((row) => h("div", { class: "send-col" }, row)))
        : null,
    );
  };
  return h(
    "div",
    { class: `answer${off ? " off" : ""}${decide ? " decides" : ""}` },
    // Read first, then choose: what the session said comes before what answers it.
    middle ? h("div", { class: "answer-middle" }, middle) : null,
    decision,
    opts.length && several ? h("div", { class: "opts-note faint" }, TEXT.pickSeveral) : null,
    opts.length ? h("div", { class: `opts${several ? " several" : " sends"}`, role: several ? "group" : null, "aria-label": several ? TEXT.pickSeveral : null }, opts) : null,
    past.length
      ? h(
          "div",
          { class: "past", role: "group", "aria-label": TEXT.past.title },
          h("div", { class: "past-head" }, icon("history"), TEXT.past.title),
          past.map((p) =>
            h(
              "button",
              {
                class: "past-row",
                "data-key": `past-${p.questionId}`,
                title: [p.answer, p.probable ? `(${TEXT.past.probable})` : ""].filter(Boolean).join("\n"),
                "aria-label": TEXT.past.use(p.answer),
                disabled: off !== null || busy || uploading,
                onclick: (e) => send(e, p.answer, !byFinger(e)),
              },
              h("span", { class: "past-a" }, p.answer),
              h("span", { class: "past-q" }, `${pastDay(p.at)} · ${headline(p.text)}`),
              h("span", { class: "opt-go", "aria-hidden": "true" }, icon("send")),
            ),
          ),
        )
      : null,
    wide ? null : replies,
    correctionView(key),
    // What is sent, in one piece: its images, its text and the buttons that add to it and send it (on a phone, one rounded box).
    h(
      "div",
      { class: "compose", ...dropping },
      attached.length || uploading
        ? h(
            "div",
            { class: "attached" },
            attached.map((id) =>
              h(
                "span",
                { class: "thumb", "data-key": id },
                h("img", { src: imageUrl(id), alt: TEXT.attachedImage }),
                h("button", { class: "icon-btn", title: TEXT.removeImage, "aria-label": TEXT.removeImage, onclick: () => (ui.draftImages.set(key, attached.filter((x) => x !== id)), saveDrafts(), page.render()) }, icon("x")),
              ),
            ),
            // Each image on its way holds its place with a thumbnail a light sweeps; the words shine as if thinking.
            Array.from({ length: ui.uploading.get(key) ?? 0 }, () => h("span", { class: "thumb loading", "aria-hidden": "true" })),
            uploading ? h("span", { class: "attaching", role: "status" }, h("span", { class: "attaching-text" }, TEXT.attaching), h("span", { class: "attaching-dots", "aria-hidden": "true" }, h("i", {}), h("i", {}), h("i", {}))) : null,
          )
        : null,
      wide ? replies : null,
      box,
      decide ? null : sendCell(),
    ),
    h(
      "span",
      { class: "faint send-hint" },
      off ?? [
        h("span", { class: "keys-only" }, `${decide ? TEXT.permission.keys : options.length ? TEXT.optionKeys : TEXT.sendKeys} `),
        options.length && !several ? TEXT.optionSends : hint,
        images ? ` ${TEXT.pasteImages}` : "",
      ],
    ),
  );
}

/** The correction a box carries, quoted above it with the words its message starts with, and the way to drop it. @param {string} key */
function correctionView(key) {
  const c = correctionOf(key);
  if (!c) return null;
  const t = TEXT.sent;
  return h(
    "div",
    { class: "correction", "data-key": "correction" },
    h("div", { class: "corr-text" }, h("b", {}, t.correctionTo), " ", t.quoted(c.original)),
    c.why ? h("div", { class: "corr-why", role: "status" }, c.why) : null,
    h("button", { type: "button", class: "corr-x", title: t.dropCorrection, "aria-label": t.dropCorrection, onclick: () => (dropCorrection(key), page.render()) }, icon("x")),
  );
}

/** The day of a past decision, with its year when it is not this one. @param {string} iso */
function pastDay(iso) {
  const d = new Date(iso);
  return d.toLocaleDateString(TEXT.locale, d.getFullYear() === new Date().getFullYear() ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" });
}

/**
 * A question's headline is the line that asks (or its first line); when the question is a whole
 * block (a list of pending points), the block follows in full, with its formatting.
 * @param {string} text
 */
function questionText(text) {
  /** @param {string} line */
  const head = (line) => h("div", { class: `qtext${line.length > LONG_QUESTION ? " long" : ""}` }, md(line));
  if (text.split("\n").filter((l) => l.trim()).length <= 1) return head(text);
  return [head(headline(text)), h("div", { class: "qctx md qfull" }, mdBlocks(text))];
}
// A context longer than this many lines (style.css shows as many folded) folds at its end.
const CONTEXT_FOLD_LINES = 60;
// Past this many characters a question reads as a paragraph, not a title: it steps down in size and weight.
const LONG_QUESTION = 160;

/** Earlier messages of the asking session, unfolded on demand under the large card. @param {Question} q */
function earlierConversation(q) {
  const open = ui.unfolded.has(q.id);
  const toggle = h("button", {
    class: "linkish faint",
    onclick: () => {
      if (open) ui.unfolded.delete(q.id);
      else {
        ui.unfolded.add(q.id);
        loadConversation(q.sessionId, () => page.renderView());
      }
      page.renderView();
    },
  }, open ? TEXT.conversation.hideEarlier : TEXT.conversation.showEarlier);
  const list = ui.conversations.get(q.sessionId);
  // Drawn once fetched: an empty block first would say "nothing earlier" and then grow.
  if (!open || !list) return toggle;
  // A turn that ends asking: its message holds the question's sentences, already on the card with the rest as context.
  const asked = q.text.replace(/^…/, "").split(/(?<=[?？][)\]"'»”’*_]*)\s+/).map((part) => part.trim());
  const own = (/** @type {ConversationEntry} */ m) => m.from === "session" && asked.every((part) => m.text.includes(part));
  const before = list.filter((m) => m.at <= q.askedAt && !own(m)).slice(-8);
  // It opens on the turn right before the question, so reading goes on into it.
  return [toggle, h("div", { class: "conversation", "data-scroll": `conv-${q.id}`, "data-scroll-end": true, "data-grow": true }, before.length ? conversationView(before) : h("div", { class: "faint" }, TEXT.conversation.none))];
}

/**
 * What the session said around a question, whole: read before choosing. Only a huge one folds, at its end;
 * over a conversation or in a bubble (`scrolls`) it scrolls in a box of its own instead.
 * @param {Question} q @param {boolean} scrolls
 */
function contextFold(q, scrolls) {
  if (!q.context) return null;
  const long = !scrolls && (q.context.split("\n").length > CONTEXT_FOLD_LINES || q.context.length > CONTEXT_FOLD_LINES * 100);
  const unfolded = ui.contextOpen.has(q.id);
  return [
    h("div", { class: `qctx md${long && !unfolded ? " folded" : ""}`, "data-scroll": `ctx-${q.id}` }, mdBlocks(q.context)),
    long ? h("button", { class: "linkish", onclick: () => ((unfolded ? ui.contextOpen.delete(q.id) : ui.contextOpen.add(q.id)), page.render()) }, unfolded ? TEXT.foldMessage : TEXT.unfoldMessage) : null,
  ];
}

/**
 * Whether every paragraph of a question's context is in a message the conversation shows: the
 * session's message the question was read from, which the panel's conversation shows right above.
 * @param {string | undefined} context @param {string[]} shown
 */
function repeats(context, shown) {
  const parts = (context ?? "").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  return parts.length > 0 && parts.every((p) => shown.some((t) => t.includes(p)));
}

/**
 * What an item asks and what it takes to answer it: the question, what the session said around it and its
 * earlier messages on demand, then the options and the box. Questions asked together come as numbered parts, each answered on its own, under a
 * line saying the session waits for all of them. In the session panel the question shows whole in a
 * box of its own height, without what the conversation above already shows (`shown`, its messages' texts). @param {Item} item @param {{ panel?: boolean, shown?: string[] }} [where]
 */
export function askBody(item, { panel = false, shown = [] } = {}) {
  /** @param {Question} q */
  const text = (q) => (q.kind === "permission" ? h("pre", { class: "qcode", "data-scroll": `code-${q.id}` }, q.text) : panel ? h("div", { class: "pq-text", "data-scroll": `pq-${q.id}` }, questionText(q.text)) : questionText(q.text));
  /** @param {Question} q @param {Child} [earlier] */
  const ask = (q, earlier = null) => {
    const more = [repeats(q.context, shown) ? null : contextFold(q, panel), earlier].flat().filter(Boolean);
    return [text(q), q.status === "open" ? answerForm(q, more.length ? h("div", { class: "qmore" }, more) : null) : resolvedLine(q)];
  };
  const [first] = item.questions;
  if (!first) return null;
  const earlier = panel ? null : earlierConversation(first);
  if (item.questions.length === 1) return ask(first, earlier);
  const size = item.questions.length;
  return [
    h("div", { class: "group-note", role: "status" }, TEXT.group.waits(size, size - item.open.length)),
    item.questions.map((q, i) => h("section", { class: `qpart${q.status === "open" ? "" : " done"}`, "data-key": `part-${q.id}`, "aria-label": TEXT.group.part(i, size) }, h("div", { class: "qpart-n" }, TEXT.group.part(i, size)), ask(q))),
    earlier ? h("div", { class: "qmore" }, earlier) : null,
  ];
}

/** How a question was settled from the desk: its answer, or for a permission whether it was allowed and why not. @param {Question} q */
function resolvedLine(q) {
  if (q.status === "dismissed") return h("div", { class: "resolved-line quiet", role: "status" }, dot("idle"), h("b", {}, TEXT.kinds.dismissed));
  const decide = decisionOf(q);
  const text = q.answer?.text;
  const allowed = decide !== null && text === decide.allow;
  const reason = decide && text !== undefined && !allowed && text !== decide.deny ? text : null;
  return h(
    "div",
    { class: "resolved-line", role: "status" },
    dot(decide && !allowed ? "failed" : "done"),
    h("b", {}, decide ? (allowed ? TEXT.permission.allowedLine : TEXT.permission.deniedLine) : TEXT.answered),
    decide ? (reason ? h("span", { class: "resolved-answer" }, reason) : null) : text !== undefined ? h("span", { class: "resolved-answer" }, text) : null,
  );
}

let outgoingSeq = 0;
