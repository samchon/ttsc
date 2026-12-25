import assert from "node:assert/strict";

import { pluginSourceDeclarations } from "../../../../../packages/ttsc/src/plugin/internal/load/pluginSourceDeclarations";

/**
 * Verifies one plugin load shares its declaration and target lookups (#3182).
 *
 * 1. Count path reads while matching aliases against inputs without proofs.
 * 2. Observe two aliases of one directory and a repeated compiler declaration.
 * 3. Change watch interests and require both aliases with no repeated lookups.
 * 4. Start a new load and verify it sees a changed target.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the same declaration planner as the plugin loader and observes publication contents, input visits and realpath reads.
 * @evidence contracts/testing.md#independent-expectations Only the unlisted names require observation. Both aliases keep watching the same target through their own lexical paths.
 * @evidence contracts/testing.md#distinguishing-cases Repeated includes visits inputs many times. Inferring membership from proofs rediscovers unproved inputs. Sharing across loads suppresses a different directory.
 * @evidence contracts/testing.md#execution-ownership All paths, maps and counters belong to this invocation. No plugin or filesystem is needed.
 */
export function test_plugin_source_declarations_share_one_host_snapshot(): void {
  let visits = 0;
  let targets = 0;
  const inputs = new Proxy(["old", "present", "config"], {
    get(array, key, receiver) {
      if (typeof key === "string" && /^\d+$/.test(key)) ++visits;
      return Reflect.get(array, key, receiver);
    },
  });
  const paths: Record<string, string> = {};
  const observed = new Proxy(paths, {
    get(record, key, receiver) {
      ++targets;
      return Reflect.get(record, key, receiver);
    },
  });
  const empty = pluginSourceDeclarations(
    new Map(),
    undefined,
    inputs,
    observed,
  );
  const roots = ["one", "two"];
  assert.equal(empty.watch(roots), roots);
  assert.deepEqual(empty.watch(new Set(["two", "one"])), roots);
  assert.equal(visits, 0);
  const aliases = new Map([
    ["present", "existing"],
    ["b", "physical"],
    ["a", "physical"],
  ]);
  const first = pluginSourceDeclarations(aliases, "b", inputs, observed);
  assert.deepEqual(first.unobserved, ["b", "a"], "duplicate compiler alias");
  assert.equal(visits, inputs.length);
  assert.equal(targets, 0);

  Object.assign(paths, Object.fromEntries(aliases));
  const interests = new Set(["physical", "existing", "lib"]);
  assert.deepEqual(first.watch(interests), ["a", "b", "lib", "present"]);
  interests.add("extra");
  assert.deepEqual(first.watch(interests), [
    "a",
    "b",
    "extra",
    "lib",
    "present",
  ]);
  assert.deepEqual(first.watch(["physical"]), ["a", "b", "present"]);
  assert.equal(targets, 3);

  const next = pluginSourceDeclarations(new Map(), "b", inputs, {
    b: "changed",
  });
  assert.deepEqual(next.unobserved, ["b"]);
  assert.deepEqual(next.watch(["physical", "changed"]), ["b", "physical"]);
}
