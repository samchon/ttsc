import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { collectProjectInputHashSnapshot } from "../../../../../packages/unplugin/src/core/transform/project/collectProjectInputHashSnapshot";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies two walks that share one observation read a file of both once, and
 * read it again if it changed in between.
 *
 * The released Metro adapter hashes a workspace and each project in it. Without
 * the shared observation it reads every project twice at each start, and with a
 * stale one it would keep the key of an older source.
 *
 * 1. Walk a workspace, then a project in it, with one shared observation.
 * 2. Walk both again, and change a source between the two.
 * 3. Walk both without sharing anything.
 *
 * @evidence contracts/testing.md#behavioral-verification The real walks run over real files through a view that lists each read.
 * @evidence contracts/testing.md#independent-expectations The test wrote two sources, of which the project holds one, and Node hashes their texts.
 * @evidence contracts/testing.md#distinguishing-cases A shared against no observation, and an unchanged against a changed source of both walks.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary workspace. No bundler and no compiler run.
 */
export function test_overlapping_walks_read_an_unchanged_file_once(): void {
  const sources = {
    "main.ts": "export const main = 1;\n",
    "project/inner.ts": "export const inner = 1;\n",
  };
  const root = TestProject.physicalPath(TestProject.createProject(sources));
  const project = path.join(root, "project");
  const inner = path.join(project, "inner.ts");
  const sha256 = (text: string): string =>
    createHash("sha256").update(text).digest("hex");
  const reads: string[] = [];
  const walk = (
    folder: string,
    shared?: Map<string, { hash: string; signature: string }>,
  ) => {
    reads.length = 0;
    const snapshot = collectProjectInputHashSnapshot(
      folder,
      undefined,
      {
        ...DEFAULT_FILESYSTEM_OPERATIONS,
        readFile: (file) => {
          reads.push(path.relative(root, file).replaceAll("\\", "/"));
          return DEFAULT_FILESYSTEM_OPERATIONS.readFile(file);
        },
      },
      undefined,
      shared,
    );
    assert.equal(snapshot.complete, true);
    return { hashes: snapshot.hashes, reads: [...reads].sort() };
  };
  const workspace = {
    hashes: {
      "main.ts": sha256(sources["main.ts"]),
      "project/inner.ts": sha256(sources["project/inner.ts"]),
    },
    reads: ["main.ts", "project/inner.ts"],
  };
  const hashes = { "inner.ts": sha256(sources["project/inner.ts"]) };

  const ledger = new TestFailureLedger();
  ledger.row("no shared observation", () => {
    assert.deepEqual(walk(root), workspace);
    assert.deepEqual(walk(project), { hashes, reads: ["project/inner.ts"] });
  });
  ledger.row("an unchanged source", () => {
    const shared = new Map();
    assert.deepEqual(walk(root, shared), workspace);
    assert.deepEqual(walk(project, shared), { hashes, reads: [] });
  });
  ledger.row("a source that changed in between", () => {
    const shared = new Map();
    assert.deepEqual(walk(root, shared), workspace);
    const changed = "export const inner = 'changed';\n";
    fs.writeFileSync(inner, changed);
    assert.deepEqual(walk(project, shared), {
      hashes: { "inner.ts": sha256(changed) },
      reads: ["project/inner.ts"],
    });
  });
  ledger.throwIfFailed("walks that share an observation");
}
