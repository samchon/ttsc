import assert from "node:assert/strict";
import path from "node:path";

import { RuntimeManifestRegistry } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeManifestRegistry";

/**
 * Verifies that only a child can freeze its input collections in place (#3301).
 *
 * 1. Decode malformed metadata and invalid provenance before a valid build.
 * 2. Check every parsed ownership list and the filtered refusal reasons.
 * 3. Change a caller's registered lists and check the registry's copy.
 *
 * @evidence contracts/testing.md#behavioral-verification The child's decoder consumes an actual JSON parse. The registry separately captures an ordinary registration and exposes its snapshot.
 * @evidence contracts/testing.md#independent-expectations A fresh parse transfers ownership. Reference equality detects replacement of each collection. Frozen values protect the child, while caller writes must succeed and leave registered values unchanged.
 * @evidence contracts/testing.md#distinguishing-cases Malformed metadata yields absence. Missing and relative ownership throw. Empty and shared source lists remain distinct. A special diagnostic key stays an own property. The entry ownership case checks lookups after caller edits.
 * @evidence contracts/testing.md#execution-ownership This ttsc unit covers admission in process. Runtime boundaries own file handoff to a real child.
 */
export function test_inherited_manifest_keeps_its_parsed_owners(): void {
  const decode = RuntimeManifestRegistry.takeInheritedManifest;
  const parse = <T>(value: T): T => JSON.parse(JSON.stringify(value));
  const root = path.resolve("manifest-admission");
  const metadata = {
    projectRoot: root,
    rootDir: root,
    emitDir: root,
    depCacheDir: root,
    systemProjectRoots: [root],
    moduleOptions: { module: "commonjs" },
  };
  const first = path.join(root, "first.js");
  const second = path.join(root, "second.js");
  for (const malformed of [null, "text", [], { ...metadata, outputs: [1] }])
    assert.equal(decode(parse<unknown>(malformed)), null);
  for (const emittedSources of [
    undefined,
    { [first]: ["relative.ts"] },
    { ["__proto__"]: [] },
  ])
    assert.throws(
      () => decode(parse({ ...metadata, emittedSources })),
      /no valid compiler emit provenance/,
    );

  const empty = decode(
    parse({
      projectRoot: root,
      rootDir: root,
      emitDir: root,
      depCacheDir: root,
      emittedSources: {},
      emittedSourceProofFailures: [],
    }),
  );
  assert.ok(empty);
  assert.deepEqual(empty.emittedSources, {});
  assert.equal(Object.hasOwn(empty, "emittedSourceProofFailures"), false);

  const parsed = parse({
    ...metadata,
    outputs: ["first.js", "second.js"],
    emittedSources: {
      [first]: [path.join(root, "a.ts"), path.join(root, "b.ts")],
      [second]: [],
    },
    emittedSourceProofFailures: {
      [second]: "missing source",
      [first]: false,
      ["__proto__"]: "preserved",
    },
  });
  const { outputs, emittedSources, systemProjectRoots, moduleOptions } = parsed;
  const owners = Object.entries(emittedSources);
  const inherited = decode(parsed);
  assert.ok(inherited);
  assert.equal(
    inherited.outputs,
    outputs,
    "inherited manifest copied its output list",
  );
  assert.equal(inherited.emittedSources, emittedSources);
  assert.equal(inherited.systemProjectRoots, systemProjectRoots);
  assert.equal(inherited.moduleOptions, moduleOptions);
  for (const [output, sources] of owners) {
    assert.equal(inherited.emittedSources[output], sources);
    assert.ok(Object.isFrozen(sources));
  }
  assert.deepEqual(inherited.emittedSourceProofFailures, {
    [second]: "missing source",
    ["__proto__"]: "preserved",
  });
  for (const value of [
    inherited,
    inherited.outputs,
    inherited.emittedSources,
    inherited.systemProjectRoots,
    inherited.moduleOptions,
    inherited.emittedSourceProofFailures,
  ])
    assert.ok(Object.isFrozen(value));

  const caller = { ...metadata, outputs: [] as string[], emittedSources: {} };
  RuntimeManifestRegistry.registerManifest(caller);
  const saved = RuntimeManifestRegistry.runtimeManifests().at(-1)!;
  caller.outputs.push("third.js");
  caller.systemProjectRoots.length = 0;
  caller.moduleOptions.module = "esnext";
  assert.deepEqual(saved.outputs, []);
  assert.deepEqual(saved.systemProjectRoots, [root]);
  assert.equal(saved.moduleOptions?.module, "commonjs");
}
