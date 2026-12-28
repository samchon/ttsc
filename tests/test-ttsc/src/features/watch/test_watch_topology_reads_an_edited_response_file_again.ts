import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies an edited response file selects the outputs anew, and a selection
 * that cannot be read as a whole is refused.
 *
 * A response file (`@flags.rsp`) can move `outDir`. The watch must report its
 * edit as one of the configuration. The former output directory then holds data
 * like any other. A selection read while the file changes would mix two
 * states.
 *
 * 1. Select an output directory: a file in it stays quiet, and one in the
 *    configured directory is reported.
 * 2. Select another directory: the edit is a change of the configuration. After
 *    the next reading the former output is reported.
 * 3. Delete the response file: the reading fails. Write it again: it succeeds.
 * 4. Change it while the compiler lists the members: the reading fails. The one
 *    after it succeeds, and an edit of the source is reported.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology reads a real response file and judges edits delivered through recorded watches.
 * @evidence contracts/testing.md#independent-expectations The texts of the response file fix which directory holds outputs at each step.
 * @evidence contracts/testing.md#distinguishing-cases One file is an output before the edit and data after it, so a kept selection fails. A missing file and one that changes meanwhile are refused for two reasons.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary project and recorded watches. The listing is supplied, so no compiler and no native watch starts.
 */
export async function test_watch_topology_reads_an_edited_response_file_again(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-response-edit-"),
  );
  const file = (name: string, text: string): string => {
    const location = path.join(root, name);
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.writeFileSync(location, text);
    return location;
  };
  const source = file("view.tsx", "export const view = 1;\n");
  const response = file("flags.rsp", "--outDir selected");
  const configured = file("configured/data.md", "data\n");
  const selected = file("selected/data.md", "data\n");
  file("final/data.md", "data\n");
  file(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: { jsx: "preserve", outDir: "configured" },
      files: ["view.tsx"],
    }),
  );
  let changedMeanwhile = false;
  const watch = new AuthoredTopology(
    root,
    () => {
      if (changedMeanwhile) fs.writeFileSync(response, "--outDir final");
      return [source];
    },
    { passthrough: ["@flags.rsp"] },
    { event: "change" },
  );
  const read = async (): Promise<void> => {
    watch.topology.refresh(false);
    watch.declare([configured, selected]);
    await watch.topology.whenIdle();
  };
  try {
    // 1.
    await read();
    const output = await watch.edit(selected, "one\n");
    assert.deepEqual(
      output.filter((change) => change.kind === "project"),
      [],
    );
    await watch.editInput(configured, "one\n");

    // 2.
    const edited = await watch.edit(response, "--outDir final");
    assert.ok(
      edited.some(
        (change) => change.kind === "config" && change.path === response,
      ),
      `the edit of the response file reported ${JSON.stringify(edited)}`,
    );
    await read();
    await watch.editInput(selected, "two\n");

    // 3.
    fs.unlinkSync(response);
    assert.throws(() => watch.topology.refresh(false), /ENOENT/);
    fs.writeFileSync(response, "--outDir selected");
    watch.topology.refresh(false);

    // 4.
    changedMeanwhile = true;
    assert.throws(
      () => watch.topology.refresh(false),
      /changed after project selection/,
    );
    changedMeanwhile = false;
    fs.writeFileSync(response, "--outDir selected");
    watch.topology.refresh(false);
    const changes = await watch.edit(source, "export const view = 2;\n");
    assert.ok(
      changes.some(
        (change) => change.kind === "compiler" && change.path === source,
      ),
      `the edit of the source reported ${JSON.stringify(changes)}`,
    );
  } finally {
    watch.close();
  }
}
