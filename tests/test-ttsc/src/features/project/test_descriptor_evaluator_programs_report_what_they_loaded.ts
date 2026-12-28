import assert from "node:assert/strict";
import fs from "node:fs";
import Module, { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { COMMONJS_PLUGIN_DESCRIPTOR_SHIM_SOURCE } from "../../../../../packages/ttsc/src/plugin/internal/load/COMMONJS_PLUGIN_DESCRIPTOR_SHIM_SOURCE";
import { PLUGIN_DESCRIPTOR_SHIM_SOURCE } from "../../../../../packages/ttsc/src/plugin/internal/load/PLUGIN_DESCRIPTOR_SHIM_SOURCE";
import { PLUGIN_INPUT_OBSERVATION_PATH } from "../../../../../packages/ttsc/src/plugin/internal/load/PLUGIN_INPUT_OBSERVATION_PATH";
import { TRUSTED_PRELOAD_GRAPH_PATH } from "../../../../../packages/ttsc/src/plugin/internal/load/RESOLUTION_INPUT_RECORDER_PATH";
import { createResolutionInputRecorder } from "../../../../../packages/ttsc/src/plugin/internal/load/createResolutionInputRecorder";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

interface IHooks {
  load(url: string, context: object, next: () => unknown): unknown;
  resolve(
    specifier: string,
    context: { parentURL?: string },
    next: () => unknown,
  ): unknown;
}

interface IHost {
  /** What loading the descriptor module does. */
  load: (hooks: IHooks | undefined) => unknown;

  /** The Bun object of the runtime, when it is Bun. */
  bun?: unknown;

  /** Whether the recorder proved every input. */
  complete?: boolean;

  /** Whether the runtime has synchronous module hooks. */
  hooks?: boolean;

  /** A recorder that counts the hooks of this process, when one is asked. */
  recorder?: createResolutionInputRecorder.Recorder;

  /** What the trusted preloads load, before and after the descriptor. */
  preloads?: {
    roots: string[] | null;
    graphs: (string[] | null)[];
    unread?: string;
  };
}

/**
 * Verifies the two programs that evaluate a descriptor report its value, what
 * it read and why it failed.
 *
 * The programs run where no unit reaches, so a wrong one shows up only as a
 * lost cause, a stale answer or a needless `ttsx` run. Here the whole emitted
 * text runs in a function whose `require`, `process` and `globalThis` are
 * supplied.
 *
 * 1. Select the descriptor from each export form and call a factory with its
 *    context. Refuse the removed transform functions before JSON drops them,
 *    and report every thrown value with its reason and the files it lists.
 * 2. Record each resolution of the descriptor alone, with the error of a failed
 *    one and also under Bun. Read every input again after the value was read,
 *    take the snapshot after that, and stay incomplete when the recorder is.
 *    Let one descriptor answer its own import through a hook, and another use
 *    none.
 * 3. Ask for `ttsx` only when TypeScript is what Node could not load.
 * 4. Report the startup modules of trusted preloads only when all were recorded.
 *
 * @evidence contracts/testing.md#behavioral-verification The complete emitted text of both programs runs unchanged, except that the static imports of the module form become parameters.
 * @evidence contracts/testing.md#independent-expectations Payloads, exit statuses and the order of recorded steps are literals of the evaluator protocol.
 * @evidence contracts/testing.md#distinguishing-cases Four export forms, prohibited keys by value and inheritance, thrown errors and strings, listed files of the right and the wrong shape and behind a getter that throws, missing and extensionless imports with and without a TypeScript file, an unknown extension, a runtime without hooks, Bun, and complete, partial and unreadable preload graphs.
 * @evidence contracts/testing.md#execution-ownership A unit over one private folder; nothing is installed in this process and no process starts.
 */
export async function test_descriptor_evaluator_programs_report_what_they_loaded(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-descriptor-programs-"),
  );
  TestProject.writeFiles(root, {
    "descriptor.mjs": 'import "./dep"; import "node:fs"; import "gone";\n',
    "dep.ts": 'import "./descriptor.mjs";\n',
    "folder/index.mts": "",
    "plain.js": "",
  });
  // The lines that do not run below. Every other one is parsed as it is emitted,
  // so an escape its template consumed ends each evaluation.
  assert.deepEqual(PLUGIN_DESCRIPTOR_SHIM_SOURCE.match(/^import .*$/gm), [
    'import { writeFileSync } from "node:fs";',
    'import { createRequire } from "node:module";',
    'import { pathToFileURL } from "node:url";',
  ]);
  const file = (name: string): string => path.join(root, ...name.split("/"));
  const request = file("descriptor.mjs");
  const out = file("out.json");
  const native = createRequire(import.meta.url);
  /** Reads of a descriptor value that is computed when asked for. */
  const reads: string[] = [];

  const evaluate = async (kind: "commonjs" | "module", host: IHost) => {
    const log: string[] = [];
    const env: NodeJS.ProcessEnv = {
      NODE_OPTIONS: host.preloads === undefined ? undefined : "--require=x",
      TTSC_PLUGIN_CONTEXT: '{"name":"context"}',
      TTSC_PLUGIN_DESCRIPTOR_INPUTS_ACTIVE: kind === "commonjs" ? "1" : "0",
      TTSC_PLUGIN_DESCRIPTOR_OUT: out,
      TTSC_PLUGIN_ENTRY: request,
    };
    const active = () => env.TTSC_PLUGIN_DESCRIPTOR_INPUTS_ACTIVE;
    const exits: number[] = [];
    let hooks: IHooks | undefined;
    let printed = "";
    const recorded: string[] = [];
    const observation = {
      PluginDescriptorInputObservation: {
        snapshot: () => {
          log.push("snapshot");
          return { complete: true, lines: ["row\n"] };
        },
      },
    };
    const internal: Record<string, unknown> = {
      [PLUGIN_INPUT_OBSERVATION_PATH]: observation,
      [sibling("PluginDescriptorInputReport.js")]: {
        PluginDescriptorInputReport: { finish: () => log.push("report") },
      },
      [sibling("PluginDescriptorInputRecorder.js")]: {
        PluginDescriptorInputRecorder: {
          begin: (specifier: string, parent?: string) => {
            log.push(`begin ${specifier} ${name(parent)}`);
            return specifier;
          },
          end: (token: string, selected?: string, error?: { code: string }) =>
            log.push(
              `end ${token} ${error === undefined ? name(selected) : error.code}`,
            ),
          watchHooks: () => {
            assert.equal(
              hooks !== undefined,
              kind === "commonjs" && host.hooks !== false,
              "the hooks of the evaluator stand",
            );
            log.push("watch");
            host.recorder?.watchHooks();
          },
          finish: () => {
            log.push("finish");
            const read = recorded.filter(
              (one) => one !== host.preloads?.unread,
            );
            const map = Object.fromEntries(read.map((one) => [one, "proof"]));
            return {
              complete:
                host.complete !== false &&
                host.recorder?.finish().complete !== false,
              hashes: map,
              inputs: recorded,
              realpaths: map,
            };
          },
          recordFile: (one: string) => recorded.push(one),
        },
      },
      [TRUSTED_PRELOAD_GRAPH_PATH]: {
        TrustedPreloadGraph: {
          resolveTrustedRoots: () => host.preloads?.roots,
          walkModuleGraph: () => host.preloads?.graphs.shift(),
        },
      },
    };
    const load = (): unknown => {
      assert.equal(active(), "1", "the descriptor loads under the recorder");
      log.push("load");
      return host.load(hooks);
    };
    const required = Object.assign(
      (id: string): unknown => {
        if (id === request) return load();
        if (id in internal) {
          assert.equal(active(), "0", "ttsc's own modules are no inputs");
          return internal[id];
        }
        if (id === "node:module")
          return {
            isBuiltin: () => false,
            ...(host.hooks === false
              ? {}
              : { registerHooks: (value: IHooks) => (hooks = value) }),
          };
        return native(id);
      },
      { cache: { [PLUGIN_INPUT_OBSERVATION_PATH]: { exports: observation } } },
    );
    const supplied = {
      cwd: () => root,
      env,
      exit: (code: number) => exits.push(code),
      stderr: { write: (text: string) => (printed += text) },
    };
    fs.rmSync(out, { force: true });
    if (kind === "commonjs")
      new Function(
        "require",
        "process",
        "globalThis",
        COMMONJS_PLUGIN_DESCRIPTOR_SHIM_SOURCE,
      )(required, supplied, host.bun === undefined ? {} : { Bun: host.bun });
    else {
      const body = PLUGIN_DESCRIPTOR_SHIM_SOURCE.replace(/^import .*$/gm, "")
        .replaceAll("import.meta.url", "url")
        .replace("await import(", "await load(");
      assert.doesNotMatch(body, /\bimport\b/);
      await new AsyncFunction(
        "process",
        "writeFileSync",
        "createRequire",
        "pathToFileURL",
        "url",
        "load",
        body,
      )(
        supplied,
        fs.writeFileSync,
        () => required,
        pathToFileURL,
        "file:///shim.mts",
        async (url: string) => {
          assert.equal(url, pathToFileURL(request).href);
          return load();
        },
      );
    }
    return {
      exits,
      log,
      payload: JSON.parse(fs.readFileSync(out, "utf8")) as Record<
        string,
        unknown
      >,
      printed,
      recorded,
    };
  };
  const name = (value?: string): string =>
    value === undefined
      ? "-"
      : value.startsWith("file:")
        ? `url:${path.posix.basename(value)}`
        : path.basename(value);

  const clean = { name: "native", native: { entrypoint: "main.go" } };
  class Inherited {
    public get transformSource(): undefined {
      return undefined;
    }
  }
  const ledger = new TestFailureLedger();
  for (const kind of ["commonjs", "module"] as const) {
    // 1. Export forms.
    for (const [label, module, expected] of [
      ["object", { default: clean }, clean],
      ["namespace", clean, clean],
      ["plugin", { plugin: clean }, clean],
      [
        "factory",
        { default: (context: object) => ({ ...clean, ...context }) },
        { ...clean, name: "context" },
      ],
      [
        "named factory",
        { createTtscPlugin: () => clean, default: null, plugin: null },
        clean,
      ],
      ["nothing", { default: () => undefined }, undefined],
    ] as const)
      await ledger.rowAsync(`${kind}: ${label}`, async () => {
        const { exits, payload, printed } = await evaluate(kind, {
          load: () => module,
        });
        assert.deepEqual(payload.descriptor, expected);
        assert.deepEqual([exits, printed], [[], ""]);
      });

    // Refusals and failures.
    const fail = (value: unknown) => () => {
      throw value;
    };
    for (const [label, load, message] of [
      ...["transformSource", "transformOutput"].flatMap((key) =>
        [() => undefined, undefined, null].map(
          (value) =>
            [
              `${key} as ${typeof value}`,
              () => ({ default: () => ({ ...clean, [key]: value }) }),
              /unsupported JS transform functions/,
            ] as const,
        ),
      ),
      [
        "an inherited transform",
        () => ({ default: new Inherited() }),
        /unsupported JS transform functions/,
      ],
      ["a module that throws", fail(new Error("module body")), /^module body$/],
      [
        "a factory that throws",
        () => ({ default: fail(new Error("factory body")) }),
        /^factory body$/,
      ],
      ["a thrown text", fail("only text"), /^only text$/],
    ] as const)
      await ledger.rowAsync(`${kind}: ${label}`, async () => {
        const { exits, payload, printed } = await evaluate(kind, { load });
        assert.match(String(payload.__ttscLoaderError), message);
        assert.equal("descriptor" in payload, false);
        assert.notEqual(payload.__ttscRetryWithTtsx, true);
        assert.deepEqual(exits, [1]);
        assert.match(printed, /\n$/);
        if (label === "a module that throws")
          assert.match(printed, /Error: module body\n +at /, "the stack stays");
      });

    // What an error says about the files that repair it never hides its reason.
    const listing = (hostInputs: unknown) =>
      Object.assign(new Error("refused"), { hostInputs });
    for (const [label, value, reason, inputs] of [
      ["a list", listing(["/a", 1, "/b"]), "refused", ["/a", "/b"]],
      ["an empty list", listing([]), "refused", []],
      ["no class", { hostInputs: ["/a"] }, "[object Object]", ["/a"]],
      ["a text", listing("/a"), "refused", undefined],
      [
        "a member that throws",
        Object.defineProperty(new Error("refused"), "hostInputs", {
          get: fail(new Error("the getter")),
        }),
        "refused",
        undefined,
      ],
      ["no value", null, "null", undefined],
    ] as const)
      await ledger.rowAsync(`${kind}: an error with ${label}`, async () => {
        const { exits, payload } = await evaluate(kind, {
          load: () => ({ default: fail(value) }),
        });
        assert.equal(payload.__ttscLoaderError, reason);
        assert.deepEqual(payload.inputs, inputs);
        assert.deepEqual(exits, [1]);
      });

    // 2. A getter still loads something after the factory returned.
    const lazy = await evaluate(kind, {
      load: () => ({
        default: {
          get name() {
            reads.push("value");
            return "lazy";
          },
        },
      }),
    });
    assert.deepEqual(lazy.payload.descriptor, { name: "lazy" });
    ledger.row(`${kind}: the order of one evaluation`, () =>
      assert.deepEqual(lazy.log, [
        "watch",
        "load",
        "finish",
        "report",
        "snapshot",
      ]),
    );
    assert.deepEqual(lazy.payload.observation, {
      complete: true,
      lines: ["row\n"],
    });
    const partial = await evaluate(kind, {
      complete: false,
      load: () => clean,
    });
    assert.deepEqual(partial.payload.observation, {
      complete: false,
      lines: ["row\n"],
    });

    // A hook of the descriptor answers before those that record are asked.
    const plain = pathToFileURL(file("plain.js")).href;
    const owned: Record<
      string,
      Parameters<typeof Module.registerHooks>[0] | undefined
    > = {
      "no hook": undefined,
      "a resolve hook": {
        resolve: (specifier, context, next) =>
          specifier === "virtual"
            ? { shortCircuit: true, url: plain }
            : next(specifier, context),
      },
      "a load hook": {
        load: (url, context, next) =>
          url === plain
            ? { format: "commonjs", shortCircuit: true, source: "" }
            : next(url, context),
      },
    };
    for (const [label, own] of Object.entries(owned))
      await ledger.rowAsync(`${kind}: ${label}`, async () => {
        const { payload } = await evaluate(kind, {
          load: () => {
            const handle = own && Module.registerHooks(own);
            try {
              native(own?.resolve ? "virtual" : file("plain.js"));
            } finally {
              handle?.deregister();
              delete native.cache[file("plain.js")];
            }
            return clean;
          },
          recorder: createResolutionInputRecorder(),
        });
        assert.deepEqual(payload.observation, {
          complete: own === undefined,
          lines: ["row\n"],
        });
      });
  }
  assert.equal(reads.length, 2, "each value is read once");

  // 2. The records of the CommonJS program.
  const observed = await evaluate("commonjs", {
    load: (hooks) => {
      const parentURL = pathToFileURL(request).href;
      const next = { url: pathToFileURL(file("dep.ts")).href };
      assert.equal(
        hooks!.resolve("./dep", { parentURL }, () => next),
        next,
      );
      assert.equal(
        hooks!.load("u", {}, () => "loaded"),
        "loaded",
      );
      return { default: clean };
    },
  });
  const steps = observed.log.filter((step) => step !== "watch");
  assert.deepEqual(steps.slice(0, 3), [
    "load",
    "begin ./dep url:descriptor.mjs",
    "end ./dep url:dep.ts",
  ]);
  const proof = { [request]: "proof" };
  assert.deepEqual(observed.payload, {
    descriptor: clean,
    inputHashes: proof,
    inputRealpaths: proof,
    inputs: [request],
    observation: { complete: true, lines: ["row\n"] },
    startupPreloadFiles: [],
  });
  const hookless = await evaluate("commonjs", {
    complete: false,
    hooks: false,
    load: () => clean,
  });
  assert.deepEqual(hookless.payload.observation, {
    complete: false,
    lines: ["row\n"],
  });

  /** A failure as a resolver throws it. */
  const refused = (code: string) => Object.assign(new Error(code), { code });

  // Bun has no such hooks: its static imports are scanned, its lazy ones asked.
  let ask: ((args: { importer?: string; path: string }) => void) | undefined;
  const bun = await evaluate("commonjs", {
    bun: {
      plugin: (plugin: { setup: (build: object) => void }) =>
        plugin.setup({
          onResolve: (_: object, callback: typeof ask) => (ask = callback),
        }),
      resolveSync: (specifier: string, directory: string): string => {
        assert.equal(directory, root);
        if (specifier === "gone") throw refused("ERR_MODULE_NOT_FOUND");
        return specifier === "./dep" ? file("dep.ts") : request;
      },
      Transpiler: class {
        public scan(source: string) {
          return {
            imports: [...source.matchAll(/import "([^"]+)"/g)].map((match) => ({
              path: match[1],
            })),
          };
        }
      },
    },
    hooks: false,
    load: () => {
      ask!({ importer: request, path: "./dep" });
      ask!({ path: "node:path" });
      ask!({ path: "gone" });
      return clean;
    },
  });
  assert.deepEqual(bun.log, [
    "begin ./dep descriptor.mjs",
    "end ./dep dep.ts",
    "begin ./descriptor.mjs dep.ts",
    "end ./descriptor.mjs descriptor.mjs",
    "begin gone descriptor.mjs",
    "end gone ERR_MODULE_NOT_FOUND",
    "load",
    "begin ./dep descriptor.mjs",
    "end ./dep dep.ts",
    "begin gone -",
    "end gone ERR_MODULE_NOT_FOUND",
    "finish",
    "report",
    "snapshot",
  ]);

  // 3. What sends a descriptor to ttsx.
  const missing = (specifier: string, parent?: string) => (hooks?: IHooks) =>
    hooks!.resolve(
      specifier,
      { parentURL: parent && pathToFileURL(parent).href },
      () => {
        throw refused("ERR_MODULE_NOT_FOUND");
      },
    );
  const unloadable = (code: string) => (hooks?: IHooks) =>
    hooks!.load("file:///x", {}, () => {
      throw refused(code);
    });
  for (const [label, load, retry] of [
    ["a sibling without its extension", missing("./dep", request), true],
    ["a folder with a TypeScript index", missing("./folder", request), true],
    [
      "an import of a dependency",
      missing("./dep", file("folder/index.mts")),
      false,
    ],
    ["an import without a known parent", missing("./dep"), true],
    ["a JavaScript sibling", missing("./plain", request), false],
    ["a missing sibling", missing("./absent", request), false],
    ["a missing extension", missing("./dep.js", request), false],
    ["a missing package", missing("dep", request), false],
    ["an unknown extension", unloadable("ERR_UNKNOWN_FILE_EXTENSION"), true],
    ["a syntax error", unloadable("ERR_INVALID_SYNTAX"), false],
  ] as const)
    await ledger.rowAsync(label, async () => {
      const { exits, log, payload } = await evaluate("commonjs", { load });
      assert.equal(payload.__ttscRetryWithTtsx, retry);
      assert.deepEqual(exits, [1]);
      // The recorder is told why a resolution failed.
      for (const line of log.filter((line) => line.startsWith("end ")))
        assert.match(line, / ERR_MODULE_NOT_FOUND$/);
    });

  // 4. Startup modules.
  const [a, b] = [file("a.cjs"), file("b.cjs")];
  const startups: [
    label: string,
    preloads: NonNullable<IHost["preloads"]>,
    startup: string[] | null,
    inputs: string[],
  ][] = [
    ["options without a file", { graphs: [], roots: [] }, [], []],
    ["an untrusted file", { graphs: [], roots: null }, null, []],
    ["a stable graph", { graphs: [[a], [a]], roots: [a] }, [a], [a]],
    ["a graph that grew", { graphs: [[a], [a, b]], roots: [a] }, [a], [a, b]],
    ["a lost graph", { graphs: [[a], null], roots: [a] }, null, []],
    [
      "an unread module",
      { graphs: [[a], [a, b]], roots: [a], unread: b },
      null,
      [a, b],
    ],
  ];
  for (const [label, preloads, startup, inputs] of startups)
    await ledger.rowAsync(label, async () => {
      const { payload, recorded } = await evaluate("commonjs", {
        load: () => clean,
        preloads,
      });
      assert.deepEqual(payload.startupPreloadFiles, startup);
      assert.deepEqual(recorded, [request, ...inputs]);
      assert.deepEqual(payload.descriptor, clean);
    });
  ledger.throwIfFailed("The evaluator programs reported wrongly");
}

/** The implementation module beside the observation the programs share. */
function sibling(name: string): string {
  return path.resolve(path.dirname(PLUGIN_INPUT_OBSERVATION_PATH), name);
}

const AsyncFunction = (async () => undefined).constructor as new (
  ...parameters: string[]
) => (...values: unknown[]) => Promise<void>;
