import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { pluginSourceState } from "../../../../../packages/unplugin/src/core/transform/inputs/pluginSourceState";
import { preparePluginBuildEnvironments } from "../../../../../packages/unplugin/src/core/transform/inputs/preparePluginBuildEnvironments";
import type { TtscProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscProjectMutationTracker";
import { TtscGenerationProof } from "../../../../../packages/unplugin/src/core/transform/validation/TtscGenerationProof";
import type { TtscHostInputValidation } from "../../../../../packages/unplugin/src/core/transform/validation/TtscHostInputValidation";
import { matchesUniversalHostInputTrees } from "../../../../../packages/unplugin/src/core/transform/validation/matchesUniversalHostInputTrees";
import { trackerProvesInputUnchanged } from "../../../../../packages/unplugin/src/core/transform/validation/trackerProvesInputUnchanged";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { supplyBuildEnvironments } from "../../internal/supplyBuildEnvironments";

/**
 * Verifies resident plugin preparation shares a qualified source witness while
 * still preparing build-environment authority for each request.
 *
 * The tree validator already accepts healthy source notifications paired with
 * the environment under which that exact state was proven. Preparation must use
 * the same premises rather than enumerate that source before every reuse.
 *
 * 1. Prove a source under a supplied environment and count source metadata work
 *    across repeated and concurrent preparation requests.
 * 2. Withdraw each source-witness premise and require direct source proof.
 * 3. Edit, rename and remove source inputs and change the environment, requiring
 *    rejection followed by recovery from actual restored state.
 *
 * @evidence contracts/testing.md#behavioral-verification
 *   Actual preparePluginBuildEnvironments and matchesUniversalHostInputTrees
 *   receive a real source, a supplied environment and metadata counters.
 *   Qualified requests require zero source queries; absent, dirty or
 *   mismatched witnesses require direct work, and actual mutations reject. A
 *   dirty tracker proves preparation asks trackerProvesInputUnchanged, which
 *   then answers for every other tracker refusal directly.
 * @evidence contracts/testing.md#independent-expectations
 *   Zero repeated source queries follows the existing qualified notification
 *   contract. Positive fallback counts distinguish reuse from unconditional
 *   skipping. The supplied environment is a setup input, while authored changes
 *   and their independently known reversals determine rejection and recovery.
 * @evidence contracts/testing.md#distinguishing-cases
 *   Covers repeated/concurrent and new-epoch requests, absent/mismatched
 *   manifests, another result, failed/unverified/uncovered/non-authoritative or
 *   incomplete trackers, overlapping events/scopes, actual source edits,
 *   rename/removal, environment change and its reversal.
 * @evidence contracts/testing.md#execution-ownership
 *   One in-process unit over a private source and a supplied environment. No
 *   process runs. The native readings have their own cases in test-ttsc.
 */
export async function test_plugin_preparation_reuses_only_qualified_source_witnesses(): Promise<void> {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-qualified-plugin-preparation-"),
  );
  const source = path.join(root, "plugin");
  TestProject.writeFiles(source, {
    "go.mod": "module example.com/plugin\n",
    "main.go": "package main\n",
  });
  const main = path.join(source, "main.go");
  const original = fs.readFileSync(main);
  const environment = "environment";
  const { host, readings } = supplyBuildEnvironments(environment);
  let reads = 0;
  const filesystem = {
    ...DEFAULT_FILESYSTEM_OPERATIONS,
    buildEnvironments: readings,
    lstat(file: string) {
      if (file.startsWith(source + path.sep)) reads += 1;
      return DEFAULT_FILESYSTEM_OPERATIONS.lstat(file);
    },
    statBigInt(file: string) {
      if (file.startsWith(source + path.sep)) reads += 1;
      return DEFAULT_FILESYSTEM_OPERATIONS.statBigInt(file);
    },
  };
  try {
    const state = pluginSourceState(source, undefined, undefined, filesystem);
    assert.ok(state, "the supplied source must have a state");
    const result = {
      type: "success" as const,
      typescript: {},
      pluginSources: { [source]: state },
    } as TtscCachedProjectTransform["result"];
    TRANSFORM_RESULT_FILESYSTEM.set(result, filesystem);
    const tracker: TtscProjectMutationTracker = {
      changes: new Set(),
      changesOmitted: false,
      close: () => undefined,
      contentAuthoritative: true,
      covered: new Set([source]),
      failed: false,
      membershipChanged: false,
    };
    const validation: TtscHostInputValidation = {
      covered: new Set([source]),
      entries: new Map(),
      missing: new Map(),
      trees: new Map([[source, state]]),
    };
    // A resident generation names its project, whose records prove the SDK.
    const cached = {
      projectRoot: root,
      result,
      hostInputMutationTracker: tracker,
      hostInputValidation: validation,
    } as unknown as TtscCachedProjectTransform;
    assert.equal(matchesUniversalHostInputTrees(cached, validation), true);
    assert.equal(validation.treeEnvironments?.get(source), environment);

    reads = 0;
    for (let module = 0; module < 2; module += 1) {
      await preparePluginBuildEnvironments(result, filesystem, cached);
      assert.equal(matchesUniversalHostInputTrees(cached, validation), true);
    }
    assert.equal(
      reads,
      0,
      "qualified sibling deliveries must reuse source proof",
    );
    // A watching delivery with the same proof needs no preparation at all.
    const current = () => TtscGenerationProof.currentWatch(cached, main);
    const admitted = current();
    assert.equal(admitted?.cached, cached);
    assert.equal(admitted?.groupedWatchInputs, true);
    assert.deepEqual(admitted?.environments, new Map([[source, environment]]));
    assert.equal(reads, 0);
    const sourceless = {
      projectRoot: root,
      result: { type: "success", typescript: {} },
    } as unknown as TtscCachedProjectTransform;
    TRANSFORM_RESULT_FILESYSTEM.set(sourceless.result, filesystem);
    assert.equal(
      TtscGenerationProof.currentWatch(sourceless, main)?.cached,
      sourceless,
      "a generation without plugin sources has nothing to prepare",
    );

    cached.deliveryEpoch = 2;
    await Promise.all(
      Array.from({ length: 2 }, () =>
        preparePluginBuildEnvironments(result, filesystem, cached),
      ),
    );
    assert.equal(
      reads,
      0,
      "concurrent requests of a new epoch retain a still-qualified witness",
    );

    const contrasts: [string, () => void, () => void][] = [
      [
        "absent manifest",
        () => {
          cached.hostInputValidation = undefined;
        },
        () => {
          cached.hostInputValidation = validation;
        },
      ],
      [
        "different result",
        () => {
          cached.result = { ...result };
        },
        () => {
          cached.result = result;
        },
      ],
      [
        "different source state",
        () => {
          validation.trees.set(source, "another state");
        },
        () => {
          validation.trees.set(source, state);
        },
      ],
      [
        "different environment",
        () => {
          validation.treeEnvironments!.set(source, "another environment");
        },
        () => {
          validation.treeEnvironments!.set(source, environment);
        },
      ],
      [
        "overlapping change",
        () => {
          tracker.changes.add(main);
        },
        () => {
          tracker.changes.clear();
        },
      ],
    ];
    const ledger = new TestFailureLedger();
    for (const [name, withdraw, restore] of contrasts) {
      await ledger.rowAsync(`contrast ${name}`, async () => {
        withdraw();
        reads = 0;
        try {
          assert.equal(current(), undefined, name);
          await preparePluginBuildEnvironments(result, filesystem, cached);
          assert.ok(reads > 0, `${name} must restore direct source proof`);
        } finally {
          restore();
        }
      });
    }

    // The overlapping change above proves preparation asks the tracker. Its
    // other refusals need no preparation of their own.
    const refusals: [string, () => void, () => void][] = [
      [
        "failed tracker",
        () => {
          tracker.failed = true;
        },
        () => {
          tracker.failed = false;
        },
      ],
      [
        "unverified tracker",
        () => {
          tracker.unverified = true;
        },
        () => {
          tracker.unverified = false;
        },
      ],
      [
        "omitted events",
        () => {
          tracker.changesOmitted = true;
        },
        () => {
          tracker.changesOmitted = false;
        },
      ],
      [
        "no content authority",
        () => {
          tracker.contentAuthoritative = false;
        },
        () => {
          tracker.contentAuthoritative = true;
        },
      ],
      [
        "uncovered source",
        () => {
          tracker.covered = new Set();
        },
        () => {
          tracker.covered = new Set([source]);
        },
      ],
      [
        "unproven scope",
        () => {
          tracker.unproven = new Set([root]);
        },
        () => {
          tracker.unproven = undefined;
        },
      ],
    ];
    for (const [name, withdraw, restore] of refusals) {
      ledger.row(`refusal ${name}`, () => {
        assert.equal(trackerProvesInputUnchanged(tracker, source), true, name);
        withdraw();
        try {
          assert.equal(
            trackerProvesInputUnchanged(tracker, source),
            false,
            name,
          );
          assert.equal(current(), undefined, name);
        } finally {
          restore();
        }
      });
    }
    ledger.throwIfFailed("plugin source witness contrast/refusal rows failed");

    // The admission's own location check can find a replaced directory.
    assert.ok(current());
    tracker.verifyLocations = () => {
      tracker.changes.add(main);
    };
    assert.equal(current(), undefined, "a change found while admitting");
    tracker.verifyLocations = undefined;
    tracker.changes.clear();
    host.label = "moved";
    assert.equal(current(), undefined, "an environment moved since its proof");
    host.label = environment;
    assert.ok(current());

    // A change during the asynchronous preparation boundary loses reuse too.
    reads = 0;
    const pending = preparePluginBuildEnvironments(result, filesystem, cached);
    tracker.changes.add(main);
    await pending;
    assert.ok(reads > 0);

    fs.appendFileSync(main, "// actual edit\n");
    await preparePluginBuildEnvironments(result, filesystem, cached);
    assert.equal(matchesUniversalHostInputTrees(cached, validation), false);
    fs.renameSync(main, main + ".renamed");
    assert.equal(matchesUniversalHostInputTrees(cached, validation), false);
    fs.rmSync(main + ".renamed");
    assert.equal(matchesUniversalHostInputTrees(cached, validation), false);
    fs.writeFileSync(main, original);
    await preparePluginBuildEnvironments(result, filesystem, cached);
    assert.equal(matchesUniversalHostInputTrees(cached, validation), true);
    tracker.changes.clear();

    host.label = "another environment";
    await preparePluginBuildEnvironments(result, filesystem, cached);
    assert.equal(matchesUniversalHostInputTrees(cached, validation), false);
    host.label = environment;
    await preparePluginBuildEnvironments(result, filesystem, cached);
    assert.equal(matchesUniversalHostInputTrees(cached, validation), true);
    reads = 0;
    await preparePluginBuildEnvironments(result, filesystem, cached);
    assert.equal(reads, 0, "restored proof permits reuse after recovery");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
