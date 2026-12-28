import assert from "node:assert/strict";

import { singleRootProjectConfig } from "../../../../../packages/ttsc/src/launcher/internal/singleRootProjectConfig";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies that the config written for one source extends its project and
 * replaces the list of files, because an inherited `include` would compile the
 * whole project for a single script.
 *
 * 1. Write the config for a checked and an unchecked run. Only the unchecked one
 *    emits over an error.
 * 2. Write it twice and change the first. The second stays as it was, and so
 *    does the request.
 * 3. On POSIX, keep a backslash as a part of a name.
 *
 * @evidence contracts/testing.md#behavioral-verification The production function writes the whole config object.
 * @evidence contracts/testing.md#independent-expectations The object is written by hand for each platform. A config spells its paths with slashes.
 * @evidence contracts/testing.md#distinguishing-cases An absent `noEmitOnError` leaves the choice to the project and a false takes it away, so both states are compared by presence.
 * @evidence contracts/testing.md#execution-ownership A pure function over literal paths; no file is read or written.
 */
export function test_the_config_of_one_source_inherits_no_other_file(): void {
  const windows = process.platform === "win32";
  const ledger = new TestFailureLedger();
  for (const checked of [true, false])
    ledger.row(checked ? "a checked run" : "an unchecked run", () => {
      const input = {
        tsconfig: windows ? "C:\\fixtures\\owner.json" : "/fixtures/owner.json",
        source: windows
          ? "C:\\fixtures\\scripts\\entry.ts"
          : "/fixtures/scripts/entry.ts",
        volumeRoot: windows ? "C:\\" : "/",
        checked,
      };
      const before = structuredClone(input);
      const volume = windows ? "C:/" : "/";
      const expected = {
        extends: `${volume}fixtures/owner.json`,
        compilerOptions: {
          composite: false,
          declaration: false,
          declarationMap: false,
          ...(checked ? {} : { noEmitOnError: false }),
          rootDir: volume,
        },
        files: [`${volume}fixtures/scripts/entry.ts`],
        include: [],
        exclude: [],
      };

      // 1. The whole object.
      const actual = singleRootProjectConfig(input);
      assert.deepEqual(actual, expected);
      assert.equal(
        Object.hasOwn(actual.compilerOptions, "noEmitOnError"),
        !checked,
      );

      // 2. Two configs share nothing.
      const fresh = singleRootProjectConfig(input);
      assert.notEqual(fresh, actual);
      assert.notEqual(fresh.compilerOptions, actual.compilerOptions);
      assert.notEqual(fresh.files, actual.files);
      assert.notEqual(fresh.include, actual.include);
      assert.notEqual(fresh.exclude, actual.exclude);
      actual.files.push("mutated");
      actual.include.length = 1;
      assert.deepEqual(fresh, expected);
      assert.deepEqual(input, before);
    });

  // 3. No separator there.
  if (!windows)
    ledger.row("a backslash in a name", () => {
      const actual = singleRootProjectConfig({
        tsconfig: "/fixtures/opaque\\owner.json",
        source: "/fixtures/opaque\\entry.ts",
        volumeRoot: "/",
        checked: true,
      });
      assert.equal(actual.extends, "/fixtures/opaque\\owner.json");
      assert.deepEqual(actual.files, ["/fixtures/opaque\\entry.ts"]);
    });
  ledger.throwIfFailed("The config of one source is wrong");
}
