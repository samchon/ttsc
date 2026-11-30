import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
  settleWatchEvents,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the owned compiler reader participates in real watch reconciliation.
 *
 * The reader supplies membership, while the topology still resolves actual
 * inherited configurations, references and native file identities. A failed
 * listing must leave the previously acquired coverage live, and positional
 * source selection must not ask a project-membership reader at all.
 *
 * 1. Read root and referenced project membership through one explicit reader,
 *    preserving its arrays and the original request within selected context.
 * 2. Reconcile changed membership without reloading selection, then reject a
 *    listing and preserve old handles.
 * 3. Publish a build's new membership after a config edit and require a reload
 *    before the config notification arrives.
 * 4. Refresh a positional source without invoking the membership operation.
 *
 * @evidence contracts/testing.md#behavioral-verification WatchTopology resolves inherited configs and references and requests membership with the selected cwd and guard policy, retaining original env and argv. Source edits report only for admitted members. A membership replacement invalidates the Program, a failed listing keeps live handles, and a replacement accompanied by a config edit reloads selection before any separate native delivery. Positional inputs skip the reader and close retires all handles.
 * @evidence contracts/testing.md#independent-expectations Authored config inheritance, reference paths and explicit absolute member arrays establish expected input notifications; a deliberate reader error and actual byte transitions establish failure preservation independently of topology state. Directory coverage may observe omitted names, but does not admit them as compiler inputs.
 * @evidence contracts/testing.md#distinguishing-cases Root and referenced projects, admitted and omitted files, caller-owned arrays, listing failure and recovery, and positional selection distinguish acquisition from policy. A second membership replacement comes with changed config bytes under the same path, size, and mtime. E2E owns native listing and observer delivery.
 * @evidence contracts/testing.md#execution-ownership This source unit calls WatchTopology with the shared recorder's supported operations and an explicit compiler-input reader. It reads real temporary configs and source files, but invokes no native compiler, artifact build, product host or OS subscription.
 */
