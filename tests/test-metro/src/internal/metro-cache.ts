import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { resolveSourceBuildCachePaths } from "../../../../packages/ttsc/src/plugin/internal/source/resolveSourceBuildCachePaths";
import { TestMetroRuntime } from "./metro-runtime";

/**
 * Assertions for the reference-graph cache fingerprint (samchon/ttsc#721).
 *
 * Metro evaluates `getCacheKey` once per run and folds it into every file's
 * per-content cache key, so "two runs" are simulated the way Metro produces
 * them: a transform worker of its own per run (Metro starts new processes),
 * with the on-disk project mutated between runs. A key change between runs is
 * exactly Metro's re-transform trigger; a stable key is exactly its cache
 * reuse.
 */

/** Absolute path of the main snapshot file for a project root. */
function mainSnapshotPath(root: string): string {
  return path.join(
    root,
    "node_modules",
    ".cache",
    "ttsc",
    "metro",
    "snapshot",
    "graph-inputs.json",
  );
}

/** Absolute path of the snapshot directory for a project root. */
function snapshotDirectory(root: string): string {
  return path.dirname(mainSnapshotPath(root));
}

/** Parent cache directory where failed snapshot writes leave recovery files. */
function snapshotCacheDirectory(root: string): string {
  return path.dirname(snapshotDirectory(root));
}

/** List durable recovery documents left by failed snapshot writes. */
function listSnapshotRecoveryFiles(root: string): string[] {
  const directory = snapshotCacheDirectory(root);
  if (!fs.existsSync(directory)) {
    return [];
  }
  return fs
    .readdirSync(directory)
    .filter((name) => name.startsWith("unhealthy-") && name.endsWith(".json"))
    .map((name) => path.join(directory, name));
}

/**
 * Make a directory unusable by replacing it with a regular file, and return the
 * function that puts the directory back.
 *
 * Every creation or listing below the path then fails with a not-a-directory
 * error for any user, root included, so the failures below do not depend on
 * mode bits or Windows access control entries that a privileged process
 * ignores. The directory is moved aside rather than deleted, so its snapshot
 * state survives for the assertions that follow the restoration.
 */
function obstructWithRegularFile(target: string): () => void {
  const aside = `${target}.aside`;
  fs.renameSync(target, aside);
  fs.writeFileSync(target, "not a directory\n", "utf8");
  return () => {
    fs.rmSync(target, { force: true });
    fs.renameSync(aside, target);
  };
}

/** Parse the main snapshot document, failing the test when absent. */
function readMainSnapshot(root: string): {
  id: string;
  projects: string[];
  version: number;
} {
  return JSON.parse(fs.readFileSync(mainSnapshotPath(root), "utf8"));
}

/** List the per-worker snapshot files currently on disk. */
function listWorkerSnapshots(root: string): string[] {
  const directory = snapshotDirectory(root);
  if (!fs.existsSync(directory)) {
    return [];
  }
  return fs
    .readdirSync(directory)
    .filter(
      (name) =>
        name.startsWith("graph-inputs.worker-") && name.endsWith(".json"),
    )
    .map((name) => path.join(directory, name));
}

/** Union of the projects every worker snapshot on disk names. */
function workerSnapshotProjects(root: string): string[] {
  const union = new Set<string>();
  for (const file of listWorkerSnapshots(root)) {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const entry of parsed.projects) union.add(entry);
  }
  return [...union].sort();
}

/**
 * The view of a module that a worker delivers from a project beside the Metro
 * root, which the key of a first run does not walk.
 */
async function deliverFromOutside(root: string): Promise<any> {
  const outside = TestProject.tmpdir("ttsc-metro-outside-");
  TestProject.writeFiles(outside, {
    "tsconfig.json": '{"include":["src"]}',
    "src/index.ts": "export const outside = 1;\n",
  });
  const fingerprint = await TestMetroRuntime.loadFingerprint();
  const project = fingerprint.resolveProjectView({
    filename: path.join(outside, "src", "index.ts"),
    projectRoot: root,
  });
  assert.equal(
    path.basename(path.dirname(project.tsconfig)),
    path.basename(outside),
  );
  return project;
}

/**
 * Whether the config candidates that selected a project still answer as the
 * evidence of its results recorded them.
 */
async function selectionHolds(project: {
  discoveryInputs: readonly any[];
}): Promise<boolean> {
  const unplugin = await import("../../../../packages/unplugin/src/api");
  return project.discoveryInputs.every((input) => {
    const current = unplugin.captureWatchInputBaseline(input.file);
    return (
      current !== undefined &&
      unplugin.watchInputEvidenceMatchesBaseline(input.evidence, current)
    );
  });
}

/** Run `prepareSnapshot` the way `withTtsc` does at config load. */
export async function prepareSnapshot(root: string): Promise<string> {
  const fingerprint = await TestMetroRuntime.loadFingerprint();
  return fingerprint.prepareSnapshot(root);
}

/**
 * Create a plugin-less TypeScript project for fingerprint-only scenarios that
 * must not require the native compiler or a Go toolchain.
 */
export function createBareProject(): string {
  const root = TestProject.tmpdir("ttsc-metro-cache-");
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "src", "app.ts"),
    "export const value: number = 1;\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { strict: true }, include: ["src"] }),
    "utf8",
  );
  return root;
}

/** Compute one run's cache key: its own worker, Metro-shaped key options. */
async function singleRunKey(
  root: string,
  options: Record<string, unknown> = {},
): Promise<string> {
  return TestMetroRuntime.withTransformerEnv(
    {
      upstreamTransformer: TestMetroRuntime.fakeUpstreamPathOnDisk(),
      ...options,
    },
    (mod) => mod.getCacheKey({ projectRoot: root }),
  );
}

/**
 * The cache key that two runs of the present state share.
 *
 * A run that withdraws reuse takes a key of its own, which differs from every
 * other key. So a key that moved shows a changed input only if it repeats.
 */
async function cacheKeyForRun(
  root: string,
  options: Record<string, unknown> = {},
): Promise<string> {
  const key = await singleRunKey(root, options);
  assert.equal(
    await singleRunKey(root, options),
    key,
    "two runs of one state must share their key",
  );
  return key;
}

/** Asserts that two runs of the present state share no cache entry. */
async function assertRunsShareNoKey(
  root: string,
  message?: string,
): Promise<void> {
  assert.notEqual(await singleRunKey(root), await singleRunKey(root), message);
}

/**
 * The fingerprint module, whose every key must be one that a later run can
 * repeat. A nonce would pass for any key that has to move.
 */
async function loadFingerprintOfReusableKeys(): Promise<any> {
  const fingerprint = await TestMetroRuntime.loadFingerprint();
  return {
    ...fingerprint,
    computeProjectFingerprint: (props: unknown): string => {
      const key = fingerprint.computeProjectFingerprint(props);
      assert.match(key, /^[a-f0-9]{64}$/, "the state must have a reusable key");
      return key;
    },
  };
}

/**
 * Asserts the cache key is stable across two simulated runs of an unchanged
 * project. The negative twin of every invalidation case below: without it, the
 * fingerprint could "pass" invalidation tests by never letting Metro reuse a
 * cache entry at all.
 */
export async function assertCacheKeyStableAcrossRunsForUnchangedProject(): Promise<void> {
  const root = createBareProject();
  await prepareSnapshot(root);
  const first = await singleRunKey(root);
  const second = await singleRunKey(root);
  assert.equal(first.length, 64);
  assert.equal(first, second);
}

