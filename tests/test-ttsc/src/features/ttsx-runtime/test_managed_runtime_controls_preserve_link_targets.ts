import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { ProcessOwnedDirectory } from "../../../../../packages/ttsc/src/launcher/internal/runtime/ProcessOwnedDirectory";
import { RuntimeDependencyPrebuild } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeDependencyPrebuild";
import { claimInheritedRuntimeRun } from "../../../../../packages/ttsc/src/launcher/internal/runtime/claimInheritedRuntimeRun";
import { systemRuntimeRunCanChange } from "../../../../../packages/ttsc/src/launcher/internal/runtime/systemRuntimeRunCanChange";
import { writeRuntimeManifest } from "../../../../../packages/ttsc/src/launcher/internal/runtime/writeRuntimeManifest";
import { SourceBuildCacheLayout } from "../../../../../packages/ttsc/src/plugin/internal/source/SourceBuildCacheLayout";

/**
 * Verifies that managed runtime control files stay within the qualified run.
 *
 * 1. Remember nothing when the run, the store or the store after its write no
 *    longer qualifies. Refuse a linked hint store, then publish a prebuild
 *    manifest on the ordinary store. Preserve outside bytes behind both
 *    hard-linked and symbolic manifest names.
 * 2. Refresh an owner record without changing another hard link to the old inode,
 *    and publish none into a run that stopped qualifying meanwhile.
 * 3. Claim an inherited run beside its running owner, beside one that ended and
 *    alone: only the last two may use the lock (samchon/ttsc#2207).
 * 4. Refuse every channel that does not name one qualified run, and claim nothing
 *    without a manifest. Claim a run of the project's own cache by the claimant
 *    its key names, and refuse a link in its place.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual prebuild entry reads its own remembered hint and calls the shared writer; the required manifest and owner writer use the same managed directory qualification.
 * @evidence contracts/testing.md#independent-expectations A separate external file supplies the exact bytes that each operation must preserve; the environment callback counts whether prebuild could reach launch.
 * @evidence contracts/testing.md#distinguishing-cases The linked store, hard-linked control file, ordinary manifest, and repeated ordinary owner refresh each exercise a separate decision; POSIX adds a symbolic leaf case. A claim beside a running owner contrasts with one beside an ended owner and one alone, and each inconsistent channel is its own row.
 * @evidence contracts/testing.md#execution-ownership The test owns its temporary coordinates and removes junctions before recursive cleanup. Inspector selection prevents prebuild worker creation; the parent of this process stands for a running owner, and a process id that never exists for an ended one.
 */
