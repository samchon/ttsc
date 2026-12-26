import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createInputObserver } from "../../../../../packages/unplugin/src/core/observer/createInputObserver";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies live directories survive a case policy change (#3421).
 *
 * 1. Register two missing files below the same uppercase directory.
 * 2. Announce a switch to sensitive lookup without naming the changed path.
 * 3. Register the lowercase sibling and withdraw each uppercase contributor.
 * 4. Report a named rename and register a new input before withdrawing any.
 *
 * @evidence contracts/testing.md#behavioral-verification The observer supplies the directory filter and event listener to a watch backend. Calls to its case provider count policy reads during admission and registration.
 * @evidence contracts/testing.md#independent-expectations A registered spelling must remain observable while any file depends on it. The supplied parent policy alone determines whether another ASCII spelling can substitute.
 * @evidence contracts/testing.md#distinguishing-cases Both policy transitions cover shared and separate spellings, first and last withdrawal, immediate registration and repeated admission. Exact paths and unrelated names need no policy query.
 * @evidence contracts/testing.md#execution-ownership The test-unplugin runner discovers this observer unit. It uses a real temporary parent and in-process notifications. Native delivery and filesystem policy changes are outside this unit.
 */
export async function test_input_observer_preserves_live_directory_spellings(): Promise<void> {
  const root = fs.realpathSync.native(TestProject.tmpdir("ttsc-case-reset-"));
  const branch = path.join(root, "branch");
  fs.mkdirSync(branch);
  const upper = path.join(branch, "UP");
  const lower = path.join(branch, "up");
  let sensitive = false;
  let reads = 0;
  let notify!: (event: string, file: string | null) => void;
  let admit!: (directory: string) => boolean;
  const observer = createInputObserver(() => assert.fail("unexpected change"), {
    caseSensitive(directory) {
      if (directory !== branch) return true;
      ++reads;
      return sensitive;
    },
    watch(_root, listener, _failed, accepts) {
      notify = listener;
      admit = accepts!;
      return { close() {} };
    },
    poll: () => ({ close() {} }),
  });
  const register = (directory: string, name: string) => {
    const file = path.join(directory, name);
    observer.replace(file, [
      {
        file,
        evidence: {
          identity: file,
          missing: true,
          state: { codec: "predicates", observation: { fileExists: false } },
        },
      },
    ]);
    return file;
  };
  try {
    observer.open(root, false);
    const first = register(upper, "first.ts");
    const second = register(upper, "second.ts");
    assert.equal(admit(lower), true);
    assert.equal(reads, 1);

    sensitive = true;
    notify("rename", null);
    assert.equal(admit(upper), true, "live directory lost after case reset");
    assert.equal(admit(path.join(branch, "unrelated")), false);
    assert.equal(reads, 1, "exact and unrelated paths need no case query");
    assert.equal(admit(lower), false);
    assert.equal(admit(path.join(branch, "Up")), false);
    assert.equal(reads, 2, "alternate spellings share the new policy");

    const third = register(lower, "third.ts");
    observer.forget(first);
    assert.equal(admit(upper), true);
    assert.equal(admit(lower), true);
    observer.forget(second);
    assert.equal(admit(upper), false);
    assert.equal(admit(lower), true);

    sensitive = false;
    notify("rename", "branch");
    assert.equal(reads, 2, "event intake needs no case query");
    const fourth = register(path.join(branch, "New"), "fourth.ts");
    assert.equal(reads, 3, "registration must rediscover the parent policy");
    assert.equal(admit(path.join(branch, "new")), true);
    assert.equal(admit(upper), true);
    assert.equal(reads, 3);
    observer.forget(third);
    assert.equal(admit(upper), false);
    assert.equal(admit(lower), false);
    observer.forget(fourth);
    assert.equal(admit(branch), false);
    assert.equal(admit(path.join(branch, "New")), false);
  } finally {
    await observer.dispose();
  }
}
