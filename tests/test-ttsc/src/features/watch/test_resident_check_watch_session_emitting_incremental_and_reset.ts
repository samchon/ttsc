import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ResidentCheckWatchSession } from "../../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchSession";
import { resolveTsgo } from "../../../../../packages/ttsc/src/compiler/internal/resolveTsgo";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies emitting watch cycles run incrementally through private build-info
 * state, return program files on type errors without a redundant pre-emit
 * compiler pass, recover cleanly after errors, and keep build state across
 * config reloads, which upstream validates.
 *
 * Emitting watches without transform plugins share `ResidentCheckWatchSession`
 * and `BuildExecution.runPreparedEmitPhase`. Running a separate non-incremental
 * `--noEmit` pre-check on plugin-free builds doubled every watch cycle and
 * dropped `programFiles` on errors. Deleting build info at every `reload` made
 * each tsconfig, lint config or plugin edit a full check and emit, although
 * upstream reads build info against the options and every file's hash.
 *
 * 1. Run an initial emitting watch cycle and assert outputs exist in `dist/`,
 *    `programFiles` lists both sources, and no `.tsbuildinfo` is created inside
 *    the project directory.
 * 2. Edit `src/a.ts` validly and assert `dist/a.js` updates while untouched
 *    `dist/b.js` keeps its mtime via upstream incremental build info.
 * 3. Introduce a type error in `src/a.ts` and assert non-zero status, preserved
 *    `dist/a.js` (`--noEmitOnError`) and non-empty `programFiles` from the
 *    single emitting compiler pass.
 * 4. Fix `src/a.ts`, run a cycle only a delegated project started and assert it
 *    emits nothing yet reports the root's `programFiles`, reload and assert the
 *    build info survives, then reload with `outDir` moved to `dist2/` and close
 *    the session, asserting clean recovery, fresh emission into `dist2/` and
 *    the build info released.
 * 5. Run a `--noEmit --listEmittedFiles` watch session and assert zero `TSFILE:`
 *    or `.tsbuildinfo` leaks; run a `quiet: false` emitting watch session and
 *    assert `emit.tsbuildinfo` is stripped from both `emittedFiles` and verbose
 *    stdout while real `.js` outputs stay reported.
 *
 * @evidence contracts/testing.md#behavioral-verification Drives production `ResidentCheckWatchSession` over a real temporary TypeScript project with the installed `tsgo` binary across initial emit, incremental edit, type error, recovery, reload, `--noEmit --listEmittedFiles`, `quiet: false` verbose emit and close cycles.
 * @evidence contracts/testing.md#independent-expectations Expected output paths, emitted JavaScript literals, mtime preservation on untouched outputs, TS2322 diagnostic failure, non-empty `programFiles`, zero leaked `TSFILE:` / `.tsbuildinfo` listings and absence of project-local `.tsbuildinfo` files are derived from the compiler contract.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts initial full emit, incremental single-file edit, error cycle with `--noEmitOnError` and `programFiles`, error-to-passing recovery, a delegated-only replay that writes no output but reports the root's Program, a `reload: true` that keeps the build info, `reload: true` after a `tsconfig.json` `outDir` change that still re-emits, release at close, `--noEmit --listEmittedFiles` suppression, and `quiet: false` private build-info filtering.
 * @evidence contracts/testing.md#execution-ownership The test-ttsc unit runner calls this named export with a `TestProject` temporary workspace, uses `plugins: false` to avoid Go plugin builds, and closes every session in `finally`.
 */
