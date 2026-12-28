import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createInputObserver } from "../../../../../packages/unplugin/src/core/observer/createInputObserver";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformFilesystemOperations } from "../../../../../packages/unplugin/src/core/transform/filesystem/TtscTransformFilesystemOperations";
import { createHostInputMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createHostInputMutationTracker";
import { createProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createProjectMutationTracker";
import { TestProject } from "../../../../utils/src/TestProject";
import { observerWaves } from "../../internal/observerWaves";

/**
 * Verifies a watch reads a case policy without an answer as unknown, and does
 * not throw from its callback.
 *
 * On Windows a system command answers the policy, and it can pass its deadline.
 * A compile then throws to its caller. An event or a timer has no caller, so
 * the same error would end the development server.
 *
 * 1. Open both trackers while the policy is answered, and report a file that is no
 *    input. The trackers keep their authority.
 * 2. Withhold the answer and report the same file. The trackers keep running and
 *    ask for a new proof.
 * 3. Give an observed file a second name while the answer is withheld, so that the
 *    observer attaches it again in its timer. Then edit it and poll.
 *
 * @evidence contracts/testing.md#behavioral-verification The trackers and the observer run whole over real files, and their listeners receive the events of a watch.
 * @evidence contracts/testing.md#independent-expectations An unknown policy cannot tell whether the reported name is another name of an input, so silence is no proof any more. The edit of a polled file has to reach its owner.
 * @evidence contracts/testing.md#distinguishing-cases The same event is reported with and without an answer, and the withheld question is required to have been asked.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. The case policy, the watch and the poller are supplied, so no system command and no native watch starts.
 */
export async function test_watch_callbacks_take_an_unanswered_case_policy_as_unknown(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "src/main.ts": "export {};\n",
      "src/notes.txt": "unit\n",
    }),
  );
  const at = (name: string): string => path.join(root, "src", name);
  let answers = true;
  let withheld = 0;
  const caseSensitive = (): boolean => {
    if (answers) return true;
    ++withheld;
    throw new Error("the command did not answer in time");
  };
  let notify: (eventType: string, filename: string | null) => void =
    assert.fail;
  const filesystem: TtscTransformFilesystemOperations = {
    ...DEFAULT_FILESYSTEM_OPERATIONS,
    caseSensitive,
    watch: (_directory, listener) => {
      notify = listener;
      return { close: () => undefined };
    },
  };
  const covered = new Set([at("main.ts")]);
  for (const [name, reported, open] of [
    [
      "project",
      path.join("src", "notes.txt"),
      () =>
        createProjectMutationTracker(
          [{ path: root, relevant: true, signature: "" }],
          covered,
          filesystem,
        ),
    ],
    [
      "host inputs",
      "notes.txt",
      () => createHostInputMutationTracker([...covered], filesystem, covered),
    ],
  ] as const) {
    answers = true;
    const tracker = await open();
    try {
      assert.equal(tracker.failed, false, name);
      notify("rename", reported);
      assert.equal(tracker.unverified, undefined, `${name}: an answer`);
      answers = false;
      withheld = 0;
      notify("rename", reported);
      assert.notEqual(withheld, 0, `${name}: the policy was asked`);
      assert.equal(tracker.unverified, true, `${name}: no answer`);
      assert.equal(tracker.failed, false, name);
    } finally {
      tracker.close();
    }
  }

  answers = true;
  const reports: string[][] = [];
  let poll: () => void = assert.fail;
  const observer = createInputObserver(
    ({ reload }) => reports.push([...reload]),
    {
      caseSensitive,
      poll: (listener) => {
        poll = listener;
        return { close: () => undefined };
      },
      watch: (_root, listener) => {
        notify = listener;
        return { close: () => undefined };
      },
    },
  );
  const owner = path.join(root, "owner");
  try {
    observer.open(root, false);
    observer.replace(owner, [{ file: at("main.ts") }]);
    await observerWaves();
    answers = false;
    withheld = 0;
    fs.linkSync(at("main.ts"), at("second.ts"));
    notify("rename", path.join("src", "main.ts"));
    await observerWaves();
    assert.notEqual(withheld, 0, "the observer asked in its timer");
    assert.deepEqual(reports, [], "a second name changes no content");
    fs.writeFileSync(at("main.ts"), "export const edited = true;\n");
    poll();
    await observerWaves();
    assert.deepEqual(reports, [[owner]], "the edit reaches its owner");
  } finally {
    await observer.dispose();
  }
}