/**
 * Asserts editing project source content leaves the static cache key stable,
 * leaving per-module dependency validation to result evidence and its cache
 * store wrapper.
 */
export async function assertCacheKeyIgnoresProjectSourceContentChanges(): Promise<void> {
  const root = createBareProject();
  await prepareSnapshot(root);
  const before = await cacheKeyForRun(root);
  fs.writeFileSync(
    path.join(root, "src", "app.ts"),
    "export const value: 1 | 2 = 2;\n",
    "utf8",
  );
  const after = await cacheKeyForRun(root);
  assert.equal(before, after, "content edits stay out of the static key");
}

/**
 * Asserts the cache key covers a file whose directory differs from an include
 * spec only by case exactly when the compiler compares names insensitively, as
 * TypeScript-Go's rule answers for the executable it runs as, not as the
 * platform ordinarily does (samchon/ttsc#1563).
 */
export async function assertCacheKeyCoversRootSpecsUnderTheCompilerCaseRule(): Promise<void> {
  const root = createBareProject();
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { strict: true },
      include: ["src", "lib"],
    }),
    "utf8",
  );
  fs.mkdirSync(path.join(root, "Lib"));
  fs.writeFileSync(
    path.join(root, "Lib", "extra.ts"),
    "export const extra = 1;\n",
    "utf8",
  );
  const pluginRoot = resolveSourceBuildCachePaths(root).pluginRoot;
  fs.mkdirSync(pluginRoot, { recursive: true });
  const executable = path.join(
    fs.realpathSync.native(pluginRoot),
    "case-probe",
  );
  fs.writeFileSync(executable, "compiler case-policy witness\n", "utf8");
  // Independent filesystem witness for the pinned osvfs rule: Windows is
  // explicitly insensitive; other hosts stat the swapped executable spelling.
  const swapped = executable.replace(/[a-zA-Z]/g, (letter) =>
    letter === letter.toUpperCase()
      ? letter.toLowerCase()
      : letter.toUpperCase(),
  );
  const insensitive = process.platform === "win32" || fs.existsSync(swapped);
  await prepareSnapshot(root);
  const before = await cacheKeyForRun(root);
  fs.writeFileSync(
    path.join(root, "Lib", "extra2.ts"),
    "export const extra = 2;\n",
    "utf8",
  );
  const after = await cacheKeyForRun(root);
  assert.equal(
    before !== after,
    insensitive,
    insensitive
      ? "the key missed a root file the compiler matches"
      : "the key covered a file the compiler leaves out",
  );
}

/**
 * Asserts a deleted-and-recreated snapshot mints a new epoch: the recorded
 * out-of-walk set of the old epoch is unknown, so its keys must never alias.
 * Guards the residual staleness path of a wiped `node_modules` combined with a
 * retained Metro cache directory in the OS temp dir.
 */
export async function assertCacheKeyChangesWhenSnapshotRecreated(): Promise<void> {
  const root = createBareProject();
  await prepareSnapshot(root);
  const before = await cacheKeyForRun(root);
  fs.rmSync(snapshotDirectory(root), { force: true, recursive: true });
  await prepareSnapshot(root);
  const after = await cacheKeyForRun(root);
  assert.notEqual(before, after);
}

/**
 * Asserts that without a readable snapshot the key folds a per-run nonce: two
 * runs never share a key, so an unknown out-of-walk input set can never serve
 * stale output. This is the sound degradation for unwritable cache directories
 * and for transformer use without `withTtsc`.
 */
export async function assertCacheKeyFoldsNonceWithoutReadableSnapshot(): Promise<void> {
  const root = createBareProject();
  const first = await singleRunKey(root);
  const second = await singleRunKey(root);
  assert.equal(first.length, 64);
  assert.notEqual(first, second);
}

/**
 * Asserts a failed worker write cannot leave a readable old main snapshot in
 * charge of cache reuse. The snapshot directory is obstructed, so the worker
 * persists its pending observation beside it, and every key nonces. Once the
 * directory is back, the recovery file alone still untrusts the readable main
 * snapshot; a later successful retry plus compaction restores a stable key
 * under a fresh epoch.
 */
export async function assertCacheKeyFoldsNonceAfterSnapshotWriteFailure(): Promise<void> {
  const root = createBareProject();
  await prepareSnapshot(root);
  const originalIdentity = readMainSnapshot(root).id;
  const originalKey = await cacheKeyForRun(root);
  const { createSnapshotRecorder } = await TestMetroRuntime.loadFingerprint();
  const recorder = createSnapshotRecorder("a".repeat(32));
  const project = await deliverFromOutside(root);

  const restore = obstructWithRegularFile(snapshotDirectory(root));
  try {
    recorder.record({ project });
    assert.equal(listSnapshotRecoveryFiles(root).length, 1);
    await assertRunsShareNoKey(root);
  } finally {
    restore();
  }
  assert.deepEqual(listWorkerSnapshots(root), []);
  assert.equal(readMainSnapshot(root).id, originalIdentity);
  assert.equal(listSnapshotRecoveryFiles(root).length, 1);
  await assertRunsShareNoKey(
    root,
    "the recovery file alone must untrust a readable main snapshot",
  );

  // The same observation retries because the failed publication stayed dirty.
  recorder.record({ project });
  assert.deepEqual(workerSnapshotProjects(root), [project.tsconfig]);
  await prepareSnapshot(root);

  const recovered = readMainSnapshot(root);
  assert.notEqual(recovered.id, originalIdentity);
  assert.deepEqual(recovered.projects, [project.tsconfig]);
  assert.deepEqual(listWorkerSnapshots(root), []);
  assert.deepEqual(listSnapshotRecoveryFiles(root), []);
  assert.notEqual(await cacheKeyForRun(root), originalKey);
}

/**
 * Asserts a failed main-snapshot rewrite follows the same durable degradation:
 * the obstructed compaction leaves its recovery document, the old readable main
 * cannot authorize reuse once it is reachable again, and the recovery compacts
 * the pending worker file under a new id.
 */
export async function assertCacheKeyFoldsNonceAfterSnapshotCompactionFailure(): Promise<void> {
  const root = createBareProject();
  const external = path.join(root, "..", "compacted", "tsconfig.json");
  await prepareSnapshot(root);
  const originalIdentity = readMainSnapshot(root).id;
  fs.writeFileSync(
    path.join(snapshotDirectory(root), "graph-inputs.worker-test.json"),
    JSON.stringify({ projects: [external], version: 8 }),
    "utf8",
  );

  const restore = obstructWithRegularFile(snapshotDirectory(root));
  try {
    const failed = await prepareSnapshot(root);
    assert.match(
      failed,
      /^nonce:[a-f0-9]{32}$/,
      "a failed compaction must hand out a non-reusable run token",
    );
    assert.equal(listSnapshotRecoveryFiles(root).length, 1);
    await assertRunsShareNoKey(root);
  } finally {
    restore();
  }
  assert.equal(readMainSnapshot(root).id, originalIdentity);
  assert.equal(listSnapshotRecoveryFiles(root).length, 1);
  await assertRunsShareNoKey(
    root,
    "the recovery file alone must untrust the readable main snapshot",
  );

  await prepareSnapshot(root);
  const recovered = readMainSnapshot(root);
  assert.notEqual(recovered.id, originalIdentity);
  assert.deepEqual(recovered.projects, [external]);
  assert.deepEqual(listWorkerSnapshots(root), []);
  assert.deepEqual(listSnapshotRecoveryFiles(root), []);
  await cacheKeyForRun(root);
}

