import assert from "node:assert/strict";
import path from "node:path";

import { TtscCompiler } from "../../../../../packages/ttsc/src/TtscCompiler";
import type { ITtscCompilerContext } from "../../../../../packages/ttsc/src/structures/ITtscCompilerContext";
import type { ITtscCompilerTransformation } from "../../../../../packages/ttsc/src/structures/ITtscCompilerTransformation";
import type { TtscCompilerTransformRequest } from "../../../../../packages/ttsc/src/structures/TtscCompilerTransformRequest";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

type Lanes = NonNullable<ConstructorParameters<typeof TtscCompiler>[1]>;

/**
 * Verifies that a compiler gives each operation the context it was built with,
 * returns every end of an operation in its documented form, and joins a
 * resident answer to exactly the result the caller named.
 *
 * An embedder keeps one instance for many calls. A context that follows the
 * caller's object, a path taken from another folder or an answer joined to
 * another result compiles the wrong project without an error
 * (samchon/ttsc#2350).
 *
 * 1. Run the four operations under each way to name the project and its cache.
 * 2. Change the caller's object after construction, and an operation's context
 *    while it runs. Refuse a plugin entry that holds itself, since no copy of
 *    it can be kept.
 * 3. End each operation with a success, a failure and an exception.
 * 4. Answer transformAsync whole, by a difference, and by a difference from an
 *    answer nobody holds.
 *
 * @evidence contracts/testing.md#behavioral-verification The public methods run; the supplied operations record the context and request they receive.
 * @evidence contracts/testing.md#independent-expectations Each path is written beside the options that name it, and the joined answer is written whole, apart from the difference.
 * @evidence contracts/testing.md#distinguishing-cases Relative, absolute and omitted paths; a cache named by the option, the environment, both and neither; the option's compiler against the environment's; a named result, an adopted name and neither; failed answers that carry a name.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned folder; no worker or program starts.
 */
