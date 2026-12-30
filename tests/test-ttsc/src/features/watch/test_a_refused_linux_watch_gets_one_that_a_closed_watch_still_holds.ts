import assert from "node:assert/strict";
import type fs from "node:fs";

import type { DirectoryWatcher } from "../../../../../packages/ttsc/src/launcher/internal/watch/DirectoryWatcher";
import type { FilesystemWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/FilesystemWatch";
import { InotifyQueueGauge } from "../../../../../packages/ttsc/src/launcher/internal/watch/InotifyQueueGauge";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a registration that the kernel refuses for lack of watches is tried
 * once more after the closed watches gave theirs back.
 *
 * A closed watch keeps its handle until the queue was read, so its last events
 * still count. A new registration can need the watch that such a handle holds.
 * An early release leaves events uncounted, so a loss is told.
 *
 * 1. Refuse a registration while a closed handle is left: the handle closes, the
 *    registration succeeds, and after the read every open watch is told of a
 *    possible loss.
 * 2. Refuse one while nothing is left to give back: it throws after one attempt.
 * 3. Refuse one for another reason while a handle is left: it throws after one
 *    attempt, and the handle waits for its read.
 *
 * @evidence contracts/testing.md#behavioral-verification The real gauge registers, closes and tells losses through a supplied native watch and a supplied end of a read.
 * @evidence contracts/testing.md#independent-expectations The unit decides which call the system refuses and whether a closed handle is left, so whether a second attempt can help is known.
 * @evidence contracts/testing.md#distinguishing-cases The curable refusal stands beside one without anything to release and one with another code, so a retry that always or never happens fails.
 * @evidence contracts/testing.md#execution-ownership The unit owns every handle and the end of each read. No native watch opens, so it runs on every platform.
 */
export function test_a_refused_linux_watch_gets_one_that_a_closed_watch_still_holds(): void {
  const ledger = new TestFailureLedger();
  /** A gauge with one open watch, and with a closed one if `retired`. */
  const open = (code: string, retired: boolean) => {
    const reads: (() => void)[] = [];
    const attempts: string[] = [];
    const closed: string[] = [];
    const heard: string[] = [];
    let refused = "";
    const native = (location: fs.PathLike): DirectoryWatcher => {
      const name = String(location);
      attempts.push(name);
      if (refused === name) {
        refused = "";
        throw Object.assign(new Error(`refused: ${code}`), { code });
      }
      return { close: () => closed.push(name), on: () => undefined };
    };
    const gauge = new InotifyQueueGauge(
      native as unknown as FilesystemWatch,
      8,
      (callback) => reads.push(callback),
    );
    const watch = (name: string) =>
      gauge.watch(name, { persistent: true }, (_event, entry) =>
        heard.push(`${name}:${entry}`),
      );
    watch("open");
    if (retired) watch("retired").close();
    attempts.length = 0;
    refused = "new";
    return {
      attempts,
      closed,
      heard,
      register: () => watch("new"),
      read: () => {
        for (const callback of reads.splice(0)) callback();
      },
    };
  };

  ledger.row("a closed handle is left", () => {
    const { attempts, closed, heard, read, register } = open("ENOSPC", true);
    register();
    assert.deepEqual(attempts, ["new", "new"]);
    assert.deepEqual(closed, ["retired"], "released for the second attempt");
    assert.deepEqual(heard, []);
    read();
    assert.deepEqual(heard, ["open:null", "new:null"]);
    assert.deepEqual(closed, ["retired"], "released once");
  });
  ledger.row("nothing is left to give back", () => {
    const { attempts, heard, read, register } = open("ENOSPC", false);
    assert.throws(register, { code: "ENOSPC" });
    assert.deepEqual(attempts, ["new"]);
    read();
    assert.deepEqual(heard, []);
  });
  ledger.row("another reason", () => {
    const { attempts, closed, heard, read, register } = open("ENOENT", true);
    assert.throws(register, { code: "ENOENT" });
    assert.deepEqual(attempts, ["new"]);
    assert.deepEqual(closed, []);
    read();
    assert.deepEqual(closed, ["retired"]);
    assert.deepEqual(heard, []);
  });
  ledger.throwIfFailed("a refused registration was recovered wrongly");
}