/**
 * Asserts snapshot maintenance fails closed when neither the snapshot directory
 * nor its parent recovery location can accept a write. The parent cache
 * directory is obstructed, which removes both. A reusable worker throws, while
 * preparation transports a non-reusable run token so a later process cannot
 * trust an old main file that becomes readable again.
 */
export async function assertSnapshotFailureWithoutRecoveryStorageFailsClosed(): Promise<void> {
  const root = createBareProject();
  const runId = await prepareSnapshot(root);
  const fingerprint = await TestMetroRuntime.loadFingerprint();
  fingerprint.computeProjectFingerprint({ projectRoot: root, runId });
  const project = await deliverFromOutside(root);
  const restoreCache = obstructWithRegularFile(snapshotCacheDirectory(root));
  let nonReusableRunId: string;
  try {
    assert.throws(
      () => fingerprint.createSnapshotRecorder(runId).record({ project }),
      {
        message:
          "Unable to persist a Metro snapshot observation or its recovery record.",
        name: "AggregateError",
      },
      "a worker with a run key must fail closed even while the old main snapshot is unreachable",
    );
    nonReusableRunId = await prepareSnapshot(root);
    assert.match(
      nonReusableRunId,
      /^nonce:[a-f0-9]{32}$/,
      "preparation must carry an unpersisted failure across process boundaries",
    );
  } finally {
    restoreCache();
  }

  await prepareSnapshot(root);
  assert.deepEqual(listSnapshotRecoveryFiles(root), []);
  assert.notEqual(
    fingerprint.computeProjectFingerprint({
      projectRoot: root,
      runId: nonReusableRunId!,
    }),
    fingerprint.computeProjectFingerprint({
      projectRoot: root,
      runId: nonReusableRunId!,
    }),
    "a non-reusable run token must still force a nonce after the old main snapshot returns",
  );
  await cacheKeyForRun(root);

  // Storage that is readable and refuses every write. The recorder may stay
  // silent only when no key can be reused over the lost observation.
  const refuse = (): never => {
    throw Object.assign(new Error("read-only"), { code: "EROFS" });
  };
  for (const { name, prepared, run, throws } of [
    {
      name: "a reusable run",
      prepared: true,
      run: "a".repeat(32),
      throws: true,
    },
    { name: "a readable main", prepared: true, run: undefined, throws: true },
    { name: "no main", prepared: false, run: undefined, throws: false },
    {
      name: "a non-reusable run",
      prepared: true,
      run: `nonce:${"a".repeat(32)}`,
      throws: false,
    },
  ]) {
    const readOnly = createBareProject();
    if (prepared) await prepareSnapshot(readOnly);
    const recorder = fingerprint.createSnapshotRecorder(run, {
      mkdirSync: refuse,
      renameSync: refuse,
      rmSync: () => undefined,
      writeFileSync: refuse,
    });
    const unwalked = await deliverFromOutside(readOnly);
    const record = (): void => recorder.record({ project: unwalked });
    if (throws)
      assert.throws(
        record,
        (error: unknown) =>
          error instanceof AggregateError &&
          error.errors.length === 2 &&
          error.errors.every(({ code }) => code === "EROFS"),
        name,
      );
    else assert.doesNotThrow(record, name);
    assert.deepEqual(listWorkerSnapshots(readOnly), [], name);
    assert.deepEqual(listSnapshotRecoveryFiles(readOnly), [], name);
    assert.equal(
      fingerprint.readSnapshotState(readOnly),
      undefined,
      `${name}: this process trusts no state it failed to extend`,
    );
  }
}

/**
 * Asserts a claimed worker file a compaction merged but could not remove is not
 * merged again. On Windows a process holding the file, such as an antivirus
 * scan of a file just written, makes its removal fail. A leftover merged again
 * would bring back a project the main snapshot has forgotten since.
 */
