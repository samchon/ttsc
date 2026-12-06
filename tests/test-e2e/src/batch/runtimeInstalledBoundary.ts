import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { E2eProcessTrace } from "../../../utils/src/E2eProcessTrace";
import { isOrdinarilyClosedReadonlyLauncher } from "../../../utils/src/isOrdinarilyClosedReadonlyLauncher";
import { readE2eTraceMeasurements } from "../internal/readE2eTraceMeasurements";
import { runtimeTraceDirectory } from "./runtimeTraceDirectory";

/**
 * Verifies installed ttsx transfers completed output and hooks to real Node
 * hosts.
 *
 * 1. Author one consumer with CommonJS and ESM entries and typed preloads.
 * 2. Run two independent CLI requests against one initially empty cache.
 * 3. Load both module formats with the installed public register preload.
 * 4. Verify native output, host identity, compiler attempts and source isolation.
 *
 * @evidence contracts/testing.md#behavioral-verification Installed Node hosts execute enum output, run preloads in order, forward arguments, load a typed descendant and expose a mapped stack. Both registered formats load real Node builtins. The CJS entry keeps its main identity and shared require cache under an import preload. Product process attempts distinguish a warm hit from another native emit.
 * @evidence contracts/testing.md#independent-expectations Authored values, argv, physical source coordinates and the authored stack line define the expected output. A warm hit launches no compiler emit or project query and opens no stream of the producer executable selected by the cold run.
 * @evidence contracts/testing.md#distinguishing-cases The warm process changes argv and unread environment values while reusing the cold project and cache. CJS and ESM registration use Node's import preload. Missing bare, extensionless-relative and explicit-relative specifiers each preserve the native ESM failure code.
 * @evidence contracts/testing.md#execution-ownership The installed compatibility runner awaits this named case against its prepared SDK and required runtime cells. Portable input-movement and cache-admission distinctions belong to the unit population.
 * @evidence contracts/e2e.md#necessary-boundary Bare package registration, inherited runtime hooks, Node's native resolution and map consumption, and cache reuse across process exits cannot be observed by direct calls to the source operations.
 * @evidence contracts/e2e.md#shared-execution All four installed launches share one SDK, authored fixture and cache. Two CLI processes are required for cross-process reuse, and the two public register processes exercise independent CJS and ESM startup.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Each invocation has a separate trace directory. CI retains those traces outside the consumer. Cold starts in a new fixture cache, warm uses the same project and same cache, and registration starts only after that pair. Synchronous children settle before cleanup. An indeterminate launch preserves its fixture for the installation owner.
 * @evidence contracts/e2e.md#preserved-coverage The review record in migration/1981-runtime.md identifies the exact boundary witnesses and direct operation owners. The named runtime boundaries in `runtimeBoundaries` and `runtime.workspace-corpus` execute the wider source-ownership, concurrency, invalidation and failure distinctions.
 */
