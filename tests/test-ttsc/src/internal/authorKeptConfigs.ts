import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { buildSingleRootProject } from "../../../../packages/ttsc/src/launcher/internal/buildSingleRootProject";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * A workspace package with a script outside its project's `include`, whose
 * checked builds keep their config in the package's own cache. The builds are
 * given a compiler that does not exist, so each stops after it kept its
 * config.
 */
export function authorKeptConfigs() {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsx-kept-configs-"),
  );
  const pkg = path.join(root, "packages", "app");
  TestProject.writeFiles(root, {
    "package.json": '{"private":true}',
    "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
    "packages/app/package.json": '{"name":"app"}',
    "packages/app/tsconfig.json":
      '{"compilerOptions":{"module":"commonjs"},"include":["src"]}\n',
    "packages/app/scripts/run.ts": "export {};\n",
  });
  fs.mkdirSync(path.join(pkg, "node_modules"));
  const kept = path.join(pkg, "node_modules", ".cache", "ttsc", "ttsx-configs");
  /** Build a source as far as the compiler that is missing. */
  const build = (source: string): void =>
    assert.throws(
      () =>
        buildSingleRootProject({
          source,
          tsconfig: path.join(pkg, "tsconfig.json"),
          projectRoot: pkg,
          key: "kept",
          emitDir: path.join(root, "run", "emit"),
          checked: true,
          role: "entry",
          options: { binary: path.join(root, "missing-native-compiler") },
          runtime: {
            directory: path.join(root, "store"),
            runDir: path.join(root, "run"),
            defer: () => undefined,
          },
        }),
      /missing-native-compiler/,
    );
  /** Keep the config of a source, and list the kept ones. */
  const keep = (source: string): string[] => {
    build(source);
    return fs
      .readdirSync(kept)
      .filter((name) => name.includes(".tsconfig.json"));
  };
  return {
    root,
    pkg,
    kept,
    script: path.join(pkg, "scripts", "run.ts"),
    build,
    keep,
  };
}