export async function test_managed_runtime_controls_preserve_link_targets(): Promise<void> {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-managed-controls-")),
  );
  const system = path.join(root, "runtime");
  const project = path.join(root, "project");
  const config = path.join(project, "tsconfig.json");
  const run = path.join(system, "project", "run");
  const store = path.join(system, "runtime-builds");
  const externalStore = path.join(root, "foreign-store");
  const external = path.join(root, "outside.txt");
  const prebuild = path.join(run, "prebuild-manifest.json");
  const manifest = path.join(run, "runtime-manifest.json");
  const canChange = (directory: string) =>
    systemRuntimeRunCanChange(directory, system, [project]);
  const params = {
    runDir: run,
    store,
    entry: path.join(project, "main.ts"),
    tsconfig: config,
    plugins: undefined,
    canChange,
  };
  let prepared = 0;
  const start = () =>
    RuntimeDependencyPrebuild.start({
      ...params,
      // The run's orphan store sits beside its build store, as a run names it.
      orphanCacheDir: path.join(
        system,
        SourceBuildCacheLayout.ORPHAN_CACHE_DIRNAME,
      ),
      projectRoot: project,
      systemProjectRoots: [project],
      environment: (file) => {
        assert.equal(file, prebuild);
        ++prepared;
        return { NODE_OPTIONS: "--inspect" };
      },
    });
  try {
    fs.mkdirSync(project);
    fs.writeFileSync(config, "{}");
    fs.mkdirSync(run, { recursive: true });
    fs.writeFileSync(external, "outside bytes");
    RuntimeDependencyPrebuild.note(run, config, canChange);
    // The store is asked about before the write and again before the rename. A
    // file written in between stays, since nothing may be removed there either.
    for (const [answers, left] of [
      [[false], undefined],
      [[true, false], undefined],
      [[true, true, false], [".tmp"]],
    ] as const) {
      const rest: boolean[] = [...answers];
      RuntimeDependencyPrebuild.remember({
        ...params,
        runDirs: [run],
        completed: true,
        canChange: () => rest.shift() ?? true,
      });
      assert.deepEqual(
        fs.existsSync(store)
          ? fs.readdirSync(store).map((name) => path.extname(name))
          : undefined,
        left,
        JSON.stringify(answers),
      );
    }
    RuntimeDependencyPrebuild.remember({
      ...params,
      runDirs: [run],
      completed: true,
    });
    assert.equal(
      fs.readdirSync(store).filter((name) => name.endsWith(".json")).length,
      1,
    );

    fs.renameSync(store, externalStore);
    fs.symlinkSync(externalStore, store, "junction");
    try {
      await start()();
      assert.equal(prepared, 0);
      assert.equal(fs.existsSync(prebuild), false);
    } finally {
      if (process.platform === "win32") fs.rmdirSync(store);
      else fs.unlinkSync(store);
    }
    fs.renameSync(externalStore, store);

    fs.linkSync(external, prebuild);
    await start()();
    assert.equal(prepared, 0);
    assert.equal(fs.readFileSync(external, "utf8"), "outside bytes");
    assert.equal(fs.lstatSync(prebuild).nlink, 2);
    fs.unlinkSync(prebuild);
    await start()();
    assert.equal(prepared, 1);
    assert.equal(
      JSON.parse(fs.readFileSync(prebuild, "utf8")).projectRoot,
      project,
    );

    fs.linkSync(external, manifest);
    assert.throws(
      () => writeRuntimeManifest(manifest, { ready: true }, canChange),
      { code: "EEXIST" },
    );
    assert.equal(fs.readFileSync(external, "utf8"), "outside bytes");
    fs.unlinkSync(manifest);
    if (process.platform !== "win32") {
      fs.symlinkSync(external, manifest);
      assert.throws(
        () => writeRuntimeManifest(manifest, { ready: true }, canChange),
        { code: "EEXIST" },
      );
      assert.ok(fs.lstatSync(manifest).isSymbolicLink());
      fs.unlinkSync(manifest);
    }
    writeRuntimeManifest(manifest, { ready: true }, canChange);
    assert.equal(JSON.parse(fs.readFileSync(manifest, "utf8")).ready, true);

    ProcessOwnedDirectory.admit(run, process.pid, canChange);
    const owner = fs
      .readdirSync(run)
      .find((file) => file === `owner-${process.pid}.json`);
    assert.ok(owner);
    const ownerFile = path.join(run, owner);
    fs.unlinkSync(ownerFile);
    fs.linkSync(external, ownerFile);
    ProcessOwnedDirectory.admit(run, process.pid, canChange);
    assert.equal(fs.readFileSync(external, "utf8"), "outside bytes");
    assert.equal(fs.lstatSync(ownerFile).nlink, 1);
    ProcessOwnedDirectory.admit(run, process.pid, canChange);
    assert.equal(ProcessOwnedDirectory.ownership(run), "live");
    fs.unlinkSync(ownerFile);
    // The run stops qualifying after the record was written beside its name.
    const answers = [true, false, true];
    const entries = fs.readdirSync(run).sort();
    assert.throws(
      () =>
        ProcessOwnedDirectory.admit(run, process.pid, () => answers.shift()!),
      /unsafe runtime run directory/,
    );
    assert.deepEqual(answers, []);
    assert.deepEqual(fs.readdirSync(run).sort(), entries);
    fs.mkdirSync(ownerFile);
    assert.equal(ProcessOwnedDirectory.ownership(run), "unknown");
    fs.rmdirSync(ownerFile);

    assertInheritedClaims({ canChange, manifest, project, run, system });

    const foreignRun = path.join(root, "foreign-run");
    fs.renameSync(run, foreignRun);
    fs.symlinkSync(foreignRun, run, "junction");
    try {
      assert.throws(
        () =>
          writeRuntimeManifest(
            path.join(run, "another-manifest.json"),
            {},
            canChange,
          ),
        /unsafe system runtime manifest directory/,
      );
      assert.equal(
        fs.existsSync(path.join(foreignRun, "another-manifest.json")),
        false,
      );
    } finally {
      if (process.platform === "win32") fs.rmdirSync(run);
      else fs.unlinkSync(run);
    }
  } finally {
    fs.rmSync(root, { recursive: true });
  }
}

