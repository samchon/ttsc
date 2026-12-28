import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DiscoveryManifestProjection } from "ttsc/internal/compiler-input";

import type { MetroCacheStore } from "../../../../../packages/metro/src/core/MetroCacheStore";
import { wrapCacheStores } from "../../../../../packages/metro/src/core/cacheStores";
import {
  WORKER_TRANSFORM_EVIDENCE_KEY,
  buildTransformEvidence,
} from "../../../../../packages/metro/src/core/transformEvidence";
import { captureWatchInputBaseline } from "../../../../../packages/unplugin/src/api";
import { TestProject } from "../../../../utils/src/TestProject";
import { FactPackFixture } from "../../internal/FactPackFixture";

/**
 * Verifies a stored result outlives an edit of a package manifest that changes
 * no member its generation read.
 *
 * Plugin discovery reads a few members, and a generation in memory knows which.
 * The stored evidence held only the bytes, so an edit of `scripts` transformed
 * every module of the project again (samchon/ttsc#3938).
 *
 * 1. Store one result whose evidence has the projection of the manifest, and one
 *    without it.
 * 2. Edit a member nobody reads, then one that plugin discovery reads, and remove
 *    the manifest. Restore it after each.
 *
 * @evidence contracts/testing.md#behavioral-verification The real stores encode, pack and validate each result over a real manifest.
 * @evidence contracts/testing.md#independent-expectations Plugin discovery installs packages from `devDependencies` and reads no `scripts`, so the results that hit are literals.
 * @evidence contracts/testing.md#distinguishing-cases A read and an unread member, an absent file, and the same edit without a projection.
 * @evidence contracts/testing.md#execution-ownership One in-process unit owns its manifest and memory store. No compiler or Metro process starts.
 */
export async function test_evidence_cache_follows_only_the_read_members_of_a_manifest(): Promise<void> {
  const root = fs.realpathSync.native(TestProject.tmpdir("metro-manifest-"));
  const file = path.join(root, "package.json");
  const manifest = { name: "app", scripts: { build: "a" } };
  const original = JSON.stringify(manifest);
  fs.writeFileSync(file, original);
  const recorded = captureWatchInputBaseline(file);
  const projection = DiscoveryManifestProjection.of(fs.readFileSync(file));
  assert.ok(recorded !== undefined && projection !== undefined);

  const [store] = wrapCacheStores(
    [FactPackFixture.createMemoryStore()],
    root,
    undefined,
    undefined,
    {},
  ) as MetroCacheStore[];
  const results = { bytes: {}, members: { manifest: projection } };
  for (const [name, member] of Object.entries(results))
    await store!.set(Buffer.from(name), {
      [WORKER_TRANSFORM_EVIDENCE_KEY]: buildTransformEvidence(
        [
          {
            evidence: {
              identity: recorded.identity,
              missing: false,
              state: { codec: "host", hash: recorded.hostHash, ...member },
            },
            file,
          },
        ],
        undefined,
      ),
    });
  const hits = async (): Promise<string[]> => {
    const names: string[] = [];
    for (const name of Object.keys(results))
      if ((await store!.get(Buffer.from(name))) !== null) names.push(name);
    return names;
  };

  assert.deepEqual(await hits(), ["bytes", "members"]);
  for (const [name, change, expected] of [
    ["an unread member", { scripts: { build: "b" } }, ["members"]],
    ["a read member", { devDependencies: { "left-pad": "1.0.0" } }, []],
    ["no manifest", undefined, []],
  ] as const) {
    if (change === undefined) fs.rmSync(file);
    else fs.writeFileSync(file, JSON.stringify({ ...manifest, ...change }));
    assert.deepEqual(await hits(), expected, name);
    fs.writeFileSync(file, original);
    assert.deepEqual(await hits(), ["bytes", "members"], `${name}, restored`);
  }
}
