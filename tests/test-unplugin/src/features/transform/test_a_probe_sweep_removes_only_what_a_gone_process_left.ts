import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ProcessIdentity } from "../../../../../packages/ttsc/src/system/process/ProcessIdentity";
import { sweepAbandonedWatchProbes } from "../../../../../packages/unplugin/src/core/transform/tracker/broker/sweepAbandonedWatchProbes";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the sweep of abandoned watch probes: which directories of the shared
 * cache it removes.
 *
 * The cache holds probes of many processes and directories of other tools.
 * Removing one too many takes a live watch's probe, and removing none lets
 * every crash leave a directory for good (samchon/ttsc#1483).
 *
 * 1. Sweep probes of gone and live owners beside malformed and foreign names, and
 *    compare what remains.
 * 2. Sweep again beside a probe of another process table, used just now.
 * 3. Sweep a directory that does not exist.
 *
 * @evidence contracts/testing.md#behavioral-verification The sweep runs over real directories; which process ended is supplied in step 1 and asked of the system in step 2.
 * @evidence contracts/testing.md#independent-expectations The remaining names are written by hand from the documented naming rule.
 * @evidence contracts/testing.md#distinguishing-cases A gone, a live and this process's own id, a missing id, a padded one, one with a letter, a foreign prefix, and an owner whose process this system cannot see.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a private directory. No process runs.
 */
export function test_a_probe_sweep_removes_only_what_a_gone_process_left(): void {
  const parent = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-unplugin-probe-sweep-"),
  );
  const cache = path.join(parent, "cache");
  const own = `probe-${ProcessIdentity.name()}`;
  const make = (...directories: string[]): void =>
    TestProject.writeFiles(
      cache,
      Object.fromEntries(directories.map((name) => [`${name}/kept`, ""])),
    );
  const gone = (owner: string, directory: string): boolean => {
    assert.notEqual(
      owner,
      ProcessIdentity.name(),
      "it never asks about itself",
    );
    assert.ok(fs.statSync(directory).isDirectory(), "its age can be read");
    return owner === "41" || owner === "41-0123abcd-8812";
  };

  // 1. Watch probes, by their own prefix.
  make("probe-41", "probe-42", "probe-041", "probe-41x", "clock-41");
  make("probe-41-0123abcd-8812", own, "probe-");
  sweepAbandonedWatchProbes(cache, "probe-", gone);
  assert.deepEqual(
    fs.readdirSync(cache).sort(),
    ["probe-42", "probe-041", "probe-41x", "clock-41", own, "probe-"].sort(),
  );

  // 2. A live owner of another process table keeps what it used within a day.
  const elsewhere = `probe-${ProcessIdentity.name({
    hostname: "elsewhere",
    pid: 0x7fffffff,
    scope: "another table",
  })}`;
  make(elsewhere);
  sweepAbandonedWatchProbes(cache, "probe-");
  assert.ok(fs.readdirSync(cache).includes(elsewhere));

  // 3. A cache nobody made yet holds nothing to remove.
  sweepAbandonedWatchProbes(path.join(parent, "missing"), "probe-", gone);
}