/** What the first preload of every process of a run decides. */
function assertInheritedClaims(props: {
  canChange: (directory: string) => boolean;
  manifest: string;
  project: string;
  run: string;
  system: string;
}): void {
  const { canChange, manifest, project, run, system } = props;
  const own = path.join(run, `owner-${process.pid}.json`);
  const env = {
    TTSX_RUNTIME_MANIFEST: manifest,
    TTSX_RUNTIME_CACHE_DIR: system,
    TTSX_RUNTIME_RUN_DIR: run,
    TTSX_RUNTIME_RUNS_DIR: path.dirname(run),
    TTSX_RUNTIME_SYSTEM_PROJECTS: JSON.stringify([project]),
  };
  const locks: [string, readonly string[] | undefined][] = [];
  let claimed = false;
  /** The locks one claim took. Its record is read and removed again. */
  const claim = (
    change: NodeJS.ProcessEnv = {},
    before?: () => void,
  ): typeof locks => {
    locks.length = 0;
    try {
      claimInheritedRuntimeRun(
        { ...env, ...change },
        process.ppid,
        (directory, work, roots) => {
          locks.push([directory, roots]);
          before?.();
          return work(() => undefined);
        },
      );
      claimed = fs.existsSync(own);
      if (claimed)
        assert.equal(JSON.parse(fs.readFileSync(own, "utf8")).pid, process.pid);
      return [...locks];
    } finally {
      fs.rmSync(own, { force: true });
    }
  };
  // A process id no system assigns.
  const absent = 2_147_483_646;
  const record = (pid: number): string => path.join(run, `owner-${pid}.json`);

  ProcessOwnedDirectory.admit(run, process.ppid, canChange);
  assert.deepEqual(claim(), [], "a running owner holds the run");
  assert.ok(claimed);
  fs.rmSync(record(process.ppid));
  assert.deepEqual(claim(), [[system, [project]]]);
  assert.ok(claimed);
  fs.writeFileSync(record(process.ppid), JSON.stringify({ pid: absent }));
  assert.deepEqual(claim(), [[system, [project]]], "an ended owner");
  assert.ok(claimed);
  fs.rmSync(record(process.ppid));

  for (const missing of [
    { TTSX_RUNTIME_RUN_DIR: undefined },
    { TTSX_RUNTIME_MANIFEST: undefined },
    { TTSX_RUNTIME_MANIFEST: "" },
  ]) {
    assert.deepEqual(claim(missing), []);
    assert.equal(claimed, false, "no manifest means no part of the run");
  }
  const elsewhere = path.join(path.dirname(system), "elsewhere");
  for (const [change, message] of [
    [{ TTSX_RUNTIME_RUN_DIR: "relative" }, /invalid runtime run/],
    [{ TTSX_RUNTIME_CACHE_DIR: undefined }, /invalid runtime run/],
    [{ TTSX_RUNTIME_CACHE_DIR: "relative" }, /invalid runtime run/],
    [{ TTSX_RUNTIME_RUNS_DIR: undefined }, /invalid runtime run/],
    [{ TTSX_RUNTIME_RUNS_DIR: system }, /invalid runtime run/],
    [{ TTSX_RUNTIME_SYSTEM_PROJECTS: "[]" }, /invalid system runtime run/],
    [{ TTSX_RUNTIME_SYSTEM_PROJECTS: '["x"]' }, /invalid system runtime run/],
    [{ TTSX_RUNTIME_SYSTEM_PROJECTS: "{" }, /JSON/],
    [{ TTSX_RUNTIME_CACHE_DIR: elsewhere }, /invalid system runtime run/],
    [
      { TTSX_RUNTIME_MANIFEST: path.join(run, "other.json") },
      /invalid system runtime run/,
    ],
    [
      { TTSX_RUNTIME_MANIFEST: path.join(run, "prebuild-manifest.json") },
      undefined,
    ],
  ] as const)
    if (message === undefined) assert.equal(claim(change).length, 1);
    else {
      assert.throws(() => claim(change), message);
      assert.deepEqual(locks, []);
    }
  // A manifest with a second name can be written from outside the run.
  const alias = path.join(path.dirname(system), "alias.json");
  fs.linkSync(manifest, alias);
  assert.throws(() => claim(), /unsafe system runtime manifest/);
  assert.deepEqual(locks, []);
  fs.unlinkSync(alias);
  // It can get that name while this process waits for the lock.
  assert.throws(
    () => claim({}, () => fs.linkSync(manifest, alias)),
    /unsafe system runtime manifest/,
  );
  fs.unlinkSync(alias);
  // Clean removed the run while this process waited for the lock.
  const parked = `${run}-removed`;
  assert.throws(
    () => claim({}, () => fs.renameSync(run, parked)),
    /unsafe runtime run directory|ENOENT/,
  );
  assert.equal(fs.existsSync(run), false, "a removed run is not made again");
  fs.renameSync(parked, run);

  // A run in a cache of the project's own names its claimant in its key. A
  // process whose parent never claimed it, such as a grandchild, finds it there.
  const runs = path.dirname(run);
  const local = path.join(runs, `${process.ppid}-local`);
  const locked = (directory: string): boolean => {
    let entered = false;
    try {
      claimInheritedRuntimeRun(
        {
          TTSX_RUNTIME_MANIFEST: manifest,
          TTSX_RUNTIME_CACHE_DIR: system,
          TTSX_RUNTIME_RUN_DIR: directory,
          TTSX_RUNTIME_RUNS_DIR: runs,
        },
        absent,
        (_, work) => {
          entered = true;
          return work(() => undefined);
        },
      );
      assert.ok(fs.existsSync(path.join(directory, path.basename(own))));
      return entered;
    } finally {
      ProcessOwnedDirectory.relinquish(directory);
    }
  };
  fs.mkdirSync(local);
  assert.equal(locked(local), true);
  ProcessOwnedDirectory.admit(local, process.ppid);
  assert.equal(locked(local), false);
  // A link in the run's place would take the claim out of the cache.
  const linked = path.join(runs, "linked");
  fs.symlinkSync(local, linked, "junction");
  try {
    assert.throws(() => locked(linked), /unsafe runtime run directory/);
  } finally {
    if (process.platform === "win32") fs.rmdirSync(linked);
    else fs.unlinkSync(linked);
  }
  fs.rmSync(local, { recursive: true });
}
