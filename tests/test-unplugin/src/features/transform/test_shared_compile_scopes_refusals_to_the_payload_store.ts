import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TtscSharedPayloadError } from "../../../../../packages/unplugin/src/core/transform/errors/TtscSharedPayloadError";
import { claimSharedCompile } from "../../../../../packages/unplugin/src/core/transform/session/claimSharedCompile";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a failed lazy read belongs to one store (#3488).
 *
 * 1. Publish identical manifests in two stores and lose a module in one.
 * 2. Restore the bytes and republish in each store separately.
 * 3. Replace one of two copies and then retire the last refused manifest.
 * 4. Let a peer restore the old result and check that it can be adopted.
 *
 * @evidence contracts/testing.md#behavioral-verification The test reads an adopted module after removal and observes actual claims following repair and pruning.
 * @evidence contracts/testing.md#independent-expectations Separate directories have independent payloads. Only repair in the affected store or retirement of the manifest ends its refusal.
 * @evidence contracts/testing.md#distinguishing-cases Equal bytes distinguish a global refusal from a store refusal. Restoring a payload alone leaves the refusal intact. One remaining manifest keeps it through a prune.
 * @evidence contracts/testing.md#execution-ownership One exported unit uses two temporary directories and the production claim and publication APIs. The test owns the peer's manifest write.
 */
export async function test_shared_compile_scopes_refusals_to_the_payload_store(): Promise<void> {
  const first = TestProject.tmpdir("ttsc-refused-");
  const other = TestProject.tmpdir("ttsc-healthy-");
  const identity = "a".repeat(32);
  const state = "b".repeat(64);
  const name = `${identity}-${state}.json`;
  const manifest = path.join(first, name);
  const publish = async (store: string, scratch = "same") => {
    const claim = await claimSharedCompile(store, identity, state, {
      adopt: false,
    });
    assert.ok(claim?.kind === "compile");
    try {
      await claim.publish({
        externalInputHashes: {},
        externalInputRealpaths: {},
        result: { type: "success", typescript: { "main.ts": "export {};" } },
        scratchDirectory: path.resolve(scratch),
      });
    } finally {
      claim.release();
    }
  };
  const read = async (store: string, selected = state) => {
    const claim = await claimSharedCompile(store, identity, selected, {
      adopt: true,
      environment: {},
    });
    if (claim?.kind === "compile") claim.release();
    return claim;
  };
  await publish(first);
  await publish(other);
  const saved = fs.readFileSync(manifest);
  assert.deepEqual(fs.readFileSync(path.join(other, name)), saved);
  const directory = path.join(first, "payloads");
  const payload = path.join(directory, fs.readdirSync(directory)[0]!);
  const refuse = async () => {
    const reader = await read(first);
    assert.ok(reader?.kind === "adopt");
    const result = reader.publication.result;
    assert.ok(result.type === "success");
    fs.unlinkSync(payload);
    assert.throws(() => result.typescript["main.ts"], TtscSharedPayloadError);
    fs.writeFileSync(payload, "export {};");
  };
  await refuse();
  const healthy = await read(other);
  await publish(other);
  const damaged = await read(first);
  assert.deepEqual(
    [healthy?.kind, damaged?.kind],
    ["adopt", "compile"],
    "another store shared the refusal or its repair",
  );
  await publish(first);
  await refuse();
  const sibling = "c".repeat(64);
  const copy = path.join(first, `${identity}-${sibling}.json`);
  fs.copyFileSync(manifest, copy);
  await publish(first, "replacement");
  assert.notDeepEqual(fs.readFileSync(manifest), saved);
  assert.equal((await read(first, sibling))?.kind, "compile");
  fs.unlinkSync(copy);
  await publish(first, "next");
  fs.writeFileSync(manifest, saved);
  assert.equal((await read(first))?.kind, "adopt", "obsolete refusal");
}
