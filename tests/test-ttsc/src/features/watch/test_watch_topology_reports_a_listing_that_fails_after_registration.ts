import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a listing that fails right after registration reports its failure
 * and keeps what the registration already found.
 *
 * A source created before the watchers opened makes the topology list again.
 * Nothing else retries that listing, so its failure must not pass in silence.
 * The changes found before it still start their build, each once.
 *
 * 1. Watch a project, then create a source that no event announces, so that a
 *    second listing follows.
 * 2. Let that listing fail, alone and beside an edit of a member.
 * 3. Delete the config instead, which makes the same listing fail by itself.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology runs its reconciliation after registration over real files; the input changes and the reported errors with their locations are what the launcher receives.
 * @evidence contracts/testing.md#independent-expectations The case itself writes each edit and supplies the error of the compiler, so the expected changes and the error object are known without the product.
 * @evidence contracts/testing.md#distinguishing-cases Nothing beside the created source reports the project root alone. An edited member is reported once and names its own directory. A deleted config is reported once, although it is both a change that was found and a missing reload input of the failed listing.
 * @evidence contracts/testing.md#execution-ownership A source unit with its own temporary projects, recorded watchers and a supplied compiler listing; no compiler and no OS watcher starts.
 */
export async function test_watch_topology_reports_a_listing_that_fails_after_registration(): Promise<void> {
  const failure = new Error("no compiler");
  const alone = await run({ failure });
  assert.deepEqual(alone.changes, []);
  assert.deepEqual(alone.errors, [[alone.root, failure]]);

  const edited = await run({
    act: ({ main }) => fs.writeFileSync(main, "export const main = 200;\n"),
    failure,
  });
  assert.deepEqual(edited.changes, [{ kind: "compiler", path: edited.main }]);
  assert.deepEqual(edited.errors, [[path.dirname(edited.main), failure]]);

  const deleted = await run({ act: ({ config }) => fs.rmSync(config) });
  assert.deepEqual(deleted.changes, [{ kind: "config", path: deleted.config }]);
  assert.deepEqual(
    deleted.errors.map(([location]) => location),
    [deleted.root],
  );
}

async function run(props: {
  /** Changes the project beside the source that nothing announces. */
  act?: (project: { config: string; main: string }) => void;
  /** What the compiler throws once the watch is registered. */
  failure?: Error;
}) {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-listing-fails-"),
  );
  const config = path.join(root, "tsconfig.json");
  const main = path.join(root, "src", "main.ts");
  fs.mkdirSync(path.dirname(main));
  fs.writeFileSync(main, "export const main = 1;\n");
  fs.writeFileSync(
    config,
    JSON.stringify({ compilerOptions: { noEmit: true }, include: ["src"] }),
  );
  const changes: WatchInputChange[] = [];
  const errors: [string, unknown][] = [];
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  let failure: Error | undefined;
  const topology = new WatchTopology(
    { cwd: root, files: [], projectRoot: root, tsconfig: config },
    {
      onError: (location, error) => errors.push([location, error]),
      onInputChange: (change) => changes.push(change),
      onTopologyChange: () => undefined,
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    () => {
      if (failure !== undefined) throw failure;
      return [main];
    },
  );
  try {
    topology.refresh(false);
    failure = props.failure;
    fs.writeFileSync(path.join(root, "src", "hidden.ts"), "export {};\n");
    props.act?.({ config, main });
    await topology.whenIdle();
  } finally {
    topology.close();
  }
  return { changes, config, errors, main, root };
}
