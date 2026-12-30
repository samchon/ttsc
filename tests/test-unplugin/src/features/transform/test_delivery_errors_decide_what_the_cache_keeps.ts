import assert from "node:assert/strict";
import path from "node:path";

import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { replaysTerminalGeneration } from "../../../../../packages/unplugin/src/core/transform/cache/replaysTerminalGeneration";
import { deliverCachedTransform } from "../../../../../packages/unplugin/src/core/transform/deliverCachedTransform";
import { TtscPassVerdictError } from "../../../../../packages/unplugin/src/core/transform/errors/TtscPassVerdictError";
import { TtscSharedPayloadError } from "../../../../../packages/unplugin/src/core/transform/errors/TtscSharedPayloadError";
import { TtscTerminalGenerationError } from "../../../../../packages/unplugin/src/core/transform/errors/TtscTerminalGenerationError";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { SharedCompilePayloads } from "../../../../../packages/unplugin/src/core/transform/session/SharedCompilePayloads";
import { TestProject } from "../../../../utils/src/TestProject";
import { createCachedDeliveryUnitFixture } from "../../internal/transform-project-cache/createCachedDeliveryUnitFixture";

/**
 * Verifies a failed delivery keeps a generation only when another attempt could
 * not answer differently.
 *
 * A payload that a shared store lost says nothing about the program, and so the
 * generation has to go and no input may be watched for its repair. A verdict on
 * the program holds for its pass, whatever value the compiler threw.
 *
 * 1. Deliver a module whose shared payload is missing.
 * 2. Record the verdict of an exception that is no `Error`, and replay it in its
 *    own pass under another environment.
 * 3. Replay a terminal error that carries no evidence.
 *
 * @evidence contracts/testing.md#behavioral-verification The delivery runs against a real cache and an empty payload store, and the replay decision reads the errors themselves.
 * @evidence contracts/testing.md#independent-expectations The store is empty by construction, and an exception reports no environment that a later one could contradict.
 * @evidence contracts/testing.md#distinguishing-cases A lost payload evicts without a watch, a pass verdict replays only in its pass, and an unknown terminal error never replays.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a settled generation. No compiler or host runs.
 */
export function test_delivery_errors_decide_what_the_cache_keeps(): void {
  const fixture = createCachedDeliveryUnitFixture();
  try {
    let refused = 0;
    const cached: TtscCachedProjectTransform = {
      ...fixture.good,
      result: {
        type: "success",
        typescript: SharedCompilePayloads.lazy(
          TestProject.tmpdir("ttsc-delivery-errors-store-"),
          { "src/main.ts": "0".repeat(64) },
          (text) => text,
          () => void refused++,
        ),
      },
    };
    const generation = Promise.resolve(cached);
    fixture.cache.set(fixture.key, generation);
    const watched: string[] = [];
    assert.throws(
      () =>
        deliverCachedTransform({
          cache: fixture.cache,
          cached,
          generation,
          key: fixture.key,
          epoch: 1,
          file: fixture.file,
          source: fixture.source,
          hooks: { addWatchFile: (file) => void watched.push(file) },
          selection: {
            consulted: [],
            filesystem: DEFAULT_FILESYSTEM_OPERATIONS,
            tsconfig: cached.tsconfig,
          },
        }),
      (error) => error instanceof TtscSharedPayloadError,
    );
    assert.equal(refused, 1);
    assert.equal(fixture.cache.has(fixture.key), false);
    assert.deepEqual(watched, [], "no input can bring the payload back");
  } finally {
    fixture.dispose();
  }

  const props = {
    compilerEnvironment: { MODE: "production" },
    currentFile: path.resolve("main.ts"),
    currentSource: "",
    filesystem: DEFAULT_FILESYSTEM_OPERATIONS,
  };
  const verdict = new TtscPassVerdictError("the host stopped", 1, {
    type: "exception",
    error: "the host stopped",
  });
  assert.equal(verdict.name, "TtscPassVerdictError");
  assert.equal(verdict.message, "the host stopped");
  assert.equal(verdict.cause, "the host stopped");
  assert.equal(replaysTerminalGeneration(verdict, 1, props), true);
  assert.equal(replaysTerminalGeneration(verdict, 2, props), false);

  class BareTerminalError extends TtscTerminalGenerationError {}
  assert.equal(
    replaysTerminalGeneration(new BareTerminalError("bare"), 1, props),
    false,
  );
}
