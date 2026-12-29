import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import { TransformOutputSpill } from "../../../../../packages/unplugin/src/core/transform/cache/TransformOutputSpill";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { disposeCachedTransform } from "../../../../../packages/unplugin/src/core/transform/cache/disposeCachedTransform";
import { selectTransformedSource } from "../../../../../packages/unplugin/src/core/transform/envelope/selectTransformedSource";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { abandonTempDirectory } from "../../../../utils/src/abandonTempDirectory";

/**
 * Verifies cached outputs can leave RAM without changing module delivery.
 *
 * 1. Cancel a spill after its first write, which also removes the folder a killed
 *    process left there, then spill the large result.
 * 2. Deliver an exact and an identity-matched module with their original maps.
 * 3. Dispose the generation and verify that a stale delivery cannot serve it.
 *
 * @evidence contracts/testing.md#behavioral-verification The cached payload is released, keys remain, and the real selector reads exact text and the matching map from both byte ranges. Repeat disposal closes the stale generation.
 * @evidence contracts/testing.md#distinguishing-cases Small and canceled generations keep their ordinary fields. A completed large result covers an empty code string, a multi-byte character, a lone surrogate and an absent map.
 * @evidence contracts/testing.md#independent-expectations Authored code and source-map values fix the expected bytes independently of the spill codec.
 * @evidence contracts/testing.md#execution-ownership The test owns a fresh fixture, invokes the generation spill, module selector and shared disposer, and starts no native compiler.
 */
export async function test_cached_generation_spills_large_outputs(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-spill-test-"));
  const installation = path.join(root, "node_modules");
  const cache = path.join(installation, ".cache", "ttsc", "temp");
  const tsconfig = path.join(root, "tsconfig.json");
  const relative = "module.ts";
  const absolute = path.join(root, "empty.ts");
  const file = path.join(root, relative);
  fs.mkdirSync(cache, { recursive: true });
  abandonTempDirectory("ttsc-transform-", cache);
  fs.writeFileSync(tsconfig, "{}");
  fs.writeFileSync(file, "");
  fs.writeFileSync(absolute, "");
  const map = {
    version: 3 as const,
    sources: ["original.ts"],
    names: [],
    mappings: "AAAA",
    sourcesContent: ["export const value = '안';"],
  };
  const result = {
    type: "success" as const,
    typescript: { [relative]: "small", [absolute]: "" },
    sourceMaps: { [relative]: map },
  };
  const cached: TtscCachedProjectTransform = {
    authority: GenerationAuthority.REUSABLE,
    inputHashes: {},
    membershipPolicy: readProjectMembershipPolicy(tsconfig),
    projectRoot: root,
    result,
    tsconfig,
  };
  const deliver = (file: string) =>
    selectTransformedSource({ file, projectRoot: root, result, tsconfig });
  try {
    await TransformOutputSpill.retain(cached, () => true);
    assert.equal(result.typescript[relative], "small");
    const large = "a".repeat(8 * 1024 * 1024) + "안\ud800";
    result.typescript[relative] = large;
    let ownerChecks = 0;
    await TransformOutputSpill.retain(cached, () => ++ownerChecks === 1);
    assert.deepEqual(deliver(file), { code: large, map });
    assert.deepEqual(fs.readdirSync(cache), []);
    await TransformOutputSpill.retain(cached, () => true);
    assert.deepEqual(Object.keys(result.typescript), [relative, absolute]);
    assert.ok(fs.statSync(cache).isDirectory());
    assert.equal(
      typeof Object.getOwnPropertyDescriptor(result.typescript, relative)?.get,
      "function",
    );
    assert.equal(result.typescript[relative], large);
    assert.deepEqual(result.sourceMaps[relative], map);
    assert.deepEqual(deliver(absolute), { code: "" });
    assert.deepEqual(deliver(file), { code: large, map });
    disposeCachedTransform(cached);
    assert.throws(() => deliver(file), /missing spilled module/);
    assert.deepEqual(fs.readdirSync(cache), []);
  } finally {
    disposeCachedTransform(cached);
    for (const directory of [
      cache,
      path.dirname(cache),
      path.dirname(path.dirname(cache)),
      installation,
    ])
      if (fs.existsSync(directory)) fs.rmdirSync(directory);
    for (const file of [absolute, path.join(root, relative), tsconfig])
      fs.unlinkSync(file);
    fs.rmdirSync(root);
  }
}
