import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PrivateCompilerOutput } from "../../../../../packages/ttsc/src/compiler/internal/PrivateCompilerOutput";
import { runBuild } from "../../../../../packages/ttsc/src/compiler/internal/build/runBuild";
import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import { runSingleFileEmit } from "../../../../../packages/ttsc/src/compiler/internal/runSingleFileEmit";
import { SingleRootConfigPlacement } from "../../../../../packages/ttsc/src/launcher/internal/SingleRootConfigPlacement";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies every build lane that moves its outputs into a private directory
 * compiles the files its project's own build selects.
 *
 * The compiler leaves out the output directories in effect when no `exclude`
 * takes effect, after the command line applies, so a forwarded private
 * `--outDir` would let the project's own `dist` into its Program.
 *
 * 1. Lay out a project whose `dist` holds a broken declaration, and require the
 *    project's own check to pass, as the compiler leaves `dist` out.
 * 2. Build it with isolated outputs and a pinned root, as runtime and dependency
 *    builds do, and with private API destinations under a declared `rootDir`,
 *    and require both to pass through a kept overlay.
 * 3. Emit one file of a project without a `rootDir`, as `ttsc <file>` does, and
 *    require the emit to pass.
 * 4. Require private API destinations with neither a declared nor a pinned
 *    `rootDir` to keep the original config, whose directory the compiler takes
 *    as that root.
 *
 * @evidence contracts/testing.md#behavioral-verification The shared runBuild entry, the single-file emit entry and the API destination layout run the workspace's pinned TypeScript-Go on a real fixture.
 * @evidence contracts/testing.md#independent-expectations The project's own check, run by the compiler itself, decides that the broken declaration is outside the selection; the kept overlay lies in the authored config's default cache root.
 * @evidence contracts/testing.md#distinguishing-cases A pinned root, a declared root and a single-file emit without one use the overlay; private destinations with no fixed root keep the original config.
 * @evidence contracts/testing.md#execution-ownership The test owns its fixture and private output directories and runs the native compiler with plugins disabled.
 */
export async function test_isolated_builds_keep_the_project_default_exclude(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-isolated-default-exclude-"),
  );
  const write = (file: string, text: string): string => {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
    return target;
  };
  write("node_modules/.keep", "");
  write("src/main.ts", "export const value: number = 1;\n");
  write("dist/stale.d.ts", "declare const broken: number = 1;\n");
  const config = (compilerOptions: Record<string, unknown>): string =>
    write(
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: {
          module: "commonjs",
          strict: true,
          types: [],
          outDir: "dist",
          ...compilerOptions,
        },
      }),
    );
  const kept = SingleRootConfigPlacement.keptDirectory(root);
  const overlays = (): string[] =>
    fs.existsSync(kept)
      ? fs.readdirSync(kept).filter((name) => name.startsWith(".ttsc-outputs."))
      : [];
  const privateRoot = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-isolated-private-"),
  );
  const common = {
    binary: TestProject.TSGO_BINARY,
    cwd: root,
    emit: true,
    plugins: false as const,
    quiet: true,
  };

  // 1. The project's own check leaves dist out.
  const tsconfig = config({ rootDir: "src" });
  const own = TestProject.spawn(
    TestProject.TSGO_BINARY,
    ["-p", tsconfig, "--noEmit", "--pretty", "false"],
    { cwd: root },
  );
  assert.equal(own.status, 0, own.stdout + own.stderr);

  // 2. A pinned root and a declared root.
  const isolated = runBuild({
    ...common,
    isolateOutputsTo: path.join(privateRoot, "isolated"),
    outDir: path.join(privateRoot, "isolated"),
    pinInferredRootDir: true,
    resolvedProject: readProjectConfig({ cwd: root, tsconfig }),
    tsconfig,
  });
  assert.equal(isolated.status, 0, isolated.stdout + isolated.stderr);
  assert.equal(overlays().length, 1);
  const layout = PrivateCompilerOutput.create(
    readProjectConfig({ cwd: root, tsconfig }),
    path.join(privateRoot, "api"),
  );
  const api = runBuild({
    ...common,
    outDir: layout.destinations.outDir ?? undefined,
    privateOutputDestinations: layout.destinations,
    pinInferredRootDir: layout.pinInferredRootDir,
    resolvedProject: readProjectConfig({ cwd: root, tsconfig }),
    tsconfig,
  });
  assert.equal(api.status, 0, api.stdout + api.stderr);

  // 3. A single-file emit without a rootDir.
  fs.rmSync(kept, { recursive: true, force: true });
  config({});
  const emitted = await runSingleFileEmit.async({
    binary: TestProject.TSGO_BINARY,
    cwd: root,
    file: "src/main.ts",
    plugins: false,
  });
  assert.match(emitted, /value\s*=\s*1/);
  assert.equal(overlays().length, 1);

  // 4. Private destinations with no fixed rootDir keep the original config.
  fs.rmSync(kept, { recursive: true, force: true });
  const unpinned = PrivateCompilerOutput.create(
    readProjectConfig({ cwd: root, tsconfig }),
    path.join(privateRoot, "unpinned"),
  );
  assert.equal(unpinned.pinInferredRootDir, false);
  runBuild({
    ...common,
    outDir: unpinned.destinations.outDir ?? undefined,
    privateOutputDestinations: unpinned.destinations,
    pinInferredRootDir: unpinned.pinInferredRootDir,
    resolvedProject: readProjectConfig({ cwd: root, tsconfig }),
    tsconfig,
  });
  assert.deepEqual(overlays(), []);
}
