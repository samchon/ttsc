import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { claimSharedCompile } from "../../../../../packages/unplugin/src/core/transform/session/claimSharedCompile";
import { ProcessOwner } from "../../../../../packages/unplugin/src/core/transform/utils/ProcessOwner";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that two copies of the store can read independently (#3363).
 *
 * 1. Publish a state and adopt it twice in separate module instances.
 * 2. Move the first copy to a new state with no history budget.
 * 3. Deliver the original module and map through the other copy.
 * 4. Move the second copy too and require reclamation on the next prune.
 *
 * @evidence contracts/testing.md#behavioral-verification Two module URLs give separate selection maps in one thread. Both call the production store on the same files.
 * @evidence contracts/testing.md#independent-expectations With zero history, only current selections can keep either authored payload. Earlier pruners find the publication before the last dot.
 * @evidence contracts/testing.md#distinguishing-cases A live copy protects both lazy reads. Repeated use replaces one marker, and a joint move releases both old payloads.
 * @evidence contracts/testing.md#execution-ownership This unit uses an in-process module load and one private store. No compiler or host runs.
 */
export async function test_shared_compile_isolates_module_markers(): Promise<void> {
  const url = new URL(
    "../../../../../packages/unplugin/src/core/transform/session/claimSharedCompile.ts",
    import.meta.url,
  );
  url.search = "?second";
  const second: typeof claimSharedCompile = (await import(url.href))
    .claimSharedCompile;
  assert.notEqual(second, claimSharedCompile);
  const store = TestProject.tmpdir("ttsc-module-use-");
  const identity = "a".repeat(48);
  const first = "b".repeat(32);
  const next = "c".repeat(32);
  const manifest = `${identity}-${first}`;
  const uses = path.join(store, "uses");
  const map = (state: string) => ({
    version: 3 as const,
    sources: [`${state}.ts`],
    names: [],
    mappings: "",
  });
  const publish = async (state: string): Promise<void> => {
    const claim = await claimSharedCompile(store, identity, state, {
      adopt: false,
      limits: { publications: 0, bytes: 0 },
    });
    assert.ok(claim?.kind === "compile");
    try {
      await claim.publish({
        scratchDirectory: store,
        externalInputHashes: {},
        externalInputRealpaths: {},
        result: {
          type: "success",
          typescript: { "main.ts": state },
          sourceMaps: { "main.ts": map(state) },
        },
      });
    } finally {
      claim.release();
    }
  };
  const adopt = async (load: typeof claimSharedCompile, state: string) => {
    const claim = await load(store, identity, state, {
      adopt: true,
      environment: {},
    });
    if (claim?.kind === "compile") claim.release();
    assert.ok(claim?.kind === "adopt");
    const result = claim.publication.result;
    assert.ok(result.type === "success");
    return result;
  };
  await publish(first);
  await adopt(claimSharedCompile, first);
  const delayed = await adopt(second, first);
  await publish(next);
  const file = path.join(store, manifest + ".json");
  assert.ok(
    fs.existsSync(file),
    "switching states evicted another module's lazy publication",
  );
  assert.equal(delayed.typescript["main.ts"], first);
  assert.deepEqual(delayed.sourceMaps?.["main.ts"], map(first));
  const markers = fs.readdirSync(uses);
  assert.equal(markers.length, 2);
  const reader = markers.find((name) => name.startsWith(manifest + "."));
  assert.ok(reader);
  assert.equal(reader.slice(0, reader.lastIndexOf(".")), manifest);
  assert.equal(reader.split("_").at(-1), ProcessOwner.name());

  await adopt(second, next);
  await publish(next);
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.readdirSync(uses).length, 2);
  assert.equal(fs.readdirSync(path.join(store, "payloads")).length, 2);
}
