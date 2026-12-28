import fs from "node:fs";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies a watch expects the outputs of a source outside `rootDir` beside
 * that source.
 *
 * The compiler reports such a source and still emits it, beside itself, since
 * it has no place below the output directory. A watch that expects nothing
 * there builds again after every failing build.
 *
 * 1. Author a project with a source outside its `rootDir`, and with scripts,
 *    declarations and maps in directories of their own.
 * 2. Declare and write each output beside the outside source, and require
 *    silence.
 * 3. Declare and write a JSON file of the same name, and require a report.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology predicts the outputs of an authored project and answers each write through its public reports.
 * @evidence contracts/testing.md#independent-expectations The compiler emits a source outside its root in place, one file for each kind of output that the options ask for.
 * @evidence contracts/testing.md#distinguishing-cases The four outputs and the data share directory and name and differ in the extension.
 * @evidence contracts/testing.md#execution-ownership The unit supplies the members and the file events, and owns its folder. No compiler and no watcher of the system starts.
 */
export async function test_watch_topology_passes_over_the_outputs_of_a_source_outside_its_root(): Promise<void> {
  const container = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-out-of-root-recovery-"),
  );
  const root = path.join(container, "project");
  const source = path.join(root, "src", "main.ts");
  const outside = path.join(container, "external");
  const external = path.join(outside, "external.ts");
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.mkdirSync(outside);
  fs.writeFileSync(source, "export const value = 1;\n");
  fs.writeFileSync(external, "export const external = 1;\n");
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        declaration: true,
        declarationDir: "types",
        declarationMap: true,
        outDir: "dist",
        rootDir: "src",
        sourceMap: true,
      },
      files: ["src/main.ts", "../external/external.ts"],
    }),
  );
  const ledger = new TestFailureLedger();
  const watch = new AuthoredTopology(root, () => [source, external], {
    emit: true,
  });
  try {
    watch.topology.refresh(false);
    for (const extension of [".js", ".js.map", ".d.ts", ".d.ts.map"])
      await ledger.rowAsync(`the output ${extension}`, () =>
        watch.passesOver(path.join(outside, `external${extension}`)),
      );
    await ledger.rowAsync("other data", async () => {
      const data = path.join(outside, "external.json");
      watch.declare([data]);
      await watch.editInput(data, '{"external":true}\n');
    });
  } finally {
    watch.close();
  }
  ledger.throwIfFailed("a watch mixed up an output in place and data");
}
