import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { HostWatchBridge } from "../../../../../packages/unplugin/src/core/bridge/HostWatchBridge";
import { hostToolDirectory } from "../../../../../packages/unplugin/src/core/bridge/hostToolDirectory";
import { projectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/projectRecordFile";
import { projectSignals } from "../../../../../packages/unplugin/src/core/bridge/projectSignals";
import type { TtscTurbopackLoaderContext } from "../../../../../packages/unplugin/src/core/turbopack/TtscTurbopackLoaderContext";
import { createTurbopackWatchState } from "../../../../../packages/unplugin/src/core/turbopack/createTurbopackWatchState";
import { runTurbopackLoader } from "../../../../../packages/unplugin/src/core/turbopack/runTurbopackLoader";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createSuppliedCompilerProject } from "../../internal/transform-project-cache/createSuppliedCompilerProject";

/**
 * Verifies how the Turbopack loader ends each delivery, and what it registers.
 *
 * Turbopack discards a worker whose loader run failed, so a development compile
 * verdict must be delivered as a module that throws it. Any other failure says
 * nothing about the project, and a module kept on it would never run again.
 *
 * 1. Deliver two modules, an edit, an excluded file and a file outside the program
 *    in a development worker.
 * 2. End compiles in diagnostics, a reported exception and a thrown error, with
 *    and without the host's error channel, and name an absent config.
 * 3. Repeat a delivery and a failure in a production worker.
 *
 * @evidence contracts/testing.md#behavioral-verification The loader runs whole on an authored loader context over a real project and cache; the compile, the bridge and the record refresh are supplied and record each call.
 * @evidence contracts/testing.md#independent-expectations Expected endings come from the loader protocol: one completion, an error or a content, and the emitted errors. The failed module is evaluated, not compared.
 * @evidence contracts/testing.md#distinguishing-cases Verdicts contrast with a thrown compile and an absent config, a development worker with a production one, and a host with an error channel with one without it.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. The environment and the working directory are parameters, and no process or native watch opens.
 */
export async function test_turbopack_loader_ends_each_delivery_as_its_worker_needs(): Promise<void> {
  await assertDevelopment();
  await assertProduction();
}

/** One worker, and what a delivery of it hands to the host. */
function createWorker(environment: NodeJS.ProcessEnv) {
  const project = createSuppliedCompilerProject();
  fs.mkdirSync(path.join(project.root, "outside"));
  fs.writeFileSync(
    path.join(project.root, "outside/helper.ts"),
    "export {};\n",
  );
  const calls: string[] = [];
  let epoch = 0;
  const bridge = {
    begin: () => (epoch += 1),
    register: (_file, _inputs, failed, startedAt) => {
      calls.push(`register ${startedAt}${failed ? " failed" : ""}`);
      return undefined;
    },
  } as Partial<HostWatchBridge> as HostWatchBridge;
  const worker = {
    cache: project.cache,
    cwd: () => project.root,
    environment,
    watchState: createTurbopackWatchState({
      openBridge: (root) => {
        assert.equal(root, project.root);
        calls.push("open");
        return bridge;
      },
      refreshRecords: (_directory, opened) =>
        void calls.push(opened === undefined ? "refresh" : "refresh watched"),
    }),
  };
  const tsconfig = path.join(project.root, "tsconfig.json");
  return {
    calls: () => calls.splice(0),
    deliver: async (
      file: string,
      host: Partial<TtscTurbopackLoaderContext> = {},
    ) => {
      const cacheable: boolean[] = [];
      const dependencies: string[] = [];
      const emitted: string[] = [];
      const source = fs.existsSync(file)
        ? fs.readFileSync(file, "utf8")
        : "excluded";
      const [error, content] = await new Promise<[unknown, string | undefined]>(
        (resolve) =>
          runTurbopackLoader(
            {
              addDependency: (dependency) => void dependencies.push(dependency),
              async: () => (failure, text) => resolve([failure, text]),
              cacheable: (value) => void cacheable.push(value),
              emitError: (failure) => void emitted.push(failure.message),
              getOptions: () => ({ project: tsconfig }),
              resourcePath: file,
              ...host,
            },
            source,
            worker,
          ),
      );
      return { cacheable, content, dependencies, emitted, error, source };
    },
    project,
    /** The files a module depends on: its project's signal and its own. */
    signals: (name: string) => {
      const record = projectRecordFile(
        hostToolDirectory(project.root),
        tsconfig,
      );
      return [
        projectSignals.ofProject(record),
        projectSignals.ofModule(record, project.file(name)),
      ];
    },
  };
}

function diagnose(project: ReturnType<typeof createSuppliedCompilerProject>) {
  return {
    ...project.compiled(),
    type: "failure" as const,
    diagnostics: [
      {
        category: "error" as const,
        code: 2322,
        file: project.file("a.ts"),
        messageText: 'supplied "diagnostic"',
      },
    ],
  };
}

