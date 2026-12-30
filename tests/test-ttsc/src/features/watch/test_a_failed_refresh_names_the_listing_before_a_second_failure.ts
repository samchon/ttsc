import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createCaseSensitivityObservations } from "../../../../../packages/ttsc/src/internal/pathIdentity/createCaseSensitivityObservations";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a refresh that fails twice still tells why the project could not be
 * listed (samchon/ttsc#3980).
 *
 * After a failed build the watch lists the project. If the listing fails, it
 * watches the project's folders instead. A failure of that second step took the
 * place of the first one, and the user never saw what the compiler said.
 *
 * 1. Let only the listing fail: its own error is thrown.
 * 2. Let the watch of the folders fail too: the error names both, the listing
 *    first.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology refreshes after a failed build, and the case reads the error it throws.
 * @evidence contracts/testing.md#independent-expectations The case authors both failures, so it knows their texts and their order.
 * @evidence contracts/testing.md#distinguishing-cases One failure must stay the thrown value itself. Two failures show whether the later one replaces the earlier one.
 * @evidence contracts/testing.md#execution-ownership A source unit with its own temporary project, recorded watches and a supplied listing. It starts no compiler and no process.
 */
export function test_a_failed_refresh_names_the_listing_before_a_second_failure(): void {
  const failures = new TestFailureLedger();
  failures.row("the listing alone", () => {
    const listing = new Error("the compiler is gone");
    assert.throws(
      () => refreshAfterFailedBuild(listing),
      (error) => error === listing,
    );
  });
  failures.row("the listing and the folders", () => {
    const listing = new Error("the compiler is gone");
    const folders = new Error("the drive is gone");
    assert.throws(
      () => refreshAfterFailedBuild(listing, folders),
      (error) => {
        assert.ok(error instanceof AggregateError, String(error));
        assert.deepEqual(error.errors, [listing, folders]);
        assert.match(error.message, /the compiler is gone.*the drive is gone/);
        return true;
      },
    );
  });
  failures.throwIfFailed("a failed refresh hid its first failure");
}

/**
 * Refresh a watch whose first build threw, as the watch loop does.
 *
 * @param listing Thrown by the listing of the project.
 * @param folders Thrown by every step after that listing.
 */
function refreshAfterFailedBuild(listing: Error, folders?: Error): void {
  const cwd = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-unlisted-"),
  );
  TestProject.writeFiles(cwd, {
    "src/main.ts": "export {};\n",
    "tsconfig.json": '{"files":["src/main.ts"]}',
  });
  let broken: Error | undefined;
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    {
      cwd,
      files: [],
      projectRoot: cwd,
      tsconfig: path.join(cwd, "tsconfig.json"),
    },
    {
      onError: (_location, error) => {
        throw error;
      },
      onInputChange: () => undefined,
      onTopologyChange: () => undefined,
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    () => {
      broken = folders;
      throw listing;
    },
    (operations) => {
      if (broken !== undefined) throw broken;
      return createCaseSensitivityObservations(operations);
    },
  );
  try {
    topology.refresh(false, undefined, "reportFollows");
    topology.refresh(true, undefined, "reportFailed");
  } finally {
    broken = undefined;
    topology.close();
  }
}