export async function test_watch_topology_reads_compiler_inputs_through_owned_operation(): Promise<void> {
  const failures: unknown[] = [];
  for (const scenario of [verifyProjectMembership, verifyPositionalSelection]) {
    try {
      await scenario();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length !== 0)
    throw new AggregateError(
      failures,
      "owned compiler reader scenarios failed",
    );
}

async function verifyProjectMembership(): Promise<void> {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-owned-compiler-membership-"),
  );
  const child = path.join(root, "child");
  const source = path.join(root, "src", "seed.ts");
  const replacement = path.join(root, "src", "replacement.ts");
  const childSource = path.join(child, "src", "child.ts");
  for (const entry of [source, replacement, childSource]) {
    fs.mkdirSync(path.dirname(entry), { recursive: true });
    fs.writeFileSync(entry, "export const value = 1;\n");
  }
  const baseConfig = path.join(root, "base.json");
  const rootConfig = path.join(root, "tsconfig.json");
  const childConfig = path.join(child, "tsconfig.json");
  fs.writeFileSync(
    baseConfig,
    JSON.stringify({ compilerOptions: { noEmit: true, strict: true } }) + " ",
  );
  const configTime = new Date("2001-01-01T00:00:00.000Z");
  fs.utimesSync(baseConfig, configTime, configTime);
  fs.writeFileSync(
    rootConfig,
    JSON.stringify({
      extends: "./base.json",
      files: ["src/seed.ts"],
      references: [{ path: "./child/tsconfig.json" }],
    }),
  );
  fs.writeFileSync(
    childConfig,
    JSON.stringify({
      compilerOptions: { noEmit: true },
      files: ["src/child.ts"],
    }),
  );
  const initialMembers = [source];
  const replacementMembers = [replacement];
  const childMembers = [childSource];
  for (const members of [initialMembers, replacementMembers, childMembers])
    Object.freeze(members);
  let rootMembers = initialMembers;
  let expectedStrict = true;
  let reject = false;
  const failure = new Error("authored compiler-reader failure");
  const calls: string[] = [];
  let topologyChanges = 0;
  const changes: WatchInputChange[] = [];
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const options = {
    cwd: root,
    files: [],
    tsconfig: rootConfig,
    env: { TTSC_READER_OWNER: "unit" },
    passthrough: ["--skipLibCheck"],
  };
  const topology = new WatchTopology(
    options,
    {
      onError: (_location, error) => {
        throw error;
      },
      onInputChange: (change) => changes.push(change),
      onTopologyChange: () => {
        topologyChanges += 1;
      },
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    (project, receivedOptions) => {
      calls.push(project.path);
      assert.deepEqual(receivedOptions, {
        ...options,
        compilerArgsCwd: root,
        pinCompilerProject: false,
      });
      assert.equal(receivedOptions.env, options.env);
      assert.equal(receivedOptions.passthrough, options.passthrough);
      assert.equal(Object.hasOwn(options, "compilerArgsCwd"), false);
      assert.equal(Object.hasOwn(options, "pinCompilerProject"), false);
      assert.equal(project.root, project.path === rootConfig ? root : child);
      if (project.path === rootConfig) {
        assert.equal(project.compilerOptions.strict, expectedStrict);
        assert.equal(project.compilerOptions.noEmit, true);
        assert.ok(project.configPaths.includes(baseConfig));
        if (reject) throw failure;
        return rootMembers;
      }
      assert.equal(project.path, childConfig);
      return childMembers;
    },
  );
  let revision = 1;
  const edit = async (entry: string): Promise<void> => {
    fs.writeFileSync(entry, `export const value = ${++revision};\n`);
    deliverWatchEvent(recorder.watchers, entry, "change");
    await settleWatchEvents();
  };
  try {
    topology.refresh(false);
    assert.deepEqual(calls, [rootConfig, childConfig]);
    await settleWatchEvents();
    assert.deepEqual(changes, []);
    await edit(source);
    assert.deepEqual(changes, [{ kind: "compiler", path: source }]);
    changes.length = 0;
    await edit(childSource);
    assert.deepEqual(changes, [{ kind: "compiler", path: childSource }]);
    changes.length = 0;
    await edit(replacement);
    assert.deepEqual(changes, []);
    rootMembers = replacementMembers;
    topology.refresh(true);
    await settleWatchEvents();
    assert.equal(topologyChanges, 0);
    assert.deepEqual(changes, [{ invalidate: true, kind: "compiler" }]);
    changes.length = 0;
    await edit(source);
    assert.deepEqual(changes, []);
    await edit(replacement);
    assert.deepEqual(changes, [{ kind: "compiler", path: replacement }]);
    changes.length = 0;
    const beforeFailure = recorder.watchers.filter((watcher) => watcher.active);
    reject = true;
    assert.throws(
      () => topology.refresh(true),
      (error) => error === failure,
    );
    assert.deepEqual(
      recorder.watchers.filter((watcher) => watcher.active),
      beforeFailure,
    );
    assert.equal(topologyChanges, 0);
    reject = false;
    topology.refresh(true);
    await settleWatchEvents();
    assert.equal(topologyChanges, 0);
    assert.deepEqual(changes, []);

    fs.writeFileSync(
      baseConfig,
      JSON.stringify({ compilerOptions: { noEmit: true, strict: false } }),
    );
    fs.utimesSync(baseConfig, configTime, configTime);
    rootMembers = initialMembers;
    expectedStrict = false;
    const beforeReport = calls.length;
    topology.refresh(true, initialMembers);
    assert.deepEqual(calls.slice(beforeReport), [childConfig]);
    assert.deepEqual(changes, [{ kind: "config", path: baseConfig }]);
    deliverWatchEvent(recorder.watchers, baseConfig, "change");
    await settleWatchEvents();
    assert.deepEqual(changes, [{ kind: "config", path: baseConfig }]);
    assert.equal(topologyChanges, 0);
    assert.deepEqual(initialMembers, [source]);
    assert.deepEqual(replacementMembers, [replacement]);
    assert.deepEqual(childMembers, [childSource]);
  } finally {
    topology.close();
  }
  assert.ok(recorder.watchers.every((watcher) => !watcher.active));
}

async function verifyPositionalSelection(): Promise<void> {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-owned-compiler-positional-"),
  );
  const source = path.join(root, "entry.ts");
  fs.writeFileSync(source, "export const value = 1;\n");
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { noEmit: true }, files: ["entry.ts"] }),
  );
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const changes: WatchInputChange[] = [];
  const topology = new WatchTopology(
    { cwd: root, files: [source], tsconfig: path.join(root, "tsconfig.json") },
    {
      onError: (_location, error) => {
        throw error;
      },
      onInputChange: (change) => changes.push(change),
      onTopologyChange: () => {
        throw new Error("unchanged positional topology notified");
      },
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    () => {
      throw new Error("positional inputs requested project membership");
    },
  );
  try {
    topology.refresh(false);
    await settleWatchEvents();
    assert.deepEqual(changes, []);
    fs.writeFileSync(source, "export const value = 2;\n");
    deliverWatchEvent(recorder.watchers, source, "change");
    await settleWatchEvents();
    assert.deepEqual(changes, [{ kind: "compiler", path: source }]);
  } finally {
    topology.close();
  }
  assert.ok(recorder.watchers.every((watcher) => !watcher.active));
}
