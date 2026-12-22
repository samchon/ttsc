import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { RuntimeIncrementalState } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeIncrementalState";
import { runBuild } from "../../../../../packages/ttsc/src/compiler/internal/build/runBuild";
import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import { runtimeCompilerArgs } from "../../../../../packages/ttsc/src/launcher/internal/runtimeCompilerArgs";
import { TestProject } from "../../../../utils/src/TestProject";
import { runtimeBuildProofFacts } from "../../internal/runtimeBuildProofFacts";

/**
 * Verifies cross-process incremental check, lint and emit reuse for private
 * `ttsx` runtime builds on both direct `tsgo` and `@ttsc/lint` + snapshot
 * lanes.
 *
 * 1. Compile a five-file plugin-free project through `runBuild` with
 *    `runtimeCacheDir`, `isolateOutputsTo` and `forceEmitProvenance`: verify
 *    the first private leaf edit emits the leaf and its importer, as upstream
 *    does, a later one emits one file while proving all five outputs, an
 *    exported `const enum` edit re-emits its importer, an error in an
 *    unimported file stops every run until fixed, deleting a source deletes its
 *    stale output, and corrupt build info or a compiler-option edit forces a
 *    complete re-emit.
 * 2. Compile a four-file project with `@ttsc/lint`: verify a private leaf edit
 *    checks one file, lints one file and emits one file while proving all four
 *    outputs; verify exported-type breakage, unchanged-error reporting across
 *    leaf edits, repair, lint-config invalidation and concurrent run-private
 *    check sessions.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises production runBuild, RuntimeBuildCache, RuntimeIncrementalState, TypeScript-Go incremental emit and the native @ttsc/lint check host across separate run directories.
 * @evidence contracts/testing.md#independent-expectations Exact emitted, checked and linted file counts (5/1/2 on direct tsgo; 4/1 on @ttsc/lint), diagnostic codes (TS2322, no-var), deleted output absence and edited JS content derive from the authored TypeScript modules and lint rules.
 * @evidence contracts/testing.md#distinguishing-cases Separates cold builds, warm hits, private leaf edits, exported const-enum and type-signature propagation, unchanged-file diagnostics during leaf edits, source deletion, corrupt build info, compiler-option and lint-config edits, and concurrent check-session isolation.
 * @evidence contracts/testing.md#execution-ownership The test-ttsc unit runner invokes this named export synchronously in temporary projects outside the workspace and removes all temporary roots in finally.
 */
