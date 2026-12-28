import assert from "node:assert/strict";

import { LINUX_WATCH_HELPER } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/LINUX_WATCH_HELPER";
import { getLinuxWatchHelper } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/getLinuxWatchHelper";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { supplyHelperProcess } from "../../internal/watch-broker/supplyHelperProcess";

/**
 * Verifies a start of the Linux watch helper that throws for a shortage is
 * tried again, and one that throws for the binary is not.
 *
 * Node throws some errors of a start and reports the others at the child. A
 * binary refused for a shortage of memory costs every later generation of the
 * host its watch.
 *
 * 1. Let one start throw, once for each kind of error.
 * 2. Ask for the helper again, and assert whether a process starts.
 *
 * @evidence contracts/testing.md#behavioral-verification The real opener runs over a supplied `spawn` that throws once, and the starts are counted.
 * @evidence contracts/testing.md#independent-expectations A shortage passes and says nothing about the binary. A binary that the system does not permit to run stays that way.
 * @evidence contracts/testing.md#distinguishing-cases Five shortages against a refused permission, an unknown binary format and an error without a code.
 * @evidence contracts/testing.md#execution-ownership One in-process unit for the Linux path on every system. No process runs, and the holder of the process is restored.
 */
export function test_a_shortage_at_its_start_refuses_no_linux_helper(): void {
  const previous = LINUX_WATCH_HELPER.current;
  const ledger = new TestFailureLedger();
  try {
    for (const [code, again] of [
      ["EAGAIN", true],
      ["EMFILE", true],
      ["ENFILE", true],
      ["ENOBUFS", true],
      ["ENOMEM", true],
      ["EACCES", false],
      ["ENOEXEC", false],
      [undefined, false],
    ] as const)
      ledger.row(String(code), () => {
        LINUX_WATCH_HELPER.current = undefined;
        LINUX_WATCH_HELPER.refused.delete(BINARY);
        const processes = supplyHelperProcess();
        const start = (spawn: typeof processes.spawn) =>
          getLinuxWatchHelper({ resolveBinary: () => BINARY, spawn });
        assert.equal(
          start(() => {
            throw Object.assign(new Error(`spawn ${code}`), { code });
          }),
          undefined,
          "a failed start serves no watch",
        );
        assert.equal(
          start(processes.spawn) !== undefined,
          again,
          "only a shortage is tried again",
        );
        assert.equal(processes.requests.length, again ? 1 : 0);
      });
  } finally {
    LINUX_WATCH_HELPER.current = previous;
    LINUX_WATCH_HELPER.refused.delete(BINARY);
  }
  ledger.throwIfFailed("a start that throws");
}

const BINARY = "/supplied/ttsc-linux-shortage";
