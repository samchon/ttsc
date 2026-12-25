import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { DirectoryReadings } from "../../../../../packages/ttsc/src/launcher/internal/watch/DirectoryReadings";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitPastFileTimeSlack } from "../../internal/waitPastFileTimeSlack";

/**
 * Verifies one reading of a directory answers every question of a registration,
 * and nothing it cannot prove.
 *
 * A reading is older than the watch that is opened after it. An entry that came
 * in between was announced to nobody, so an answer from the reading would hide
 * it for good.
 *
 * 1. List a directory twice, and one that cannot be read twice.
 * 2. Ask for entries before and after the reading is settled, by names the listing
 *    decides and by names only the filesystem can.
 * 3. Change, replace and remove what was read before settling it, and settle a
 *    reading that is too young to be proven.
 *
 * @evidence contracts/testing.md#behavioral-verification The readings run over real directories, and their own reader is counted.
 * @evidence contracts/testing.md#independent-expectations The authored entries fix every answer; the counts are the promise of one reading.
 * @evidence contracts/testing.md#distinguishing-cases A directory that stood still against one that gained, lost or replaced an entry or vanished; an exact name against one that differs in case, holds a tilde or is not ASCII; a proven reading against one as young as its directory.
 * @evidence contracts/testing.md#execution-ownership One in-process owner over a test-owned folder; no watcher and no process starts.
 */
export async function test_directory_readings_answer_only_what_they_proved(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-directory-readings-"),
  );
  const at = (...names: string[]): string => path.join(root, ...names);
  for (const directory of ["still", "gains", "replaced", "gone", "empty"])
    fs.mkdirSync(at(directory));
  for (const file of ["still/a.ts", "replaced/a.ts", "gone/a.ts"])
    fs.writeFileSync(at(...file.split("/")), "");
  fs.symlinkSync(at("empty"), at("still", "link"), "junction");
  await waitPastFileTimeSlack(root);

  // 1.
  const reads: string[] = [];
  const readings = new DirectoryReadings(((
    location: string,
    options: { withFileTypes: true },
  ) => {
    reads.push(path.relative(root, location));
    return fs.readdirSync(location, options);
  }) as typeof fs.readdirSync);
  const names = (directory: string): string[] =>
    readings
      .list(at(directory))
      .map((entry) => entry.name)
      .sort();
  for (const directory of ["still", "gains", "replaced", "gone"]) {
    const first = names(directory);
    assert.deepEqual(names(directory), first);
  }
  assert.deepEqual(names("still"), ["a.ts", "link"]);
  assert.throws(() => readings.list(at("missing")), /ENOENT/);
  assert.throws(() => readings.list(at("missing")), /ENOENT/);
  assert.deepEqual(reads.splice(0), [
    "still",
    "gains",
    "replaced",
    "gone",
    "missing",
    "missing",
  ]);
  assert.deepEqual(
    readings.directories.map((directory) => path.relative(root, directory)),
    ["still", "gains", "replaced", "gone"],
  );

  // 2.
  const kind = (...location: string[]): string => {
    const entry = readings.entry(at(...location));
    if (entry === undefined) return "ask";
    if (entry === null) return "nothing";
    return entry.isSymbolicLink() ? "link" : "file";
  };
  assert.equal(readings.stands(at("still")), false);
  assert.equal(kind("still", "a.ts"), "ask", "no watch hears it yet");
  assert.equal(readings.settle(at("still")), false);
  assert.equal(readings.settle(at("still")), false);
  assert.deepEqual(reads, [], "its time proves the reading");
  assert.equal(readings.stands(at("still")), true);
  for (const [name, answer] of [
    ["a.ts", "file"],
    ["link", "link"],
    ["b.ts", "nothing"],
    ["A.ts", "ask"],
    ["PROGRA~1", "ask"],
    ["\u00e4.ts", "ask"],
  ] as const)
    assert.equal(kind("still", name), answer, name);
  assert.equal(kind("unread", "a.ts"), "ask");
  assert.equal(readings.stands(at("unread")), false);

  // 3.
  fs.writeFileSync(at("gains", "late.ts"), "");
  fs.rmSync(at("replaced", "a.ts"));
  fs.mkdirSync(at("replaced", "a.ts"));
  fs.rmSync(at("gone"), { recursive: true });
  for (const directory of ["gains", "replaced", "gone"])
    assert.equal(readings.settle(at(directory)), true, directory);
  assert.deepEqual(reads.splice(0), ["gains", "replaced", "gone"]);
  assert.equal(kind("gains", "late.ts"), "file");
  assert.equal(readings.entry(at("replaced", "a.ts"))?.isDirectory(), true);
  assert.equal(readings.stands(at("gone")), false);
  assert.equal(readings.directories.includes(at("gone")), false);

  // Its time lies within the slack, so it is read again, to the same end.
  fs.writeFileSync(at("empty", "young.ts"), "");
  assert.deepEqual(names("empty"), ["young.ts"]);
  assert.equal(readings.settle(at("empty")), false);
  assert.deepEqual(reads, ["empty", "empty"]);
  assert.equal(kind("empty", "young.ts"), "file");

  // A directory nobody listed is read where it is settled.
  fs.mkdirSync(at("new"));
  assert.equal(readings.settle(at("new")), false);
  assert.equal(readings.stands(at("new")), true);
}