export async function test_resident_check_watch_session_emitting_incremental_and_reset(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-emit-incremental-"),
  );
  const srcDir = path.join(root, "src");
  const distDir = path.join(root, "dist");
  const dist2Dir = path.join(root, "dist2");
  fs.mkdirSync(srcDir, { recursive: true });

  const tsconfig = path.join(root, "tsconfig.json");
  const aSource = path.join(srcDir, "a.ts");
  const bSource = path.join(srcDir, "b.ts");

  const writeConfig = (outDir: string): void => {
    fs.writeFileSync(
      tsconfig,
      JSON.stringify(
        {
          compilerOptions: {
            module: "commonjs",
            outDir,
            rootDir: "./src",
            strict: true,
            target: "es2022",
          },
          include: ["src/**/*.ts"],
        },
        null,
        2,
      ),
      "utf8",
    );
  };

  writeConfig("./dist");
  fs.writeFileSync(aSource, "export const a: number = 1;\n", "utf8");
  fs.writeFileSync(bSource, "export const b: number = 10;\n", "utf8");

  const session = new ResidentCheckWatchSession();
  const baseOptions = {
    binary: resolveTsgo({ cwd: process.cwd() }).binary,
    cwd: root,
    emit: true,
    plugins: false as const,
    quiet: true,
    tsconfig,
  };

  try {
    // 1. Initial emitting cycle compiles both files and leaves no project-local build info.
    const cycle1 = await session.run(baseOptions, {});
    assert.equal(cycle1.status, 0, cycle1.stderr || cycle1.stdout);
    const distA = path.join(distDir, "a.js");
    const distB = path.join(distDir, "b.js");
    assert.ok(fs.readFileSync(distA, "utf8").includes("exports.a = 1"));
    assert.ok(fs.readFileSync(distB, "utf8").includes("exports.b = 10"));
    assert.ok(
      cycle1.programFiles?.includes(aSource) &&
        cycle1.programFiles?.includes(bSource),
      `expected programFiles to include both sources, got ${JSON.stringify(cycle1.programFiles)}`,
    );
    assert.equal(
      collectTsBuildInfoFiles(root).length,
      0,
      "private watch build info must never be written inside the project tree",
    );

    // Backdate dist/b.js so any unnecessary rewrite is unambiguously detected.
    const oldTime = new Date(Date.now() - 60_000);
    fs.utimesSync(distB, oldTime, oldTime);
    const bMtimeBefore = fs.statSync(distB).mtimeMs;

    // 2. Pure source edit to a.ts updates dist/a.js without rewriting dist/b.js.
    fs.writeFileSync(aSource, "export const a: number = 2;\n", "utf8");
    const cycle2 = await session.run(baseOptions, { changed: [aSource] });
    assert.equal(cycle2.status, 0, cycle2.stderr || cycle2.stdout);
    assert.ok(fs.readFileSync(distA, "utf8").includes("exports.a = 2"));
    assert.equal(
      fs.statSync(distB).mtimeMs,
      bMtimeBefore,
      "unchanged dist/b.js must not be rewritten on incremental watch emit",
    );
    assert.ok(
      cycle2.programFiles?.includes(aSource) &&
        cycle2.programFiles?.includes(bSource),
    );

    // 3. Type error fails without overwriting dist/a.js and still reports programFiles
    //    from the single emitting compiler pass (no redundant pre-emit --noEmit).
    fs.writeFileSync(aSource, 'export const a: number = "broken";\n', "utf8");
    const cycle3 = await session.run(baseOptions, { changed: [aSource] });
    assert.notEqual(cycle3.status, 0, "type error must fail emitting watch");
    assert.ok(
      `${cycle3.stdout}\n${cycle3.stderr}`.includes("TS2322"),
      `expected TS2322 diagnostic, got ${cycle3.stdout}\n${cycle3.stderr}`,
    );
    assert.ok(
      fs.readFileSync(distA, "utf8").includes("exports.a = 2"),
      "--noEmitOnError must keep previous valid dist/a.js intact",
    );
    assert.ok(
      cycle3.programFiles?.includes(aSource) &&
        cycle3.programFiles?.includes(bSource),
      "failed plugin-free emitting watch must still report programFiles from its single tsgo run",
    );

    // 4. Fixing the type error recovers cleanly and emits the updated output.
    fs.writeFileSync(aSource, "export const a: number = 3;\n", "utf8");
    const cycle4 = await session.run(baseOptions, { changed: [aSource] });
    assert.equal(cycle4.status, 0, cycle4.stderr || cycle4.stdout);
    assert.ok(fs.readFileSync(distA, "utf8").includes("exports.a = 3"));

    // A cycle only a delegated project's edit started replays the root's own
    // result without emitting, and still answers the watch with the root's
    // Program, which the launcher would otherwise list.
    const aMtimeBefore = fs.statSync(distA).mtimeMs;
    const replayed = await session.run(baseOptions, { delegated: true });
    assert.equal(replayed.status, 0, replayed.stderr || replayed.stdout);
    assert.equal(
      fs.statSync(distA).mtimeMs,
      aMtimeBefore,
      "a replayed cycle emits nothing",
    );
    assert.ok(
      replayed.programFiles?.includes(aSource) &&
        replayed.programFiles?.includes(bSource),
      `a replayed emitting cycle reports the root's Program files, got ${JSON.stringify(replayed.programFiles)}`,
    );

    // 5. A reload keeps the upstream build info, which still answers a
    // changed outDir by emitting both files into dist2/.
    const state = () =>
      (session as unknown as { buildInfo?: { directory: string } }).buildInfo
        ?.directory;
    const directory = state();
    assert.ok(directory !== undefined);
    assert.ok(fs.existsSync(path.join(directory, "emit.tsbuildinfo")));
    const reloaded = await session.run(baseOptions, { reload: true });
    assert.equal(reloaded.status, 0, reloaded.stderr || reloaded.stdout);
    assert.equal(state(), directory, "a reload keeps the build-info directory");
    assert.ok(fs.existsSync(path.join(directory, "emit.tsbuildinfo")));
    writeConfig("./dist2");
    const cycle5 = await session.run(baseOptions, { reload: true });
    assert.equal(cycle5.status, 0, cycle5.stderr || cycle5.stdout);
    assert.ok(
      fs
        .readFileSync(path.join(dist2Dir, "a.js"), "utf8")
        .includes("exports.a = 3"),
    );
    assert.ok(
      fs
        .readFileSync(path.join(dist2Dir, "b.js"), "utf8")
        .includes("exports.b = 10"),
    );
    assert.equal(collectTsBuildInfoFiles(root).length, 0);
    await session.close();
    assert.equal(fs.existsSync(directory), false, "close releases it");
  } finally {
    await session.close();
  }

  // 6. --noEmit --listEmittedFiles watch must never leak session-private check.tsbuildinfo.
  const noEmitListedSession = new ResidentCheckWatchSession();
  try {
    const noEmitListed = await noEmitListedSession.run(
      {
        ...baseOptions,
        emit: false,
        passthrough: ["--listEmittedFiles"],
      },
      {},
    );
    assert.equal(
      noEmitListed.status,
      0,
      noEmitListed.stderr || noEmitListed.stdout,
    );
    assert.ok(
      !noEmitListed.stdout.includes("TSFILE:"),
      `--noEmit --listEmittedFiles must not leak TSFILE lines, got:\n${noEmitListed.stdout}`,
    );
    assert.ok(
      !noEmitListed.stdout.includes(".tsbuildinfo"),
      `--noEmit --listEmittedFiles must not leak private build info, got:\n${noEmitListed.stdout}`,
    );
    assert.equal(collectTsBuildInfoFiles(root).length, 0);
  } finally {
    await noEmitListedSession.close();
  }

  // 7. quiet: false emitting watch strips private emit.tsbuildinfo from both emittedFiles and verbose stdout.
  const verboseSession = new ResidentCheckWatchSession();
  try {
    const verbose1 = await verboseSession.run(
      { ...baseOptions, quiet: false },
      {},
    );
    assert.equal(verbose1.status, 0, verbose1.stderr || verbose1.stdout);
    assert.ok(
      !verbose1.stdout.includes("TSFILE:"),
      `quiet: false watch must strip raw TSFILE lines, got:\n${verbose1.stdout}`,
    );
    assert.ok(
      !verbose1.stdout.includes(".tsbuildinfo"),
      `quiet: false watch must not advertise private emit.tsbuildinfo, got:\n${verbose1.stdout}`,
    );
    assert.ok(
      verbose1.emittedFiles?.some(
        (file) => path.resolve(file) === path.join(dist2Dir, "a.js"),
      ),
      `expected dist2/a.js in emittedFiles, got ${JSON.stringify(verbose1.emittedFiles)}`,
    );
    assert.ok(
      !(verbose1.emittedFiles ?? []).some((file) =>
        file.endsWith(".tsbuildinfo"),
      ),
      `private emit.tsbuildinfo must be stripped from emittedFiles, got ${JSON.stringify(verbose1.emittedFiles)}`,
    );
  } finally {
    await verboseSession.close();
  }
}

function collectTsBuildInfoFiles(directory: string): string[] {
  const found: string[] = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) found.push(...collectTsBuildInfoFiles(full));
    else if (entry.name.endsWith(".tsbuildinfo")) found.push(full);
  }
  return found;
}
