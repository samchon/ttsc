import fs from "node:fs";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies a relative `outDir` of the launcher starts at the directory where
 * it was called, and a relative path in the compiler's arguments at the
 * project.
 *
 * The launcher resolves its own option and starts the compiler in the project.
 * Read from one directory alone, one kind of output lies where the watch does
 * not expect it, and each build asks for the next one.
 *
 * 1. Call the launcher above the project with an `outDir`, and pass a declaration
 *    directory and a build info file to the compiler.
 * 2. Declare and write each output at its place, and require silence.
 * 3. Declare and write other data beside the build info, and require a report.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology joins both kinds of options and answers each write through its public reports.
 * @evidence contracts/testing.md#independent-expectations The script lies below the calling directory, the declaration and the build info below the project. Each path is written out.
 * @evidence contracts/testing.md#distinguishing-cases The two directories differ, so a path read from the wrong one names a file that nobody writes. The other data shares the directory of the build info.
 * @evidence contracts/testing.md#execution-ownership The unit supplies the members and the file events, and owns its folder. No compiler and no watcher of the system starts.
 */
export async function test_watch_topology_resolves_each_output_option_from_its_own_directory(): Promise<void> {
  const container = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-passthrough-output-base-"),
  );
  const root = path.join(container, "project");
  const source = path.join(root, "src", "main.ts");
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, "export const value = 1;\n");
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({ files: ["src/main.ts"] }),
  );
  const ledger = new TestFailureLedger();
  const watch = new AuthoredTopology(root, () => [source], {
    cwd: container,
    emit: true,
    outDir: "javascript",
    passthrough: [
      "--rootDir",
      ".",
      "--declaration",
      "--declarationDir",
      "types",
      "--incremental",
      "--tsBuildInfoFile",
      "cache/state.tsbuildinfo",
    ],
  });
  try {
    watch.topology.refresh(false);
    for (const [name, output] of [
      ["the script", path.join(container, "javascript", "src", "main.js")],
      ["the declaration", path.join(root, "types", "src", "main.d.ts")],
      ["the build info", path.join(root, "cache", "state.tsbuildinfo")],
    ] as const)
      await ledger.rowAsync(name, () => watch.passesOver(output));
    await ledger.rowAsync("other data", async () => {
      const data = path.join(root, "cache", "external.json");
      watch.declare([data]);
      await watch.editInput(data, '{"external":true}\n');
    });
  } finally {
    watch.close();
  }
  ledger.throwIfFailed("a watch read an output option from a wrong directory");
}
