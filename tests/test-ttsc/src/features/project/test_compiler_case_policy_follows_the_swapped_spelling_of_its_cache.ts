import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { compilerUsesCaseSensitiveFileNames } from "../../../../../packages/ttsc/src/compiler/internal/project/compilerUsesCaseSensitiveFileNames";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the predicted case policy asks the question TypeScript-Go asks: is
 * the path found again with the case of every letter flipped?
 *
 * The answer decides which files a bundler takes as project roots before the
 * compiler reports its own. A wrong one adds or loses files on a volume whose
 * policy differs from the usual one of its system.
 *
 * 1. Answer the question in each way a file system can, on every platform.
 * 2. Read which path is asked, for letters with and without a counterpart, below
 *    an explicit, an inherited and a default cache directory.
 * 3. Ask again for one root, and ask for a root that cannot be made.
 *
 * @evidence contracts/testing.md#behavioral-verification The production predictor runs on real cache directories with the platform and the final lookup passed in; its answer, the asked paths and the made directories are observed.
 * @evidence contracts/testing.md#independent-expectations The rule and the swapped spellings are written from `isFileSystemCaseSensitive` and `swapCase` of TypeScript-Go, not derived by the predictor's own conversion.
 * @evidence contracts/testing.md#distinguishing-cases Found, absent and unreadable differ; Windows asks nothing and makes nothing; a letter whose counterpart is several characters stays while its neighbours flip.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary directory and starts no process.
 */
export function test_compiler_case_policy_follows_the_swapped_spelling_of_its_cache(): void {
  const root = TestProject.tmpdir("ttsc-case-policy-");
  const failing = (code: string) => (): never => {
    throw Object.assign(new Error(code), { code });
  };
  let made = 0;
  /** Predict for a fresh cache directory and collect the asked paths. */
  const predict = (
    platform: NodeJS.Platform,
    lookup: () => unknown,
    cacheDir = path.join(root, `cache-${made++}`),
  ) => {
    const asked: string[] = [];
    const sensitive = compilerUsesCaseSensitiveFileNames(
      { cacheDir, env: {}, projectRoot: root },
      platform,
      (file) => {
        asked.push(file);
        return lookup();
      },
    );
    return { asked, cacheDir, sensitive };
  };

  // 1. The platform's name decides nothing except on Windows.
  const ledger = new TestFailureLedger();
  for (const platform of ["linux", "darwin", "freebsd"] as const)
    for (const [found, lookup, sensitive] of [
      ["found", () => ({}), false],
      ["absent", failing("ENOENT"), true],
      // The compiler stops here. The wider answer loses no file until it reports.
      ["unreadable", failing("EACCES"), false],
    ] as const)
      ledger.row(`${found} on ${platform}`, () =>
        assert.equal(predict(platform, lookup).sensitive, sensitive),
      );
  ledger.throwIfFailed("a file system's answer was read wrong");
  const windows = predict("win32", failing("ENOENT"));
  assert.equal(windows.sensitive, false);
  assert.deepEqual(windows.asked, []);
  assert.equal(fs.existsSync(windows.cacheDir), false);

  // 2. The asked path. `ß` and `İ` have no counterpart of one character.
  const tail = (file: string | undefined, length: number) =>
    file?.split(path.sep).slice(-length).join("/");
  const lettered = predict(
    "linux",
    failing("ENOENT"),
    path.join(root, "aBz-1_ßİσД"),
  );
  assert.equal(lettered.asked.length, 1);
  assert.equal(tail(lettered.asked[0], 2), "AbZ-1_ßİΣд/PLUGINS");
  assert.equal(fs.existsSync(path.join(lettered.cacheDir, "plugins")), true);

  const project = path.join(root, "project");
  TestProject.writeFiles(project, {
    "package.json": "{}",
    "node_modules/dep/package.json": "{}",
  });
  for (const [env, length, expected] of [
    [{ TTSC_CACHE_DIR: "Own" }, 3, "PROJECT/oWN/PLUGINS"],
    [{}, 5, "PROJECT/NODE_MODULES/.CACHE/TTSC/PLUGINS"],
  ] as const)
    ledger.row(expected, () => {
      const asked: string[] = [];
      assert.equal(
        compilerUsesCaseSensitiveFileNames(
          { env, projectRoot: project },
          "linux",
          (file) => {
            asked.push(file);
            throw Object.assign(new Error("absent"), { code: "ENOENT" });
          },
        ),
        true,
      );
      assert.equal(asked.length, 1);
      assert.equal(tail(asked[0], length), expected);
    });
  ledger.throwIfFailed("another path was asked about");

  // 3. One root is asked about once, and an unusable one never.
  const again = predict("linux", () => ({}), lettered.cacheDir);
  assert.equal(again.sensitive, true, "the first answer stands");
  assert.deepEqual(again.asked, []);
  const occupied = path.join(root, "occupied");
  fs.writeFileSync(occupied, "");
  const refused = predict("linux", failing("ENOENT"), occupied);
  assert.equal(refused.sensitive, false);
  assert.deepEqual(refused.asked, []);
}
