import assert from "node:assert/strict";
import { inspect } from "node:util";

import { SidecarEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies every environment operation follows the name rule of its system.
 *
 * Windows names ignore case, but a copied environment is a plain object whose
 * keys do not. A lookup that misses an alias loses the user's setting, and a
 * write that leaves one hands the child process the old value.
 *
 * 1. Merge layers that spell one name differently, in both orders.
 * 2. Read, write and remove a name among its aliases.
 * 3. Replace a worker's environment by snapshots with stale, duplicate, undefined
 *    and empty entries, and by itself.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production merge, read, write and replace operations on authored environments for both name rules and compares the complete resulting objects.
 * @evidence contracts/testing.md#independent-expectations Windows ignores case and Node's spawn takes the lexicographically first duplicate; other systems compare exact names. The literal objects follow from these rules.
 * @evidence contracts/testing.md#distinguishing-cases Each row holds the outcome of both rules. A later layer wins whatever its spelling, while one layer's duplicates resolve the same in either insertion order.
 * @evidence contracts/testing.md#execution-ownership The case works on plain objects, leaves process.env alone, and runs both rules on every system. The worker that takes these snapshots belongs to test_capability_worker_keeps_each_request_with_its_own_environment.
 */
export function test_sidecarenvironment_replaces_worker_snapshots_with_native_name_identity(): void {
  type Env = Record<string, string | undefined>;
  const systems = ["win32", "linux", "darwin"] as const;

  // 1. Layers.
  const ledger = new TestFailureLedger();
  for (const [layers, windows, posix] of [
    [[{ Path: "a" }, { PATH: "b" }], { PATH: "b" }, { Path: "a", PATH: "b" }],
    [[{ PATH: "a" }, { Path: "b" }], { PATH: "b" }, { Path: "b", PATH: "a" }],
    [[{ PATH: "a", path: "b" }], { PATH: "a" }, { PATH: "a", path: "b" }],
    [[{ path: "b", PATH: "a" }], { PATH: "a" }, { PATH: "a", path: "b" }],
    [
      [{ A: "1" }, undefined, { a: undefined }],
      { A: undefined },
      { A: "1", a: undefined },
    ],
  ] as [(Env | undefined)[], Env, Env][])
    for (const platform of systems)
      ledger.row(`${platform} merges ${JSON.stringify(layers)}`, () =>
        assert.deepEqual(
          { ...SidecarEnvironment.mergeOn(platform, ...layers) },
          platform === "win32" ? windows : posix,
        ),
      );
  ledger.row("the default is the running system", () =>
    assert.deepEqual(
      SidecarEnvironment.merge({ Path: "a" }, { PATH: "b" }),
      SidecarEnvironment.mergeOn(
        process.platform,
        { Path: "a" },
        { PATH: "b" },
      ),
    ),
  );

  // 2. One name among its aliases.
  for (const platform of systems)
    ledger.row(`${platform} reads and writes among aliases`, () => {
      const windows = platform === "win32";
      const read = (env: Env | undefined, name: string) =>
        SidecarEnvironment.read(env, name, platform);
      assert.equal(read(undefined, "PATH"), undefined);
      assert.equal(read({ Path: "a" }, "PATH"), windows ? "a" : undefined);
      assert.equal(
        read({ path: "c", Path: "b" }, "PaTh"),
        windows ? "b" : undefined,
      );
      assert.equal(read({ path: "c", PATH: "a" }, "path"), windows ? "a" : "c");
      assert.equal(read({ PATHEXT: "x" }, "PATH"), undefined);
      const env: Env = { Path: "a", path: "b", PATHEXT: "x" };
      SidecarEnvironment.write(env, "path", "new", platform);
      assert.deepEqual(
        env,
        windows
          ? { PATH: "new", PATHEXT: "x" }
          : { Path: "a", path: "new", PATHEXT: "x" },
      );
      SidecarEnvironment.write(env, "path", undefined, platform);
      assert.deepEqual(
        env,
        windows ? { PATHEXT: "x" } : { Path: "a", PATHEXT: "x" },
      );
    });

  // 3. Complete replacement. Each snapshot replaces the one before it.
  for (const platform of systems) {
    const target: Env = { NODE_OPTIONS: "stale", stale: "old" };
    for (const [snapshot, windows, posix] of [
      [
        { node_options: "--trace", ttsc_node_binary: "node" },
        { NODE_OPTIONS: "--trace", TTSC_NODE_BINARY: "node" },
        { node_options: "--trace", ttsc_node_binary: "node" },
      ],
      [
        { node_options: "lower", NODE_OPTIONS: "upper" },
        { NODE_OPTIONS: "upper" },
        { node_options: "lower", NODE_OPTIONS: "upper" },
      ],
      [
        { NODE_OPTIONS: undefined, node_options: "lower", EMPTY: "" },
        { EMPTY: "" },
        { node_options: "lower", EMPTY: "" },
      ],
      [{}, {}, {}],
    ] as [Env, Env, Env][])
      ledger.row(`${platform} replaces by ${inspect(snapshot)}`, () => {
        const before = { ...snapshot };
        SidecarEnvironment.replace(target, snapshot, platform);
        const expected = platform === "win32" ? windows : posix;
        assert.deepEqual(target, expected);
        assert.deepEqual(snapshot, before, "the snapshot stays the caller's");
        SidecarEnvironment.replace(target, target, platform);
        assert.deepEqual(target, expected, "an environment replaces itself");
      });
  }
  for (const platform of systems)
    for (const name of ["__proto__", "constructor", "toString"])
      ledger.row(`${platform} owns ${name}`, () => {
        const env: Env = {};
        const key = platform === "win32" ? name.toUpperCase() : name;
        const read = () => SidecarEnvironment.read(env, name, platform);
        assert.equal(read(), undefined);
        SidecarEnvironment.write(env, name, "", platform);
        assert.equal(read(), "");
        assert.ok(Object.hasOwn(env, key));
        SidecarEnvironment.replace(env, { [name]: "value" }, platform);
        assert.equal(read(), "value");
        assert.equal(Object.getPrototypeOf(env), Object.prototype);
        SidecarEnvironment.write(env, name, undefined, platform);
        assert.equal(read(), undefined);
        assert.deepEqual(env, {});
      });
  ledger.throwIfFailed("an environment broke the name rule of its system");
}
