import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  pinSystemRuntimeCachePath,
  systemRuntimeCachePath,
} from "../../../../../packages/ttsc/src/launcher/internal/runtime/systemRuntimeCachePath";
import { withRuntimeDirectoryLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/withRuntimeDirectoryLock";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies the system runtime cache refuses links and projects before it
 * writes.
 *
 * Every user may write to the system temporary directory, and the names of a
 * cache there follow from the path of its project. A link can therefore wait
 * where the cache or its lock would go, and a run that followed it would write
 * into a foreign directory. A cache inside a project would become a part of
 * it.
 *
 * 1. Select a missing cache under existing private temp without creating it.
 * 2. Redirect each cache and lock component to a visible source directory. Each
 *    link is refused, the next temporary directory serves instead, and the
 *    source keeps its bytes.
 * 3. Refuse project-owned and read-only cache children, then claim ordinary
 *    storage.
 * 4. Refuse the same storage behind a link, and its lock inside a project.
 *
 * @evidence contracts/testing.md#behavioral-verification Real fallback pinning rejects native aliases, including the run index. Each cache refuses deterministic children owned by a selected or marked project. Non-root POSIX verifies native permission refusal.
 * @evidence contracts/testing.md#independent-expectations Literal sentinel bytes establish preservation, and the authored directories which choice is left.
 * @evidence contracts/testing.md#distinguishing-cases Shared, cache, index, trash, lock and retired aliases are distinct refusal points. Selected and independently marked projects contrast with unmarked directories. Only a non-root POSIX run exercises file-mode refusal with ordinary entries.
 * @evidence contracts/testing.md#execution-ownership The unit uses an owned temp root and native links, removes each link of a component before the next one and starts no installed product.
 */
export function test_system_runtime_cache_rejects_aliased_paths(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-private-fallback-")),
  );
  const source = path.join(root, "src");
  const temporary = path.join(root, "system-temp");
  const alternate = path.join(root, "alternate-temp");
  const ledger = new TestFailureLedger();
  const pin = (projects: string[] = [source]): string | undefined =>
    pinSystemRuntimeCachePath(source, temporary, projects);
  try {
    fs.mkdirSync(source);
    fs.mkdirSync(temporary);
    fs.mkdirSync(alternate);
    fs.writeFileSync(path.join(source, "keep.ts"), "export {};\n");
    const fallback = systemRuntimeCachePath(source, temporary);
    const shared = path.dirname(fallback);
    const lock = `${fallback}.lock`;
    ledger.row("a missing cache", () => {
      assert.equal(path.dirname(shared), temporary);
      assert.deepEqual(fs.readdirSync(temporary), []);
    });

    for (const location of [
      shared,
      fallback,
      path.join(fallback, "project"),
      path.join(fallback, ".trash"),
      path.join(fallback, "runtime-builds", ".trash"),
      lock,
      path.join(lock, "retired"),
    ])
      ledger.row(`a link at ${path.relative(temporary, location)}`, () => {
        fs.mkdirSync(path.dirname(location), { recursive: true });
        fs.symlinkSync(source, location, "junction");
        try {
          assert.throws(
            () => systemRuntimeCachePath(source, temporary),
            /unsafe system runtime cache directory/,
          );
          assert.equal(pin(), undefined);
          if (location === fallback)
            assert.equal(
              pin() ?? pinSystemRuntimeCachePath(source, alternate, [source]),
              systemRuntimeCachePath(source, alternate),
            );
          if (location.startsWith(lock))
            assert.throws(
              () => withRuntimeDirectoryLock(fallback, () => assert.fail()),
              /ttsx lock is no ordinary directory/,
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
      });
    ledger.row("ordinary directories after the links", () =>
      assert.equal(systemRuntimeCachePath(source, temporary), fallback),
    );

    // 3. A cache child that a project owns, or that cannot be written.
    ledger.row("a selected project inside the cache", () => {
      const selected = path.join(fallback, "selected");
      fs.mkdirSync(selected);
      fs.writeFileSync(path.join(selected, "custom.json"), '{"files":[]}');
      assert.equal(pin([source, selected]), undefined);
      assert.deepEqual(fs.readdirSync(selected), ["custom.json"]);
    });
    for (const [name, content] of [
      ["package.json", '{"name":"unrelated"}'],
      ["jsconfig.json", '{"files":[]}'],
      ["go.work", "go 1.24.0\n"],
    ] as const)
      ledger.row(`a ${name} above the cache`, () => {
        const marker = path.join(shared, name);
        fs.writeFileSync(marker, content);
        try {
          assert.equal(pin(), undefined);
          assert.equal(fs.readFileSync(marker, "utf8"), content);
        } finally {
          fs.unlinkSync(marker);
        }
      });
    fs.rmdirSync(lock);
    // Windows has no such mode, and root ignores it.
    if (process.platform !== "win32" && process.getuid?.() !== 0)
      ledger.row("a read-only parent", () => {
        fs.chmodSync(shared, 0o500);
        try {
          assert.throws(
            () => pin(),
            (error: unknown) =>
              ["EACCES", "EPERM", "EROFS"].includes(
                (error as NodeJS.ErrnoException | null)?.code ?? "",
              ),
          );
          assert.deepEqual(fs.readdirSync(shared), [path.basename(fallback)]);
        } finally {
          fs.chmodSync(shared, 0o700);
        }
      });
    ledger.row("ordinary storage", () => {
      assert.equal(pin(), fallback);
      assert.equal(
        withRuntimeDirectoryLock(fallback, () => "joined"),
        "joined",
      );
      assert.equal(
        withRuntimeDirectoryLock(fallback, () => "joined", [source]),
        "joined",
      );
    });

    // 4. The same storage, named or owned in another way.
    const alias = path.join(root, "linked-temp");
    fs.symlinkSync(temporary, alias, "junction");
    ledger.row("the temp directory is a link", () =>
      assert.equal(
        pinSystemRuntimeCachePath(source, alias, [source]),
        undefined,
      ),
    );
    for (const [name, location, project] of [
      [
        "a lock behind a link",
        path.join(alias, path.relative(temporary, fallback)),
        source,
      ],
      ["a lock inside a project", fallback, shared],
    ] as const)
      ledger.row(name, () =>
        assert.throws(
          () =>
            withRuntimeDirectoryLock(location, () => assert.fail(), [project]),
          /unsafe system runtime cache directory/,
        ),
      );
  } catch (error) {
    ledger.add(error);
  } finally {
    fs.rmSync(root, { recursive: true });
  }
  ledger.throwIfFailed("the system runtime cache followed a link or a project");
}