export async function test_runtime_incremental_build_limits_check_lint_and_emit_to_affected_files(): Promise<void> {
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
      "ttsc-runtime-incremental-",
      path.join(TestProject.WORKSPACE_ROOT, ".cache"),
    ),
  );
  TestProject.writeFiles(root, {
    "plain/tsconfig.json": JSON.stringify({
      compilerOptions: {
        module: "commonjs",
        strict: true,
        target: "es2022",
      },
      include: ["src"],
    }),
    "plain/src/leaf.ts": "export function leaf(): number { return 1; }\n",
    "plain/src/middle.ts": "export const enum Mode { Value = 10 }\n",
    "plain/src/entry.ts":
      'import { leaf } from "./leaf";\nimport { Mode } from "./middle";\nexport const result: number = leaf() + Mode.Value;\n',
    "plain/src/sibling.ts": "export const sibling: number = 2;\n",
    "plain/src/removed.ts": "export const removed: number = 3;\n",
    "linted/tsconfig.json": JSON.stringify({
      compilerOptions: {
        module: "commonjs",
        strict: true,
        target: "es2022",
        plugins: [{ transform: "@ttsc/lint" }],
      },
      include: ["src"],
    }),
    "linted/lint.config.mjs":
      'export default { rules: { "no-var": "error" } };\n',
    "linted/src/leaf.ts": "export function leaf(): number { return 1; }\n",
    "linted/src/dep.ts": "export function dep(): number { return 2; }\n",
    "linted/src/entry.ts":
      'import { leaf } from "./leaf";\nimport { dep } from "./dep";\nexport const total: number = leaf() + dep();\n',
    "linted/src/other.ts": "export const other: any = 3;\n",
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
    // --- Part 1: Direct tsgo runtime lane ---
    const plainDir = path.join(root, "plain");
    const plainTsconfig = path.join(plainDir, "tsconfig.json");
    const plainStore = path.join(root, "plain-store");
    let plainSeq = 0;

    const buildPlain = () => {
      const emitDir = path.join(root, `plain-emit-${++plainSeq}`);
      fs.mkdirSync(emitDir, { recursive: true });
      const result = runBuild({
        cwd: plainDir,
        tsconfig: plainTsconfig,
        plugins: false,
        emit: true,
        outDir: emitDir,
        isolateOutputsTo: emitDir,
        pinInferredRootDir: true,
        forceEmitProvenance: true,
        bundleRuntimeOutputs: true,
        runtimeCacheDir: plainStore,
        quiet: true,
        passthrough: runtimeCompilerArgs(
          readProjectConfig({ cwd: plainDir, tsconfig: plainTsconfig }),
        ),
      });
      return { emitDir, result };
    };

    const jsOutputs = (emitted: readonly string[] | undefined) =>
      (emitted ?? []).filter((file) => file.endsWith(".js"));

    // Cold plain build emits all 5 files and proves all 5 outputs.
    await waitTick();
    const plainCold = buildPlain();
    assert.equal(
      plainCold.result.status,
      0,
      plainCold.result.stderr || plainCold.result.stdout,
    );
    assert.equal(jsOutputs(plainCold.result.emittedFiles).length, 5);
    assert.equal(Object.keys(plainCold.result.emittedSources ?? {}).length, 5);

    // The first private edit after a cold build re-emits leaf.js and its direct
    // importer: upstream stored each signature as the file's text hash, so it
    // cannot yet tell that leaf's declarations are unchanged. All 5 outputs
    // stay proven.
    fs.writeFileSync(
      path.join(plainDir, "src/leaf.ts"),
      "export function leaf(): number { const inner = 2; return inner; }\n",
    );
    await waitTick();
    const plainFirstEdit = buildPlain();
    assert.equal(
      plainFirstEdit.result.status,
      0,
      plainFirstEdit.result.stderr || plainFirstEdit.result.stdout,
    );
    assert.deepEqual(
      jsOutputs(plainFirstEdit.result.emittedFiles)
        .map((f) => path.basename(f))
        .sort(),
      ["entry.js", "leaf.js"],
    );
    assert.equal(
      Object.keys(plainFirstEdit.result.emittedSources ?? {}).length,
      5,
      "carried-over outputs must retain proven emittedSources",
    );

    // A later private edit in leaf.ts emits only leaf.js while proving all 5.
    fs.writeFileSync(
      path.join(plainDir, "src/leaf.ts"),
      "export function leaf(): number { const inner = 5; return inner; }\n",
    );
    await waitTick();
    const plainLeaf = buildPlain();
    assert.equal(
      plainLeaf.result.status,
      0,
      plainLeaf.result.stderr || plainLeaf.result.stdout,
    );
    const leafEmitted = jsOutputs(plainLeaf.result.emittedFiles);
    assert.equal(
      leafEmitted.length,
      1,
      `expected only leaf.js emitted, got ${JSON.stringify(leafEmitted)}`,
    );
    assert.equal(path.basename(leafEmitted[0]!), "leaf.js");
    assert.equal(
      Object.keys(plainLeaf.result.emittedSources ?? {}).length,
      5,
      "carried-over outputs must retain proven emittedSources",
    );
    assert.match(fs.readFileSync(leafEmitted[0]!, "utf8"), /inner = 5/);

    // Exported const enum edit re-emits middle.js and its importer entry.js.
    fs.writeFileSync(
      path.join(plainDir, "src/middle.ts"),
      "export const enum Mode { Value = 20 }\n",
    );
    await waitTick();
    const plainEnum = buildPlain();
    assert.equal(
      plainEnum.result.status,
      0,
      plainEnum.result.stderr || plainEnum.result.stdout,
    );
    const enumEmitted = jsOutputs(plainEnum.result.emittedFiles)
      .map((f) => path.basename(f))
      .sort();
    assert.deepEqual(enumEmitted, ["entry.js", "middle.js"]);
    const entryOut = Object.keys(plainEnum.result.emittedSources ?? {}).find(
      (f) => path.basename(f) === "entry.js",
    );
    assert.ok(entryOut);
    assert.match(fs.readFileSync(entryOut, "utf8"), /20/);

    // Type error in unimported sibling.ts fails and persists across leaf edits.
    fs.writeFileSync(
      path.join(plainDir, "src/sibling.ts"),
      'export const sibling: number = "broken";\n',
    );
    await waitTick();
    const plainBroken1 = buildPlain();
    assert.notEqual(plainBroken1.result.status, 0);
    assert.match(
      plainBroken1.result.stdout + plainBroken1.result.stderr,
      /TS2322/,
    );
    assert.equal(jsOutputs(plainBroken1.result.emittedFiles).length, 0);

    fs.writeFileSync(
      path.join(plainDir, "src/leaf.ts"),
      "export function leaf(): number { const inner = 3; return inner; }\n",
    );
    await waitTick();
    const plainBroken2 = buildPlain();
    assert.notEqual(plainBroken2.result.status, 0);
    assert.match(
      plainBroken2.result.stdout + plainBroken2.result.stderr,
      /TS2322/,
      "unchanged sibling.ts error must still be reported after editing leaf.ts",
    );

    // Repair sibling.ts and remove removed.ts: stale removed.js must vanish.
    fs.writeFileSync(
      path.join(plainDir, "src/sibling.ts"),
      "export const sibling: number = 2;\n",
    );
    fs.unlinkSync(path.join(plainDir, "src/removed.ts"));
    await waitTick();
    const plainDeleted = buildPlain();
    assert.equal(
      plainDeleted.result.status,
      0,
      plainDeleted.result.stderr || plainDeleted.result.stdout,
    );
    assert.equal(
      Object.keys(plainDeleted.result.emittedSources ?? {}).length,
      4,
    );
    assert.equal(
      Object.keys(plainDeleted.result.emittedSources ?? {}).some(
        (f) => path.basename(f) === "removed.js",
      ),
      false,
      "removed.js must not remain in emittedSources",
    );
    const allFilesInDeletedEmit: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else allFilesInDeletedEmit.push(entry.name);
      }
    };
    walk(plainDeleted.emitDir);
    assert.equal(
      allFilesInDeletedEmit.includes("removed.js"),
      false,
      "stale removed.js must be deleted from emitDir",
    );

    // Corrupting stored bundle forces clean full unseeded emit of all 4 files.
    for (const name of fs.readdirSync(plainStore)) {
      if (name.endsWith(".bundle")) {
        fs.writeFileSync(path.join(plainStore, name), "corrupt-bundle");
      }
    }
    fs.writeFileSync(
      path.join(plainDir, "src/leaf.ts"),
      "export function leaf(): number { const inner = 4; return inner; }\n",
    );
    await waitTick();
    const plainCorrupt = buildPlain();
    assert.equal(
      plainCorrupt.result.status,
      0,
      plainCorrupt.result.stderr || plainCorrupt.result.stdout,
    );
    assert.equal(jsOutputs(plainCorrupt.result.emittedFiles).length, 4);

    // Changing a compiler option in tsconfig.json re-emits all 4 files.
    fs.writeFileSync(
      plainTsconfig,
      JSON.stringify({
        compilerOptions: {
          module: "commonjs",
          strict: true,
          target: "es2020",
        },
        include: ["src"],
      }),
    );
    await waitTick();
    const plainOptChanged = buildPlain();
    assert.equal(
      plainOptChanged.result.status,
      0,
      plainOptChanged.result.stderr || plainOptChanged.result.stdout,
    );
    assert.equal(jsOutputs(plainOptChanged.result.emittedFiles).length, 4);

    // --- Part 2: @ttsc/lint + snapshot emit runtime lane ---
    const lintedDir = path.join(root, "linted");
    const lintedTsconfig = path.join(lintedDir, "tsconfig.json");
    const lintedStore = path.join(root, "linted-store");
    let lintedSeq = 0;

    const buildLinted = () => {
      const emitDir = path.join(root, `linted-emit-${++lintedSeq}`);
      fs.mkdirSync(emitDir, { recursive: true });
      const result = runBuild({
        cwd: lintedDir,
        tsconfig: lintedTsconfig,
        // Linking the lint host dominates this lane; the run shares one (#2214).
        cacheDir: TestProject.sharedPluginCache(),
        emit: true,
        outDir: emitDir,
        isolateOutputsTo: emitDir,
        pinInferredRootDir: true,
        forceEmitProvenance: true,
        bundleRuntimeOutputs: true,
        runtimeCacheDir: lintedStore,
        quiet: true,
        env: { TTSC_TTSX_BINARY: ttsxBinary },
        passthrough: runtimeCompilerArgs(
          readProjectConfig({ cwd: lintedDir, tsconfig: lintedTsconfig }),
        ),
      });
      return { emitDir, result };
    };

    // Cold linted build checks, lints and emits all 4 files.
    const lintCold = buildLinted();
    assert.equal(
      lintCold.result.status,
      0,
      lintCold.result.stderr || lintCold.result.stdout,
    );
    assert.equal(lintCold.result.lintedFiles, 4);
    assert.equal(jsOutputs(lintCold.result.emittedFiles).length, 4);
    assert.equal(Object.keys(lintCold.result.emittedSources ?? {}).length, 4);

    // Private edit in leaf.ts checks 1, lints 1, emits 1 while proving all 4.
    fs.writeFileSync(
      path.join(lintedDir, "src/leaf.ts"),
      "export function leaf(): number { const next = 9; return next; }\n",
    );
    const lintLeaf = buildLinted();
    assert.equal(
      lintLeaf.result.status,
      0,
      lintLeaf.result.stderr || lintLeaf.result.stdout,
    );
    assert.equal(
      lintLeaf.result.checkedFiles,
      1,
      `expected 1 checked file on private leaf edit, got ${lintLeaf.result.checkedFiles}; cold build: ${runtimeBuildProofFacts(lintCold.result, lintedStore)}`,
    );
    assert.equal(
      lintLeaf.result.lintedFiles,
      1,
      `expected 1 linted file on private leaf edit, got ${lintLeaf.result.lintedFiles}`,
    );
    const lintLeafEmitted = jsOutputs(lintLeaf.result.emittedFiles);
    assert.equal(
      lintLeafEmitted.length,
      1,
      `expected 1 emitted JS file on private leaf edit, got ${JSON.stringify(lintLeafEmitted)}`,
    );
    assert.equal(path.basename(lintLeafEmitted[0]!), "leaf.js");
    assert.equal(Object.keys(lintLeaf.result.emittedSources ?? {}).length, 4);
    assert.match(fs.readFileSync(lintLeafEmitted[0]!, "utf8"), /next = 9/);

    // Exported type break in dep.ts rejects entry.ts with TS2322.
    fs.writeFileSync(
      path.join(lintedDir, "src/dep.ts"),
      'export function dep(): string { return "bad"; }\n',
    );
    const lintBroken1 = buildLinted();
    assert.notEqual(lintBroken1.result.status, 0);
    assert.equal(lintBroken1.result.checkFailed, true);
    assert.match(
      lintBroken1.result.stdout + lintBroken1.result.stderr,
      /TS2322/,
    );

    // Private edit in leaf.ts while entry.ts is broken still reports TS2322
    // and checks/lints only leaf.ts.
    fs.writeFileSync(
      path.join(lintedDir, "src/leaf.ts"),
      "export function leaf(): number { const next = 11; return next; }\n",
    );
    const lintBroken2 = buildLinted();
    assert.notEqual(lintBroken2.result.status, 0);
    assert.equal(lintBroken2.result.checkFailed, true);
    assert.equal(lintBroken2.result.checkedFiles, 1);
    assert.equal(lintBroken2.result.lintedFiles, 1);
    assert.match(
      lintBroken2.result.stdout + lintBroken2.result.stderr,
      /TS2322/,
    );

    // Repair dep.ts -> succeeds and proves all 4 outputs.
    fs.writeFileSync(
      path.join(lintedDir, "src/dep.ts"),
      "export function dep(): number { return 2; }\n",
    );
    const lintRepaired = buildLinted();
    assert.equal(
      lintRepaired.result.status,
      0,
      lintRepaired.result.stderr || lintRepaired.result.stdout,
    );
    assert.equal(
      Object.keys(lintRepaired.result.emittedSources ?? {}).length,
      4,
    );

    // Edit lint.config.mjs to enable typescript/no-explicit-any -> re-lints all 4 and
    // catches unchanged other.ts.
    fs.writeFileSync(
      path.join(lintedDir, "lint.config.mjs"),
      'export default { rules: { "no-var": "error", "typescript/no-explicit-any": "error" } };\n',
    );
    const lintConfigChanged = buildLinted();
    assert.notEqual(lintConfigChanged.result.status, 0);
    assert.equal(lintConfigChanged.result.lintedFiles, 4);
    assert.match(
      lintConfigChanged.result.stdout + lintConfigChanged.result.stderr,
      /no-explicit-any/,
    );

    // Concurrent check sessions use distinct run-private directories.
    const sessionA = RuntimeIncrementalState.prepareCheckSession({
      directory: lintedStore,
      key: "concurrent-key",
      identity: "concurrent-id",
      projectRoot: lintedDir,
    });
    const sessionB = RuntimeIncrementalState.prepareCheckSession({
      directory: lintedStore,
      key: "concurrent-key",
      identity: "concurrent-id",
      projectRoot: lintedDir,
    });
    assert.ok(sessionA && sessionB);
    assert.notEqual(sessionA.dir, sessionB.dir);
    sessionA.cleanup();
    sessionB.cleanup();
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
