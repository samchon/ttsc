import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import { DirectoryReadings } from "../../../../../packages/ttsc/src/launcher/internal/watch/DirectoryReadings";
import { IncludedDirectories } from "../../../../../packages/ttsc/src/launcher/internal/watch/IncludedDirectories";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitPastFileTimeSlack } from "../../internal/waitPastFileTimeSlack";

/**
 * Verifies the walk of the `include` patterns finds a directory that is newer
 * than the listing it shares with others.
 *
 * The walk takes the listings that a look before it left. One that hides a new
 * directory leaves the sources in it without a watch.
 *
 * 1. Walk a tree with nested, empty and linked directories: each is named.
 * 2. Add a directory after that listing: the next question names it alone, and
 *    the one after it names nothing.
 *
 * @evidence contracts/testing.md#behavioral-verification The real config reader and the real walk run over real directories and share one real set of listings.
 * @evidence contracts/testing.md#independent-expectations The authored tree fixes the directories of each answer.
 * @evidence contracts/testing.md#distinguishing-cases A directory made after the listing stands against those in it, which are not named again.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary tree; no compiler or watcher starts.
 */
export async function test_included_directories_find_what_an_older_listing_misses(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-included-late-"),
  );
  const at = (...names: string[]): string => path.join(root, ...names);
  for (const directory of [
    at("app", "src", "a", "b"),
    at("app", "src", "empty"),
    at("outside"),
  ])
    fs.mkdirSync(directory, { recursive: true });
  fs.symlinkSync(at("outside"), at("app", "src", "linked"), "junction");
  const tsconfig = at("app", "tsconfig.json");
  fs.writeFileSync(tsconfig, JSON.stringify({ include: ["src"] }));
  await waitPastFileTimeSlack(root);

  const readings = new DirectoryReadings();
  const roots = new IncludedDirectories(
    [readProjectConfig({ cwd: at("app"), tsconfig })],
    () => false,
    readings,
  );
  const next = (): string[] =>
    roots
      .next(readings)
      .map(({ directory }) =>
        path.relative(root, directory).replaceAll("\\", "/"),
      )
      .sort();
  assert.deepEqual(next(), [
    "app/src",
    "app/src/a",
    "app/src/a/b",
    "app/src/empty",
    "app/src/linked",
  ]);
  fs.mkdirSync(at("app", "src", "late"));
  assert.deepEqual(next(), ["app/src/late"]);
  assert.deepEqual(next(), []);
}
