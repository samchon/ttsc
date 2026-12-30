import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ArtifactFileStates } from "../../../../packages/graph/src/model/ArtifactFileStates";
import { ArtifactInputs } from "../../../../packages/graph/src/model/ArtifactInputs";
import { ArtifactPattern } from "../../../../packages/graph/src/model/ArtifactPattern";
import { projectClockReferences } from "../../../../packages/ttsc/src/plugin/internal/source/projectClockReferences";
import { TestProject } from "../../../utils/src/TestProject";
import { nextFilesystemTick } from "../../../utils/src/internal/nextFilesystemTick";

/**
 * Verifies a session reads a published artifact's inputs only when their
 * metadata moved or cannot stand for the bytes (samchon/ttsc#1976).
 *
 * A session asks whether its artifacts are stale on every request. Each request
 * used to read and hash every declared file, a documentation tree among them.
 *
 * 1. Fingerprint the tree of a pattern twice and expect no read the second time.
 *    An image beside the documents is never read, and its edit moves nothing
 *    (samchon/ttsc#2797).
 * 2. Rewrite one file with the same size and modification time, and expect only
 *    that file to be read and the fingerprint to move.
 * 3. Withhold the clock references and expect every file to be read.
 * 4. Move each metadata field of one known file alone, put its stamps in the tick
 *    of the reference, and write it during its read: each is read again.
 *
 * @evidence contracts/testing.md#behavioral-verification The production fingerprint walks a real tree through the production state owner; only its read and reference operations are wrapped.
 * @evidence contracts/testing.md#independent-expectations Zero reads, one read and one read per file follow from the issue; the fingerprint without a state owner is an independent oracle for each result.
 * @evidence contracts/testing.md#distinguishing-cases Unchanged files, a rewrite that keeps size and modification time, a removed file and a device without a reference are separate rows. The last step differs from a known file in one field at a time, and from a trusted stamp by one nanosecond.
 * @evidence contracts/testing.md#execution-ownership Unit test: the state owner runs in process over a temporary directory; no sidecar or session starts.
 */
export function test_ttscgraph_artifact_inputs_are_read_only_when_their_metadata_moves(): void {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-graph-artifact-states-"),
  );
  const files = ["a.md", "b.MD", "nested/c.md"].map((name) =>
    path.join(root, "docs", name),
  );
  const image = path.join(root, "docs", "nested", "image.png");
  for (const file of [...files, image]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "# one\n");
    fs.utimesSync(file, new Date(0), new Date(0));
  }
  const inputs = {
    directories: [ArtifactPattern.watched("docs/**/*.md", root)!],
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
      ArtifactInputs.fingerprint(inputs, states),
      ArtifactInputs.fingerprint(inputs),
      label,
    );
    assert.deepEqual(reads.sort(), expected.sort(), label);
    return ArtifactInputs.fingerprint(inputs);
  };

  // 1. The first comparison reads, and the next one does not.
  const first = compare("first", [...files]);
  compare("unchanged", []);
  fs.writeFileSync(image, "another image");
  assert.equal(compare("beside the documents", []), first);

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

  // 4. Every field counts, and a stamp of the reference's own tick is no proof.
  const file = files[0]!;
  const known = fs.statSync(file, { bigint: true });
  let reference = known.ctimeNs + 1n;
  let race = false;
  const bounded = new ArtifactFileStates(root, {
    read: (location) => {
      reads.push(location);
      const content = fs.readFileSync(location);
      if (race) fs.writeFileSync(location, "# three\n");
      return content;
    },
    references: () =>
      new Map([
        [known.dev, reference],
        [known.dev + 1n, reference],
      ]),
  });
  const ask = (label: string, expected: number, stats = known) => {
    reads.length = 0;
    bounded.begin();
    bounded.hash(file, stats);
    assert.equal(reads.length, expected, label);
  };
  for (const [field, step] of [
    ["dev", 1n],
    ["ino", 1n],
    ["nlink", 1n],
    ["mode", 1n],
    ["size", 1n],
    ["mtimeNs", -1n],
    ["ctimeNs", -1n],
  ] as const) {
    ask(`first, before another ${field}`, 1);
    ask(`known, before another ${field}`, 0);
    ask(`another ${field}`, 1, {
      ...known,
      [field]: known[field] + step,
    } as fs.BigIntStats);
  }
  // A file one comparison did not ask about is not kept for the next.
  ask("first, before it is left out", 1);
  bounded.begin();
  ask("left out of one comparison", 1);
  reference = known.ctimeNs;
  ask("changed in the reference's tick", 1);
  ask("changed in the reference's tick, again", 1);

  const later = new Date(Date.now() + 3_600_000);
  fs.utimesSync(file, later, later);
  const ahead = fs.statSync(file, { bigint: true });
  reference = ahead.mtimeNs;
  ask("written in the reference's tick", 1, ahead);
  ask("written in the reference's tick, again", 1, ahead);
  reference = ahead.mtimeNs + 1n;
  race = true;
  ask("written during its read", 1, ahead);
  ask("written during its read, again", 1, ahead);
}

/** References minted once the clock has left every stamp written so far. */
function settledReferences(root: string): ReadonlyMap<bigint, bigint> {
  nextFilesystemTick(path.dirname(root));
  return projectClockReferences(root);
}
