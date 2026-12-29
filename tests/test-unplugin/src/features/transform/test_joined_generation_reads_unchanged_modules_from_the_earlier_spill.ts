import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { ResidentTransformLineage } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformLineage";
import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import { TransformOutputSpill } from "../../../../../packages/unplugin/src/core/transform/cache/TransformOutputSpill";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { TtscTransformPredecessors } from "../../../../../packages/unplugin/src/core/transform/cache/TtscTransformPredecessors";
import { disposeCachedTransform } from "../../../../../packages/unplugin/src/core/transform/cache/disposeCachedTransform";
import { selectTransformedSource } from "../../../../../packages/unplugin/src/core/transform/envelope/selectTransformedSource";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestProject } from "../../../../utils/src/TestProject";
import { referencePath } from "../../../../utils/src/internal/referencePath";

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
 * 4. Require that neither the joined result nor the records of an abandoned cache
 *    reach the earlier generation. Report it and its pin as collected, then
 *    release the last reader.
 *
 * @evidence contracts/testing.md#behavioral-verification The real join, spill retain, pin, module selector and disposer run; delivery reads the carried module's bytes.
 * @evidence contracts/testing.md#independent-expectations The authored large and small texts fix the delivered code.
 * @evidence contracts/testing.md#distinguishing-cases The carried module reads from the earlier file after its owner was disposed, the changed module is not spilled because carried text does not count toward the threshold, and the file closes only after the last reader.
 * @evidence contracts/testing.md#execution-ownership Unit layer in one process. The case reports each collected owner itself, as the engine would, and waits for no collection. Both fixtures use private storage.
 */
export async function test_joined_generation_reads_unchanged_modules_from_the_earlier_spill(): Promise<void> {
  await assertJoinedResultReleasesItsPredecessor();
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
    authority: GenerationAuthority.REUSABLE,
    inputHashes: {},
    membershipPolicy: readProjectMembershipPolicy(tsconfig),
    projectRoot: root,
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

/**
 * Join a result over a predecessor whose cache is dropped without a reset.
 * Require that nothing alive reaches the predecessor, that its module stays
 * readable once it and its pin are reported, and that the file closes with the
 * joined result.
 */
async function assertJoinedResultReleasesItsPredecessor(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-spill-owner-");
  const tsconfig = path.join(root, "tsconfig.json");
  fs.writeFileSync(tsconfig, "{}");
  const map = {
    version: 3 as const,
    sources: ["a.ts"],
    names: [],
    mappings: "AAAA",
  };
  const size = 8 * 1024 * 1024;
  const generation = (
    result: TtscCachedProjectTransform["result"],
  ): TtscCachedProjectTransform => ({
    authority: GenerationAuthority.REUSABLE,
    inputHashes: {},
    membershipPolicy: readProjectMembershipPolicy(tsconfig),
    projectRoot: root,
    result,
    tsconfig,
  });
  // The engine's part: which owners it was asked to tell of, and what to run.
  const watched = new Map<WeakKey, { owner: WeakKey; end: () => void }>();
  const abandonments = {
    register: (owner: WeakKey, end: () => void, token?: WeakKey) =>
      void watched.set(token!, { owner, end }),
    unregister: (token: WeakKey) => watched.delete(token),
  };
  const first = {
    type: "success" as const,
    typescript: { "a.ts": "x".repeat(size), "b.ts": "old" },
    sourceMaps: { "a.ts": map },
  };
  TransformOutputSpill.adopt(first, abandonments);
  await TransformOutputSpill.retain(generation(first), () => true);
  assert.ok(Object.getOwnPropertyDescriptor(first.typescript, "a.ts")?.get);
  const unpin = TransformOutputSpill.pin(first, abandonments);
  unpin();
  unpin();
  // The pin of a cache that disappears without a reset.
  const abandoned = TransformOutputSpill.pin(first, abandonments);
  const next = {
    type: "success" as const,
    ...ResidentTransformLineage.join<ResidentTransformLineage.IAnswer>(
      { typescript: { "b.ts": "new" }, delta: { base: "1" } },
      ResidentTransformLineage.hold("1", first),
    ),
  };
  const owners = [...watched.values()];
  // No function captures either owner, or the case itself would hold them.
  assert.equal(owners.length, 2);
  assert.ok(owners[0]!.owner === first && owners[1]!.owner === abandoned);
  TransformOutputSpill.adopt(next, abandonments);

  assert.equal(
    referencePath(
      [next, TransformOutputSpill.pin, ...owners.map(({ end }) => end)],
      [first, abandoned],
    ),
    undefined,
    "something alive retained the previous result",
  );
  const unspilled = generation({ type: "success", typescript: {} });
  const cache = new Map();
  TtscTransformPredecessors.record(cache, "project", unspilled);
  assert.equal(
    referencePath([TtscTransformPredecessors.record], [unspilled]),
    undefined,
    "the records retained the generation of a dropped cache",
  );
  assert.ok(
    referencePath([TtscTransformPredecessors.record, cache], [unspilled]),
    "the record of a cache in use was not found",
  );
  // A getter created beside the result reached it before #2192.
  assert.ok(
    referencePath([lazyReadOfItsResult(first)], [first]),
    "the getter of the original defect was not found",
  );

  for (const { end } of owners) end();
  assert.equal(next.typescript["a.ts"]!.length, size);
  assert.deepEqual(next.sourceMaps?.["a.ts"], map);
  TransformOutputSpill.release(next);
  assert.throws(() => next.typescript["a.ts"], /missing spilled module/);
}

/** A lazy read that shares its scope with a callback over the whole result. */
function lazyReadOfItsResult(result: object): () => undefined {
  const other = (): unknown => result;
  other();
  return () => undefined;
}
