import assert from "node:assert/strict";

import {
  ENV_KEY,
  resolveOptionsFromEnv,
  serializeOptions,
} from "../../../../../packages/metro/src/core/options";

/**
 * Verifies a Metro worker reads exactly the options its config process
 * published, and falls back to discovery when the payload is unusable.
 *
 * A worker rebuilds its configuration from one environment variable. A dropped
 * field would lose a caller's override, a falsy check would turn `plugins:
 * false` back into automatic plugins, and a parse failure would crash every
 * worker on its first file.
 *
 * 1. Resolve each payload and compare the whole result, so a field that appears or
 *    disappears fails the row that names it.
 * 2. Serialize with a private run identity, and assert the payload, the untouched
 *    options and the untouched environment.
 *
 * @evidence contracts/testing.md#behavioral-verification The real serializer and resolver run over TTSC_METRO_OPTIONS. Each row compares the complete resolved value, including which optional keys exist.
 * @evidence contracts/testing.md#independent-expectations Every payload and expected value is an authored literal of the documented transport; none comes from the resolver.
 * @evidence contracts/testing.md#distinguishing-cases A full payload contrasts with an absent, empty, malformed and non-object one. Explicit false contrasts with an omitted field, mixed arrays with a bare string, and a private identity with an empty, numeric, null, absent and user-written one.
 * @evidence contracts/testing.md#execution-ownership Unit layer: two in-process functions of packages/metro/src/core/options.ts, with the variable restored after every row.
 */
export function test_options_cross_the_worker_environment(): void {
  const published = process.env[ENV_KEY];
  const resolve = (raw: string | undefined): unknown => {
    if (raw === undefined) delete process.env[ENV_KEY];
    else process.env[ENV_KEY] = raw;
    try {
      return resolveOptionsFromEnv();
    } finally {
      if (published === undefined) delete process.env[ENV_KEY];
      else process.env[ENV_KEY] = published;
    }
  };
  const discovery = {
    compilerOptions: undefined,
    precompile: undefined,
    project: undefined,
    projectRoot: undefined,
    runExternalCode: undefined,
  };
  const defaults = {
    exclude: [],
    include: [],
    ttsc: discovery,
    upstreamTransformer: undefined,
  };
  const ttsc = {
    compilerOptions: { strict: true },
    plugins: [{ transform: "typia/lib/transform" }],
    precompile: ["src/main.ts", "../shared/src/index.ts"],
    project: "tsconfig.json",
    projectRoot: "../compiler-output-root",
    runExternalCode: true,
  };
  const metro = {
    exclude: ["test"],
    include: ["src"],
    upstreamTransformer: "custom-upstream",
  };
  const rows: [name: string, raw: string | undefined, expected: unknown][] = [
    [
      "every option",
      serializeOptions({ ...ttsc, ...metro }),
      { ...metro, ttsc },
    ],
    ["absent payload", undefined, defaults],
    ["empty payload", "", defaults],
    ["malformed JSON", "{ not valid json", defaults],
    ["array payload", "[1,2,3]", defaults],
    ["null payload", "null", defaults],
    ["number payload", "42", defaults],
    ["string payload", '"hello"', defaults],
    ["boolean payload", "true", defaults],
    [
      "explicit false",
      serializeOptions({ plugins: false, runExternalCode: false }),
      {
        ...defaults,
        ttsc: { ...discovery, plugins: false, runExternalCode: false },
      },
    ],
    [
      "arrays with other values and a bare string",
      JSON.stringify({
        exclude: "everything",
        include: ["a", 1, "b", null],
        plugins: false,
        precompile: ["src/a.ts", null, 7, "../shared/b.ts"],
      }),
      {
        ...defaults,
        include: ["a", "b"],
        ttsc: {
          ...discovery,
          plugins: false,
          precompile: ["src/a.ts", "../shared/b.ts"],
        },
      },
    ],
    [
      "precompile as a bare string",
      JSON.stringify({ precompile: "src/a.ts" }),
      { ...defaults, ttsc: { ...discovery, precompile: [] } },
    ],
    [
      "private identity",
      serializeOptions({ project: "tsconfig.json" }, "run-1"),
      {
        ...defaults,
        snapshotRunId: "run-1",
        ttsc: { ...discovery, project: "tsconfig.json" },
      },
    ],
    [
      "private identity over a user-written one",
      serializeOptions({ __snapshotRunId: "user" } as never, "private"),
      { ...defaults, snapshotRunId: "private" },
    ],
    ["empty identity", '{"__snapshotRunId":""}', defaults],
    ["numeric identity", '{"__snapshotRunId":7}', defaults],
    ["null identity", '{"__snapshotRunId":null}', defaults],
    ["no identity", "{}", defaults],
  ];
  for (const [name, raw, expected] of rows)
    assert.deepEqual(resolve(raw), expected, name);

  const user = { project: "tsconfig.json" };
  assert.deepEqual(JSON.parse(serializeOptions(user, "run-1")), {
    __snapshotRunId: "run-1",
    project: "tsconfig.json",
  });
  assert.deepEqual(JSON.parse(serializeOptions(user)), user);
  assert.deepEqual(
    user,
    { project: "tsconfig.json" },
    "options stay unmutated",
  );
  assert.equal(process.env[ENV_KEY], published, "nothing is published");
}
