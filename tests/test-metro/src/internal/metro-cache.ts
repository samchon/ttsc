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
  files: string[];
  id: string;
  tainted: boolean;
  trees: string[];
  version: number;
  volatile: boolean;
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

/** Union of the `files` arrays across every worker snapshot on disk. */
function workerSnapshotFiles(root: string): string[] {
  const trees = new Set(workerSnapshotTrees(root));
  const union = new Set<string>();
  for (const file of listWorkerSnapshots(root)) {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const entry of parsed.files ?? []) {
      if (!trees.has(entry)) union.add(entry);
    }
  }
  return [...union].sort();
}

/**
 * The recorded inputs the worker snapshots name as plugin source directories,
 * each also among the recorded files (samchon/ttsc#1487).
 */
function workerSnapshotTrees(root: string): string[] {
  const union = new Set<string>();
  for (const file of listWorkerSnapshots(root)) {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const entry of parsed.trees ?? []) {
      assert.ok(parsed.files.includes(entry), "a tree is a recorded file");
      union.add(entry);
    }
  }
  return [...union].sort();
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
  const external = path.join(
    TestProject.tmpdir("ttsc-metro-unwritable-worker-"),
    "external.d.ts",
  );
  fs.writeFileSync(external, "declare const recovered: true;\n", "utf8");
  await prepareSnapshot(root);
  const originalIdentity = readMainSnapshot(root).id;
  const originalKey = await cacheKeyForRun(root);
  const { createSnapshotRecorder, resolveProjectView } =
    await TestMetroRuntime.loadFingerprint();
  const recorder = createSnapshotRecorder();
  const project = resolveProjectView({ projectRoot: root });

  const restore = obstructWithRegularFile(snapshotDirectory(root));
  try {
    recorder.record({ input: external, project });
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
  recorder.record({ input: external, project });
  assert.deepEqual(workerSnapshotFiles(root), [external]);
  await prepareSnapshot(root);

  const recovered = readMainSnapshot(root);
  assert.notEqual(recovered.id, originalIdentity);
  assert.ok(recovered.files.includes(external));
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
  const external = path.join(root, "..", "compaction-input.d.ts");
  await prepareSnapshot(root);
  const originalIdentity = readMainSnapshot(root).id;
  fs.writeFileSync(
    path.join(snapshotDirectory(root), "graph-inputs.worker-test.json"),
    JSON.stringify({
      files: [external],
      tainted: false,
      trees: [],
      accessibleEntries: [],
      nativePredicates: {},
      environment: [],
      projects: [],
      version: 7,
      volatile: false,
    }),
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
  assert.ok(recovered.files.includes(external));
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
  const project = fingerprint.resolveProjectView({ projectRoot: root });
  const external = path.resolve(root, "..", "unpersisted-worker-input.d.ts");
  const restoreCache = obstructWithRegularFile(snapshotCacheDirectory(root));
  let nonReusableRunId: string;
  try {
    assert.throws(
      () =>
        fingerprint.createSnapshotRecorder(runId).record({
          input: external,
          project,
        }),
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
    const recorder = fingerprint.createSnapshotRecorder(run, undefined, {
      operations: {
        mkdirSync: refuse,
        renameSync: refuse,
        rmSync: () => undefined,
        writeFileSync: refuse,
      },
    });
    const record = (): void =>
      recorder.record({
        input: external,
        project: fingerprint.resolveProjectView({ projectRoot: readOnly }),
      });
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
 * scan of a file just written, makes its removal fail, and a tainted leftover
 * rotated the snapshot epoch at every later compaction.
 */
export async function assertCompactionDoesNotMergeALeftoverClaimedFileAgain(): Promise<void> {
  const root = createBareProject();
  await prepareSnapshot(root);
  const mergedMain = readMainSnapshot(root);
  const claimed = "graph-inputs.worker-claimed-retained.json";
  // Model the published state after main commit and before successful unlink.
  // Both readers must honor the compacted identity rather than replay taint.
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
      accessibleEntries: [],
      files: [],
      tainted: true,
      trees: [],
      nativePredicates: {},
      environment: [],
      projects: [],
      version: 7,
      volatile: false,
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
  assert.ok(observed, "the main snapshot and leftover must remain readable");
  assert.equal(observed.id, merged);
  assert.equal(observed.tainted, false, "a reader must not replay the taint");

  await prepareSnapshot(root);
  assert.equal(
    readMainSnapshot(root).id,
    merged,
    "a leftover the main snapshot already holds must not rotate the epoch again",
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
    accessibleEntries: [first],
    compacted: ["graph-inputs.worker-claimed-a.json"],
    environment: ["ALPHA", "BETA"],
    files: [first, second],
    id: "0".repeat(32),
    nativePredicates: { [first]: ["directory", "file"] },
    projects: [first, second],
    tainted: false,
    trees: [first],
    version: 7,
    volatile: false,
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
    (read(JSON.stringify(document)) as { files: string[] } | undefined)?.files,
    [first, second],
    "the unchanged document is accepted",
  );
  for (const text of ["{ torn", "null", "[]", "7"])
    assert.equal(read(text), undefined, text);
  // The fields that name recorded files are emptied where `files` is not a
  // list of them, so only the rule of `files` can refuse.
  const alone = { accessibleEntries: [], nativePredicates: {}, trees: [] };
  for (const change of [
    { foreign: true },
    { version: 6 },
    { version: 8 },
    { version: "7" },
    { ...alone, files: {} },
    { ...alone, files: [7] },
    { files: [first, "src/app.ts"] },
    { files: [first, first] },
    { files: [second, first] },
    { projects: {} },
    { projects: [7] },
    { projects: ["tsconfig.json"] },
    { projects: [first, first] },
    { projects: [second, first] },
    { trees: {} },
    { trees: [7] },
    { trees: [path.join(root, "src", "unrecorded.ts")] },
    { trees: [first, first] },
    { trees: [second, first] },
    { accessibleEntries: {} },
    { accessibleEntries: [7] },
    { accessibleEntries: [path.join(root, "src", "unrecorded.ts")] },
    { accessibleEntries: [first, first] },
    { accessibleEntries: [second, first] },
    { nativePredicates: null },
    { nativePredicates: [] },
    { nativePredicates: { [first]: "file" } },
    { tainted: 0 },
    { volatile: "true" },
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
      JSON.stringify({ ...document, id, tainted: "true" }),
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

/** Verify recorder-only config, topology and malformed-baseline transitions. */
export async function assertRecorderGuardsImplicitDependencyTransitions(): Promise<void> {
  const unplugin = await import("../../../../packages/unplugin/src/api");
  const fingerprint = await loadFingerprintOfReusableKeys();

  // The static project map enumerates config candidates at and below Metro's
  // projectRoot, while nearest-config selection can continue above it. Every
  // rejected ancestor candidate belongs in the same run baseline; otherwise a
  // worker correctly reporting that selection path taints every unchanged run.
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
  fingerprint.createSnapshotRecorder(ancestorRunId).recordMany({
    inputs: ancestorProject.discoveryInputs,
    project: ancestorProject,
  });
  const ancestorWorker = JSON.parse(
    fs.readFileSync(listWorkerSnapshots(ancestorApp)[0]!, "utf8"),
  );
  assert.equal(
    ancestorWorker.tainted,
    false,
    "unchanged config candidates above projectRoot must match the static run baseline",
  );
  assert.deepEqual(
    ancestorWorker.files,
    [],
    "ancestor discovery inputs already covered by the static key must not enter the durable snapshot",
  );

  // Exercise a native link -> real-directory -> link ABA input in this process.
  // The static key sees the link; a direct recorder call receives the captured
  // baseline for the same bytes in the real directory before the link returns.
  // No compiler or product process runs here. Comparing paths or contents
  // alone aliases A -> B -> A; comparing generation evidence with the exact
  // run baseline taints the worker document and rotates the snapshot epoch.
  const abaRoot = createBareProject();
  const abaTarget = TestProject.tmpdir("ttsc-metro-baseline-target-");
  const abaDirectory = path.join(abaRoot, "linked");
  const abaInput = path.join(abaDirectory, "types.d.ts");
  fs.writeFileSync(
    path.join(abaTarget, "types.d.ts"),
    "declare const aba: true;\n",
    "utf8",
  );
  fs.symlinkSync(
    abaTarget,
    abaDirectory,
    process.platform === "win32" ? "junction" : "dir",
  );
  await prepareSnapshot(abaRoot);
  const seed = fingerprint.createSnapshotRecorder();
  seed.record({
    input: abaInput,
    project: fingerprint.resolveProjectView({ projectRoot: abaRoot }),
  });
  await prepareSnapshot(abaRoot);
  const originalEpoch = readMainSnapshot(abaRoot).id;
  const runId = await prepareSnapshot(abaRoot);
  const keyedBefore = fingerprint.computeProjectFingerprint({
    projectRoot: abaRoot,
    runId,
  });

  fs.rmSync(abaDirectory, { force: true, recursive: true });
  fs.mkdirSync(abaDirectory);
  fs.writeFileSync(abaInput, "declare const aba: true;\n", "utf8");
  const observed = unplugin.captureWatchInputBaseline(abaInput);
  assert.ok(observed);
  const raced = fingerprint.createSnapshotRecorder(runId);
  raced.recordMany({
    inputs: [
      {
        evidence: {
          identity: observed.identity,
          missing: false,
          state: { codec: "host", hash: observed.hostHash },
        },
        file: abaInput,
      },
    ],
    project: fingerprint.resolveProjectView({
      filename: abaInput,
      projectRoot: abaRoot,
    }),
  });
  const racedDocument = JSON.parse(
    fs.readFileSync(listWorkerSnapshots(abaRoot)[0]!, "utf8"),
  );
  assert.equal(racedDocument.tainted, true);

  fs.rmSync(abaDirectory, { force: true, recursive: true });
  fs.symlinkSync(
    abaTarget,
    abaDirectory,
    process.platform === "win32" ? "junction" : "dir",
  );
  await prepareSnapshot(abaRoot);
  assert.notEqual(readMainSnapshot(abaRoot).id, originalEpoch);
  assert.notEqual(
    fingerprint.computeProjectFingerprint({ projectRoot: abaRoot }),
    keyedBefore,
    "an ABA topology race must never return to the contaminated static key",
  );

  // The durable snapshot is a mapping from compiler-visible lexical inputs to
  // their selected physical targets, not merely a set of targets. Swapping two
  // targets between two aliases changes module content and identity even
  // though the old physical-identity-to-hash reduction produces the same set.
  const swapRoot = createBareProject();
  const swapTargetA = TestProject.tmpdir("ttsc-metro-swap-target-a-");
  const swapTargetB = TestProject.tmpdir("ttsc-metro-swap-target-b-");
  const swapAliasA = path.join(swapRoot, "linked-a");
  const swapAliasB = path.join(swapRoot, "linked-b");
  const swapInputA = path.join(swapAliasA, "types.d.ts");
  const swapInputB = path.join(swapAliasB, "types.d.ts");
  fs.writeFileSync(
    path.join(swapTargetA, "types.d.ts"),
    'declare const swapped: "a";\n',
    "utf8",
  );
  fs.writeFileSync(
    path.join(swapTargetB, "types.d.ts"),
    'declare const swapped: "b";\n',
    "utf8",
  );
  const linkSwapTargets = (left: string, right: string): void => {
    fs.rmSync(swapAliasA, { force: true, recursive: true });
    fs.rmSync(swapAliasB, { force: true, recursive: true });
    fs.symlinkSync(
      left,
      swapAliasA,
      process.platform === "win32" ? "junction" : "dir",
    );
    fs.symlinkSync(
      right,
      swapAliasB,
      process.platform === "win32" ? "junction" : "dir",
    );
  };
  linkSwapTargets(swapTargetA, swapTargetB);
  await prepareSnapshot(swapRoot);
  const swapSeed = fingerprint.createSnapshotRecorder();
  const swapProject = fingerprint.resolveProjectView({ projectRoot: swapRoot });
  swapSeed.recordMany({
    inputs: [{ file: swapInputA }, { file: swapInputB }],
    project: swapProject,
  });
  await prepareSnapshot(swapRoot);
  const swapBefore = fingerprint.computeProjectFingerprint({
    projectRoot: swapRoot,
  });
  assert.equal(
    fingerprint.computeProjectFingerprint({ projectRoot: swapRoot }),
    swapBefore,
    "an unchanged lexical-to-physical mapping must keep a stable key",
  );
  linkSwapTargets(swapTargetB, swapTargetA);
  assert.notEqual(
    fingerprint.computeProjectFingerprint({ projectRoot: swapRoot }),
    swapBefore,
    "swapping physical targets between lexical inputs must change the key",
  );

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
  await prepareSnapshot(selectionRoot);
  const selectionRunId = await prepareSnapshot(selectionRoot);
  fingerprint.computeProjectFingerprint({
    projectRoot: selectionRoot,
    runId: selectionRunId,
  });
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
  fingerprint.createSnapshotRecorder(selectionRunId).recordMany({
    inputs: parentSelection.discoveryInputs,
    project: parentSelection,
  });
  assert.equal(
    JSON.parse(fs.readFileSync(listWorkerSnapshots(selectionRoot)[0]!, "utf8"))
      .tainted,
    true,
    "a config present in the main key but absent at worker selection must taint even after it returns",
  );

  const corruptRoot = createBareProject();
  const corruptInput = path.join(corruptRoot, "src", "app.ts");
  await prepareSnapshot(corruptRoot);
  const corruptRunId = await prepareSnapshot(corruptRoot);
  fingerprint.computeProjectFingerprint({
    projectRoot: corruptRoot,
    runId: corruptRunId,
  });
  const corruptBaselinePath = path.join(
    snapshotDirectory(corruptRoot),
    `key-baseline-${corruptRunId}.json`,
  );
  const baseline = JSON.parse(fs.readFileSync(corruptBaselinePath, "utf8")) as {
    inputs: Record<string, Record<string, unknown>>;
    projects: string[];
    staticInputs: string[];
  };
  const observedCorruptInput = unplugin.captureWatchInputBaseline(corruptInput);
  assert.ok(observedCorruptInput);
  const corruptEntry = Object.entries(baseline.inputs).find(
    ([, entry]) => entry.identity === observedCorruptInput.identity,
  );
  assert.ok(corruptEntry);
  // The worker's evidence agrees with the baseline as it was written, so only
  // the one changed field of a row can keep the input from being covered.
  for (const { change, name, refused } of [
    { change: {}, name: "unchanged", refused: false },
    { change: { version: 6 }, name: "another version", refused: true },
    { change: { runId: "0".repeat(32) }, name: "another run", refused: true },
    {
      change: {
        inputs: {
          ...baseline.inputs,
          [corruptEntry[0]]: { ...corruptEntry[1], realpath: { ok: true } },
        },
      },
      name: "malformed realpath witness",
      refused: true,
    },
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
      change: {
        staticInputs: [
          ...baseline.staticInputs,
          path.join(corruptRoot, "unobserved.ts"),
        ],
      },
      name: "static input without a witness",
      refused: true,
    },
    // A key that names no static input leaves both empty. A list holds no path
    // either, so only its shape tells it from such a key.
    {
      change: { inputs: [], staticInputs: [] },
      name: "inputs that are a list",
      refused: true,
    },
    {
      change: { inputs: 7, staticInputs: [] },
      name: "inputs that are a number",
      refused: true,
    },
    { change: { inputs: null }, name: "inputs of null", refused: true },
    {
      change: { projects: { length: 0 } },
      name: "projects that are no list",
      refused: true,
    },
    {
      change: { staticInputs: "" },
      name: "static inputs that are no list",
      refused: true,
    },
  ]) {
    fs.writeFileSync(
      corruptBaselinePath,
      JSON.stringify({ ...baseline, ...change }),
      "utf8",
    );
    // A recorder reads its baseline once, so each row takes one of its own.
    fingerprint.createSnapshotRecorder(corruptRunId).recordMany({
      inputs: [
        {
          evidence: {
            identity: observedCorruptInput.identity,
            missing: false,
            state: { codec: "host", hash: observedCorruptInput.hostHash },
          },
          file: corruptInput,
        },
      ],
      project: fingerprint.resolveProjectView({ projectRoot: corruptRoot }),
    });
    const [written] = listWorkerSnapshots(corruptRoot);
    const { files, projects, tainted } = JSON.parse(
      fs.readFileSync(written!, "utf8"),
    );
    assert.deepEqual(
      { files, projects, tainted },
      {
        files: refused ? [corruptInput] : [],
        // A baseline that is refused proves no walk of the project.
        projects: refused ? [path.join(corruptRoot, "tsconfig.json")] : [],
        tainted: refused,
      },
      name,
    );
    fs.rmSync(written!);
  }
}

/**
 * Verifies the two-run resolution-precedence transition. The candidates are
 * absent during run one, so the ordinary project walk cannot hash them; the
 * transform layer still delivers them through addWatchFile, and the recorder
 * must retain those missing paths.
 *
 * One candidate lies outside the project's `include`. No walk ever names it, so
 * only its record can move the full key, while an unrecorded neighbour of it
 * moves nothing. Metro's static key leaves it to the evidence of the results.
 * The other candidate becomes a member of the program, which moves the static
 * key too.
 */
export async function assertCacheKeyChangesWhenSupersedingCandidateAppears(): Promise<void> {
  const root = createBareProject();
  const outside = path.join(root, "resolved.ts");
  const member = path.join(root, "src", "generated.ts");
  const {
    computeProjectFingerprint,
    createSnapshotRecorder,
    resolveProjectView,
  } = await loadFingerprintOfReusableKeys();
  const fullKey = (): string =>
    computeProjectFingerprint({ projectRoot: root });

  await prepareSnapshot(root);
  createSnapshotRecorder().recordMany({
    inputs: [{ file: outside }, { file: member }],
    project: resolveProjectView({ projectRoot: root }),
  });
  assert.deepEqual(workerSnapshotFiles(root), [outside, member]);

  await prepareSnapshot(root);
  const staticKey = await cacheKeyForRun(root);
  const absent = fullKey();
  const text = "export const generated = true;\n";
  fs.writeFileSync(path.join(root, "unrecorded.ts"), text, "utf8");
  assert.equal(fullKey(), absent, "an unrecorded file outside the program");
  fs.writeFileSync(outside, text, "utf8");
  const appeared = fullKey();
  assert.notEqual(appeared, absent, "a recorded candidate appeared");
  assert.equal(await cacheKeyForRun(root), staticKey);

  fs.writeFileSync(member, text, "utf8");
  assert.notEqual(fullKey(), appeared, "a recorded member appeared");
  assert.notEqual(await cacheKeyForRun(root), staticKey);
}

/**
 * Asserts a recorded volatile declaration withdraws the full fingerprint and
 * not Metro's static key, and that a clean transformed file records the
 * observation that the declaration is gone.
 *
 * The worker recorder used to write only an out-of-walk path or a positive
 * volatile declaration. A later ordinary transform whose graph contribution
 * stayed inside the project walk therefore wrote no worker document, leaving
 * the prior main snapshot's `volatile: true` value sticky forever. This models
 * two fresh Metro workers at the recorder boundary, avoiding an unrelated
 * native compiler invocation while exercising the persisted state transition.
 */
export async function assertVolatileSnapshotWithdrawsTheFullKeyUntilCleared(): Promise<void> {
  const root = createBareProject();
  const options = {
    upstreamTransformer: TestMetroRuntime.fakeUpstreamPathOnDisk(),
  };
  const {
    computeProjectFingerprint,
    createSnapshotRecorder,
    resolveProjectView,
  } = await TestMetroRuntime.loadFingerprint();
  const fullKey = () => computeProjectFingerprint({ projectRoot: root });

  await prepareSnapshot(root);
  const staticKey = await cacheKeyForRun(root, options);
  assert.match(fullKey(), /^[a-f0-9]{64}$/);

  const volatileWorker = createSnapshotRecorder();
  volatileWorker.recordVolatile({
    project: resolveProjectView({ projectRoot: root }),
  });
  assert.match(fullKey(), /^nonce:/, "an uncompacted declaration counts");
  await prepareSnapshot(root);
  assert.equal(readMainSnapshot(root).volatile, true);
  assert.match(fullKey(), /^nonce:/);
  assert.equal(
    await cacheKeyForRun(root, options),
    staticKey,
    "per-result evidence refuses the volatile result, so other modules keep the key",
  );

  const cleanWorker = createSnapshotRecorder();
  cleanWorker.record({
    input: path.join(root, "src", "app.ts"),
    project: resolveProjectView({ projectRoot: root }),
  });
  await prepareSnapshot(root);

  assert.equal(readMainSnapshot(root).volatile, false);
  assert.match(fullKey(), /^[a-f0-9]{64}$/);
  assert.equal(await cacheKeyForRun(root, options), staticKey);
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
  assert.deepEqual(main.files, []);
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
  const hostInput = (file: string) => {
    const observed = unplugin.captureWatchInputBaseline(file);
    assert.ok(observed);
    return {
      evidence: {
        identity: observed.identity,
        missing: false,
        state: { codec: "host" as const, hash: observed.hostHash },
      },
      file,
    };
  };
  const externalRecorder = fingerprint.createSnapshotRecorder(runId);
  externalRecorder.recordMany({
    inputs: [...sharedProject.discoveryInputs, hostInput(sharedDependency)],
    project: sharedProject,
  });
  externalRecorder.recordMany({
    inputs: [...linkedProjectView.discoveryInputs, hostInput(linkedDependency)],
    project: linkedProjectView,
  });
  assert.deepEqual(
    workerSnapshotFiles(root),
    [
      sharedDependency,
      ...sharedProject.discoveryInputs.map((input: { file: string }) =>
        path.resolve(input.file),
      ),
    ].sort(),
    "out-of-root inputs must remain durable while the linked project is covered by the static map",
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
  assert.notEqual(
    afterLinkedAppearance,
    fingerprint.computeProjectFingerprint({ projectRoot: root }),
    "a nearer config appearing in an out-of-root watchFolders project must change the key before a worker runs",
  );
  fs.rmSync(nearerSharedConfig);
  fs.writeFileSync(sharedDependency, "export const dependency = 2;\n", "utf8");
  const afterSharedEdit = fingerprint.computeProjectFingerprint({
    projectRoot: root,
  });
  assert.notEqual(
    afterLinkedAppearance,
    afterSharedEdit,
    "editing an out-of-root implicit project's input must change the next key",
  );
  fs.writeFileSync(
    path.join(linkedProjectTarget, "src", "dependency.ts"),
    "export const dependency = 2;\n",
    "utf8",
  );
  assert.notEqual(
    afterSharedEdit,
    fingerprint.computeProjectFingerprint({ projectRoot: root }),
    "editing an input below a project link must change the next key",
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
