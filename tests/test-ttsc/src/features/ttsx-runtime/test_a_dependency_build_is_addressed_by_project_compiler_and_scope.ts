import assert from "node:assert/strict";

import { dependencyCacheKey } from "../../../../../packages/ttsc/src/launcher/internal/runtime/dependencyCacheKey";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies the build of a dependency has an address of its own for each
 * project, compiler and scope, with plugins and without.
 *
 * A run that finds a build under an address runs its output. An address that
 * two of them share would run the output of another project or compiler.
 *
 * 1. Address one project twice.
 * 2. Change the project, the compiler and the scope, a whole project or one root,
 *    one at a time.
 *
 * @evidence contracts/testing.md#behavioral-verification The production function derives every address.
 * @evidence contracts/testing.md#independent-expectations Addresses are compared with each other only, so no digest is computed here.
 * @evidence contracts/testing.md#distinguishing-cases Each request differs from the first in one input, under both plugin policies; an equal request shares its address.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over literal names; no file, compiler or process is used.
 */
export function test_a_dependency_build_is_addressed_by_project_compiler_and_scope(): void {
  const ledger = new TestFailureLedger();
  for (const plugins of [undefined, false] as const) {
    const base = {
      compilerIdentity: "compiler-a",
      descriptorLoad: false,
      plugins,
    };
    const address = dependencyCacheKey("project/tsconfig.json", base);
    const policy = plugins === false ? "without plugins" : "with plugins";
    ledger.row(`${policy}: an equal request`, () =>
      assert.equal(
        dependencyCacheKey("project/tsconfig.json", { ...base }),
        address,
      ),
    );
    for (const [name, project, change] of [
      ["another project", "other/tsconfig.json", {}],
      [
        "another compiler",
        "project/tsconfig.json",
        { compilerIdentity: "compiler-b" },
      ],
      ["one root", "project/tsconfig.json", { root: "root.ts\0content" }],
    ] as const)
      ledger.row(`${policy}: ${name}`, () =>
        assert.notEqual(
          dependencyCacheKey(project, { ...base, ...change }),
          address,
        ),
      );
  }
  ledger.throwIfFailed("addresses of dependency builds");
}
