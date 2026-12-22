import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { runBuild } from "../../../../../packages/ttsc/src/compiler/internal/build/runBuild";
import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import { runtimeCompilerArgs } from "../../../../../packages/ttsc/src/launcher/internal/runtimeCompilerArgs";
import { TestProject } from "../../../../utils/src/TestProject";
import { runtimeBuildProofFacts } from "../../internal/runtimeBuildProofFacts";

/**
 * Verifies workspace-dependency builds with `@ttsc/lint` reuse unchanged builds
 * and unchanged rejections from `RuntimeBuildCache`, and limit
 * edited-dependency checks, lints and emits to affected files without skipping
 * check plugins.
 *
 * 1. Build a three-file dependency project (`skipDiagnosticsCheck: true`,
 *    `forceEmitProvenance: true`) with `@ttsc/lint`: assert cold build lints
 *    all three files and emits all three JS files, and an unchanged repeat hits
 *    the cache without starting the check host again.
 * 2. Edit one private leaf file: assert only that one file is checked, linted and
 *    emitted while all three outputs remain proven and the edited file serves
 *    its new implementation.
 * 3. Introduce a lint violation (`no-var`): assert the check fails with
 *    `checkFailed: true` and zero emitted outputs, an unchanged repeat reuses
 *    the cached rejection without starting the check host, repairing the file
 *    produces clean output, and editing `lint.config.mjs` re-lints every file
 *    in the dependency.
 *
 * @evidence contracts/testing.md#behavioral-verification Runs production runBuild, RuntimeBuildCache, RuntimeIncrementalState and the real @ttsc/lint host over a workspace-dependency configuration across separate run directories.
 * @evidence contracts/testing.md#independent-expectations Exact file counts (3 cold, 0 on cache hit, 1 on private leaf edit, 3 on lint-config change), `checkFailed` state, lint rule IDs (`no-var`, `typescript/no-explicit-any`) and edited JS text follow directly from the authored dependency sources and config.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts cold dependency build, unchanged hit, private leaf edit, rejected check, unchanged rejected-check hit, repair and lint-config invalidation.
 * @evidence contracts/testing.md#execution-ownership Discovered and executed synchronously by the test-ttsc unit runner in an isolated temporary project cleaned up in finally.
 */
