// The desk's rules for the end of a session's turn, in the order they are judged: each refuses an end at
// most once a turn, the refusals recorded on the session (`turnRefusals`), never found again by reading
// a transcript. A refusal of the desk is no check of the provider's: its openings tell them apart.
import { TURN_RULES, type TurnRule } from "../core/protocol.ts";
import { NO_CARD_OPENING } from "./notice.ts";

export { TURN_RULES, type TurnRule };

/** How each rule's refusal begins. */
export const RULE_OPENINGS: Readonly<Record<TurnRule, string>> = { "no-card": NO_CARD_OPENING };

/** What the rules judge of an end: whether the turn changed the checkout, and how many cards the session holds. */
export type TurnEnd = { changed: boolean; holds: number };

const BROKEN: Readonly<Record<TurnRule, (end: TurnEnd) => boolean>> = {
  "no-card": (e) => e.changed && e.holds === 0,
};

/** The first rule `end` breaks that has not refused this turn yet (`refused`); undefined when the end stands. */
export function brokenRule(end: TurnEnd, refused: readonly TurnRule[]): TurnRule | undefined {
  return TURN_RULES.find((rule) => !refused.includes(rule) && BROKEN[rule](end));
}

/** Whether a Stop hook's refusal is one of the desk's own (RULE_OPENINGS), not a check's. */
export const isDeskRefusal = (reason: string): boolean => TURN_RULES.some((rule) => reason.trimStart().startsWith(RULE_OPENINGS[rule]));
