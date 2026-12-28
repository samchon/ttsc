import fs from "node:fs";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies a watch takes the copy of a JSON member for an output, like the
 * script beside it, and hears any other data in the same directory.
 *
 * The output directory lies above the project here, so nothing but the name of
 * the copy tells it from data that a plugin reads there.
 *
 * 1. Author a script and a JSON file as members, written to the parent of the
 *    project.
 * 2. Declare and write each output, and require silence.
 * 3. Declare and write other data beside them, and require a report.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology predicts the outputs of an authored project and answers each write through its public reports.
 * @evidence contracts/testing.md#independent-expectations The compiler keeps the place of each member below the output directory. A module kind of Node resolves JSON without `resolveJsonModule` (samchon/ttsc#2751).
 * @evidence contracts/testing.md#distinguishing-cases The copy and the other data are JSON files of one directory and differ in their name.
 * @evidence contracts/testing.md#execution-ownership The unit supplies the members and the file events, and owns its folder. No compiler and no watcher of the system starts.
 */
export async function test_watch_topology_passes_over_the_copy_of_a_json_member(): Promise<void> {
  const container = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-json-copy-product-"),
  );
  const root = path.join(container, "project");
  const source = path.join(root, "src", "main.ts");
  const json = path.join(root, "src", "data.json");
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, "export const value = 1;\n");
  fs.writeFileSync(json, '{"value":1}\n');
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { module: "nodenext", outDir: ".." },
      files: ["src/main.ts", "src/data.json"],
    }),
  );
  const ledger = new TestFailureLedger();
  const watch = new AuthoredTopology(root, () => [source, json], {
    emit: true,
  });
  try {
    watch.topology.refresh(false);
    for (const name of ["main.js", "data.json"])
      await ledger.rowAsync(`the output ${name}`, () =>
        watch.passesOver(path.join(container, "src", name)),
      );
    await ledger.rowAsync("other data", async () => {
      const data = path.join(container, "src", "external.json");
      watch.declare([data]);
      await watch.editInput(data, "external data\n");
    });
  } finally {
    watch.close();
  }
  ledger.throwIfFailed("a watch mixed up a copied member and data");
}
