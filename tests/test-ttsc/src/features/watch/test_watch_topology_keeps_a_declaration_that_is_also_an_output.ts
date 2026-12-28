import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies a declaration of the project stays an input where the declaration of
 * another source would be written.
 *
 * `foo.d.ts` beside `foo.ts` is a member that the user edits, and the output
 * that the options predict for `foo.ts`. Taken for an output, no edit of it
 * would ever build again.
 *
 * 1. Author both files as members, with declarations written beside the sources.
 * 2. Edit the declaration, and require a compiler change.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology predicts the outputs of an authored project and answers the edit through its public reports.
 * @evidence contracts/testing.md#independent-expectations The project names the declaration among its files, so its edit is one of the Program.
 * @evidence contracts/testing.md#distinguishing-cases The one path is input and predicted output, so a prediction that wins over the membership stays silent.
 * @evidence contracts/testing.md#execution-ownership The unit supplies the members and the file events, and owns its folder. No compiler and no watcher of the system starts.
 */
export async function test_watch_topology_keeps_a_declaration_that_is_also_an_output(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-authoritative-declaration-input-"),
  );
  const source = path.join(root, "src", "foo.ts");
  const declaration = path.join(root, "src", "foo.d.ts");
  fs.mkdirSync(path.dirname(source));
  fs.writeFileSync(source, "export const value = 1;\n");
  fs.writeFileSync(declaration, "export declare const external: 1;\n");
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { declaration: true, outDir: ".", rootDir: "." },
      files: ["src/foo.ts", "src/foo.d.ts"],
    }),
  );
  const watch = new AuthoredTopology(root, () => [source, declaration], {
    emit: true,
  });
  try {
    watch.topology.refresh(false);
    const changes = await watch.edit(
      declaration,
      "export declare const external: 2;\n",
    );
    assert.ok(
      changes.some((change) => change.kind === "compiler"),
      `the edit reported ${JSON.stringify(changes)}`,
    );
  } finally {
    watch.close();
  }
}
