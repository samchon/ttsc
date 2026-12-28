import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createInputObserver } from "../../../../../packages/unplugin/src/core/observer/createInputObserver";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { observerWaves } from "../../internal/observerWaves";

/**
 * Verifies an error in a watch callback ends neither the host nor the observer.
 *
 * A wave of events and a poll have no caller. Node ended the host for an error
 * there, and in a host that handles such errors no later event was answered.
 *
 * 1. For events and for the poll, give one input a comparison that always fails.
 *    Edit another input and assert that both owners are told, in one report.
 * 2. Assert silence without a change, then edit a third input and assert its
 *    report.
 * 3. Fail one comparison once and assert that unchanged inputs report nobody.
 * 4. Let the consumer refuse a report, and assert that the next one names every
 *    owner.
 *
 * @evidence contracts/testing.md#behavioral-verification The observer compares real files. The failing comparison is one whose recorded state cannot be read, and the consumer throws by itself.
 * @evidence contracts/testing.md#independent-expectations An input that nothing can compare may have changed, so its owner has to run again. The others are answered by what the case wrote to the disk.
 * @evidence contracts/testing.md#distinguishing-cases Both callbacks, a lasting and a passing error, an error of the comparison and one of the consumer, and a changed and an unchanged input beside the failing one.
 * @evidence contracts/testing.md#execution-ownership One in-process unit on temporary folders. The case tells events and polls itself. It hears the errors that nobody caught, and leaves that event again.
 */
export async function test_an_error_in_a_watch_callback_leaves_the_observer_answering(): Promise<void> {
  const ledger = new TestFailureLedger();
  for (const callback of ["events", "poll"] as const) {
    await ledger.rowAsync(`${callback}: one input cannot be compared`, () =>
      withObserver(callback, async ({ edit, fire, project, reports }) => {
        project.unreadable = true;
        edit("second.ts");
        await fire();
        assert.deepEqual(
          reports.splice(0),
          [["broken.ts", "second.ts"]],
          "an input that cannot be compared counts as changed",
        );
        await fire();
        assert.deepEqual(reports, [], "it is told once");
        edit("first.ts");
        await fire();
        assert.deepEqual(reports, [["first.ts"]], "later changes are heard");
      }),
    );
    await ledger.rowAsync(`${callback}: an error that passes`, () =>
      withObserver(callback, async ({ edit, fire, project, reports }) => {
        project.failures = 1;
        await fire();
        assert.equal(project.failures, 0, "the comparison has failed");
        assert.deepEqual(reports, [], "nothing has changed");
        edit("first.ts");
        await fire();
        assert.deepEqual(reports, [["first.ts"]], "later changes are heard");
      }),
    );
    await ledger.rowAsync(`${callback}: a consumer that throws`, () =>
      withObserver(callback, async ({ edit, fire, project, reports }) => {
        project.refusals = 1;
        edit("second.ts");
        await fire();
        assert.deepEqual(
          reports,
          [["broken.ts", "first.ts", "second.ts"]],
          "a report that was not taken comes again",
        );
      }),
    );
  }
  ledger.throwIfFailed("an error in a watch callback");
}

/** Three inputs of three owners, which bear the names of their inputs. */
async function withObserver(
  callback: "events" | "poll",
  run: (props: {
    edit(name: string): void;
    /** Run the callback once, with every input due. */
    fire(): Promise<void>;
    project: { failures: number; refusals: number; unreadable: boolean };
    /** The owners of each report. */
    reports: string[][];
  }) => Promise<void>,
): Promise<void> {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-watch-callback-error-"),
  );
  for (const name of ["first.ts", "second.ts"])
    fs.writeFileSync(path.join(root, name), "before");
  const project = { failures: 0, refusals: 0, unreadable: false };
  const reports: string[][] = [];
  let notify: ((type: string, name: string) => void) | undefined;
  let poll: (() => void) | undefined;
  const observer = createInputObserver(
    ({ reload }) => {
      if (project.refusals-- > 0) throw new Error("the consumer refused");
      reports.push([...reload].map((owner) => path.basename(owner)).sort());
    },
    {
      caseSensitive: () => true,
      clockMoved() {
        if (project.failures === 0) return false;
        project.failures -= 1;
        throw new Error("the clock did not answer");
      },
      poll(listener) {
        poll = listener;
        return { close() {} };
      },
      watch(_root, listener) {
        notify = listener;
        return { close() {} };
      },
    },
  );
  const uncaught: unknown[] = [];
  const hear = (error: unknown) => uncaught.push(error);
  process.on("uncaughtException", hear);
  try {
    observer.open(root, callback === "poll");
    const owner = (name: string) => path.join(root, "owners", name);
    for (const name of ["first.ts", "second.ts"])
      observer.replace(owner(name), [{ file: path.join(root, name) }]);
    const broken = path.join(root, "broken.ts");
    observer.replace(owner("broken.ts"), [
      {
        file: broken,
        evidence: {
          identity: broken,
          missing: true,
          state: {
            codec: "predicates",
            get observation() {
              if (project.unreadable) throw new Error("unreadable evidence");
              return { fileExists: false };
            },
          },
        },
      },
    ]);
    assert.deepEqual(reports, [], "no input has changed yet");
    await run({
      edit: (name) => fs.writeFileSync(path.join(root, name), "after"),
      async fire() {
        try {
          if (callback === "poll") poll!();
          else notify!("change", "first.ts");
        } catch (error) {
          uncaught.push(error);
        }
        await observerWaves();
        assert.deepEqual(uncaught, [], "no error leaves the callback");
      },
      project,
      reports,
    });
  } finally {
    process.off("uncaughtException", hear);
    await observer.dispose();
  }
}
