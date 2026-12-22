import assert from "node:assert/strict";
import path from "node:path";

import { resolveBinary } from "../../../../../packages/ttsc/src/compiler/internal/resolveBinary";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies where the native helper is looked for on every platform.
 *
 * Every compile and every bundler watch starts this file. A wrong package or
 * file name leaves one platform without a helper, and a wrong order runs a
 * stale local build instead of the installed one.
 *
 * 1. An absolute override wins without a look at any file. Windows finds it under
 *    any spelling of its name.
 * 2. Without one, or with a relative one, the platform's own package answers, by
 *    the file name that platform runs.
 * 3. Without that package, the build output inside this package answers, and only
 *    when it exists.
 *
 * @evidence contracts/testing.md#behavioral-verification The real resolver runs; the places it asks for and its answer are observed.
 * @evidence contracts/testing.md#independent-expectations Package names and file names are written out from the published layout and the local build script.
 * @evidence contracts/testing.md#distinguishing-cases Override, aliased override, relative override, installed, built and absent each have an assertion on all three platforms.
 * @evidence contracts/testing.md#execution-ownership Installed packages and files are supplied, so the unit depends on no installation and starts nothing.
 */
export function test_ttsc_binary_is_found_where_it_is_installed(): void {
  const ledger = new TestFailureLedger();
  for (const [platform, shipped, built] of [
    ["win32", "ttsc.exe", "ttsc-native.exe"],
    ["linux", "ttsc", "ttsc-native"],
    ["darwin", "ttsc", "ttsc-native"],
  ] as const)
    ledger.row(platform, () => {
      const wanted = `@ttsc/${platform}-${process.arch}/bin/${shipped}`;
      const find = (
        env: NodeJS.ProcessEnv,
        installed: boolean,
        exists: boolean,
      ) => {
        const asked: string[] = [];
        const answer = resolveBinary({
          env,
          exists: (file) => {
            asked.push(path.basename(path.dirname(file)), path.basename(file));
            return exists;
          },
          installed: (specifier) => {
            asked.push(specifier);
            if (!installed) throw new Error("Cannot find module");
            return "installed";
          },
          platform,
        });
        return { answer: answer && path.basename(answer), asked };
      };

      const own = path.resolve("own");
      const override = { answer: "own", asked: [] };
      const package_ = { answer: "installed", asked: [wanted] };
      const absent = [wanted, "native", built];
      assert.deepEqual(
        [
          // 1.
          find({ TTSC_BINARY: own }, true, true),
          find({ ttsc_binary: own }, true, true),
          // 2.
          find({}, true, true),
          find({ TTSC_BINARY: "" }, true, true),
          find({ TTSC_BINARY: "own" }, true, true),
          // 3.
          find({}, false, true),
          find({}, false, false),
        ],
        [
          override,
          platform === "win32" ? override : package_,
          package_,
          package_,
          package_,
          { answer: built, asked: absent },
          { answer: null, asked: absent },
        ],
      );
    });
  ledger.throwIfFailed("a platform found the wrong helper");
}
