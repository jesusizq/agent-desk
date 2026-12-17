// The desk's rules for the end of a session's turn, in the order they are judged: each refuses an end at
// most once a turn, the refusals recorded on the session (`turnRefusals`), never found again by reading
// a transcript. A refusal of the desk is no check of the provider's: its openings tell them apart.
import { TURN_RULES, type TurnRule } from "../core/protocol.ts";
import { NO_CARD_OPENING, quoted } from "./notice.ts";

export { TURN_RULES, type TurnRule };

export const NEXT_STEP_OPENING = 'agent-desk: this turn changed files and its reply does not end with a "Next step:" line';

/** How each rule's refusal begins. */
export const RULE_OPENINGS: Readonly<Record<TurnRule, string>> = { "no-card": NO_CARD_OPENING, "next-step": NEXT_STEP_OPENING };

/**
 * What the rules judge of an end: whether the turn changed the checkout, how many cards the session holds, whether
 * the developer passed a card it held to another session during the turn (`passed`: its work went on there), and
 * whether its reply ends with its next step.
 */
export type TurnEnd = { changed: boolean; holds: number; passed: boolean; nextStep: boolean };

const BROKEN: Readonly<Record<TurnRule, (end: TurnEnd) => boolean>> = {
  "no-card": (e) => e.changed && e.holds === 0 && !e.passed,
  "next-step": (e) => e.changed && e.holds > 0 && !e.nextStep,
};

/** The first rule `end` breaks that has not refused this turn yet (`refused`); undefined when the end stands. */
export function brokenRule(end: TurnEnd, refused: readonly TurnRule[]): TurnRule | undefined {
  return TURN_RULES.find((rule) => !refused.includes(rule) && BROKEN[rule](end));
}

/** Whether a Stop hook's refusal is one of the desk's own (RULE_OPENINGS), not a check's. */
export const isDeskRefusal = (reason: string): boolean => TURN_RULES.some((rule) => reason.trimStart().startsWith(RULE_OPENINGS[rule]));

/**
 * What a session holding `cards` is told when the reply that ends a turn which changed files does not end with its
 * next step, ends with one naming a card it does not hold (`stray`, that card's id), or with one the desk refused
 * (`refused`, why: nextStepIn); neither goes into a note.
 */
export function nextStepText(cards: readonly { id?: string; title: string }[], { stray, refused }: { stray?: string; refused?: string } = {}): string {
  const several = cards.length > 1;
  return [
    `${NEXT_STEP_OPENING}, so the note of the card you hold cannot tell the next session where to start.`,
    ...(stray === undefined ? [] : [`Its "Next step (#${stray}): …" names a card you do not hold, so the desk wrote it into no note.`]),
    ...(refused === undefined ? [] : [`Its "Next step:" line was refused, so the desk wrote it into no note: ${refused}. Write it without one.`]),
    `End your reply with one line: "Next step: <where to start, and how to know it is right>"${several ? ', naming the card it goes on: "Next step (#<card id>): …"' : ""}. The desk writes it into the card's note.`,
    ...(several || stray !== undefined ? ["The cards you hold (titles quoted as written on the board):", ...cards.map((c) => `- ${c.id === undefined ? "" : `#${c.id} `}${quoted(c.title)}`)] : []),
    "If this turn's work changes nothing a next session needs, end the turn again: this is said once a turn.",
  ].join("\n");
}
