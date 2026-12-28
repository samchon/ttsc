import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DiscoveryManifestProjection } from "ttsc/internal/compiler-input";

import { createInputObserver } from "../../../../../packages/unplugin/src/core/observer/createInputObserver";
import { captureWatchInputBaseline } from "../../../../../packages/unplugin/src/core/transform/watch/captureWatchInputBaseline";
import { TestProject } from "../../../../utils/src/TestProject";
import { observerWaves } from "../../internal/observerWaves";

/**
 * Verifies the input observer keeps the owners of a package manifest quiet
 * while the members that plugin discovery read stay the same.
 *
 * Every module of a project depends on its manifest. An edit of `scripts`
 * reloaded all of them, although the generation still held
 * (samchon/ttsc#3938).
 *
 * 1. Register an owner whose evidence has the projection of the manifest, and one
 *    whose evidence has only the bytes.
 * 2. Edit a member nobody reads twice, and assert only the owner without a
 *    projection is reloaded, once.
 * 3. Edit a member that plugin discovery reads, and assert the other owner is
 *    reloaded.
 *
 * @evidence contracts/testing.md#behavioral-verification The production observer compares a real manifest after each real edit and reports through its own callback.
 * @evidence contracts/testing.md#independent-expectations Plugin discovery installs packages from `devDependencies` and reads no `scripts`. The reported owners are literals.
 * @evidence contracts/testing.md#distinguishing-cases The same edit with and without a projection, a second edit after one that held, and an edit of a member that is read.
 * @evidence contracts/testing.md#execution-ownership One in-process unit drives the events by hand and disposes its observer. No native watcher or process starts.
 */
export async function test_input_observer_follows_only_the_read_members_of_a_manifest(): Promise<void> {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-input-observer-manifest-"),
  );
  const file = path.join(root, "package.json");
  const manifest = { name: "app", scripts: { build: "a" } };
  fs.writeFileSync(file, JSON.stringify(manifest));
  const recorded = captureWatchInputBaseline(file);
  const projection = DiscoveryManifestProjection.of(fs.readFileSync(file));
  assert.ok(recorded !== undefined && projection !== undefined);
  const owners = {
    bytes: path.join(root, "owners", "bytes"),
    members: path.join(root, "owners", "members"),
  };

  const reloaded: string[][] = [];
  let emit: ((eventType: string, file: string | null) => void) | undefined;
  const observer = createInputObserver(
    ({ reload }) => reloaded.push([...reload].sort()),
    {
      poll: () => ({ close: () => undefined }),
      watch: (_scope, listener) => {
        emit = listener;
        return { close: () => undefined };
      },
    },
  );
  const edit = async (change: object): Promise<string[][]> => {
    fs.writeFileSync(file, JSON.stringify({ ...manifest, ...change }));
    emit?.("change", file);
    await observerWaves();
    return reloaded.splice(0);
  };
  try {
    observer.open(root, false);
    for (const [owner, member] of [
      [owners.bytes, {}],
      [owners.members, { manifest: projection }],
    ] as const)
      observer.replace(owner, [
        {
          evidence: {
            identity: recorded.identity,
            missing: false,
            state: { codec: "host", hash: recorded.hostHash, ...member },
          },
          file,
        },
      ]);
    await observerWaves();
    assert.deepEqual(reloaded.splice(0), [], "an unchanged manifest is quiet");
    assert.deepEqual(await edit({ scripts: { build: "b" } }), [[owners.bytes]]);
    assert.deepEqual(await edit({ scripts: { build: "other" } }), []);
    assert.deepEqual(await edit({ devDependencies: { "left-pad": "1.0.0" } }), [
      [owners.members],
    ]);
  } finally {
    await observer.dispose();
  }
}
