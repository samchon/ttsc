import fs from "node:fs";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies `outFile` moves no output: the script beside its source is the
 * output, and the bundle that the option names is ordinary data.
 *
 * The compiler of this version no longer bundles, but old configs still carry
 * the option. A watch that believes it reports every build's own script, and
 * hides a file that another tool writes.
 *
 * 1. Author a project whose config names a bundle.
 * 2. Declare and write the bundle, and require a report.
 * 3. Declare and write the script beside the source, and require silence.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology predicts the outputs of an authored project and answers each write through its public reports.
 * @evidence contracts/testing.md#independent-expectations The compiler has no bundling, so it writes one script for the one source, beside it for want of an `outDir`.
 * @evidence contracts/testing.md#distinguishing-cases The bundle and the script swap their parts under the older meaning of the option.
 * @evidence contracts/testing.md#execution-ownership The unit supplies the members and the file events, and owns its folder. No compiler and no watcher of the system starts.
 */
export async function test_watch_topology_writes_no_bundle_for_a_removed_out_file(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-removed-outfile-layout-"),
  );
  const source = path.join(root, "src", "main.ts");
  fs.mkdirSync(path.dirname(source));
  fs.writeFileSync(source, "export const value = 1;\n");
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { module: "preserve", outFile: "dist/bundle.js" },
      files: ["src/main.ts"],
    }),
  );
  const ledger = new TestFailureLedger();
  const watch = new AuthoredTopology(root, () => [source], { emit: true });
  try {
    watch.topology.refresh(false);
    await ledger.rowAsync("the named bundle", async () => {
      const bundle = path.join(root, "dist", "bundle.js");
      watch.declare([bundle]);
      await watch.editInput(bundle, "external bundle\n");
    });
    await ledger.rowAsync("the script beside its source", () =>
      watch.passesOver(path.join(root, "src", "main.js")),
    );
  } finally {
    watch.close();
  }
  ledger.throwIfFailed("a watch believed a removed option");
}
