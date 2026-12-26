import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildAdmission } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildAdmission";
import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a transferred park request releases its admission. The caller may
 * move the output much later, with no further publication step (#3393).
 *
 * 1. Suspend a fresh producer during recording or replay.
 * 2. Take the move plan, invalidate the request or abandon publication.
 * 3. Reacquire admission and check the suspended session ended once.
 * 4. Move a transferred plan and repeat the handoff after adoption.
 *
 * @evidence contracts/testing.md#behavioral-verification The store creates and moves real outputs. A second admission and the generators' cleanup counts reveal ownership after transfer.
 * @evidence contracts/testing.md#independent-expectations A terminal publication cannot resume or release a successor's lease. A changed request cannot name its original output.
 * @evidence contracts/testing.md#distinguishing-cases Transfer, refusal and abandonment end both kinds of session. Adoption takes a separate lease and needs no new recording.
 * @evidence contracts/testing.md#execution-ownership The discovered unit drives the store and a nonblocking admission in its temporary tree without another process.
 */
export function test_runtimebuildcache_ends_a_transferred_publication(): void {
  const root = TestProject.tmpdir("ttsx-transfer-");
  let sequence = 0;
  for (const phase of ["record", "replay"])
    for (const end of ["transfer", "refuse", "abandon"]) {
      const directory = path.join(root, `store-${++sequence}`);
      let identity = "original";
      let suspended = false;
      let closed = 0;
      let builds = 0;
      const request = (): RuntimeBuildCache.Publication => {
        const emitDir = path.join(root, `emit-${++sequence}`);
        fs.mkdirSync(emitDir);
        let pending: RuntimeBuildCache.Publication | undefined;
        RuntimeBuildCache.run({
          emitDir,
          directory,
          identity: () => identity,
          admit: () => true,
          replay: () => undefined,
          recordParked: (result) => result,
          defer: (publication) => (pending = publication),
          recordSteps: function* (result) {
            if (phase === "record")
              try {
                suspended = true;
                yield;
              } finally {
                closed++;
              }
            return result;
          },
          replaySteps: function* () {
            try {
              suspended = true;
              yield;
            } finally {
              closed++;
              if (end === "abandon") throw new Error("cleanup failed");
            }
            return undefined;
          },
          build: () => {
            builds++;
            fs.writeFileSync(path.join(emitDir, "main.js"), "script");
            return {
              status: 0,
              diagnostics: [],
              stdout: "",
              stderr: "",
              compilerObservations: {},
            };
          },
        });
        assert.ok(pending);
        return pending;
      };
      const publication = request();
      const lock = path.join(
        directory,
        fs.readdirSync(directory).find((name) => name.endsWith(".lock"))!,
      );
      const released = (completed: RuntimeBuildCache.Publication): void => {
        const successor = RuntimeBuildAdmission.tryEnter(lock);
        assert.ok(successor, "taking a park request left admission held");
        try {
          assert.equal(completed.step(), true);
          assert.equal(completed.request(), undefined);
          completed.abandon();
          assert.equal(RuntimeBuildAdmission.tryEnter(lock), undefined);
          assert.equal(closed, 1);
        } finally {
          successor.release();
        }
      };
      while (!suspended) assert.equal(publication.step(), false);
      assert.equal(RuntimeBuildAdmission.tryEnter(lock), undefined);
      if (end === "refuse") identity = "changed";
      if (end === "abandon") publication.abandon();
      const plan = publication.request();
      released(publication);
      if (end === "transfer") {
        assert.ok(plan);
        assert.equal(RuntimeBuildCache.park(plan), true);
        const adopted = request();
        assert.equal(builds, 1);
        assert.equal(RuntimeBuildAdmission.tryEnter(lock), undefined);
        assert.ok(adopted.request()?.carried);
        released(adopted);
      } else assert.equal(plan, undefined);
    }
}
