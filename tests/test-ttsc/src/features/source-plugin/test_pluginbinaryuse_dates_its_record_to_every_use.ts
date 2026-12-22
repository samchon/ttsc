import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PluginBinaryUse } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBinaryUse";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the record that protects a returned binary carries the time of its
 * latest use.
 *
 * A collector in another container cannot probe this process; it removes the
 * binary once the record is a month old. A second module instance of a process
 * found the record of the first one and returned the binary without dating the
 * record, so a binary handed out a moment ago could be removed.
 *
 * 1. Publish a record, then ask again within a day and after more than a day.
 * 2. Age the record past the limit and retain it through a second instance.
 * 3. Lose the record and retain it again.
 *
 * @evidence contracts/testing.md#behavioral-verification retain and holds run against a real cache entry; the observed results are their answers and the modification time of the one record on disk.
 * @evidence contracts/testing.md#independent-expectations Authored clock values are the expected modification times, and one process owns one record whatever instance asks.
 * @evidence contracts/testing.md#distinguishing-cases A use within a day writes nothing, a later one renews, a second instance renews an aged record before any other question, an unknown or lost record is not held.
 * @evidence contracts/testing.md#execution-ownership The unit passes each instance's reservations and the clock in and writes only below its own temporary folder; nothing starts.
 */
export function test_pluginbinaryuse_dates_its_record_to_every_use(): void {
  const entry = TestProject.physicalPath(TestProject.tmpdir("ttsc-binary-"));
  const users = path.join(entry, ".binary-users");
  const day = 24 * 60 * 60 * 1000;
  const start = Date.UTC(2020, 0, 1);
  const first: Parameters<typeof PluginBinaryUse.retain>[1] = new Map();
  const second: typeof first = new Map();
  const record = (): string => {
    const tokens = fs.readdirSync(users);
    assert.equal(tokens.length, 1, "one process, one record");
    const files = fs.readdirSync(path.join(users, tokens[0]!));
    assert.equal(files.length, 1);
    return path.join(users, tokens[0]!, files[0]!);
  };
  const used = (): number => Math.round(fs.statSync(record()).mtimeMs);
  const age = (time: number): void =>
    fs.utimesSync(record(), new Date(time), new Date(time));

  assert.equal(PluginBinaryUse.holds(entry, first, start), false);
  assert.equal(fs.existsSync(users), false, "a question publishes nothing");
  PluginBinaryUse.retain(entry, first, start);
  age(start);

  assert.equal(PluginBinaryUse.holds(entry, first, start + day), true);
  assert.equal(used(), start, "a use within a day writes nothing");
  assert.equal(PluginBinaryUse.holds(entry, first, start + day + 1), true);
  assert.equal(used(), start + day + 1, "a later use dates the record");
  age(start);
  assert.equal(PluginBinaryUse.holds(entry, first, start + day + 2), true);
  assert.equal(used(), start, "the day counts from the latest writing");
  age(start + day + 1);

  const late = start + 60 * day;
  assert.equal(PluginBinaryUse.holds(entry, second, late), false);
  assert.equal(
    used(),
    start + day + 1,
    "an instance without it renews nothing",
  );
  PluginBinaryUse.retain(entry, second, late);
  assert.equal(used(), late, "a second instance dates the record it found");
  assert.equal(PluginBinaryUse.holds(entry, second, late + day), true);
  assert.equal(used(), late, "the renewal counts as this instance's own");

  fs.rmSync(path.dirname(record()), { recursive: true });
  assert.equal(PluginBinaryUse.holds(entry, first, late), false);
  PluginBinaryUse.retain(entry, first, late);
  assert.equal(PluginBinaryUse.holds(entry, second, late), true);
  assert.ok(record());
}
