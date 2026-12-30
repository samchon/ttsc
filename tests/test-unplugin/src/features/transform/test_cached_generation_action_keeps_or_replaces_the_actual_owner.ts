import assert from "node:assert/strict";
import fs from "node:fs";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import { selectCachedGenerationAction } from "../../../../../packages/unplugin/src/core/transform/cache/selectCachedGenerationAction";
import { walkProjectInputs } from "../../../../../packages/unplugin/src/core/transform/project/walkProjectInputs";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createCachedDeliveryUnitFixture } from "../../internal/transform-project-cache/createCachedDeliveryUnitFixture";

/**
 * Verifies cached delivery serves, retries a replacement or requests capture.
 *
 * The production caller awaits the current Promise and settles notifications
 * before this decision. Valid output stays, volatile or mismatching output is
 * evicted, and identity-guarded eviction must not delete a sibling's Promise.
 *
 * 1. Supply a literal settled-pass generation with independent source hashes.
 * 2. Assert valid serving keeps the exact Promise, while volatility captures.
 * 3. Change actual disk bytes and assert stale proof captures without a sibling.
 * 4. Assert stale-proof eviction keeps an installed sibling and retries.
 *
 * @evidence contracts/testing.md#behavioral-verification Production selectCachedGenerationAction directly used by transformTtsc returns serve/retry/capture and applies identity-guarded eviction; exact cache Promise assertions distinguish losing current or sibling state.
 * @evidence contracts/testing.md#independent-expectations Literal actions, exact Promise identities and independently SHA-256-hashed source specify the oracle. Actual changed file bytes establish mismatch; no native producer or compiler response is substituted.
 * @evidence contracts/testing.md#distinguishing-cases An unchanged snapshot can enter a new pass. Workspace replay serves in its original pass or if an unregistered caller joined the pending capture, while later unregistered calls and the next pass require a new capture. Declared volatility, changed source, replacement ownership and incomplete proof cover the other decisions.
 * @evidence contracts/testing.md#execution-ownership Unit test: one synchronous function runs selectCachedGenerationAction, the function transformTtsc calls to choose serve, retry or capture, once per variant over a temporary config and source file and a handwritten cached generation. A native producer or compiler is never run, so how a real generation is captured is not covered here.
 */
export function test_cached_generation_action_keeps_or_replaces_the_actual_owner(): void {
  const ledger = new TestFailureLedger();
  for (const variant of [
    "valid",
    "next-pass",
    "workspace-same-pass",
    "workspace-next-pass",
    "workspace-unregistered",
    "workspace-joined-capture",
    "volatile",
    "changed",
    "replaced",
    "incomplete",
    "fresh-only",
    "no-pass",
  ] as const) {
    const fixture = createCachedDeliveryUnitFixture();
    const { cache, key, good, file, source } = fixture;
    const generation = Promise.resolve(good);
    cache.set(key, generation);
    const replacement = Promise.resolve({ ...good });
    try {
      let delivered = source;
      const nextPass =
        variant === "next-pass" || variant === "workspace-next-pass";
      const unregistered =
        variant === "workspace-unregistered" ||
        variant === "workspace-joined-capture";
      if (nextPass || unregistered) {
        good.projectDirectories = walkProjectInputs(
          good.projectRoot,
          undefined,
          good.membershipPolicy,
        ).directories;
        good.hostInputValidation = {
          covered: new Set(),
          entries: new Map(),
          missing: new Map(),
          trees: new Map(),
        };
      }
      if (
        variant === "workspace-same-pass" ||
        variant === "workspace-next-pass" ||
        unregistered
      )
        good.result.workspaceReplayRequired = true;
      if (unregistered) delete good.deliveryEpoch;
      if (variant === "incomplete")
        good.authority = GenerationAuthority.INCOMPLETE;
      if (variant === "fresh-only")
        good.authority = GenerationAuthority.FRESH_SINGLE;
      if (variant === "volatile") good.result.volatile = ["src/main.ts"];
      if (variant === "changed" || variant === "replaced") {
        delivered = "export const changed = 2;\n";
        fs.writeFileSync(file, delivered, "utf8");
      }
      if (variant === "replaced") cache.set(key, replacement);
      const action = selectCachedGenerationAction({
        environment: {},
        cache,
        cached: good,
        epoch:
          variant === "no-pass" || unregistered ? undefined : nextPass ? 2 : 1,
        joinedCapture: variant === "workspace-joined-capture",
        file,
        generation,
        key,
        source: delivered,
      });
      if (
        variant === "valid" ||
        variant === "next-pass" ||
        variant === "workspace-same-pass" ||
        variant === "workspace-joined-capture"
      ) {
        assert.equal(action, "serve");
        assert.equal(cache.get(key), generation);
      } else if (variant === "replaced") {
        assert.equal(action, "retry");
        assert.equal(cache.get(key), replacement);
      } else {
        assert.equal(action, "capture");
        assert.equal(cache.size, 0);
      }
    } catch (error) {
      ledger.add(new Error(variant, { cause: error }));
    } finally {
      fixture.dispose();
    }
  }
  ledger.throwIfFailed("the action for a cached generation");
}
