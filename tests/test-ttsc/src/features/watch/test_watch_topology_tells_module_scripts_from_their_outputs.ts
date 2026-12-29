import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies a watch gives the output of a `.mjs` or `.cjs` source its own
 * extension, and so hears a member that ends in `.js` at the same place.
 *
 * An output directory can hold scripts that the project reads. A prediction
 * that ends every output in `.js` would silence them for good.
 *
 * 1. Author a module and a common script, and a `.js` member where each would lie
 *    in the output directory.
 * 2. Edit each of these members, and require a compiler change.
 * 3. Write the real output of each source, and require that no plugin that
 *    declared it is told.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology predicts the outputs of an authored project and answers each write through its public reports.
 * @evidence contracts/testing.md#independent-expectations The compiler keeps the extensions `.mjs` and `.cjs`, so the two `.js` files are nobody's output.
 * @evidence contracts/testing.md#distinguishing-cases For each source, the output and the member differ in the extension alone.
 * @evidence contracts/testing.md#execution-ownership The unit supplies the members and the file events, and owns its folder. No compiler and no watcher of the system starts.
 */
export async function test_watch_topology_tells_module_scripts_from_their_outputs(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-authoritative-javascript-input-"),
  );
  const names = [
    "src/module.mjs",
    "src/common.cjs",
    "dist/src/module.js",
    "dist/src/common.js",
  ];
  const members = names.map((name) => path.join(root, name));
  for (const member of members) {
    fs.mkdirSync(path.dirname(member), { recursive: true });
    fs.writeFileSync(member, "export const value = 1;\n");
  }
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        allowJs: true,
        checkJs: true,
        outDir: "dist",
        rootDir: ".",
      },
      files: names,
    }),
  );
  const ledger = new TestFailureLedger();
  const watch = new AuthoredTopology(root, () => members, { emit: true });
  try {
    watch.topology.refresh(false);
    for (const name of ["dist/src/module.js", "dist/src/common.js"])
      await ledger.rowAsync(`the member ${name}`, async () => {
        const changes = await watch.edit(
          path.join(root, name),
          "export const value = 2;\n",
        );
        assert.ok(
          changes.some((change) => change.kind === "compiler"),
          `the edit reported ${JSON.stringify(changes)}`,
        );
      });
    for (const name of ["dist/src/module.mjs", "dist/src/common.cjs"])
      await ledger.rowAsync(`the output ${name}`, () =>
        watch.passesOver(path.join(root, name)),
      );
  } finally {
    watch.close();
  }
  ledger.throwIfFailed("a watch mixed up a script and an output");
}
