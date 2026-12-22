import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { collectClockProbes } from "../../../../../packages/ttsc/src/plugin/internal/source/collectClockProbes";
import { TestProject } from "../../../../utils/src/TestProject";
import { withoutSystemTemp } from "../../../../utils/src/withoutSystemTemp";

/**
 * Verifies the clock probes of killed processes are collected, each directory
 * once in a process.
 *
 * A process killed between writing and removing its probe left the file in the
 * system temporary folder for good.
 *
 * 1. Ten minutes after two probes were written, both are gone, while a younger
 *    probe, another file and a directory of a probe's name stay.
 * 2. A second look at the directory removes nothing, even a year later.
 * 3. A missing directory is no error.
 * 4. The first clock reference minted in a user's shared directory collects what
 *    lies there and leaves none of its own.
 *
 * @evidence contracts/testing.md#behavioral-verification The collection runs over real files with real stamps, and the listing shows what it removed.
 * @evidence contracts/testing.md#independent-expectations The ages are set by the case, one second on each side of ten minutes.
 * @evidence contracts/testing.md#distinguishing-cases Old and young probes, a foreign name of the same age, a directory and a repeated call separate the rules.
 * @evidence contracts/testing.md#execution-ownership The case owns its directory and starts nothing; the clock is a parameter.
 */
export function test_clock_probes_of_killed_processes_are_collected_once(): void {
  const root = TestProject.tmpdir("ttsc-clock-probes-");
  const now = 1_800_000_000_000;
  const write = (name: string, age: number): void => {
    const file = path.join(root, name);
    fs.writeFileSync(file, "");
    const stamp = new Date(now - age);
    fs.utimesSync(file, stamp, stamp);
  };
  const minute = 60 * 1000;
  write("clock-0a1b2c3d-1111-4222-8333-444455556666.probe", 10 * minute);
  write("clock-00ff.probe", 24 * 60 * minute);
  write("clock-aa.probe", 10 * minute - 1000);
  write("unrelated.probe", 24 * 60 * minute);
  fs.mkdirSync(path.join(root, "clock-dd.probe"));
  fs.utimesSync(path.join(root, "clock-dd.probe"), new Date(0), new Date(0));

  const kept = ["clock-aa.probe", "clock-dd.probe", "unrelated.probe"];
  collectClockProbes(root, now);
  assert.deepEqual(fs.readdirSync(root).sort(), kept);

  collectClockProbes(root, now + 365 * 24 * 60 * minute);
  assert.deepEqual(
    fs.readdirSync(root).sort(),
    kept,
    "a process collects a directory once",
  );

  collectClockProbes(path.join(root, "missing"), now);

  // The first mint in the shared directory of this user collects it.
  const project = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-clock-mint-"),
  );
  const uid = process.getuid?.();
  const shared = path.join(
    project,
    "node_modules/.cache/ttsc/temp",
    `ttsc-clock-references${uid === undefined ? "" : `-${uid}`}`,
  );
  fs.mkdirSync(shared, { mode: 0o700, recursive: true });
  const left = path.join(shared, "clock-ab.probe");
  fs.writeFileSync(left, "");
  fs.utimesSync(left, new Date(1000), new Date(1000));
  const { references } = withoutSystemTemp(() =>
    PluginContentIdentities.temporaryReference(project, new Map()),
  );
  assert.equal(references.size, 1);
  assert.deepEqual(fs.readdirSync(shared), []);
}
