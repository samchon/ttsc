import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import { TransformOutputSpill } from "../../../../../packages/unplugin/src/core/transform/cache/TransformOutputSpill";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { disposeCachedTransform } from "../../../../../packages/unplugin/src/core/transform/cache/disposeCachedTransform";
import { selectTransformedSource } from "../../../../../packages/unplugin/src/core/transform/envelope/selectTransformedSource";
import { SharedCompilePayloads } from "../../../../../packages/unplugin/src/core/transform/session/SharedCompilePayloads";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies spilling a generation leaves modules already owned by the shared
 * compile store readable through their own lazy getters.
 *
 * A resident join on top of an adopted generation can mix large in-memory
 * outputs with unchanged modules backed by `SharedCompilePayloads`. Spilling
 * skips the shared-store keys, so reading them must fall back to their lazy
 * store instead of failing as a missing spilled module.
 *
 * 1. Write one module and its map to a shared payload store, and pair its lazy
 *    getters with a large in-memory module in one successful result.
 * 2. Spill the generation and deliver both modules through
 *    `selectTransformedSource`, requiring exact text and map parity.
 * 3. Dispose the generation and verify the spilled module now fails while the
 *    shared-store module remains readable.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises `SharedCompilePayloads.write`, `SharedCompilePayloads.lazy`, `TransformOutputSpill.retain`, `selectTransformedSource`, and `disposeCachedTransform` together on one generation.
 * @evidence contracts/testing.md#independent-expectations Authored module texts and source map fix the delivered output independently of spill indexing.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts a shared-store lazy key against an own spilled key before and after generation disposal, confirming spill ownership is per key rather than per generation.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit over temporary directories owned by `TestProject`; starts no compiler or process.
 */
export async function test_spilled_generation_keeps_shared_store_modules_readable(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-spill-shared-");
  const store = TestProject.tmpdir("ttsc-spill-store-");
  const tsconfig = path.join(root, "tsconfig.json");
  const sharedName = "shared.ts";
  const largeName = "large.ts";
  fs.mkdirSync(path.join(root, "node_modules"));
  fs.writeFileSync(tsconfig, "{}");
  fs.writeFileSync(path.join(root, sharedName), "");
  fs.writeFileSync(path.join(root, largeName), "");

  const sharedCode = "export const shared = 42;\n";
  const sharedMap = {
    version: 3 as const,
    sources: [path.join(root, sharedName)],
    names: [],
    mappings: "AAAA",
  };
  const written = await SharedCompilePayloads.write(
    store,
    {
      type: "success",
      typescript: { [sharedName]: sharedCode },
      sourceMaps: { [sharedName]: sharedMap },
    },
    fs.promises,
  );
  await written.confirm();

  const lazyTypescript = SharedCompilePayloads.lazy(
    store,
    written.typescript,
    (text) => text,
    () => undefined,
  );
  const lazyMaps = SharedCompilePayloads.lazy(
    store,
    written.sourceMaps!,
    (text) => JSON.parse(text) as typeof sharedMap,
    () => undefined,
  );
  const largeCode = "x".repeat(8 * 1024 * 1024);
  const typescript: Record<string, string> = {};
  Object.defineProperty(
    typescript,
    sharedName,
    Object.getOwnPropertyDescriptor(lazyTypescript, sharedName)!,
  );
  typescript[largeName] = largeCode;
  const sourceMaps: Record<string, typeof sharedMap> = {};
  Object.defineProperty(
    sourceMaps,
    sharedName,
    Object.getOwnPropertyDescriptor(lazyMaps, sharedName)!,
  );

  const result = {
    type: "success" as const,
    typescript,
    sourceMaps,
  };
  const cached: TtscCachedProjectTransform = {
    authority: GenerationAuthority.REUSABLE,
    inputHashes: {},
    membershipPolicy: readProjectMembershipPolicy(tsconfig),
    projectRoot: root,
    result,
    tsconfig,
  };
  const deliver = (name: string) =>
    selectTransformedSource({
      file: path.join(root, name),
      projectRoot: root,
      result,
      tsconfig,
    });
  try {
    await TransformOutputSpill.retain(cached, () => true);
    assert.equal(
      SharedCompilePayloads.owns(result.typescript, sharedName),
      true,
      "shared-store key must remain owned by SharedCompilePayloads",
    );
    assert.equal(
      typeof Object.getOwnPropertyDescriptor(result.typescript, largeName)?.get,
      "function",
      "large in-memory key must be spilled",
    );
    assert.deepEqual(deliver(sharedName), { code: sharedCode, map: sharedMap });
    assert.deepEqual(deliver(largeName), { code: largeCode });

    disposeCachedTransform(cached);
    assert.throws(() => deliver(largeName), /missing spilled module/);
    assert.deepEqual(deliver(sharedName), { code: sharedCode, map: sharedMap });
  } finally {
    disposeCachedTransform(cached);
  }
}
