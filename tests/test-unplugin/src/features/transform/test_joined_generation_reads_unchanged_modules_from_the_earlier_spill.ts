import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ResidentTransformLineage } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformLineage";
import { TransformOutputSpill } from "../../../../../packages/unplugin/src/core/transform/cache/TransformOutputSpill";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { disposeCachedTransform } from "../../../../../packages/unplugin/src/core/transform/cache/disposeCachedTransform";
import { selectTransformedSource } from "../../../../../packages/unplugin/src/core/transform/envelope/selectTransformedSource";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";

/**
 * Verifies a generation joined from a resident answer of differences keeps the
 * earlier generation's spilled modules on disk, and keeps their file open until
 * no generation reads from it.
 *
 * A resident host answers an edit with only the modules that changed, and the
 * compiler joins the rest from the earlier result by property descriptor
 * (samchon/ttsc#2162). A large earlier result holds its modules in a spill file
 * instead of memory (samchon/ttsc#2098). If the join read those modules back,
 * or the earlier generation's disposal closed the file, the next result would
 * either hold the whole project in memory again or fail to deliver.
 *
 * 1. Spill a large result, pin it as the predecessor, and dispose its generation,
 *    as eviction does before the next compile.
 * 2. Join a difference that changes one small module, retain the joined generation
 *    and release the pin; require the carried module to be read from the
 *    earlier file and the small changed module to stay in memory.
 * 3. Dispose the joined generation and require the file to close.
 * 4. Collect the previous cache and envelope, then release the last reader.
 *
 * @evidence contracts/testing.md#behavioral-verification The real join, spill retain, pin, module selector and disposer run; delivery reads the carried module's bytes.
 * @evidence contracts/testing.md#independent-expectations The authored large and small texts fix the delivered code.
 * @evidence contracts/testing.md#distinguishing-cases The carried module reads from the earlier file after its owner was disposed, the changed module is not spilled because carried text does not count toward the threshold, and the file closes only after the last reader.
 * @evidence contracts/testing.md#execution-ownership A child with explicit collection checks reachability and release of a discarded cache pin. Both fixtures use private storage.
 */
export async function test_joined_generation_reads_unchanged_modules_from_the_earlier_spill(): Promise<void> {
  const actor = spawnSync(
    process.execPath,
    [
      "--expose-gc",
      "--import",
      new URL("../../../../../config/register-unit-loader.mjs", import.meta.url)
        .href,
      fileURLToPath(
        new URL("../../internal/retired-spill-actor.ts", import.meta.url),
      ),
    ],
    {
      encoding: "utf8",
      windowsHide: true,
      env: { ...process.env, NODE_OPTIONS: undefined },
    },
  );
  assert.ifError(actor.error);
  assert.equal(actor.status, 0, actor.stdout + actor.stderr);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-spill-join-"));
  const installation = path.join(root, "node_modules");
  const temp = path.join(installation, ".cache", "ttsc", "temp");
  const tsconfig = path.join(root, "tsconfig.json");
  fs.mkdirSync(installation);
  fs.writeFileSync(tsconfig, "{}");
  for (const name of ["large.ts", "small.ts"])
    fs.writeFileSync(path.join(root, name), "");
  const large = "a".repeat(8 * 1024 * 1024);
  const generation = (
    result: TtscCachedProjectTransform["result"],
  ): TtscCachedProjectTransform => ({
    inputHashes: {},
    membershipPolicy: readProjectMembershipPolicy(tsconfig),
    projectRoot: root,
    projectSnapshotComplete: true,
    result,
    tsconfig,
  });
  const first = {
    type: "success" as const,
    typescript: { "large.ts": large, "small.ts": "small1" },
  };
  const earlier = generation(first);
  let joinedGeneration: TtscCachedProjectTransform | undefined;
  try {
    await TransformOutputSpill.retain(earlier, () => true);
    assert.equal(
      typeof Object.getOwnPropertyDescriptor(first.typescript, "large.ts")?.get,
      "function",
    );
    const unpin = TransformOutputSpill.pin(first);
    disposeCachedTransform(earlier);
    assert.equal(TransformOutputSpill.read(first, "large.ts")?.code, large);

    const joined = ResidentTransformLineage.join(
      { typescript: { "small.ts": "small2" }, delta: { base: "g1" } },
      ResidentTransformLineage.hold("g1", first),
    );
    const second = { type: "success" as const, ...joined };
    TransformOutputSpill.adopt(second);
    joinedGeneration = generation(second);
    await TransformOutputSpill.retain(joinedGeneration, () => true);
    unpin();
    const deliver = (file: string) =>
      selectTransformedSource({
        file: path.join(root, file),
        projectRoot: root,
        result: second,
        tsconfig,
      });
    assert.deepEqual(deliver("large.ts"), { code: large });
    assert.deepEqual(deliver("small.ts"), { code: "small2" });
    assert.equal(
      Object.getOwnPropertyDescriptor(second.typescript, "small.ts")?.value,
      "small2",
    );

    disposeCachedTransform(joinedGeneration);
    assert.throws(() => deliver("large.ts"), /missing spilled module/);
    assert.deepEqual(fs.readdirSync(temp), []);
  } finally {
    disposeCachedTransform(earlier);
    if (joinedGeneration !== undefined)
      disposeCachedTransform(joinedGeneration);
    fs.rmSync(root, { recursive: true, force: true });
  }
}
