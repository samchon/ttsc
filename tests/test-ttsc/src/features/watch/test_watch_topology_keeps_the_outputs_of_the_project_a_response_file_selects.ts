import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies a project that a response file selects, and each project it
 * references, keep their own outputs.
 *
 * `@flags.rsp` can hold `--project`. The outputs then belong to the selected
 * project, not to the one of the working directory, although relative options
 * still start there. After another selection they are data.
 *
 * 1. Select another project with a reference: the products of both stay quiet, and
 *    their data and the products of the unselected project are reported.
 * 2. Select the project of the working directory: the edit is a change of the
 *    configuration. The first edit of a former product names that file alone.
 * 3. Every former product is reported, and the product of the newly selected
 *    project stays quiet.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology resolves the selection and the references from real files and judges edits delivered through recorded watches.
 * @evidence contracts/testing.md#independent-expectations Each project's own `outDir` fixes which of its files is a product, and the selection fixes which projects are built.
 * @evidence contracts/testing.md#distinguishing-cases Each project has a product and a twin that is data. The same files change their verdict with the selection, so a kept or a mixed selection fails.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary projects and recorded watches. The listing is supplied, so no compiler and no native watch starts.
 */
export async function test_watch_topology_keeps_the_outputs_of_the_project_a_response_file_selects(): Promise<void> {
  const ledger = new TestFailureLedger();
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-response-project-"),
  );
  const file = (name: string, text: string): string => {
    const location = path.join(root, name);
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.writeFileSync(location, text);
    return location;
  };
  const project = (
    name: string,
    outDir: string,
    references: { path: string }[] = [],
  ) => ({
    root: path.join(root, name),
    source: file(path.join(name, "input.ts"), "export const value = 1;\n"),
    data: file(path.join(name, "data.md"), "data\n"),
    product: file(path.join(name, outDir, "data.md"), "product\n"),
    config: file(
      path.join(name, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { outDir },
        files: ["input.ts"],
        references,
      }),
    ),
  });
  const own = project("", "configured");
  const other = project("other", "products", [{ path: "../child" }]);
  const child = project("child", "products");
  const response = file("flags.rsp", "--project other/tsconfig.json");
  const watch = new AuthoredTopology(
    root,
    (selected, options) => {
      const listed = [own, other, child].find(
        (candidate) => candidate.root === selected.root,
      );
      assert.ok(listed, `the watch listed ${selected.root}`);
      assert.equal(options.compilerArgsCwd, root);
      assert.equal(options.pinCompilerProject, true);
      assert.deepEqual(options.passthrough, ["@flags.rsp"]);
      return [listed.source];
    },
    {
      passthrough: ["@flags.rsp"],
      projectRoot: undefined,
      tsconfig: undefined,
    },
    { event: "change" },
  );
  const inputs = [
    own.product,
    other.data,
    other.product,
    child.data,
    child.product,
  ];
  const read = async (): Promise<void> => {
    watch.topology.refresh(false);
    watch.declare(inputs);
    await watch.topology.whenIdle();
  };
  let revision = 0;
  const judge = async (
    selection: string,
    table: readonly (readonly [location: string, reported: boolean])[],
  ): Promise<void> => {
    for (const [location, reported] of table)
      await ledger.rowAsync(
        `${selection}: ${path.relative(root, location)}`,
        async () => {
          const changes = await watch.edit(location, `edit ${++revision}\n`);
          assert.equal(
            changes.some(
              (change) => change.kind === "project" && change.path === location,
            ),
            reported,
          );
        },
      );
  };
  try {
    // 1.
    await read();
    await judge("the other project is selected", [
      [own.product, true],
      [other.data, true],
      [other.product, false],
      [child.data, true],
      [child.product, false],
    ]);

    // 2.
    const edited = await watch.edit(response, "--project tsconfig.json");
    assert.ok(
      edited.some(
        (change) => change.kind === "config" && change.path === response,
      ),
      `the edit of the response file reported ${JSON.stringify(edited)}`,
    );
    await read();
    // The reading itself made the former products data (samchon/ttsc#3765), so
    // the first edit of one names no other.
    await ledger.rowAsync("the first edit of a former product", async () =>
      assert.deepEqual(
        (await watch.edit(other.product, "now data\n")).filter(
          (change) => change.kind === "project",
        ),
        [{ kind: "project", path: other.product }],
      ),
    );

    // 3.
    await judge("the own project is selected", [
      [other.product, true],
      [child.product, true],
      [own.product, false],
    ]);
  } finally {
    watch.close();
  }
  ledger.throwIfFailed("a selected project lost its own outputs");
}
