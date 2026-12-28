import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { BuildEdges } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildEdges";
import { transformProjectInMemory } from "../../../../../packages/ttsc/src/compiler/internal/transformProjectInMemory";
import { loadProjectPlugins } from "../../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";

/**
 * Verifies which programs an in-memory transform runs, what each is told, and
 * what the answer still proves about its inputs.
 *
 * Bundlers reuse an answer while its inputs stand. An input that is lost
 * between two stages serves stale code forever, and a stage that runs after a
 * failed check serves code the user's rules refused.
 *
 * 1. Transform with each population of checks and hosts.
 * 2. Fail each stage by its status, by a signal and by a refused start.
 * 3. Join the inputs of a check and a transform that agree, that differ because a
 *    file moved between them, and that the check did not report.
 * 4. Tell the project's identity only to a program that asks for it, and accept a
 *    later proof of an input only while no stage read it without one.
 *
 * @evidence contracts/testing.md#behavioral-verification The production transform runs whole; the plugin load and the programs are supplied and record each request.
 * @evidence contracts/testing.md#independent-expectations The programs of each row follow from the authored plugins. Fingerprints are SHA-256 over bytes this test wrote.
 * @evidence contracts/testing.md#distinguishing-cases No plugin, checks of their own, a check inside the host with and without a transform, an executable host, two of them; passed, failed, killed and unstarted; an input that stands, moves, or is unavailable.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned project; no program starts.
 */
