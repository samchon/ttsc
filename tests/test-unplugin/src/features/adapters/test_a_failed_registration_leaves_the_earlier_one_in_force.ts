import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createInputObserver } from "../../../../../packages/unplugin/src/core/observer/createInputObserver";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { observerWaves } from "../../internal/observerWaves";

/**
 * Verifies a registration that fails at one of its inputs changes nothing.
 *
 * The inputs before the failing one kept the module as an owner, while the
 * module's own list did not name them. They outlived the module and reported it
 * after it was gone.
 *
 * 1. Register one input, then make the watch refuse the second input of the next
 *    registration, and assert that the error reaches the caller.
 * 2. Change the input that only the failed registration named, and assert silence.
 *    Change the earlier input, and assert its report.
 * 3. Fail the first registration of another module, forget it, and assert that its
 *    input reports nobody.
 *
 * @evidence contracts/testing.md#behavioral-verification The observer runs over real files. The supplied watch hears what the observer tracks and carries the events that the case authors.
 * @evidence contracts/testing.md#independent-expectations The caller was told that the registration failed, so only the one before it can answer. A forgotten module has no input.
 * @evidence contracts/testing.md#distinguishing-cases A module with an earlier registration stands beside one without, and an input that both registrations name beside one that only the failed one names.
 * @evidence contracts/testing.md#execution-ownership One in-process unit on a temporary folder. No native watch, timer or process runs.
 */
export async function test_a_failed_registration_leaves_the_earlier_one_in_force(): Promise<void> {
  const ledger = new TestFailureLedger();
  await ledger.rowAsync("a module with inputs", async () => {
    const { change, observer, owner, replace, reports } = createProject();
    try {
      replace(["earlier.ts", "kept.ts"]);
      assert.throws(
        () => replace(["kept.ts", "added.ts", "refused.ts"]),
        /refused/,
      );
      await change("added.ts");
      assert.deepEqual(reports, [], "an input of a failed registration");
      await change("earlier.ts");
      assert.deepEqual(reports.splice(0), [owner]);
      await change("kept.ts");
      assert.deepEqual(reports.splice(0), [owner]);

      replace(["added.ts"]);
      await change("added.ts");
      assert.deepEqual(reports, [owner], "the next registration is whole");
    } finally {
      await observer.dispose();
    }
  });
  await ledger.rowAsync("a module without inputs", async () => {
    const { change, observer, owner, replace, reports } = createProject();
    try {
      assert.throws(() => replace(["added.ts", "refused.ts"]), /refused/);
      observer.forget(owner);
      await change("added.ts");
      assert.deepEqual(reports, [], "a module that is gone is not reported");
    } finally {
      await observer.dispose();
    }
  });
  ledger.throwIfFailed("a failed registration stayed in the observer");
}

function createProject() {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-failed-registration-"),
  );
  const file = (name: string) => path.join(root, name);
  for (const name of ["earlier.ts", "kept.ts", "added.ts", "refused.ts"])
    fs.writeFileSync(file(name), "before");
  const owner = path.join(root, "owner");
  const reports: string[] = [];
  let notify!: (type: string, name: string) => void;
  const observer = createInputObserver(
    ({ reload }) => reports.push(...reload),
    {
      caseSensitive: () => true,
      poll: () => ({ close() {} }),
      watch(_root, listener) {
        notify = listener;
        return {
          close() {},
          track(tracked) {
            if (path.basename(tracked) === "refused.ts")
              throw new Error("the watch refused a folder");
          },
        };
      },
    },
  );
  observer.open(root, false);
  return {
    /** Edit one file, and let the watch tell it. */
    change: async (name: string) => {
      fs.writeFileSync(file(name), `after ${fs.readFileSync(file(name))}`);
      notify("change", name);
      await observerWaves();
    },
    observer,
    owner,
    replace: (names: string[]) =>
      observer.replace(
        owner,
        names.map((name) => ({ file: file(name) })),
      ),
    reports,
  };
}
