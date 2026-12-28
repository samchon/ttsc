import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies the copy that a build of one named source writes is an output of the
 * project that the response file selects.
 *
 * Such a build compiles into a private directory and copies one file to where
 * the selected project would put it. The project of the working directory gets
 * nothing, so a file at its place is data.
 *
 * 1. Name one source and select another project: the copy at the place of that
 *    project stays quiet, and the file at the other place is reported.
 * 2. Select the project of the working directory: the edit of the response file is
 *    a change of the configuration, and both verdicts change sides.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology resolves the selection from real files and judges edits delivered through recorded watches.
 * @evidence contracts/testing.md#independent-expectations Each project's `outDir` names the place of its copy, and the response file names the project.
 * @evidence contracts/testing.md#distinguishing-cases Both places are judged under both selections, so a copy taken from the operand's directory or from a former selection fails.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary projects and recorded watches. The listing is supplied, so no compiler and no native watch starts.
 */
export async function test_watch_topology_passes_over_the_copy_of_a_positional_build_in_its_project(): Promise<void> {
  const ledger = new TestFailureLedger();
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-response-copy-"),
  );
  const file = (name: string, text: string): string => {
    const location = path.join(root, name);
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.writeFileSync(location, text);
    return location;
  };
  const source = file("view.tsx", "export const view = 1;\n");
  file(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: { outDir: "configured" },
      files: ["view.tsx"],
    }),
  );
  file("other/input.ts", "export const value = 1;\n");
  file(
    "other/tsconfig.json",
    JSON.stringify({
      compilerOptions: { outDir: "products" },
      files: ["input.ts"],
    }),
  );
  const own = file("configured/view.js", "copied product\n");
  const other = file("other/products/view.js", "copied product\n");
  const data = file("other/data.md", "data\n");
  const response = file("flags.rsp", "--project other/tsconfig.json");
  const watch = new AuthoredTopology(
    root,
    () => [source],
    {
      files: [source],
      passthrough: ["@flags.rsp"],
      projectRoot: undefined,
      tsconfig: undefined,
    },
    { event: "change" },
  );
  const read = async (): Promise<void> => {
    watch.topology.refresh(false);
    watch.declare([own, other, data]);
    await watch.topology.whenIdle();
  };
  const judge = async (selection: string, quiet: string): Promise<void> => {
    for (const location of [own, other])
      await ledger.rowAsync(
        `${selection}: ${path.relative(root, location)}`,
        async () => {
          const changes = await watch.edit(location, `${selection}\n`);
          assert.equal(
            changes.some(
              (change) => change.kind === "project" && change.path === location,
            ),
            location !== quiet,
          );
        },
      );
  };
  try {
    // 1.
    await read();
    await judge("the other project is selected", other);

    // 2.
    const edited = await watch.edit(response, "--project tsconfig.json");
    assert.ok(
      edited.some(
        (change) => change.kind === "config" && change.path === response,
      ),
      `the edit of the response file reported ${JSON.stringify(edited)}`,
    );
    await read();
    await watch.editInput(data, "more data\n");
    await judge("the own project is selected", own);
  } finally {
    watch.close();
  }
  ledger.throwIfFailed("the copy of a positional build was misjudged");
}
