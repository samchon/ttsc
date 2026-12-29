import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { touchPluginCacheEntryInUse } from "../../../../../packages/ttsc/src/plugin/internal/source/touchPluginCacheEntryInUse";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a use of a cached plugin is written once and then stands for the
 * uses that follow it.
 *
 * Every cycle of a watch reports the use of each resident plugin. The record
 * was replaced on every report, although no collector tells apart uses minutes
 * from each other (samchon/ttsc#3578).
 *
 * 1. Report a use a minute after the recorded one: the record stays as it is.
 * 2. Report a use a day after it, and one before it, as a clock set back does: the
 *    record takes the time of the report.
 * 3. Report a binary without a record and one whose record is a directory: nothing
 *    is created.
 *
 * @evidence contracts/testing.md#behavioral-verification The shipped function runs over real cache entries, and the bytes of each record are read back.
 * @evidence contracts/testing.md#independent-expectations The ages are authored a minute and a day apart, far from either side of the interval, and no interval is read from the product.
 * @evidence contracts/testing.md#distinguishing-cases The same entry differs only in the recorded time; a writer without a condition fails the first step and one that never writes fails the second.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned directory; nothing is built or started.
 */
export function test_touchplugincacheentryinuse_keeps_a_recent_use(): void {
  const root = TestProject.tmpdir("ttsc-touch-use-");
  const entry = (name: string): { binary: string; record: string } => {
    const directory = path.join(root, name);
    fs.mkdirSync(directory);
    return {
      binary: path.join(directory, "plugin"),
      record: path.join(directory, ".last-used"),
    };
  };
  const minute = 60_000;
  const day = 24 * 60 * minute;

  // 1.
  const recent = entry("recent");
  const used = `${Date.now() - minute}\n`;
  fs.writeFileSync(recent.record, used);
  touchPluginCacheEntryInUse(recent.binary);
  assert.equal(
    fs.readFileSync(recent.record, "utf8"),
    used,
    "a recent use was written again",
  );

  // 2.
  for (const [name, age] of [
    ["old", day],
    ["future", -day],
  ] as const) {
    const { binary, record } = entry(name);
    const before = Date.now();
    fs.writeFileSync(record, `${before - age}\n`);
    touchPluginCacheEntryInUse(binary);
    const written = fs.readFileSync(record, "utf8");
    assert.match(written, /^\d+\n$/);
    assert.ok(Number(written) >= before, `${name}: ${written}`);
    assert.ok(Number(written) <= Date.now(), `${name}: ${written}`);
  }

  // 3.
  const unmanaged = entry("unmanaged");
  touchPluginCacheEntryInUse(unmanaged.binary);
  assert.deepEqual(fs.readdirSync(path.dirname(unmanaged.binary)), []);
  const blocked = entry("blocked");
  fs.mkdirSync(blocked.record);
  touchPluginCacheEntryInUse(blocked.binary);
  assert.deepEqual(fs.readdirSync(path.dirname(blocked.binary)), [
    ".last-used",
  ]);
}
