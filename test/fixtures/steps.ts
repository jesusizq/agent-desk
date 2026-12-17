import type { Store } from "../../src/store/store.ts";

/** Adds to session "s1"'s conversation the texts "Step 0." on up to `count` that it has not read yet, as an adapter adds a turn's. */
export function addSteps(store: Store, count: number): void {
  store.addMessages("s1", (session) => {
    const from = Number(session.stepsRead ?? 0);
    const add = Array.from({ length: count - from }, (_, i) => ({ from: "session" as const, text: `Step ${from + i}.`, step: true, stepsRead: String(from + i + 1) }));
    return { add, change: (s) => ({ ...s, stepsRead: String(count) }) };
  });
}
