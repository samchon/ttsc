import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeProjectOwnership } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeProjectOwnership";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a workspace build reports each config and manifest that decided an
 * owner once, with what it found there.
 *
 * A stored build is served again only while these answers hold. One left out
 * would serve it after a nearer config appeared, and one reported for each
 * source would be asked again for each.
 *
 * 1. Select the owner of two sources of one package, whose nearest directories
 *    hold a directory with the name of a config, and nothing.
 * 2. List a folder without a manifest, and require every name of one missing.
 *
 * @evidence contracts/testing.md#behavioral-verification The production scope selects owners over real files, and its observer receives each path.
 * @evidence contracts/testing.md#independent-expectations The authored tree decides every path and kind. pnpm reads a manifest by three names.
 * @evidence contracts/testing.md#distinguishing-cases A file, a directory and nothing are found at the name of a config. The second source shares the package's config, and adds only its own directory.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over one temporary workspace; no compiler runs.
 */
export function test_a_workspace_build_observes_each_config_once(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-workspace-observations-"),
  );
  const listed = path.join(root, "packages", "listed");
  TestProject.writeFiles(root, {
    "pnpm-workspace.yaml": 'packages: ["packages/*"]\n',
    "package.json": '{"name":"root"}',
    "tsconfig.json": "{}",
    "packages/listed/package.json": '{"name":"listed"}',
    "packages/listed/tsconfig.json": "{}",
    "packages/listed/src/left/index.ts": "export {};",
    "packages/listed/src/right/index.ts": "export {};",
  });
  const at = (...names: string[]): string => path.join(listed, ...names);
  fs.mkdirSync(at("src", "left", "tsconfig.json"));
  fs.mkdirSync(path.join(root, "packages", "empty"));

  const observed: [string, string | undefined][] = [];
  const absent: string[] = [];
  const scope = RuntimeProjectOwnership.workspaceBuild(
    path.join(root, "tsconfig.json"),
    (paths, kind) => {
      for (const file of paths)
        if (path.basename(path.dirname(file)) === "empty") {
          if (kind === "missing") absent.push(path.basename(file));
        } else if (
          file === at("package.json") ||
          path.basename(file) === "tsconfig.json"
        )
          observed.push([file, kind]);
    },
  )!;
  scope.candidates();
  for (const side of ["left", "right"])
    assert.equal(scope.owner(at("src", side, "index.ts")), at("tsconfig.json"));
  assert.deepEqual(observed, [
    [at("package.json"), "file"],
    [at("src", "left", "tsconfig.json"), "directory"],
    [at("src", "tsconfig.json"), "missing"],
    [at("tsconfig.json"), "file"],
    [at("src", "right", "tsconfig.json"), "missing"],
  ]);
  assert.deepEqual(absent, ["package.json", "package.json5", "package.yaml"]);
}