async function assertDevelopment(): Promise<void> {
  const { calls, deliver, project, signals } = createWorker({});
  try {
    const ledger = new TestFailureLedger();
    for (const [name, opened] of [
      ["a.ts", ["open", "refresh watched", "register 1"]],
      ["b.ts", ["register 2"]],
    ] as const) {
      await ledger.rowAsync(`deliver ${name}`, async () => {
        const { source, ...delivered } = await deliver(project.file(name));
        assert.deepEqual(delivered, {
          cacheable: [],
          content: `/* compiled */ ${source}`,
          dependencies: signals(name),
          emitted: [],
          error: undefined,
        });
        assert.deepEqual(calls(), opened);
      });
    }
    ledger.throwIfFailed("development initial delivery rows failed");
    assert.equal(project.asked().length, 1, "one compile for the worker");
    project.write("a.ts", "export const a = 22;\n");
    const edited = await deliver(project.file("a.ts"), {
      getOptions: undefined,
      rootContext: project.root,
    });
    assert.equal(edited.content, `/* compiled */ ${edited.source}`);
    assert.equal(project.asked().length, 1);
    calls();

    const excludedLedger = new TestFailureLedger();
    for (const excluded of ["types.d.ts", "script.js"]) {
      await excludedLedger.rowAsync(`excluded ${excluded}`, async () => {
        const passed = await deliver(project.file(excluded));
        assert.equal(passed.content, "excluded", excluded);
        assert.deepEqual(passed.dependencies, []);
        assert.deepEqual(calls(), [], "it is no delivery of the project");
      });
    }
    excludedLedger.throwIfFailed("development excluded-file rows failed");
    const outside = await deliver(path.join(project.root, "outside/helper.ts"));
    assert.equal(outside.error, undefined);
    assert.equal(outside.content, "export {};\n", "the program lacks it");
    assert.equal(project.asked().length, 0);
    calls();

    project.answer = async () => ({
      ...project.compiled(),
      volatile: ["src/a.ts"],
    });
    project.write("a.ts", "export const a = 333;\n");
    assert.deepEqual((await deliver(project.file("a.ts"))).cacheable, [false]);
    calls();

    // The compiler's verdict becomes the module.
    let edit = 0;
    const verdictLedger = new TestFailureLedger();
    for (const [label, answer, message] of [
      ["diagnostics", async () => diagnose(project), /supplied "diagnostic"/],
      [
        "exception",
        async () => ({
          type: "exception" as const,
          error: new Error("supplied exception"),
        }),
        /supplied exception/,
      ],
    ] as const) {
      await verdictLedger.rowAsync(`verdict ${label}`, async () => {
        project.answer = answer;
        project.write("a.ts", `export const a = "verdict ${(edit += 1)}";\n`);
        const failed = await deliver(project.file("a.ts"));
        assert.equal(failed.error, undefined, "the worker lives on");
        assert.equal(failed.emitted.length, 1);
        assert.match(failed.emitted[0]!, message);
        assert.throws(() => new Function(failed.content!)(), {
          message: failed.emitted[0],
        });
        assert.deepEqual(
          failed.dependencies,
          signals("a.ts"),
          "a repair runs it again",
        );
        const silent = await deliver(project.file("a.ts"), {
          emitError: undefined,
        });
        assert.match(String(silent.error), message, "no channel to report it");
        assert.equal(silent.content, undefined);
      });
    }
    verdictLedger.throwIfFailed("development compiler verdict rows failed");

    // Any other failure says nothing about the project.
    project.answer = async () => {
      throw new Error("supplied rejection");
    };
    project.write("a.ts", 'export const a = "never answered";\n');
    const rejected = await deliver(project.file("a.ts"));
    assert.match(String(rejected.error), /supplied rejection/);
    assert.deepEqual(rejected.emitted, []);
    project.asked();
    const absent = await deliver(project.file("a.ts"), {
      getOptions: () => ({ project: path.join(project.root, "absent.json") }),
    });
    assert.ok(absent.error instanceof Error);
    assert.deepEqual(absent.emitted, []);
    assert.equal(project.asked().length, 0, "nothing was compiled for it");
  } finally {
    project.release();
  }
}

async function assertProduction(): Promise<void> {
  const { calls, deliver, project, signals } = createWorker({
    NODE_ENV: "production",
  });
  try {
    const ledger = new TestFailureLedger();
    for (const name of ["a.ts", "b.ts"]) {
      await ledger.rowAsync(`production deliver ${name}`, async () => {
        const delivered = await deliver(project.file(name));
        assert.equal(delivered.content, `/* compiled */ ${delivered.source}`);
        assert.deepEqual(delivered.dependencies, signals(name));
      });
    }
    ledger.throwIfFailed("production delivery rows failed");
    assert.deepEqual(calls(), ["refresh"], "no bridge, and one proof");
    assert.equal(project.asked().length, 1);
    project.answer = async () => diagnose(project);
    project.write("a.ts", 'export const a = "broken";\n');
    const failed = await deliver(project.file("a.ts"));
    assert.match(String(failed.error), /supplied "diagnostic"/);
    assert.deepEqual(failed.emitted, [], "a build fails the run outright");
  } finally {
    project.release();
  }
}
