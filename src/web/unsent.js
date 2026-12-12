// @ts-check
// Unsent text: what the developer wrote whose box cannot show any more, in the bell's menu under the warnings, to copy
// where they want it or discard. It waits on nobody: the bell does not count it.
import { byId, h, patch } from "./dom.js";
import { TEXT } from "./text.js";
import { armedButton } from "./control.js";
import { attachedImages } from "./conversation.js";
import { dropDraft, unsentDrafts } from "./drafts.js";
import { copy, inform } from "./pieces.js";
import { page, ui } from "./state.js";

/** Last in a drawing of the page: what it drew may have taken a box away. */
export function renderUnsent() {
  if (!ui.loaded) return;
  const t = TEXT.unsent;
  const { list, gone } = unsentDrafts();
  if (gone) inform(t.gone);
  patch(
    byId("unsent"),
    list.length
      ? [
          h("h3", { class: "menu-h" }, t.title),
          h(
            "ul",
            { class: "unsent-list" },
            list.map(({ key, write, draft: { text, images }, about }) =>
              h(
                "li",
                { class: "unsent-text", "data-key": `${key} ${write}` },
                h("div", { class: "unsent-for" }, about || t.unknown),
                text.trim() ? h("div", { class: "unsent-what", "data-fade": "y" }, text) : null,
                images.length ? attachedImages(images) : null,
                h(
                  "div",
                  { class: "unsent-acts" },
                  text.trim() ? h("button", { type: "button", class: "linkish", onclick: (e) => e.currentTarget instanceof Element && copy(text, e.currentTarget) }, t.copy) : null,
                  armedButton({ key: `${key} ${write} discard`, id: "discard", text: t.discard, ask: t.discardConfirm, act: () => Promise.resolve(dropDraft(key, write)), redraw: () => page.render(), cls: "linkish faint" }),
                ),
              ),
            ),
          ),
        ]
      : null,
  );
}
