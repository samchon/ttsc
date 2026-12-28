import assert from "node:assert/strict";
import path from "node:path";

import { createProjectInputPathIdentityContext } from "../../../../../packages/ttsc/src/internal/pathIdentity/createProjectInputPathIdentityContext";
import { CompilerTrackedFilesIndex } from "../../../../../packages/ttsc/src/launcher/internal/watch/CompilerTrackedFilesIndex";
import { WatchPaths } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchPaths";

/**
 * Verifies cache writes outside the tracked tree cost no walk (#3131).
 *
 * 1. Write 128 names in each of two caches away from 512 Unicode paths. Count full
 *    enumerations and candidates checked by lexical key.
 * 2. Add two inputs under one cache. Check both names and their ancestors under
 *    sensitive and insensitive parents.
 * 3. Remove each in turn. The last removal restores the original cost. An index
 *    without its counts is built anew.
 *
 * @evidence contracts/testing.md#behavioral-verification The production query runs against a real revised index with counted access.
 * @evidence contracts/testing.md#independent-expectations A direct walk by lexical key decides each answer without the index.
 * @evidence contracts/testing.md#distinguishing-cases ASCII and Unicode misses, siblings, case variants and a shared parent exercise different routes.
 * @evidence contracts/testing.md#execution-ownership All paths, observations and counts belong to this in-memory unit.
 */
export function test_compiler_tracked_files_index_rejects_unrelated_cache_writes(): void {
  for (const platform of ["linux", "win32"] as const) {
    const api = platform === "win32" ? path.win32 : path.posix;
    const at = (name: string) =>
      api.join(platform === "win32" ? "D:\\" : "/", name);
    let walks = 0;
    class Members extends Map<string, string> {
      override values() {
        ++walks;
        return super.values();
      }
    }
    const files = new Members();
    for (let i = 0; i < 512; ++i) {
      const file = at(`한글/src/f${i}.ts`);
      files.set(file, file);
    }
    let index = CompilerTrackedFilesIndex.create(files, platform);
    const cache = at("한글/cache");
    const inputs = ["A", "B"].map((name) => api.join(cache, name + ".ts"));
    const misses = () => {
      const observed = {
        ...index,
        nonAscii: new Proxy(index.nonAscii, {
          get(target, key) {
            if (key === Symbol.iterator) ++walks;
            const value = Reflect.get(target, key);
            return typeof value === "function" ? value.bind(target) : value;
          },
        }),
      };
      const identities = createProjectInputPathIdentityContext({
        caseSensitive: () => false,
        platform,
        realpath: (file) => file,
      });
      let checks = 0;
      const measured = {
        ...identities,
        lexicalKey: (file: string) => {
          ++checks;
          return identities.lexicalKey(file);
        },
      };
      walks = 0;
      for (const dir of [cache, at("cache")])
        for (let i = 0; i < 128; ++i)
          assert.equal(
            CompilerTrackedFilesIndex.holdsCompilerInput(
              observed,
              files,
              api.join(dir, `${i}.json`),
              measured,
            ),
            false,
          );
      assert.deepEqual([walks, checks], [0, 0], "cache miss scanned members");
    };
    misses();
    for (const file of inputs) files.set(file, file);
    const uncounted = Object.fromEntries(
      Object.entries(index).filter(([key]) => key !== "children"),
    ) as unknown as typeof index;
    index = CompilerTrackedFilesIndex.revise(index, files, inputs, []);
    assert.deepEqual(
      CompilerTrackedFilesIndex.revise(uncounted, files, inputs, []),
      index,
    );
    for (const removed of [undefined, ...inputs]) {
      if (removed !== undefined) {
        files.delete(removed);
        index = CompilerTrackedFilesIndex.revise(index, files, [], [removed]);
        assert.deepEqual(
          index,
          CompilerTrackedFilesIndex.create(files, platform),
        );
      }
      for (const sensitive of [true, false, undefined]) {
        const identities = createProjectInputPathIdentityContext({
          caseSensitive: () => sensitive,
          platform,
          realpath: (file) => file,
        });
        for (const name of [
          cache,
          at("한글/CACHE"),
          at("한글/cach"),
          at("한글"),
          ...inputs,
          at("한글/cache/b.ts"),
        ])
          assert.equal(
            CompilerTrackedFilesIndex.holdsCompilerInput(
              index,
              files,
              name,
              identities,
            ),
            [...files.values()].some((file) =>
              WatchPaths.isPathWithin(name, file, identities),
            ),
            name,
          );
      }
    }
    misses();
  }
}
