import { waitFor as observe } from "../../../../utils/src/internal/waitFor";

/** Poll a condition until it holds, or fail once 300 inspections found it unmet. */
export function waitFor(
  predicate: () => boolean | Promise<boolean>,
  what: string,
): Promise<void> {
  return observe(predicate, what, { turns: 300 });
}
