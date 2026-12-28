import assert from "node:assert/strict";

import { TtscSharedPayloadError } from "../../../../../packages/unplugin/src/core/transform/errors/TtscSharedPayloadError";
import {
  type SharedCompileStoreLimits,
  claimSharedCompile,
} from "../../../../../packages/unplugin/src/core/transform/session/claimSharedCompile";
import type { createSharedCompileStore } from "./createSharedCompileStore";

/**
 * Workers that ask a store for a project, and compile what they cannot adopt.
 *
 * A worker reads every text of what it adopts, as a build does. When one was
 * altered it asks again, as the transform does.
 */
export function createCompileWorkers(
  store: ReturnType<typeof createSharedCompileStore>,
  limits?: SharedCompileStoreLimits,
) {
  let compiles = 0;
  const run = async (
    identity: string,
    state: string,
    typescript: Record<string, string>,
  ): Promise<Record<string, string>> => {
    const claim = await claimSharedCompile(store.directory, identity, state, {
      adopt: true,
      environment: {},
      limits,
      pause: () => new Promise((resolve) => setImmediate(resolve)),
    });
    assert.ok(claim, "the store can be used");
    if (claim.kind === "adopt") {
      assert.equal(claim.publication.programGeneration, "host-1");
      assert.ok(claim.publication.result.type === "success");
      try {
        return { ...claim.publication.result.typescript };
      } catch (error) {
        if (!(error instanceof TtscSharedPayloadError)) throw error;
        return run(identity, state, typescript);
      }
    }
    try {
      compiles++;
      await claim.publish({
        ...store.publication(typescript),
        programGeneration: "host-1",
      });
      return typescript;
    } finally {
      claim.release();
    }
  };
  return { compiles: (): number => compiles, run };
}