export async function test_runtime_dependency_check_incremental_and_rejection_reuse(): Promise<void> {
  const require = createRequire(import.meta.url);
  const tsPackageDir = path.dirname(require.resolve("typescript/package.json"));
  const repoRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../..",
  );
  const lintPackageDir = path.join(repoRoot, "packages/lint");
  const ttsxBinary = path.join(repoRoot, "packages/ttsc/lib/launcher/ttsx.js");
  const waitTick = () => setTimeout(40);
  const root = TestProject.physicalPath(
    // Every input, including the junctioned compiler package, shares the
    // checkout's volume so the first build can prove its inputs settled and
    // publish a record a later run may seed from.
    TestProject.tmpdir(
      "ttsc-runtime-dependency-",
      path.join(TestProject.WORKSPACE_ROOT, ".cache"),
    ),
  );
  TestProject.writeFiles(root, {
    "dep/tsconfig.json": JSON.stringify({
      compilerOptions: {
        module: "commonjs",
        strict: true,
        target: "es2022",
        plugins: [{ transform: "@ttsc/lint" }],
      },
      include: ["src"],
    }),
    "dep/lint.config.mjs": 'export default { rules: { "no-var": "error" } };\n',
    "dep/src/leaf.ts": "export function leaf(): number { return 1; }\n",
    "dep/src/mid.ts": "export function mid(): number { return 2; }\n",
    "dep/src/index.ts":
      'import { leaf } from "./leaf";\nimport { mid } from "./mid";\nexport const sum: any = leaf() + mid();\n',
  });

  const tsLink = path.join(root, "node_modules", "typescript");
  const lintLink = path.join(root, "node_modules", "@ttsc", "lint");
  fs.mkdirSync(path.dirname(lintLink), { recursive: true });
  fs.symlinkSync(
    tsPackageDir,
    tsLink,
    process.platform === "win32" ? "junction" : "dir",
  );
  fs.symlinkSync(
    lintPackageDir,
    lintLink,
    process.platform === "win32" ? "junction" : "dir",
  );

  try {
    const depDir = path.join(root, "dep");
    const depTsconfig = path.join(depDir, "tsconfig.json");
    const storeDir = path.join(root, "dep-store");
    let seq = 0;

    const buildDep = () => {
      const emitDir = path.join(root, `dep-emit-${++seq}`);
      fs.mkdirSync(emitDir, { recursive: true });
      const result = runBuild({
        cwd: depDir,
        tsconfig: depTsconfig,
        // Linking the lint host dominates this case; the run shares one (#2214).
        cacheDir: TestProject.sharedPluginCache(),
        emit: true,
        outDir: emitDir,
        isolateOutputsTo: emitDir,
        pinInferredRootDir: true,
        forceEmitProvenance: true,
        bundleRuntimeOutputs: true,
        skipDiagnosticsCheck: true,
        runtimeCacheDir: storeDir,
        quiet: true,
        env: { TTSC_TTSX_BINARY: ttsxBinary },
        passthrough: runtimeCompilerArgs(
          readProjectConfig({ cwd: depDir, tsconfig: depTsconfig }),
        ),
      });
      return { emitDir, result };
    };

    const jsOutputs = (emitted: readonly string[] | undefined) =>
      (emitted ?? []).filter((file) => file.endsWith(".js"));

    // 1. Cold build checks, lints and emits all 3 files.
    await waitTick();
    const cold = buildDep();
    assert.equal(
      cold.result.status,
      0,
      cold.result.stderr || cold.result.stdout,
    );
    assert.equal(
      fs.existsSync(path.join(root, "node_modules", ".cache")),
      false,
      "the case links no private lint host",
    );
    assert.equal(cold.result.lintedFiles, 3);
    assert.equal(jsOutputs(cold.result.emittedFiles).length, 3);
    assert.equal(Object.keys(cold.result.emittedSources ?? {}).length, 3);

    // 2. Unchanged repeat hits cache without running check host.
    const hit = buildDep();
    assert.equal(hit.result.status, 0);
    assert.equal(
      hit.result.lintedFiles,
      undefined,
      `unchanged dependency hit must not run the check host again; cold build: ${runtimeBuildProofFacts(cold.result, storeDir)}`,
    );
    assert.equal(Object.keys(hit.result.emittedSources ?? {}).length, 3);

    // 3. Private edit in leaf.ts checks 1, lints 1, emits 1 and serves new JS.
    fs.writeFileSync(
      path.join(depDir, "src/leaf.ts"),
      "export function leaf(): number { const edited = 7; return edited; }\n",
    );
    const leafEdit = buildDep();
    assert.equal(
      leafEdit.result.status,
      0,
      leafEdit.result.stderr || leafEdit.result.stdout,
    );
    assert.equal(
      leafEdit.result.checkedFiles,
      1,
      `private leaf edit must check one file; previous build: ${runtimeBuildProofFacts(hit.result, storeDir)}`,
    );
    assert.equal(leafEdit.result.lintedFiles, 1);
    const leafEmitted = jsOutputs(leafEdit.result.emittedFiles);
    assert.equal(leafEmitted.length, 1);
    assert.equal(path.basename(leafEmitted[0]!), "leaf.js");
    assert.equal(Object.keys(leafEdit.result.emittedSources ?? {}).length, 3);
    assert.match(fs.readFileSync(leafEmitted[0]!, "utf8"), /edited = 7/);

    // 4. Lint rejection fails with checkFailed, emits nothing, and is cached.
    fs.writeFileSync(
      path.join(depDir, "src/leaf.ts"),
      "export function leaf(): number { var bad = 1; return bad; }\n",
    );
    const rejected1 = buildDep();
    assert.notEqual(rejected1.result.status, 0);
    assert.equal(rejected1.result.checkFailed, true);
    assert.equal(rejected1.result.checkedFiles, 1);
    assert.equal(rejected1.result.lintedFiles, 1);
    assert.equal(jsOutputs(rejected1.result.emittedFiles).length, 0);
    assert.match(rejected1.result.stdout + rejected1.result.stderr, /no-var/);

    // 5. Unchanged rejected run reuses cached rejection without running check host.
    const rejected2 = buildDep();
    assert.notEqual(rejected2.result.status, 0);
    assert.equal(rejected2.result.checkFailed, true);
    assert.equal(
      rejected2.result.lintedFiles,
      undefined,
      "unchanged rejected dependency must reuse cached rejection without re-running check host",
    );
    assert.match(rejected2.result.stdout + rejected2.result.stderr, /no-var/);

    // 6. Repairing leaf.ts invalidates rejection and emits cleanly.
    fs.writeFileSync(
      path.join(depDir, "src/leaf.ts"),
      "export function leaf(): number { const repaired = 8; return repaired; }\n",
    );
    const repaired = buildDep();
    assert.equal(
      repaired.result.status,
      0,
      repaired.result.stderr || repaired.result.stdout,
    );
    assert.equal(repaired.result.checkedFiles, 1);
    assert.equal(repaired.result.lintedFiles, 1);
    // The stored rejection superseded the last emitted generation, so this
    // first emit after it has no verified outputs to carry and writes all 3.
    const repairedEmitted = jsOutputs(repaired.result.emittedFiles);
    assert.equal(repairedEmitted.length, 3);
    const repairedLeaf = repairedEmitted.find(
      (file) => path.basename(file) === "leaf.js",
    );
    assert.ok(repairedLeaf);
    assert.match(fs.readFileSync(repairedLeaf, "utf8"), /repaired = 8/);

    // 7. Editing lint.config.mjs re-lints all 3 files and catches index.ts.
    fs.writeFileSync(
      path.join(depDir, "lint.config.mjs"),
      'export default { rules: { "no-var": "error", "typescript/no-explicit-any": "error" } };\n',
    );
    const configEdit = buildDep();
    assert.notEqual(configEdit.result.status, 0);
    assert.equal(configEdit.result.checkFailed, true);
    assert.equal(configEdit.result.lintedFiles, 3);
    assert.match(
      configEdit.result.stdout + configEdit.result.stderr,
      /no-explicit-any/,
    );
  } finally {
    for (const link of [tsLink, lintLink])
      try {
        fs.unlinkSync(link);
      } catch {
        /* Already removed. */
      }
    fs.rmSync(root, { recursive: true, force: true });
  }
}
