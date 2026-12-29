import assert from "node:assert/strict";
import fs from "node:fs";

import { claimSharedCompile } from "../../../../../packages/unplugin/src/core/transform/session/claimSharedCompile";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createSharedCompileStore } from "../../internal/shared-compile/createSharedCompileStore";

/**
 * Verifies a store offers no older result when a manifest cannot be replaced,
 * removes manifests that are damaged, and gives no claim if it is a file.
 *
 * Windows refuses to replace a manifest that another worker reads. The older
 * manifest under the same name would then answer for the newer compile.
 *
 * 1. Refuse the rename of a manifest once, then twice.
 * 2. Damage nine manifests in one way each, and publish another state.
 * 3. Claim from a store that is a file.
 *
 * @evidence contracts/testing.md#behavioral-verification Real claims publish into real files. The supplied rename fails as the system would, and the manifests are read from the disk.
 * @evidence contracts/testing.md#independent-expectations Each publication names its publisher by a literal. Each damage breaks one rule of the format that the test spells out.
 * @evidence contracts/testing.md#distinguishing-cases One against two refusals, nine damages against a usable manifest, and a folder against a file.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over temporary stores. The refused operation is supplied, so every system runs every row.
 */
export async function test_shared_compile_store_survives_refused_operations(): Promise<void> {
  const identity = "a".repeat(32);
  const state = "b".repeat(32);
  const texts = { "main.ts": "export const value = 1;\n" };
  const publisherOf = (file: string): string =>
    JSON.parse(fs.readFileSync(file, "utf8")).scratchDirectory;
  const ledger = new TestFailureLedger();
  for (const [label, times, expected] of [
    ["one refusal", 1, "/second"],
    ["two refusals", 2, undefined],
  ] as const)
    await ledger.rowAsync(label, async () => {
      const store = createSharedCompileStore();
      const manifest = store.manifest(identity, state);
      await store.publish(identity, state, store.publication(texts, "/first"));
      let refusals = 0;
      await store.publish(
        identity,
        state,
        store.publication(texts, "/second"),
        {
          io: {
            ...fs.promises,
            rename: async (from, to) => {
              if (to === manifest && refusals < times) {
                refusals++;
                throw Object.assign(new Error("EPERM"), { code: "EPERM" });
              }
              await fs.promises.rename(from, to);
            },
          },
        },
      );
      assert.equal(refusals, times);
      assert.equal(
        fs.existsSync(manifest) ? publisherOf(manifest) : undefined,
        expected,
        "nothing older is offered",
      );
      assert.deepEqual(
        fs
          .readdirSync(store.directory)
          .filter((name) => /\.lock|\.tmp$/.test(name)),
        [],
        "neither a lock nor a half file remains",
      );
    });
  await ledger.rowAsync("damaged manifests", async () => {
    const store = createSharedCompileStore();
    const manifest = store.manifest(identity, state);
    await store.publish(identity, state, store.publication(texts, "/usable"));
    const usable = JSON.parse(fs.readFileSync(manifest, "utf8"));
    const damages = {
      "half a document": "{",
      "no object": "null",
      "a list": "[]",
      "another format": JSON.stringify({ ...usable, format: 1 }),
      "a format with plain values": JSON.stringify({ ...usable, format: 2 }),
      "no result": JSON.stringify({ ...usable, result: null }),
      "a list of texts": JSON.stringify({
        ...usable,
        result: { typescript: [] },
      }),
      "a path for a text": JSON.stringify({
        ...usable,
        result: { typescript: { a: "../a" } },
      }),
      "no key for a map": JSON.stringify({
        ...usable,
        result: { sourceMaps: { a: "x" } },
      }),
    };
    const files = Object.entries(damages).map(([label, text], index) => {
      const file = store.manifest(String(index).repeat(32), state);
      fs.writeFileSync(file, text);
      return { file, label };
    });
    await store.publish(identity, "c".repeat(32));
    assert.deepEqual(
      files.filter(({ file }) => fs.existsSync(file)).map((left) => left.label),
      [],
    );
    assert.equal(publisherOf(manifest), "/usable", "a usable one stays");
  });
  await ledger.rowAsync("a store that is a file", async () => {
    const store = createSharedCompileStore();
    await store.publish(identity, state);
    assert.equal(
      await claimSharedCompile(
        store.manifest(identity, state),
        identity,
        state,
        { adopt: true, environment: {} },
      ),
      undefined,
      "the worker compiles for itself",
    );
  });
  ledger.throwIfFailed("a store whose operations are refused");
}
