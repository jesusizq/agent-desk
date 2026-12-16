// @ts-check
// The window's conversation: the session's messages as a chat, what it does now, and at its foot the question it
// asks, answered there, or the box to write to it.
import { h, icon } from "./dom.js";
import { TEXT } from "./text.js";
import { agentsAtWork, agentsLeft } from "./agents.js";
import { askAge, askBody, askKind, dismissItem, replyBox } from "./answer.js";
import { runnableShell } from "./control.js";
import { conversationView, outgoingView, sentWhileWorking } from "./conversation.js";
import { firstLine } from "./format.js";
import { dot } from "./pieces.js";
import { statusLine } from "./server.js";
import { quietNote, turnNow } from "./status.js";
import { asksOf, data, inTurn, itemsOf, midTurn, ui } from "./state.js";

/** @typedef {import("../core/protocol.ts").Session} Session */
/** @typedef {import("./state.js").Item} Item */

/**
 * The session's conversation as a chat, newest at the bottom, with the answer box under it: the
 * open question with its options, or a reply to a waiting session. What the developer wrote while
 * it worked is marked.
 * @param {Session} s @param {() => void} redraw draws the window again
 */
export function chat(s, redraw) {
  const fetched = ui.conversations.get(s.id);
  const list = fetched && fetched.length ? fetched : s.lastMessage ? [{ id: "last", sessionId: s.id, from: /** @type {const} */ ("session"), text: s.lastMessage.text, at: s.lastMessage.at }] : [];
  const whileWorking = sentWhileWorking(list, s.sentWhileWorking ?? []);
  // Until the conversation arrives, the shape of what comes before the latest message, which is known.
  const loading = !fetched ? [h("div", { class: "skel skel-msg mine", "aria-hidden": "true" }), h("div", { class: "skel skel-msg", "aria-hidden": "true" })] : null;
  return [
    h(
      "div",
      { class: "conversation chat", "aria-busy": !fetched },
      loading,
      list.length ? runnableShell(s, conversationView(list, whileWorking), redraw) : fetched && !outgoingView(s.id).length ? h("div", { class: "faint" }, TEXT.conversation.none) : null,
      outgoingView(s.id),
      workingNow(s, list),
    ),
    h(
      "div",
      { class: "chat-footer", "data-status-line": "" },
      // The window covers the status bar that says it elsewhere.
      statusLine("panel-status"),
      question(s, list.map((m) => m.text), redraw) ?? messageBox(s),
    ),
  ];
}

/**
 * What the session asks, one item at a time, oldest first, to answer in the conversation's foot; null while it
 * asks nothing. @param {Session} s @param {string[]} shown the conversation's messages, which it does not repeat @param {() => void} redraw
 */
function question(s, shown, redraw) {
  const items = itemsOf(asksOf(s.id));
  const at = Math.max(0, items.findIndex((it) => it.key === ui.panelAsk));
  const asking = items[at];
  const lead = asking?.open[0];
  if (!asking || !lead) return null;
  const folded = ui.askFolded.has(asking.key);
  const fold = () => {
    if (folded) ui.askFolded.delete(asking.key);
    else ui.askFolded.add(asking.key);
    redraw();
  };
  const next = () => {
    ui.panelAsk = items[(at + 1) % items.length]?.key ?? null;
    redraw();
  };
  const t = TEXT.conversation;
  return h(
    "div",
    {
      class: `panel-question${folded ? " folded" : ""}`,
      "data-key": `ask-${asking.key}`,
      // Folded, the whole line unfolds it, as its chevron does.
      onclick: folded ? fold : undefined,
    },
    h(
      "div",
      { class: "meta" },
      askKind(lead),
      folded
        ? h("span", { class: "pq-peek" }, firstLine(lead.text))
        : [
            askAge(lead),
            items.length > 1 ? [h("span", { class: "faint num" }, t.askOf(at + 1, items.length)), h("button", { class: "linkish", onclick: next }, TEXT.next)] : null,
            h("span", { class: "spacer" }),
            dismissItem(asking),
          ],
      h(
        "button",
        {
          class: "linkish faint pq-fold",
          type: "button",
          "aria-expanded": String(!folded),
          "aria-label": folded ? t.unfoldAsk : t.foldAsk,
          title: folded ? t.unfoldAsk : t.foldAsk,
          onclick: (/** @type {Event} */ e) => (e.stopPropagation(), fold()),
        },
        icon("chev"),
      ),
    ),
    // Kept while folded, so its height can ease to nothing; inert, its buttons take no focus.
    // Its one child lets the scroll start from the end (column-reverse) without reversing what it holds.
    h("div", { class: "pq-body", inert: folded }, h("div", { "data-fade": "up" }, h("div", { class: "pq-ask" }, askBody(asking, { panel: true, shown })))),
  );
}

/** The box to write to the session: one whatever it does, inert while it cannot take a message, so the foot never jumps. @param {Session} s */
function messageBox(s) {
  // At work, a session whose adapter delivers mid-turn gets the message at its next step.
  const working = midTurn(s);
  const canReply = (s.state === "waiting" && data.listening.includes(s.id)) || working;
  return replyBox(`message-${s.id}`, [], s.id, {
    placeholder: canReply ? (working ? TEXT.workingPlaceholder : undefined) : inTurn(s) ? TEXT.workingNoMessages : TEXT.notListeningShort,
    hint: working ? TEXT.sendHintWorking : undefined,
    off: canReply ? null : inTurn(s) ? TEXT.conversation.working : TEXT.notListening,
  });
}

/**
 * The work in progress, last in the conversation: how long the turn has run since the developer's
 * last message and what it does now, or that its agents still run after its turn, so a session at work never
 * looks finished; the agents themselves are in the card's part. @param {Session} s @param {{ from: string, at: string }[]} list
 */
function workingNow(s, list) {
  const turn = turnNow(s, list);
  if (!turn && !agentsAtWork(s.id)) return null;
  return h("div", { class: "msg from-session working-now" }, turn ?? h("div", { class: "msg-meta" }, h("span", { class: "live" }, dot("working")), " ", TEXT.conversation.agentsAtWork(agentsLeft(s.id).length), quietNote(s)));
}
