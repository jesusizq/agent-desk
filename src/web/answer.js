// @ts-check
// What a question asks and the box that answers it: options, text and images, delivered verbatim.
import { h, icon, md, mdBlocks, onKept } from "./dom.js";
import { TEXT } from "./text.js";
import { conversationView, deliver, landed, loadConversation, markSending } from "./conversation.js";
import { correctionOf, dropCorrection } from "./sent.js";
import { bindDraft, draftKind, draftWent, imagesOf, writeDraft, writeImages } from "./drafts.js";
import { ago, firstLine, headline, hm } from "./format.js";
import { COARSE, composing, enterAction, fitBox } from "./layout.js";
import { badge, composerOf, dot, goLink, inform, kindOf, sayUnderBox } from "./pieces.js";
import { imageUrl, post, routeOf, run, uploadImage } from "./server.js";
import { editRepliesButton, repliesRow, shownReplies } from "./replies.js";
import { micButton, recordingRow } from "./dictate.js";
import { absent, data, label, midTurn, page, S, ui } from "./state.js";
import { ATTACHED_IMAGES_MAX } from "./image-rules.js";
import { KEPT_TYPES, mayBeImage, storable } from "./images.js";

/** @typedef {import("../core/protocol.ts").Question} Question */
/** @typedef {import("../core/protocol.ts").ConversationEntry} ConversationEntry */
/** @typedef {import("./state.js").Item} Item */
/** @typedef {import("./dom.js").Child} Child */

/**
 * The options a question's box holds: one, or with `several` a list of them; null when it holds anything else.
 * @param {string[]} options @param {boolean} several @param {string} value
 */
function pickedIn(options, several, value) {
  if (value === "") return [];
  if (!several) return options.includes(value) ? [value] : null;
  const [words, picks] = pickedAfter(options, value);
  return words === "" ? picks : null;
}
/**
 * What a box where several options go holds: the words, and the options picked after them, joined with ", ".
 * @param {string[]} options @param {string} value @returns {[words: string, picks: string[]]}
 */
function pickedAfter(options, value) {
  /** @type {string[]} */
  const picks = [];
  let rest = `, ${value.trimEnd()}`;
  for (;;) {
    // The longest: an option may end as another reads ("Redis, Postgres", "Postgres").
    const [last] = options.filter((o) => rest.endsWith(`, ${o}`)).sort((a, b) => b.length - a.length);
    if (last === undefined) return [rest.slice(2), picks];
    picks.unshift(last);
    rest = rest.slice(0, -last.length - 2);
  }
}

/** @param {string} id */
const questionOf = (id) => data.questions.find((q) => q.id === id);
draftKind("answer", {
  // One the desk does not have now may be held while its turn's end is checked: it comes back.
  open: (id) => {
    const q = questionOf(id);
    return q && (q.status === "open" ? (S(q.sessionId) ? true : absent()) : false);
  },
  about: (id) => {
    const q = questionOf(id);
    return q && TEXT.unsent.answer(firstLine(q.text));
  },
  // Only picked among its options, or the start of the answer it got.
  went: (id, { text, images }) => {
    const q = questionOf(id);
    return !!q && images.every((id) => q.answer?.images?.includes(id)) && (pickedIn(q.options, q.several === true, text) !== null || q.answer?.text.trim().startsWith(text.trim()) === true);
  },
});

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
function answersNow(q) {
  if (q.kind === "permission" || q.dialog === true) return (data.awaited ?? []).includes(q.id) ? "now" : null;
  if (data.listening.includes(q.sessionId)) return "now";
  const s = S(q.sessionId);
  return s !== undefined && midTurn(s) ? "next step" : null;
}

/**
 * The options, then the box. While the session takes no answer, the same box, inert, says to answer in its
 * terminal: nothing jumps when it starts or stops. @param {Question} q
 */
