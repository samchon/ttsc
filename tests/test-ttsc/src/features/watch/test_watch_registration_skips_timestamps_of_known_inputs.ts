import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { registeredDirectoriesMayHoldInputs } from "../../../../../packages/ttsc/src/launcher/internal/watch/registeredDirectoriesMayHoldInputs";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies registration probes only candidates outside the tracked set.
 *
 * 1. Inspect a directory with one known source and count timestamp requests.
 * 2. Add an unknown source and require its timestamp to trigger a listing.
 *
 * @evidence contracts/testing.md#behavioral-verification The registration walk reads a real directory with a counting timestamp provider.
 * @evidence contracts/testing.md#independent-expectations A known member can never be a missing input. Only the added source needs its time checked.
 * @evidence contracts/testing.md#distinguishing-cases The first inspection needs no listing or probe. The second needs both.
 * @evidence contracts/testing.md#execution-ownership The watch unit runner discovers this entry. It starts no compiler or watcher.
 */
export function test_watch_registration_skips_timestamps_of_known_inputs(): void {
  const root = TestProject.tmpdir("ttsc-registration-known-");
  const known = path.join(root, "known.ts");
  const added = path.join(root, "added.ts");
  const probes: string[] = [];
  const inspect = () =>
    registeredDirectoriesMayHoldInputs({
      directories: [root],
      recursive: true,
      settled: () => false,
      known: (file) => file === known,
      readable: () => true,
      changedAt: (file) => {
        probes.push(file);
        return 2000;
      },
      since: 1000,
    });
  fs.writeFileSync(known, "");
  assert.equal(inspect(), false);
  assert.deepEqual(probes, []);
  fs.writeFileSync(added, "");
  assert.equal(inspect(), true);
  assert.deepEqual(probes, [added]);
}
