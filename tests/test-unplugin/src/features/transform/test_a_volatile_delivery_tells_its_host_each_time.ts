import assert from "node:assert/strict";

import type { TtscTransformHooks } from "../../../../../packages/unplugin/src/core/transform/watch/TtscTransformHooks";
import { notifyVolatileDelivery } from "../../../../../packages/unplugin/src/core/transform/watch/notifyVolatileDelivery";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createCachedDeliveryUnitFixture } from "../../internal/transform-project-cache/createCachedDeliveryUnitFixture";

/**
 * Verifies every delivery of a volatile module tells the host not to keep it,
 * and a delivery of any other module says nothing.
 *
 * A host that keeps a volatile result serves an old value for ever. One that is
 * told without a reason transforms the module on every request.
 *
 * 1. Deliver a volatile and an ordinary module twice.
 * 2. Deliver from a generation that needs a workspace replay, to a host that
 *    treats this as volatile and to one that does not.
 * 3. Deliver without hooks and without the callback, then let the callback throw.
 *
 * @evidence contracts/testing.md#behavioral-verification notifyVolatileDelivery runs over an authored generation, and the calls of the host are counted.
 * @evidence contracts/testing.md#independent-expectations The authored list names the volatile module. A host caches each answer by itself, so each delivery needs its own word.
 * @evidence contracts/testing.md#distinguishing-cases A volatile module against an ordinary one, a host with the workspace choice against one without, and absent hooks against an absent callback.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. No compiler runs.
 */
export function test_a_volatile_delivery_tells_its_host_each_time(): void {
  const ledger = new TestFailureLedger();
  const scene = (
    generation: { volatile: boolean; workspace: boolean },
    run: (deliver: (hooks: TtscTransformHooks | undefined) => void) => void,
  ): void => {
    const fixture = createCachedDeliveryUnitFixture();
    try {
      const cached = {
        ...fixture.good,
        result: {
          ...fixture.good.result,
          volatile: generation.volatile ? ["src/main.ts"] : [],
          ...(generation.workspace
            ? { workspaceReplayRequired: true as const }
            : {}),
        },
      };
      run((hooks) => notifyVolatileDelivery(hooks, cached, fixture.file));
      assert.deepEqual(
        cached.result.volatile,
        generation.volatile ? ["src/main.ts"] : [],
        "a delivery leaves the declared list as it was",
      );
    } finally {
      fixture.dispose();
    }
  };
  for (const [name, generation, choice, told] of [
    ["a volatile module", { volatile: true, workspace: false }, {}, 1],
    ["an ordinary module", { volatile: false, workspace: false }, {}, 0],
    [
      "a workspace replay the host treats as volatile",
      { volatile: false, workspace: true },
      { workspaceReplayUsesVolatility: true },
      1,
    ],
    [
      "a workspace replay the host proves itself",
      { volatile: false, workspace: true },
      {},
      0,
    ],
  ] as const)
    ledger.row(name, () =>
      scene(generation, (deliver) => {
        const receivers: unknown[] = [];
        const hooks: TtscTransformHooks = {
          ...choice,
          markVolatile: function (this: unknown): void {
            receivers.push(this);
          },
        };
        deliver(hooks);
        assert.equal(receivers.length, told);
        deliver(hooks);
        assert.equal(receivers.length, 2 * told, "each delivery says it");
        assert.ok(receivers.every((receiver) => receiver === hooks));
      }),
    );
  for (const [name, hooks] of [
    ["a host without hooks", undefined],
    ["a host without the callback", {}],
  ] as const)
    ledger.row(name, () =>
      scene({ volatile: true, workspace: false }, (deliver) => deliver(hooks)),
    );
  ledger.row("a callback that throws", () =>
    scene({ volatile: true, workspace: false }, (deliver) => {
      const failure = new Error("the host refused");
      assert.throws(
        () =>
          deliver({
            markVolatile: () => {
              throw failure;
            },
          }),
        (error) => error === failure,
        "the delivery fails with the error of its host",
      );
    }),
  );
  ledger.throwIfFailed("the word about a volatile delivery");
}
