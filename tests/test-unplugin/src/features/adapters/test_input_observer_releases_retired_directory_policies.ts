import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createInputObserver } from "../../../../../packages/unplugin/src/core/observer/createInputObserver";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies only live observer directories keep case answers (#3402).
 *
 * 1. Replace an input with its sibling and register another owner.
 * 2. Move each owner to a different branch without a rename notification.
 * 3. Return to the retired branch and repeat after forgetting its last owner.
 *
 * @evidence contracts/testing.md#behavioral-verification The supplied provider counts the observer's actual case requests during replacement and withdrawal. A directory filter exposes the new answer after retirement.
 * @evidence contracts/testing.md#independent-expectations Two siblings need one parent policy, retained while either owner remains. The first registration after retirement must ask again and follow the changed policy.
 * @evidence contracts/testing.md#distinguishing-cases Counts separate sibling replacement, partial and final withdrawal, forgotten registrations and a continuously live branch. The Vite lifetime unit covers rename and disposal.
 * @evidence contracts/testing.md#execution-ownership The test-unplugin runner owns this source unit. It uses temporary directories and the observer's in-process watch and case capabilities without starting a host.
 */
export async function test_input_observer_releases_retired_directory_policies(): Promise<void> {
  const root = fs.realpathSync.native(TestProject.tmpdir("ttsc-case-owners-"));
  const branch = path.join(root, "branch");
  const stable = path.join(root, "stable");
  fs.mkdirSync(branch);
  fs.mkdirSync(stable);
  const one = path.join(root, "one");
  const two = path.join(root, "two");
  let reads = 0;
  let kept = 0;
  let ancestors = 0;
  let sensitive = true;
  let admit!: (directory: string) => boolean;
  const observer = createInputObserver(() => assert.fail("unexpected change"), {
    caseSensitive(directory) {
      if (directory === path.dirname(root)) ++ancestors;
      if (directory === stable) ++kept;
      if (directory !== branch) return true;
      ++reads;
      return sensitive;
    },
    watch(_root, _notify, _failed, accepts) {
      admit = accepts!;
      return { close() {} };
    },
    poll: () => ({ close() {} }),
  });
  const register = (owner: string, directory: string, name: string) => {
    const file = path.join(directory, name);
    observer.replace(owner, [
      {
        file,
        evidence: {
          identity: file,
          missing: true,
          state: { codec: "predicates", observation: { fileExists: false } },
        },
      },
    ]);
  };
  try {
    observer.open(root, false);
    register(one, branch, "First");
    register(one, branch, "Second");
    register(two, branch, "Third");
    assert.equal(admit(path.join(branch, "second")), false);
    register(two, stable, "Kept");
    register(one, branch, "Fourth");
    assert.equal(reads, 1, "sibling replacement retains the parent policy");
    register(one, stable, "Other");
    sensitive = false;
    register(one, branch, "First");
    assert.equal(reads, 2, "retired directory policy");
    assert.equal(admit(path.join(branch, "first")), true);
    observer.forget(one);
    sensitive = true;
    register(one, branch, "First");
    assert.equal(reads, 3, "forgotten directory policy");
    assert.equal(admit(path.join(branch, "first")), false);
    register(two, stable, "Last");
    assert.equal(kept, 1, "the other branch remained live");
    assert.equal(ancestors, 1, "branches share their live ancestor policy");
  } finally {
    await observer.dispose();
  }
}
