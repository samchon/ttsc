import assert from "node:assert/strict";
import path from "node:path";

import { residentCheckRequest } from "../../../../../packages/ttsc/src/compiler/internal/build/residentCheckRequest";
import { PendingResidentCheckWatchChanges } from "../../../../../packages/ttsc/src/launcher/internal/PendingResidentCheckWatchChanges";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies classified watch changes survive coalescing and wire conversion.
 *
 * Direct accumulator and wire-adapter calls preserve the classified signal.
 * Full reload remains stronger, while an ordinary content edit carries paths
 * without invalidation. This unit does not run the topology or CLI scheduler.
 *
 * 1. Coalesce invalidating and data-only events, including duplicate paths.
 * 2. Normalize relative aliases into independently specified wire paths.
 * 3. Exercise each reload trigger and prove draining starts a fresh batch.
 * 4. Keep a delegated project's change alone only while no root event joins.
 *    Certify a batch only while every event named its path and no watcher
 *    failed.
 * 5. After a watcher failed, certify neither and ask for a whole Program load in
 *    every batch that asks for no full reload (samchon/ttsc#2991).
 * 6. Once every watch stands again, ask for everything one last time. A failure
 *    before that batch keeps the loss (samchon/ttsc#3642).
 * 7. While a watch is missing, a comparison that reached every input makes the
 *    next batch an ordinary one. It covers no later batch, no later loss and no
 *    change it found itself (samchon/ttsc#3905).
 *
 * @evidence contracts/testing.md#behavioral-verification PendingResidentCheckWatchChanges and residentCheckRequest retain invalidation and changed/external paths, drain state and make full reload dominate.
 * @evidence contracts/testing.md#independent-expectations Authored event kinds and literal expected request objects define changed/external membership and escalation independently. Native root joins specify the absolute destinations of dot/parent aliases without asking the adapter to compute its own expectations.
 * @evidence contracts/testing.md#distinguishing-cases Invalidating/data-only/compiler events, named and unnamed compiler membership, repeated spellings, project membership for the same compiler path, config/plugin/explicit/unnamed-compiler reload, a delegated change alone versus joined by a named, unnamed or reloading root event, a batch with and without an unnamed event, named, delegated, empty and reloading batches after a watcher failure, the batches after coverage returned with and without another failure, a complete, an incomplete and an outdated comparison after each kind of loss, reload followed by narrower events, post-drain batches, relative aliases and empty/false wire fields distinguish separate branches. Input arrays remain unchanged.
 * @evidence contracts/testing.md#execution-ownership This matching src/features/watch entry calls the actual accumulator and wire adapter directly. Independent scenario failures aggregate; no topology, CLI scheduler, sidecar, native artifact build or consumer installation executes.
 */
export const test_resident_check_watch_change_forwards_program_invalidation =
  (): void => {
    const root = TestProject.tmpdir("ttsc-resident-watch-change-");
    const json = path.join(root, "api", "openapi.json");
    const markdown = path.join(root, "docs", "spec.md");
    const pending = new PendingResidentCheckWatchChanges();
    const failures: Error[] = [];
    const check = (name: string, verify: () => void): void => {
      try {
        verify();
      } catch (cause) {
        failures.push(new Error(name, { cause }));
      }
    };

    check("original invalidation and reload distinctions", () => {
      pending.push({ invalidate: true, kind: "project", path: json });
      pending.push({ kind: "project", path: markdown });
      const topologyChange = pending.take();
      assert.deepEqual(topologyChange, {
        invalidate: true,
        changed: [json, markdown].sort(),
        external: [json, markdown].sort(),
        complete: true,
      });
      assert.deepEqual(residentCheckRequest(topologyChange, root), {
        invalidate: true,
        changed: [json, markdown].sort(),
        external: [json, markdown].sort(),
        complete: true,
      });
      assert.deepEqual(
        pending.take(),
        {},
        "taking a cycle must drain its state",
      );

      pending.push({ kind: "project", path: json });
      assert.deepEqual(
        residentCheckRequest(pending.take(), root),
        { changed: [json], external: [json], complete: true },
        "content-only JSON edits must remain warm external updates",
      );

      pending.push({ invalidate: true, kind: "project" });
      assert.deepEqual(
        residentCheckRequest(pending.take(), root),
        { invalidate: true },
        "filename-less membership invalidation must survive without a path",
      );

      pending.push({ kind: "project", path: markdown });
      pending.push({ invalidate: true, kind: "compiler" });
      pending.push({ invalidate: true, kind: "compiler", path: json });
      assert.deepEqual(residentCheckRequest(pending.take(), root), {
        invalidate: true,
        changed: [json, markdown].sort(),
        external: [markdown],
      });

      pending.push({ invalidate: true, kind: "project", path: json });
      pending.push({ kind: "config", path: path.join(root, "tsconfig.json") });
      assert.deepEqual(
        pending.take(),
        { reload: true },
        "execution reload must dominate and clear narrower pending state",
      );
    });

    check("duplicate paths and independent external membership", () => {
      const batch = new PendingResidentCheckWatchChanges();
      batch.push({ kind: "compiler", path: markdown });
      batch.push({ kind: "compiler", path: json });
      batch.push({ kind: "compiler", path: json });
      assert.deepEqual(batch.take(), {
        changed: [json, markdown],
        complete: true,
      });
      batch.push({ kind: "compiler", path: json });
      batch.push({ kind: "project", path: json });
      batch.push({ kind: "project", path: json });
      assert.deepEqual(batch.take(), {
        changed: [json],
        external: [json],
        complete: true,
      });
      assert.deepEqual(batch.take(), {});
      batch.push({ kind: "compiler", path: markdown });
      assert.deepEqual(batch.take(), { changed: [markdown], complete: true });
    });

    check("a delegated project's change stands alone", () => {
      const batch = new PendingResidentCheckWatchChanges();
      batch.pushDelegated();
      batch.pushDelegated();
      assert.deepEqual(batch.take(), { delegated: true });
      assert.deepEqual(batch.take(), {});
      batch.pushDelegated();
      batch.push({ kind: "compiler", path: json });
      assert.deepEqual(batch.take(), { changed: [json], complete: true });
      batch.push(undefined);
      batch.pushDelegated();
      assert.deepEqual(batch.take(), {});
      batch.pushDelegated();
      batch.push({ kind: "config" });
      assert.deepEqual(batch.take(), { reload: true });
    });

    for (const trigger of ["config", "plugin", "explicit", "compiler"] as const)
      check(`reload trigger ${trigger}`, () => {
        const batch = new PendingResidentCheckWatchChanges();
        batch.push({ invalidate: true, kind: "project", path: json });
        if (trigger === "explicit") batch.push(undefined, true);
        else batch.push({ kind: trigger });
        batch.push({ invalidate: true, kind: "project", path: markdown });
        batch.push({ kind: "compiler", path: json });
        assert.deepEqual(batch.take(), { reload: true });
        assert.deepEqual(batch.take(), {});
        batch.push({ kind: "project", path: markdown });
        assert.deepEqual(batch.take(), {
          changed: [markdown],
          external: [markdown],
          complete: true,
        });
      });

    check("only fully named batches of a working watch are complete", () => {
      const batch = new PendingResidentCheckWatchChanges();
      batch.push({ kind: "compiler", path: json });
      batch.push(undefined);
      assert.deepEqual(batch.take(), { changed: [json] });
      batch.push({ kind: "project" });
      batch.push({ kind: "compiler", path: json });
      assert.deepEqual(batch.take(), { changed: [json] });
      batch.push({ kind: "compiler", path: json });
      assert.deepEqual(batch.take(), { changed: [json], complete: true });
    });

    check("nothing is certified after a watcher failed", () => {
      const batch = new PendingResidentCheckWatchChanges();
      assert.equal(batch.mayMissChanges, false);
      batch.lose();
      for (let cycle = 0; cycle < 2; ++cycle) {
        assert.equal(
          batch.mayMissChanges,
          true,
          "a failed watcher may stay silent for good",
        );
        batch.push({ kind: "compiler", path: json });
        assert.deepEqual(batch.take(), { invalidate: true, changed: [json] });
        batch.pushDelegated();
        assert.deepEqual(
          batch.take(),
          { invalidate: true },
          "a delegated change does not vouch for the root project",
        );
        assert.deepEqual(batch.take(), { invalidate: true });
        batch.push({ kind: "config" });
        assert.deepEqual(batch.take(), { reload: true });
      }
    });

    check("a loss ends with the first batch after every watch stands", () => {
      const edit = () => {
        batch.push({ kind: "compiler", path: json });
        return batch.take();
      };
      const ordinary = { changed: [json], complete: true };
      const batch = new PendingResidentCheckWatchChanges();
      batch.regain();
      assert.equal(batch.mayMissChanges, false);
      assert.deepEqual(edit(), ordinary);

      const program = { changed: [json], invalidate: true };
      batch.lose();
      assert.deepEqual(edit(), program);
      batch.regain();
      assert.equal(batch.mayMissChanges, true, "nobody read what was missed");
      batch.pushDelegated();
      assert.deepEqual(batch.take(), { invalidate: true });
      assert.equal(batch.mayMissChanges, false);
      batch.pushDelegated();
      assert.deepEqual(batch.take(), { delegated: true });
      assert.deepEqual(edit(), ordinary);

      batch.lose(true);
      batch.regain();
      batch.lose();
      for (let cycle = 0; cycle < 2; ++cycle)
        assert.deepEqual(edit(), { reload: true }, "a new failure was dropped");
      batch.regain();
      assert.deepEqual(edit(), { reload: true });
      assert.deepEqual(edit(), ordinary);
    });

    check("a comparison answers for one batch of a lossy watch", () => {
      const edit = (): void => batch.push({ kind: "compiler", path: json });
      const ordinary = { changed: [json], complete: true };
      const batch = new PendingResidentCheckWatchChanges();
      for (const [reload, lossy] of [
        [undefined, { changed: [json], invalidate: true }],
        [true, { reload: true }],
      ] as const) {
        // The loss can be told after the edit that the batch keeps.
        edit();
        batch.lose(reload);
        batch.compare(true);
        assert.equal(batch.mayMissChanges, false);
        assert.equal(batch.lost, true, "the watch is still missing");
        assert.deepEqual(batch.take(), ordinary);
        assert.equal(batch.mayMissChanges, true, "the answer outlived a batch");
        edit();
        assert.deepEqual(batch.take(), lossy);

        batch.compare(true);
        batch.pushDelegated();
        assert.deepEqual(batch.take(), { delegated: true });

        edit();
        batch.compare(true);
        batch.compare(false);
        assert.deepEqual(batch.take(), lossy, "an incomplete comparison");

        edit();
        batch.compare(true);
        batch.lose();
        assert.deepEqual(batch.take(), lossy, "a loss after the comparison");
      }
      batch.push({ kind: "config" });
      batch.compare(true);
      assert.deepEqual(batch.take(), { reload: true }, "a change it found");

      batch.regain();
      batch.compare(true);
      edit();
      assert.deepEqual(batch.take(), ordinary);
      assert.equal(batch.lost, false);
    });

    check("wire alias normalization and input preservation", () => {
      const changed = [
        "docs/../api/openapi.json",
        json,
        "./docs/spec.md",
        "api/./openapi.json",
      ];
      const external = ["./docs/spec.md", markdown];
      const input = { changed, external, invalidate: false, reload: true };
      assert.deepEqual(residentCheckRequest(input, root), {
        changed: [json, markdown],
        external: [markdown],
      });
      assert.deepEqual(input, {
        changed: [
          "docs/../api/openapi.json",
          json,
          "./docs/spec.md",
          "api/./openapi.json",
        ],
        external: ["./docs/spec.md", markdown],
        invalidate: false,
        reload: true,
      });
      assert.deepEqual(
        residentCheckRequest(
          { changed: [], external: [], invalidate: false },
          root,
        ),
        {},
      );
      assert.deepEqual(residentCheckRequest({ reload: true }, root), {});
      assert.deepEqual(residentCheckRequest({}, root), {});
    });
    if (failures.length)
      throw new AggregateError(
        failures,
        "resident watch change distinctions failed",
      );
  };
