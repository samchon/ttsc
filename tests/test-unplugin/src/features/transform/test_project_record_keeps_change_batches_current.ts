import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { HostWatchBridge } from "../../../../../packages/unplugin/src/core/bridge/HostWatchBridge";
import { projectSignals } from "../../../../../packages/unplugin/src/core/bridge/projectSignals";
import { readProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/readProjectRecordFile";
import { registerProjectRecord } from "../../../../../packages/unplugin/src/core/bridge/registerProjectRecord";
import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscProjectRegistration } from "../../../../../packages/unplugin/src/core/transform/watch/TtscProjectRegistration";
import { notifyWatchInputs } from "../../../../../packages/unplugin/src/core/transform/watch/notifyWatchInputs";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies project callbacks see edits while internal modules share the work
 * for a single immutable batch (samchon/ttsc#3519).
 *
 * 1. Swap the changed path in one public set without changing its size.
 * 2. Count traversals of one batch across two bridge registrations.
 * 3. Add a routing config and ask about the same batch again.
 * 4. Inherit a routing config and check both host records.
 * 5. Observe restored module signals after dependency and routing edits.
 *
 * @evidence contracts/testing.md#behavioral-verification Actual watch deliveries write records and supply both the public predicate and the one the bridge receives.
 * @evidence contracts/testing.md#independent-expectations Each module declares one distinct dependency. Routing can affect either module. One routing check and one graph walk suffice for a batch.
 * @evidence contracts/testing.md#distinguishing-cases Equal-sized replacements, a repeated immutable batch, new and inherited routes distinguish invalidation from reuse.
 * @evidence contracts/testing.md#execution-ownership One discovered unit observes the registration boundary in process over a private fixture. It opens no watchers.
 */
export function test_project_record_keeps_change_batches_current(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-routes-"));
  TestProject.writeFiles(root, {
    "a.ts": "",
    "b.ts": "",
    "a.txt": "",
    "b.txt": "",
    "tsconfig.json": "{}",
    "route.json": "{}",
    "old.json": "{}",
  });
  const at = (file: string) => path.join(root, file);
  const tsconfig = at("tsconfig.json");
  const generation = () => ({
    authority: GenerationAuthority.INCOMPLETE,
    inputHashes: {},
    membershipPolicy: readProjectMembershipPolicy(tsconfig),
    projectRoot: root,
    result: {
      dependencies: { "a.ts": ["a.txt"], "b.ts": ["b.txt"] },
      graph: { configs: [], edges: {}, globals: [] },
      type: "success" as const,
      typescript: { "a.ts": "", "b.ts": "" },
    },
    tsconfig,
  });
  const cached = generation();
  const deliver = (
    file: string,
    consulted: string[] = [],
    toolDirectory = at("host"),
    source = cached,
  ): TtscProjectRegistration => {
    const registrations: TtscProjectRegistration[] = [];
    notifyWatchInputs(
      {
        project: {
          register: (registration) => registrations.push(registration),
          toolDirectory,
        },
      },
      source,
      file,
      { consulted, filesystem: DEFAULT_FILESYSTEM_OPERATIONS, tsconfig },
    );
    assert.equal(registrations.length, 1);
    return registrations[0]!;
  };
  const files = [at("a.ts"), at("b.ts")];
  const registrations = files.map((file) => deliver(file));
  const ledger = new TestFailureLedger();
  ledger.row("the public project reused a stale change set", () => {
    const changes = new Set([at("a.txt")]);
    const answers = () =>
      files.map((file, i) => registrations[i]!.affected!(file, changes));
    assert.deepEqual(answers(), [true, false]);
    changes.clear();
    changes.add(at("b.txt"));
    assert.deepEqual(answers(), [false, true]);
    changes.clear();
    assert.deepEqual(answers(), [false, false]);
  });

  const predicates: NonNullable<TtscProjectRegistration["affected"]>[] = [];
  const instance: HostWatchBridge = {
    begin: () => 0,
    changed: () => undefined,
    close: async () => undefined,
    compiled: () => undefined,
    owes: () => false,
    register: (...args) => {
      const affected = args[6]?.affected;
      assert.ok(affected);
      predicates.push(affected);
      return undefined;
    },
  };
  for (const [i, file] of files.entries())
    registerProjectRecord({
      addWatchFile: () => assert.fail("expected module signals"),
      bridge: { instance, startedAt: 0 },
      module: {
        file,
        watchModule: () => undefined,
        watchProject: () => undefined,
      },
      registration: registrations[i]!,
    });
  assert.equal(predicates.length, files.length);
  const matches = (changes: ReadonlySet<string>) =>
    files.map((file, i) => predicates[i]!(file, changes));
  ledger.row("the bridge repeated routing work across modules", () => {
    const changes = new Set([at("a.txt")]);
    let passes = 0;
    changes[Symbol.iterator] = () => {
      ++passes;
      return changes.values();
    };
    assert.deepEqual(matches(changes), [true, false]);
    assert.deepEqual(matches(changes), [true, false]);
    assert.ok(passes <= 2, `read the change set ${passes} times`);
  });
  ledger.row("a later delivery changed the routing inputs", () => {
    const route = new Set([at("route.json")]);
    assert.deepEqual(matches(route), [false, false]);
    deliver(files[0]!, [...route]);
    assert.deepEqual(matches(route), [true, true]);
    // A batch larger than the routing inputs is searched from their side.
    const unrelated = [at("c.txt"), at("d.txt")];
    assert.deepEqual(matches(new Set(unrelated)), [false, false]);
    assert.deepEqual(matches(new Set([...unrelated, ...route])), [true, true]);
  });
  ledger.row("inherited routing left a stale host record", () => {
    const old = at("old.json");
    const previous = at("previous-host");
    deliver(files[1]!, [old], previous, generation());
    const changes = new Set([old]);
    assert.deepEqual(matches(changes), [false, false]);
    const inherited = deliver(files[0]!, [], previous);
    assert.ok(inherited.inputs().some((input) => input.file === old));
    assert.deepEqual(matches(changes), [true, true]);
    const first = deliver(files[0]!);
    assert.ok(readProjectRecordFile(first.record)?.routed?.includes(old));
  });
  ledger.row("restored modules missed their changing inputs", () => {
    const route = at("route.json");
    const restore = () => deliver(files[0]!, [route], at("host"), generation());
    const { record } = restore();
    const signals = () =>
      files.map((file) =>
        fs.readFileSync(projectSignals.ofModule(record, file), "utf8"),
      );
    const moved = (file: string) => {
      const before = signals();
      fs.writeFileSync(file, '{"changed":true}');
      restore();
      return signals().map((value, i) => value !== before[i]);
    };
    assert.deepEqual(moved(at("b.txt")), [false, true]);
    assert.deepEqual(moved(route), [true, true]);
  });
  ledger.throwIfFailed("project change batch mismatch");
}