export async function assertCompactionDoesNotMergeALeftoverClaimedFileAgain(): Promise<void> {
  const root = createBareProject();
  await prepareSnapshot(root);
  const mergedMain = readMainSnapshot(root);
  const claimed = "graph-inputs.worker-claimed-retained.json";
  // Model the published state after main commit and before successful unlink.
  // Both readers must honor the compacted identity rather than replay the file.
  fs.writeFileSync(
    mainSnapshotPath(root),
    JSON.stringify({
      ...mergedMain,
      compacted: [claimed],
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(snapshotDirectory(root), claimed),
    JSON.stringify({
      projects: [path.join(root, "..", "forgotten", "tsconfig.json")],
      version: 8,
    }),
    "utf8",
  );
  const merged = readMainSnapshot(root).id;
  assert.equal(
    listWorkerSnapshots(root).length,
    1,
    "the committed claimed document is available to the reader",
  );
  const observed = (await TestMetroRuntime.loadFingerprint()).readSnapshotState(
    root,
  );
  assert.deepEqual(
    observed,
    { id: merged, projects: [] },
    "a reader must not replay the leftover",
  );

  await prepareSnapshot(root);
  assert.equal(
    readMainSnapshot(root).id,
    merged,
    "a leftover the main snapshot already holds must not rotate the epoch",
  );
  assert.deepEqual(
    readMainSnapshot(root).projects,
    [],
    "a compaction must not merge the leftover again",
  );
  assert.deepEqual(
    listWorkerSnapshots(root),
    [],
    "the next compaction removes the leftover",
  );
}

/**
 * Asserts preparing a snapshot for a nonexistent project root touches nothing:
 * Metro verifies the root exists before running, so such a base can never be a
 * working setup, and `withTtsc` must not materialize directory trees at
 * arbitrary filesystem paths as a side effect.
 */
export async function assertPrepareSnapshotSkipsNonexistentRoot(): Promise<void> {
  const missing = path.join(
    TestProject.tmpdir("ttsc-metro-missing-"),
    "does-not-exist",
  );
  await prepareSnapshot(missing);
  assert.equal(fs.existsSync(missing), false);
}

/**
 * Asserts the reader refuses every document that breaks one rule of the
 * snapshot format, and that compaction heals each place such a document can
 * stand: a worker file, the main file and a recovery file.
 *
 * Every row changes one field of a document the reader accepts, so a refusal
 * names the rule that made it.
 */
export async function assertPrepareSnapshotHealsCorruptWorkerFile(): Promise<void> {
  const root = createBareProject();
  const fingerprint = await TestMetroRuntime.loadFingerprint();
  await prepareSnapshot(root);
  const first = path.join(root, "src", "app.ts");
  const second = path.join(root, "src", "secondary.ts");
  const document = {
    compacted: ["graph-inputs.worker-claimed-a.json"],
    id: "0".repeat(32),
    projects: [first, second],
    version: 8,
  };
  const worker = path.join(
    snapshotDirectory(root),
    "graph-inputs.worker-row.json",
  );
  const read = (text: string): unknown => {
    fs.writeFileSync(worker, text, "utf8");
    return fingerprint.readSnapshotState(root);
  };
  assert.deepEqual(
    (read(JSON.stringify(document)) as { projects: string[] } | undefined)
      ?.projects,
    [first, second],
    "the unchanged document is accepted",
  );
  for (const text of ["{ torn", "null", "[]", "7"])
    assert.equal(read(text), undefined, text);
  for (const change of [
    { foreign: true },
    { files: [] },
    { version: 7 },
    { version: 9 },
    { version: "8" },
    { projects: {} },
    { projects: [7] },
    { projects: ["tsconfig.json"] },
    { projects: [first, first] },
    { projects: [second, first] },
    { id: 7 },
    { id: "0".repeat(31) },
    { id: "A".repeat(32) },
    { compacted: {} },
    { compacted: [] },
    { compacted: [7] },
    { compacted: ["../graph-inputs.worker-claimed-a.json"] },
    { compacted: ["graph-inputs.worker-a.json"] },
    { compacted: [...document.compacted, ...document.compacted] },
  ])
    assert.equal(
      read(JSON.stringify({ ...document, ...change })),
      undefined,
      JSON.stringify(change),
    );
  fs.rmSync(worker);

  for (const { corrupt, name } of [
    { corrupt: worker, name: "worker" },
    { corrupt: mainSnapshotPath(root), name: "main" },
    {
      corrupt: path.join(
        snapshotCacheDirectory(root),
        "unhealthy-corrupt.json",
      ),
      name: "recovery",
    },
  ]) {
    const id = readMainSnapshot(root).id;
    fs.writeFileSync(
      corrupt,
      JSON.stringify({ ...document, id, projects: "none" }),
      "utf8",
    );
    await assertRunsShareNoKey(
      root,
      `malformed ${name} state must disable reuse by itself`,
    );
    await prepareSnapshot(root);
    assert.equal(
      fs.existsSync(corrupt),
      name === "main",
      `malformed ${name} state must be swept or replaced`,
    );
    assert.notEqual(
      readMainSnapshot(root).id,
      id,
      `malformed ${name} state must rotate the epoch`,
    );
    // The healed state has a key that later runs share again.
    await cacheKeyForRun(root);
  }
}

/** Verify config selection, link topology and run-baseline transitions. */
export async function assertRecorderGuardsImplicitDependencyTransitions(): Promise<void> {
  const fingerprint = await loadFingerprintOfReusableKeys();

  // The static project map enumerates config candidates at and below Metro's
  // projectRoot, while nearest-config selection can continue above it. The key
  // walks the project selected there, so a worker that delivers from it has
  // nothing to record.
  const ancestorRoot = createBareProject();
  const ancestorApp = path.join(ancestorRoot, "packages", "app");
  const ancestorSource = path.join(ancestorApp, "src", "index.ts");
  fs.mkdirSync(path.dirname(ancestorSource), { recursive: true });
  fs.writeFileSync(ancestorSource, "export const ancestor = true;\n", "utf8");
  const ancestorRunId = await prepareSnapshot(ancestorApp);
  fingerprint.computeProjectFingerprint({
    projectRoot: ancestorApp,
    runId: ancestorRunId,
  });
  const ancestorProject = fingerprint.resolveProjectView({
    filename: ancestorSource,
    projectRoot: ancestorApp,
  });
  assert.equal(
    ancestorProject.tsconfig,
    path.join(ancestorRoot, "tsconfig.json"),
  );
  fingerprint
    .createSnapshotRecorder(ancestorRunId)
    .record({ project: ancestorProject });
  assert.deepEqual(
    listWorkerSnapshots(ancestorApp),
    [],
    "a project above projectRoot that the key walked must not be recorded",
  );

  // Two projects behind links below the root, equal in every name and text.
  // Swapping their targets leaves all of that alone and gives each module
  // another file, so only the native identities can move the key.
  const swapRoot = createBareProject();
  const swapTargets = ["a", "b"].map((name) => {
    const target = TestProject.tmpdir(`ttsc-metro-swap-target-${name}-`);
    TestProject.writeFiles(target, {
      "tsconfig.json": '{"include":["src"]}',
      "src/index.ts": `export const swapped = "${name}";\n`,
    });
    return target;
  });
  const linkSwapTargets = (targets: readonly string[]): void => {
    for (const [index, target] of targets.entries()) {
      const alias = path.join(swapRoot, `linked-${index}`);
      fs.rmSync(alias, { force: true, recursive: true });
      fs.symlinkSync(
        target,
        alias,
        process.platform === "win32" ? "junction" : "dir",
      );
    }
  };
  linkSwapTargets(swapTargets);
  await prepareSnapshot(swapRoot);
  const swapKey = (): string =>
    fingerprint.computeProjectFingerprint({ projectRoot: swapRoot });
  const swapBefore = swapKey();
  assert.equal(
    swapKey(),
    swapBefore,
    "an unchanged lexical-to-physical mapping must keep a stable key",
  );
  linkSwapTargets([...swapTargets].reverse());
  assert.notEqual(
    swapKey(),
    swapBefore,
    "swapping physical targets between lexical projects must change the key",
  );
  linkSwapTargets(swapTargets);
  assert.equal(swapKey(), swapBefore, "the first mapping has the first key");

  const selectionRoot = createBareProject();
  const nestedRoot = path.join(selectionRoot, "nested");
  const nestedSource = path.join(nestedRoot, "index.ts");
  const nestedConfig = path.join(nestedRoot, "tsconfig.json");
  fs.mkdirSync(nestedRoot);
  fs.writeFileSync(nestedSource, "export const nested = true;\n", "utf8");
  fs.writeFileSync(
    nestedConfig,
    JSON.stringify({ include: ["index.ts"] }),
    "utf8",
  );
  let nestedConfigSelections = 0;
  const parentSelection = fingerprint.resolveProjectView({
    filename: nestedSource,
    projectDiscoveryFilesystem: {
      stat: (location: string) => {
        if (path.resolve(location) === path.resolve(nestedConfig)) {
          nestedConfigSelections += 1;
          if (nestedConfigSelections === 1) {
            throw new Error("temporarily unavailable");
          }
        }
        return fs.statSync(location);
      },
    },
    projectRoot: selectionRoot,
  });
  assert.equal(
    parentSelection.tsconfig,
    path.join(selectionRoot, "tsconfig.json"),
    "the worker must freeze the parent selected while the nearer config is unavailable",
  );
  assert.equal(
    nestedConfigSelections,
    1,
    "worker evidence must reuse the predicate that selected the project",
  );
  assert.equal(
    await selectionHolds(parentSelection),
    false,
    "a result selected without a config that is back must not be reused",
  );
  assert.equal(
    await selectionHolds(
      fingerprint.resolveProjectView({
        filename: nestedSource,
        projectRoot: selectionRoot,
      }),
    ),
    true,
    "a selection the present files make must hold",
  );

  const corruptRoot = createBareProject();
  const corruptRunId = await prepareSnapshot(corruptRoot);
  const corruptKey = fingerprint.computeProjectFingerprint({
    projectRoot: corruptRoot,
    runId: corruptRunId,
  });
  const corruptBaselinePath = path.join(
    snapshotDirectory(corruptRoot),
    `key-baseline-${corruptRunId}.json`,
  );
  const written = fs.readFileSync(corruptBaselinePath, "utf8");
  const baseline = JSON.parse(written) as { projects: string[] };
  assert.equal(baseline.projects.length, 1);
  for (const { change, name, refused } of [
    { change: {}, name: "unchanged", refused: false },
    { change: { version: 7 }, name: "another version", refused: true },
    { change: { runId: "0".repeat(32) }, name: "another run", refused: true },
    {
      change: { projects: [7] },
      name: "non-string project",
      refused: true,
    },
    {
      change: { projects: [...baseline.projects, ...baseline.projects] },
      name: "repeated project",
      refused: true,
    },
    {
      change: { projects: { length: 0 } },
      name: "projects that are no list",
      refused: true,
    },
  ]) {
    fs.writeFileSync(
      corruptBaselinePath,
      JSON.stringify({ ...baseline, ...change }),
      "utf8",
    );
    // A recorder reads its baseline once, so each row takes one of its own.
    fingerprint.createSnapshotRecorder(corruptRunId).record({
      project: fingerprint.resolveProjectView({ projectRoot: corruptRoot }),
    });
    // A baseline that is refused proves no walk of the project.
    assert.deepEqual(
      workerSnapshotProjects(corruptRoot),
      refused ? [path.join(corruptRoot, "tsconfig.json")] : [],
      name,
    );
    for (const file of listWorkerSnapshots(corruptRoot)) fs.rmSync(file);
  }

  // Workers of a run may have read its baseline already, so a key that walks
  // other projects under the same run is withdrawn instead of replacing it.
  fs.writeFileSync(corruptBaselinePath, written, "utf8");
  const again = (await TestMetroRuntime.loadFingerprint())
    .computeProjectFingerprint;
  const keyed = { projectRoot: corruptRoot, runId: corruptRunId };
  assert.equal(again(keyed), corruptKey, "an equal walk keeps the baseline");
  TestProject.writeFiles(corruptRoot, {
    "nested/tsconfig.json": '{"include":["."]}',
    "nested/index.ts": "export const nested = 1;\n",
  });
  assert.match(again(keyed), /^nonce:/);
  assert.equal(fs.readFileSync(corruptBaselinePath, "utf8"), written);
  assert.notEqual(
    fingerprint.computeProjectFingerprint({ projectRoot: corruptRoot }),
    corruptKey,
  );
}

/**
 * Verifies the two-run resolution-precedence transition: a file appears at a
 * higher-priority candidate that was absent during run one.
 *
 * One candidate lies outside the project's `include`. No walk names it, so the
 * key stays and the evidence of the results that consulted it answers. The
 * other becomes a member of the program, which can affect every module, so it
 * moves the key.
 */
export async function assertCacheKeyChangesWhenSupersedingCandidateAppears(): Promise<void> {
  const root = createBareProject();
  const outside = path.join(root, "resolved.ts");
  const member = path.join(root, "src", "generated.ts");
  await prepareSnapshot(root);
  const absent = await cacheKeyForRun(root);
  const text = "export const generated = true;\n";
  fs.writeFileSync(outside, text, "utf8");
  assert.equal(
    await cacheKeyForRun(root),
    absent,
    "a candidate outside the program appeared",
  );
  fs.writeFileSync(member, text, "utf8");
  assert.notEqual(await cacheKeyForRun(root), absent, "a member appeared");
  fs.rmSync(member);
  assert.equal(await cacheKeyForRun(root), absent, "the member is gone again");
}

/**
 * Asserts `withTtsc` prepares the snapshot epoch in the config process: the
 * main snapshot exists with a random id before any worker or `getCacheKey`
 * call, which is what keeps unchanged projects on a stable key from the second
 * run onward.
 */
export async function assertWithTtscPreparesTheSnapshot(): Promise<void> {
  const root = createBareProject();
  const { withTtsc } = await TestMetroRuntime.configure();
  const config = withTtsc({ projectRoot: root, transformer: {} });
  assert.equal(typeof config.transformer.babelTransformerPath, "string");
  const main = readMainSnapshot(root);
  assert.equal(typeof main.id, "string");
  assert.notEqual(main.id.length, 0);
  assert.deepEqual(main.projects, []);
}

/**
 * Asserts Metro asks the membership policy the way the adapter does.
 *
 * Both packages answer which files belong to one project, so they must select
 * the same config file and derive the same final policy from it
 * (samchon/ttsc#1316). A compiler-options overlay can widen the program through
 * `allowJs`, and its path-valued options replace the inherited `outDir` and
 * `declarationDir` exclusions rather than append to them.
 */
export async function assertMetroAsksTheAdaptersPolicy(): Promise<void> {
  const fingerprint = await loadFingerprintOfReusableKeys();
  const { computeProjectFingerprint } =
    await TestMetroRuntime.loadFingerprint();
  const unplugin = await import("../../../../packages/unplugin/src/api");
  const root = createBareProject();
  const leaf = path.join(root, "tsconfig.json");
  const app = path.join(root, "packages", "app");
  const sourceDirectory = path.join(app, "src");
  const rootConfig = JSON.parse(fs.readFileSync(leaf, "utf8")) as {
    compilerOptions: Record<string, unknown>;
    exclude?: string[];
  };
  rootConfig.exclude = ["packages"];
  fs.writeFileSync(leaf, JSON.stringify(rootConfig), "utf8");
  fs.mkdirSync(sourceDirectory, { recursive: true });
  fs.mkdirSync(path.join(app, "tsconfig.json"));
  // A name of its own answers the directory's case policy without a process.
  fs.writeFileSync(path.join(app, "tsconfig.json", "kept.txt"), "");
  const adapterProject = unplugin.findNearestProjectTsconfig(sourceDirectory);
  const metroProject = fingerprint.resolveProjectView({ projectRoot: app });
  assert.equal(adapterProject, leaf);
  assert.equal(
    metroProject.policy.sources[0],
    adapterProject,
    "Metro and unplugin must skip the same directory collision and select the same project file",
  );
  const nestedSource = path.join(sourceDirectory, "index.ts");
  fs.writeFileSync(nestedSource, "export const nested = true;\n", "utf8");
  fingerprint.prepareSnapshot(root);
  const beforeNestedProject = fingerprint.computeProjectFingerprint({
    projectRoot: root,
  });
  fs.rmSync(path.join(app, "tsconfig.json"), { recursive: true });
  const nestedConfig = path.join(app, "tsconfig.json");
  fs.writeFileSync(
    nestedConfig,
    JSON.stringify({
      compilerOptions: { allowJs: true, outDir: "build" },
      include: ["src"],
    }),
    "utf8",
  );
  assert.notEqual(
    beforeNestedProject,
    fingerprint.computeProjectFingerprint({ projectRoot: root }),
    "a directory becoming a nested config file must change the project map",
  );
  const nestedProject = fingerprint.resolveProjectView({
    filename: nestedSource,
    projectRoot: root,
  });
  assert.equal(
    nestedProject.policy.sources[0],
    nestedConfig,
    "Metro must resolve the recorder project from the transformed file",
  );
  assert.deepEqual(
    nestedProject.roots,
    [app],
    "the nested project must own its routed fingerprint subtree",
  );
  const beforeNestedJavaScript = fingerprint.computeProjectFingerprint({
    projectRoot: root,
  });
  fs.writeFileSync(
    path.join(sourceDirectory, "arrived.js"),
    "export const arrived = true;\n",
    "utf8",
  );
  assert.notEqual(
    beforeNestedJavaScript,
    fingerprint.computeProjectFingerprint({ projectRoot: root }),
    "a source admitted only by the nested config must change the key even below the root project's exclusion",
  );
  const beforeNestedOutput = fingerprint.computeProjectFingerprint({
    projectRoot: root,
  });
  fs.mkdirSync(path.join(app, "build"), { recursive: true });
  fs.writeFileSync(
    path.join(app, "build", "emitted.ts"),
    "export const emitted = true;\n",
    "utf8",
  );
  assert.equal(
    beforeNestedOutput,
    fingerprint.computeProjectFingerprint({ projectRoot: root }),
    "the nested outDir must stay outside every routed project walk",
  );
  const inheritedConfig = path.join(app, "tsconfig.base.json");
  const directConfigKey = fingerprint.computeProjectFingerprint({
    projectRoot: root,
  });
  fs.writeFileSync(
    inheritedConfig,
    JSON.stringify({
      compilerOptions: { allowJs: true, outDir: "build" },
    }),
    "utf8",
  );
  fs.writeFileSync(
    nestedConfig,
    JSON.stringify({ extends: "./tsconfig.base.json", include: ["src"] }),
    "utf8",
  );
  const inheritedConfigKey = fingerprint.computeProjectFingerprint({
    projectRoot: root,
  });
  assert.notEqual(
    directConfigKey,
    inheritedConfigKey,
    "changing the nested config's effective ancestry must change the project map",
  );
  const explicitKey = fingerprint.computeProjectFingerprint({
    explicitProject: leaf,
    projectRoot: root,
  });
  fs.writeFileSync(
    inheritedConfig,
    JSON.stringify({
      compilerOptions: {
        allowJs: true,
        outDir: "build",
        target: "ES2022",
      },
    }),
    "utf8",
  );
  const changedAncestryKey = fingerprint.computeProjectFingerprint({
    projectRoot: root,
  });
  assert.notEqual(
    inheritedConfigKey,
    changedAncestryKey,
    "editing an inherited nested config must change the implicit key",
  );
  assert.equal(
    explicitKey,
    fingerprint.computeProjectFingerprint({
      explicitProject: leaf,
      projectRoot: root,
    }),
    "an explicit root project must not join the implicit nested-project map",
  );
  const explicitConfigText = fs.readFileSync(leaf, "utf8");
  const explicitConfig = JSON.parse(explicitConfigText) as {
    compilerOptions?: Record<string, unknown>;
  };
  explicitConfig.compilerOptions = {
    ...(explicitConfig.compilerOptions ?? {}),
    target: "ES2020",
  };
  fs.writeFileSync(leaf, JSON.stringify(explicitConfig), "utf8");
  assert.notEqual(
    explicitKey,
    fingerprint.computeProjectFingerprint({
      explicitProject: leaf,
      projectRoot: root,
    }),
    "an explicit project must fingerprint its config graph before any worker snapshot exists",
  );
  fs.writeFileSync(leaf, explicitConfigText, "utf8");

  fs.rmSync(nestedConfig);
  const missingConfigKey = fingerprint.computeProjectFingerprint({
    projectRoot: root,
  });
  assert.notEqual(
    changedAncestryKey,
    missingConfigKey,
    "removing a nested config file must change the project map",
  );
  assert.equal(
    missingConfigKey,
    fingerprint.computeProjectFingerprint({ projectRoot: root }),
    "a complete project map without the nested config must remain reusable",
  );
  fs.writeFileSync(
    nestedConfig,
    JSON.stringify({ extends: "./tsconfig.base.json", include: ["src"] }),
    "utf8",
  );
  const appearedConfigKey = fingerprint.computeProjectFingerprint({
    projectRoot: root,
  });
  assert.notEqual(
    missingConfigKey,
    appearedConfigKey,
    "a nested config appearing at an absent candidate must change the project map",
  );
  fs.rmSync(nestedConfig);
  fs.mkdirSync(nestedConfig);
  fs.writeFileSync(path.join(nestedConfig, "kept.txt"), "");
  const directoryConfigKey = fingerprint.computeProjectFingerprint({
    projectRoot: root,
  });
  assert.notEqual(
    appearedConfigKey,
    directoryConfigKey,
    "a nested config file becoming a directory must change the project map",
  );
  fs.rmSync(nestedConfig, { recursive: true });
  fs.writeFileSync(
    nestedConfig,
    JSON.stringify({ extends: "./tsconfig.base.json", include: ["src"] }),
    "utf8",
  );
  assert.notEqual(
    directoryConfigKey,
    fingerprint.computeProjectFingerprint({ projectRoot: root }),
    "a nested config directory becoming a file must change the project map",
  );
  const incompleteFilesystem = {
    readdir: (location: string) => {
      if (path.resolve(location) === path.resolve(app)) {
        throw new Error("unreadable project subtree");
      }
      return fs.readdirSync(location, { withFileTypes: true });
    },
    stat: (location: string) => fs.statSync(location),
  };
  assert.notEqual(
    computeProjectFingerprint({
      projectDiscoveryFilesystem: incompleteFilesystem,
      projectRoot: root,
    }),
    computeProjectFingerprint({
      projectDiscoveryFilesystem: incompleteFilesystem,
      projectRoot: root,
    }),
    "an incomplete project-map traversal must produce a nonce instead of a reusable key",
  );
  fs.writeFileSync(
    nestedConfig,
    JSON.stringify({ extends: "./missing-base.json", include: ["src"] }),
    "utf8",
  );
  // One broken config below the root must not cost every module its cache, and
  // its repair must move the key.
  const missingBase = path.join(app, "missing-base.json");
  const unresolvedKey = fingerprint.computeProjectFingerprint({
    projectRoot: root,
  });
  assert.equal(
    unresolvedKey,
    fingerprint.computeProjectFingerprint({ projectRoot: root }),
    "a base that does not resolve is keyed as absent",
  );
  fs.writeFileSync(missingBase, "{ broken", "utf8");
  const unparsedKey = fingerprint.computeProjectFingerprint({
    projectRoot: root,
  });
  assert.notEqual(unparsedKey, unresolvedKey);
  assert.equal(
    unparsedKey,
    fingerprint.computeProjectFingerprint({ projectRoot: root }),
    "a config that does not parse is keyed by its text",
  );
  fs.writeFileSync(missingBase, "{}", "utf8");
  assert.notEqual(
    unparsedKey,
    fingerprint.computeProjectFingerprint({ projectRoot: root }),
    "a repaired base moves the key",
  );
  fs.rmSync(missingBase);
  assert.equal(
    unresolvedKey,
    fingerprint.computeProjectFingerprint({ projectRoot: root }),
  );
  const unreadable = (file: string): string => {
    if (path.basename(file) === path.basename(missingBase))
      throw Object.assign(new Error("denied"), { code: "EACCES" });
    return fs.readFileSync(file, "utf8");
  };
  assert.notEqual(
    computeProjectFingerprint({
      projectRoot: root,
      readConfigText: unreadable,
    }),
    computeProjectFingerprint({
      projectRoot: root,
      readConfigText: unreadable,
    }),
    "a config that cannot be read must produce a nonce instead of a reusable key",
  );
  fs.writeFileSync(
    nestedConfig,
    JSON.stringify({ extends: "./tsconfig.base.json", include: ["src"] }),
    "utf8",
  );

  const sharedProjectRoot = TestProject.tmpdir("ttsc-metro-shared-project-");
  const sharedSource = path.join(sharedProjectRoot, "src", "index.ts");
  const sharedDependency = path.join(sharedProjectRoot, "src", "dependency.ts");
  fs.mkdirSync(path.dirname(sharedSource), { recursive: true });
  fs.writeFileSync(
    path.join(sharedProjectRoot, "tsconfig.json"),
    JSON.stringify({ include: ["src"] }),
    "utf8",
  );
  fs.writeFileSync(sharedSource, "export const shared = true;\n", "utf8");
  fs.writeFileSync(sharedDependency, "export const dependency = 1;\n", "utf8");
  const sharedProject = fingerprint.resolveProjectView({
    filename: sharedSource,
    projectRoot: root,
  });

  const linkedProjectTarget = TestProject.tmpdir("ttsc-metro-linked-project-");
  const linkedProject = path.join(root, "linked-project");
  fs.mkdirSync(path.join(linkedProjectTarget, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(linkedProjectTarget, "tsconfig.json"),
    JSON.stringify({ include: ["src"] }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(linkedProjectTarget, "src", "index.ts"),
    "export const linked = true;\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(linkedProjectTarget, "src", "dependency.ts"),
    "export const dependency = 1;\n",
    "utf8",
  );
  fs.symlinkSync(
    linkedProjectTarget,
    linkedProject,
    process.platform === "win32" ? "junction" : "dir",
  );
  const linkedSource = path.join(linkedProject, "src", "index.ts");
  const linkedDependency = path.join(linkedProject, "src", "dependency.ts");
  const linkedProjectView = fingerprint.resolveProjectView({
    filename: linkedSource,
    projectRoot: root,
  });

  const runId = await prepareSnapshot(root);
  const linkedProjectKey = fingerprint.computeProjectFingerprint({
    projectRoot: root,
    runId,
  });
  assert.ok(
    !linkedProjectKey.startsWith("nonce:"),
    "the linked project map must produce a reusable static key",
  );
  const externalRecorder = fingerprint.createSnapshotRecorder(runId);
  externalRecorder.record({ project: sharedProject });
  externalRecorder.record({ project: linkedProjectView });
  assert.deepEqual(
    workerSnapshotProjects(root),
    [path.resolve(sharedProject.tsconfig)],
    "an out-of-root project must be recorded while the linked one is covered by the static map",
  );
  fingerprint.prepareSnapshot(root);
  const beforeSharedEdit = fingerprint.computeProjectFingerprint({
    projectRoot: root,
  });
  const linkedNewSource = path.join(linkedProjectTarget, "src", "new.ts");
  fs.writeFileSync(linkedNewSource, "export const newMember = true;\n", "utf8");
  const afterLinkedAppearance = fingerprint.computeProjectFingerprint({
    projectRoot: root,
  });
  assert.notEqual(
    beforeSharedEdit,
    afterLinkedAppearance,
    "a new program member below a linked implicit project must change the static key before a worker runs",
  );
  const nearerSharedConfig = path.join(
    path.dirname(sharedSource),
    "tsconfig.json",
  );
  fs.writeFileSync(
    nearerSharedConfig,
    JSON.stringify({ extends: "../tsconfig.json", include: ["."] }),
    "utf8",
  );
  assert.equal(
    await selectionHolds(sharedProject),
    false,
    "a nearer config appearing in an out-of-root watchFolders project must refuse the results selected without it",
  );
  fs.rmSync(nearerSharedConfig);
  assert.equal(await selectionHolds(sharedProject), true);
  fs.writeFileSync(sharedDependency, "export const dependency = 2;\n", "utf8");
  assert.equal(
    afterLinkedAppearance,
    fingerprint.computeProjectFingerprint({ projectRoot: root }),
    "the content of an out-of-root project belongs to the evidence of its results",
  );
  fs.writeFileSync(
    path.join(sharedProjectRoot, "src", "new.ts"),
    "export const newMember = true;\n",
    "utf8",
  );
  const afterSharedAppearance = fingerprint.computeProjectFingerprint({
    projectRoot: root,
  });
  assert.notEqual(
    afterLinkedAppearance,
    afterSharedAppearance,
    "a new member of an out-of-root implicit project must change the next key",
  );
  fs.writeFileSync(
    path.join(linkedProjectTarget, "src", "dependency.ts"),
    "export const dependency = 2;\n",
    "utf8",
  );
  assert.equal(
    afterSharedAppearance,
    fingerprint.computeProjectFingerprint({ projectRoot: root }),
    "the content below a project link belongs to the evidence of its results",
  );

  const configured = JSON.parse(fs.readFileSync(leaf, "utf8")) as {
    compilerOptions: Record<string, unknown>;
    exclude?: string[];
  };
  delete configured.exclude;
  configured.compilerOptions.outDir = "src/inherited-output";
  configured.compilerOptions.declarationDir = "src/inherited-declarations";
  fs.writeFileSync(leaf, JSON.stringify(configured), "utf8");

  const strict = fingerprint.resolveProjectView({ projectRoot: root });
  assert.ok(
    !strict.policy.inputExtensions.includes(".js"),
    `a project without allowJs must not admit .js (got ${strict.policy.inputExtensions.join(" ")})`,
  );
  assert.ok(
    strict.policy.excludedDirectories.includes(
      path.join(root, "src", "inherited-output"),
    ),
    "without an overlay Metro must retain the inherited outDir exclusion",
  );
  assert.ok(
    strict.policy.excludedDirectories.includes(
      path.join(root, "src", "inherited-declarations"),
    ),
    "without an overlay Metro must retain the inherited declarationDir exclusion",
  );

  const overlay = {
    allowJs: true,
    declarationDir: "types",
    outDir: "build",
  };
  const widened = fingerprint.resolveProjectView({
    compilerOptions: overlay,
    projectRoot: root,
  });
  assert.ok(
    widened.policy.inputExtensions.includes(".js"),
    "the caller's compiler-options overlay must widen Metro's policy too",
  );
  assert.deepEqual(
    [...widened.policy.excludedDirectories].sort(),
    [path.join(root, "build"), path.join(root, "types")].sort(),
    "Metro must replace inherited output-directory exclusions with the overlay values",
  );
  const adapterPolicy = unplugin.mergeMembershipPolicyOverlay(
    unplugin.readProjectMembershipPolicy(leaf),
    overlay,
    root,
  );
  assert.deepEqual(
    widened.policy,
    adapterPolicy,
    "Metro and the unplugin adapter must resolve the same final membership policy",
  );

  // A directory occupying an `extends` candidate can never be the config, so
  // its children must not change the resolved policy.
  const declared = JSON.parse(fs.readFileSync(leaf, "utf8")) as object;
  fs.writeFileSync(
    leaf,
    JSON.stringify({ ...declared, extends: "./config" }),
    "utf8",
  );
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  const first = fingerprint.resolveProjectView({ projectRoot: root });
  fs.writeFileSync(path.join(root, "config", "note.txt"), "one", "utf8");
  const second = fingerprint.resolveProjectView({ projectRoot: root });
  assert.deepEqual(
    first.policy,
    second.policy,
    "a file inside a directory occupying an extends candidate must not change the policy",
  );

  // The other direction, and the one that makes the first safe to want: the
  // stamp still has to notice a real config arriving at a candidate path.
  // `./config` resolves to `config.json` when that file exists, so its
  // appearance changes the answer and must refresh the memo — a directory
  // contributing its existence instead of its mtime must not blind the stamp
  // to that. Widening `exclude` is what makes the refresh observable rather
  // than merely re-derived.
  fs.writeFileSync(
    path.join(root, "config.json"),
    JSON.stringify({ exclude: ["src/generated"] }),
    "utf8",
  );
  const third = fingerprint.resolveProjectView({ projectRoot: root });
  assert.notDeepEqual(
    second.policy,
    third.policy,
    "a config appearing at an extends candidate must change the policy",
  );
  assert.ok(
    third.policy.excludedDirectories.some((directory: string) =>
      directory.includes("generated"),
    ),
    `the refreshed policy must carry the new config's exclude (got ${JSON.stringify(third.policy.excludedDirectories)})`,
  );

  // And disappearing again, which #1316 asks for beside the appearance. A
  // candidate that stops existing is the same kind of state change as one that
  // starts, so the stamp has to move both ways or a project that deletes a
  // shared config keeps compiling under it.
  fs.rmSync(path.join(root, "config.json"));
  const fourth = fingerprint.resolveProjectView({ projectRoot: root });
  assert.notDeepEqual(
    third.policy,
    fourth.policy,
    "a config disappearing from an extends candidate must change the policy",
  );
  assert.ok(
    !fourth.policy.excludedDirectories.some((directory: string) =>
      directory.includes("generated"),
    ),
    "the refreshed policy must have dropped the deleted config's exclude",
  );
}

/**
 * Asserts the cache key covers a source the caller's compiler-options overlay
 * admits: "Metro's walk admits `.js` exactly as the adapter's does, provable
 * through `getCacheKey` responding to a new `.js` file" (samchon/ttsc#1316).
 *
 * The static key covers which files belong to the program, and the evidence of
 * each result covers their contents. A walk that ignored the overlay would miss
 * a new `.js`, which no stored result can name, so an arrival or a removal must
 * move the key while an edit must not.
 *
 * The same scenario also pins path-option replacement. New TypeScript sources
 * under the old declaration directory enter the key after the overlay, while
 * emitted TypeScript under the replacement output directories remains absent.
 * The strict control is what makes the extension positive case meaningful.
 */
export async function assertCacheKeyCoversOverlayAdmittedSources(): Promise<void> {
  const root = createBareProject();
  const tsconfig = path.join(root, "tsconfig.json");
  const configured = JSON.parse(fs.readFileSync(tsconfig, "utf8")) as {
    compilerOptions: Record<string, unknown>;
  };
  configured.compilerOptions.outDir = "src/inherited-output";
  configured.compilerOptions.declarationDir = "src/inherited-declarations";
  fs.writeFileSync(tsconfig, JSON.stringify(configured), "utf8");
  const legacy = path.join(root, "src", "legacy.js");
  fs.writeFileSync(legacy, "export const legacy = 1;\n", "utf8");
  await prepareSnapshot(root);

  const overlay = {
    compilerOptions: {
      allowJs: true,
      declarationDir: "types",
      outDir: "build",
    },
  };
  const before = await cacheKeyForRun(root, overlay);
  fs.writeFileSync(legacy, "export const legacy = 2;\n", "utf8");
  assert.equal(
    before,
    await cacheKeyForRun(root, overlay),
    "editing a source's content leaves the static key stable; per-result evidence validates it",
  );

  // An arrival changes which files the program has, which no stored result can
  // tell.
  const appeared = await cacheKeyForRun(root, overlay);
  fs.writeFileSync(
    path.join(root, "src", "arrived.js"),
    "export const arrived = 1;\n",
    "utf8",
  );
  assert.notEqual(
    appeared,
    await cacheKeyForRun(root, overlay),
    "under allowJs a .js the program gains must re-key the run",
  );

  const outputStable = await cacheKeyForRun(root, overlay);
  for (const output of ["build/emitted.ts", "types/emitted.ts"]) {
    const absolute = path.join(root, ...output.split("/"));
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, "export const emitted: number = 1;\n", "utf8");
  }
  assert.equal(
    outputStable,
    await cacheKeyForRun(root, overlay),
    "the overlay outDir and declarationDir must stay outside Metro's key",
  );

  const admitted = path.join(root, "src", "inherited-declarations", "late.ts");
  fs.mkdirSync(path.dirname(admitted), { recursive: true });
  // A name of its own answers the directory's case policy without a process.
  fs.writeFileSync(path.join(path.dirname(admitted), "kept.txt"), "");
  fs.writeFileSync(admitted, "export const late: number = 1;\n", "utf8");
  const afterCreation = await cacheKeyForRun(root, overlay);
  assert.notEqual(
    outputStable,
    afterCreation,
    "creating a source under the replaced inherited declarationDir must re-key Metro",
  );
  fs.writeFileSync(admitted, "export const late: number = 2;\n", "utf8");
  const afterEdit = await cacheKeyForRun(root, overlay);
  assert.equal(
    afterCreation,
    afterEdit,
    "editing source content leaves the static membership key stable",
  );
  fs.rmSync(admitted);
  const afterRemoval = await cacheKeyForRun(root, overlay);
  assert.notEqual(
    afterEdit,
    afterRemoval,
    "removing a source under the replaced inherited declarationDir must re-key Metro",
  );

  const strict = await cacheKeyForRun(root);
  fs.writeFileSync(legacy, "export const legacy = 3;\n", "utf8");
  fs.writeFileSync(
    path.join(root, "src", "ignored.js"),
    "export const ignored = 1;\n",
    "utf8",
  );
  assert.equal(
    strict,
    await cacheKeyForRun(root),
    "without the overlay a .js is not a program input, so neither editing nor adding one re-keys the run",
  );
}

/**
 * Asserts output in a directory no configuration names leaves the cache key
 * alone, while a new source the program could include still moves it.
 *
 * Content-hashed output is not a rewrite in place: every rebuild adds a name
 * nothing had seen before (samchon/ttsc#1307, samchon/ttsc#1317). The key holds
 * the project's members, so a name the program cannot include must stay out.
 *
 * Metro folds one static key into every file's per-content cache key, so a walk
 * that re-keyed on emitted output would discard the entire per-file transform
 * cache — and `.expo/` is written to constantly by the dominant React Native
 * toolchain, so the discard would happen on essentially every run.
 *
 * `lib` is deliberately neither the project's `outDir` nor one of the three
 * names the walk still refuses, so nothing but the input-extension rule can
 * make this pass: the project admits no JavaScript, so a `.js` bundle is not a
 * membership change wherever it lands. The `src/late.ts` half is the control
 * that keeps this from passing by never re-keying at all.
 */
export async function assertCacheKeyIgnoresOutputInAnUnlistedDirectory(): Promise<void> {
  const root = createBareProject();
  await prepareSnapshot(root);
  const before = await cacheKeyForRun(root);

  const lib = path.join(root, "lib");
  fs.mkdirSync(lib, { recursive: true });
  for (let build = 1; build <= 3; build += 1) {
    fs.writeFileSync(
      path.join(lib, `bundle.${build.toString(16)}f2a.js`),
      `export const build = ${build};\n`,
      "utf8",
    );
    assert.equal(
      await cacheKeyForRun(root),
      before,
      "content-hashed output must not re-key the run that produced it",
    );
  }

  fs.writeFileSync(
    path.join(root, "src", "late.ts"),
    "export const late: number = 1;\n",
    "utf8",
  );
  assert.notEqual(
    await cacheKeyForRun(root),
    before,
    "a new source the program could include must still re-key the run",
  );
}

/**
 * Asserts a solution layout keys the cache through the projects its
 * `references` name (samchon/ttsc#1397).
 *
 * The worker compiles each module with the project the solution config
 * references, while the solution config itself declares `"files": []`. A key
 * that read only the solution would reuse output compiled under an earlier
 * referenced config. An edited source moves no key, because the evidence of
 * each result covers contents.
 */
export async function assertCacheKeyFollowsSolutionReferences(): Promise<void> {
  const root = createBareProject();
  fs.renameSync(
    path.join(root, "tsconfig.json"),
    path.join(root, "tsconfig.app.json"),
  );
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({
      files: [],
      references: [{ path: "./tsconfig.app.json" }],
    }),
    "utf8",
  );
  await prepareSnapshot(root);
  const first = await cacheKeyForRun(root);
  assert.equal(first, await cacheKeyForRun(root), "an unchanged solution");

  fs.writeFileSync(
    path.join(root, "src", "app.ts"),
    "export const value: 1 | 2 = 2;\n",
    "utf8",
  );
  const edited = await cacheKeyForRun(root);
  assert.equal(
    edited,
    first,
    "a referenced project's source content is validated per result, not in the static key",
  );

  fs.writeFileSync(
    path.join(root, "tsconfig.app.json"),
    JSON.stringify({ compilerOptions: { strict: false }, include: ["src"] }),
    "utf8",
  );
  assert.notEqual(
    await cacheKeyForRun(root),
    edited,
    "the referenced config keys the run",
  );
}