export function runtimeInstalledBoundary(workspace: {
  root: string;
  installedTtsx: string;
  retain?: (reason: string) => void;
}): void {
  const owner = fs.realpathSync.native(
    fs.mkdtempSync(path.join(workspace.root, "installed-runtime-")),
  );
  const root = path.join(owner, "consumer");
  let unresolved = false;
  let completed = false;
  try {
    fs.mkdirSync(root);
    const register = createRequire(path.join(root, "package.json")).resolve(
      "ttsc/register",
    );
    assert.equal(
      fs.realpathSync.native(register),
      fs.realpathSync.native(
        path.resolve(path.dirname(workspace.installedTtsx), "../register.js"),
      ),
      "the fixture must resolve register from the candidate SDK",
    );

    const source = path.join(root, "src");
    fs.mkdirSync(source);
    const files = {
      "package.json": JSON.stringify({
        name: "installed-runtime-boundary",
        private: true,
      }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          strict: true,
          types: [],
          noEmit: true,
          inlineSourceMap: true,
        },
        include: ["src"],
      }),
      "before.cjs": 'globalThis.fixtureOrder.push("javascript-preload");\n',
      "after.cjs": 'throw Error("a program argument became a preload");\n',
      "register-preload.mjs": [
        'import { preload } from "./src/register-preload.mts";',
        "globalThis.registerPreload = preload;",
      ].join("\n"),
      "src/before.cts": [
        "enum Preload { Name = 'typed-preload' }",
        "(globalThis as Record<string, unknown>).fixtureOrder = [Preload.Name];",
      ].join("\n"),
      "src/worker.cts": [
        "enum Worker { Value = 17 }",
        "console.log(Worker.Value);",
      ].join("\n"),
      "src/main.cts": [
        "declare const require: any, module: unknown, process: any, __filename: string;",
        "enum Value { Answer = 42 }",
        'const worker = require("node:child_process").spawnSync(process.execPath, ["src/worker.cts"], { encoding: "utf8" });',
        'if (worker.status !== 0) throw Error(worker.stderr || "worker did not complete");',
        "let frame = ''; try { throw Error('source-coordinate'); } catch (error) { frame = (error as Error).stack!.split('\\n')[1]!; }",
        "console.log(JSON.stringify({value: Value.Answer, worker: Number(worker.stdout.trim()), order: (globalThis as Record<string, unknown>).fixtureOrder, tail: process.argv.slice(2), cwd: process.cwd(), file: __filename, main: require.main === module, frame}));",
      ].join("\n"),
      "src/register.cts": [
        "declare const require: any, module: unknown, __filename: string;",
        "enum Value { Kind = 'commonjs' }",
        'const database = new (require("node:sqlite").DatabaseSync)(":memory:"); database.close();',
        'const builtins = ["node:test", "node:test/reporters", "node:sea"].map((specifier) => require(specifier));',
        'console.log(JSON.stringify({kind: Value.Kind, main: require.main === module, cache: typeof require.cache, shared: require.cache === require("node:module").createRequire(__filename).cache, dependency: require("./register-dependency.cjs").value, prefix: builtins.every((item) => item !== undefined && item !== null), cryptoLength: require("node:crypto").randomUUID().length}));',
      ].join("\n"),
      "src/register-dependency.cts": 'export const value = "dependency";\n',
      "src/node-sqlite.d.ts":
        'declare module "node:sqlite" { export class DatabaseSync { constructor(location: string); close(): void; } }\n',
      "src/register-preload.mts": [
        "enum Preload { Value = 'import-preload' }",
        "export const preload = Preload.Value;",
      ].join("\n"),
      "src/register.mts": [
        'import { DatabaseSync } from "node:sqlite";',
        "enum Value { Kind = 'esm' }",
        'const database = new DatabaseSync(":memory:"); database.close();',
        "const missing: Record<string, string> = {};",
        'for (const target of ["ttsc-boundary-absent-package", "./absent", "./absent.mjs"]) {',
        "  try { await import(target); } catch (error) { missing[target] = (error as { code: string }).code; }",
        "}",
        'console.log(JSON.stringify({kind: Value.Kind, sqlite: "esm-sqlite-ok", preload: (globalThis as Record<string, unknown>).registerPreload, url: import.meta.url, missing}));',
      ].join("\n"),
    };
    for (const [name, text] of Object.entries(files))
      fs.writeFileSync(path.join(root, name), text);

    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const name of Object.keys(env))
      if (
        /^(?:NODE_OPTIONS$|NODE_PATH$|TTSC_(?:BINARY|TSGO_BINARY|CACHE_DIR)$|TTSX_(?:RUNTIME_|DISABLE_CACHE$))/i.test(
          name,
        )
      )
        delete env[name];
    const cache = path.join(owner, "cache");
    env.TTSC_CACHE_DIR = cache;

    const launch = (
      name: string,
      args: string[],
      extraEnv?: NodeJS.ProcessEnv,
    ) => {
      const trace = runtimeTraceDirectory(owner, `runtime-installed-${name}`);
      const result = E2eProcessTrace.spawnSync(process.execPath, args, {
        cwd: root,
        env: { ...env, ...extraEnv, TTSC_E2E_TRACE: trace },
        encoding: "utf8",
        windowsHide: true,
      });
      if (!isOrdinarilyClosedReadonlyLauncher(result)) {
        unresolved = true;
        workspace.retain?.(`installed ${name} process ownership unresolved`);
        throw new Error(`Installed ${name} did not settle in ${root}`, {
          cause: result.error ?? result.signal,
        });
      }
      assert.equal(
        result.status,
        0,
        `${name}: ${result.stdout}${result.stderr}`,
      );
      const measurements = readE2eTraceMeasurements(trace, [result.pid]);
      assert.deepEqual(measurements.integrityProblems, []);
      assert.deepEqual(measurements.incompleteProcessInvocations, []);
      const emits: string[][] = [];
      const queries: string[][] = [];
      for (const { observation } of measurements.processObservations) {
        if (observation.event !== "process-attempt" || !("argv" in observation))
          continue;
        const args: unknown = observation.argv;
        assert.ok(Array.isArray(args));
        if (args.includes("--showConfig") || args.includes("--listFilesOnly"))
          queries.push(args);
        else if (
          args.some(
            (option: string) =>
              option === "--listEmittedFiles" ||
              option === "--emit-provenance-json" ||
              option.startsWith("--emit-provenance-json="),
          )
        )
          emits.push(args);
      }
      const observations = measurements.writerObservations.map(
        ({ observation }) => observation,
      );
      const decisions = observations
        .filter(
          (event) =>
            event.writerPid === result.pid &&
            event.event === "capability-resolution" &&
            event.data?.phase === "runtime-build-cache",
        )
        .map((event) => event.data);
      const executableStreams = observations.flatMap(({ data, event }) =>
        event === "capability-resolution" &&
        data?.phase === "runtime-executable-identity-opened" &&
        typeof data.physicalPath === "string"
          ? [data.physicalPath]
          : [],
      );
      return {
        payload: JSON.parse(result.stdout.trim()),
        emits,
        queries,
        decisions,
        executableStreams,
        observedChildStarts: measurements.processStarts,
      };
    };

    const cliArgs = [
      workspace.installedTtsx,
      "--no-plugins",
      "--require=./src/before.cts",
      "-r",
      "./before.cjs",
      "src/main.cts",
      "--",
      "-r",
      "./after.cjs",
    ];
    const cold = launch("cold", [...cliArgs, "cold"]);
    const warm = launch("warm", [...cliArgs, "warm"], {
      E2E_UNREAD_VARIABLE: "warm-only",
      npm_lifecycle_script: "ttsx src/main.cts -- -r ./after.cjs warm",
    });
    const commonjs = launch("register-commonjs", [
      "--require",
      "ttsc/register",
      "--import",
      "./register-preload.mjs",
      "src/register.cts",
    ]);
    const esm = launch("register-esm", [
      "--require",
      "ttsc/register",
      "--import",
      "./register-preload.mjs",
      "src/register.mts",
    ]);
    for (const [name, { payload }] of [
      ["cold", cold],
      ["warm", warm],
    ] as const) {
      const { frame, ...actual } = payload;
      assert.match(frame, /main\.cts:5:\d+/);
      assert.deepEqual(actual, {
        value: 42,
        worker: 17,
        order: ["typed-preload", "javascript-preload"],
        tail: ["-r", "./after.cjs", name],
        cwd: root,
        file: path.join(source, "main.cts"),
        main: true,
      });
    }
    assert.equal(cold.emits.length, 1, JSON.stringify(cold.emits));
    assert.ok(
      cold.decisions.some(
        (decision) =>
          decision?.outcome === "recorded" || decision?.outcome === "parked",
      ),
      JSON.stringify(cold.decisions),
    );
    assert.ok(
      warm.decisions.some((decision) => decision?.outcome === "reused"),
      JSON.stringify(warm.decisions),
    );
    assert.deepEqual(warm.emits, []);
    assert.deepEqual(warm.queries, []);
    const compiler = fs.realpathSync.native(cold.emits[0]![0]!);
    const compilerStreams = (observation: typeof cold) =>
      observation.executableStreams.filter((file) => file === compiler).length;
    assert.ok(compilerStreams(cold) > 0);
    assert.equal(compilerStreams(warm), 0);

    assert.deepEqual(commonjs.payload, {
      kind: "commonjs",
      main: true,
      cache: "object",
      shared: true,
      dependency: "dependency",
      prefix: true,
      cryptoLength: 36,
    });
    assert.deepEqual(esm.payload, {
      kind: "esm",
      sqlite: "esm-sqlite-ok",
      preload: "import-preload",
      url: pathToFileURL(path.join(source, "register.mts")).href,
      missing: {
        "ttsc-boundary-absent-package": "ERR_MODULE_NOT_FOUND",
        "./absent": "ERR_MODULE_NOT_FOUND",
        "./absent.mjs": "ERR_MODULE_NOT_FOUND",
      },
    });
    assert.equal(fs.existsSync(path.join(root, "node_modules")), false);
    assert.deepEqual(fs.readdirSync(path.join(cache, "ttsx", "project")), []);
    assert.deepEqual(
      fs.readdirSync(source).sort(),
      Object.keys(files)
        .filter((name) => name.startsWith("src/"))
        .map((name) => path.basename(name))
        .sort(),
    );
    for (const [name, text] of Object.entries(files))
      assert.equal(fs.readFileSync(path.join(root, name), "utf8"), text, name);
    console.log(
      "TTSC_INSTALLED_RUNTIME_WORK " +
        JSON.stringify(
          Object.fromEntries(
            Object.entries({ cold, warm, commonjs, esm }).map(
              ([name, observation]) => [
                name,
                {
                  nativeEmits: observation.emits.length,
                  projectQueries: observation.queries.length,
                  compilerStreams: compilerStreams(observation),
                  observedChildStarts: observation.observedChildStarts,
                },
              ],
            ),
          ),
        ),
    );
    completed = true;
  } finally {
    // A failed case keeps its fixture and cache for diagnosis under the
    // workspace root, whose owner removes it; removing it here could also
    // replace the original failure with a cleanup error.
    if (completed && !unresolved) fs.rmSync(owner, { recursive: true });
  }
}