export async function test_ttsccompiler_hands_each_operation_its_own_context_and_joins_named_answers(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-compiler-"));
  const at = (name: string): string => path.join(root, ...name.split("/"));
  TestProject.writeFiles(root, {
    "app/config/tsconfig.json": "{}",
    "app/tsconfig.json": "{}",
    "empty/readme.md": "",
  });
  const passed = { diagnostics: [], status: 0, stderr: "", stdout: "" };

  type Load = NonNullable<Lanes["load"]>;
  let loads: Parameters<Load>[0][] = [];
  let contexts: ITtscCompilerContext[] = [];
  const load: Load = Object.assign(
    (request: Parameters<Load>[0]) => {
      loads.push(request);
      return { nativePlugins: [{ binary: "/one" }, { binary: "/two" }] };
    },
    { steps: () => assert.fail("prepare loads in one step") },
  ) as never;
  const lanes: Lanes = {
    compile: (context) => {
      contexts.push(context);
      return { output: { "a.js": "built" }, result: passed };
    },
    load,
    transform: (context) => {
      contexts.push(context);
      return { result: passed, typescript: { "a.ts": "text" } };
    },
    transformAsync: async (context) => {
      contexts.push(context);
      return { result: passed, typescript: { "a.ts": "text" } };
    },
  };
  /** Run all four, and return what the loader and the three others received. */
  const run = async (compiler: TtscCompiler) => {
    loads = [];
    contexts = [];
    assert.deepEqual(compiler.prepare(), ["/one", "/two"]);
    assert.deepEqual(compiler.compile(), {
      output: { "a.js": "built" },
      type: "success",
    });
    for (const answer of [
      compiler.transform(),
      await compiler.transformAsync(),
    ])
      assert.deepEqual(answer, {
        type: "success",
        typescript: { "a.ts": "text" },
      });
    assert.equal(loads.length, 1);
    assert.equal(contexts.length, 3);
    return { contexts, load: loads[0]! };
  };

  // 1. Where the project, its config and its cache are.
  const ledger = new TestFailureLedger();
  for (const [name, options, project, cache, loaded] of [
    [
      "only a folder",
      { cwd: at("app") },
      ["app", "app/tsconfig.json"],
      undefined,
      undefined,
    ],
    [
      "relative paths",
      { cacheDir: "cache", cwd: at("app"), tsconfig: "config/tsconfig.json" },
      ["app/config", "app/config/tsconfig.json"],
      "app/cache",
      "app/cache",
    ],
    [
      "a relative project root",
      { cwd: at("app"), projectRoot: ".." },
      [".", "app/tsconfig.json"],
      undefined,
      undefined,
    ],
    [
      "absolute paths",
      {
        cacheDir: at("elsewhere"),
        cwd: at("app"),
        projectRoot: at("app/config"),
        tsconfig: at("app/tsconfig.json"),
      },
      ["app/config", "app/tsconfig.json"],
      "elsewhere",
      "elsewhere",
    ],
    [
      "a cache of the environment",
      { cwd: at("app"), env: { TTSC_CACHE_DIR: at("from-env") } },
      ["app", "app/tsconfig.json"],
      undefined,
      "from-env",
    ],
    [
      "both caches",
      {
        cacheDir: "cache",
        cwd: at("app"),
        env: { TTSC_CACHE_DIR: at("from-env") },
      },
      ["app", "app/tsconfig.json"],
      "app/cache",
      "app/cache",
    ],
  ] as [
    string,
    ITtscCompilerContext,
    [string, string],
    string | undefined,
    string | undefined,
  ][])
    await ledger.rowAsync(name, async () => {
      const place = (file: string | undefined): string | undefined =>
        file === undefined ? undefined : at(file);
      const received = await run(new TtscCompiler(options, lanes));
      assert.deepEqual(
        [
          received.load.cwd,
          received.load.projectRoot,
          received.load.tsconfig,
          received.load.cacheDir,
          received.load.pluginConfigDir,
          received.load.entries,
        ],
        [
          at("app"),
          at(project[0]),
          at(project[1]),
          place(loaded),
          undefined,
          undefined,
        ],
      );
      for (const context of received.contexts)
        assert.deepEqual(context, {
          env: undefined,
          plugins: undefined,
          ...options,
          cacheDir: place(cache),
        });
    });
  ledger.throwIfFailed("an operation had the wrong context");
  new TtscCompiler({ cacheDir: "cache" }, lanes).compile();
  assert.equal(
    contexts.at(-1)!.cacheDir,
    path.join(process.cwd(), "cache"),
    "a compiler without a folder works in the process's own",
  );

  // 2. One instance keeps the options it was given.
  const entry = { depth: 1, transform: "probe" };
  const given: ITtscCompilerContext = {
    binary: at("bin/tsc"),
    cwd: at("app"),
    env: {
      TTSC_BINARY: at("bin/ttsc"),
      TTSC_PROBE: "given",
      TTSC_TSGO_BINARY: at("bin/other"),
    },
    pluginConfigDir: at("plugins"),
    plugins: [entry],
  };
  const kept = new TtscCompiler(given, lanes);
  entry.depth = 2;
  entry.transform = "changed";
  given.env!.TTSC_PROBE = "changed";
  given.cwd = at("empty");
  given.binary = given.pluginConfigDir = at("changed");
  given.plugins = false;
  for (let round = 0; round < 2; round++) {
    const received = await run(kept);
    assert.equal(received.load.binary, at("bin/ttsc"));
    assert.equal(received.load.pluginConfigDir, at("plugins"));
    assert.equal(
      JSON.stringify(received.load.entries),
      '[{"depth":1,"transform":"probe"}]',
    );
    const { env } = received.load;
    assert.equal(env!.TTSC_PROBE, "given");
    assert.equal(env!.PATH, process.env.PATH);
    assert.equal(env!.TTSC_TSGO_BINARY, at("bin/tsc"), "the option wins");
    for (const context of received.contexts) {
      assert.equal(context.cwd, at("app"));
      assert.equal(context.binary, at("bin/tsc"));
      assert.equal(context.pluginConfigDir, at("plugins"));
      assert.equal(context.env!.TTSC_PROBE, "given");
      const [plugin] = context.plugins as { transform?: string }[];
      assert.equal(plugin!.transform, "probe");
      assert.equal(JSON.stringify(plugin), '{"depth":1,"transform":"probe"}');
      // What one operation does to its context stays in that operation.
      context.env!.TTSC_PROBE = "spoiled";
      plugin!.transform = "spoiled";
    }
  }
  ledger.row("a plugin entry that holds itself", () => {
    const cycle: Record<string, unknown> = { transform: "probe" };
    cycle.self = cycle;
    assert.throws(
      () => new TtscCompiler({ plugins: [cycle] }, lanes),
      TypeError,
    );
  });

  // 3. Each end of an operation.
  const failing = (ended: () => never): TtscCompiler =>
    new TtscCompiler(
      { cwd: at("app") },
      {
        compile: ended,
        load: ended as never,
        transform: ended,
        transformAsync: async () => ended(),
      },
    );
  for (const [message, kind] of [
    ['ttsc: plugin "probe" has no source', "plugin"],
    ["ttsc: failed to spawn native compiler host", "host"],
    ["out of memory", "unknown"],
  ] as const)
    await ledger.rowAsync(message, async () => {
      const compiler = failing(() => {
        throw new Error(message);
      });
      assert.throws(() => compiler.prepare(), { message });
      for (const result of [
        compiler.compile(),
        compiler.transform(),
        await compiler.transformAsync(),
      ]) {
        assert.ok(result.type === "exception");
        assert.equal(result.kind, kind);
        assert.equal((result.error as Error).message, message);
      }
    });
  ledger.throwIfFailed("an operation ended in the wrong form");
  assert.throws(
    () =>
      new TtscCompiler(
        { cwd: at("app"), tsconfig: "no.json" },
        lanes,
      ).prepare(),
    /no\.json/,
  );
  const refused = { ...passed, status: 2, stderr: "why" };
  const refusing = new TtscCompiler(
    { cwd: at("app") },
    {
      compile: () => ({ output: { "a.js": "partial" }, result: refused }),
      transform: () => ({ result: refused, typescript: {} }),
      transformAsync: async () => ({
        generation: "named",
        result: refused,
        typescript: {},
      }),
    },
  );
  const diagnostics = [
    {
      category: "error",
      code: "TTSC_PROCESS",
      file: null,
      messageText: "why",
    },
  ];
  assert.deepEqual(refusing.compile(), {
    diagnostics,
    output: { "a.js": "partial" },
    type: "failure",
  });
  const failed = await refusing.transformAsync();
  for (const result of [refusing.transform(), failed])
    assert.deepEqual(result, { diagnostics, type: "failure", typescript: {} });
  assert.equal(
    TtscCompiler.transformGeneration(failed),
    undefined,
    "no difference may be taken from a failed answer",
  );

  // 4. A difference joins to the result the caller names.
  type Answer = Awaited<ReturnType<NonNullable<Lanes["transformAsync"]>>>;
  const requests: unknown[] = [];
  const ask = async (
    answer: Partial<Answer>,
    reuse?: TtscCompilerTransformRequest,
  ): Promise<ITtscCompilerTransformation> =>
    // Any compiler can go on from a result another one returned.
    new TtscCompiler(
      { cwd: at("app") },
      {
        transformAsync: async (_context, request) => {
          requests.push(request);
          return { result: passed, typescript: {}, ...answer };
        },
      },
    ).transformAsync(reuse);
  const first = await ask({
    dependencies: { "a.ts": ["b.ts"] },
    generation: "g1",
    graph: { contentMapperInputs: ["m.json"], edges: {} } as never,
    typescript: { "a.ts": "a1", "b.ts": "b1" },
  });
  assert.ok(first.type === "success");
  assert.equal(TtscCompiler.transformGeneration(first), "g1");
  assert.equal("generation" in first, false);
  assert.deepEqual(first.dependencies, {
    "a.ts": ["b.ts", "m.json"],
    "b.ts": ["m.json"],
  });
  const lease = {};
  const second = await ask(
    { delta: { base: "g1" }, generation: "g2", typescript: { "b.ts": "b2" } },
    {
      changed: ["b.ts"],
      complete: true,
      invalidate: false,
      lease,
      previous: first,
      programGeneration: "a name the held one replaces",
    },
  );
  // The host took the difference over its own dependencies, without the inputs
  // that the first result added to them.
  assert.deepEqual(second, {
    dependencies: { "a.ts": ["b.ts"] },
    type: "success",
    typescript: { "a.ts": "a1", "b.ts": "b2" },
  });
  const third = await ask(
    { delta: { base: "g2" }, typescript: { "c.ts": "c3" } },
    { previous: second },
  );
  assert.ok(third.type === "success");
  assert.deepEqual(third.typescript, {
    "a.ts": "a1",
    "b.ts": "b2",
    "c.ts": "c3",
  });
  assert.equal(TtscCompiler.transformGeneration(third), undefined);
  const adopted = structuredClone(first);
  await ask({}, { previous: adopted, programGeneration: "g1" });
  const orphan = await ask({ delta: { base: "g1" } }, { previous: adopted });
  assert.ok(orphan.type === "exception");
  assert.equal(orphan.kind, "host");
  const stale = await ask({ delta: { base: "g1" } }, { previous: second });
  assert.equal(stale.type, "exception", "a difference from an older answer");
  // A caller can hold the host before it holds a result.
  await ask({}, { lease });
  assert.deepEqual(requests, [
    undefined,
    {
      changed: ["b.ts"],
      complete: true,
      generation: "g1",
      invalidate: false,
      lease,
    },
    { generation: "g2" },
    { programGeneration: "g1" },
    {},
    { generation: "g2" },
    { lease },
  ]);
  assert.equal((requests[1] as { lease: object }).lease, lease);
}