export function test_in_memory_transform_runs_each_stage_once_and_keeps_every_proof(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-transform-"));
  const at = (name: string): string => path.join(root, ...name.split("/"));
  TestProject.writeFiles(root, {
    "hosts/audit": "",
    "hosts/banner": "",
    "hosts/compile": "",
    "hosts/lint": "",
    "hosts/ttsc": "",
    "package.json": '{"name":"app"}',
    "rules.json": "{}",
    "src/a.ts": "export const a = 1;\n",
    "tsconfig.json": '{"files":["src/a.ts"]}',
  });
  const { binary: compiler } = new AuthoredCompiler(root);
  const env = {
    TTSC_CACHE_DIR: undefined,
    TTSC_PLUGIN_CONFIG_DIR: undefined,
    TTSC_TSGO_BINARY: undefined,
    TTSC_TSGO_SOURCE: undefined,
  };
  const plugin = (
    name: string,
    stage: ITtscLoadedNativePlugin["stage"],
    more: Partial<ITtscLoadedNativePlugin> = {},
  ): ITtscLoadedNativePlugin => ({
    binary: at(`hosts/${name}`),
    config: { transform: name },
    kind: "executable",
    name,
    source: name,
    stage,
    ...more,
  });
  const lint = plugin("lint", "check");
  const audit = plugin("audit", "check");
  const compile = plugin("compile", "transform");
  const other = plugin("banner", "transform");
  const banner = plugin("banner", "transform", { kind: "linked" });
  const inside: ITtscLoadedNativePlugin = { ...lint, linkedCheck: true };

  interface IAnswer {
    /** Runs while the program does. */
    during?: () => void;
    /** Members of the envelope, or of the record a check writes. */
    envelope?: object;
    error?: Error;
    signal?: NodeJS.Signals;
    status?: number;
    stderr?: string;
    stdout?: string;
  }
  interface IRequest {
    args: readonly string[];
    env: NodeJS.ProcessEnv;
  }
  let log: string[] = [];
  let requests: IRequest[] = [];
  const texts = { "src/a.ts": "transformed" };
  const transform = (
    plugins: ITtscLoadedNativePlugin[],
    answers: Record<string, IAnswer> = {},
    options: Partial<Parameters<typeof transformProjectInMemory>[0]> = {},
    load: Partial<ReturnType<typeof loadProjectPlugins>> = {},
  ) => {
    log = [];
    requests = [];
    const edges: BuildEdges = {
      compiler: (request) => {
        assert.equal(request.cacheBaseDir, root);
        return at("hosts/ttsc");
      },
      node: () => process.execPath,
      plugins: function* (request) {
        const bare = loadProjectPlugins({ ...request, entries: false });
        return {
          ...bare,
          ...load,
          hostInputHashes: { ...bare.hostInputHashes, ...load.hostInputHashes },
          hostInputRealpaths: {
            ...bare.hostInputRealpaths,
            ...load.hostInputRealpaths,
          },
          hostInputs: [...bare.hostInputs, ...(load.hostInputs ?? [])],
          nativePlugins: plugins,
        };
      },
      spawn: (program, args, spawned) => {
        const name = `${path.basename(program)} ${args[0]}`;
        log.push(name);
        requests.push({ args, env: spawned!.env! });
        assert.equal(spawned!.cwd, root, name);
        const answer = answers[name] ?? {};
        answer.during?.();
        const record = "--check-observations-json=";
        const file = args
          .find((arg) => arg.startsWith(record))
          ?.slice(record.length);
        if (file !== undefined)
          fs.writeFileSync(file, JSON.stringify(answer.envelope));
        const ended = answer.error === undefined && answer.signal === undefined;
        return {
          ...(answer.error === undefined ? {} : { error: answer.error }),
          output: [],
          pid: 7,
          signal: answer.signal ?? null,
          status: ended ? (answer.status ?? 0) : null,
          stderr: answer.stderr ?? "",
          stdout:
            answer.stdout ??
            (args[0] === "check"
              ? ""
              : JSON.stringify({ typescript: texts, ...answer.envelope })),
        };
      },
    };
    return transformProjectInMemory(
      { cwd: root, env, tsconfig: at("tsconfig.json"), ...options },
      undefined,
      edges,
    );
  };
  const option = (request: IRequest, name: string): string | undefined =>
    request.args.find((arg) => arg.startsWith(name))?.slice(name.length);
  const names = (json: string | undefined): string[] =>
    (JSON.parse(json ?? "[]") as { name: string }[]).map(({ name }) => name);

  const ledger = new TestFailureLedger();

  // 1. The programs, and the plugins each host runs.
  for (const [name, plugins, programs, listed, linked] of [
    ["no plugin", [], ["ttsc api-transform"], [], []],
    ["a check", [lint], ["lint check", "ttsc api-transform"], [], []],
    [
      "checks before the transform",
      [lint, audit, compile],
      ["lint check", "audit check", "compile transform"],
      ["compile"],
      [],
    ],
    [
      "a check inside the shared host",
      [inside, banner],
      ["banner transform"],
      ["banner", "lint"],
      ["banner", "lint"],
    ],
    [
      "nothing but such a check",
      [inside],
      ["lint transform"],
      ["lint"],
      ["lint"],
    ],
    [
      "an executable host leaves the check to its own binary",
      [inside, banner, compile],
      ["lint check", "compile transform"],
      ["banner", "compile"],
      ["banner"],
    ],
  ] as [string, ITtscLoadedNativePlugin[], string[], string[], string[]][])
    ledger.row(name, () => {
      const answer = transform(plugins);
      assert.deepEqual(log, programs);
      assert.equal(answer.result.status, 0);
      assert.deepEqual(answer.typescript, texts);
      const last = requests.at(-1)!;
      assert.deepEqual(names(option(last, "--plugins-json=")), listed);
      assert.deepEqual(names(last.env.TTSC_LINKED_PLUGINS_JSON), linked);
      // The host returns the authored text only when nothing transforms it.
      assert.equal(
        last.args.includes("--source-only"),
        plugins.length === 1 && plugins[0] === inside,
      );
      assert.equal(
        last.env.TTSC_LINKED_CHECK_DIAGNOSTICS,
        programs.includes("lint check") || !plugins.includes(inside)
          ? undefined
          : "transform",
      );
      for (const [index, { env: told }] of requests.entries()) {
        assert.equal(told.TTSC_BATCH, "1");
        if (log[index] !== "ttsc api-transform") {
          assert.equal(told.TTSC_NODE_BINARY, process.execPath);
          assert.equal(told.TTSC_TSGO_BINARY, compiler);
          assert.equal(told.TTSC_PLUGIN_CONFIG_DIR, undefined);
        }
        // Every stage reads one view of the sources. Nobody reads after the last.
        const view = told.TTSC_COMPILATION_SNAPSHOT!;
        assert.equal(view, requests[0]!.env.TTSC_COMPILATION_SNAPSHOT);
        assert.equal(fs.existsSync(path.dirname(view)), false);
        assert.equal(
          told.TTSC_COMPILATION_SNAPSHOT_PUBLISH,
          index === requests.length - 1 ? "0" : undefined,
        );
      }
    });
  transform([lint, compile], {}, { pluginConfigDir: at("src") });
  for (const { env: told } of requests)
    assert.equal(told.TTSC_PLUGIN_CONFIG_DIR, at("src"));
  assert.throws(
    () => transform([lint, compile, other]),
    /multiple transform native backends/,
  );
  assert.deepEqual(log, ["lint check"], "no host may drop the other's work");

  // 2. Every stage that fails.
  const typeError =
    "src/a.ts(1,14): error TS2322: Type 'string' is not assignable to type 'number'.\n";
  for (const [name, plugins, answers, programs, status, output] of [
    [
      "a failed check ends the transform",
      [lint, audit, compile],
      { "lint check": { status: 3, stderr: typeError } },
      ["lint check"],
      3,
      {},
    ],
    [
      "so does the second",
      [lint, audit],
      { "audit check": { status: 4, stderr: typeError } },
      ["lint check", "audit check"],
      4,
      {},
    ],
    [
      "a killed check",
      [lint],
      { "lint check": { signal: "SIGKILL", stderr: typeError } },
      ["lint check"],
      1,
      {},
    ],
    [
      "a failed host keeps its texts",
      [compile],
      {
        "compile transform": {
          envelope: { diagnostics: [{ category: "error", code: 2322 }] },
          status: 2,
        },
      },
      ["compile transform"],
      2,
      texts,
    ],
    [
      "a killed host that had answered",
      [],
      {
        "ttsc api-transform": {
          envelope: { diagnostics: [{ category: "error", code: 2322 }] },
          signal: "SIGKILL",
        },
      },
      ["ttsc api-transform"],
      1,
      texts,
    ],
  ] as [
    string,
    ITtscLoadedNativePlugin[],
    Record<string, IAnswer>,
    string[],
    number,
    Record<string, string>,
  ][])
    ledger.row(name, () => {
      const answer = transform(plugins, answers);
      assert.deepEqual(log, programs);
      assert.equal(answer.result.status, status);
      assert.deepEqual(answer.typescript, output);
      assert.deepEqual(
        answer.result.diagnostics.map(({ code }) => code),
        [2322],
      );
    });
  for (const [program, plugins, answer, message] of [
    [
      "lint check",
      [lint],
      { error: new Error("ENOENT") },
      /check: failed to spawn .*lint: ENOENT/,
    ],
    [
      "compile transform",
      [compile],
      { error: new Error("ENOENT") },
      /transform: failed to spawn .*compile: ENOENT/,
    ],
    [
      "ttsc api-transform",
      [],
      { error: new Error("ENOENT") },
      /failed to spawn native compiler host .*ttsc: ENOENT/,
    ],
    [
      "compile transform",
      [compile],
      { status: 2, stderr: "panic", stdout: "" },
      /^Error: panic$/,
    ],
  ] as [string, ITtscLoadedNativePlugin[], IAnswer, RegExp][])
    ledger.row(`${program} ends in ${message}`, () => {
      assert.throws(() => transform(plugins, { [program]: answer }), message);
      const view = requests[0]!.env.TTSC_COMPILATION_SNAPSHOT!;
      assert.equal(fs.existsSync(path.dirname(view)), false);
    });

  // 3. The inputs of both stages.
  const digest = (text: string): string =>
    crypto.createHash("sha256").update(text).digest("hex");
  const rules = at("rules.json");
  const reads: ITtscLoadedNativePlugin = {
    ...lint,
    capabilities: { checkObservations: true },
  };
  const graph = {
    compilationSnapshot: "one view",
    configs: [],
    edges: { "src/a.ts": [] },
    globals: [],
    inputHashes: { "src/a.ts": digest("export const a = 1;\n") },
  };
  const proven = {
    environmentInputs: { MODE: "check" },
    graph,
    hostInputHashes: { [rules]: digest("{}") },
    hostInputRealpaths: { [rules]: rules },
    hostInputs: [rules],
  };
  const join = (checks: ITtscLoadedNativePlugin[], during?: () => void) =>
    transform([...checks, compile], {
      "compile transform": {
        during,
        envelope: {
          environmentInputs: { TARGET: null },
          graph,
          hostInputProofFailures: { [rules]: "observation-unavailable" },
        },
      },
      "lint check": { envelope: proven },
    });
  const stands = join([reads]);
  assert.deepEqual(
    { ...stands.environmentInputs },
    { MODE: "check", TARGET: null },
  );
  assert.equal(stands.graph?.compilationSnapshot, "one view");
  assert.ok(stands.hostInputs!.includes(rules));
  assert.equal(stands.hostInputHashes![rules], digest("{}"));
  assert.equal(stands.hostInputRealpaths![rules], rules);
  assert.deepEqual(Object.keys(stands.hostInputProofFailures ?? {}), [rules]);
  assert.equal(stands.observationsComplete, undefined);

  const moves = join([reads], () => fs.writeFileSync(rules, '{"strict":1}'));
  assert.ok(moves.hostInputs!.includes(rules), "it is an input still");
  assert.equal(moves.hostInputHashes![rules], undefined);
  assert.equal(moves.hostInputProofFailures, undefined, "nothing excuses it");

  // A check that reports no input leaves the view of its sources unproved.
  const silent = join([lint]);
  assert.equal(silent.graph?.compilationSnapshot, undefined);
  assert.deepEqual({ ...silent.environmentInputs }, { TARGET: null });
  // So does one of two, whichever comes first.
  for (const checks of [
    [reads, audit],
    [audit, reads],
  ]) {
    const partial = join(checks);
    assert.deepEqual(log, [
      ...checks.map(({ name }) => `${name} check`),
      "compile transform",
    ]);
    assert.deepEqual(partial.graph?.inputHashes, graph.inputHashes);
    assert.equal(partial.graph?.compilationSnapshot, undefined);
  }
  assert.equal(
    transform([lint], { "lint check": { status: 3 } }).observationsComplete,
    false,
  );

  // One plugin that does not declare its reads may have read any variable.
  const declares = (
    host: ITtscLoadedNativePlugin,
  ): ITtscLoadedNativePlugin => ({
    ...host,
    capabilities: { environmentInputs: true },
  });
  for (const [plugins, undeclared] of [
    [[], undefined],
    [[declares(lint), declares(compile)], undefined],
    [[declares(lint), compile], true],
    [[lint, declares(compile)], true],
  ] as [ITtscLoadedNativePlugin[], true | undefined][])
    assert.equal(transform(plugins).environmentReadsUndeclared, undeclared);

  // What the load read alone keeps its members' digest, until a host names it.
  const manifest = at("package.json");
  const load = {
    discoveryManifestProjections: { [manifest]: "its members" },
    hostInputHashes: { [manifest]: digest('{"name":"app"}') },
    hostInputRealpaths: { [manifest]: manifest },
    hostInputs: [manifest],
    pluginSources: { [at("hosts")]: "their state" },
  };
  for (const plugins of [[], [compile]]) {
    const program = plugins.length ? "compile transform" : "ttsc api-transform";
    ledger.row(`a manifest of the load, ${program}`, () => {
      const alone = transform(plugins, {}, {}, load);
      assert.deepEqual(
        alone.discoveryManifestProjections,
        load.discoveryManifestProjections,
      );
      assert.deepEqual(
        alone.pluginSources,
        plugins.length ? load.pluginSources : undefined,
      );
      const named = transform(
        plugins,
        {
          [program]: {
            envelope: {
              hostInputHashes: load.hostInputHashes,
              hostInputRealpaths: load.hostInputRealpaths,
              hostInputs: load.hostInputs,
            },
          },
        },
        {},
        load,
      );
      assert.equal(named.discoveryManifestProjections, undefined);
      assert.equal(
        named.hostInputHashes![manifest],
        load.hostInputHashes[manifest],
      );
    });
  }

  // 4.
  transform(
    [{ ...lint, capabilities: { projectContextArgs: true } }, compile],
    {},
    { pluginConfigDir: at("src") },
  );
  const [asks, silentOne] = requests.map((request) =>
    option(request, "--project-context-json="),
  );
  assert.equal(JSON.parse(asks!).pluginConfigOrigin, at("src"));
  assert.equal(silentOne, undefined);

  const proof = {
    hostInputHashes: { [rules]: digest(fs.readFileSync(rules, "utf8")) },
    hostInputRealpaths: { [rules]: rules },
    hostInputs: [rules],
  };
  const unread = { hostInputHashes: {}, hostInputRealpaths: {} };
  for (const [name, declared, expected] of [
    ["the check did not read it", [], proof.hostInputHashes[rules]],
    ["the check read it without a proof", [rules], undefined],
  ] as const)
    ledger.row(`an input the load left to a later stage: ${name}`, () => {
      const answer = transform(
        [reads, compile],
        {
          "compile transform": { envelope: proof },
          "lint check": { envelope: { ...unread, hostInputs: declared } },
        },
        {},
        { deferredHostInputs: [rules], hostInputs: [rules] },
      );
      assert.ok(answer.hostInputs!.includes(rules));
      assert.equal(answer.hostInputHashes![rules], expected);
    });
  ledger.throwIfFailed("In-memory transforms ran or answered wrongly");
}
