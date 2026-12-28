import assert from "node:assert/strict";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies an input that a plugin declares is heard from its creation on, also
 * while neither the file nor a match of its glob exists.
 *
 * A rule can ask for a document that nobody has written yet. A watch that needs
 * the file first would never tell that it came.
 *
 * 1. Declare a missing file inside the project, one outside it, an empty glob,
 *    and two that name outputs of the project.
 * 2. Create and edit the declared ones: each is told as data of a rule.
 * 3. Write undeclared files and an output between them: nothing is told, and
 *    nothing reaches the compiler or loads the plugins again.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology registers the declarations, and the case reads what it reports for each file.
 * @evidence contracts/testing.md#independent-expectations The case declares the inputs and the output directory, so each written file is heard or passed over by its own declaration.
 * @evidence contracts/testing.md#distinguishing-cases Heard and quiet files alternate: a missing file against one beside it, a match of the glob against another file, and an output that is declared too.
 * @evidence contracts/testing.md#execution-ownership The unit supplies the members and the file events, and owns its folders. No compiler and no watcher of the system starts.
 */
export async function test_watch_topology_tracks_declared_missing_files_and_empty_globs(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "src/main.ts": "export const value = 1;\n",
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          incremental: true,
          outDir: "dist",
          outFile: "api/bundle.json",
          rootDir: "src",
          tsBuildInfoFile: "api/state.json",
        },
        files: ["src/main.ts"],
      }),
    }),
  );
  const outside = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-project-input-anchor-"),
  );
  const at = (relative: string): string =>
    path.join(root, ...relative.split("/"));
  const external = path.join(outside, "missing", "nested", "external.md");
  const watch = new AuthoredTopology(root, () => [at("src/main.ts")], {
    files: [at("src/main.ts")],
    outDir: at("dist"),
  });
  const quiet = async (file: string): Promise<void> =>
    assert.deepEqual(await watch.edit(at(file), "unrelated\n"), [], file);
  try {
    watch.topology.refresh(false);
    watch.declare(
      [at("docs/nested/missing.md"), at("dist/src/main.js"), external],
      [at("api/**/*.json"), at("dist/**/*.json")],
    );
    await watch.editInput(external, "external\n");
    await quiet("README.md");
    await watch.editInput(at("docs/nested/missing.md"), "declared\n");
    await watch.editInput(at("api/v1/openapi.json"), "{}\n");
    await quiet("unrelated.tmp");
    await watch.editInput(at("api/v1/openapi.json"), '{"changed":true}\n');
    await quiet("dist/src/main.js");
    assert.deepEqual(
      watch.changes.filter((change) => change.kind !== "project"),
      [],
      "external data must never reach the compiler or reload lanes",
    );
    assert.equal(watch.topologyChanges, 0);
  } finally {
    watch.close();
  }
}
