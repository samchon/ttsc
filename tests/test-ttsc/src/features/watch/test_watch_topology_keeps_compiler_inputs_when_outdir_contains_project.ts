import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies an output directory containing the project cannot erase its compiler
 * watch inputs.
 *
 * Directory-level output exclusion is sound only for a product-only subtree.
 * The project root and its ancestors also contain source files, so applying
 * that exclusion there leaves no watcher of a source's directory on POSIX and
 * no tracked-file match behind the recursive watcher on Windows.
 *
 * 1. Model output at the project root and prove source edits remain live. Model
 *    output at the project's parent and prove the same boundary.
 * 2. Put a source inside a descendant output directory and retain it.
 * 3. Keep a product-only output subtree unchanged. Keep the no-emit lane
 *    unchanged.
 * 4. In every case, keep an authored JavaScript output-shaped path quiet.
 *
 * @evidence contracts/testing.md#behavioral-verification Actual WatchTopology consumes five authored output layouts and explicitly supplied source membership: a source edit reaches the compiler lane, authored JavaScript attention adds no compiler change, and declared project inputs inside overlapping output trees still report. No compiler emits these files; the no-emit control has no inferred JavaScript product.
 * @evidence contracts/testing.md#independent-expectations Authored outDir values, explicit main.ts membership and literal declared-input/output-shaped paths define the source-unit inputs. Compiler change count stays equal after the JavaScript write and project count rises after the declared edit, independently of topology output.
 * @evidence contracts/testing.md#distinguishing-cases The five layouts differ only in where the output tree sits relative to the project: containing the project root, containing its parent, overlapping the source directory, a product-only subtree and no emit. The product-only subtree and the no-emit lane are the controls that must behave as before; a case without a declared project input skips the project lane assertion.
 * @evidence contracts/testing.md#execution-ownership Actual source WatchTopology consumes the explicitly authored main.ts compiler member and actual config/output/physical-path decisions. Recorded source-adapter operations own notification and handle lifetimes without a native subscription or compiler child. The retained E2E owns native population and delivery until a shared corpus replaces it.
 */
export const test_watch_topology_keeps_compiler_inputs_when_outdir_contains_project =
  async (): Promise<void> => {
    const ledger = new TestFailureLedger();
    for (const test of [
      {
        emit: true,
        name: "project root",
        outDir: ".",
        projectInput: (root: string) => path.join(root, "external.json"),
        output: (container: string, root: string) =>
          path.join(root, "src", "main.js"),
      },
      {
        emit: true,
        name: "project ancestor",
        outDir: "..",
        projectInput: (root: string) => path.join(root, "external.json"),
        output: (container: string) => path.join(container, "src", "main.js"),
      },
      {
        emit: true,
        name: "source-overlapping output subtree",
        outDir: "src",
        projectInput: (root: string) => path.join(root, "src", "external.json"),
        output: (_container: string, root: string) =>
          path.join(root, "src", "src", "main.js"),
      },
      {
        emit: true,
        name: "proper output subtree",
        outDir: "dist",
        projectInput: undefined,
        output: (_container: string, root: string) =>
          path.join(root, "dist", "src", "main.js"),
      },
      {
        emit: false,
        name: "no emit",
        outDir: ".",
        projectInput: (root: string) => path.join(root, "external.json"),
        output: (_container: string, root: string) =>
          path.join(root, "src", "main.js"),
      },
    ] as const) {
      await ledger.rowAsync(test.name, async () => {
        const container = TestProject.physicalPath(
          TestProject.tmpdir("ttsc-compiler-outdir-watch-"),
        );
        const root = path.join(container, "project");
        const source = path.join(root, "src", "main.ts");
        fs.mkdirSync(path.dirname(source), { recursive: true });
        fs.writeFileSync(source, "export const value = 1;\n", "utf8");
        fs.writeFileSync(
          path.join(root, "tsconfig.json"),
          JSON.stringify({
            compilerOptions: { outDir: test.outDir, rootDir: "." },
            files: ["src/main.ts"],
          }),
          "utf8",
        );
        const projectInput = test.projectInput?.(root);
        if (projectInput !== undefined)
          fs.writeFileSync(projectInput, '{"external":false}\n', "utf8");

        const watch = new AuthoredTopology(root, () => [source], {
          emit: test.emit,
        });
        try {
          watch.topology.refresh(false);
          const edited = await watch.edit(source, "export const value = 2;\n");
          assert.ok(
            edited.some(
              (change) => change.kind === "compiler" && change.path === source,
            ),
            `the source edit reported ${JSON.stringify(edited)}`,
          );
          const emitted = await watch.edit(
            test.output(container, root),
            "export const value = 2;\n",
            true,
          );
          assert.deepEqual(
            emitted.filter((change) => change.kind === "compiler"),
            [],
            "emitted JavaScript asked for another build",
          );
          if (projectInput === undefined) return;
          watch.declare([projectInput]);
          await watch.topology.whenIdle();
          const declared = await watch.edit(
            projectInput,
            '{"external":true}\n',
          );
          assert.ok(
            declared.some((change) => change.kind === "project"),
            "a declared input between the outputs was not heard",
          );
        } finally {
          watch.close();
        }
      });
    }
    ledger.throwIfFailed("an output directory hid an input");
  };
