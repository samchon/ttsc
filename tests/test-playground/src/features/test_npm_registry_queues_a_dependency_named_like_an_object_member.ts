import assert from "node:assert/strict";

import { enqueuePackageDependencies } from "../../../../packages/playground/src/npm/internal/npmRegistry";

/**
 * Verifies a dependency named like a member of every object is installed.
 *
 * An optional dependency overrides the regular one of its name. The test for
 * that also found the members of `Object.prototype`, so a package such as
 * `constructor` was dropped (samchon/ttsc#3621).
 *
 * 1. Queue the dependencies of a manifest that names such packages.
 * 2. Require each once, and the optional one as optional.
 *
 * @evidence contracts/testing.md#behavioral-verification The queue receives the exact names and optional flags of the manifest.
 * @evidence contracts/testing.md#independent-expectations npm documents that only an entry of optionalDependencies overrides one of dependencies.
 * @evidence contracts/testing.md#distinguishing-cases Two inherited member names contrast with a name that is listed as optional too.
 * @evidence contracts/testing.md#execution-ownership This unit calls one function with an in-memory manifest and a recording queue.
 */
export const test_npm_registry_queues_a_dependency_named_like_an_object_member =
  () => {
    const queued: [name: string, optional: boolean][] = [];
    enqueuePackageDependencies(
      {
        dependencies: { constructor: "^1", both: "^1", valueOf: "^1" },
        optionalDependencies: { both: "^2" },
      } as unknown as Parameters<typeof enqueuePackageDependencies>[0],
      ({ name, optional }) => queued.push([name, optional]),
      "root",
    );
    assert.deepEqual(
      queued,
      [
        ["constructor", false],
        ["valueOf", false],
        ["both", true],
      ],
      "queued dependencies",
    );
  };
