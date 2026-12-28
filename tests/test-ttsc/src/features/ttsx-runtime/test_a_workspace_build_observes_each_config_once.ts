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
 * 1. Select the owner of two sources of one linked package, whose nearest
 *    directories hold a directory with the name of a config, and nothing.
 * 2. List a folder without a manifest, and require every name of one missing.
 *
 * @evidence contracts/testing.md#behavioral-verification The production scope selects owners over real files, and its observer receives each path.
 * @evidence contracts/testing.md#independent-expectations The authored tree decides every path and kind, and a linked package is named by its physical path. pnpm reads a manifest by three names.
 * @evidence contracts/testing.md#distinguishing-cases A file, a directory and nothing are found at the name of a config. The second source shares the package's config, and adds only its own directory.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over one temporary workspace; no compiler runs.
 */
export function test_a_workspace_build_observes_each_config_once(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-workspace-observations-"),
  );
  const workspace = path.join(root, "workspace");
  const listed = path.join(root, "external", "listed");
  TestProject.writeFiles(root, {
    "workspace/pnpm-workspace.yaml": 'packages: ["packages/*"]\n',
    "workspace/package.json": '{"name":"root"}',
    "workspace/tsconfig.json": "{}",
    "external/listed/package.json": '{"name":"listed"}',
    "external/listed/tsconfig.json": "{}",
    "external/listed/src/left/index.ts": "export {};",
    "external/listed/src/right/index.ts": "export {};",
  });
  const at = (...names: string[]): string => path.join(listed, ...names);
  fs.mkdirSync(at("src", "left", "tsconfig.json"));
  fs.mkdirSync(path.join(workspace, "packages", "empty"), { recursive: true });
  fs.symlinkSync(
    listed,
    path.join(workspace, "packages", "listed"),
    "junction",
  );

  const observed: [string, string | undefined][] = [];
  const absent: string[] = [];
  const scope = RuntimeProjectOwnership.workspaceBuild(
    path.join(workspace, "tsconfig.json"),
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
