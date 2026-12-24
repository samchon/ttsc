import fs from "node:fs";
import path from "node:path";
import { pluginSourceState } from "ttsc/plugin-source";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformFilesystemOperations } from "../../../../../packages/unplugin/src/core/transform/filesystem/TtscTransformFilesystemOperations";
import { TestProject } from "../../../../utils/src/TestProject";
import { supplyBuildEnvironments } from "../supplyBuildEnvironments";

/**
 * Create a plugin source whose supplied build environment moves from `before`
 * to `moved` at the first metadata read of a source file. The recorded state is
 * the source's own under `moved`.
 */
export function createMovingEnvironmentUnitFixture() {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-unplugin-moving-environment-"),
  );
  TestProject.writeFiles(root, {
    "plugin/go.mod": "module example.com/plugin\n\ngo 1.26\n",
    "plugin/main.go": "package main\n\nfunc main() {}\n",
    "project/src/index.ts": "export const value = 1;\n",
    "project/tsconfig.json": '{"include":["src"]}',
  });
  const source = path.join(root, "plugin");
  const { host, readings } = supplyBuildEnvironments("before");
  let reads = 0;
  const observe = (location: string): void => {
    if (!location.startsWith(source + path.sep)) return;
    reads += 1;
    host.label = "moved";
  };
  const filesystem: TtscTransformFilesystemOperations = {
    ...DEFAULT_FILESYSTEM_OPERATIONS,
    buildEnvironments: readings,
    lstat: (location: string) => {
      observe(location);
      return DEFAULT_FILESYSTEM_OPERATIONS.lstat(location);
    },
    statBigInt: (location: string) => {
      observe(location);
      return DEFAULT_FILESYSTEM_OPERATIONS.statBigInt(location);
    },
  };
  return {
    filesystem,
    movedState: pluginSourceState(source, { environment: "moved" }),
    project: path.join(root, "project"),
    reads: () => reads,
    resetReads: () => {
      reads = 0;
    },
    source,
  };
}
