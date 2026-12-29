import assert from "node:assert/strict";

import { assertSharedHostCompatibility } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/assertSharedHostCompatibility";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies plugins share one pass only when at most one binary owns it, because
 * a pass runs a single host and would leave out the plugins of another one.
 *
 * 1. Share a pass among no plugin, one host, one host named twice, and a host with
 *    a linked transform.
 * 2. Refuse two hosts in each pass, and a linked check beside a host.
 *
 * @evidence contracts/testing.md#behavioral-verification The production judge accepts or refuses the loaded entries, and its whole message is compared.
 * @evidence contracts/testing.md#independent-expectations Each answer follows from the kinds, stages and binaries of its row, and the messages are literals.
 * @evidence contracts/testing.md#distinguishing-cases Every entry has the same name and transform, so no label can decide. A linked transform contrasts with a linked check of the same binary.
 * @evidence contracts/testing.md#execution-ownership A pure function over literal entries; no plugin is loaded or built.
 */
export function test_plugins_share_a_pass_only_over_one_owning_binary(): void {
  const host = (
    kind: "executable" | "linked",
    binary: string,
    stage: "check" | "transform" = "transform",
  ): ITtscLoadedNativePlugin => ({
    binary,
    config: { transform: "@ttsc/banner" },
    kind,
    name: "@ttsc/banner",
    source: binary,
    stage,
  });
  const named = (plugins: readonly ITtscLoadedNativePlugin[]): string =>
    plugins.map(({ kind, binary }) => `${kind} ${binary}`).join(", ");
  const [one, two] = [host("executable", "/one"), host("executable", "/two")];
  const ledger = new TestFailureLedger();
  for (const [plugins, pass, refusal] of [
    [[], "emit", undefined],
    [[one], "source-to-source", undefined],
    [[one, host("executable", "/one")], "emit", undefined],
    [[host("linked", "/two"), one], "emit", undefined],
    [
      [one, two],
      "emit",
      "multiple compiler native backends cannot share one emit pass",
    ],
    [
      [one, two],
      "source-to-source",
      "multiple transform native backends cannot share one source-to-source pass",
    ],
    [
      [host("linked", "/two", "check"), one],
      "emit",
      "multiple compiler native backends cannot share one emit pass",
    ],
  ] as const)
    ledger.row(`${pass}: ${named(plugins)}`, () => {
      if (refusal === undefined) assertSharedHostCompatibility(plugins, pass);
      else
        assert.throws(() => assertSharedHostCompatibility(plugins, pass), {
          message: `ttsc: ${refusal}; compose transform libraries through one aggregate native host`,
        });
    });
  ledger.throwIfFailed("plugins that share a pass");
}
