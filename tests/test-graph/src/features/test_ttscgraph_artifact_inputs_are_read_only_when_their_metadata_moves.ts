import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ArtifactFileStates } from "../../../../packages/graph/src/model/ArtifactFileStates";
import { fingerprintInputs } from "../../../../packages/graph/src/model/publishedArtifacts";
import { projectClockReferences } from "../../../../packages/ttsc/src/plugin/internal/source/projectClockReferences";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Verifies a session reads a published artifact's inputs only when their
 * metadata moved or cannot stand for the bytes (samchon/ttsc#1976).
 *
 * A session asks whether its artifacts are stale on every request. Each request
 * used to read and hash every declared file, a documentation tree among them.
 *
 * 1. Fingerprint a declared tree twice and expect no read the second time.
 * 2. Rewrite one file with the same size and modification time, and expect only
 *    that file to be read and the fingerprint to move.
 * 3. Withhold the clock references and expect every file to be read.
 *
 * @evidence contracts/testing.md#behavioral-verification The production fingerprint walks a real tree through the production state owner; only its read and reference operations are wrapped.
 * @evidence contracts/testing.md#independent-expectations Zero reads, one read and one read per file follow from the issue; the fingerprint without a state owner is an independent oracle for each result.
 * @evidence contracts/testing.md#distinguishing-cases Unchanged files, a rewrite that keeps size and modification time, a removed file and a device without a reference are separate rows.
 * @evidence contracts/testing.md#execution-ownership Unit test: the state owner runs in process over a temporary directory; no sidecar or session starts.
 */
export function test_ttscgraph_artifact_inputs_are_read_only_when_their_metadata_moves(): void {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-graph-artifact-states-"),
  );
  const files = ["a.md", "b.md", "nested/c.md"].map((name) =>
    path.join(root, "docs", name),
  );
  for (const file of files) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "# one\n");
    fs.utimesSync(file, new Date(0), new Date(0));
  }
  const inputs = {
    directories: [{ path: path.join(root, "docs"), recursive: true }],
    files: [path.join(root, "missing.md")],
  };
  const reads: string[] = [];
  let trusted = true;
  const states = new ArtifactFileStates(root, {
    read: (file) => {
      reads.push(file);
      return fs.readFileSync(file);
    },
    references: (directory) =>
      trusted ? settledReferences(directory) : new Map(),
  });
  const compare = (label: string, expected: string[]) => {
    reads.length = 0;
    assert.equal(
      fingerprintInputs(inputs, states),
      fingerprintInputs(inputs),
      label,
    );
    assert.deepEqual(reads.sort(), expected.sort(), label);
    return fingerprintInputs(inputs);
  };

  // 1. The first comparison reads, and the next one does not.
  const first = compare("first", [...files]);
  compare("unchanged", []);

  // 2. Change time moves although size and modification time are restored.
  fs.writeFileSync(files[0]!, "# two\n");
  fs.utimesSync(files[0]!, new Date(0), new Date(0));
  assert.notEqual(compare("rewritten", [files[0]!]), first);
  compare("settled", []);
  fs.rmSync(files[1]!);
  compare("removed", []);

  // 3. Without a reference no stamp stands for content.
  trusted = false;
  compare("untrusted", [files[0]!, files[2]!]);
}

/** References minted once the clock has left every stamp written so far. */
function settledReferences(root: string): ReadonlyMap<bigint, bigint> {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);
  return projectClockReferences(root);
}
