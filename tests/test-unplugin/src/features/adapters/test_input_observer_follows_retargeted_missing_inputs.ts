import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createInputObserver } from "../../../../../packages/unplugin/src/core/observer/createInputObserver";
import { TestProject } from "../../../../utils/src/TestProject";
import { observerWaves } from "../../internal/observerWaves";

/**
 * Verifies a missing input keeps coverage when its directory link moves
 * (#3251).
 *
 * 1. Register two owners of an absent file under a linked directory.
 * 2. Retarget the link to an empty directory and withdraw one owner.
 * 3. Create the file and deliver only the new scope's event or fallback tick.
 *
 * @evidence contracts/testing.md#behavioral-verification The observer resolves real links, checks the missing-file predicate and transfers the subscription or uses its bounded poll.
 * @evidence contracts/testing.md#independent-expectations Both directories start empty. Only the creation changes the recorded answer, and only the remaining owner needs a reload.
 * @evidence contracts/testing.md#distinguishing-cases An immediate reload, a stale subscription, polling instead of a healthy native scope and failing to poll after refusal each lose a separate assertion.
 * @evidence contracts/testing.md#execution-ownership The unit supplies the native watch callbacks and ticks. All files and links belong to its temporary directory.
 */
export async function test_input_observer_follows_retargeted_missing_inputs(): Promise<void> {
  for (const refuse of [false, true]) {
    const base = fs.realpathSync.native(TestProject.tmpdir("ttsc-link-move-"));
    const root = path.join(base, "project");
    const first = path.join(base, "first");
    const second = path.join(base, "second");
    for (const directory of [root, first, second]) fs.mkdirSync(directory);
    const link = path.join(root, "linked");
    const kind = process.platform === "win32" ? "junction" : "dir";
    fs.symlinkSync(first, link, kind);
    const file = path.join(link, "input.ts");
    const owner = path.join(root, "live.ts");
    const withdrawn = path.join(root, "gone.ts");
    const input = {
      file,
      evidence: {
        identity: file,
        missing: true,
        state: {
          codec: "predicates" as const,
          observation: { fileExists: false },
        },
      },
    };
    const watches = new Map<string, () => void>();
    const reports: string[] = [];
    let poll!: () => void;
    const observer = createInputObserver(
      ({ reload }) => reports.push(...reload),
      {
        caseSensitive: () => true,
        watch(directory, notify) {
          if (refuse && directory === second) throw new Error("refused");
          watches.set(directory, () => notify("rename", "input.ts"));
          return {
            close() {
              watches.delete(directory);
            },
          };
        },
        poll(listener) {
          poll = listener;
          return { close() {} };
        },
      },
    );
    try {
      observer.open(root, false);
      observer.replace(owner, [input]);
      observer.replace(withdrawn, [input]);
      assert.ok(watches.has(first));
      fs.unlinkSync(link);
      fs.symlinkSync(second, link, kind);
      poll();
      observer.forget(withdrawn);
      assert.deepEqual(reports, []);
      fs.writeFileSync(path.join(second, "input.ts"), "present");
      if (refuse) poll();
      else {
        watches.get(second)?.();
        await observerWaves();
      }
      assert.deepEqual(
        reports,
        [owner],
        "missed creation behind a retargeted link",
      );
      assert.deepEqual([...watches.keys()], [root]);
    } finally {
      await observer.dispose();
      fs.unlinkSync(link);
    }
    assert.equal(watches.size, 0);
  }
}
