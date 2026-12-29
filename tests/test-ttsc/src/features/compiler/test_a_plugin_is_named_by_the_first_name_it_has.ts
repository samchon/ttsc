import assert from "node:assert/strict";

import { pluginLabel } from "../../../../../packages/ttsc/src/plugin/internal/load/pluginLabel";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a message about a plugin names it by its own name, else by its
 * specifier, else by its place in the list, because an empty name would leave
 * the user without the plugin to look for.
 *
 * 1. Name a plugin that has both, that has a specifier alone, and that has
 *    neither.
 *
 * @evidence contracts/testing.md#behavioral-verification The production label is the one that the loader puts into its messages.
 * @evidence contracts/testing.md#independent-expectations The three labels are literals.
 * @evidence contracts/testing.md#distinguishing-cases A missing name is an empty text, as a descriptor gives it, and each row withholds one more part.
 * @evidence contracts/testing.md#execution-ownership A pure function over literal values.
 */
export function test_a_plugin_is_named_by_the_first_name_it_has(): void {
  const ledger = new TestFailureLedger();
  for (const [name, transform, label] of [
    ["chosen", "specifier", "chosen"],
    ["", "specifier", "specifier"],
    ["", "", "#7"],
  ] as const)
    ledger.row(label, () =>
      assert.equal(
        pluginLabel({ name, source: "/one" }, { transform }, 7),
        label,
      ),
    );
  ledger.throwIfFailed("names of a plugin");
}