function answerForm(q) {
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
    descriptions: q.optionDescriptions,
    several: q.several === true,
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
 * @param {{ placeholder?: string, hint?: string, images?: boolean, descriptions?: string[], several?: boolean, decide?: Decide | null, off?: string | null }} [how] `descriptions`: what each option means, shown under it and never sent
 */
export function replyBox(key, options, sid, { placeholder: asked = options.length ? TEXT.answerPlaceholder : TEXT.replyPlaceholder, hint = TEXT.sendHint, images = true, descriptions = [], several = false, decide = null, off: why = null } = {}) {
  // Offline, nothing can be sent: every box turns inert, and what is written in it stays.
  const off = ui.offline ? TEXT.offline.answer : why;
  const placeholder = ui.offline ? TEXT.offline.placeholder : asked;
  const route = routeOf(key);
  if (!route) throw new Error(`a reply box for ${key}, which names no question or session`);
  const attached = images ? imagesOf(key) : [];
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
      run(storable(file).then(upload).then((id) => writeImages(key, [...imagesOf(key), id])), () => ui.uploading.set(key, (ui.uploading.get(key) ?? 1) - 1), at);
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
   * @param {boolean} [alone] a saved reply: its text only, without the images attached; what the box holds stays
   */
  const send = (e, text = decide ? denial(decide, box.value) : typed(), focusNext = e instanceof KeyboardEvent, alone = false) => {
    const images = alone ? [] : attached;
    // Read now, not as last drawn: a second click before the redraw must not send twice.
    if (off || (!text.trim() && images.length === 0) || ui.sending.has(key) || (ui.uploading.get(key) ?? 0) > 0) return;
    // An answered card leaves, and the keyboard with it; a message's box stays, as in a chat app.
    const answer = key.startsWith("answer-");
    const sentFrom = e.currentTarget instanceof Element ? e.currentTarget : box;
    const from = sentFrom.closest("#arrival, #session")?.id ?? "desk";
    // What goes from the box: its text, or the options picked in it; words written beside an option chosen, or a permission allowed, stay.
    const own = alone || (text !== typed() && picked(box.value) === null) ? "" : box.value;
    const delivered = () => {
      landed(key, sid);
      if (!answer || !focusNext) return;
      if (from === "arrival") ui.arrivalFocus = true;
      else if (from === "session" || !document.querySelector("dialog[open]")) ui.focusAfter = key.slice("answer-".length);
    };
    if (answer) box.blur();
    if (from === "session") {
      // In the conversation, as a chat app: the text leaves the box for a bubble that says how its delivery goes.
      // Its correction's words go in it: a failure hands it back whole.
      if (!alone) dropCorrection(key);
      deliver({ id: crypto.randomUUID(), key, sid, text, images, state: "sending" }, delivered, own);
      return;
    }
    ui.sending.add(key);
    markSending(key, true);
    run(
      post(route, images.length ? { text, images } : { text }).then((answer) => {
        if (!alone) dropCorrection(key);
        draftWent(key, own, images);
        delivered();
        // Its card leaves: the status line says it until dismissed (the desk logged it already).
        if (typeof answer === "object" && answer !== null && "typedUnsent" in answer && answer.typedUnsent === true) inform(TEXT.conversation.typedUnsent(label(S(sid))));
      }),
      () => {
        ui.sending.delete(key);
        markSending(key, false);
      },
      composerOf(box),
    );
  };
  const picked = (/** @type {string} */ value) => pickedIn(options, several, value);
  /** The options that show as picked: also those beside words. @param {string} value */
  const shownPicked = (value) => (several ? pickedAfter(options, value)[1] : (picked(value) ?? []));
  /** The option buttons on the page, which are this drawing's or the kept ones. */
  const syncPressed = () => box.closest(".answer")?.querySelectorAll(":scope > .opts > button").forEach((b, i) => b.setAttribute("aria-pressed", String(shownPicked(box.value).includes(options[i] ?? ""))));
  /** @param {string} text */
  const write = (text) => {
    writeDraft(key, text);
    syncPressed();
  };
  /** One option picked, or with `several` added or taken out, after the words written, if any. @param {string} o @param {boolean} focus */
  const pick = (o, focus) => {
    const [words, picks] = pickedAfter(options, box.value);
    write(several ? [words, ...options.filter((x) => (x === o) !== picks.includes(x))].filter(Boolean).join(", ") : o);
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
    write(box.value === "" || box.value.endsWith("\n") ? box.value + reply : `${box.value}\n${reply}`);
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
    oninput: (e) => {
      if (e.currentTarget instanceof HTMLTextAreaElement) fitBox(e.currentTarget);
      syncPressed();
    },
    onkeydown: (e) => {
      if (!(e instanceof KeyboardEvent)) return;
      const action = enterAction(e);
      if (action) {
        e.preventDefault();
        // A permission's box holds a reason to deny: empty, the keys do nothing rather than deny.
        if (action === "send" && (!decide || box.value.trim())) send(e);
        return;
      }
      const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
      // Reached for a plain Enter only under a finger (enterAction took it above on a computer).
      // Options picked with the keys (or ticked) are sent with Enter, under a finger too; anything written takes a new line there.
      if (e.key === "Enter" && plain && !e.shiftKey && !e.repeat && !composing(e) && (picked(box.value)?.length ?? 0) > 0) {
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
  bindDraft(box, key);
  // The desk's own digit keys pick in the open card's box as the box's keys do (app.js).
  pickers.set(box, pickDigit);
  onKept(box, (live) => {
    box = live;
    pickers.set(live, pickDigit);
  });
  const chosen = shownPicked(box.value);
  const busy = ui.sending.has(key);
  // A permission's box holds a reason to deny it: a saved reply is not one.
  // Calm: a question's card shows them only when there are some and it can take one now; the panel's own box always, so its foot never jumps.
  const savesReplies = !decide && (key.startsWith("message-") || (off === null && shownReplies().length > 0));
  const replies = savesReplies ? repliesRow({ disabled: off !== null || busy || uploading, send: (e, reply) => send(e, reply, !byFinger(e), true), insert }) : null;
  // One choice is sent as soon as it is clicked, verbatim, as Send sends it; several are ticked, then sent.
  const opts = options.map((o, i) =>
    h(
      "button",
      {
        "aria-pressed": String(chosen.includes(o)),
        "aria-label": several ? null : TEXT.answerWith(o),
        "aria-description": several ? null : descriptions[i] || null, // its label hides the words inside from a screen reader
        disabled: off !== null || (!several && (busy || uploading)),
        onclick: several ? (e) => pick(o, !byFinger(e)) : (e) => send(e, o, !byFinger(e)),
      },
      several ? h("span", { class: "tick", "aria-hidden": "true" }) : null,
      i < 9 ? h("kbd", {}, String(i + 1)) : null,
      h("span", { class: "opt-text" }, o, descriptions[i] ? h("span", { class: "opt-desc" }, md(descriptions[i], { copies: false })) : null),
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
  /** The box's buttons while it does not record. */
  const idleRow = () => [
    images
      ? [
          h("input", { type: "file", accept: KEPT_TYPES.join(","), multiple: true, hidden: true, onchange: (e) => e.currentTarget instanceof HTMLInputElement && attach([...(e.currentTarget.files ?? [])], e.currentTarget) }),
          h("button", { class: "secondary add-image", title: TEXT.attachImage, "aria-label": TEXT.attachImage, disabled: off !== null, onclick: pickFiles }, icon("plus")),
        ]
      : null,
    savesReplies ? editRepliesButton() : null,
    h("span", { class: "spacer" }),
    micButton(key, sid, off !== null || busy),
    h(
      "button",
      {
        class: "primary send",
        title: off ?? TEXT.send,
        "aria-label": TEXT.send,
        "aria-busy": busy ? "true" : null,
        disabled: off !== null || uploading,
        // The focus stays in the box, so a phone's keyboard stays up for the next message.
        onmousedown: (e) => e.preventDefault(),
        onclick: send,
      },
      h("span", { class: "send-i" }, icon("send"), h("span", { class: "spin", "aria-hidden": "true" })),
      TEXT.sendWord,
    ),
  ];
  /** The buttons under the box's text: while it records, the recording's (cancel, how it goes, finish). */
  const buttons = () => h("div", { class: "send-col" }, recordingRow(key) ?? idleRow());
  return h(
    "div",
    { class: `answer${off ? " off" : ""}` },
    decision,
    opts.length && several ? h("div", { class: "opts-note faint" }, TEXT.pickSeveral) : null,
    opts.length ? h("div", { class: `opts${several ? " several" : " sends"}${descriptions.some(Boolean) ? " described" : ""}`, role: several ? "group" : null, "aria-label": several ? TEXT.pickSeveral : null, "data-fade": "x" }, opts) : null,
    replies,
    correctionView(key),
    // What is sent, in one rounded box: its images, its text and the buttons that add to it and send it.
    h(
      "div",
      { class: "compose", ...dropping },
      attached.length || uploading
        ? h(
            "div",
            { class: "attached", "data-fade": "x" },
            attached.map((id) =>
              h(
                "span",
                { class: "thumb", "data-key": id },
                h("img", { src: imageUrl(id), alt: TEXT.attachedImage }),
                h("button", { class: "secondary", title: TEXT.removeImage, "aria-label": TEXT.removeImage, onclick: () => (writeImages(key, imagesOf(key).filter((x) => x !== id)), page.render()) }, icon("x")),
              ),
            ),
            // Each image on its way holds its place with a thumbnail a light sweeps; the words shine as if thinking.
            Array.from({ length: ui.uploading.get(key) ?? 0 }, () => h("span", { class: "thumb loading", "aria-hidden": "true" })),
            uploading ? h("span", { class: "attaching", role: "status" }, h("span", { class: "attaching-text" }, TEXT.attaching), h("span", { class: "attaching-dots", "aria-hidden": "true" }, h("i", {}), h("i", {}), h("i", {}))) : null,
          )
        : null,
      box,
      decide ? null : buttons(),
    ),
    h(
      "span",
      { class: "faint send-hint" },
      off ?? [
        h("span", { class: "keys-only" }, `${decide ? TEXT.permission.keys : options.length ? TEXT.optionKeys : TEXT.sendKeys} `),
        options.length && !several ? null : hint,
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
    h("button", { type: "button", class: "linkish faint corr-x", title: t.dropCorrection, "aria-label": t.dropCorrection, onclick: () => (dropCorrection(key), page.render()) }, icon("x")),
  );
}

/**
 * A question's headline is the line that asks (or its first line); when the question is a whole
 * block (a list of pending points), the block follows with its formatting: in full, or what comes
 * after its first line when that is the headline and opens a paragraph, not a list, a table or code.
 * @param {string} text
 */
function questionText(text) {
  /** @param {string} line */
  const head = (line) => h("div", { class: `qtext${line.length > LONG_QUESTION ? " long" : ""}` }, md(line));
  const [first = "", ...rest] = text.trim().split("\n");
  if (rest.length === 0) return head(text);
  const asks = headline(text);
  const titled = asks === first.trim() && mdBlocks(first)[0]?.matches("p:not(.md-h)");
  return [head(asks), h("div", { class: "qfull md" }, mdBlocks(titled ? rest.join("\n") : text))];
}
// Past this many characters a question reads as a paragraph, not a title: it steps down in size and weight.
const LONG_QUESTION = 160;

/** Earlier messages of the asking session, unfolded on demand under the open card. @param {Question} q */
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
  const own = askedIn(q);
  const before = list.filter((m) => m.at <= q.askedAt && !own(m)).slice(-8);
  // It opens on the turn right before the question, so reading goes on into it.
  return [toggle, h("div", { class: "conversation", "data-scroll": `conv-${q.id}`, "data-scroll-end": true, "data-grow": true }, before.length ? conversationView(before) : h("div", { class: "faint" }, TEXT.conversation.none))];
}

/**
 * Whether a message of the conversation is the one that asked `q`: a turn that ends asking holds the
 * question's sentences in its message, already on the card with what it says around them. @param {Question} q
 */
export function askedIn(q) {
  const asked = q.text.replace(/^…/, "").split(/(?<=[?？][)\]"'»”’*_]*)\s+/).map((part) => part.trim());
  return (/** @type {ConversationEntry} */ m) => m.from === "session" && asked.every((part) => m.text.includes(part));
}

/** How long something has waited on the developer, warmer as it ages. @param {string} since @param {string} [title] */
export const waitAge = (since, title) => h("span", { class: "age", title }, ago(since));
/** How long a question has waited (waitAge), the time it was asked in its title. @param {Question} q */
export const askAge = (q) => waitAge(q.askedAt, TEXT.askedAt(hm(q.askedAt)));
/** What a question is, named as its badge names it. @param {Question} q */
export const askKind = (q) => badge(kindOf(q));

/**
 * An item open and answerable in one step, as the oldest wait is shown: `head`, then what it asks and the
 * way to answer it, then the way to its terminal and Dismiss, then `foot`. Answered from the desk a moment
 * ago, it says so before it goes. It names its item (`data-item`), wherever it is drawn. @param {Item} item @param {Child} head
 * @param {{ attrs?: import("./dom.js").Attrs, cls?: string, foot?: Child }} [more] `cls`: classes after `next`, each with its space
 */
export function openAsk(item, head, { attrs = {}, cls = "", foot = null } = {}) {
  const lead = item.open[0] ?? item.questions[0];
  if (!lead) return null;
  const named = { ...attrs, "data-item": item.key };
  if (!item.open.length) return h("article", { ...named, class: `next resolved${cls}` }, head, askBody(item), foot);
  const canAnswer = answersNow(lead) !== null;
  return h(
    "article",
    { ...named, class: `next${cls}` },
    head,
    askBody(item),
    h("div", { class: "actions" }, goLink(S(lead.sessionId), "linkish go-link", icon("go"), TEXT.goTo, canAnswer ? null : h("kbd", {}, "⏎")), h("span", { class: "spacer" }), dismissItem(item)),
    foot,
  );
}

/** Takes what an item asks off the board without answering it. @param {Item} item */
export function dismissItem(item) {
  return h("button", { class: "linkish faint", title: TEXT.dismissTitle, onclick: (/** @type {Event} */ e) => run(Promise.all(item.open.map((q) => post(`/api/questions/${q.id}/dismiss`))), undefined, /** @type {Element} */ (e.currentTarget)) }, TEXT.dismiss);
}

/**
 * What the session said on one side of a question, whole: read before choosing. Only a huge one folds, at its far
 * end (what comes before at its start, what comes after at its end), so what it says beside the question stays in
 * sight: style.css caps it and shows its button only while the cap cuts it (layout.js, data-cut). Over a
 * conversation or in a bubble (`scrolls`) it scrolls in a box of its own instead.
 * @param {Question} q @param {"before" | "after"} side @param {string} said @param {boolean} scrolls
 */
function saidAround(q, side, said, scrolls) {
  const key = `${side}-${q.id}`;
  const before = side === "before";
  const unfolded = ui.contextOpen.has(key);
  const text = h("div", { class: `${before ? "qctx" : "qafter"}${scrolls || unfolded ? "" : " folded"}`, "data-scroll": key, "data-fade": scrolls ? null : before ? "up" : "y" }, h("div", { class: "md" }, mdBlocks(said)));
  if (scrolls) return [text];
  const toggle = h("button", { class: "linkish said-fold", onclick: () => ((unfolded ? ui.contextOpen.delete(key) : ui.contextOpen.add(key)), page.render()) }, unfolded ? TEXT.foldMessage : TEXT.unfoldMessage);
  return before ? [toggle, text] : [text, toggle];
}

/**
 * Whether every paragraph of what a question's message says around it is in a message the conversation shows:
 * the session's message the question was read from, which the panel's conversation shows right above.
 * @param {string} said @param {string[]} shown
 */
function repeats(said, shown) {
  const parts = said.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  return parts.length > 0 && parts.every((p) => shown.some((t) => t.includes(p)));
}

/**
 * What an item asks and what it takes to answer it, in the order it was written: the session's earlier messages
 * on demand, what it said before the question, the question, what it said after, then the options and the box.
 * Questions asked together come as numbered parts, each answered on its own, under a line saying the session
 * waits for all of them. In the window and in a bubble (`panel`) the question shows whole in a box of its own
 * height, without what the conversation above already shows (`shown`, its messages' texts). @param {Item} item @param {{ panel?: boolean, shown?: string[] }} [where]
 */
export function askBody(item, { panel = false, shown = [] } = {}) {
  /** @param {Question} q */
  const text = (q) => (q.kind === "permission" ? h("pre", { class: "qcode", "data-scroll": `code-${q.id}` }, q.text) : panel ? h("div", { class: "pq-text", "data-scroll": `pq-${q.id}`, "data-fade": "y" }, questionText(q.text)) : questionText(q.text));
  /** @param {Question} q @param {Child} [earlier] */
  const ask = (q, earlier = null) => {
    if (q.status !== "open") return [text(q), resolvedLine(q)];
    const unseen = (/** @type {string | undefined} */ said) => (said && !repeats(said, shown) ? said : null);
    const context = unseen(q.context);
    const after = unseen(q.after);
    return [
      earlier || context ? h("div", { class: "qbefore" }, earlier, context ? saidAround(q, "before", context, panel) : null) : null,
      text(q),
      after ? saidAround(q, "after", after, panel) : null,
      answerForm(q),
    ];
  };
  const [first] = item.questions;
  if (!first) return null;
  const earlier = panel ? null : earlierConversation(first);
  if (item.questions.length === 1) return ask(first, earlier);
  const size = item.questions.length;
  return [
    h("div", { class: "group-note", role: "status" }, TEXT.group.waits(size, size - item.open.length)),
    earlier ? h("div", { class: "qbefore" }, earlier) : null,
    item.questions.map((q, i) => h("section", { class: `qpart${q.status === "open" ? "" : " done"}`, "data-key": `part-${q.id}`, "aria-label": TEXT.group.part(i, size) }, h("div", { class: "qpart-n" }, TEXT.group.part(i, size)), ask(q))),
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
