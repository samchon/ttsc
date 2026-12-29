import assert from "node:assert/strict";
import path from "node:path";

import { residentCheckRequest } from "../../../../../packages/ttsc/src/compiler/internal/build/residentCheckRequest";
import { PendingResidentCheckWatchChanges } from "../../../../../packages/ttsc/src/launcher/internal/PendingResidentCheckWatchChanges";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the changes between two builds join into one request that keeps the
 * strongest of them and every named path.
 *
 * A batch that forgets an invalidation checks an old Program, and one that
 * forgets a path keeps the old text of a file. One that is stronger than its
 * changes loads everything again for nothing.
 *
 * 1. Join changes of members and of declared inputs, with and without a path and
 *    with repeated ones: each path stands once, on its own side.
 * 2. Join each change that needs a full reload with weaker ones around it: the
 *    reload stands alone, and the next batch starts empty.
 * 3. Join the change of a delegated project: it stands only while no change of the
 *    root joins it.
 * 4. Require the mark of a complete batch only where every event named its path.
 *
 * @evidence contracts/testing.md#behavioral-verification The real collection takes the events and answers each batch; the request that goes to the host is read too.
 * @evidence contracts/testing.md#independent-expectations Each batch is written out by hand from the events before it.
 * @evidence contracts/testing.md#distinguishing-cases The events differ in kind, invalidation and path, alone and together, before and after a reload, and one path stands on both sides.
 * @evidence contracts/testing.md#execution-ownership One in-process unit without a watcher, a host or a file.
 */
export const test_resident_check_watch_change_forwards_program_invalidation =
  (): void => {
    const root = TestProject.tmpdir("ttsc-resident-watch-change-");
    const json = path.join(root, "api", "openapi.json");
    const markdown = path.join(root, "docs", "spec.md");
    const ledger = new TestFailureLedger();

    ledger.row("an invalidation and a change of content", () => {
      const pending = new PendingResidentCheckWatchChanges();
      pending.push({ invalidate: true, kind: "project", path: json });
      pending.push({ kind: "project", path: markdown });
      const change = pending.take();
      const expected = {
        invalidate: true,
        changed: [json, markdown].sort(),
        external: [json, markdown].sort(),
        complete: true,
      };
      assert.deepEqual(change, expected);
      assert.deepEqual(residentCheckRequest(change, root), expected);
      assert.deepEqual(pending.take(), {}, "a batch was told twice");
    });

    ledger.row("a change of content alone", () => {
      const pending = new PendingResidentCheckWatchChanges();
      pending.push({ kind: "project", path: json });
      assert.deepEqual(residentCheckRequest(pending.take(), root), {
        changed: [json],
        external: [json],
        complete: true,
      });
    });

    ledger.row("an invalidation without a path", () => {
      const pending = new PendingResidentCheckWatchChanges();
      pending.push({ invalidate: true, kind: "project" });
      assert.deepEqual(residentCheckRequest(pending.take(), root), {
        invalidate: true,
      });
      pending.push({ kind: "project", path: markdown });
      pending.push({ invalidate: true, kind: "compiler" });
      pending.push({ invalidate: true, kind: "compiler", path: json });
      assert.deepEqual(residentCheckRequest(pending.take(), root), {
        invalidate: true,
        changed: [json, markdown].sort(),
        external: [markdown],
      });
    });

    ledger.row("repeated paths, and one that is both member and input", () => {
      const pending = new PendingResidentCheckWatchChanges();
      pending.push({ kind: "compiler", path: markdown });
      pending.push({ kind: "compiler", path: json });
      pending.push({ kind: "compiler", path: json });
      assert.deepEqual(pending.take(), {
        changed: [json, markdown],
        complete: true,
      });
      pending.push({ kind: "compiler", path: json });
      pending.push({ kind: "project", path: json });
      pending.push({ kind: "project", path: json });
      assert.deepEqual(pending.take(), {
        changed: [json],
        external: [json],
        complete: true,
      });
      assert.deepEqual(pending.take(), {});
      pending.push({ kind: "compiler", path: markdown });
      assert.deepEqual(pending.take(), {
        changed: [markdown],
        complete: true,
      });
    });

    for (const trigger of ["config", "plugin", "explicit", "compiler"] as const)
      ledger.row(`a reload by ${trigger}`, () => {
        const pending = new PendingResidentCheckWatchChanges();
        pending.push({ invalidate: true, kind: "project", path: json });
        if (trigger === "explicit") pending.push(undefined, true);
        else pending.push({ kind: trigger });
        pending.push({ invalidate: true, kind: "project", path: markdown });
        pending.push({ kind: "compiler", path: json });
        assert.deepEqual(pending.take(), { reload: true });
        assert.deepEqual(pending.take(), {});
        pending.push({ kind: "project", path: markdown });
        assert.deepEqual(pending.take(), {
          changed: [markdown],
          external: [markdown],
          complete: true,
        });
      });

    ledger.row("a reload by a named config", () => {
      const pending = new PendingResidentCheckWatchChanges();
      pending.push({ invalidate: true, kind: "project", path: json });
      pending.push({ kind: "config", path: path.join(root, "tsconfig.json") });
      assert.deepEqual(pending.take(), { reload: true });
    });

    ledger.row("the change of a delegated project", () => {
      const pending = new PendingResidentCheckWatchChanges();
      pending.pushDelegated();
      pending.pushDelegated();
      assert.deepEqual(pending.take(), { delegated: true });
      assert.deepEqual(pending.take(), {});
      pending.pushDelegated();
      pending.push({ kind: "compiler", path: json });
      assert.deepEqual(pending.take(), { changed: [json], complete: true });
      pending.push(undefined);
      pending.pushDelegated();
      assert.deepEqual(pending.take(), {});
      pending.pushDelegated();
      pending.push({ kind: "config" });
      assert.deepEqual(pending.take(), { reload: true });
    });

    ledger.row("an event without a path", () => {
      const pending = new PendingResidentCheckWatchChanges();
      pending.push({ kind: "compiler", path: json });
      pending.push(undefined);
      assert.deepEqual(pending.take(), { changed: [json] });
      pending.push({ kind: "project" });
      pending.push({ kind: "compiler", path: json });
      assert.deepEqual(pending.take(), { changed: [json] });
      pending.push({ kind: "compiler", path: json });
      assert.deepEqual(pending.take(), { changed: [json], complete: true });
    });

    ledger.throwIfFailed("a batch differs from its changes");
  };
