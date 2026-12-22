import assert from "node:assert/strict";
import path from "node:path";

import { resolveTtscserverBinary } from "../../../../../packages/ttsc/src/launcher/internal/resolveTtscserverBinary";

/**
 * Verifies where the native language server is looked for on every platform.
 *
 * 1. An absolute override wins without a look at any file.
 * 2. Without one, or with a relative one, the platform's own package answers, by
 *    the file name that platform runs.
 * 3. Without that package, the build output inside this package answers, and
 *    only when it exists.
 *
 * @evidence contracts/testing.md#behavioral-verification The real resolver runs; the places it asks for and its answer are observed.
 * @evidence contracts/testing.md#independent-expectations Package names and file names are written out from the published layout.
 * @evidence contracts/testing.md#distinguishing-cases Override, relative override, installed, built and absent each have an assertion on all three platforms.
 * @evidence contracts/testing.md#execution-ownership Installed packages and files are supplied, so the unit depends on no installation.
 */
export function test_ttscserver_binary_is_found_where_it_is_installed(): void {
  for (const [platform, name] of [
    ["win32", "ttscserver.exe"],
    ["linux", "ttscserver"],
    ["darwin", "ttscserver"],
  ] as const) {
    const wanted = `@ttsc/${platform}-${process.arch}/bin/${name}`;
    const find = (
      override: string | undefined,
      installed: boolean,
      built: boolean,
    ) => {
      const asked: string[] = [];
      const answer = resolveTtscserverBinary({
        env: { TTSCSERVER_BINARY: override },
        exists: (file) => {
          asked.push(path.basename(path.dirname(file)), path.basename(file));
          return built;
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

    // 1.
    assert.deepEqual(find(path.resolve("own"), true, true), {
      answer: "own",
      asked: [],
    });
    // 2.
    for (const override of [undefined, "", "own"])
      assert.deepEqual(find(override, true, true), {
        answer: "installed",
        asked: [wanted],
      });
    // 3.
    for (const built of [true, false])
      assert.deepEqual(find(undefined, false, built), {
        answer: built ? name : null,
        asked: [wanted, "native", name],
      });
  }
}
