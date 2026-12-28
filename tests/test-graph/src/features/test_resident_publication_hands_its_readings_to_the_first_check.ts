import assert from "node:assert/strict";
import fs from "node:fs";
import { Session } from "node:inspector/promises";
import path from "node:path";
import { isMainThread } from "node:worker_threads";

import { ArtifactFreshness } from "../../../../packages/graph/src/model/ArtifactFreshness";
import { ArtifactPublication } from "../../../../packages/graph/src/model/ArtifactPublication";
import { TestProject } from "../../../utils/src/TestProject";
import { nextFilesystemTick } from "../../../utils/src/internal/nextFilesystemTick";
import { runCoverageCase } from "../../../utils/src/internal/runCoverageCase";

/**
 * Verifies the first freshness check of a publication reads no input the
 * publication itself read (samchon/ttsc#2923).
 *
 * A publication fingerprints every declared document, and the request after it
 * read all of them again, because only that check began to keep the hashes with
 * their metadata. V8 call counters observe the readings without replacing one.
 *
 * 1. Publish a set declared over two documents whose stamps lie in the past, and
 *    require one reading of each.
 * 2. Check the set and require it current without a reading.
 * 3. Edit one document and require the check to read it alone and find the set
 *    stale.
 *
 * @evidence contracts/testing.md#behavioral-verification The production publication and freshness check run over real files, and Node Inspector counts the calls of the production read operation.
 * @evidence contracts/testing.md#independent-expectations Two documents, no change and one change fix the counts two, zero and one independently of the code; the verdicts are literal.
 * @evidence contracts/testing.md#distinguishing-cases The publication, an unchanged check and a check after an edit differ in what must be read. The owner of the states has its own test for each metadata field.
 * @evidence contracts/testing.md#execution-ownership Unit test: the publisher and its resolver are explicit contracts in this process, the documents lie in a temporary directory, and finally stops profiling and disconnects the inspector.
 */
export async function test_resident_publication_hands_its_readings_to_the_first_check(): Promise<void> {
  if (isMainThread) return runCoverageCase(import.meta.url);
  const cwd = fs.realpathSync.native(
    TestProject.tmpdir("graph-publication-readings-"),
  );
  TestProject.writeFiles(cwd, {
    "docs/one.md": "# one\n",
    "docs/two.md": "# two\n",
  });
  nextFilesystemTick();
  const inspector = new Session();
  inspector.connect();
  let enabled = false;
  let started = false;
  try {
    await inspector.post("Profiler.enable");
    enabled = true;
    await inspector.post("Profiler.startPreciseCoverage", {
      callCount: true,
      detailed: false,
    });
    started = true;
    const readings = async (): Promise<number> => {
      const coverage = await inspector.post("Profiler.takePreciseCoverage");
      const script = coverage.result.find((entry) =>
        entry.url.replaceAll("\\", "/").endsWith("/ArtifactFileStates.ts"),
      );
      const read = script?.functions.find(
        (entry) => entry.functionName === "read",
      );
      return read?.ranges[0]?.count ?? 0;
    };

    // 1. The publication reads both documents.
    const published = await ArtifactPublication.publishResident(
      { cwd, tsconfig: "tsconfig.json" },
      () => ({
        ask: async (verb: string) => ({
          result:
            verb === "project-inputs"
              ? JSON.stringify({ globs: ["docs/*.md"] })
              : "[]",
        }),
        release: async () => undefined,
        close: async () => undefined,
      }),
      {
        resolve: async () => ({
          status: "resolved",
          plugins: [{ binary: "publisher", manifest: "manifest" }],
          isCurrent: async () => true,
          release: async () => undefined,
        }),
        runCommand: async () => {
          throw new Error("an answering daemon must not enter fallback");
        },
      },
    );
    assert.equal(await readings(), 2, "the publication reads each document");

    // 2. The next request takes what the publication read.
    assert.equal(await ArtifactFreshness.isStaleResident(published), false);
    assert.equal(await readings(), 0, "an unchanged document is read again");

    // 3. An edit is read, and only that one.
    fs.writeFileSync(path.join(cwd, "docs", "one.md"), "# edited\n");
    assert.equal(await ArtifactFreshness.isStaleResident(published), true);
    assert.equal(await readings(), 1, "only the edited document is read");
  } finally {
    try {
      try {
        if (started) await inspector.post("Profiler.stopPreciseCoverage");
      } finally {
        if (enabled) await inspector.post("Profiler.disable");
      }
    } finally {
      inspector.disconnect();
    }
  }
}
