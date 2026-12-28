import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import type { watchDirectory } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectory";
import { TestProject } from "../../../../utils/src/TestProject";
import { referencePath } from "../../../../utils/src/internal/referencePath";

/**
 * Verifies a surviving handle releases its registration pass (#3528).
 *
 * 1. Open two external directories per pass and keep one of each pair.
 * 2. Drop closed listeners, and require that neither the topology nor a live
 *    listener reaches an obsolete plan, observation or listener.
 * 3. Judge a listener created in the frame of its pass, as before the repair, and
 *    require it to be found.
 * 4. End surviving watches and check the errors reach their owner.
 *
 * @evidence contracts/testing.md#behavioral-verification WatchTopology publishes multiple compiler and project populations. The references of the live owners are followed to the actual recursive plans, path contexts and retired subscriptions.
 * @evidence contracts/testing.md#independent-expectations Each sibling has an independent physical directory. Its departure leaves the first handle usable with no further need for the pass that opened both.
 * @evidence contracts/testing.md#distinguishing-cases A live compiler handle can retain an obsolete desired map. A project handle can also retain an identity context. The listener of the original defect names nothing of its pass and is found through the scope alone. Replaced directories and setup failures have separate tests.
 * @evidence contracts/testing.md#execution-ownership This unit supplies a recursive backend over temporary directories. It delivers errors in process and checks that shutdown drains the live listeners.
 */
export async function test_watch_topology_releases_previous_directory_registrations(): Promise<void> {
  const base = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-registration-"),
  );
  const root = path.join(base, "app");
  const main = path.join(root, "main.ts");
  const tsconfig = path.join(root, "tsconfig.json");
  fs.mkdirSync(root);
  fs.writeFileSync(main, "export {};");
  fs.writeFileSync(tsconfig, '{"files":["main.ts"]}');
  const retained: [string, string][] = [];
  for (const lane of ["compiler", "project"]) {
    const live = new Map<
      string,
      {
        fail: (error: Error) => void;
        notify: Parameters<typeof watchDirectory>[2];
      }
    >();
    const errors: unknown[] = [];
    const topology = new WatchTopology(
      { cwd: root, files: [], projectRoot: root, tsconfig },
      {
        onError: (_, error) => errors.push(error),
        onInputChange: () => undefined,
        onMembershipCandidates: async () => "same",
        onTopologyChange: () => undefined,
      },
      (location, _, notify) => ({
        close: () => live.delete(location),
        on: (_, fail) => live.set(location, { fail, notify }),
      }),
      () => assert.fail("unexpected file subscription"),
      undefined,
      () => [main],
      undefined,
      undefined,
      async () => [main],
      undefined,
      { platform: "win32", streams: () => true },
    );
    const named = (name: string) => {
      const dir = path.join(base, lane + name);
      const file = path.join(dir, lane === "compiler" ? "lib.ts" : "data.txt");
      fs.mkdirSync(dir);
      fs.writeFileSync(file, "export {};");
      return file;
    };
    const publish = (files: string[]) => {
      if (lane === "compiler") topology.refresh(false, [main, ...files]);
      else topology.setProjectInputs({ files, globs: [], root });
    };
    const kept: string[] = [];
    // No function captures this list, or the case itself would reach it.
    const released: object[] = [];
    try {
      topology.refresh(false, [main], undefined, Number.MAX_SAFE_INTEGER);
      await topology.whenIdle();
      for (const pair of ["a", "b"]) {
        kept.push(named(pair));
        const sibling = named(pair + "-retired");
        publish([...kept, sibling]);
        released.push(
          lane === "compiler"
            ? topology["outermost"]!.desired
            : topology["physicalIdentities"]!,
          live.get(path.dirname(sibling))!,
        );
        await topology.whenIdle();
        publish([...kept]);
        await topology.whenIdle();
        assert.equal(live.has(path.dirname(sibling)), false);
      }
      // The class stands for the state of its module.
      const owners = [topology, WatchTopology, ...live.values()];
      const held = referencePath(owners, released);
      if (held !== undefined) retained.push([lane, held]);
      assert.ok(
        referencePath([...owners, listenerOfItsPass(released[0]!)], released),
        "the listener of the original defect was not found",
      );
      assert.deepEqual(errors, []);
      const failure = new Error("active watch ended");
      live.get(path.dirname(kept[0]!))!.fail(failure);
      assert.deepEqual(errors, [failure]);
      await topology.whenIdle();
    } finally {
      topology.close();
    }
    assert.equal(live.size, 0);
  }
  assert.deepEqual(retained, [], "retained previous directory registration");
}

/** The error listener of before #3528: one scope with the work of its pass. */
function listenerOfItsPass(desired: object): () => void {
  const retire = (): unknown => desired;
  retire();
  return () => undefined;
}
