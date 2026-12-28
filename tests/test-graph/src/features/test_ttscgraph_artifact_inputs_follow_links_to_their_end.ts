import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ArtifactFileStates } from "../../../../packages/graph/src/model/ArtifactFileStates";
import { ArtifactFreshness } from "../../../../packages/graph/src/model/ArtifactFreshness";
import { ArtifactInputs } from "../../../../packages/graph/src/model/ArtifactInputs";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Verifies the inputs of a published set are read through links, once each, and
 * that an input nobody can read is a failure instead of an absence.
 *
 * A documentation folder may link to a folder above it. A walk without an end
 * would hang every request. An unreadable input stated as absent would keep an
 * old set for as long as nobody can read it.
 *
 * 1. Walk a folder whose link leads back to it, with one document that is also
 *    named by itself. Require one reading. Edit the document and require
 *    another state.
 * 2. State a link that leads to itself as a file, as a folder and as an entry of a
 *    folder, and require the system's error each time.
 * 3. Compare a changed source whose physical path is refused, and one whose path
 *    is gone.
 *
 * @evidence contracts/testing.md#behavioral-verification The real fingerprint and growth predicate run over real links; the readings, states and errors are read.
 * @evidence contracts/testing.md#independent-expectations One document has one content to read. ELOOP is the system's answer to a link that leads to itself, and the refused lookup is authored by the test.
 * @evidence contracts/testing.md#distinguishing-cases A link that returns ends the walk, while one that leads nowhere fails it. A refused path contrasts with an absent one, which keeps its own spelling.
 * @evidence contracts/testing.md#execution-ownership In-process calls over one temporary directory with junctions; no sidecar starts.
 */
export function test_ttscgraph_artifact_inputs_follow_links_to_their_end(): void {
  const root = fs.realpathSync.native(TestProject.tmpdir("ttsc-graph-links-"));
  const at = (...names: string[]): string => path.join(root, ...names);
  const document = at("docs", "sale.md");
  try {
    fs.mkdirSync(at("docs", "inner"), { recursive: true });
    fs.writeFileSync(document, "one");
    fs.symlinkSync(at("docs"), at("docs", "inner", "back"), "junction");

    // 1. The link ends the walk, and the document is read once.
    const read: string[] = [];
    const state = () =>
      ArtifactInputs.fingerprint(
        {
          files: [document],
          directories: [{ path: at("docs"), recursive: true }],
        },
        new ArtifactFileStates(root, {
          read: (file) => {
            read.push(file);
            return fs.readFileSync(file);
          },
          references: () => new Map(),
        }),
      );
    const before = state();
    assert.deepEqual(read, [document]);
    assert.equal(state(), before);
    fs.writeFileSync(document, "two");
    assert.notEqual(state(), before);

    // 2. An input that exists and cannot be read.
    fs.mkdirSync(at("broken"));
    const loop = at("broken", "loop");
    fs.symlinkSync(loop, loop, "junction");
    for (const inputs of [
      { files: [loop], directories: [] },
      { files: [], directories: [{ path: loop, recursive: true }] },
      { files: [], directories: [{ path: at("broken"), recursive: true }] },
    ])
      assert.throws(() => ArtifactInputs.fingerprint(inputs), {
        code: "ELOOP",
      });

    // 3. A source whose physical path the system does not tell.
    const grows = (code: string): boolean =>
      ArtifactFreshness.mayGrow(
        {
          pending: {
            sources: [`${root.replaceAll("\\", "/")}/src/*.ts`],
            since: 0,
          },
        },
        [{ project: root, sources: ["src/gone.ts"], complete: false }],
        () => {
          throw Object.assign(new Error(code), { code });
        },
      );
    assert.throws(() => grows("EACCES"), { code: "EACCES" });
    assert.equal(grows("ENOENT"), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
