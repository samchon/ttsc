import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeTrash } from "../../../../../packages/ttsc/src/internal/RuntimeTrash";
import { ProcessOwnedDirectory } from "../../../../../packages/ttsc/src/launcher/internal/runtime/ProcessOwnedDirectory";
import { claimRuntimeProjectDirectory } from "../../../../../packages/ttsc/src/launcher/internal/runtime/claimRuntimeProjectDirectory";
import { collectSystemRuntimeCaches } from "../../../../../packages/ttsc/src/launcher/internal/runtime/collectSystemRuntimeCaches";
import { dependencyCacheRoot } from "../../../../../packages/ttsc/src/launcher/internal/runtime/dependencyCacheRoot";
import {
  pinSystemRuntimeCachePath,
  systemRuntimeCachePath,
} from "../../../../../packages/ttsc/src/launcher/internal/runtime/systemRuntimeCachePath";
import { systemRuntimeRunCanChange } from "../../../../../packages/ttsc/src/launcher/internal/runtime/systemRuntimeRunCanChange";
import { withRuntimeDirectoryLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/withRuntimeDirectoryLock";
import { waitFor } from "../../../../utils/src/internal/waitFor";

/**
 * Verifies the runtime fallback refuses aliases before creating a run or lock.
 *
 * 1. Select a missing cache under existing private temp without creating it.
 * 2. Redirect each cache and lock component to a visible source directory.
 * 3. Refuse project-owned and read-only cache children, then claim ordinary
 *    storage.
 * 4. Retire an abandoned run and preserve another that gained a project marker.
 * 5. Keep marked trash and its children while draining ordinary retired output.
 * 6. Keep a nested project inside a dead run and reclaim a proven emitted JSON.
 * 7. Collect the caches of projects idle for a month, and none that was used, runs
 *    or holds a project (samchon/ttsc#2862).
 *
 * @evidence contracts/testing.md#behavioral-verification Real fallback pinning rejects native aliases, including the run index. Each cache refuses deterministic children owned by a selected or marked project. The system run claim retires ordinary abandoned output. Native retirement and drain exercise project markers and payloads in trash at both the root and child level. A live claim preserves a nested project in an abandoned run and reclaims a run whose copied JSON has compiler output evidence. Non-root POSIX verifies native permission refusal.
 * @evidence contracts/testing.md#independent-expectations Literal sentinel bytes establish preservation and retirement. A native ESRCH query independently establishes the authored owner is dead before product classification.
 * @evidence contracts/testing.md#distinguishing-cases Shared, cache, index, trash, lock and retired aliases are distinct refusal points. Selected and independently marked projects contrast with unmarked directories. Only a non-root POSIX run exercises file-mode refusal with ordinary entries.
 * @evidence contracts/testing.md#execution-ownership The unit uses an owned temp root and native links, stops its bounded drains, removes each link before its root and starts no installed product.
 */
export async function test_system_runtime_cache_rejects_aliased_paths(): Promise<void> {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-private-fallback-")),
  );
  const source = path.join(root, "src");
  const temporary = path.join(root, "system-temp");
  const alternate = path.join(root, "alternate-temp");
  try {
    fs.mkdirSync(source);
    fs.mkdirSync(temporary);
    fs.mkdirSync(alternate);
    fs.writeFileSync(path.join(source, "keep.ts"), "export {};\n");
    const fallback = systemRuntimeCachePath(source, temporary);
    const shared = path.dirname(fallback);
    assert.equal(path.dirname(shared), temporary);
    assert.deepEqual(fs.readdirSync(temporary), []);
    for (const location of [
      shared,
      fallback,
      path.join(fallback, "project"),
      path.join(fallback, ".trash"),
      path.join(fallback, "runtime-builds", ".trash"),
      `${fallback}.lock`,
      path.join(`${fallback}.lock`, "retired"),
    ]) {
      fs.mkdirSync(path.dirname(location), { recursive: true });
      fs.symlinkSync(source, location, "junction");
      try {
        assert.throws(
          () => systemRuntimeCachePath(source, temporary),
          /unsafe system runtime cache directory/,
        );
        assert.equal(
          pinSystemRuntimeCachePath(source, temporary, [source]),
          undefined,
        );
        if (location === fallback)
          assert.equal(
            pinSystemRuntimeCachePath(source, temporary, [source]) ??
              pinSystemRuntimeCachePath(source, alternate, [source]),
            systemRuntimeCachePath(source, alternate),
          );
        if (location.startsWith(`${fallback}.lock`))
          assert.throws(
            () => withRuntimeDirectoryLock(fallback, () => assert.fail()),
            /unsafe dependency lock directory/,
          );
        assert.deepEqual(fs.readdirSync(source), ["keep.ts"]);
        assert.equal(
          fs.readFileSync(path.join(source, "keep.ts"), "utf8"),
          "export {};\n",
        );
      } finally {
        if (process.platform === "win32") fs.rmdirSync(location);
        else fs.unlinkSync(location);
      }
    }
    assert.equal(systemRuntimeCachePath(source, temporary), fallback);
    const selected = path.join(fallback, "selected");
    fs.mkdirSync(selected);
    fs.writeFileSync(path.join(selected, "custom.json"), '{"files":[]}');
    assert.equal(
      pinSystemRuntimeCachePath(source, temporary, [source, selected]),
      undefined,
    );
    assert.deepEqual(fs.readdirSync(selected), ["custom.json"]);
    for (const [name, content] of [
      ["package.json", '{"name":"unrelated"}'],
      ["jsconfig.json", '{"files":[]}'],
      ["go.work", "go 1.24.0\n"],
    ] as const) {
      const marker = path.join(shared, name);
      fs.writeFileSync(marker, content);
      try {
        assert.equal(
          pinSystemRuntimeCachePath(source, temporary, [source]),
          undefined,
          name,
        );
        assert.equal(fs.readFileSync(marker, "utf8"), content);
      } finally {
        fs.unlinkSync(marker);
      }
    }
    fs.rmdirSync(`${fallback}.lock`);
    const exercisesPermission =
      process.platform !== "win32" && process.getuid?.() !== 0;
    const permissionDenied = (error: unknown): boolean =>
      ["EACCES", "EPERM", "EROFS"].includes(
        (error as NodeJS.ErrnoException | null)?.code ?? "",
      );
    if (exercisesPermission) {
      fs.chmodSync(shared, 0o500);
      try {
        assert.throws(
          () => pinSystemRuntimeCachePath(source, temporary, [source]),
          permissionDenied,
        );
        assert.deepEqual(fs.readdirSync(shared), [path.basename(fallback)]);
      } finally {
        fs.chmodSync(shared, 0o700);
      }
    }
    assert.equal(
      pinSystemRuntimeCachePath(source, temporary, [source]),
      fallback,
    );
    assert.equal(
      withRuntimeDirectoryLock(fallback, () => "joined"),
      "joined",
    );
    const runs = path.join(fallback, "project");
    const abandoned = path.join(runs, "abandoned");
    const foreign = path.join(runs, "foreign");
    const nested = path.join(runs, "nested");
    const generated = path.join(runs, "generated");
    const absentPid = 0x7fffffff;
    assert.throws(() => process.kill(absentPid, 0), { code: "ESRCH" });
    for (const directory of [abandoned, foreign, nested, generated]) {
      fs.mkdirSync(directory, { recursive: true });
      ProcessOwnedDirectory.admit(directory, absentPid);
      assert.equal(ProcessOwnedDirectory.ownership(directory), "abandoned");
    }
    fs.writeFileSync(path.join(abandoned, "output.js"), "abandoned output");
    fs.writeFileSync(path.join(foreign, "go.work"), "go 1.24.0\n");
    const nestedProject = path.join(nested, "fs", "user-project");
    fs.mkdirSync(nestedProject, { recursive: true });
    fs.writeFileSync(path.join(nestedProject, "go.work"), "go 1.24.0\n");
    const emitted = path.join(generated, "fs", "entry", "package.json");
    const original = path.join(source, "package.json");
    fs.mkdirSync(path.dirname(emitted), { recursive: true });
    fs.writeFileSync(original, '{"name":"fixture"}\n');
    fs.copyFileSync(original, emitted);
    fs.writeFileSync(
      path.join(generated, "runtime-manifest.json"),
      JSON.stringify({
        depCacheDir: path.join(generated, "deps"),
        emitDir: path.dirname(emitted),
        emittedSources: { [emitted]: [original] },
      }),
    );
    const canChange = (directory: string) =>
      systemRuntimeRunCanChange(directory, fallback, [source]);
    assert.throws(
      () =>
        claimRuntimeProjectDirectory(fallback, "foreign", undefined, canChange),
      /system runtime run is not available/,
    );
    const fresh = claimRuntimeProjectDirectory(
      fallback,
      "fresh",
      undefined,
      canChange,
    );
    assert.equal(ProcessOwnedDirectory.ownership(fresh), "live");
    assert.equal(fs.existsSync(abandoned), false);
    assert.equal(fs.existsSync(generated), false);
    assert.equal(
      fs.readFileSync(path.join(nestedProject, "go.work"), "utf8"),
      "go 1.24.0\n",
    );
    assert.equal(ProcessOwnedDirectory.ownership(nested), "abandoned");
    fs.unlinkSync(original);
    assert.equal(
      fs.readFileSync(path.join(foreign, "go.work"), "utf8"),
      "go 1.24.0\n",
    );
    assert.equal(ProcessOwnedDirectory.ownership(foreign), "abandoned");
    const trash = path.join(fallback, ".trash");
    const [retired, ...extra] = fs.readdirSync(trash);
    assert.ok(retired);
    assert.deepEqual(extra, []);
    assert.equal(
      fs.readFileSync(path.join(trash, retired, "output.js"), "utf8"),
      "abandoned output",
    );
    const trashProject = path.join(trash, "package.json");
    fs.writeFileSync(trashProject, "{}\n");
    assert.equal(
      pinSystemRuntimeCachePath(source, temporary, [source]),
      undefined,
    );
    assert.equal(RuntimeTrash.retire(fresh, fallback, canChange), false);
    assert.equal(ProcessOwnedDirectory.ownership(fresh), "live");
    let markedRootChecked = false;
    const stopMarkedDrain = RuntimeTrash.drain(fallback, (directory) => {
      markedRootChecked = directory === trash;
      return canChange(directory);
    });
    try {
      await waitFor(() => markedRootChecked, "the drain asks for the root", {
        turns: 300,
      });
      assert.equal(fs.readFileSync(trashProject, "utf8"), "{}\n");
    } finally {
      stopMarkedDrain();
    }
    fs.unlinkSync(trashProject);

    const foreignChild = path.join(trash, "foreign", "nested-project");
    fs.mkdirSync(foreignChild, { recursive: true });
    const childMarker = path.join(foreignChild, "go.work");
    const childPayload = path.join(foreignChild, "keep.ts");
    fs.writeFileSync(childMarker, "go 1.24.0\n");
    fs.writeFileSync(childPayload, "keep project source");
    const ordinaryRetired = path.join(trash, retired);
    let markedChildChecked = false;
    const stopDrain = RuntimeTrash.drain(fallback, (directory) => {
      if (directory === foreignChild) markedChildChecked = true;
      return canChange(directory);
    });
    try {
      await waitFor(
        () => markedChildChecked && !fs.existsSync(ordinaryRetired),
        "the drain asks for the child and deletes the retired run",
        { turns: 300 },
      );
      assert.equal(fs.readFileSync(childMarker, "utf8"), "go 1.24.0\n");
      assert.equal(
        fs.readFileSync(childPayload, "utf8"),
        "keep project source",
      );
    } finally {
      stopDrain();
    }
    const dependencyParent = path.join(temporary, "ttsx-dep");
    fs.mkdirSync(dependencyParent);
    assert.equal(
      dependencyCacheRoot.claimUnderTemporary(temporary, [dependencyParent]),
      undefined,
    );
    const manifest = path.join(dependencyParent, "go.mod");
    fs.writeFileSync(manifest, "module example.test/unrelated\n");
    assert.equal(
      dependencyCacheRoot.claimUnderTemporary(temporary, [source]),
      undefined,
    );
    fs.unlinkSync(manifest);
    fs.rmdirSync(dependencyParent);
    fs.symlinkSync(source, dependencyParent, "junction");
    try {
      const alternateProcess =
        dependencyCacheRoot.claimUnderTemporary(temporary, [source]) ??
        dependencyCacheRoot.claimUnderTemporary(alternate, [source]);
      assert.ok(alternateProcess);
      assert.equal(
        path.dirname(alternateProcess),
        path.join(alternate, "ttsx-dep"),
      );
      assert.deepEqual(fs.readdirSync(source), ["keep.ts"]);
    } finally {
      if (process.platform === "win32") fs.rmdirSync(dependencyParent);
      else fs.unlinkSync(dependencyParent);
    }
    fs.mkdirSync(dependencyParent);
    if (exercisesPermission) {
      fs.chmodSync(dependencyParent, 0o500);
      try {
        assert.throws(
          () => dependencyCacheRoot.claimUnderTemporary(temporary, [source]),
          permissionDenied,
        );
        assert.deepEqual(fs.readdirSync(dependencyParent), []);
      } finally {
        fs.chmodSync(dependencyParent, 0o700);
      }
    }
    const processDirectory = dependencyCacheRoot.claimUnderTemporary(
      temporary,
      [source],
    );
    assert.ok(processDirectory);
    assert.equal(path.dirname(processDirectory), dependencyParent);
    assert.deepEqual(fs.readdirSync(processDirectory), [
      `owner-${process.pid}.json`,
    ]);

    // 7. A cache whose project no longer runs leaves with the daily pass.
    const day = 24 * 60 * 60 * 1000;
    const now = Date.now();
    const own = pinSystemRuntimeCachePath(source, alternate, [source]);
    assert.ok(own);
    const caches = path.dirname(own);
    const key = (digit: string): string => digit.repeat(16);
    const age = (name: string): void => {
      const old = new Date(now - 31 * day);
      fs.utimesSync(path.join(caches, name), old, old);
    };
    for (const digit of ["a", "b", "c", "d"]) {
      const run = path.join(caches, key(digit), "project", "run");
      fs.mkdirSync(run, { recursive: true });
      const owner = digit === "c" ? process.ppid : absentPid;
      ProcessOwnedDirectory.admit(run, owner);
      if (digit === "d") fs.writeFileSync(path.join(run, "go.work"), "go 1.24");
    }
    for (const digit of ["a", "b", "c", "d", "e", "f"])
      fs.mkdirSync(path.join(caches, `${key(digit)}.lock`));
    fs.mkdirSync(path.join(caches, "unrelated"));
    age("unrelated");
    // A pass that was killed while it wrote its marker.
    fs.writeFileSync(path.join(caches, "..gc-last-run.1-0.tmp"), "1");
    age("..gc-last-run.1-0.tmp");
    for (const digit of ["a", "c", "d", "e"]) age(`${key(digit)}.lock`);
    const left = (): string[] =>
      fs
        .readdirSync(caches)
        .filter((name) => !name.startsWith(path.basename(own)))
        .sort();
    const keptAfter = (...digits: string[]): string[] =>
      [
        ".gc-last-run",
        "unrelated",
        ...digits.map(key),
        ...["a", "b", "c", "d", "f"].map((digit) => `${key(digit)}.lock`),
      ].sort();
    collectSystemRuntimeCaches(own, [source], now);
    // Recently locked, in use, and holding a project. The retired cache keeps
    // its lock, which was just taken.
    assert.deepEqual(left(), keptAfter("b", "c", "d"));
    const [moved] = fs.readdirSync(path.join(own, RuntimeTrash.DIRNAME));
    assert.deepEqual(
      fs.readdirSync(path.join(own, RuntimeTrash.DIRNAME, moved!)),
      ["project"],
    );
    age(`${key("b")}.lock`);
    collectSystemRuntimeCaches(own, [source], now + day / 2);
    assert.deepEqual(left(), keptAfter("b", "c", "d"), "one pass a day");
    collectSystemRuntimeCaches(own, [source], now + day);
    assert.deepEqual(left(), keptAfter("c", "d"));
  } finally {
    fs.rmSync(root, { recursive: true });
  }
}
